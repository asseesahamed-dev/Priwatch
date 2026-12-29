import type { Server, Socket } from 'socket.io';
import { config } from './config.js';
import type { EphemeralRoomStore } from './store.js';
import { isValidHttpUrl } from '@privateroom/shared';
import {
  toPublicParticipant,
  type RoomPublicState,
  type RoomRecord,
  type RoomSegmentManifest,
  type SyncStatus,
  type WatchPartyState,
} from './types.js';

interface SocketAuthData {
  roomId: string;
  participantId: string;
  isHost: boolean;
}

export function buildRoomPublicState(room: RoomRecord): RoomPublicState {
  return {
    roomId: room.id,
    roomName: room.name,
    locked: room.locked,
    hostParticipantId: room.hostParticipantId,
    activeScreenSharerId: room.activeScreenSharerId,
    watchParty: room.watchParty || null,
    bufferManifest: room.bufferManifest || null,
    createdAt: room.createdAt,
    expiresAt: room.expiresAt,
    maxParticipants: config.maxParticipants,
    mediaMode: config.mediaMode,
    participants: Object.values(room.participants).map(toPublicParticipant),
  };
}

export function attachSignaling(io: Server, store: EphemeralRoomStore) {
  // Timers for grace periods so brief network blips don't wipe out active rooms or drop users immediately
  const disconnectTimers = new Map<string, NodeJS.Timeout>();
  const emptyRoomTimers = new Map<string, NodeJS.Timeout>();
  // Guard against async disconnect handlers resurrecting a room while it is closing
  const closingRooms = new Set<string>();

  const clearDisconnectTimer = (roomId: string, participantId: string) => {
    const key = `${roomId}:${participantId}`;
    const existing = disconnectTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      disconnectTimers.delete(key);
    }
  };

  const clearEmptyRoomTimer = (roomId: string) => {
    const existing = emptyRoomTimers.get(roomId);
    if (existing) {
      clearTimeout(existing);
      emptyRoomTimers.delete(roomId);
    }
  };

  const closeRoomInternal = async (
    roomId: string,
    reason: 'host-closed' | 'expired'
  ) => {
    if (closingRooms.has(roomId)) return;
    closingRooms.add(roomId);

    clearEmptyRoomTimer(roomId);
    for (const key of disconnectTimers.keys()) {
      if (key.startsWith(`${roomId}:`)) {
        clearTimeout(disconnectTimers.get(key)!);
        disconnectTimers.delete(key);
      }
    }

    const room = await store.getRoomById(roomId);
    io.to(roomId).emit('room:closed', { reason });

    // Delete from store FIRST so concurrent disconnect events cannot re-save it
    if (room) {
      await store.deleteRoom(roomId);
    }

    // Disconnect every socket in this room
    const sockets = await io.in(roomId).fetchSockets();
    for (const s of sockets) {
      s.data.closing = true;
      s.leave(roomId);
      s.disconnect(true);
    }

    const clearGuard = setTimeout(() => closingRooms.delete(roomId), 5000);
    clearGuard.unref?.();
  };

  // Periodic sweep to guarantee expired or empty rooms are cleaned up promptly
  const sweepInterval = setInterval(async () => {
    try {
      const rooms = await store.getAllRooms();
      const now = Date.now();
      for (const room of rooms) {
        if (room.expiresAt <= now || Object.keys(room.participants).length === 0) {
          await closeRoomInternal(room.id, 'expired');
        }
      }
    } catch (err) {
      console.error('[sweep] Error cleaning up expired rooms:', err);
    }
  }, 30_000);
  sweepInterval.unref?.();

  // Authenticate every Socket.IO connection via ephemeral session token
  io.use(async (socket, next) => {
    try {
      const token =
        typeof socket.handshake.auth?.token === 'string'
          ? socket.handshake.auth.token
          : '';
      if (!token) {
        return next(new Error('AUTH_REQUIRED'));
      }

      const session = await store.getSessionByToken(token);
      if (!session) {
        return next(new Error('SESSION_INVALID'));
      }

      const room = await store.getRoomById(session.roomId);
      if (!room) {
        return next(new Error('ROOM_CLOSED'));
      }

      const participant = room.participants[session.participantId];
      if (!participant) {
        return next(new Error('PARTICIPANT_REMOVED'));
      }

      socket.data.auth = {
        roomId: session.roomId,
        participantId: session.participantId,
        isHost: participant.isHost,
      } satisfies SocketAuthData;

      return next();
    } catch (err) {
      console.error('[signaling] Auth error:', err);
      return next(new Error('AUTH_ERROR'));
    }
  });

  const findTargetSocket = async (roomId: string, targetParticipantId: string) => {
    const sockets = await io.in(roomId).fetchSockets();
    return sockets.find(
      (s) => (s.data.auth as SocketAuthData | undefined)?.participantId === targetParticipantId
    );
  };

  const removeParticipantCompletely = async (roomId: string, participantId: string) => {
    clearDisconnectTimer(roomId, participantId);
    const room = await store.getRoomById(roomId);
    if (!room) return;

    const participant = room.participants[participantId];
    if (!participant) return;

    // Revoke any token hashes belonging to this participant
    for (const [tokenHash, pid] of Object.entries(room.tokenHashes)) {
      if (pid === participantId) {
        delete room.tokenHashes[tokenHash];
        await store.revokeTokenHash(tokenHash);
      }
    }

    const wasScreenSharer = room.activeScreenSharerId === participantId;
    if (wasScreenSharer) {
      room.activeScreenSharerId = null;
    }

    delete room.participants[participantId];

    // If the host left permanently, close the room for everyone
    if (participant.isHost) {
      await store.saveRoom(room);
      await closeRoomInternal(roomId, 'host-closed');
      return;
    }

    await store.saveRoom(room);

    io.to(roomId).emit('participant:left', {
      participantId,
      activeScreenSharerId: room.activeScreenSharerId,
    });

    if (wasScreenSharer) {
      io.to(roomId).emit('room:screen-share-stopped', { participantId });
    }

    // If room is now completely empty, immediately delete the room and clear its room name
    if (Object.keys(room.participants).length === 0) {
      await closeRoomInternal(roomId, 'expired');
    }
  };

  io.on('connection', async (socket: Socket) => {
    const auth = socket.data.auth as SocketAuthData;
    const { roomId, participantId } = auth;

    const room = await store.getRoomById(roomId);
    if (!room || !room.participants[participantId]) {
      socket.emit('room:closed', { reason: 'expired' });
      socket.disconnect(true);
      return;
    }

    clearDisconnectTimer(roomId, participantId);
    clearEmptyRoomTimer(roomId);

    const participant = room.participants[participantId];
    const isReconnect = participant.socketId !== null && !participant.connected;
    participant.socketId = socket.id;
    participant.connected = true;
    participant.lastSeenAt = Date.now();
    await store.saveRoom(room);

    await socket.join(roomId);

    // Send full authorized room snapshot to connecting client
    socket.emit('room:state', {
      selfParticipantId: participantId,
      state: buildRoomPublicState(room),
    });

    // Notify everyone else (existing peers initiate offers or update status)
    socket.to(roomId).emit('participant:joined', {
      participant: toPublicParticipant(participant),
      isReconnect,
    });

    // --- Media state updates (mic / camera) ---
    socket.on(
      'media:state',
      async (payload: { micEnabled?: boolean; camEnabled?: boolean }) => {
        const currentRoom = await store.getRoomById(roomId);
        const me = currentRoom?.participants[participantId];
        if (!currentRoom || !me) return;

        if (typeof payload?.micEnabled === 'boolean') {
          me.micEnabled = payload.micEnabled;
        }
        if (typeof payload?.camEnabled === 'boolean') {
          me.camEnabled = payload.camEnabled;
        }
        me.lastSeenAt = Date.now();
        await store.saveRoom(currentRoom);

        io.to(roomId).emit('participant:updated', {
          participant: toPublicParticipant(me),
        });
      }
    );

    // --- Screen sharing coordination ---
    socket.on(
      'screen-share:start',
      async (
        payload: { hasAudio?: boolean },
        ack?: (res: { ok: boolean; error?: string }) => void
      ) => {
        const currentRoom = await store.getRoomById(roomId);
        const me = currentRoom?.participants[participantId];
        if (!currentRoom || !me) {
          ack?.({ ok: false, error: 'Room is no longer active.' });
          return;
        }

        if (
          currentRoom.activeScreenSharerId &&
          currentRoom.activeScreenSharerId !== participantId
        ) {
          const sharer = currentRoom.participants[currentRoom.activeScreenSharerId];
          if (sharer && sharer.connected) {
            ack?.({
              ok: false,
              error: `${sharer.displayName} is already sharing their screen.`,
            });
            return;
          }
        }

        currentRoom.activeScreenSharerId = participantId;
        me.isScreenSharing = true;
        me.screenHasAudio = Boolean(payload?.hasAudio);
        me.lastSeenAt = Date.now();
        await store.saveRoom(currentRoom);

        io.to(roomId).emit('room:screen-share-started', {
          participantId,
          displayName: me.displayName,
          hasAudio: me.screenHasAudio,
        });
        io.to(roomId).emit('participant:updated', {
          participant: toPublicParticipant(me),
        });
        ack?.({ ok: true });
      }
    );

    socket.on('screen-share:stop', async () => {
      const currentRoom = await store.getRoomById(roomId);
      const me = currentRoom?.participants[participantId];
      if (!currentRoom || !me) return;

      me.isScreenSharing = false;
      me.screenHasAudio = false;
      if (currentRoom.activeScreenSharerId === participantId) {
        currentRoom.activeScreenSharerId = null;
      }
      me.lastSeenAt = Date.now();
      await store.saveRoom(currentRoom);

      io.to(roomId).emit('room:screen-share-stopped', { participantId });
      io.to(roomId).emit('participant:updated', {
        participant: toPublicParticipant(me),
      });
    });

    // --- Watch Party Synchronized Playback (WebSocket-only; NO movie transmitted over WebRTC!) ---
    socket.on('watch-party:ping', (ack?: (res: { serverTime: number }) => void) => {
      ack?.({ serverTime: Date.now() });
    });

    socket.on(
      'watch-party:set-source',
      async (
        payload: {
          sourceType?: 'url' | 'local';
          url?: string;
          title?: string;
          fileSize?: number;
          durationSec?: number;
        },
        ack?: (res: { ok: boolean; error?: string }) => void
      ) => {
        const currentRoom = await store.getRoomById(roomId);
        if (!currentRoom || currentRoom.hostParticipantId !== participantId) {
          ack?.({ ok: false, error: 'Only the host can select the movie source.' });
          return;
        }

        const sourceType = payload?.sourceType === 'local' ? 'local' : 'url';
        const rawUrl = typeof payload?.url === 'string' ? payload.url.trim() : '';

        if (sourceType === 'url') {
          if (!rawUrl || !isValidHttpUrl(rawUrl)) {
            ack?.({
              ok: false,
              error: 'Please enter a valid direct http:// or https:// video URL.',
            });
            return;
          }
        }

        const title =
          (typeof payload?.title === 'string' && payload.title.trim().slice(0, 120)) ||
          (sourceType === 'local' ? 'Local Video File' : 'Shared Movie');

        const watchParty: WatchPartyState = {
          active: true,
          sourceType,
          url: sourceType === 'url' ? rawUrl : '',
          title,
          fileSize:
            typeof payload?.fileSize === 'number' && payload.fileSize > 0
              ? payload.fileSize
              : undefined,
          durationSec:
            typeof payload?.durationSec === 'number' &&
            Number.isFinite(payload.durationSec) &&
            payload.durationSec > 0
              ? payload.durationSec
              : undefined,
          isPlaying: false,
          currentTime: 0,
          playbackRate: 1,
          updatedAt: Date.now(),
          updatedBy: participantId,
        };

        currentRoom.watchParty = watchParty;

        // Reset sync statuses for the new video source
        for (const p of Object.values(currentRoom.participants)) {
          p.syncStatus = p.id === participantId ? 'synced' : 'buffering';
          p.driftMs = 0;
        }

        await store.saveRoom(currentRoom);

        io.to(roomId).emit('watch-party:updated', {
          watchParty,
          serverTime: Date.now(),
          reason: 'source',
        });
        // Broadcast updated participant statuses accurately to all clients
        for (const p of Object.values(currentRoom.participants)) {
          io.to(roomId).emit('participant:updated', {
            participant: toPublicParticipant(p),
          });
        }
        ack?.({ ok: true });
      }
    );

    socket.on(
      'watch-party:control',
      async (
        payload: {
          action?: 'play' | 'pause' | 'seek' | 'rate' | 'heartbeat';
          currentTime?: number;
          durationSec?: number;
          playbackRate?: number;
          isPlaying?: boolean;
        },
        ack?: (res: { ok: boolean; error?: string }) => void
      ) => {
        const currentRoom = await store.getRoomById(roomId);
        if (!currentRoom || currentRoom.hostParticipantId !== participantId) {
          ack?.({ ok: false, error: 'Only the host controls Watch Party playback.' });
          return;
        }
        if (!currentRoom.watchParty || !currentRoom.watchParty.active) {
          ack?.({ ok: false, error: 'No Watch Party video is currently active.' });
          return;
        }

        const wp = currentRoom.watchParty;
        const now = Date.now();
        const action = payload?.action || 'heartbeat';

        if (typeof payload?.currentTime === 'number' && Number.isFinite(payload.currentTime)) {
          wp.currentTime = Math.max(0, payload.currentTime);
        }
        if (
          typeof payload?.durationSec === 'number' &&
          Number.isFinite(payload.durationSec) &&
          payload.durationSec > 0
        ) {
          wp.durationSec = payload.durationSec;
        }
        if (
          typeof payload?.playbackRate === 'number' &&
          Number.isFinite(payload.playbackRate) &&
          payload.playbackRate >= 0.25 &&
          payload.playbackRate <= 4
        ) {
          wp.playbackRate = payload.playbackRate;
        }
        if (action === 'play') wp.isPlaying = true;
        else if (action === 'pause') wp.isPlaying = false;
        else if (typeof payload?.isPlaying === 'boolean') wp.isPlaying = payload.isPlaying;

        wp.updatedAt = now;
        wp.updatedBy = participantId;
        await store.saveRoom(currentRoom);

        io.to(roomId).emit('watch-party:updated', {
          watchParty: wp,
          serverTime: now,
          reason: action,
        });
        ack?.({ ok: true });
      }
    );

    socket.on('watch-party:stop', async (ack?: (res: { ok: boolean; error?: string }) => void) => {
      const currentRoom = await store.getRoomById(roomId);
      if (!currentRoom || currentRoom.hostParticipantId !== participantId) {
        ack?.({ ok: false, error: 'Only the host can stop the Watch Party.' });
        return;
      }

      currentRoom.watchParty = null;
      for (const p of Object.values(currentRoom.participants)) {
        p.syncStatus = 'synced';
        p.driftMs = 0;
      }
      await store.saveRoom(currentRoom);

      io.to(roomId).emit('watch-party:stopped');
      for (const p of Object.values(currentRoom.participants)) {
        io.to(roomId).emit('participant:updated', {
          participant: toPublicParticipant(p),
        });
      }
      ack?.({ ok: true });
    });

    socket.on(
      'watch-party:sync-status',
      async (payload: { status?: SyncStatus; driftMs?: number }) => {
        const currentRoom = await store.getRoomById(roomId);
        const me = currentRoom?.participants[participantId];
        if (!currentRoom || !me) return;

        const allowed: SyncStatus[] = ['synced', 'adjusting', 'buffering', 'no-source'];
        if (payload?.status && allowed.includes(payload.status)) {
          me.syncStatus = payload.status;
        }
        if (typeof payload?.driftMs === 'number' && Number.isFinite(payload.driftMs)) {
          me.driftMs = Math.round(payload.driftMs);
        }
        me.lastSeenAt = Date.now();
        await store.saveRoom(currentRoom);

        io.to(roomId).emit('participant:updated', {
          participant: toPublicParticipant(me),
        });
      }
    );

    // --- WebRTC signaling (strictly room-scoped) ---
    socket.on(
      'webrtc:offer',
      async (payload: {
        to: string;
        sdp: unknown;
        streamMeta?: Record<string, 'camera' | 'screen' | 'movie'>;
      }) => {
        if (!payload?.to || !payload.sdp) return;
        const targetSocket = await findTargetSocket(roomId, payload.to);
        if (!targetSocket) return;
        targetSocket.emit('webrtc:offer', {
          from: participantId,
          sdp: payload.sdp,
          streamMeta: payload.streamMeta || {},
        });
      }
    );

    socket.on(
      'webrtc:answer',
      async (payload: {
        to: string;
        sdp: unknown;
        streamMeta?: Record<string, 'camera' | 'screen' | 'movie'>;
      }) => {
        if (!payload?.to || !payload.sdp) return;
        const targetSocket = await findTargetSocket(roomId, payload.to);
        if (!targetSocket) return;
        targetSocket.emit('webrtc:answer', {
          from: participantId,
          sdp: payload.sdp,
          streamMeta: payload.streamMeta || {},
        });
      }
    );

    socket.on(
      'webrtc:ice-candidate',
      async (payload: { to: string; candidate: unknown }) => {
        if (!payload?.to || !payload.candidate) return;
        const targetSocket = await findTargetSocket(roomId, payload.to);
        if (!targetSocket) return;
        targetSocket.emit('webrtc:ice-candidate', {
          from: participantId,
          candidate: payload.candidate,
        });
      }
    );

    socket.on(
      'webrtc:stream-meta',
      async (payload: {
        to?: string;
        streamMeta: Record<string, 'camera' | 'screen' | 'movie'>;
      }) => {
        if (!payload?.streamMeta) return;
        if (payload.to) {
          const targetSocket = await findTargetSocket(roomId, payload.to);
          targetSocket?.emit('webrtc:stream-meta', {
            from: participantId,
            streamMeta: payload.streamMeta,
          });
        } else {
          socket.to(roomId).emit('webrtc:stream-meta', {
            from: participantId,
            streamMeta: payload.streamMeta,
          });
        }
      }
    );

    // --- Host Controls (server-side host verification) ---
    socket.on(
      'host:mute-participant',
      async (
        payload: { targetParticipantId: string },
        ack?: (res: { ok: boolean; error?: string }) => void
      ) => {
        const currentRoom = await store.getRoomById(roomId);
        if (!currentRoom || currentRoom.hostParticipantId !== participantId) {
          ack?.({ ok: false, error: 'Only the host can mute participants.' });
          return;
        }
        const target = currentRoom.participants[payload?.targetParticipantId];
        if (!target) {
          ack?.({ ok: false, error: 'Participant not found.' });
          return;
        }

        target.micEnabled = false;
        await store.saveRoom(currentRoom);

        const targetSocket = await findTargetSocket(roomId, target.id);
        targetSocket?.emit('host:muted-you', { byHost: true });
        io.to(roomId).emit('participant:updated', {
          participant: toPublicParticipant(target),
        });
        ack?.({ ok: true });
      }
    );

    socket.on(
      'host:remove-participant',
      async (
        payload: { targetParticipantId: string },
        ack?: (res: { ok: boolean; error?: string }) => void
      ) => {
        const currentRoom = await store.getRoomById(roomId);
        if (!currentRoom || currentRoom.hostParticipantId !== participantId) {
          ack?.({ ok: false, error: 'Only the host can remove participants.' });
          return;
        }
        const targetId = payload?.targetParticipantId;
        if (!targetId || targetId === participantId) {
          ack?.({ ok: false, error: 'Cannot remove this participant.' });
          return;
        }
        const target = currentRoom.participants[targetId];
        if (!target) {
          ack?.({ ok: false, error: 'Participant not found.' });
          return;
        }

        const targetSocket = await findTargetSocket(roomId, targetId);
        if (targetSocket) {
          targetSocket.data.closing = true;
          targetSocket.emit('room:removed', { reason: 'removed' });
          targetSocket.leave(roomId);
          targetSocket.disconnect(true);
        }

        await removeParticipantCompletely(roomId, targetId);
        ack?.({ ok: true });
      }
    );

    socket.on(
      'host:toggle-lock',
      async (
        payload: { locked: boolean },
        ack?: (res: { ok: boolean; locked?: boolean; error?: string }) => void
      ) => {
        const currentRoom = await store.getRoomById(roomId);
        if (!currentRoom || currentRoom.hostParticipantId !== participantId) {
          ack?.({ ok: false, error: 'Only the host can manage room access.' });
          return;
        }
        currentRoom.locked = Boolean(payload?.locked);
        await store.saveRoom(currentRoom);

        io.to(roomId).emit('room:lock-changed', { locked: currentRoom.locked });
        ack?.({ ok: true, locked: currentRoom.locked });
      }
    );

    // --- Chunked ahead-of-playback buffer signaling (metadata ONLY; ZERO movie bytes stored on server!) ---
    socket.on(
      'buffer:manifest',
      async (
        payload: RoomSegmentManifest,
        ack?: (res: { ok: boolean; error?: string }) => void
      ) => {
        const currentRoom = await store.getRoomById(roomId);
        if (!currentRoom || currentRoom.hostParticipantId !== participantId) {
          ack?.({ ok: false, error: 'Only the host can publish a buffer manifest.' });
          return;
        }
        if (!payload?.movieSessionId || typeof payload.totalSegments !== 'number') {
          ack?.({ ok: false, error: 'Invalid segment manifest.' });
          return;
        }
        const safeManifest: RoomSegmentManifest = {
          movieSessionId: String(payload.movieSessionId).slice(0, 80),
          title: String(payload.title || 'Movie').slice(0, 120),
          durationSec: Math.max(0, Number(payload.durationSec) || 0),
          segmentDurationSec: Math.max(1, Math.min(10, Number(payload.segmentDurationSec) || 4)),
          totalSegments: Math.max(1, Math.floor(payload.totalSegments)),
          maxQuality:
            payload.maxQuality === '480p' || payload.maxQuality === '720p' || payload.maxQuality === '1080p'
              ? payload.maxQuality
              : '720p',
          availableTiers: Array.isArray(payload.availableTiers)
            ? payload.availableTiers.filter(
                (t): t is '480p' | '720p' | '1080p' => t === '480p' || t === '720p' || t === '1080p'
              )
            : ['720p'],
          seekEpoch: Math.max(0, Math.floor(Number(payload.seekEpoch) || 0)),
          mimeCodec: String(payload.mimeCodec || 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"').slice(0, 120),
          createdAt: Date.now(),
        };
        currentRoom.bufferManifest = safeManifest;
        await store.saveRoom(currentRoom);
        io.to(roomId).emit('buffer:manifest', { manifest: safeManifest });
        ack?.({ ok: true });
      }
    );

    socket.on(
      'buffer:seek-epoch',
      async (payload: { seekEpoch?: number; currentTime?: number }) => {
        const currentRoom = await store.getRoomById(roomId);
        if (!currentRoom || currentRoom.hostParticipantId !== participantId) return;
        const nextEpoch = Math.max(0, Math.floor(Number(payload?.seekEpoch) || 0));
        if (currentRoom.bufferManifest) {
          currentRoom.bufferManifest.seekEpoch = nextEpoch;
          await store.saveRoom(currentRoom);
        }
        io.to(roomId).emit('buffer:seek-epoch', {
          seekEpoch: nextEpoch,
          currentTime: Math.max(0, Number(payload?.currentTime) || 0),
          serverTime: Date.now(),
        });
      }
    );

    socket.on(
      'buffer:status',
      async (payload: {
        bufferedAheadSec?: number;
        targetBufferSec?: number;
        ready?: boolean;
        bufferMode?: 'data-saver' | 'balanced' | 'smooth';
        qualityTier?: '480p' | '720p' | '1080p' | 'auto';
        activeTier?: '480p' | '720p' | '1080p';
        downloadedBytes?: number;
        downloadKbps?: number;
        wifiOnly?: boolean;
        pausedForCellular?: boolean;
      }) => {
        const currentRoom = await store.getRoomById(roomId);
        if (!currentRoom || !currentRoom.participants[participantId]) return;
        io.to(roomId).emit('buffer:status', {
          participantId,
          bufferedAheadSec: Math.max(0, Number(payload?.bufferedAheadSec) || 0),
          targetBufferSec: Math.max(0, Number(payload?.targetBufferSec) || 60),
          ready: Boolean(payload?.ready),
          bufferMode: payload?.bufferMode || 'balanced',
          qualityTier: payload?.qualityTier || 'auto',
          activeTier: payload?.activeTier || '720p',
          downloadedBytes: Math.max(0, Number(payload?.downloadedBytes) || 0),
          downloadKbps: Math.max(0, Number(payload?.downloadKbps) || 0),
          wifiOnly: Boolean(payload?.wifiOnly),
          pausedForCellular: Boolean(payload?.pausedForCellular),
        });
      }
    );

    socket.on('buffer:clear', async () => {
      const currentRoom = await store.getRoomById(roomId);
      if (!currentRoom || currentRoom.hostParticipantId !== participantId) return;
      currentRoom.bufferManifest = null;
      await store.saveRoom(currentRoom);
      io.to(roomId).emit('buffer:clear');
    });

    // Authorized room-only WebRTC DataChannel signaling for P2P chunk prefetch
    socket.on(
      'p2p-chunk:offer',
      async (payload: { to?: string; sdp?: unknown }) => {
        if (!payload?.to || !payload?.sdp) return;
        const target = await findTargetSocket(roomId, payload.to);
        if (target) target.emit('p2p-chunk:offer', { from: participantId, sdp: payload.sdp });
      }
    );

    socket.on(
      'p2p-chunk:answer',
      async (payload: { to?: string; sdp?: unknown }) => {
        if (!payload?.to || !payload?.sdp) return;
        const target = await findTargetSocket(roomId, payload.to);
        if (target) target.emit('p2p-chunk:answer', { from: participantId, sdp: payload.sdp });
      }
    );

    socket.on(
      'p2p-chunk:ice-candidate',
      async (payload: { to?: string; candidate?: unknown }) => {
        if (!payload?.to || !payload?.candidate) return;
        const target = await findTargetSocket(roomId, payload.to);
        if (target) {
          target.emit('p2p-chunk:ice-candidate', {
            from: participantId,
            candidate: payload.candidate,
          });
        }
      }
    );

    socket.on(
      'host:close-room',
      async (ack?: (res: { ok: boolean; error?: string }) => void) => {
        const currentRoom = await store.getRoomById(roomId);
        if (!currentRoom || currentRoom.hostParticipantId !== participantId) {
          ack?.({ ok: false, error: 'Only the host can close this room.' });
          return;
        }
        ack?.({ ok: true });
        await closeRoomInternal(roomId, 'host-closed');
      }
    );

    // --- Explicit leave (immediate removal, no reconnect wait) ---
    let explicitlyLeft = false;
    socket.on('room:leave', async () => {
      explicitlyLeft = true;
      socket.leave(roomId);
      await removeParticipantCompletely(roomId, participantId);
      socket.disconnect(true);
    });

    // --- Unexpected disconnect (give grace period for reconnection) ---
    socket.on('disconnect', async () => {
      if (explicitlyLeft || socket.data.closing || closingRooms.has(roomId)) return;

      const currentRoom = await store.getRoomById(roomId);
      if (!currentRoom || closingRooms.has(roomId)) return;
      const me = currentRoom.participants[participantId];
      if (!me) return;

      // Ignore stale disconnect if user already reconnected on a new socket
      if (me.socketId && me.socketId !== socket.id) return;

      me.connected = false;
      me.socketId = null;
      me.lastSeenAt = Date.now();
      await store.saveRoom(currentRoom);

      socket.to(roomId).emit('participant:updated', {
        participant: toPublicParticipant(me),
      });

      const graceSeconds = me.isHost
        ? config.hostReconnectGraceSeconds
        : config.participantReconnectGraceSeconds;

      clearDisconnectTimer(roomId, participantId);
      const timer = setTimeout(() => {
        void (async () => {
          const checkRoom = await store.getRoomById(roomId);
          const checkMe = checkRoom?.participants[participantId];
          if (!checkRoom || !checkMe || checkMe.connected) return;
          await removeParticipantCompletely(roomId, participantId);
        })();
      }, graceSeconds * 1000);
      timer.unref?.();
      disconnectTimers.set(`${roomId}:${participantId}`, timer);
    });
  });

  return {
    close: () => {
      clearInterval(sweepInterval);
      for (const timer of disconnectTimers.values()) clearTimeout(timer);
      for (const timer of emptyRoomTimers.values()) clearTimeout(timer);
      disconnectTimers.clear();
      emptyRoomTimers.clear();
    },
  };
}
