export type MobileBufferMode = 'data-saver' | 'balanced' | 'smooth';
export type MobileQualityTier = '480p' | '720p' | '1080p' | 'auto';
export type MobileConcreteQuality = Exclude<MobileQualityTier, 'auto'>;

export const MOBILE_BUFFER_MODES: {
  mode: MobileBufferMode;
  label: string;
  desc: string;
  targetSec: number;
  approxMbPerMin: number;
}[] = [
  {
    mode: 'data-saver',
    label: 'Data Saver',
    desc: '30–60s buffer · 480p · lowest mobile data',
    targetSec: 60,
    approxMbPerMin: 7.5,
  },
  {
    mode: 'balanced',
    label: 'Balanced',
    desc: '1–2 min buffer · adaptive quality',
    targetSec: 120,
    approxMbPerMin: 16,
  },
  {
    mode: 'smooth',
    label: 'Smooth Watch',
    desc: 'Up to 5 min buffer · adaptive quality',
    targetSec: 300,
    approxMbPerMin: 24,
  },
];

export const ALLOWED_QUALITY_ORDER: MobileConcreteQuality[] = ['480p', '720p', '1080p'];

export function getAllowedMobileTiers(maxQuality: MobileConcreteQuality): MobileConcreteQuality[] {
  const idx = ALLOWED_QUALITY_ORDER.indexOf(maxQuality);
  return idx >= 0 ? ALLOWED_QUALITY_ORDER.slice(0, idx + 1) : ['480p', '720p'];
}

/**
 * Purely ephemeral in-memory segment registry for Android.
 * Automatically cleared whenever leaving or closing a room.
 */
export class MobileEphemeralCache {
  private entries = new Map<string, number>(); // key -> byteLength
  private totalBytes = 0;

  record(epoch: number, index: number, bytes: number): void {
    const key = `${epoch}:${index}`;
    const prev = this.entries.get(key) || 0;
    this.entries.set(key, bytes);
    this.totalBytes += bytes - prev;
  }

  getTotalBytes(): number {
    return this.totalBytes;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}
