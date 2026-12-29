use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{Manager, RunEvent, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

struct TranscodeState {
    child: Mutex<Option<Child>>,
    output_dir: Mutex<Option<PathBuf>>,
}

impl Default for TranscodeState {
    fn default() -> Self {
        Self {
            child: Mutex::new(None),
            output_dir: Mutex::new(None),
        }
    }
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

fn cleanup_transcode(state: &TranscodeState) {
    if let Ok(mut guard) = state.child.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    if let Ok(mut dir_guard) = state.output_dir.lock() {
        if let Some(dir) = dir_guard.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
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
            check_ffmpeg_available,
            probe_movie_file,
            start_movie_transcode,
            stop_movie_transcode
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
