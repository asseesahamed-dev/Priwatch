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
    const passOk = timingSafeTextEqual(parsed.data.password, config.downloadGate.password);
    if (!userOk || !passOk) {
      res.status(401).json({ error: 'Incorrect username or password.' });
      return;
    }
    res.json({ ok: true });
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
