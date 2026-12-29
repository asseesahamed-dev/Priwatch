import type { SyncStatus, WatchPartyState } from './types.js';

export type SyncAction =
  | { type: 'hold'; targetTime: number; driftSec: number; driftMs: number; status: SyncStatus }
  | {
      type: 'nudge';
      targetTime: number;
      driftSec: number;
      driftMs: number;
      playbackRate: number;
      status: SyncStatus;
    }
  | {
      type: 'seek';
      targetTime: number;
      driftSec: number;
      driftMs: number;
      playbackRate: number;
      status: SyncStatus;
    };

export interface SyncThresholds {
  /** Drift below this value is ignored so playback remains untouched (default 0.35s). */
  holdThresholdSec?: number;
  /** Drift above this value triggers a clean hard seek instead of rate nudge (default 1.8s). */
  seekThresholdSec?: number;
  /** Maximum gentle playbackRate adjustment ratio when catching up/slowing down (default 0.06 = 6%). */
  nudgeFactor?: number;
}

/**
 * Estimates the host's authoritative playback position in seconds right now,
 * compensating for measured WebSocket clock offset (estimatedServerNow - localNow).
 */
export function computeTargetPlaybackTime(
  watchParty: Pick<WatchPartyState, 'currentTime' | 'isPlaying' | 'playbackRate' | 'updatedAt'>,
  localNowMs: number,
  clockOffsetMs: number
): number {
  const serverNowMs = localNowMs + clockOffsetMs;
  const elapsedSec = watchParty.isPlaying
    ? Math.max(0, (serverNowMs - watchParty.updatedAt) / 1000) * watchParty.playbackRate
    : 0;
  return Math.max(0, watchParty.currentTime + elapsedSec);
}

/**
 * Determines the least disruptive synchronization action to align a viewer's
 * player with the host without constantly seeking or interrupting playback.
 */
export function computeSyncAction(
  watchParty: Pick<WatchPartyState, 'currentTime' | 'isPlaying' | 'playbackRate' | 'updatedAt'>,
  viewerCurrentTimeSec: number,
  localNowMs: number,
  clockOffsetMs: number,
  thresholds: SyncThresholds = {}
): SyncAction {
  const holdThreshold = thresholds.holdThresholdSec ?? 0.35;
  const seekThreshold = thresholds.seekThresholdSec ?? 1.8;
  const nudgeFactor = thresholds.nudgeFactor ?? 0.06;

  const targetTime = computeTargetPlaybackTime(watchParty, localNowMs, clockOffsetMs);
  const driftSec = targetTime - viewerCurrentTimeSec;
  const absDrift = Math.abs(driftSec);
  const driftMs = Math.round(driftSec * 1000);

  if (absDrift > seekThreshold) {
    return {
      type: 'seek',
      targetTime,
      driftSec,
      driftMs,
      playbackRate: watchParty.playbackRate,
      status: 'adjusting',
    };
  }

  if (absDrift >= holdThreshold && watchParty.isPlaying) {
    const multiplier = driftSec > 0 ? 1 + nudgeFactor : 1 - nudgeFactor;
    return {
      type: 'nudge',
      targetTime,
      driftSec,
      driftMs,
      playbackRate: Number((watchParty.playbackRate * multiplier).toFixed(3)),
      status: 'adjusting',
    };
  }

  return {
    type: 'hold',
    targetTime,
    driftSec,
    driftMs,
    status: 'synced',
  };
}
