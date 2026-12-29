import { useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, ShieldCheck, X } from 'lucide-react';
import { copyText } from '../lib/mediaUtils';

interface ShareRoomModalProps {
  open: boolean;
  onClose: () => void;
  roomName: string;
  hostPassword?: string;
}

export function ShareRoomModal({
  open,
  onClose,
  roomName,
  hostPassword,
}: ShareRoomModalProps) {
  const [copiedName, setCopiedName] = useState(false);
  const [copiedPassword, setCopiedPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  if (!open) return null;

  const handleCopyName = async () => {
    const ok = await copyText(roomName);
    if (ok) {
      setCopiedName(true);
      setTimeout(() => setCopiedName(false), 2000);
    }
  };

  const handleCopyPassword = async () => {
    if (!hostPassword) return;
    const ok = await copyText(hostPassword);
    if (ok) {
      setCopiedPassword(true);
      setTimeout(() => setCopiedPassword(false), 2000);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-slate-700/80 bg-[#101729] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">Invite Friends</h2>
            <p className="mt-0.5 text-sm text-slate-400">
              Share the room name and password separately for privacy.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white transition cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 space-y-4">
          {/* Room Name */}
          <div>
            <label className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400">
              Room Name
            </label>
            <div className="flex items-center gap-2 rounded-xl border border-slate-700/80 bg-[#090d16] px-3.5 py-2.5">
              <span className="flex-1 truncate font-mono text-sm text-white select-all">
                {roomName}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyName()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 transition cursor-pointer"
              >
                {copiedName ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedName ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          {/* Room Password (only visible to host in memory) */}
          {hostPassword ? (
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-slate-400">
                <KeyRound className="h-3.5 w-3.5 text-indigo-400" />
                <span>Room Password</span>
              </label>
              <div className="flex items-center gap-2 rounded-xl border border-slate-700/80 bg-[#090d16] px-3.5 py-2.5">
                <span className="flex-1 truncate font-mono text-sm text-white select-all">
                  {showPassword ? hostPassword : '•'.repeat(Math.min(hostPassword.length, 16))}
                </span>
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white transition cursor-pointer"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyPassword()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 transition cursor-pointer"
                >
                  {copiedPassword ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedPassword ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-3 text-xs text-slate-400">
              For privacy, the server only stores a hashed password and never sends it back. Ask the host if you need to re-share the password.
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center gap-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20 px-3.5 py-2.5 text-xs text-emerald-200">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>Room details exist only in memory and are wiped automatically when the room closes.</span>
        </div>
      </div>
    </div>
  );
}
