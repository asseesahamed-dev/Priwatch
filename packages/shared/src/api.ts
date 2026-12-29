import type {
  CreateRoomInput,
  JoinRoomInput,
  RoomSession,
  ServerConfigInfo,
  ServerHealthInfo,
} from './types.js';

export interface PrivateRoomApi {
  readonly baseUrl: string;
  health(): Promise<ServerHealthInfo>;
  getConfig(): Promise<ServerConfigInfo>;
  createRoom(input: CreateRoomInput): Promise<RoomSession>;
  joinRoom(input: JoinRoomInput): Promise<RoomSession>;
}

async function parseJson<T>(res: Response): Promise<T> {
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    throw new Error('Unable to read response from server.');
  }
  if (!res.ok) {
    const message =
      typeof data === 'object' &&
      data &&
      'error' in data &&
      typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed with status ${res.status}.`;
    throw new Error(message);
  }
  return data as T;
}

/**
 * Platform-agnostic API client shared across Web, Windows Desktop (Tauri),
 * and Android (React Native). Never persists credentials or room history.
 */
export function createPrivateRoomApi(rawBaseUrl = ''): PrivateRoomApi {
  const baseUrl = rawBaseUrl.trim().replace(/\/+$/, '');
  const url = (path: string) => (baseUrl ? `${baseUrl}${path}` : path);

  return {
    baseUrl,
    async health() {
      const res = await fetch(url('/api/health'));
      return parseJson<ServerHealthInfo>(res);
    },
    async getConfig() {
      const res = await fetch(url('/api/config'));
      return parseJson<ServerConfigInfo>(res);
    },
    async createRoom(input) {
      const res = await fetch(url('/api/rooms'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const session = await parseJson<RoomSession>(res);
      // Retain password strictly in memory on the host device for separate sharing
      return { ...session, hostPassword: input.password };
    },
    async joinRoom(input) {
      const res = await fetch(url('/api/rooms/join'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return parseJson<RoomSession>(res);
    },
  };
}
