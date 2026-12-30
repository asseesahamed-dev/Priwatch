import dotenv from 'dotenv';

dotenv.config();

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

function parseList(value: string | undefined, fallback: string[] = []): string[] {
  if (!value) return fallback;
  return value
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

const nodeEnv = process.env.NODE_ENV || 'development';
const isDev = nodeEnv !== 'production';

const stunUrls = parseList(process.env.STUN_URLS, [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun2.l.google.com:19302',
]);

const turnUrls = parseList(process.env.TURN_URLS);
const turnUsername = process.env.TURN_USERNAME?.trim();
const turnCredential = process.env.TURN_CREDENTIAL?.trim();

const iceServers: IceServerConfig[] = [];
if (stunUrls.length > 0) {
  iceServers.push({ urls: stunUrls });
}
if (turnUrls.length > 0 && turnUsername && turnCredential) {
  iceServers.push({
    urls: turnUrls,
    username: turnUsername,
    credential: turnCredential,
  });
}

const livekitUrl = process.env.LIVEKIT_URL?.trim();
const livekitApiKey = process.env.LIVEKIT_API_KEY?.trim();
const livekitApiSecret = process.env.LIVEKIT_API_SECRET?.trim();
const livekitEnabled = Boolean(livekitUrl && livekitApiKey && livekitApiSecret);

const defaultDevOrigins = [
  'http://localhost:5173',
  'https://localhost:5173',
  'http://127.0.0.1:5173',
  'https://127.0.0.1:5173',
];
const clientOrigins = parseList(process.env.CLIENT_ORIGINS, isDev ? defaultDevOrigins : []);

if (!isDev) {
  if (clientOrigins.length === 0) {
    console.warn(
      '[config] WARNING: CLIENT_ORIGINS is not set in production. Set CLIENT_ORIGINS to your Vercel HTTPS URL (e.g. https://privateroom.vercel.app).'
    );
  }
  if (!livekitEnabled && turnUrls.length === 0) {
    console.warn(
      '[config] WARNING: Neither LiveKit Cloud nor TURN credentials are configured. Users on mobile data or restrictive NATs may fail to connect.'
    );
  }
  if (livekitEnabled && livekitUrl && !/^wss?:\/\//i.test(livekitUrl) && !/^https:\/\//i.test(livekitUrl)) {
    console.warn('[config] WARNING: LIVEKIT_URL should begin with wss:// for secure global connections.');
  }
}

export const config = {
  port: Number(process.env.PORT || 4000),
  nodeEnv,
  isDev,
  clientOrigins,
  roomTtlSeconds: Number(process.env.ROOM_TTL_SECONDS || 21600), // 6 hours (covers 5-hour movies with headroom)
  emptyRoomGraceSeconds: Number(process.env.EMPTY_ROOM_GRACE_SECONDS || 120),
  hostReconnectGraceSeconds: Number(process.env.HOST_RECONNECT_GRACE_SECONDS || 300), // 5-min blip grace
  participantReconnectGraceSeconds: Number(process.env.PARTICIPANT_RECONNECT_GRACE_SECONDS || 180), // 3-min blip grace
  maxParticipantsP2P: Number(process.env.MAX_PARTICIPANTS_P2P || 8),
  maxParticipantsSFU: Number(process.env.MAX_PARTICIPANTS_SFU || 50),
  redisUrl: process.env.REDIS_URL?.trim() || '',
  serveStatic: process.env.SERVE_STATIC === 'true',
  iceServers,
  turnConfigured: turnUrls.length > 0 && Boolean(turnUsername && turnCredential),
  livekit: {
    enabled: livekitEnabled,
    url: livekitUrl || '',
    apiKey: livekitApiKey || '',
    apiSecret: livekitApiSecret || '',
  },
  mediaMode: (livekitEnabled ? 'livekit' : 'webrtc') as 'livekit' | 'webrtc',
  maxParticipants: livekitEnabled
    ? Number(process.env.MAX_PARTICIPANTS_SFU || 50)
    : Number(process.env.MAX_PARTICIPANTS_P2P || 8),
  downloadGate: {
    enabled: Boolean(
      process.env.DOWNLOAD_USERNAME?.trim() &&
        (process.env.DOWNLOAD_PASSWORD || process.env.DOWNLOAD_PASSWORD_HASH?.trim())
    ),
    username: process.env.DOWNLOAD_USERNAME?.trim() || '',
    password: process.env.DOWNLOAD_PASSWORD || '',
    passwordHash: process.env.DOWNLOAD_PASSWORD_HASH?.trim() || '',
    tokenSecret: process.env.DOWNLOAD_TOKEN_SECRET?.trim() || '',
  },
  githubRepo: (process.env.GITHUB_REPO?.trim() || 'asseesahamed-dev/Priwatch')
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\/+$/, ''),
  githubReleaseToken: process.env.GITHUB_RELEASE_TOKEN?.trim() || '',
};
