const raw = (process.env.EXPO_PUBLIC_SERVER_URL || '').trim();
export const SERVER_URL = raw.replace(/\/+$/, '');

export function assertServerConfigured(): void {
  if (!SERVER_URL) {
    throw new Error(
      'Backend server URL is not configured in this build. Set EXPO_PUBLIC_SERVER_URL when compiling the APK.'
    );
  }
}
