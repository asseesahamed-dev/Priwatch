import type { ConcreteQualityTier, MediaProbeResult } from '@privateroom/shared';

interface TauriInternals {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export interface FfmpegStatus {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegPath: string | null;
  ffprobePath: string | null;
  version: string | null;
}

export interface TranscodeStarted {
  outputDir: string;
  playlistPath: string;
  pid: number;
}

export interface LocalMovieServerInfo {
  url: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
}

export interface SmartMovieStreamInfo extends LocalMovieServerInfo {
  mode: 'direct' | 'remux' | 'transcode';
  durationSec: number;
  videoCodec: string;
  audioCodec: string;
  audioChannels: number;
  startTimeSec: number;
}

export function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__?.invoke);
}

function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!window.__TAURI_INTERNALS__?.invoke) {
    return Promise.reject(new Error('Tauri desktop runtime is not available in a browser.'));
  }
  return window.__TAURI_INTERNALS__.invoke<T>(cmd, args);
}

export async function pickNativeMovieFile(): Promise<string | null> {
  return invoke<string | null>('pick_movie_file');
}

export async function startNativeLocalMovieServer(
  filePath: string
): Promise<LocalMovieServerInfo> {
  return invoke<LocalMovieServerInfo>('start_local_movie_server', { filePath });
}

export async function startNativeSmartMovieStream(
  filePath: string,
  startTimeSec = 0
): Promise<SmartMovieStreamInfo> {
  return invoke<SmartMovieStreamInfo>('start_smart_movie_stream', {
    filePath,
    startTimeSec,
  });
}

export async function stopNativeLocalMovieServer(): Promise<void> {
  return invoke<void>('stop_local_movie_server');
}

export async function checkNativeFfmpeg(): Promise<FfmpegStatus> {
  return invoke<FfmpegStatus>('check_ffmpeg_available');
}

export async function probeNativeMovie(inputPath: string): Promise<MediaProbeResult> {
  return invoke<MediaProbeResult>('probe_movie_file', { inputPath });
}

export async function startNativeTranscode(params: {
  inputPath: string;
  tier: ConcreteQualityTier;
  startTimeSec?: number;
  copyVideo?: boolean;
  copyAudio?: boolean;
}): Promise<TranscodeStarted> {
  return invoke<TranscodeStarted>('start_movie_transcode', { req: params });
}

export async function stopNativeTranscode(): Promise<void> {
  return invoke<void>('stop_movie_transcode');
}

export async function generateNativeMovieSegment(params: {
  sessionId: string;
  inputPath: string;
  tier: ConcreteQualityTier;
  segmentIndex: number;
  segmentDurationSec: number;
}): Promise<Uint8Array> {
  const bytes = await invoke<number[]>('generate_movie_segment', { req: params });
  return new Uint8Array(bytes);
}

export async function clearNativeSegmentCache(): Promise<void> {
  return invoke<void>('clear_segment_cache');
}
