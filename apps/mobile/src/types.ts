export type MediaMode = 'webrtc' | 'livekit';

export type ClosedReason = 'host-closed' | 'removed' | 'expired' | 'left' | 'not-found';

export type SyncStatus = 'synced' | 'adjusting' | 'buffering' | 'no-source';

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface WatchPartyState {
  active: boolean;
  sourceType: 'url' | 'local';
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

export interface Participant {
  id: string;
  displayName: string;
  isHost: boolean;
  joinedAt: number;
  micEnabled: boolean;
  camEnabled: boolean;
  isScreenSharing: boolean;
  screenHasAudio: boolean;
  connected: boolean;
  syncStatus?: SyncStatus;
  driftMs?: number;
}

export interface RoomSession {
  roomId: string;
  roomName: string;
  participantId: string;
  displayName: string;
  isHost: boolean;
  sessionToken: string;
  expiresAt: number;
  mediaMode: MediaMode;
  maxParticipants: number;
  iceServers: IceServerConfig[];
  turnConfigured: boolean;
  livekitUrl: string | null;
  livekitToken: string | null;
  /** Kept strictly in RAM on the host device so credentials can be shared separately. */
  hostPassword?: string;
}
