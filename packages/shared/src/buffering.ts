import type {
  BufferMode,
  BufferModeConfig,
  ConcreteQualityTier,
} from './types.js';

/**
 * Shared buffering mode presets for Windows Desktop, Android, and Web.
 * - Data Saver: 30–60s buffer, 480p default (~1 Mbps / ~7.5 MB/min)
 * - Balanced: 1–2 min buffer, adaptive quality
 * - Smooth Watch: up to 5 min (300s) ahead, adaptive quality
 */
export const BUFFER_MODE_CONFIGS: Record<BufferMode, BufferModeConfig> = {
  'data-saver': {
    mode: 'data-saver',
    label: 'Data Saver',
    description: '30–60s buffer · 480p · lowest data usage',
    minInitialBufferSec: 16,
    targetBufferAheadSec: 60,
    defaultQuality: '480p',
    approxMbPerMin: 7.5,
  },
  balanced: {
    mode: 'balanced',
    label: 'Balanced',
    description: '1–2 min buffer · adaptive quality',
    minInitialBufferSec: 20,
    targetBufferAheadSec: 120,
    defaultQuality: 'auto',
    approxMbPerMin: 16,
  },
  smooth: {
    mode: 'smooth',
    label: 'Smooth Watch',
    description: 'Up to 5 min buffer · adaptive quality',
    minInitialBufferSec: 24,
    targetBufferAheadSec: 300,
    defaultQuality: 'auto',
    approxMbPerMin: 24,
  },
};

export const BUFFER_MODE_LIST: BufferModeConfig[] = [
  BUFFER_MODE_CONFIGS['data-saver'],
  BUFFER_MODE_CONFIGS.balanced,
  BUFFER_MODE_CONFIGS.smooth,
];

const TIER_ORDER: ConcreteQualityTier[] = ['480p', '720p', '1080p'];

/**
 * Returns the concrete quality tiers allowed for a participant given the host's max quality.
 * E.g. if host shares 1080p -> ['480p', '720p', '1080p']; if 720p -> ['480p', '720p'].
 */
export function getAllowedQualityTiers(
  maxQuality: ConcreteQualityTier
): ConcreteQualityTier[] {
  const idx = TIER_ORDER.indexOf(maxQuality);
  if (idx < 0) return ['480p', '720p'];
  return TIER_ORDER.slice(0, idx + 1);
}

export function clampTierToMax(
  requested: ConcreteQualityTier,
  maxQuality: ConcreteQualityTier
): ConcreteQualityTier {
  const maxIdx = TIER_ORDER.indexOf(maxQuality);
  const reqIdx = TIER_ORDER.indexOf(requested);
  if (maxIdx < 0) return requested;
  if (reqIdx < 0) return maxQuality;
  return reqIdx <= maxIdx ? requested : maxQuality;
}

/**
 * Chooses the best segment quality tier for a participant based on measured
 * download throughput (kbps), current buffered seconds, and host ceiling.
 */
export function selectAdaptiveSegmentTier(params: {
  measuredKbps: number;
  bufferedAheadSec: number;
  currentTier: ConcreteQualityTier;
  maxQuality: ConcreteQualityTier;
}): ConcreteQualityTier {
  const { measuredKbps, bufferedAheadSec, currentTier, maxQuality } = params;
  const allowed = getAllowedQualityTiers(maxQuality);

  // If buffer is critically low, drop immediately to protect smooth playback
  if (bufferedAheadSec < 8) {
    return '480p';
  }

  // Require comfortable headroom above segment bitrate so download stays ahead of playback
  let desired: ConcreteQualityTier = '480p';
  if (measuredKbps >= 5200 && allowed.includes('1080p')) {
    desired = '1080p';
  } else if (measuredKbps >= 2800 && allowed.includes('720p')) {
    desired = '720p';
  } else {
    desired = '480p';
  }

  // Avoid jumping upward aggressively if buffer is still building
  if (
    TIER_ORDER.indexOf(desired) > TIER_ORDER.indexOf(currentTier) &&
    bufferedAheadSec < 20
  ) {
    return clampTierToMax(currentTier, maxQuality);
  }

  return clampTierToMax(desired, maxQuality);
}

/**
 * Formats approximate MB/min or total buffered MB for UI display.
 */
export function estimateBufferBytes(
  durationSec: number,
  tier: ConcreteQualityTier
): number {
  const bitrateBps =
    tier === '1080p' ? 3_928_000 : tier === '720p' ? 2_312_000 : 1_080_000;
  return Math.round((durationSec * bitrateBps) / 8);
}
