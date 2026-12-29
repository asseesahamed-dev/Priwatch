import type { ConcreteQualityTier, QualityTier } from './types.js';

export interface EncodingTarget {
  maxBitrate: number;
  maxFramerate?: number;
  audioBitrateKbps: number;
  width: number;
  height: number;
  label: string;
  description: string;
}

/**
 * Shared configurable quality targets for Windows Desktop (Tauri/FFmpeg),
 * Android (React Native), and Web clients. Targets are not guaranteed bitrates.
 */
export const MOVIE_QUALITY_TARGETS: Record<ConcreteQualityTier, EncodingTarget> = {
  '480p': {
    maxBitrate: 1_000_000, // ~1 Mbps
    maxFramerate: 24,
    audioBitrateKbps: 80,
    width: 854,
    height: 480,
    label: '480p – Data Saver',
    description: 'Target ~1 Mbps · lowest mobile/internet data usage',
  },
  '720p': {
    maxBitrate: 2_000_000, // ~2 Mbps
    maxFramerate: 30,
    audioBitrateKbps: 112,
    width: 1280,
    height: 720,
    label: '720p – Recommended',
    description: 'Target ~2 Mbps · best balance of movie clarity and data',
  },
  '1080p': {
    maxBitrate: 4_000_000, // ~4 Mbps
    maxFramerate: 30,
    audioBitrateKbps: 128,
    width: 1920,
    height: 1080,
    label: '1080p – High Quality',
    description: 'Target ~4 Mbps · crisp HD movie playback',
  },
};

export const QUALITY_TIER_LIST: { value: QualityTier; label: string; hint: string }[] = [
  { value: '480p', label: '480p – Data Saver', hint: '~1 Mbps target' },
  { value: '720p', label: '720p – Recommended', hint: '~2 Mbps target' },
  { value: '1080p', label: '1080p – High Quality', hint: '~4 Mbps target' },
  { value: 'auto', label: 'Auto – Adaptive', hint: 'Adjusts to network' },
];

/**
 * Selects next adaptive quality tier based on measured RTT and packet loss.
 * Drops promptly under congestion to protect audio/playback; recovers cautiously.
 */
export function computeAdaptiveQualityTier(
  current: ConcreteQualityTier,
  rttMs: number | null,
  packetLossPct: number | null,
  stableStreak: number
): ConcreteQualityTier {
  const highLoss = packetLossPct !== null && packetLossPct >= 5;
  const medLoss = packetLossPct !== null && packetLossPct >= 2.5;
  const highRtt = rttMs !== null && rttMs >= 260;
  const medRtt = rttMs !== null && rttMs >= 160;

  if (highLoss || highRtt) return '480p';
  if (medLoss || medRtt) return current === '1080p' ? '720p' : current;

  if (
    stableStreak >= 6 &&
    (packetLossPct === null || packetLossPct < 1) &&
    (rttMs === null || rttMs < 110)
  ) {
    if (current === '480p') return '720p';
    if (current === '720p') return '1080p';
  }
  return current;
}
