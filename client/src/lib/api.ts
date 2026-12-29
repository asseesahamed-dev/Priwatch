import { createPrivateRoomApi, type CreateRoomInput, type JoinRoomInput } from '@privateroom/shared';
import type { RoomSession } from '../types';

const rawBase = (import.meta.env.VITE_SERVER_URL as string | undefined)?.trim() || '';
export const SERVER_URL = rawBase.replace(/\/+$/, '');

function assertProductionBackendConfigured(): void {
  if (typeof window === 'undefined') return;
  const host = window.location.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  if (import.meta.env.PROD && !isLocal && !SERVER_URL) {
    // Allow single-server SERVE_STATIC deployments (same origin), but log helpful diagnostic
    console.info(
      '[Priwatch] VITE_SERVER_URL is empty; using same-origin API/WebSocket endpoint.'
    );
  }
}

assertProductionBackendConfigured();

const sharedApi = createPrivateRoomApi(SERVER_URL);

export type CreateRoomPayload = CreateRoomInput;
export type JoinRoomPayload = JoinRoomInput;

export async function createRoom(payload: CreateRoomPayload): Promise<RoomSession> {
  return (await sharedApi.createRoom(payload)) as RoomSession;
}

export async function joinRoom(payload: JoinRoomPayload): Promise<RoomSession> {
  return (await sharedApi.joinRoom(payload)) as RoomSession;
}
