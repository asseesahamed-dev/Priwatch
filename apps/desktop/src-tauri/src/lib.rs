use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Manager, RunEvent, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

static STREAM_COUNTER: AtomicU64 = AtomicU64::new(1);

struct LocalStreamHandle {
    shutdown: Arc<AtomicBool>,
    port: u16,
}

struct TranscodeState {
    child: Mutex<Option<Child>>,
    output_dir: Mutex<Option<PathBuf>>,
    local_stream: Mutex<Option<LocalStreamHandle>>,
}

impl Default for TranscodeState {
    fn default() -> Self {
        Self {
            child: Mutex::new(None),
            output_dir: Mutex::new(None),
            local_stream: Mutex::new(None),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalMovieServerInfo {
    url: String,
    file_name: String,
    file_size: u64,
    mime_type: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FfmpegStatus {
    ffmpeg_available: bool,
    ffprobe_available: bool,
    ffmpeg_path: Option<String>,
    ffprobe_path: Option<String>,
    version: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaProbeResult {
    file_path: String,
    container: String,
    duration_sec: f64,
    width: u32,
    height: u32,
    video_codec: String,
    audio_codec: String,
    fps: f64,
    size_bytes: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranscodeRequest {
    input_path: String,
    tier: String,
    start_time_sec: Option<f64>,
    copy_video: Option<bool>,
    copy_audio: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TranscodeStarted {
    output_dir: String,
    playlist_path: String,
    pid: u32,
}

fn find_binary(name: &str, app: &tauri::AppHandle) -> Option<PathBuf> {
    let exe_name = if cfg!(target_os = "windows") {
        format!("{name}.exe")
    } else {
        name.to_string()
    };

    // 1. Check bundled sidecar next to application binary
    if let Ok(exe_dir) = app.path().resource_dir() {
        let candidate = exe_dir.join("ffmpeg").join(&exe_name);
        if candidate.is_file() {
            return Some(candidate);
        }
        let sibling = exe_dir.join(&exe_name);
        if sibling.is_file() {
            return Some(sibling);
        }
    }

    // 2. Fall back to system PATH
    let mut cmd = Command::new(&exe_name);
    cmd.arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    if cmd.status().map(|s| s.success()).unwrap_or(false) {
        return Some(PathBuf::from(exe_name));
    }

    None
}

fn stop_local_stream(state: &TranscodeState) {
    if let Ok(mut guard) = state.local_stream.lock() {
        if let Some(handle) = guard.take() {
            handle.shutdown.store(true, Ordering::SeqCst);
            let _ = TcpStream::connect(("127.0.0.1", handle.port));
        }
    }
}

fn cleanup_transcode(state: &TranscodeState) {
    stop_local_stream(state);
    if let Ok(mut guard) = state.child.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    let mut dir_guard = state.output_dir.lock().ok();
    if let Some(ref mut dg) = dir_guard {
        if let Some(dir) = dg.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
    let seg_cache = std::env::temp_dir().join("priwatch-seg-cache");
    if seg_cache.is_dir() {
        let _ = fs::remove_dir_all(seg_cache);
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SegmentRequest {
    session_id: String,
    input_path: String,
    tier: String,
    segment_index: u64,
    segment_duration_sec: u32,
}

#[tauri::command]
fn generate_movie_segment(
    app: tauri::AppHandle,
    req: SegmentRequest,
) -> Result<Vec<u8>, String> {
    if !Path::new(&req.input_path).is_file() {
        return Err("Selected movie file does not exist.".to_string());
    }

    let safe_session: String = req
        .session_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    let safe_tier = match req.tier.as_str() {
        "480p" => "480p",
        "1080p" => "1080p",
        _ => "720p",
    };
    let seg_dur = req.segment_duration_sec.clamp(2, 10);

    // Cache encoded segment on host temp disk so multiple participants share ONE encode!
    let cache_dir = std::env::temp_dir()
        .join("priwatch-seg-cache")
        .join(if safe_session.is_empty() { "default" } else { &safe_session })
        .join(safe_tier);
    let _ = fs::create_dir_all(&cache_dir);
    let cache_file = cache_dir.join(format!("seg_{:05}.mp4", req.segment_index));
    if cache_file.is_file() {
        if let Ok(bytes) = fs::read(&cache_file) {
            if !bytes.is_empty() {
                return Ok(bytes);
            }
        }
    }

    let ffmpeg = find_binary("ffmpeg", &app).ok_or_else(|| {
        "FFmpeg is not installed. Use the full Priwatch Windows installer (with bundled FFmpeg) or install FFmpeg on PATH.".to_string()
    })?;

    let (target_h, bitrate_k, audio_k) = match safe_tier {
        "480p" => (480, 950, 80),
        "1080p" => (1080, 3600, 128),
        _ => (720, 2000, 112),
    };
    let start_sec = req.segment_index * seg_dur as u64;
    let maxrate_k = (bitrate_k as f64 * 1.15) as u32;
    let bufsize_k = bitrate_k * 2;

    let mut cmd = Command::new(ffmpeg);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        &start_sec.to_string(),
        "-i",
        &req.input_path,
        "-t",
        &seg_dur.to_string(),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-vf",
        &format!("scale=-2:'min({target_h},ih)'"),
        "-r",
        "24",
        "-g",
        "48",
        "-keyint_min",
        "48",
        "-sc_threshold",
        "0",
        "-b:v",
        &format!("{bitrate_k}k"),
        "-maxrate",
        &format!("{maxrate_k}k"),
        "-bufsize",
        &format!("{bufsize_k}k"),
        "-c:a",
        "aac",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-b:a",
        &format!("{audio_k}k"),
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
        "-f",
        "mp4",
        "-y",
    ])
    .arg(&cache_file)
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to execute FFmpeg segmenter: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("FFmpeg segment encoding failed: {}", stderr.trim()));
    }

    fs::read(&cache_file).map_err(|e| format!("Could not read generated segment: {e}"))
}

#[tauri::command]
fn clear_segment_cache() -> Result<(), String> {
    let seg_cache = std::env::temp_dir().join("priwatch-seg-cache");
    if seg_cache.is_dir() {
        let _ = fs::remove_dir_all(seg_cache);
    }
    Ok(())
}

fn guess_video_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("mov") => "video/quicktime",
        Some("avi") => "video/x-msvideo",
        Some("ogv") => "video/ogg",
        _ => "application/octet-stream",
    }
}

fn parse_byte_range(header: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let val = header.trim().strip_prefix("bytes=")?;
    let first = val.split(',').next()?.trim();
    let (start_str, end_str) = first.split_once('-')?;

    if start_str.is_empty() {
        let suffix = end_str.trim().parse::<u64>().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }

    let start = start_str.trim().parse::<u64>().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_str.trim().is_empty() {
        total - 1
    } else {
        end_str.trim().parse::<u64>().ok()?.min(total - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn handle_movie_http_client(
    mut stream: TcpStream,
    file_path: &Path,
    expected_path: &str,
    mime_type: &str,
    total_size: u64,
    shutdown: &AtomicBool,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let mut req_buf = Vec::with_capacity(2048);
    let mut temp = [0u8; 1024];
    loop {
        match stream.read(&mut temp) {
            Ok(0) => return,
            Ok(n) => {
                req_buf.extend_from_slice(&temp[..n]);
                if req_buf.windows(4).any(|w| w == b"\r\n\r\n") || req_buf.len() >= 16384 {
                    break;
                }
            }
            Err(_) => return,
        }
    }

    let req_text = String::from_utf8_lossy(&req_buf);
    let mut lines = req_text.split("\r\n");
    let request_line = match lines.next() {
        Some(l) if !l.is_empty() => l,
        _ => return,
    };

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("");
    let req_path = raw_target.split('?').next().unwrap_or("");

    let cors_headers = "Access-Control-Allow-Origin: *\r\n\
Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
Access-Control-Allow-Headers: Range, Content-Type\r\n\
Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n\
Cache-Control: no-store\r\n\
Connection: close\r\n";

    if method == "OPTIONS" {
        let resp = format!("HTTP/1.1 204 No Content\r\n{cors_headers}\r\n");
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    if req_path != expected_path {
        let resp = format!("HTTP/1.1 403 Forbidden\r\n{cors_headers}Content-Length: 0\r\n\r\n");
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    if method != "GET" && method != "HEAD" {
        let resp = format!(
            "HTTP/1.1 405 Method Not Allowed\r\n{cors_headers}Content-Length: 0\r\n\r\n"
        );
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    let mut range_header: Option<&str> = None;
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_header = Some(v.trim());
                break;
            }
        }
    }

    const MAX_CHUNK_BYTES: u64 = 4 * 1024 * 1024; // 4 MB max per HTTP 206 prevents WebView2 read-ahead OOM on 5GB+ files
    let (status_line, start, end) = if let Some(rh) = range_header {
        match parse_byte_range(rh, total_size) {
            Some((s, e)) => {
                let capped_end = e.min(s.saturating_add(MAX_CHUNK_BYTES - 1)).min(total_size - 1);
                ("HTTP/1.1 206 Partial Content", s, capped_end)
            }
            None => {
                let resp = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\n{cors_headers}Content-Range: bytes */{total_size}\r\nContent-Length: 0\r\n\r\n"
                );
                let _ = stream.write_all(resp.as_bytes());
                return;
            }
        }
    } else if total_size == 0 {
        ("HTTP/1.1 200 OK", 0, 0)
    } else {
        let capped_end = (MAX_CHUNK_BYTES - 1).min(total_size - 1);
        ("HTTP/1.1 206 Partial Content", 0, capped_end)
    };

    let content_length = if total_size == 0 {
        0
    } else {
        end - start + 1
    };

    let mut headers = format!(
        "{status_line}\r\n\
Content-Type: {mime_type}\r\n\
Accept-Ranges: bytes\r\n\
Content-Length: {content_length}\r\n"
    );
    if status_line.starts_with("HTTP/1.1 206") {
        headers.push_str(&format!(
            "Content-Range: bytes {start}-{end}/{total_size}\r\n"
        ));
    }
    headers.push_str(cors_headers);
    headers.push_str("\r\n");

    if stream.write_all(headers.as_bytes()).is_err() {
        return;
    }

    if method == "HEAD" || content_length == 0 {
        return;
    }

    let mut file = match File::open(file_path) {
        Ok(f) => f,
        Err(_) => return,
    };
    if file.seek(SeekFrom::Start(start)).is_err() {
        return;
    }

    let mut remaining = content_length;
    let mut chunk = vec![0u8; 65536];
    while remaining > 0 && !shutdown.load(Ordering::Relaxed) {
        let to_read = remaining.min(chunk.len() as u64) as usize;
        match file.read(&mut chunk[..to_read]) {
            Ok(0) => break,
            Ok(n) => {
                if stream.write_all(&chunk[..n]).is_err() {
                    break;
                }
                remaining -= n as u64;
            }
            Err(_) => break,
        }
    }
}

#[tauri::command]
fn start_local_movie_server(
    state: State<'_, TranscodeState>,
    file_path: String,
) -> Result<LocalMovieServerInfo, String> {
    let path = PathBuf::from(&file_path);
    if !path.is_file() {
        return Err("Selected movie file does not exist.".to_string());
    }

    let metadata =
        fs::metadata(&path).map_err(|e| format!("Could not read movie file metadata: {e}"))?;
    let file_size = metadata.len();
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "movie".to_string());
    let mime_type = guess_video_mime(&path).to_string();

    // Stop any previous local movie stream server cleanly before starting a new one
    stop_local_stream(&state);

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Could not start local movie stream server: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Could not read local server port: {e}"))?
        .port();

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = STREAM_COUNTER.fetch_add(1, Ordering::Relaxed);
    let token = format!("{nanos:x}{seq:x}");
    let expected_path = format!("/movie/{token}");
    let url = format!("http://127.0.0.1:{port}{expected_path}");

    let shutdown = Arc::new(AtomicBool::new(false));
    let shutdown_clone = Arc::clone(&shutdown);
    let path_clone = path.clone();
    let expected_clone = expected_path.clone();
    let mime_clone = mime_type.clone();

    thread::spawn(move || {
        for incoming in listener.incoming() {
            if shutdown_clone.load(Ordering::SeqCst) {
                break;
            }
            if let Ok(conn) = incoming {
                let fp = path_clone.clone();
                let ep = expected_clone.clone();
                let mt = mime_clone.clone();
                let sd = Arc::clone(&shutdown_clone);
                thread::spawn(move || {
                    handle_movie_http_client(conn, &fp, &ep, &mt, file_size, &sd);
                });
            }
        }
    });

    if let Ok(mut guard) = state.local_stream.lock() {
        *guard = Some(LocalStreamHandle { shutdown, port });
    }

    Ok(LocalMovieServerInfo {
        url,
        file_name,
        file_size,
        mime_type,
    })
}

#[tauri::command]
fn stop_local_movie_server(state: State<'_, TranscodeState>) -> Result<(), String> {
    stop_local_stream(&state);
    Ok(())
}

#[tauri::command]
async fn pick_movie_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let file = app
        .dialog()
        .file()
        .set_title("Select a local movie to stream")
        .add_filter(
            "Video Files",
            &["mp4", "mkv", "mov", "avi", "webm", "m4v"],
        )
        .blocking_pick_file();

    Ok(file.map(|p| p.to_string()))
}

#[tauri::command]
fn check_ffmpeg_available(app: tauri::AppHandle) -> FfmpegStatus {
    let ffmpeg = find_binary("ffmpeg", &app);
    let ffprobe = find_binary("ffprobe", &app);

    let version = ffmpeg.as_ref().and_then(|bin| {
        let mut cmd = Command::new(bin);
        cmd.arg("-version");
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let out = cmd.output().ok()?;
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .next()
            .map(|s| s.to_string())
    });

    FfmpegStatus {
        ffmpeg_available: ffmpeg.is_some(),
        ffprobe_available: ffprobe.is_some(),
        ffmpeg_path: ffmpeg.map(|p| p.to_string_lossy().to_string()),
        ffprobe_path: ffprobe.map(|p| p.to_string_lossy().to_string()),
        version,
    }
}

#[tauri::command]
fn probe_movie_file(app: tauri::AppHandle, input_path: String) -> Result<MediaProbeResult, String> {
    if !Path::new(&input_path).is_file() {
        return Err("Selected movie file does not exist.".to_string());
    }

    let ffprobe = find_binary("ffprobe", &app)
        .ok_or_else(|| "ffprobe is not installed. Install FFmpeg to analyze MKV/AVI/HEVC movies.".to_string())?;

    let mut cmd = Command::new(ffprobe);
    cmd.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        &input_path,
    ]);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to execute ffprobe: {e}"))?;

    if !output.status.success() {
        return Err("ffprobe could not read this media file.".to_string());
    }

    let parsed: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Invalid ffprobe output: {e}"))?;

    let streams = parsed
        .get("streams")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut video_codec = String::new();
    let mut audio_codec = String::new();
    let mut width = 0u32;
    let mut height = 0u32;
    let mut fps = 0f64;

    for s in streams {
        match s.get("codec_type").and_then(|v| v.as_str()) {
            Some("video") if video_codec.is_empty() => {
                video_codec = s
                    .get("codec_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                width = s.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                height = s.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                if let Some(rate) = s.get("r_frame_rate").and_then(|v| v.as_str()) {
                    let parts: Vec<&str> = rate.split('/').collect();
                    if parts.len() == 2 {
                        let num: f64 = parts[0].parse().unwrap_or(0.0);
                        let den: f64 = parts[1].parse().unwrap_or(1.0);
                        if den > 0.0 {
                            fps = num / den;
                        }
                    }
                }
            }
            Some("audio") if audio_codec.is_empty() => {
                audio_codec = s
                    .get("codec_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
            }
            _ => {}
        }
    }

    let format = parsed.get("format");
    let container = format
        .and_then(|f| f.get("format_name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let duration_sec = format
        .and_then(|f| f.get("duration"))
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let size_bytes = fs::metadata(&input_path).map(|m| m.len()).unwrap_or(0);

    Ok(MediaProbeResult {
        file_path: input_path,
        container,
        duration_sec,
        width,
        height,
        video_codec,
        audio_codec,
        fps,
        size_bytes,
    })
}

#[tauri::command]
fn start_movie_transcode(
    app: tauri::AppHandle,
    state: State<'_, TranscodeState>,
    req: TranscodeRequest,
) -> Result<TranscodeStarted, String> {
    if !Path::new(&req.input_path).is_file() {
        return Err("Selected movie file does not exist.".to_string());
    }

    let ffmpeg = find_binary("ffmpeg", &app)
        .ok_or_else(|| "FFmpeg is not installed. Bundle ffmpeg.exe or install FFmpeg on PATH.".to_string())?;

    // Stop and remove any previous ephemeral transcode directory first
    cleanup_transcode(&state);

    let session_dir = std::env::temp_dir().join(format!(
        "privateroom-hls-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    fs::create_dir_all(&session_dir)
        .map_err(|e| format!("Failed to create temporary HLS folder: {e}"))?;

    let (target_h, bitrate_k, fps, audio_k) = match req.tier.as_str() {
        "480p" => (480, 1000, 24, 80),
        "1080p" => (1080, 4000, 30, 128),
        _ => (720, 2000, 30, 112),
    };
    let maxrate_k = (bitrate_k as f64 * 1.15) as u32;
    let bufsize_k = bitrate_k * 2;
    let gop = fps * 2;

    let playlist_path = session_dir.join("playlist.m3u8");
    let segment_pattern = session_dir.join("seg_%05d.ts");

    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "warning", "-y"]);

    if let Some(start) = req.start_time_sec {
        if start > 0.0 {
            cmd.args(["-ss", &format!("{start:.2}")]);
        }
    }

    cmd.args(["-i", &req.input_path]);

    if req.copy_video.unwrap_or(false) {
        cmd.args(["-c:v", "copy"]);
    } else {
        cmd.args([
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-tune",
            "zerolatency",
            "-pix_fmt",
            "yuv420p",
            "-vf",
            &format!("scale=-2:'min({target_h},ih)'"),
            "-r",
            &fps.to_string(),
            "-g",
            &gop.to_string(),
            "-keyint_min",
            &gop.to_string(),
            "-sc_threshold",
            "0",
            "-b:v",
            &format!("{bitrate_k}k"),
            "-maxrate",
            &format!("{maxrate_k}k"),
            "-bufsize",
            &format!("{bufsize_k}k"),
        ]);
    }

    if req.copy_audio.unwrap_or(false) {
        cmd.args(["-c:a", "copy"]);
    } else {
        cmd.args([
            "-c:a",
            "aac",
            "-b:a",
            &format!("{audio_k}k"),
            "-ac",
            "2",
            "-ar",
            "48000",
        ]);
    }

    cmd.args([
        "-f",
        "hls",
        "-hls_time",
        "4",
        "-hls_list_size",
        "12",
        "-hls_flags",
        "delete_segments+append_list+omit_endlist",
        "-hls_segment_filename",
        &segment_pattern.to_string_lossy(),
        &playlist_path.to_string_lossy(),
    ])
    .stdout(Stdio::null())
    .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start FFmpeg: {e}"))?;
    let pid = child.id();

    if let Ok(mut guard) = state.child.lock() {
        *guard = Some(child);
    }
    if let Ok(mut dir_guard) = state.output_dir.lock() {
        *dir_guard = Some(session_dir.clone());
    }

    Ok(TranscodeStarted {
        output_dir: session_dir.to_string_lossy().to_string(),
        playlist_path: playlist_path.to_string_lossy().to_string(),
        pid,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SmartMovieStreamInfo {
    url: String,
    file_name: String,
    file_size: u64,
    mime_type: String,
    mode: String,
    duration_sec: f64,
    video_codec: String,
    audio_codec: String,
    audio_channels: u32,
    start_time_sec: f64,
}

fn parse_duration_text(raw: &str) -> Option<f64> {
    let s = raw.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("N/A") {
        return None;
    }
    if let Ok(val) = s.parse::<f64>() {
        if val.is_finite() && val > 0.0 {
            return Some(val);
        }
    }
    // Parse MKV/WebM tag durations like "02:25:10.528000000"
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() == 3 {
        let h = parts[0].trim().parse::<f64>().ok()?;
        let m = parts[1].trim().parse::<f64>().ok()?;
        let sec = parts[2].trim().parse::<f64>().ok()?;
        let total = h * 3600.0 + m * 60.0 + sec;
        if total.is_finite() && total > 0.0 {
            return Some(total);
        }
    }
    None
}

fn parse_ffprobe_duration(parsed: &serde_json::Value) -> f64 {
    if let Some(d) = parsed
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|v| v.as_str())
        .and_then(parse_duration_text)
    {
        return d;
    }
    let mut best = 0.0f64;
    if let Some(tags) = parsed.get("format").and_then(|f| f.get("tags")).and_then(|t| t.as_object()) {
        for (k, v) in tags {
            if k.eq_ignore_ascii_case("duration") {
                if let Some(d) = v.as_str().and_then(parse_duration_text) {
                    best = best.max(d);
                }
            }
        }
    }
    if let Some(streams) = parsed.get("streams").and_then(|v| v.as_array()) {
        for s in streams {
            if let Some(d) = s.get("duration").and_then(|v| v.as_str()).and_then(parse_duration_text) {
                best = best.max(d);
            }
            if let Some(tags) = s.get("tags").and_then(|t| t.as_object()) {
                for (k, v) in tags {
                    if k.to_ascii_lowercase().starts_with("duration") {
                        if let Some(d) = v.as_str().and_then(parse_duration_text) {
                            best = best.max(d);
                        }
                    }
                }
            }
        }
    }
    best
}

fn probe_codecs_quick(
    app: &tauri::AppHandle,
    input_path: &str,
) -> Option<(String, String, String, u32, u32, f64)> {
    let ffprobe = find_binary("ffprobe", app)?;
    let mut cmd = Command::new(ffprobe);
    cmd.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        input_path,
    ]);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let parsed: serde_json::Value = serde_json::from_slice(&output.stdout).ok()?;
    let streams = parsed.get("streams").and_then(|v| v.as_array())?;
    let mut v_codec = String::new();
    let mut pix_fmt = String::new();
    let mut height = 0u32;
    let mut a_codec = String::new();
    let mut a_channels = 0u32;

    for s in streams {
        match s.get("codec_type").and_then(|v| v.as_str()) {
            Some("video") if v_codec.is_empty() => {
                v_codec = s
                    .get("codec_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                pix_fmt = s
                    .get("pix_fmt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                height = s.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            }
            Some("audio") if a_codec.is_empty() => {
                a_codec = s
                    .get("codec_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                a_channels = s.get("channels").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            }
            _ => {}
        }
    }
    let duration_sec = parse_ffprobe_duration(&parsed);

    Some((v_codec, pix_fmt, a_codec, a_channels, height, duration_sec))
}

fn spawn_ffmpeg_pipe(
    ffmpeg: &Path,
    input_path: &str,
    start_time_sec: f64,
    copy_video: bool,
    copy_audio: bool,
) -> Result<Child, String> {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error"]);
    if start_time_sec > 0.5 {
        cmd.args(["-ss", &format!("{start_time_sec:.2}")]);
    }
    cmd.args(["-i", input_path, "-map", "0:v:0", "-map", "0:a:0?"]);
    if copy_video {
        cmd.args(["-c:v", "copy"]);
    } else {
        cmd.args([
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
            "-crf",
            "22",
            "-pix_fmt",
            "yuv420p",
            "-vf",
            "scale=-2:'min(1080,ih)'",
            "-g",
            "48",
            "-keyint_min",
            "48",
            "-sc_threshold",
            "0",
        ]);
    }
    if copy_audio {
        cmd.args(["-c:a", "copy"]);
    } else {
        cmd.args([
            "-c:a",
            "aac",
            "-ac",
            "2",
            "-ar",
            "48000",
            "-b:a",
            "192k",
            "-af",
            "aresample=async=1:first_pts=0",
        ]);
    }
    cmd.args([
        "-avoid_negative_ts",
        "make_zero",
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
        "-f",
        "mp4",
        "pipe:1",
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd.spawn()
        .map_err(|e| format!("Failed to start FFmpeg live compatibility stream: {e}"))
}

#[tauri::command]
fn start_smart_movie_stream(
    app: tauri::AppHandle,
    state: State<'_, TranscodeState>,
    file_path: String,
    start_time_sec: Option<f64>,
) -> Result<SmartMovieStreamInfo, String> {
    let path = PathBuf::from(&file_path);
    if !path.is_file() {
        return Err("Selected movie file does not exist.".to_string());
    }
    let metadata =
        fs::metadata(&path).map_err(|e| format!("Could not read movie file metadata: {e}"))?;
    let file_size = metadata.len();
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "movie".to_string());
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let start_sec = start_time_sec.unwrap_or(0.0).max(0.0);

    let probed = probe_codecs_quick(&app, &file_path);
    let (v_codec, pix_fmt, a_codec, a_channels, height, duration_sec) = probed
        .clone()
        .unwrap_or_else(|| (String::new(), String::new(), String::new(), 0, 0, 0.0));

    let is_mp4_like = matches!(ext.as_str(), "mp4" | "m4v" | "mov");
    let is_webm = ext == "webm";
    let video_ok = (v_codec == "h264" || v_codec == "avc1")
        && (pix_fmt.is_empty() || pix_fmt == "yuv420p" || pix_fmt == "yuvj420p")
        && height <= 1080;
    let audio_ok = a_codec.is_empty()
        || ((a_codec == "aac" || a_codec == "mp4a") && a_channels <= 2);

    let direct_compatible = (is_webm && a_channels <= 2) || (is_mp4_like && video_ok && audio_ok);

    // Fast path: 0% CPU direct disk Range server when already WebView2-safe & stereo
    if direct_compatible || (probed.is_none() && (is_mp4_like || is_webm)) {
        let direct = start_local_movie_server(state, file_path)?;
        return Ok(SmartMovieStreamInfo {
            url: direct.url,
            file_name: direct.file_name,
            file_size: direct.file_size,
            mime_type: direct.mime_type,
            mode: "direct".to_string(),
            duration_sec,
            video_codec: v_codec,
            audio_codec: a_codec,
            audio_channels: a_channels,
            start_time_sec: 0.0,
        });
    }

    // Compatibility path: use bundled FFmpeg to remux/transcode HEVC/MKV/AC3/EAC3/5.1 -> H.264 + stereo AAC live!
    let ffmpeg = find_binary("ffmpeg", &app).ok_or_else(|| {
        "This movie uses an unsupported codec (e.g. HEVC/MKV/Dolby AC3) and FFmpeg was not found.".to_string()
    })?;

    stop_local_stream(&state);
    if let Ok(mut guard) = state.child.lock() {
        if let Some(mut old_child) = guard.take() {
            let _ = old_child.kill();
            let _ = old_child.wait();
        }
    }

    let copy_video = video_ok;
    let copy_audio = audio_ok && !a_codec.is_empty();
    let mode = if copy_video { "remux" } else { "transcode" }.to_string();

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Could not bind local compatibility stream port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Could not read local port: {e}"))?
        .port();

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = STREAM_COUNTER.fetch_add(1, Ordering::Relaxed);
    let token = format!("{nanos:x}{seq:x}");
    let expected_path = format!("/live/{token}");
    let url = format!("http://127.0.0.1:{port}{expected_path}");

    let shutdown = Arc::new(AtomicBool::new(false));
    let shutdown_clone = Arc::clone(&shutdown);
    let expected_clone = expected_path.clone();
    let file_path_clone = file_path.clone();
    let ffmpeg_clone = ffmpeg.clone();

    thread::spawn(move || {
        for incoming in listener.incoming() {
            if shutdown_clone.load(Ordering::SeqCst) {
                break;
            }
            let Ok(mut stream) = incoming else { continue };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let mut req_buf = Vec::with_capacity(1024);
            let mut tmp = [0u8; 1024];
            loop {
                match stream.read(&mut tmp) {
                    Ok(0) => break,
                    Ok(n) => {
                        req_buf.extend_from_slice(&tmp[..n]);
                        if req_buf.windows(4).any(|w| w == b"\r\n\r\n") || req_buf.len() >= 16384 {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            let req_text = String::from_utf8_lossy(&req_buf);
            let first_line = req_text.lines().next().unwrap_or("");
            let mut parts = first_line.split_whitespace();
            let method = parts.next().unwrap_or("");
            let target = parts.next().unwrap_or("").split('?').next().unwrap_or("");

            let cors_headers = "Access-Control-Allow-Origin: *\r\n\
Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
Access-Control-Allow-Headers: Range, Content-Type\r\n\
Cache-Control: no-store\r\n\
Connection: close\r\n";

            if method == "OPTIONS" {
                let _ = stream.write_all(format!("HTTP/1.1 204 No Content\r\n{cors_headers}\r\n").as_bytes());
                continue;
            }
            if target != expected_clone {
                let _ = stream.write_all(format!("HTTP/1.1 403 Forbidden\r\n{cors_headers}Content-Length: 0\r\n\r\n").as_bytes());
                continue;
            }
            if method == "HEAD" {
                let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\n{cors_headers}\r\n").as_bytes());
                continue;
            }

            let Ok(mut child) =
                spawn_ffmpeg_pipe(&ffmpeg_clone, &file_path_clone, start_sec, copy_video, copy_audio)
            else {
                let _ = stream.write_all(format!("HTTP/1.1 500 Internal Server Error\r\n{cors_headers}Content-Length: 0\r\n\r\n").as_bytes());
                continue;
            };

            let headers = format!("HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\n{cors_headers}\r\n");
            if stream.write_all(headers.as_bytes()).is_err() {
                let _ = child.kill();
                let _ = child.wait();
                continue;
            }

            if let Some(mut stdout) = child.stdout.take() {
                let mut buf = vec![0u8; 65536];
                while !shutdown_clone.load(Ordering::Relaxed) {
                    match stdout.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            if stream.write_all(&buf[..n]).is_err() {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    });

    if let Ok(mut guard) = state.local_stream.lock() {
        *guard = Some(LocalStreamHandle { shutdown, port });
    }

    Ok(SmartMovieStreamInfo {
        url,
        file_name,
        file_size,
        mime_type: "video/mp4".to_string(),
        mode,
        duration_sec,
        video_codec: v_codec,
        audio_codec: a_codec,
        audio_channels: a_channels,
        start_time_sec: start_sec,
    })
}

#[tauri::command]
fn stop_movie_transcode(state: State<'_, TranscodeState>) -> Result<(), String> {
    cleanup_transcode(&state);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(TranscodeState::default())
        .invoke_handler(tauri::generate_handler![
            pick_movie_file,
            start_local_movie_server,
            start_smart_movie_stream,
            stop_local_movie_server,
            check_ffmpeg_available,
            probe_movie_file,
            start_movie_transcode,
            stop_movie_transcode,
            generate_movie_segment,
            clear_segment_cache
        ])
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                let state = window.state::<TranscodeState>();
                cleanup_transcode(&state);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building PrivateRoom desktop application")
        .run(|app_handle, event| {
            if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
                let state = app_handle.state::<TranscodeState>();
                cleanup_transcode(&state);
            }
        });
}
