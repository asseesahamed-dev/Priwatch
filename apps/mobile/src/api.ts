import { SERVER_URL, assertServerConfigured } from './config';
import type { RoomSession } from './types';

async function postJson<T>(path: string, body: Record<string, string>): Promise<T> {
  assertServerConfigured();
  const res = await fetch(`${SERVER_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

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
        : `Request failed (${res.status}).`;
    throw new Error(message);
  }

  return data as T;
}

export async function createRoom(input: {
  roomName: string;
  password: string;
  displayName: string;
}): Promise<RoomSession> {
  const session = await postJson<RoomSession>('/api/rooms', input);
  return { ...session, hostPassword: input.password };
}

export async function joinRoom(input: {
  roomName: string;
  password: string;
  displayName: string;
}): Promise<RoomSession> {
  return postJson<RoomSession>('/api/rooms/join', input);
}
