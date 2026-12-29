export type MediaMode = 'webrtc' | 'livekit';

export type ClosedReason = 'host-closed' | 'removed' | 'expired' | 'left' | 'not-found';

export type SyncStatus = 'synced' | 'adjusting' | 'buffering' | 'no-source';

export type QualityTier = '480p' | '720p' | '1080p' | 'auto';

export type ConcreteQualityTier = Exclude<QualityTier, 'auto'>;

export type BufferMode = 'data-saver' | 'balanced' | 'smooth';

export interface BufferModeConfig {
  mode: BufferMode;
  label: string;
  description: string;
  minInitialBufferSec: number;
  targetBufferAheadSec: number;
  defaultQuality: QualityTier;
  /** Rough estimated data rate at default quality for display only (MB/min). */
  approxMbPerMin: number;
}

export interface SegmentManifest {
  movieSessionId: string;
  title: string;
  durationSec: number;
  segmentDurationSec: number;
  totalSegments: number;
  maxQuality: ConcreteQualityTier;
  availableTiers: ConcreteQualityTier[];
  seekEpoch: number;
  /** Init segment URL/id for fMP4 MSE playback (null for HLS MPEG-TS). */
  mimeCodec: string;
  createdAt: number;
}

export interface ParticipantBufferState {
  participantId: string;
  bufferedAheadSec: number;
  targetBufferSec: number;
  ready: boolean;
  bufferMode: BufferMode;
  qualityTier: QualityTier;
  activeTier: ConcreteQualityTier;
  downloadedBytes: number;
  downloadKbps: number;
  wifiOnly: boolean;
  pausedForCellular: boolean;
}

export type PlatformKind = 'web' | 'desktop' | 'android';

export type MovieSourceType = 'url' | 'local' | 'stream';

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface WatchPartyState {
  active: boolean;
  sourceType: MovieSourceType;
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
  mediaMode: MediaMode;
  participants: PublicParticipant[];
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
  /** Kept strictly in memory on the host device to copy/share separately; wiped on exit. */
  hostPassword?: string;
}

export interface CreateRoomInput {
  roomName: string;
  password: string;
  displayName: string;
}

export interface JoinRoomInput {
  roomName: string;
  password: string;
  displayName: string;
}

export interface MediaProbeResult {
  filePath: string;
  container: string;
  durationSec: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
  fps: number;
  sizeBytes: number;
}

export interface ServerConfigInfo {
  mediaMode: MediaMode;
  iceServers: IceServerConfig[];
  turnConfigured: boolean;
  livekitUrl: string | null;
  maxParticipants: number;
}

export interface ServerHealthInfo {
  status: 'ok';
  mediaMode: MediaMode;
  turnConfigured: boolean;
  storeBackend: 'memory' | 'redis';
  activeRooms: number;
}
