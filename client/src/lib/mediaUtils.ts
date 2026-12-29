export interface ScreenShareSupportInfo {
  supported: boolean;
  isMobile: boolean;
  isAndroid: boolean;
  isWindows: boolean;
  systemAudioHint: string;
}

export function getScreenShareSupport(): ScreenShareSupportInfo {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isMobile = isAndroid || isIOS || /Mobile/i.test(ua);
  const isWindows = /Windows/i.test(ua);
  const supported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function');

  let systemAudioHint: string;
  if (!supported) {
    systemAudioHint = isMobile
      ? 'This mobile browser does not support screen sharing. You can still view shared screens from desktop participants.'
      : 'This browser does not support screen sharing. Try Chrome, Edge, or Firefox on desktop.';
  } else if (isAndroid) {
    systemAudioHint =
      'Android browsers generally do not allow sharing device/system audio during screen capture. Your microphone will remain active.';
  } else if (isWindows) {
    systemAudioHint =
      'In Chrome or Edge on Windows, check "Also share system audio" (for Entire Screen) or "Also share tab audio" (for a browser tab).';
  } else {
    systemAudioHint =
      'System audio sharing depends on your browser and OS. Browser tab audio is usually supported; full system audio may be unavailable.';
  }

  return {
    supported,
    isMobile,
    isAndroid,
    isWindows,
    systemAudioHint,
  };
}

export function isInsecureRemoteOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.isSecureContext) return false;
  const host = window.location.hostname;
  return host !== 'localhost' && host !== '127.0.0.1';
}

export function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

const AVATAR_PALETTES = [
  'from-indigo-500 to-blue-600',
  'from-violet-500 to-purple-600',
  'from-blue-500 to-cyan-600',
  'from-emerald-500 to-teal-600',
  'from-fuchsia-500 to-pink-600',
  'from-sky-500 to-indigo-600',
  'from-amber-500 to-orange-600',
];

export function getAvatarGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTES[Math.abs(hash) % AVATAR_PALETTES.length];
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors
    }
  }
}
