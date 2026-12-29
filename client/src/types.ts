export type MediaMode = 'webrtc' | 'livekit';

export type ClosedReason = 'host-closed' | 'removed' | 'expired' | 'left' | 'not-found';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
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
  /** Kept strictly in React memory for the host to copy/share separately; cleared on exit. */
  hostPassword?: string;
}

export type SyncStatus = 'synced' | 'adjusting' | 'buffering' | 'no-source';

export type ViewingMode = 'grid' | 'watch-party' | 'screen-share';

export type QualityTier = '480p' | '720p' | '1080p' | 'auto';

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

export interface NetworkStats {
  rttMs: number | null;
  packetLossPct: number | null;
  sendBitrateKbps: number;
  recvBitrateKbps: number;
  totalDataBytes: number;
  effectiveTier: Exclude<QualityTier, 'auto'>;
  sampleTimestamp: number;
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

export interface RemoteMediaStreams {
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  movieStream: MediaStream | null;
}

export interface ToastNotice {
  id: string;
  type: 'info' | 'warning' | 'error' | 'success';
  message: string;
}
