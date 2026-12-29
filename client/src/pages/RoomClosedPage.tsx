import { Home, KeyRound, Plus, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BrandLogo } from '../components/BrandLogo';
import { useSession } from '../context/SessionContext';
import type { ClosedReason } from '../types';

const COPY: Record<ClosedReason, { title: string; description: string }> = {
  'host-closed': {
    title: 'This room has been closed',
    description:
      'The host ended the session. Everyone has been disconnected and all temporary room information has been deleted.',
  },
  removed: {
    title: 'You were removed from the room',
    description: 'The host removed you from this session. No media or personal data was retained.',
  },
  expired: {
    title: 'This room is no longer active',
    description:
      'The room expired or was already closed. All temporary identifiers and credentials have been wiped.',
  },
  left: {
    title: 'You left the room',
    description:
      'Your microphone, camera, and screen share have been stopped. Nothing from this call was saved.',
  },
  'not-found': {
    title: 'Room not found',
    description: 'This room does not exist or has already ended.',
  },
};

export function RoomClosedPage() {
  const { closedState, resetAll } = useSession();
  const reason = closedState?.reason || 'host-closed';
  const { title, description } = COPY[reason];

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col items-center justify-center px-5 py-12">
      <div className="w-full max-w-md text-center">
        <div className="mb-8 flex justify-center">
          <BrandLogo size="md" />
        </div>

        <div className="rounded-3xl border border-slate-800 bg-[#111827] p-7 sm:p-9 shadow-2xl">
          <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-400 border border-indigo-500/25">
            <ShieldCheck className="h-7 w-7" />
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-white">{title}</h1>
          {closedState?.roomName && (
            <p className="mt-2 inline-block rounded-lg bg-slate-800/80 px-2.5 py-1 font-mono text-xs text-slate-300">
              {closedState.roomName}
            </p>
          )}
          <p className="mt-3 text-sm text-slate-400 leading-relaxed">{description}</p>

          <div className="mt-7 flex flex-col gap-2.5">
            <Link
              to="/create"
              onClick={resetAll}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-3 text-sm font-semibold text-white hover:from-indigo-500 hover:to-violet-500 transition"
            >
              <Plus className="h-4 w-4" />
              <span>Create a New Room</span>
            </Link>
            <Link
              to="/join"
              onClick={resetAll}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800/70 px-5 py-3 text-sm font-medium text-slate-200 hover:bg-slate-800 transition"
            >
              <KeyRound className="h-4 w-4" />
              <span>Join Another Room</span>
            </Link>
            <Link
              to="/"
              onClick={resetAll}
              className="mt-1 inline-flex w-full items-center justify-center gap-1.5 py-2 text-xs font-medium text-slate-400 hover:text-white transition"
            >
              <Home className="h-3.5 w-3.5" />
              <span>Back to Home</span>
            </Link>
          </div>
        </div>
        <p className="mt-6 text-center text-[11px] text-slate-500">
          Built by <span className="font-medium text-indigo-300">Assees Ahamed A</span>
        </p>
      </div>
    </div>
  );
}
