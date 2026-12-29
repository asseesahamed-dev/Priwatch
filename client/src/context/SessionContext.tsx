import React, { createContext, useCallback, useContext, useState } from 'react';
import type { ClosedReason, RoomSession } from '../types';

interface ClosedState {
  reason: ClosedReason;
  roomName?: string;
}

interface SessionContextValue {
  session: RoomSession | null;
  setSession: (session: RoomSession | null) => void;
  closedState: ClosedState | null;
  clearAndClose: (reason: ClosedReason, roomName?: string) => void;
  resetAll: () => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/**
 * Purely in-memory session storage.
 * Zero localStorage / sessionStorage usage so no room name, password,
 * display name, or meeting history ever touches disk.
 */
export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSessionState] = useState<RoomSession | null>(null);
  const [closedState, setClosedState] = useState<ClosedState | null>(null);

  const setSession = useCallback((next: RoomSession | null) => {
    setSessionState(next);
    if (next) {
      setClosedState(null);
    }
  }, []);

  const clearAndClose = useCallback((reason: ClosedReason, roomName?: string) => {
    setSessionState(null);
    setClosedState({ reason, roomName });
  }, []);

  const resetAll = useCallback(() => {
    setSessionState(null);
    setClosedState(null);
  }, []);

  return (
    <SessionContext.Provider value={{ session, setSession, closedState, clearAndClose, resetAll }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession must be used inside SessionProvider');
  }
  return ctx;
}
