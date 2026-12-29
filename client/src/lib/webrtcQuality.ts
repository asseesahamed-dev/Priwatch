import type { QualityTier } from '../types';

export type ConcreteQualityTier = Exclude<QualityTier, 'auto'>;

export interface EncodingPreset {
  maxBitrate: number;
  maxFramerate?: number;
  degradationPreference?: RTCDegradationPreference;
  priority?: 'very-low' | 'low' | 'medium' | 'high';
}

export interface ScreenQualityProfile {
  label: string;
  shortLabel: string;
  description: string;
  capture: {
    width: number;
    height: number;
    frameRate: number;
  };
  screenVideo: EncodingPreset;
  screenAudio: EncodingPreset;
  cameraVideo: EncodingPreset;
  cameraThumbnailDuringMovie: EncodingPreset;
  micAudio: EncodingPreset;
}

/**
 * Configurable movie-optimized WebRTC quality targets (not guaranteed bitrates).
 * Screen sharing uses 24-30 FPS for smooth movie motion while conserving bandwidth.
 * Movie audio is prioritized over participant video streams.
 */
export const QUALITY_PROFILES: Record<ConcreteQualityTier, ScreenQualityProfile> = {
  '480p': {
    label: '480p – Data Saver',
    shortLabel: '480p',
    description: 'Target ~1 Mbps · lowest internet data usage',
    capture: { width: 854, height: 480, frameRate: 24 },
    screenVideo: {
      maxBitrate: 1_000_000, // ~1.0 Mbps target — ultra smooth low-data mode
      maxFramerate: 24,
      degradationPreference: 'balanced',
      priority: 'medium',
    },
    screenAudio: {
      maxBitrate: 80_000, // Clear stereo movie audio prioritized over cameras
      priority: 'high',
    },
    cameraVideo: {
      maxBitrate: 320_000,
      maxFramerate: 18,
      degradationPreference: 'balanced',
      priority: 'low',
    },
    cameraThumbnailDuringMovie: {
      maxBitrate: 120_000,
      maxFramerate: 12,
      degradationPreference: 'balanced',
      priority: 'very-low',
    },
    micAudio: {
      maxBitrate: 28_000,
      priority: 'high',
    },
  },
  '720p': {
    label: '720p – Recommended',
    shortLabel: '720p',
    description: 'Target ~2 Mbps · best balance of movie clarity & data',
    capture: { width: 1280, height: 720, frameRate: 30 },
    screenVideo: {
      maxBitrate: 2_200_000, // ~2.2 Mbps sweet spot for smooth, crisp 720p 24fps VP8 movies
      maxFramerate: 24,
      degradationPreference: 'balanced',
      priority: 'medium',
    },
    screenAudio: {
      maxBitrate: 112_000,
      priority: 'high',
    },
    cameraVideo: {
      maxBitrate: 550_000,
      maxFramerate: 24,
      degradationPreference: 'balanced',
      priority: 'low',
    },
    cameraThumbnailDuringMovie: {
      maxBitrate: 180_000,
      maxFramerate: 15,
      degradationPreference: 'balanced',
      priority: 'very-low',
    },
    micAudio: {
      maxBitrate: 32_000,
      priority: 'high',
    },
  },
  '1080p': {
    label: '1080p – High Quality',
    shortLabel: '1080p',
    description: 'Target ~4 Mbps · crisp HD movie sharing',
    capture: { width: 1920, height: 1080, frameRate: 30 },
    screenVideo: {
      maxBitrate: 3_800_000, // ~3.8 Mbps sharp 1080p 24fps without overloading software VP8 CPU
      maxFramerate: 24,
      degradationPreference: 'balanced',
      priority: 'medium',
    },
    screenAudio: {
      maxBitrate: 128_000,
      priority: 'high',
    },
    cameraVideo: {
      maxBitrate: 700_000,
      maxFramerate: 24,
      degradationPreference: 'balanced',
      priority: 'low',
    },
    cameraThumbnailDuringMovie: {
      maxBitrate: 220_000,
      maxFramerate: 15,
      degradationPreference: 'balanced',
      priority: 'very-low',
    },
    micAudio: {
      maxBitrate: 36_000,
      priority: 'high',
    },
  },
};

export const QUALITY_TIER_OPTIONS: { value: QualityTier; label: string; hint: string }[] = [
  { value: '480p', label: '480p – Data Saver', hint: '~1 Mbps target' },
  { value: '720p', label: '720p – Recommended', hint: '~2 Mbps target' },
  { value: '1080p', label: '1080p – High Quality', hint: '~4 Mbps target' },
  { value: 'auto', label: 'Auto – Adaptive', hint: 'Adjusts to network' },
];

/**
 * Safely applies bitrate/fps/degradation/network-priority parameters to an RTCRtpSender.
 * Prioritizes movie audio over video streams where supported by the browser.
 */
export async function applySenderEncoding(
  sender: RTCRtpSender,
  preset: EncodingPreset
): Promise<void> {
  if (!sender || typeof sender.getParameters !== 'function') return;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    const enc = params.encodings[0] as RTCRtpEncodingParameters & {
      priority?: string;
      networkPriority?: string;
    };
    enc.maxBitrate = preset.maxBitrate;
    if (preset.maxFramerate !== undefined && sender.track?.kind === 'video') {
      enc.maxFramerate = preset.maxFramerate;
    }
    if (preset.priority) {
      enc.priority = preset.priority;
      enc.networkPriority = preset.priority;
    }
    if (preset.degradationPreference && sender.track?.kind === 'video') {
      params.degradationPreference = preset.degradationPreference;
    }
    await sender.setParameters(params);
  } catch {
    // Some browsers ignore optional RTCRtpEncodingParameters fields
  }
}

/**
 * Tunes Opus SDP fmtp lines with DTX (silence suppression saves significant data),
 * in-band FEC (clearer audio on packet loss), and target bitrate.
 */
export function tuneSdpForQuality(
  sdp: string,
  options: { maxAudioBitrate?: number; enableStereo?: boolean } = {}
): string {
  if (!sdp) return sdp;
  const maxAudio = options.maxAudioBitrate ?? 112_000;
  const stereo = options.enableStereo ? 1 : 0;

  const lines = sdp.split('\r\n');
  let opusPayload: string | null = null;

  for (const line of lines) {
    const match = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
    if (match) {
      opusPayload = match[1];
      break;
    }
  }

  if (!opusPayload) return sdp;

  const fmtpPrefix = `a=fmtp:${opusPayload} `;
  let updated = false;

  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith(fmtpPrefix)) {
      const existing = lines[i].slice(fmtpPrefix.length);
      const map = new Map<string, string>();
      for (const part of existing.split(';')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const eq = trimmed.indexOf('=');
        if (eq > 0) {
          map.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
        }
      }
      // Use DTX only for voice calls; keep stereo movie/music audio continuous so quiet scenes aren't clipped
      map.set('usedtx', stereo ? '0' : '1');
      map.set('useinbandfec', '1');
      map.set('minptime', '10');
      map.set('maxaveragebitrate', String(maxAudio));
      if (stereo) {
        map.set('stereo', '1');
        map.set('sprop-stereo', '1');
      }
      lines[i] = `${fmtpPrefix}${Array.from(map.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join(';')}`;
      updated = true;
      break;
    }
  }

  if (!updated) {
    const rtpmapIdx = lines.findIndex((l) =>
      new RegExp(`^a=rtpmap:${opusPayload}\\s+opus/48000`, 'i').test(l)
    );
    if (rtpmapIdx >= 0) {
      lines.splice(
        rtpmapIdx + 1,
        0,
        `${fmtpPrefix}minptime=10;useinbandfec=1;usedtx=1;maxaveragebitrate=${maxAudio}${
          stereo ? ';stereo=1;sprop-stereo=1' : ''
        }`
      );
    }
  }

  return lines.join('\r\n');
}

export function setTrackContentHint(
  track: MediaStreamTrack | undefined,
  hint: 'detail' | 'motion' | 'speech' | 'music'
): void {
  if (!track) return;
  try {
    if ('contentHint' in track) {
      (track as MediaStreamTrack & { contentHint: string }).contentHint = hint;
    }
  } catch {
    // Browser may not support contentHint
  }
}

export function formatResolutionLabel(height: number): string | null {
  if (height >= 2000) return '4K';
  if (height >= 1400) return '1440p';
  if (height >= 1000) return '1080p';
  if (height >= 680) return '720p';
  if (height >= 450) return '480p';
  if (height > 0) return `${height}p`;
  return null;
}

export function formatDataBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatBitrate(kbps: number): string {
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(2)} Mbps`;
  return `${Math.round(kbps)} kbps`;
}

/**
 * Given measured network RTT and packet loss, picks the recommended next
 * adaptive quality tier. Steps down quickly on congestion, recovers cautiously.
 */
export function computeAdaptiveTier(
  current: ConcreteQualityTier,
  rttMs: number | null,
  packetLossPct: number | null,
  stableStreak: number
): ConcreteQualityTier {
  const highLoss = packetLossPct !== null && packetLossPct >= 5;
  const medLoss = packetLossPct !== null && packetLossPct >= 2.5;
  // Tolerate normal intercontinental LiveKit Cloud latency (120–240ms) without throttling fast connections
  const highRtt = rttMs !== null && rttMs >= 400;
  const medRtt = rttMs !== null && rttMs >= 280;

  // Step down promptly only on genuine packet loss or severe congestion
  if (highLoss || highRtt) {
    return '480p';
  }
  if (medLoss || medRtt) {
    return current === '1080p' ? '720p' : current;
  }

  // Step back up smoothly to sharp 1080p after ~10 seconds of clean samples
  if (
    stableStreak >= 4 &&
    (packetLossPct === null || packetLossPct < 1.5) &&
    (rttMs === null || rttMs < 240)
  ) {
    if (current === '480p') return '720p';
    if (current === '720p') return '1080p';
  }
  return current;
}
