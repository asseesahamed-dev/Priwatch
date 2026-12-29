import {
  BUFFER_MODE_CONFIGS,
  type BufferMode,
  type ConcreteQualityTier,
  type QualityTier,
  type SegmentManifest,
} from '@privateroom/shared';

export interface CachedSegment {
  index: number;
  tier: ConcreteQualityTier;
  epoch: number;
  data: Uint8Array;
  byteLength: number;
  storedAt: number;
}

/**
 * Purely ephemeral in-memory LRU cache for pre-buffered upcoming movie segments.
 * Never persists movie data to disk/cloud and wipes 100% on leave/close/unmount.
 */
export class EphemeralSegmentCache {
  private map = new Map<string, CachedSegment>();
  private maxBytes: number;
  private totalBytes = 0;

  constructor(maxBytes = 160 * 1024 * 1024) {
    this.maxBytes = maxBytes;
  }

  private key(epoch: number, index: number): string {
    return `${epoch}:${index}`;
  }

  has(epoch: number, index: number): boolean {
    return this.map.has(this.key(epoch, index));
  }

  get(epoch: number, index: number): CachedSegment | undefined {
    const k = this.key(epoch, index);
    const val = this.map.get(k);
    if (val) {
      // Touch LRU order
      this.map.delete(k);
      this.map.set(k, val);
    }
    return val;
  }

  set(seg: CachedSegment): void {
    const k = this.key(seg.epoch, seg.index);
    const existing = this.map.get(k);
    if (existing) {
      this.totalBytes -= existing.byteLength;
      this.map.delete(k);
    }
    this.map.set(k, seg);
    this.totalBytes += seg.byteLength;

    while (this.totalBytes > this.maxBytes && this.map.size > 1) {
      const oldestKey = this.map.keys().next().value as string | undefined;
      if (!oldestKey) break;
      const oldest = this.map.get(oldestKey);
      if (oldest) this.totalBytes -= oldest.byteLength;
      this.map.delete(oldestKey);
    }
  }

  /** Removes all cached segments behind `minIndex` or from an obsolete seek epoch. */
  evictBefore(epoch: number, minIndex: number): void {
    for (const [k, seg] of Array.from(this.map.entries())) {
      if (seg.epoch !== epoch || seg.index < minIndex) {
        this.totalBytes -= seg.byteLength;
        this.map.delete(k);
      }
    }
  }

  /** Returns continuous buffered seconds ahead starting at `startIndex`. */
  getBufferedAheadSec(
    epoch: number,
    startIndex: number,
    segmentDurationSec: number,
    totalSegments: number
  ): number {
    let count = 0;
    for (let i = startIndex; i < totalSegments; i += 1) {
      if (this.has(epoch, i)) count += 1;
      else break;
    }
    return count * segmentDurationSec;
  }

  getTotalBytes(): number {
    return this.totalBytes;
  }

  getSegmentCount(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }
}

/**
 * Returns true if the browser/device explicitly reports a cellular (mobile data) connection.
 * Used by the Wi-Fi only pre-buffer guard.
 */
export function isCellularConnection(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & {
    connection?: { type?: string; saveData?: boolean };
  }).connection;
  return conn?.type === 'cellular';
}

export function getBufferTargetSeconds(mode: BufferMode): number {
  return BUFFER_MODE_CONFIGS[mode].targetBufferAheadSec;
}

export function getBufferMinStartSeconds(mode: BufferMode): number {
  return BUFFER_MODE_CONFIGS[mode].minInitialBufferSec;
}

export const CHUNK_SLICE_BYTES = 16 * 1024; // 16 KB safe across all browser/Android SCTP stacks

export type ChunkControlMessage =
  | { type: 'req'; epoch: number; index: number; tier: ConcreteQualityTier }
  | { type: 'meta'; epoch: number; index: number; tier: ConcreteQualityTier; totalBytes: number }
  | { type: 'done'; epoch: number; index: number; tier: ConcreteQualityTier }
  | { type: 'err'; epoch: number; index: number; message: string };

/**
 * Reassembles binary slices received over an ordered DTLS-encrypted RTCDataChannel.
 */
export class ChunkReassembler {
  private activeMeta: { epoch: number; index: number; tier: ConcreteQualityTier; totalBytes: number } | null = null;
  private parts: Uint8Array[] = [];
  private receivedBytes = 0;
  private startedAt = 0;

  begin(meta: { epoch: number; index: number; tier: ConcreteQualityTier; totalBytes: number }): void {
    this.activeMeta = meta;
    this.parts = [];
    this.receivedBytes = 0;
    this.startedAt = performance.now();
  }

  pushBinary(chunk: ArrayBuffer): void {
    if (!this.activeMeta) return;
    const view = new Uint8Array(chunk);
    this.parts.push(view);
    this.receivedBytes += view.byteLength;
  }

  finish(): { segment: CachedSegment; kbps: number } | null {
    if (!this.activeMeta) return null;
    const out = new Uint8Array(this.receivedBytes);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.byteLength;
    }
    const elapsedSec = Math.max(0.05, (performance.now() - this.startedAt) / 1000);
    const kbps = Math.round((out.byteLength * 8) / (elapsedSec * 1000));
    const segment: CachedSegment = {
      index: this.activeMeta.index,
      tier: this.activeMeta.tier,
      epoch: this.activeMeta.epoch,
      data: out,
      byteLength: out.byteLength,
      storedAt: Date.now(),
    };
    this.reset();
    return { segment, kbps };
  }

  reset(): void {
    this.activeMeta = null;
    this.parts = [];
    this.receivedBytes = 0;
  }
}

/**
 * Slices a segment Uint8Array into 16 KB chunks over an open RTCDataChannel.
 */
export async function sendSegmentOverDataChannel(
  dc: RTCDataChannel,
  epoch: number,
  index: number,
  tier: ConcreteQualityTier,
  bytes: Uint8Array
): Promise<void> {
  if (dc.readyState !== 'open') return;
  const meta: ChunkControlMessage = {
    type: 'meta',
    epoch,
    index,
    tier,
    totalBytes: bytes.byteLength,
  };
  dc.send(JSON.stringify(meta));

  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SLICE_BYTES) {
    if (dc.readyState !== 'open') return;
    // Basic backpressure control so slow mobile viewers never overflow SCTP send buffer
    while (dc.bufferedAmount > 512 * 1024 && dc.readyState === 'open') {
      await new Promise((r) => setTimeout(r, 20));
    }
    const slice = bytes.slice(offset, Math.min(offset + CHUNK_SLICE_BYTES, bytes.byteLength));
    dc.send(slice);
  }

  if (dc.readyState === 'open') {
    const done: ChunkControlMessage = { type: 'done', epoch, index, tier };
    dc.send(JSON.stringify(done));
  }
}

export interface BufferUiState {
  manifest: SegmentManifest | null;
  bufferMode: BufferMode;
  qualityTier: QualityTier;
  activeTier: ConcreteQualityTier;
  bufferedAheadSec: number;
  targetBufferSec: number;
  downloadedBytes: number;
  downloadKbps: number;
  wifiOnly: boolean;
  pausedForCellular: boolean;
  ready: boolean;
}
