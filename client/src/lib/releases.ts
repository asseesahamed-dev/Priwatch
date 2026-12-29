export interface ReleaseConfig {
  version: string;
  githubRepo: string;
  releasesPageUrl: string | null;
  windowsDownloadUrl: string | null;
  androidDownloadUrl: string | null;
}

function normalizeHttpsUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim() || '';
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

const version = ((import.meta.env.VITE_APP_VERSION as string | undefined)?.trim() || '1.0.0').replace(
  /^v/i,
  ''
);

const githubRepo = (
  (import.meta.env.VITE_GITHUB_REPO as string | undefined)?.trim() ||
  'asseesahamed-dev/Priwatch'
)
  .replace(/^https?:\/\/github\.com\//i, '')
  .replace(/\/+$/, '');

const explicitWindows = normalizeHttpsUrl(
  import.meta.env.VITE_WINDOWS_DOWNLOAD_URL as string | undefined
);
const explicitAndroid = normalizeHttpsUrl(
  import.meta.env.VITE_ANDROID_DOWNLOAD_URL as string | undefined
);

/**
 * Only exposes real download links configured via HTTPS environment variables.
 * Never fabricates placeholder links or fake buttons when installers are not yet uploaded.
 */
export const RELEASE_CONFIG: ReleaseConfig = {
  version,
  githubRepo,
  releasesPageUrl: githubRepo ? `https://github.com/${githubRepo}/releases/latest` : null,
  windowsDownloadUrl: explicitWindows,
  androidDownloadUrl: explicitAndroid,
};
