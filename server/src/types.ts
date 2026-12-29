export type ClosedReason = 'host-closed' | 'removed' | 'expired' | 'left' | 'not-found';

export type SyncStatus = 'synced' | 'adjusting' | 'buffering' | 'no-source';

export interface WatchPartyState {
  active: boolean;
  sourceType: 'url' | 'local';
  /** Direct http/https video URL (empty for host-streamed local files). */
  url: string;
  title: string;
  fileSize?: number;
  durationSec?: number;
  isPlaying: boolean;
  currentTime: number;
  playbackRate: number;
  updatedAt: number;
  updatedBy: string;
}

export interface ParticipantRecord {
  id: string;
  displayName: string;
  isHost: boolean;
  joinedAt: number;
  micEnabled: boolean;
  camEnabled: boolean;
  isScreenSharing: boolean;
  screenHasAudio: boolean;
  socketId: string | null;
  connected: boolean;
  lastSeenAt: number;
  syncStatus: SyncStatus;
  driftMs: number;
}

export interface PublicParticipant {
  id: string;
  displayName: string;
  isHost: boolean;
  joinedAt: number;
  micEnabled: boolean;
  camEnabled: boolean;
  isScreenSharing: boolean;
  screenHasAudio: boolean;
  connected: boolean;
  syncStatus: SyncStatus;
  driftMs: number;
}

export interface RoomRecord {
  id: string;
  name: string;
  nameKey: string;
  passwordHash: string;
  hostParticipantId: string;
  createdAt: number;
  expiresAt: number;
  locked: boolean;
  activeScreenSharerId: string | null;
  watchParty: WatchPartyState | null;
  participants: Record<string, ParticipantRecord>;
  /** Maps SHA-256 hash of ephemeral token -> participantId */
  tokenHashes: Record<string, string>;
}

export interface SessionLookup {
  roomId: string;
  participantId: string;
  isHost: boolean;
  expiresAt: number;
}

export function toPublicParticipant(p: ParticipantRecord): PublicParticipant {
  return {
    id: p.id,
    displayName: p.displayName,
    isHost: p.isHost,
    joinedAt: p.joinedAt,
    micEnabled: p.micEnabled,
    camEnabled: p.camEnabled,
    isScreenSharing: p.isScreenSharing,
    screenHasAudio: p.screenHasAudio,
    connected: p.connected,
    syncStatus: p.syncStatus || 'synced',
    driftMs: typeof p.driftMs === 'number' ? p.driftMs : 0,
  };
}

export interface RoomPublicState {
  roomId: string;
  roomName: string;
  locked: boolean;
  hostParticipantId: string;
  activeScreenSharerId: string | null;
  watchParty: WatchPartyState | null;
  createdAt: number;
  expiresAt: number;
  maxParticipants: number;
  mediaMode: 'webrtc' | 'livekit';
  participants: PublicParticipant[];
}
