const raw = (process.env.EXPO_PUBLIC_SERVER_URL || '').trim();
export const SERVER_URL = raw.replace(/\/+$/, '');

export const APP_VERSION = (process.env.EXPO_PUBLIC_APP_VERSION || '1.1.6')
  .trim()
  .replace(/^v/i, '');

export const GITHUB_REPO = (
  process.env.EXPO_PUBLIC_GITHUB_REPO || 'asseesahamed-dev/Priwatch'
)
  .trim()
  .replace(/^https?:\/\/github\.com\//i, '')
  .replace(/\/+$/, '');

export function assertServerConfigured(): void {
  if (!SERVER_URL) {
    throw new Error(
      'Backend server URL is not configured in this build. Set EXPO_PUBLIC_SERVER_URL when compiling the APK.'
    );
  }
}
