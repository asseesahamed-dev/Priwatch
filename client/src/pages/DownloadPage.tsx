import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Clock,
  Download,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Monitor,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { BrandLogo } from '../components/BrandLogo';
import { SERVER_URL } from '../lib/api';
import { RELEASE_CONFIG } from '../lib/releases';

const UNLOCK_TOKEN_KEY = 'priwatch_dl_token';
const DEFAULT_BACKEND_URL = 'https://privateroom-backend-1hi4.onrender.com';

interface DownloadPageProps {
  downloadOnly?: boolean;
}

interface LiveReleaseState {
  version: string;
  windowsVersion: string;
  androidVersion: string;
  windowsUrl: string | null;
  androidUrl: string | null;
  windowsSizeLabel: string | null;
  androidSizeLabel: string | null;
}

function formatMb(bytes: number | undefined): string | null {
  if (!bytes || bytes <= 0) return null;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DownloadPage({ downloadOnly = false }: DownloadPageProps) {
  const { version: fallbackVersion } = RELEASE_CONFIG;
  const apiBase = SERVER_URL || DEFAULT_BACKEND_URL;

  const [live, setLive] = useState<LiveReleaseState>({
    version: fallbackVersion,
    windowsVersion: fallbackVersion,
    androidVersion: fallbackVersion,
    windowsUrl: null,
    androidUrl: null,
    windowsSizeLabel: null,
    androidSizeLabel: null,
  });

  const [downloadToken, setDownloadToken] = useState<string>(() => {
    try {
      return window.sessionStorage.getItem(UNLOCK_TOKEN_KEY) || '';
    } catch {
      return '';
    }
  });
  const unlocked = Boolean(downloadToken);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const handleLock = () => {
    setDownloadToken('');
    setLive((prev) => ({ ...prev, windowsUrl: null, androidUrl: null }));
    setUsername('');
    setPassword('');
    setAuthError(null);
    try {
      window.sessionStorage.removeItem(UNLOCK_TOKEN_KEY);
    } catch {
      // ignore storage errors
    }
  };

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/download/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.token) {
        setAuthError(data.error || 'Incorrect username or password.');
        return;
      }
      setDownloadToken(data.token);
      setPassword('');
      try {
        window.sessionStorage.setItem(UNLOCK_TOKEN_KEY, data.token);
      } catch {
        // ignore storage errors
      }
    } catch {
      setAuthError('Could not reach verification server. Please wait a moment and try again.');
    } finally {
      setAuthLoading(false);
    }
  };

  // Load latest version badge from safe public metadata endpoint (works even when GitHub repo is Private!)
  useEffect(() => {
    let cancelled = false;
    void fetch(`${apiBase}/api/releases/latest`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          info: {
            version?: string;
            windowsVersion?: string;
            androidVersion?: string;
            windowsSizeBytes?: number | null;
            androidSizeBytes?: number | null;
          } | null
        ) => {
          if (cancelled || !info) return;
          setLive((prev) => ({
            ...prev,
            version: info.version || prev.version,
            windowsVersion: info.windowsVersion || info.version || prev.windowsVersion,
            androidVersion: info.androidVersion || info.version || prev.androidVersion,
            windowsSizeLabel: formatMb(info.windowsSizeBytes ?? undefined) || prev.windowsSizeLabel,
            androidSizeLabel: formatMb(info.androidSizeBytes ?? undefined) || prev.androidSizeLabel,
          }));
        }
      )
      .catch(() => {
        // Ignore offline errors
      });
    return () => {
      cancelled = true;
    };
  }, [apiBase]);

  // Fetch protected short-lived download URLs ONLY after server verifies username + password
  useEffect(() => {
    if (!downloadToken) return;
    let cancelled = false;
    void fetch(`${apiBase}/api/download/releases`, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${downloadToken}` },
    })
      .then(async (res) => {
        if (res.status === 401) {
          if (!cancelled) {
            handleLock();
            setAuthError('Session expired. Please sign in again to download.');
          }
          return null;
        }
        return res.ok ? res.json() : null;
      })
      .then(
        (
          info: {
            version?: string;
            windowsVersion?: string;
            androidVersion?: string;
            windowsSizeBytes?: number | null;
            androidSizeBytes?: number | null;
            windowsUrl?: string | null;
            androidUrl?: string | null;
          } | null
        ) => {
          if (cancelled || !info) return;
          setLive({
            version: info.version || fallbackVersion,
            windowsVersion: info.windowsVersion || info.version || fallbackVersion,
            androidVersion: info.androidVersion || info.version || fallbackVersion,
            windowsUrl: info.windowsUrl || null,
            androidUrl: info.androidUrl || null,
            windowsSizeLabel: formatMb(info.windowsSizeBytes ?? undefined),
            androidSizeLabel: formatMb(info.androidSizeBytes ?? undefined),
          });
        }
      )
      .catch(() => {
        // Keep current state on transient network blip
      });
    return () => {
      cancelled = true;
    };
  }, [apiBase, downloadToken, fallbackVersion]);

  const {
    version,
    windowsVersion,
    androidVersion,
    windowsUrl: windowsDownloadUrl,
    androidUrl: androidDownloadUrl,
    windowsSizeLabel,
    androidSizeLabel,
  } = live;

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col">
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-36 left-1/2 h-[380px] w-[620px] -translate-x-1/2 rounded-full bg-indigo-600/15 blur-[120px]" />
      </div>

      {/* Header */}
      <header className="relative z-10 mx-auto flex w-full max-w-5xl items-center justify-between px-5 py-5">
        <Link to="/" className="hover:opacity-90 transition">
          <BrandLogo size="md" />
        </Link>
        {!downloadOnly ? (
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/75 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 hover:text-white transition"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Open Web App</span>
          </Link>
        ) : unlocked ? (
          <button
            type="button"
            onClick={handleLock}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/75 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition cursor-pointer"
          >
            <Lock className="h-3.5 w-3.5" />
            <span>Lock</span>
          </button>
        ) : null}
      </header>

      {/* Main */}
      <main className="relative z-10 mx-auto flex w-full max-w-4xl flex-1 flex-col items-center px-5 py-8 sm:py-12">
        <img
          src="/priwatch-logo.jpg"
          alt="Priwatch"
          className="h-24 w-24 sm:h-28 sm:w-28 rounded-3xl object-cover shadow-2xl shadow-indigo-950/60 ring-1 ring-white/10 mb-5"
        />

        <div className="text-center max-w-xl">
          <span className="inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3.5 py-1 text-xs font-medium text-indigo-300">
            <span>Version {version}</span>
            <span>&middot;</span>
            <span>Private &amp; Account-Free</span>
          </span>

          <h1 className="mt-4 text-3xl sm:text-4xl font-bold tracking-tight text-white">
            Download Priwatch
          </h1>
          <p className="mt-3 text-sm sm:text-base text-slate-400 leading-relaxed">
            Install Priwatch on your Windows PC or Android phone to create private password-protected movie watch parties, stream local movies live, and talk in real time.
          </p>
        </div>

        {!unlocked ? (
          <form
            onSubmit={(e) => void handleUnlock(e)}
            className="mt-9 w-full max-w-md rounded-3xl border border-indigo-500/35 bg-[#111827]/95 p-6 sm:p-7 shadow-2xl space-y-4"
          >
            <div className="flex items-center gap-2.5 text-white">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
                <Lock className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold">Protected Download</h2>
                <p className="text-xs text-slate-400">Enter username and password to unlock downloads.</p>
              </div>
            </div>

            <div>
              <label htmlFor="dl-username" className="block text-xs font-medium text-slate-300 mb-1.5">
                Username
              </label>
              <input
                id="dl-username"
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter username"
                className="w-full rounded-xl border border-slate-700 bg-[#090d16] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
            </div>

            <div>
              <label htmlFor="dl-password" className="block text-xs font-medium text-slate-300 mb-1.5">
                Password
              </label>
              <div className="relative">
                <input
                  id="dl-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full rounded-xl border border-slate-700 bg-[#090d16] px-3.5 py-2.5 pr-10 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {authError && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={authLoading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 hover:from-indigo-500 hover:to-violet-500 disabled:opacity-60 transition cursor-pointer"
            >
              {authLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Verifying...</span>
                </>
              ) : (
                <>
                  <Lock className="h-4 w-4" />
                  <span>Unlock Downloads</span>
                </>
              )}
            </button>
          </form>
        ) : (
          <>
            {/* Download Cards */}
            <div className="mt-9 grid w-full grid-cols-1 gap-5 sm:grid-cols-2">
          {/* Windows (.exe) */}
          <div className="flex flex-col justify-between rounded-3xl border border-indigo-500/35 bg-gradient-to-b from-indigo-500/10 to-[#111827] p-6 sm:p-7 shadow-xl">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-lg shadow-indigo-500/25">
                  <Monitor className="h-6 w-6" />
                </div>
                <span className="rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1 font-mono text-[11px] text-slate-300">
                  v{windowsVersion} &middot; .exe{windowsSizeLabel ? ` · ${windowsSizeLabel}` : ''}
                </span>
              </div>

              <h2 className="mt-5 text-xl font-bold text-white">Windows Desktop</h2>
              <p className="mt-1.5 text-sm text-slate-400">
                Windows 10 &amp; Windows 11 (64-bit). Setup wizard, shortcuts, local file movie streaming, and screen sharing with system audio.
              </p>
            </div>

            <div className="mt-6">
              {windowsDownloadUrl ? (
                <a
                  href={windowsDownloadUrl}
                  rel="noopener noreferrer"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 hover:from-indigo-500 hover:to-violet-500 transition"
                >
                  <Download className="h-4 w-4" />
                  <span>Download for Windows (.exe)</span>
                </a>
              ) : (
                <div className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-3.5 text-xs font-medium text-slate-400 text-center">
                  <Clock className="h-4 w-4 text-amber-400 shrink-0" />
                  <span>Windows installer not yet published on GitHub Releases</span>
                </div>
              )}
            </div>
          </div>

          {/* Android (.apk) */}
          <div className="flex flex-col justify-between rounded-3xl border border-slate-700/80 bg-[#111827]/95 p-6 sm:p-7 shadow-xl">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-800 border border-slate-700 text-emerald-400">
                  <Smartphone className="h-6 w-6" />
                </div>
                <span className="rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1 font-mono text-[11px] text-slate-300">
                  v{androidVersion} &middot; .apk{androidSizeLabel ? ` · ${androidSizeLabel}` : ''}
                </span>
              </div>

              <h2 className="mt-5 text-xl font-bold text-white">Android Mobile</h2>
              <p className="mt-1.5 text-sm text-slate-400">
                Android 10 and newer. Direct install APK with portrait &amp; landscape movie player, mic/camera controls, and touch-friendly UI.
              </p>
            </div>

            <div className="mt-6">
              {androidDownloadUrl ? (
                <a
                  href={androidDownloadUrl}
                  rel="noopener noreferrer"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-emerald-950/40 hover:bg-emerald-500 transition"
                >
                  <Download className="h-4 w-4" />
                  <span>Download for Android (.apk)</span>
                </a>
              ) : (
                <div className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-3.5 text-xs font-medium text-slate-400 text-center">
                  <Clock className="h-4 w-4 text-amber-400 shrink-0" />
                  <span>Android APK not yet published on GitHub Releases</span>
                </div>
              )}
            </div>
          </div>
        </div>

        <p className="mt-5 text-center text-xs text-slate-400">
          Download links stay active for 15 minutes per sign-in. Click <strong className="text-slate-200">Lock</strong> when finished.
        </p>
          </>
        )}

        {/* Installation Instructions */}
        <section className="mt-10 grid w-full grid-cols-1 gap-5 sm:grid-cols-2">
          <div className="rounded-2xl border border-slate-800 bg-[#0e1422] p-5">
            <h3 className="text-sm font-semibold text-white">Windows Installation</h3>
            <ol className="mt-3 list-decimal list-inside space-y-2 text-xs text-slate-400 leading-relaxed">
              <li>Download <code className="text-slate-200">Priwatch-Setup.exe</code> above.</li>
              <li>Double-click the installer to launch the setup wizard.</li>
              <li>
                If Windows SmartScreen warns about an unverified publisher, click{' '}
                <strong className="text-slate-200">More info → Run anyway</strong>.
              </li>
              <li>Launch <strong className="text-slate-200">Priwatch</strong> from your Desktop or Start Menu shortcut.</li>
            </ol>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-[#0e1422] p-5">
            <h3 className="text-sm font-semibold text-white">Android Installation</h3>
            <ol className="mt-3 list-decimal list-inside space-y-2 text-xs text-slate-400 leading-relaxed">
              <li>Download <code className="text-slate-200">Priwatch.apk</code> on your Android phone.</li>
              <li>Open the downloaded file from your Notifications or Files app.</li>
              <li>
                If prompted, allow <strong className="text-slate-200">Install unknown apps</strong> for your browser/Files app.
              </li>
              <li>Tap <strong className="text-slate-200">Install</strong>, open Priwatch, and allow Camera &amp; Microphone when joining a room.</li>
            </ol>
          </div>
        </section>

        <div className="mt-8 flex w-full items-start gap-2.5 rounded-2xl border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
          <span>
            No login, account registration, or meeting history. Official installers are hosted exclusively on GitHub Releases
            {downloadOnly ? (
              '. Install the Windows or Android app to create and join private rooms.'
            ) : (
              <>
                {' '}&mdash; or you can{' '}
                <Link to="/" className="underline font-medium hover:text-white">
                  join directly in your browser
                </Link>
                .
              </>
            )}
          </span>
        </div>

        <p className="mt-6 text-center text-xs text-slate-500">
          Built by <span className="font-medium text-indigo-300">Assees Ahamed A</span>
        </p>
      </main>
    </div>
  );
}
