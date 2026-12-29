import type { CreateRoomInput, JoinRoomInput } from './types.js';

export interface ValidationResult {
  ok: boolean;
  error?: string;
}

export function normalizeRoomKey(roomName: string): string {
  return roomName.trim().toLowerCase();
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateCreateRoomInput(input: CreateRoomInput): ValidationResult {
  const roomName = input.roomName.trim();
  const displayName = input.displayName.trim();
  if (roomName.length < 2) {
    return { ok: false, error: 'Room name must be at least 2 characters.' };
  }
  if (roomName.length > 60) {
    return { ok: false, error: 'Room name must be at most 60 characters.' };
  }
  if (input.password.length < 4) {
    return { ok: false, error: 'Room password must be at least 4 characters.' };
  }
  if (input.password.length > 128) {
    return { ok: false, error: 'Room password is too long.' };
  }
  if (displayName.length < 1) {
    return { ok: false, error: 'Please enter your display name.' };
  }
  if (displayName.length > 40) {
    return { ok: false, error: 'Display name must be at most 40 characters.' };
  }
  return { ok: true };
}

export function validateJoinRoomInput(input: JoinRoomInput): ValidationResult {
  const roomName = input.roomName.trim();
  const displayName = input.displayName.trim();
  if (!roomName || roomName.length > 60) {
    return { ok: false, error: 'Please enter the exact room name.' };
  }
  if (!input.password) {
    return { ok: false, error: 'Please enter the room password.' };
  }
  if (displayName.length < 1 || displayName.length > 40) {
    return { ok: false, error: 'Please enter a display name (1–40 characters).' };
  }
  return { ok: true };
}
