import cors from 'cors';
import crypto from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessToken } from 'livekit-server-sdk';
import { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { config } from './config.js';
import {
  generateId,
  generateSessionToken,
  hashPassword,
  hashToken,
  normalizeRoomKey,
  verifyPassword,
} from './crypto.js';
import { attachSignaling } from './signaling.js';
import { createRoomStore } from './store.js';
import type { ParticipantRecord, RoomRecord } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const createRoomSchema = z.object({
  roomName: z
    .string()
    .trim()
    .min(2, 'Room name must be at least 2 characters.')
    .max(60, 'Room name must be at most 60 characters.'),
  password: z
    .string()
    .min(4, 'Room password must be at least 4 characters.')
    .max(128, 'Room password is too long.'),
  displayName: z
    .string()
    .trim()
    .min(1, 'Please enter your display name.')
    .max(40, 'Display name must be at most 40 characters.'),
});

const joinRoomSchema = z.object({
  roomName: z
    .string()
    .trim()
    .min(1, 'Please enter the exact room name.')
    .max(60, 'Room name is invalid.'),
  password: z.string().min(1, 'Please enter the room password.').max(128),
  displayName: z
    .string()
    .trim()
    .min(1, 'Please enter your display name.')
    .max(40, 'Display name must be at most 40 characters.'),
});

const downloadVerifySchema = z.object({
  username: z.string().trim().min(1, 'Please enter username.').max(100),
  password: z.string().min(1, 'Please enter password.').max(200),
});

function timingSafeTextEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function getDownloadSigningKey(): Buffer {
  const seed =
    config.downloadGate.tokenSecret ||
    config.livekit.apiSecret ||
    config.downloadGate.passwordHash ||
    config.downloadGate.password ||
    'priwatch-fallback-ephemeral';
  return crypto.createHash('sha256').update(`priwatch-dl-v1:${seed}`, 'utf8').digest();
}

function createDownloadToken(ttlSec = 900): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = `${exp}.${nonce}`;
  const sig = crypto
    .createHmac('sha256', getDownloadSigningKey())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyDownloadToken(raw: string | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const parts = raw.trim().split('.');
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  if (!/^[a-f0-9]{24}$/.test(nonce)) return false;
  const payload = `${expStr}.${nonce}`;
  const expected = crypto
    .createHmac('sha256', getDownloadSigningKey())
    .update(payload)
    .digest('base64url');
  return timingSafeTextEqual(sig, expected);
}

function verifyDownloadPassword(input: string): boolean {
  // Prefer scrypt hash ("saltHex:hashHex") when DOWNLOAD_PASSWORD_HASH is configured
  if (config.downloadGate.passwordHash) {
    const parts = config.downloadGate.passwordHash.split(':');
    if (parts.length === 2) {
      const [saltHex, hashHex] = parts;
      try {
        const expected = Buffer.from(hashHex, 'hex');
        const derived = crypto.scryptSync(input, saltHex, expected.length);
        if (derived.length === expected.length && crypto.timingSafeEqual(derived, expected)) {
          return true;
        }
      } catch {
        return false;
      }
    }
    return false;
  }
  return timingSafeTextEqual(input, config.downloadGate.password);
}

interface CachedReleaseInfo {
  fetchedAt: number;
  version: string;
  windowsVersion: string;
  androidVersion: string;
  windowsAssetId: number | null;
  androidAssetId: number | null;
  windowsSizeBytes: number | null;
  androidSizeBytes: number | null;
}

let releaseCache: CachedReleaseInfo | null = null;

function githubApiHeaders(accept = 'application/vnd.github+json'): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    'User-Agent': 'Priwatch-Backend/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (config.githubReleaseToken) {
    headers.Authorization = `Bearer ${config.githubReleaseToken}`;
  }
  return headers;
}

async function fetchLatestReleaseInfo(force = false): Promise<CachedReleaseInfo | null> {
  if (!config.githubRepo) return null;
  if (!force && releaseCache && Date.now() - releaseCache.fetchedAt < 60_000) {
    return releaseCache;
  }
  type GhAsset = { id?: number; name?: string; size?: number };
  type GhRelease = { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: GhAsset[] };

  const res = await fetch(
    `https://api.github.com/repos/${config.githubRepo}/releases?per_page=5`,
    { headers: githubApiHeaders() }
  );
  if (!res.ok) {
    return releaseCache;
  }
  const releases = (await res.json()) as GhRelease[];
  if (!Array.isArray(releases)) return releaseCache;
  const published = releases.filter((r) => !r.draft && !r.prerelease);
  if (published.length === 0) return releaseCache;

  let windowsAssetId: number | null = null;
  let windowsSizeBytes: number | null = null;
  let windowsVersion = '';
  let androidAssetId: number | null = null;
  let androidSizeBytes: number | null = null;
  let androidVersion = '';

  for (const rel of published) {
    const ver = (rel.tag_name || '').trim().replace(/^v/i, '');
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    if (windowsAssetId === null) {
      const win = assets.find((a) => /Priwatch-Setup\.exe$/i.test(a.name || '') && typeof a.id === 'number');
      if (win && typeof win.id === 'number') {
        windowsAssetId = win.id;
        windowsSizeBytes = typeof win.size === 'number' ? win.size : null;
        windowsVersion = ver;
      }
    }
    if (androidAssetId === null) {
      const apk = assets.find((a) => /Priwatch\.apk$/i.test(a.name || '') && typeof a.id === 'number');
      if (apk && typeof apk.id === 'number') {
        androidAssetId = apk.id;
        androidSizeBytes = typeof apk.size === 'number' ? apk.size : null;
        androidVersion = ver;
      }
    }
    if (windowsAssetId !== null && androidAssetId !== null) break;
  }

  const topVersion = (published[0]?.tag_name || windowsVersion || androidVersion).trim().replace(/^v/i, '');
  releaseCache = {
    fetchedAt: Date.now(),
    version: topVersion,
    windowsVersion: windowsVersion || topVersion,
    androidVersion: androidVersion || topVersion,
    windowsAssetId,
    androidAssetId,
    windowsSizeBytes,
    androidSizeBytes,
  };
  return releaseCache;
}

const NATIVE_APP_ORIGINS = new Set([
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
]);

function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  if (NATIVE_APP_ORIGINS.has(origin)) return true;
  if (config.clientOrigins.includes('*')) return true;
  if (config.clientOrigins.includes(origin)) return true;

  // In development, allow LAN origins (http/https on local private IP ranges) so Android testing works seamlessly
  if (config.isDev) {
    try {
      const parsed = new URL(origin);
      const host = parsed.hostname;
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        /^192\.168\.\d+\.\d+$/.test(host) ||
        /^10\.\d+\.\d+\.\d+$/.test(host) ||
        /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host)
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

async function createLivekitToken(
  roomId: string,
  participantId: string,
  displayName: string,
  isHost: boolean
): Promise<string | undefined> {
  if (!config.livekit.enabled) return undefined;

  const at = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, {
    identity: participantId,
    name: displayName,
    ttl: config.roomTtlSeconds,
    metadata: JSON.stringify({ isHost }),
  });

  at.addGrant({
    roomJoin: true,
    room: roomId,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    roomAdmin: isHost,
  });

  return await at.toJwt();
}

async function main() {
  const app = express();
  app.set('trust proxy', 1);

  const store = createRoomStore(config.redisUrl);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    })
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (isOriginAllowed(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Origin not allowed by CORS'));
        }
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '64kb' }));

  // Disable caching on API responses so no room metadata is ever cached
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  const roomCreateLimiter = rateLimit({
    windowMs: 60_000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many room creation attempts. Please wait a moment.' },
  });

  const roomJoinLimiter = rateLimit({
    windowMs: 60_000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many join attempts. Please wait a moment before trying again.' },
  });

  const downloadVerifyLimiter = rateLimit({
    windowMs: 60_000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait a minute and try again.' },
  });

  app.post('/api/download/verify', downloadVerifyLimiter, (req, res) => {
    const parsed = downloadVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input.' });
      return;
    }
    if (!config.downloadGate.enabled) {
      res.status(503).json({
        error: 'Download credentials are not configured on the server yet (set DOWNLOAD_USERNAME and DOWNLOAD_PASSWORD on Render).',
      });
      return;
    }
    const userOk = timingSafeTextEqual(parsed.data.username, config.downloadGate.username);
    const passOk = verifyDownloadPassword(parsed.data.password);
    if (!userOk || !passOk) {
      res.status(401).json({ error: 'Incorrect username or password.' });
      return;
    }
    const expiresInSec = 900;
    const token = createDownloadToken(expiresInSec);
    res.json({ ok: true, token, expiresInSec });
  });

  // Safe public version metadata ONLY (no download URLs or tokens leaked) — works on private GitHub repos!
  app.get('/api/releases/latest', async (_req, res) => {
    try {
      const info = await fetchLatestReleaseInfo();
      if (!info) {
        res.status(503).json({ error: 'Release metadata temporarily unavailable.' });
        return;
      }
      res.json({
        version: info.version,
        windowsVersion: info.windowsVersion,
        androidVersion: info.androidVersion,
        windowsSizeBytes: info.windowsSizeBytes,
        androidSizeBytes: info.androidSizeBytes,
      });
    } catch {
      res.status(503).json({ error: 'Release metadata temporarily unavailable.' });
    }
  });

  const extractDownloadToken = (req: express.Request): string | undefined => {
    const auth = req.headers.authorization;
    if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
    const q = req.query.token;
    return typeof q === 'string' ? q.trim() : undefined;
  };

  app.get('/api/download/releases', async (req, res) => {
    const token = extractDownloadToken(req);
    if (!verifyDownloadToken(token)) {
      res.status(401).json({ error: 'Session expired. Please sign in again to download.' });
      return;
    }
    try {
      const info = await fetchLatestReleaseInfo();
      if (!info) {
        res.status(503).json({ error: 'No published releases found. Check GITHUB_RELEASE_TOKEN on Render.' });
        return;
      }
      const encToken = encodeURIComponent(token!);
      const base = `${req.protocol}://${req.get('host')}`;
      res.json({
        version: info.version,
        windowsVersion: info.windowsVersion,
        androidVersion: info.androidVersion,
        windowsSizeBytes: info.windowsSizeBytes,
        androidSizeBytes: info.androidSizeBytes,
        windowsUrl: info.windowsAssetId ? `${base}/api/download/asset/windows?token=${encToken}` : null,
        androidUrl: info.androidAssetId ? `${base}/api/download/asset/android?token=${encToken}` : null,
      });
    } catch {
      res.status(503).json({ error: 'Could not load release info from GitHub.' });
    }
  });

  app.get('/api/download/asset/:platform', async (req, res) => {
    const token = extractDownloadToken(req);
    if (!verifyDownloadToken(token)) {
      res.status(401).send('Unauthorized or expired download link. Please sign in again.');
      return;
    }
    const platform = req.params.platform;
    if (platform !== 'windows' && platform !== 'android') {
      res.status(404).send('Unknown installer platform.');
      return;
    }
    try {
      const info = await fetchLatestReleaseInfo();
      const assetId = platform === 'windows' ? info?.windowsAssetId : info?.androidAssetId;
      const filename = platform === 'windows' ? 'Priwatch-Setup.exe' : 'Priwatch.apk';
      if (!assetId) {
        res.status(404).send('Installer asset not found.');
        return;
      }
      const ghRes = await fetch(
        `https://api.github.com/repos/${config.githubRepo}/releases/assets/${assetId}`,
        {
          headers: githubApiHeaders('application/octet-stream'),
          redirect: 'manual',
        }
      );
      // GitHub returns 302 to a short-lived signed CDN URL — zero Render bandwidth & zero token leaked!
      const location = ghRes.headers.get('location');
      if (location && ghRes.status >= 300 && ghRes.status < 400) {
        res.redirect(302, location);
        return;
      }
      if (!ghRes.ok || !ghRes.body) {
        res.status(502).send('Failed to fetch installer from GitHub Releases.');
        return;
      }
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader(
        'Content-Type',
        platform === 'windows' ? 'application/vnd.microsoft.portable-executable' : 'application/vnd.android.package-archive'
      );
      const reader = ghRes.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
    } catch {
      res.status(502).send('Download proxy failed. Please try again.');
    }
  });

  app.get('/api/health', async (_req, res) => {
    const activeRooms = await store.getActiveRoomCount();
    res.json({
      status: 'ok',
      mediaMode: config.mediaMode,
      turnConfigured: config.turnConfigured,
      storeBackend: store.backend,
      activeRooms,
    });
  });

  app.get('/api/config', (_req, res) => {
    res.json({
      mediaMode: config.mediaMode,
      iceServers: config.iceServers,
      turnConfigured: config.turnConfigured,
      livekitUrl: config.livekit.enabled ? config.livekit.url : null,
      maxParticipants: config.maxParticipants,
    });
  });

  // Create a new temporary private room
  app.post('/api/rooms', roomCreateLimiter, async (req, res) => {
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid room details.',
      });
      return;
    }

    const { roomName, password, displayName } = parsed.data;
    const nameKey = normalizeRoomKey(roomName);
    const now = Date.now();
    const expiresAt = now + config.roomTtlSeconds * 1000;
    const roomId = generateId();
    const hostParticipantId = generateId();
    const sessionToken = generateSessionToken();
    const passwordHash = await hashPassword(password);

    const hostParticipant: ParticipantRecord = {
      id: hostParticipantId,
      displayName,
      isHost: true,
      joinedAt: now,
      micEnabled: true,
      camEnabled: true,
      isScreenSharing: false,
      screenHasAudio: false,
      socketId: null,
      connected: false,
      lastSeenAt: now,
      syncStatus: 'synced',
      driftMs: 0,
    };

    const room: RoomRecord = {
      id: roomId,
      name: roomName,
      nameKey,
      passwordHash,
      hostParticipantId,
      createdAt: now,
      expiresAt,
      locked: false,
      activeScreenSharerId: null,
      watchParty: null,
      participants: {
        [hostParticipantId]: hostParticipant,
      },
      tokenHashes: {
        [hashToken(sessionToken)]: hostParticipantId,
      },
    };

    const created = await store.createRoom(room, config.roomTtlSeconds);
    if (!created) {
      res.status(409).json({
        error: 'A room with this exact name is already active. Please choose a different room name.',
      });
      return;
    }

    await store.registerToken(
      sessionToken,
      {
        roomId,
        participantId: hostParticipantId,
        isHost: true,
        expiresAt,
      },
      config.roomTtlSeconds
    );

    const livekitToken = await createLivekitToken(roomId, hostParticipantId, displayName, true);

    res.status(201).json({
      roomId,
      roomName,
      participantId: hostParticipantId,
      displayName,
      isHost: true,
      sessionToken,
      expiresAt,
      mediaMode: config.mediaMode,
      maxParticipants: config.maxParticipants,
      iceServers: config.iceServers,
      turnConfigured: config.turnConfigured,
      livekitUrl: config.livekit.enabled ? config.livekit.url : null,
      livekitToken: livekitToken || null,
    });
  });

  // Join an existing room with exact room name & password
  app.post('/api/rooms/join', roomJoinLimiter, async (req, res) => {
    const parsed = joinRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid join details.',
      });
      return;
    }

    const { roomName, password, displayName } = parsed.data;
    const nameKey = normalizeRoomKey(roomName);
    const room = await store.getRoomByNameKey(nameKey);

    if (!room) {
      res.status(404).json({
        error: 'Room not found. It may not exist or has already been closed.',
      });
      return;
    }

    const passwordMatches = await verifyPassword(password, room.passwordHash);
    if (!passwordMatches) {
      res.status(401).json({
        error: 'Incorrect room password. Please check the password and try again.',
      });
      return;
    }

    if (room.locked) {
      res.status(403).json({
        error: 'This room is currently locked by the host.',
      });
      return;
    }

    const activeCount = Object.keys(room.participants).length;
    if (activeCount >= config.maxParticipants) {
      res.status(403).json({
        error: `This room has reached its maximum capacity of ${config.maxParticipants} participants.`,
      });
      return;
    }

    const now = Date.now();
    const participantId = generateId();
    const sessionToken = generateSessionToken();

    const participant: ParticipantRecord = {
      id: participantId,
      displayName,
      isHost: false,
      joinedAt: now,
      micEnabled: true,
      camEnabled: true,
      isScreenSharing: false,
      screenHasAudio: false,
      socketId: null,
      connected: false,
      lastSeenAt: now,
      syncStatus: 'synced',
      driftMs: 0,
    };

    room.participants[participantId] = participant;
    room.tokenHashes[hashToken(sessionToken)] = participantId;
    await store.saveRoom(room);

    const remainingTtl = Math.max(60, Math.ceil((room.expiresAt - now) / 1000));
    await store.registerToken(
      sessionToken,
      {
        roomId: room.id,
        participantId,
        isHost: false,
        expiresAt: room.expiresAt,
      },
      remainingTtl
    );

    const livekitToken = await createLivekitToken(room.id, participantId, displayName, false);

    res.json({
      roomId: room.id,
      roomName: room.name,
      participantId,
      displayName,
      isHost: false,
      sessionToken,
      expiresAt: room.expiresAt,
      mediaMode: config.mediaMode,
      maxParticipants: config.maxParticipants,
      iceServers: config.iceServers,
      turnConfigured: config.turnConfigured,
      livekitUrl: config.livekit.enabled ? config.livekit.url : null,
      livekitToken: livekitToken || null,
    });
  });

  // Optionally serve the built frontend in single-container production deploys
  if (config.serveStatic) {
    const clientDist = path.resolve(__dirname, '../../client/dist');
    app.use(
      express.static(clientDist, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin(origin, callback) {
        if (isOriginAllowed(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Origin not allowed by CORS'));
        }
      },
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    pingInterval: 15_000,
    pingTimeout: 10_000,
  });

  const signaling = attachSignaling(io, store);

  httpServer.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[PrivateRoom] Server listening on http://0.0.0.0:${config.port} (mode=${config.mediaMode}, turn=${config.turnConfigured}, store=${store.backend})`
    );
  });

  const shutdown = async () => {
    console.log('[PrivateRoom] Shutting down cleanly...');
    signaling.close();
    io.close();
    await store.close();
    httpServer.close(() => process.exit(0));
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[PrivateRoom] Fatal startup error:', err);
  process.exit(1);
});
