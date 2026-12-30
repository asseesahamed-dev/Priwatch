import { useEffect, useState } from 'react';
import { Download, Sparkles, X } from 'lucide-react';
import { RELEASE_CONFIG } from '../lib/releases';

interface AvailableUpdate {
  latestVersion: string;
  currentVersion: string;
  downloadUrl: string;
  sizeMb: string | null;
}

function parseSemver(raw: string): [number, number, number] | null {
  const match = raw.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  if (!a || !b) return false;
  if (a[0] !== b[0]) return a[0] > b[0];
  if (a[1] !== b[1]) return a[1] > b[1];
  return a[2] > b[2];
}

export function UpdateBanner() {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const repo = RELEASE_CONFIG.githubRepo;
    const current = RELEASE_CONFIG.version;
    if (!repo) return;

    let cancelled = false;
    type GhAsset = { name?: string; browser_download_url?: string; size?: number };
    type GhRelease = { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: GhAsset[] };

    const check = () => {
      void fetch(`https://api.github.com/repos/${repo}/releases/latest`, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: GhRelease | null) => {
          if (cancelled || !data || data.draft || data.prerelease) return;
          const latestClean = (data.tag_name || '').trim().replace(/^v/i, '');
          if (!latestClean || !isNewerVersion(latestClean, current)) return;
          const assets = Array.isArray(data.assets) ? data.assets : [];
          const exeAsset = assets.find((a) => /Priwatch-Setup\.exe$/i.test(a.name || ''));
          if (!exeAsset?.browser_download_url) return;
          setUpdate({
            latestVersion: latestClean,
            currentVersion: current.replace(/^v/i, ''),
            downloadUrl: exeAsset.browser_download_url,
            sizeMb:
              exeAsset.size && exeAsset.size > 0
                ? `${(exeAsset.size / (1024 * 1024)).toFixed(1)} MB`
                : null,
          });
        })
        .catch(() => {
          // Silent when offline
        });
    };

    check();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!update || dismissed) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 w-[min(360px,calc(100vw-2rem))] rounded-2xl border border-indigo-500/40 bg-[#0f172a]/95 p-4 text-slate-100 shadow-2xl backdrop-blur-md">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 text-indigo-300">
          <Sparkles className="h-4 w-4 shrink-0" />
          <span className="text-xs font-semibold uppercase tracking-wider">
            Update Available
          </span>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss update notification"
          className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <p className="mt-1.5 text-sm font-semibold text-white">
        Priwatch v{update.latestVersion} is ready
      </p>
      <p className="mt-1 text-xs text-slate-400 leading-relaxed">
        You are on v{update.currentVersion}. Works over Wi-Fi or mobile data
        {update.sizeMb ? ` · ${update.sizeMb} download` : ''}. Run the installer to update without losing settings.
      </p>

      <div className="mt-3.5 flex items-center gap-2">
        <a
          href={update.downloadUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:from-indigo-500 hover:to-violet-500 transition"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Download Update</span>
        </a>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-700 hover:text-white cursor-pointer transition"
        >
          Later
        </button>
      </div>
    </div>
  );
}
