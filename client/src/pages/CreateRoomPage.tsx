import { useState, type FormEvent } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, Lock, RefreshCw, ShieldCheck, User } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { BrandLogo } from '../components/BrandLogo';
import { useSession } from '../context/SessionContext';
import { createRoom } from '../lib/api';

function generatePassword(length = 12): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$';
  const values = new Uint32Array(length);
  crypto.getRandomValues(values);
  return Array.from(values, (v) => chars[v % chars.length]).join('');
}

export function CreateRoomPage() {
  const navigate = useNavigate();
  const { setSession } = useSession();

  const [roomName, setRoomName] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleGeneratePassword = () => {
    setPassword(generatePassword(12));
    setShowPassword(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (roomName.trim().length < 2) {
      setError('Room name must be at least 2 characters.');
      return;
    }
    if (password.length < 4) {
      setError('Room password must be at least 4 characters.');
      return;
    }
    if (displayName.trim().length < 1) {
      setError('Please enter your temporary display name.');
      return;
    }

    setSubmitting(true);
    try {
      const session = await createRoom({
        roomName: roomName.trim(),
        password,
        displayName: displayName.trim(),
      });
      setSession(session);
      navigate(`/room/${session.roomId}`, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create room.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col">
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-32 right-1/4 h-[360px] w-[500px] rounded-full bg-indigo-600/15 blur-[120px]" />
      </div>

      <header className="relative z-10 mx-auto flex w-full max-w-5xl items-center justify-between px-5 py-5">
        <Link to="/" className="hover:opacity-90 transition">
          <BrandLogo size="sm" />
        </Link>
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back</span>
        </Link>
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-5 pb-12">
        <div className="rounded-3xl border border-slate-800 bg-[#111827]/95 p-6 sm:p-8 shadow-2xl">
          <div className="mb-6">
            <h1 className="text-2xl font-bold tracking-tight text-white">Create a Private Room</h1>
            <p className="mt-1.5 text-sm text-slate-400">
              You&rsquo;ll enter immediately as host and can copy the room name and password separately.
            </p>
          </div>

          {error && (
            <div className="mb-5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="room-name" className="mb-1.5 block text-xs font-medium text-slate-300">
                Custom Room Name
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  id="room-name"
                  type="text"
                  autoComplete="off"
                  required
                  maxLength={60}
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  placeholder="e.g. Friday Hangout"
                  className="w-full rounded-xl border border-slate-700/90 bg-[#090d16] py-3 pl-10 pr-4 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor="room-password" className="text-xs font-medium text-slate-300">
                  Room Password
                </label>
                <button
                  type="button"
                  onClick={handleGeneratePassword}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-400 hover:text-indigo-300 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Generate</span>
                </button>
              </div>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  id="room-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  maxLength={128}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 4 characters"
                  className="w-full rounded-xl border border-slate-700/90 bg-[#090d16] py-3 pl-10 pr-11 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="display-name" className="mb-1.5 block text-xs font-medium text-slate-300">
                Your Temporary Display Name (Host)
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  id="display-name"
                  type="text"
                  autoComplete="off"
                  required
                  maxLength={40}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="How friends should see you"
                  className="w-full rounded-xl border border-slate-700/90 bg-[#090d16] py-3 pl-10 pr-4 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:from-indigo-500 hover:to-violet-500 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              {submitting ? (
                <>
                  <span className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                  <span>Creating Room&hellip;</span>
                </>
              ) : (
                <span>Create Room &amp; Enter</span>
              )}
            </button>
          </form>

          <div className="mt-5 flex items-start gap-2 rounded-xl bg-slate-900/70 border border-slate-800 px-3.5 py-2.5 text-[11px] text-slate-400">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
            <span>
              Your password is hashed server-side with a random salt and deleted permanently when the room closes.
            </span>
          </div>
        </div>

        <p className="mt-5 text-center text-xs text-slate-500">
          Already have a room name and password?{' '}
          <Link to="/join" className="text-indigo-400 hover:text-indigo-300 font-medium">
            Join a room
          </Link>
        </p>
        <p className="mt-3 text-center text-[11px] text-slate-500">
          Built by <span className="font-medium text-indigo-300">Assees Ahamed A</span>
        </p>
      </main>
    </div>
  );
}
