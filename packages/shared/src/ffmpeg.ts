import { MOVIE_QUALITY_TARGETS } from './quality.js';
import type { ConcreteQualityTier, MediaProbeResult } from './types.js';

const BROWSER_SAFE_VIDEO_CODECS = new Set(['h264', 'avc1']);
const BROWSER_SAFE_AUDIO_CODECS = new Set(['aac', 'mp4a']);

export function needsVideoTranscode(probe: Pick<MediaProbeResult, 'videoCodec' | 'height'>, tier: ConcreteQualityTier): boolean {
  const codec = probe.videoCodec.toLowerCase();
  if (!BROWSER_SAFE_VIDEO_CODECS.has(codec)) return true;
  const target = MOVIE_QUALITY_TARGETS[tier];
  // Transcode down only if source exceeds chosen quality tier substantially
  return probe.height > target.height + 64;
}

export function needsAudioTranscode(probe: Pick<MediaProbeResult, 'audioCodec'>): boolean {
  const codec = probe.audioCodec.toLowerCase();
  return !BROWSER_SAFE_AUDIO_CODECS.has(codec);
}

export interface FfmpegHlsOptions {
  inputPath: string;
  outputDir: string;
  tier: ConcreteQualityTier;
  startTimeSec?: number;
  segmentDurationSec?: number;
  probe?: Pick<MediaProbeResult, 'videoCodec' | 'audioCodec' | 'height'>;
}

/**
 * Generates safe, efficient FFmpeg CLI arguments (array form — never shell-concatenated!)
 * to produce ephemeral H.264/AAC HLS segments locally on the host device.
 *
 * Automatically chooses zero-CPU stream copy (remux) when the source is already
 * H.264 + AAC at or below the requested resolution.
 */
export function buildFfmpegHlsArgs(options: FfmpegHlsOptions): string[] {
  const target = MOVIE_QUALITY_TARGETS[options.tier];
  const segmentSeconds = options.segmentDurationSec ?? 4;
  const startSec = options.startTimeSec && options.startTimeSec > 0 ? options.startTimeSec : 0;
  const copyVideo = options.probe ? !needsVideoTranscode(options.probe, options.tier) : false;
  const copyAudio = options.probe ? !needsAudioTranscode(options.probe) : false;

  const videoBitrateKbps = Math.round(target.maxBitrate / 1000);
  const maxRateKbps = Math.round(videoBitrateKbps * 1.15);
  const bufSizeKbps = videoBitrateKbps * 2;
  const fps = target.maxFramerate ?? 30;
  const gop = fps * 2; // Keyframe every 2s for crisp seeking & fast viewer startup

  const args: string[] = ['-hide_banner', '-loglevel', 'warning', '-y'];

  if (startSec > 0) {
    args.push('-ss', String(startSec));
  }

  args.push('-i', options.inputPath);

  if (copyVideo) {
    args.push('-c:v', 'copy');
  } else {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-tune',
      'zerolatency',
      '-pix_fmt',
      'yuv420p',
      '-vf',
      `scale=-2:'min(${target.height},ih)'`,
      '-r',
      String(fps),
      '-g',
      String(gop),
      '-keyint_min',
      String(gop),
      '-sc_threshold',
      '0',
      '-b:v',
      `${videoBitrateKbps}k`,
      '-maxrate',
      `${maxRateKbps}k`,
      '-bufsize',
      `${bufSizeKbps}k`
    );
  }

  if (copyAudio) {
    args.push('-c:a', 'copy');
  } else {
    args.push(
      '-c:a',
      'aac',
      '-b:a',
      `${target.audioBitrateKbps}k`,
      '-ac',
      '2',
      '-ar',
      '48000'
    );
  }

  const playlistPath = `${options.outputDir}/playlist.m3u8`;
  const segmentPattern = `${options.outputDir}/seg_%05d.ts`;

  args.push(
    '-f',
    'hls',
    '-hls_time',
    String(segmentSeconds),
    '-hls_list_size',
    '12',
    '-hls_flags',
    'delete_segments+append_list+omit_endlist',
    '-hls_segment_filename',
    segmentPattern,
    playlistPath
  );

  return args;
}

/**
 * Safe ffprobe CLI arguments returning JSON metadata for a local movie file.
 */
export function buildFfprobeArgs(inputPath: string): string[] {
  return [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    inputPath,
  ];
}
