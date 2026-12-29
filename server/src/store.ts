import { Redis } from 'ioredis';
import { hashToken } from './crypto.js';
import type { RoomRecord, SessionLookup } from './types.js';

/**
 * Ephemeral room store interface.
 * No meeting history, recordings, chats, or personal accounts are ever stored.
 * Rooms live only until closed or expired.
 */
export interface EphemeralRoomStore {
  readonly backend: 'memory' | 'redis';
  createRoom(room: RoomRecord, ttlSeconds: number): Promise<boolean>;
  getRoomById(roomId: string): Promise<RoomRecord | null>;
  getRoomByNameKey(nameKey: string): Promise<RoomRecord | null>;
  saveRoom(room: RoomRecord, ttlSeconds?: number): Promise<void>;
  deleteRoom(roomId: string): Promise<void>;
  registerToken(rawToken: string, session: SessionLookup, ttlSeconds: number): Promise<void>;
  getSessionByToken(rawToken: string): Promise<SessionLookup | null>;
  revokeTokenHash(tokenHash: string): Promise<void>;
  revokeRawToken(rawToken: string): Promise<void>;
  getActiveRoomCount(): Promise<number>;
  getAllRooms(): Promise<RoomRecord[]>;
  close(): Promise<void>;
}

/**
 * Default in-memory temporary store with strict expiration checks.
 * Perfect for local development and single-node deployments.
 */
export class InMemoryRoomStore implements EphemeralRoomStore {
  readonly backend = 'memory' as const;
  private rooms = new Map<string, RoomRecord>();
  private nameIndex = new Map<string, string>();
  private sessions = new Map<string, SessionLookup>();

  async createRoom(room: RoomRecord): Promise<boolean> {
    const existingId = this.nameIndex.get(room.nameKey);
    if (existingId) {
      const existing = this.rooms.get(existingId);
      const isEmpty = !existing || Object.keys(existing.participants).length === 0;
      if (existing && !isEmpty && existing.expiresAt > Date.now()) {
        return false;
      }
      await this.deleteRoom(existingId);
    }

    this.rooms.set(room.id, room);
    this.nameIndex.set(room.nameKey, room.id);
    return true;
  }

  async getRoomById(roomId: string): Promise<RoomRecord | null> {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    if (room.expiresAt <= Date.now()) {
      await this.deleteRoom(roomId);
      return null;
    }
    return room;
  }

  async getRoomByNameKey(nameKey: string): Promise<RoomRecord | null> {
    const roomId = this.nameIndex.get(nameKey);
    if (!roomId) return null;
    return this.getRoomById(roomId);
  }

  async saveRoom(room: RoomRecord): Promise<void> {
    if (room.expiresAt <= Date.now()) {
      await this.deleteRoom(room.id);
      return;
    }
    this.rooms.set(room.id, room);
    this.nameIndex.set(room.nameKey, room.id);
  }

  async deleteRoom(roomId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) return;

    for (const tokenHash of Object.keys(room.tokenHashes)) {
      this.sessions.delete(tokenHash);
    }
    if (this.nameIndex.get(room.nameKey) === roomId) {
      this.nameIndex.delete(room.nameKey);
    }
    this.rooms.delete(roomId);
  }

  async registerToken(rawToken: string, session: SessionLookup): Promise<void> {
    this.sessions.set(hashToken(rawToken), session);
  }

  async getSessionByToken(rawToken: string): Promise<SessionLookup | null> {
    const key = hashToken(rawToken);
    const session = this.sessions.get(key);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(key);
      return null;
    }
    return session;
  }

  async revokeTokenHash(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
  }

  async revokeRawToken(rawToken: string): Promise<void> {
    this.sessions.delete(hashToken(rawToken));
  }

  async getActiveRoomCount(): Promise<number> {
    const now = Date.now();
    let count = 0;
    for (const [id, room] of this.rooms.entries()) {
      if (room.expiresAt <= now) {
        await this.deleteRoom(id);
      } else {
        count += 1;
      }
    }
    return count;
  }

  async getAllRooms(): Promise<RoomRecord[]> {
    const now = Date.now();
    const active: RoomRecord[] = [];
    for (const [id, room] of this.rooms.entries()) {
      if (room.expiresAt <= now) {
        await this.deleteRoom(id);
      } else {
        active.push(room);
      }
    }
    return active;
  }

  async close(): Promise<void> {
    this.rooms.clear();
    this.nameIndex.clear();
    this.sessions.clear();
  }
}

/**
 * Optional Redis temporary store with native key TTL expiration.
 * Uses only ephemeral keys prefixed with `privateroom:`.
 */
export class RedisRoomStore implements EphemeralRoomStore {
  readonly backend = 'redis' as const;
  private redis: Redis;
  private readonly roomPrefix = 'privateroom:room:';
  private readonly namePrefix = 'privateroom:name:';
  private readonly tokenPrefix = 'privateroom:token:';
  private readonly setKey = 'privateroom:active_rooms';

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
    });
  }

  private ttlFromRoom(room: RoomRecord, fallbackSeconds?: number): number {
    if (fallbackSeconds && fallbackSeconds > 0) return Math.ceil(fallbackSeconds);
    return Math.max(1, Math.ceil((room.expiresAt - Date.now()) / 1000));
  }

  async createRoom(room: RoomRecord, ttlSeconds: number): Promise<boolean> {
    const nameKey = `${this.namePrefix}${room.nameKey}`;
    let locked = await this.redis.set(nameKey, room.id, 'EX', ttlSeconds, 'NX');
    if (locked !== 'OK') {
      const existing = await this.getRoomByNameKey(room.nameKey);
      if (!existing || Object.keys(existing.participants).length === 0) {
        if (existing) await this.deleteRoom(existing.id);
        else await this.redis.del(nameKey);
        locked = await this.redis.set(nameKey, room.id, 'EX', ttlSeconds, 'NX');
      }
      if (locked !== 'OK') {
        return false;
      }
    }
    const multi = this.redis.multi();
    multi.set(`${this.roomPrefix}${room.id}`, JSON.stringify(room), 'EX', ttlSeconds);
    multi.sadd(this.setKey, room.id);
    await multi.exec();
    return true;
  }

  async getRoomById(roomId: string): Promise<RoomRecord | null> {
    const raw = await this.redis.get(`${this.roomPrefix}${roomId}`);
    if (!raw) {
      await this.redis.srem(this.setKey, roomId);
      return null;
    }
    const room = JSON.parse(raw) as RoomRecord;
    if (room.expiresAt <= Date.now()) {
      await this.deleteRoom(roomId);
      return null;
    }
    return room;
  }

  async getRoomByNameKey(nameKey: string): Promise<RoomRecord | null> {
    const roomId = await this.redis.get(`${this.namePrefix}${nameKey}`);
    if (!roomId) return null;
    return this.getRoomById(roomId);
  }

  async saveRoom(room: RoomRecord, ttlSeconds?: number): Promise<void> {
    if (room.expiresAt <= Date.now()) {
      await this.deleteRoom(room.id);
      return;
    }
    const ttl = this.ttlFromRoom(room, ttlSeconds);
    const multi = this.redis.multi();
    multi.set(`${this.roomPrefix}${room.id}`, JSON.stringify(room), 'EX', ttl);
    multi.set(`${this.namePrefix}${room.nameKey}`, room.id, 'EX', ttl);
    multi.sadd(this.setKey, room.id);
    await multi.exec();
  }

  async deleteRoom(roomId: string): Promise<void> {
    const raw = await this.redis.get(`${this.roomPrefix}${roomId}`);
    const multi = this.redis.multi();
    if (raw) {
      const room = JSON.parse(raw) as RoomRecord;
      multi.del(`${this.namePrefix}${room.nameKey}`);
      for (const tokenHash of Object.keys(room.tokenHashes)) {
        multi.del(`${this.tokenPrefix}${tokenHash}`);
      }
    }
    multi.del(`${this.roomPrefix}${roomId}`);
    multi.srem(this.setKey, roomId);
    await multi.exec();
  }

  async registerToken(rawToken: string, session: SessionLookup, ttlSeconds: number): Promise<void> {
    const key = `${this.tokenPrefix}${hashToken(rawToken)}`;
    await this.redis.set(key, JSON.stringify(session), 'EX', Math.max(1, Math.ceil(ttlSeconds)));
  }

  async getSessionByToken(rawToken: string): Promise<SessionLookup | null> {
    const raw = await this.redis.get(`${this.tokenPrefix}${hashToken(rawToken)}`);
    if (!raw) return null;
    const session = JSON.parse(raw) as SessionLookup;
    if (session.expiresAt <= Date.now()) {
      await this.revokeRawToken(rawToken);
      return null;
    }
    return session;
  }

  async revokeTokenHash(tokenHash: string): Promise<void> {
    await this.redis.del(`${this.tokenPrefix}${tokenHash}`);
  }

  async revokeRawToken(rawToken: string): Promise<void> {
    await this.redis.del(`${this.tokenPrefix}${hashToken(rawToken)}`);
  }

  async getActiveRoomCount(): Promise<number> {
    const rooms = await this.getAllRooms();
    return rooms.length;
  }

  async getAllRooms(): Promise<RoomRecord[]> {
    const ids = await this.redis.smembers(this.setKey);
    const active: RoomRecord[] = [];
    for (const id of ids) {
      const room = await this.getRoomById(id);
      if (room) active.push(room);
    }
    return active;
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }
}

export function createRoomStore(redisUrl: string): EphemeralRoomStore {
  if (redisUrl) {
    console.log('[store] Using Redis ephemeral room store with TTL expiration');
    return new RedisRoomStore(redisUrl);
  }
  console.log('[store] Using in-memory ephemeral room store with automatic cleanup');
  return new InMemoryRoomStore();
}
