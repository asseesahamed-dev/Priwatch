import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  BUFFER_MODE_LIST,
  computeSyncAction,
  getAllowedQualityTiers,
  type BufferMode,
  type ConcreteQualityTier,
  type QualityTier,
} from '@privateroom/shared';
import {
  AlertTriangle,
  Film,
  FolderOpen,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Radio,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  isTauriDesktop,
  pickNativeMovieFile,
  startNativeSmartMovieStream,
  stopNativeLocalMovieServer,
} from '../lib/desktopBridge';
import { formatResolutionLabel } from '../lib/webrtcQuality';
import type { SyncStatus, WatchPartyState } from '../types';

type CapturableVideoElement = HTMLVideoElement & {
  captureStream?: (frameRate?: number) => MediaStream;
  mozCaptureStream?: (frameRate?: number) => MediaStream;
};

function formatFullClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

function parseJumpTimeInput(raw: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (/^\d+(\.\d+)?$/.test(cleaned)) {
    const secs = Number(cleaned);
    return Number.isFinite(secs) && secs >= 0 ? secs : null;
  }
  const parts = cleaned.split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return null;
}

function PipPreviewVideo({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const attach = () => {
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      el.muted = true;
      void el.play().catch(() => {});
    };
    attach();
    stream.addEventListener('addtrack', attach);
    stream.addEventListener('removetrack', attach);
    return () => {
      stream.removeEventListener('addtrack', attach);
      stream.removeEventListener('removetrack', attach);
    };
  }, [stream]);

  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      className="h-full w-full object-cover"
    />
  );
}

interface WatchPartyPlayerProps {
  watchParty: WatchPartyState | null;
  remoteMovieStream: MediaStream | null;
  clockOffsetMs: number;
  isHost: boolean;
  speakerMuted: boolean;
  onSetSource: (payload: {
    sourceType: 'url' | 'local';
    url?: string;
    title: string;
    fileSize?: number;
    durationSec?: number;
  }) => void;
  onControl: (payload: {
    action: 'play' | 'pause' | 'seek' | 'rate' | 'heartbeat';
    currentTime: number;
    durationSec?: number;
    playbackRate: number;
    isPlaying: boolean;
  }) => void;
  onPublishMovieStream: (stream: MediaStream) => Promise<void>;
  onStopMovieStream: () => void;
  onUnlockRemoteAudio?: () => void;
  onStop: () => void;
  onReportSyncStatus: (status: SyncStatus, driftMs: number) => void;
  onSwitchToScreenShare?: () => void;
  // Additive callbacks & props for ahead-of-playback buffering, independent participant quality & fullscreen PiP
  onHostDesktopMovieSelected?: (filePath: string, title: string) => void;
  onHostSeekCommitNotify?: (timeSec: number) => void;
  onHostDurationDetected?: (durationSec: number) => void;
  onHostTimeUpdateNotify?: (timeSec: number, isPlaying: boolean) => void;
  hostMaxQuality?: ConcreteQualityTier;
  participantQuality?: QualityTier;
  participantActiveQuality?: ConcreteQualityTier;
  onParticipantQualityChange?: (tier: QualityTier) => void;
  bufferMode?: BufferMode;
  onBufferModeChange?: (mode: BufferMode) => void;
  wifiOnly?: boolean;
  onWifiOnlyChange?: (enabled: boolean) => void;
  bufferedAheadSec?: number;
  targetBufferSec?: number;
  bufferedBytes?: number;
  pausedForCellular?: boolean;
  bufferActive?: boolean;
  pipStream?: MediaStream | null;
  pipName?: string;
  pipCamEnabled?: boolean;
}

export function WatchPartyPlayer({
  watchParty,
  remoteMovieStream,
  clockOffsetMs,
  isHost,
  speakerMuted,
  onSetSource,
  onControl,
  onPublishMovieStream,
  onStopMovieStream,
  onUnlockRemoteAudio,
  onStop,
  onReportSyncStatus,
  onSwitchToScreenShare,
  onHostDesktopMovieSelected,
  onHostSeekCommitNotify,
  onHostDurationDetected,
  onHostTimeUpdateNotify,
  hostMaxQuality = '1080p',
  participantQuality = 'auto',
  participantActiveQuality = '720p',
  onParticipantQualityChange,
  bufferMode = 'balanced',
  onBufferModeChange,
  wifiOnly = false,
  onWifiOnlyChange,
  bufferedAheadSec = 0,
  targetBufferSec = 120,
  bufferedBytes = 0,
  pausedForCellular = false,
  bufferActive = false,
  pipStream = null,
  pipName = '',
  pipCamEnabled = false,
}: WatchPartyPlayerProps) {
  const videoRef = useRef<CapturableVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const localObjectUrlRef = useRef<string | null>(null);
  const capturedStreamRef = useRef<MediaStream | null>(null);
  const capturedSourceUrlRef = useRef<string>('');
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaElementSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const mediaElementNodeRef = useRef<HTMLVideoElement | null>(null);
  const hostGainNodeRef = useRef<GainNode | null>(null);
  const compressorNodeRef = useRef<DynamicsCompressorNode | null>(null);
  const streamDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const audioPollTimerRef = useRef<number | null>(null);
  const attachedMovieVideoSigRef = useRef<string>('');
  const attachedMovieAudioSigRef = useRef<string>('');
  const isSeekingRef = useRef(false);
  const isDraggingSeekRef = useRef(false);
  const seekTrackRef = useRef<HTMLDivElement | null>(null);
  const seekBaseOffsetSecRef = useRef(0);
  const currentTimeRef = useRef(0);
  const probedDurationSecRef = useRef(0);
  const desktopStreamModeRef = useRef<'direct' | 'remux' | 'transcode' | null>(null);
  const pendingSeekTargetRef = useRef<number | null>(null);
  const seekLockTimerRef = useRef<number | null>(null);
  const seekRequestIdRef = useRef(0);
  const controlsHideTimerRef = useRef<number | null>(null);
  const isHoveringControlsRef = useRef(false);
  const bufferMenuOpenRef = useRef(false);
  const effectiveIsPlayingRef = useRef(false);
  const lastReportedRef = useRef<{ status: SyncStatus; at: number }>({ status: 'synced', at: 0 });

  const [urlInput, setUrlInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [localFileUrl, setLocalFileUrl] = useState<string | null>(null);
  const [isDesktopLocalStream, setIsDesktopLocalStream] = useState(false);
  const [desktopFilePath, setDesktopFilePath] = useState<string | null>(null);
  const [desktopStreamMode, setDesktopStreamMode] = useState<'direct' | 'remux' | 'transcode' | null>(null);
  const [seekBaseOffsetSec, setSeekBaseOffsetSec] = useState(0);
  const [largeFileNotice, setLargeFileNotice] = useState<string | null>(null);
  const [showPicker, setShowPicker] = useState(false);

  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPlayingLocal, setIsPlayingLocal] = useState(false);
  const [localVolume, setLocalVolume] = useState(1);
  const [localMuted, setLocalMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isBuffering, setIsBuffering] = useState(false);
  const [hasFirstFrame, setHasFirstFrame] = useState(false);
  const [isStreamingLive, setIsStreamingLive] = useState(false);
  const [streamHasAudio, setStreamHasAudio] = useState(false);
  const [needsTapToPlay, setNeedsTapToPlay] = useState(false);
  const [needsEnableAudio, setNeedsEnableAudio] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [resolutionLabel, setResolutionLabel] = useState<string | null>(null);
  const [fitMode, setFitMode] = useState<'contain' | 'cover' | 'fill'>('contain');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pipDismissed, setPipDismissed] = useState(false);
  const [bufferMenuOpen, setBufferMenuOpen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isDraggingSeek, setIsDraggingSeek] = useState(false);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverPct, setHoverPct] = useState(0);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpInput, setJumpInput] = useState('');
  const [syncBadge, setSyncBadge] = useState<{ status: SyncStatus; driftMs: number }>({
    status: 'synced',
    driftMs: 0,
  });

  const isHostLocalStream = Boolean(watchParty?.active && watchParty.sourceType === 'local' && isHost);
  const isViewerLiveStream = Boolean(watchParty?.active && watchParty.sourceType === 'local' && !isHost);
  const isUrlMode = Boolean(watchParty?.active && watchParty.sourceType === 'url');

  // Cleanup object URLs, desktop stream server & captured streams on unmount
  useEffect(() => {
    return () => {
      if (localObjectUrlRef.current) {
        URL.revokeObjectURL(localObjectUrlRef.current);
        localObjectUrlRef.current = null;
      }
      if (isTauriDesktop()) {
        void stopNativeLocalMovieServer().catch(() => {});
      }
      if (audioPollTimerRef.current) {
        window.clearInterval(audioPollTimerRef.current);
        audioPollTimerRef.current = null;
      }
      if (seekLockTimerRef.current) {
        window.clearTimeout(seekLockTimerRef.current);
        seekLockTimerRef.current = null;
      }
      if (controlsHideTimerRef.current) {
        window.clearTimeout(controlsHideTimerRef.current);
        controlsHideTimerRef.current = null;
      }
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      mediaElementSourceRef.current = null;
      mediaElementNodeRef.current = null;
      hostGainNodeRef.current = null;
      streamDestRef.current = null;
      capturedStreamRef.current = null;
      capturedSourceUrlRef.current = '';
    };
  }, []);

  // Reset local preview when Watch Party stops or changes away from local file
  // (Keep persistent AudioContext alive while <video> element exists so 2nd movie still has audio!)
  useEffect(() => {
    if (!watchParty?.active || watchParty.sourceType !== 'local') {
      if (audioPollTimerRef.current) {
        window.clearInterval(audioPollTimerRef.current);
        audioPollTimerRef.current = null;
      }
      if (seekLockTimerRef.current) {
        window.clearTimeout(seekLockTimerRef.current);
        seekLockTimerRef.current = null;
      }
      if (controlsHideTimerRef.current) {
        window.clearTimeout(controlsHideTimerRef.current);
        controlsHideTimerRef.current = null;
      }
      setLocalFileUrl(null);
      setIsDesktopLocalStream(false);
      setDesktopFilePath(null);
      setDesktopStreamMode(null);
      desktopStreamModeRef.current = null;
      probedDurationSecRef.current = 0;
      setSeekBaseOffsetSec(0);
      seekBaseOffsetSecRef.current = 0;
      pendingSeekTargetRef.current = null;
      isSeekingRef.current = false;
      currentTimeRef.current = 0;
      setLargeFileNotice(null);
      setIsStreamingLive(false);
      setStreamHasAudio(false);
      capturedStreamRef.current = null;
      capturedSourceUrlRef.current = '';
      if (localObjectUrlRef.current) {
        URL.revokeObjectURL(localObjectUrlRef.current);
        localObjectUrlRef.current = null;
      }
      if (isTauriDesktop()) {
        void stopNativeLocalMovieServer().catch(() => {});
      }
    }
    setVideoError(null);
    setNeedsTapToPlay(false);
    setNeedsEnableAudio(false);
    setResolutionLabel(null);
    setHasFirstFrame(false);
    setIsBuffering(false);
    attachedMovieVideoSigRef.current = '';
    attachedMovieAudioSigRef.current = '';
    if (watchParty?.active) {
      setShowPicker(false);
    }
  }, [watchParty?.active, watchParty?.sourceType, watchParty?.title, watchParty?.url]);

  // Keep screen awake on Windows & Android during long (up to 5-hour) movies
  useEffect(() => {
    if (!watchParty?.active || !watchParty.isPlaying) return;
    let wakeLock: { release: () => Promise<void> } | null = null;
    let cancelled = false;

    const acquire = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock && !document.hidden) {
          const lock = await nav.wakeLock.request('screen');
          if (cancelled) {
            void lock.release().catch(() => {});
          } else {
            wakeLock = lock;
          }
        }
      } catch {
        // Wake Lock may be unsupported or blocked by battery saver
      }
    };

    void acquire();
    const onVis = () => {
      if (!document.hidden && !cancelled) void acquire();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      if (wakeLock) void wakeLock.release().catch(() => {});
    };
  }, [watchParty?.active, watchParty?.isPlaying]);

  const reportSync = (status: SyncStatus, driftMs: number, force = false) => {
    setSyncBadge({ status, driftMs });
    const now = Date.now();
    const prev = lastReportedRef.current;
    if (force || prev.status !== status || now - prev.at > 4000) {
      lastReportedRef.current = { status, at: now };
      onReportSyncStatus(status, driftMs);
    }
  };

  /**
   * Routes the host's <video> element ONCE through a persistent Web Audio pipeline:
   *   video -> 5.1-to-2.0 speaker downmix (folds Center dialogue into L+R!)
   *         -> gentle dialogue compressor
   *         -> (A) hostGain -> ctx.destination  (host speakers, independent mute/volume)
   *         -> (B) MediaStreamDestination       (WebRTC participants)
   * Guarantees host AND participants hear the 100% IDENTICAL, synchronized, loud-dialogue audio!
   */
  const ensureUnifiedHostAudioGraph = (
    el: HTMLVideoElement
  ): MediaStreamTrack | null => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;

      // Reuse existing AudioContext ONLY if it is bound to the exact same mounted <video> element AND its output track is still live!
      const existingMixed = streamDestRef.current?.stream.getAudioTracks()[0];
      if (
        audioCtxRef.current &&
        mediaElementNodeRef.current === el &&
        streamDestRef.current &&
        audioCtxRef.current.state !== 'closed' &&
        existingMixed &&
        existingMixed.readyState === 'live'
      ) {
        if (audioCtxRef.current.state === 'suspended') {
          void audioCtxRef.current.resume().catch(() => {});
        }
        el.muted = false;
        el.volume = 1;
        return existingMixed;
      }

      // Close any stale AudioContext bound to an unmounted <video> element
      if (audioCtxRef.current && mediaElementNodeRef.current !== el) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
        mediaElementSourceRef.current = null;
        mediaElementNodeRef.current = null;
        hostGainNodeRef.current = null;
        streamDestRef.current = null;
      }

      // If switching to a 2nd movie on the same mounted <video>, re-create MediaStreamDestination cleanly
      if (
        audioCtxRef.current &&
        mediaElementNodeRef.current === el &&
        mediaElementSourceRef.current &&
        audioCtxRef.current.state !== 'closed'
      ) {
        const ctx = audioCtxRef.current;
        const nextDest = ctx.createMediaStreamDestination();
        nextDest.channelCount = 2;
        nextDest.channelCountMode = 'explicit';
        // Connect through dialogue-preserving downmix+compressor node when available
        (compressorNodeRef.current || mediaElementSourceRef.current).connect(nextDest);
        streamDestRef.current = nextDest;
        el.muted = false;
        el.volume = 1;
        if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
        return nextDest.stream.getAudioTracks()[0] || null;
      }

      // Fresh AudioContext bound to this <video> element
      const ctx = new AudioCtx({ sampleRate: 48000 });
      const source = ctx.createMediaElementSource(el);

      const downmix = ctx.createGain();
      downmix.channelCount = 2;
      downmix.channelCountMode = 'explicit';
      downmix.channelInterpretation = 'speakers';
      downmix.gain.value = 1.0;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.knee.value = 12;
      compressor.ratio.value = 3;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.15;

      const hostGain = ctx.createGain();
      hostGain.gain.value = speakerMuted || localMuted ? 0 : localVolume;

      const dest = ctx.createMediaStreamDestination();
      dest.channelCount = 2;
      dest.channelCountMode = 'explicit';

      source.connect(downmix);
      downmix.connect(compressor);
      compressor.connect(hostGain);
      hostGain.connect(ctx.destination);
      compressor.connect(dest);

      // Keep <video> unmuted at volume=1 so Web Audio always feeds BOTH host speakers AND participants
      el.muted = false;
      el.volume = 1;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }

      audioCtxRef.current = ctx;
      mediaElementSourceRef.current = source;
      mediaElementNodeRef.current = el;
      hostGainNodeRef.current = hostGain;
      compressorNodeRef.current = compressor;
      streamDestRef.current = dest;

      const mixedTrack = dest.stream.getAudioTracks()[0] || null;
      console.log('[PrivateRoom:HostAudio] Unified host+participant stereo downmix graph active', {
        sampleRate: ctx.sampleRate,
        state: ctx.state,
        mixedTrackState: mixedTrack?.readyState || 'none',
      });
      return mixedTrack;
    } catch (err) {
      console.warn('[PrivateRoom:HostAudio] Unified AudioContext fallback to captureStream audio:', err);
      return null;
    }
  };

  // Capture the host's local <video> element ONCE per source (repeated captureStream() leaks WebView2 GPU memory!)
  const captureAndPublishHostVideo = async (el: CapturableVideoElement) => {
    const captureFn = el.captureStream || el.mozCaptureStream;
    if (typeof captureFn !== 'function') {
      setVideoError(
        'This browser does not support video captureStream(). Open Priwatch in Google Chrome, Microsoft Edge, or Firefox — or switch to Live Screen Share.'
      );
      return;
    }

    const currentSrc = el.currentSrc || el.src || '';
    const existing = capturedStreamRef.current;
    // Reuse the existing captured MediaStream only when its video (and audio, if present) tracks are still live!
    const existingHasLiveVideo = Boolean(
      existing && existing.getVideoTracks().some((t) => t.readyState === 'live')
    );
    const existingAudioTracks = existing?.getAudioTracks() || [];
    const existingAudioHealthy =
      existingAudioTracks.length === 0 ||
      existingAudioTracks.some((t) => t.readyState === 'live');
    if (
      existing &&
      capturedSourceUrlRef.current === currentSrc &&
      existingHasLiveVideo &&
      existingAudioHealthy
    ) {
      if (audioCtxRef.current?.state === 'suspended') {
        void audioCtxRef.current.resume().catch(() => {});
      }
      await onPublishMovieStream(existing);
      return;
    }

    try {
      // First wire unified AudioContext so host AND participants share ONE synchronized dialogue-safe audio clock
      const mixedAudioTrack = ensureUnifiedHostAudioGraph(el);

      // Cap capture at 24 FPS for cinematic smoothness and 60% lower RAM/CPU pressure on 5GB+ movies
      const captured = captureFn.call(el, 24);
      const videoTracks = captured.getVideoTracks();
      const rawAudioTracks = captured.getAudioTracks();

      if (videoTracks.length === 0) {
        // Wait for first decoded frame before publishing
        return;
      }

      if (audioPollTimerRef.current) {
        window.clearInterval(audioPollTimerRef.current);
        audioPollTimerRef.current = null;
      }

      const finalAudioTrack = mixedAudioTrack || rawAudioTracks[0] || null;
      const publishStream = finalAudioTrack
        ? new MediaStream([videoTracks[0], finalAudioTrack])
        : new MediaStream([videoTracks[0]]);

      capturedStreamRef.current = publishStream;
      capturedSourceUrlRef.current = currentSrc;
      setStreamHasAudio(Boolean(finalAudioTrack));
      setIsStreamingLive(true);

      console.log('[PrivateRoom:HostAudio] Captured host movie stream (24fps cap, unified A/V)', {
        usingUnifiedGraph: Boolean(mixedAudioTrack),
        rawAudioTrackCount: rawAudioTracks.length,
        videoTrackCount: videoTracks.length,
        audioReadyState: finalAudioTrack?.readyState || 'none',
        audioEnabled: finalAudioTrack?.enabled ?? false,
        streamId: publishStream.id,
      });

      await onPublishMovieStream(publishStream);

      // Fallback poll only if unified graph wasn't created and Chromium attaches raw audio asynchronously
      if (!finalAudioTrack) {
        let attempts = 0;
        audioPollTimerRef.current = window.setInterval(() => {
          attempts += 1;
          const retryMixed = streamDestRef.current?.stream.getAudioTracks()[0] || null;
          const latestAudio = retryMixed || captured.getAudioTracks()[0] || null;
          if (latestAudio) {
            if (audioPollTimerRef.current) {
              window.clearInterval(audioPollTimerRef.current);
              audioPollTimerRef.current = null;
            }
            const upgraded = new MediaStream([videoTracks[0], latestAudio]);
            capturedStreamRef.current = upgraded;
            setStreamHasAudio(true);
            void onPublishMovieStream(upgraded);
          } else if (attempts >= 16) {
            if (audioPollTimerRef.current) {
              window.clearInterval(audioPollTimerRef.current);
              audioPollTimerRef.current = null;
            }
          }
        }, 500);
      }
    } catch (err) {
      console.warn('[movie-stream] captureStream failed:', err);
      setVideoError(
        'Unable to capture this movie stream directly (it may be protected or use an unsupported codec). Try an H.264/AAC .mp4 file or switch to Live Screen Share.'
      );
    }
  };

  // Attach incoming WebRTC remote movie VIDEO + AUDIO into ONE combined MediaStream on <video>
  // so the browser locks audio/video lip-sync clocks together (zero separate-<audio> delay drift!).
  useEffect(() => {
    if (!isViewerLiveStream) return;
    const videoEl = videoRef.current;
    const audioEl = remoteAudioRef.current;
    if (!videoEl) return;

    // Ensure separate <audio> element stays cleared so movie audio never duplicates or drifts
    if (audioEl && audioEl.srcObject) {
      audioEl.srcObject = null;
    }

    const liveVideoTracks = remoteMovieStream
      ? remoteMovieStream.getVideoTracks().filter((t) => t.readyState !== 'ended')
      : [];
    const liveAudioTracks = remoteMovieStream
      ? remoteMovieStream.getAudioTracks().filter((t) => t.readyState !== 'ended')
      : [];

    const videoSig = liveVideoTracks.map((t) => t.id).sort().join(',');
    const audioSig = liveAudioTracks.map((t) => t.id).sort().join(',');
    const combinedSig = `${videoSig}|${audioSig}`;

    setStreamHasAudio(liveAudioTracks.length > 0);

    if (videoSig) {
      if (attachedMovieVideoSigRef.current !== combinedSig) {
        attachedMovieVideoSigRef.current = combinedSig;
        attachedMovieAudioSigRef.current = audioSig;

        const wantMuted = speakerMuted || localMuted;
        const combinedStream = new MediaStream([...liveVideoTracks, ...liveAudioTracks]);
        videoEl.srcObject = combinedStream;
        videoEl.volume = localVolume;
        videoEl.muted = wantMuted;

        console.log('[PrivateRoom:ViewerAV] Attached unified A/V movie stream for tight lip-sync', {
          videoTracks: liveVideoTracks.length,
          audioTracks: liveAudioTracks.length,
          muted: videoEl.muted,
          volume: videoEl.volume,
        });

        void videoEl
          .play()
          .then(() => {
            setNeedsTapToPlay(false);
            setNeedsEnableAudio(false);
            setIsBuffering(false);
            if (videoEl.videoWidth > 0) setHasFirstFrame(true);
            reportSync('synced', 0, true);
          })
          .catch(() => {
            // If browser blocked unmuted autoplay, play video muted immediately and show Enable Movie Audio
            if (!wantMuted && liveAudioTracks.length > 0) {
              videoEl.muted = true;
              setNeedsEnableAudio(true);
              void videoEl
                .play()
                .then(() => {
                  setNeedsTapToPlay(false);
                  setIsBuffering(false);
                  if (videoEl.videoWidth > 0) setHasFirstFrame(true);
                  reportSync('synced', 0, true);
                })
                .catch(() => {
                  setNeedsTapToPlay(true);
                });
            } else {
              setNeedsTapToPlay(true);
            }
          });
      } else if (videoEl.paused && watchParty?.isPlaying) {
        void videoEl.play().catch(() => {});
      }
    } else if (!hasFirstFrame) {
      attachedMovieVideoSigRef.current = '';
      attachedMovieAudioSigRef.current = '';
      setIsBuffering(true);
      reportSync('buffering', 0, true);
    }
  }, [isViewerLiveStream, remoteMovieStream, watchParty?.isPlaying, hasFirstFrame]);

  // Keep <video> / hostGainNode volume & mute synced without resetting srcObject
  useEffect(() => {
    const videoEl = videoRef.current;
    const audioEl = remoteAudioRef.current;
    if (audioEl && audioEl.srcObject) {
      audioEl.srcObject = null;
    }
    if (!videoEl) return;

    const wantMuted = speakerMuted || localMuted;

    // When host uses the unified Web Audio graph, control ONLY hostGainNode so participants are NEVER muted!
    if (hostGainNodeRef.current && mediaElementNodeRef.current === videoEl) {
      hostGainNodeRef.current.gain.value = wantMuted ? 0 : localVolume;
      videoEl.muted = false;
      videoEl.volume = 1;
      if (!wantMuted && audioCtxRef.current?.state === 'suspended') {
        void audioCtxRef.current.resume().catch(() => {});
      }
      return;
    }

    videoEl.volume = localVolume;
    if (isViewerLiveStream && needsEnableAudio && !wantMuted) {
      // Keep muted until the user clicks "Enable Movie Audio" so video doesn't pause
      videoEl.muted = true;
      return;
    }
    videoEl.muted = wantMuted;
    if (!wantMuted && videoEl.srcObject && videoEl.paused && watchParty?.isPlaying) {
      void videoEl
        .play()
        .then(() => setNeedsEnableAudio(false))
        .catch(() => setNeedsEnableAudio(true));
    }
  }, [speakerMuted, localMuted, localVolume, localFileUrl, isViewerLiveStream, needsEnableAudio, watchParty?.isPlaying]);

  // Self-healing buffering watchdog for live WebRTC streams:
  // Chromium sometimes skips firing `onPlaying` after a brief live packet hiccup.
  useEffect(() => {
    if (!isViewerLiveStream || !isBuffering) return;
    const watchdog = window.setInterval(() => {
      const el = videoRef.current;
      if (!el) return;
      if (el.readyState >= 2 && el.videoWidth > 0 && !el.paused) {
        setHasFirstFrame(true);
        setIsBuffering(false);
        reportSync('synced', 0, true);
      } else if (el.srcObject && el.paused && watchParty?.isPlaying) {
        void el.play().catch(() => {});
      }
    }, 1200);
    return () => window.clearInterval(watchdog);
  }, [isViewerLiveStream, isBuffering, watchParty?.isPlaying]);

  // Sync URL-mode playback for participants (host drives via Socket.IO)
  useEffect(() => {
    if (isHost || !isUrlMode) return;
    const el = videoRef.current;
    if (!el || !watchParty) return;

    if (watchParty.isPlaying && el.paused) {
      void el.play().catch(() => setNeedsTapToPlay(true));
    } else if (!watchParty.isPlaying && !el.paused) {
      el.pause();
    }

    const action = computeSyncAction(watchParty, el.currentTime, Date.now(), clockOffsetMs);
    if (action.type === 'seek' && !isSeekingRef.current) {
      try {
        el.currentTime = action.targetTime;
        el.playbackRate = action.playbackRate;
        setPlaybackRate(action.playbackRate);
        reportSync('adjusting', action.driftMs, true);
      } catch {
        // Metadata not ready yet
      }
    } else if (action.type === 'nudge') {
      if (Math.abs(el.playbackRate - action.playbackRate) > 0.005) {
        el.playbackRate = action.playbackRate;
      }
      reportSync('adjusting', action.driftMs);
    } else {
      if (Math.abs(el.playbackRate - watchParty.playbackRate) > 0.005) {
        el.playbackRate = watchParty.playbackRate;
        setPlaybackRate(watchParty.playbackRate);
      }
      if (!isBuffering) {
        reportSync('synced', action.driftMs);
      }
    }
  }, [
    isHost,
    isUrlMode,
    watchParty?.isPlaying,
    watchParty?.currentTime,
    watchParty?.playbackRate,
    watchParty?.updatedAt,
    clockOffsetMs,
    isBuffering,
  ]);

  // Keep viewer timeline bar smoothly synced with the host during live WebRTC movie streaming
  useEffect(() => {
    if (!isViewerLiveStream || !watchParty) return;
    setPlaybackRate(watchParty.playbackRate);
    if (watchParty.durationSec && watchParty.durationSec > 0) {
      setDuration(watchParty.durationSec);
    }
    const tick = () => {
      const nowServer = Date.now() + clockOffsetMs;
      const elapsed = watchParty.isPlaying
        ? Math.max(0, (nowServer - watchParty.updatedAt) / 1000) * watchParty.playbackRate
        : 0;
      const estimated = watchParty.currentTime + elapsed;
      const capped =
        watchParty.durationSec && watchParty.durationSec > 0
          ? Math.min(watchParty.durationSec, estimated)
          : estimated;
      setCurrentTime(capped);
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [
    isViewerLiveStream,
    watchParty?.currentTime,
    watchParty?.durationSec,
    watchParty?.isPlaying,
    watchParty?.playbackRate,
    watchParty?.updatedAt,
    clockOffsetMs,
  ]);

  // Periodic host heartbeat so participants' timeline & sync state stay accurate
  useEffect(() => {
    if (!isHost || !watchParty?.active) return;
    const timer = window.setInterval(() => {
      const el = videoRef.current;
      if (!el || el.paused) return;
      const mode = desktopStreamModeRef.current;
      const elDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
      const resolvedDur =
        (mode === 'remux' || mode === 'transcode') && probedDurationSecRef.current > 0
          ? probedDurationSecRef.current
          : Math.max(probedDurationSecRef.current, duration, elDur);
      onControl({
        action: 'heartbeat',
        currentTime: seekBaseOffsetSecRef.current + el.currentTime,
        durationSec: resolvedDur > 0 ? resolvedDur : undefined,
        playbackRate: el.playbackRate,
        isPlaying: true,
      });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [isHost, watchParty?.active, onControl, duration]);

  // Unused legacy ref removed in favor of PipPreviewVideo mount-safe binding
  void pipVideoRef;

  // Reset PiP dismissed state when exiting fullscreen
  useEffect(() => {
    if (!isFullscreen) setPipDismissed(false);
  }, [isFullscreen]);

  // Track fullscreen changes
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Keep refs synchronized for auto-hide timers and rapid seek actions
  useEffect(() => {
    seekBaseOffsetSecRef.current = seekBaseOffsetSec;
  }, [seekBaseOffsetSec]);

  useEffect(() => {
    desktopStreamModeRef.current = desktopStreamMode;
  }, [desktopStreamMode]);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  useEffect(() => {
    bufferMenuOpenRef.current = bufferMenuOpen;
  }, [bufferMenuOpen]);

  const effectiveIsPlayingForTimer = isViewerLiveStream
    ? Boolean(watchParty?.isPlaying)
    : isPlayingLocal;

  useEffect(() => {
    effectiveIsPlayingRef.current = effectiveIsPlayingForTimer;
  }, [effectiveIsPlayingForTimer]);

  const clearControlsHideTimer = useCallback(() => {
    if (controlsHideTimerRef.current) {
      window.clearTimeout(controlsHideTimerRef.current);
      controlsHideTimerRef.current = null;
    }
  }, []);

  const scheduleControlsHide = useCallback(() => {
    clearControlsHideTimer();
    if (
      !effectiveIsPlayingRef.current ||
      isDraggingSeekRef.current ||
      isHoveringControlsRef.current ||
      bufferMenuOpenRef.current
    ) {
      return;
    }
    controlsHideTimerRef.current = window.setTimeout(() => {
      if (
        effectiveIsPlayingRef.current &&
        !isDraggingSeekRef.current &&
        !isHoveringControlsRef.current &&
        !bufferMenuOpenRef.current
      ) {
        setControlsVisible(false);
      }
    }, 3200);
  }, [clearControlsHideTimer]);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    scheduleControlsHide();
  }, [scheduleControlsHide]);

  // Keep overlay visible when paused, dragging, or menu is open; auto-hide while playing
  useEffect(() => {
    if (!watchParty?.active || !effectiveIsPlayingForTimer || bufferMenuOpen || isDraggingSeek || needsTapToPlay || videoError) {
      clearControlsHideTimer();
      setControlsVisible(true);
      return;
    }
    scheduleControlsHide();
    return () => clearControlsHideTimer();
  }, [
    watchParty?.active,
    effectiveIsPlayingForTimer,
    bufferMenuOpen,
    isDraggingSeek,
    needsTapToPlay,
    videoError,
    scheduleControlsHide,
    clearControlsHideTimer,
  ]);

  const releaseSeekLockSoon = useCallback((ms = 1800) => {
    if (seekLockTimerRef.current) {
      window.clearTimeout(seekLockTimerRef.current);
    }
    seekLockTimerRef.current = window.setTimeout(() => {
      isSeekingRef.current = false;
      pendingSeekTargetRef.current = null;
      seekLockTimerRef.current = null;
    }, ms);
  }, []);

  const getEffectiveDuration = useCallback((): number => {
    const mode = desktopStreamModeRef.current;
    // Live FFmpeg remux/transcode pipes emit fragmented MP4 where <video>.duration only reports
    // the latest 1–2s buffered fragment! Always prefer ffprobe's authoritative full movie duration.
    if ((mode === 'remux' || mode === 'transcode') && probedDurationSecRef.current > 0) {
      return probedDurationSecRef.current;
    }
    const el = videoRef.current;
    const elDur = el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    const known = Math.max(probedDurationSecRef.current, duration, elDur);
    if (known > 0) return known;
    if (el && el.seekable && el.seekable.length > 0) {
      const end = el.seekable.end(el.seekable.length - 1);
      if (Number.isFinite(end) && end > 0) return end;
    }
    if (watchParty?.durationSec && watchParty.durationSec > 0) return watchParty.durationSec;
    return 0;
  }, [duration, watchParty?.durationSec]);

  const updateResolution = () => {
    const el = videoRef.current;
    if (!el || !el.videoHeight) return;
    setResolutionLabel(formatResolutionLabel(el.videoHeight));
  };

  const handleLoadUrl = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = urlInput.trim();
    if (!cleaned) return;
    onStopMovieStream();
    probedDurationSecRef.current = 0;
    desktopStreamModeRef.current = null;
    setDuration(0);
    setVideoError(null);
    onSetSource({
      sourceType: 'url',
      url: cleaned,
      title: titleInput.trim() || cleaned.split('/').pop()?.split('?')[0] || 'Shared Video',
    });
    setShowPicker(false);
  };

  const handleHostPickDesktopFile = async () => {
    if (!isHost) return;
    try {
      const filePath = await pickNativeMovieFile();
      if (!filePath) return;

      onStopMovieStream();
      if (localObjectUrlRef.current) {
        URL.revokeObjectURL(localObjectUrlRef.current);
        localObjectUrlRef.current = null;
      }

      const info = await startNativeSmartMovieStream(filePath, 0);
      setDesktopFilePath(filePath);
      setDesktopStreamMode(info.mode);
      desktopStreamModeRef.current = info.mode;
      setSeekBaseOffsetSec(0);
      seekBaseOffsetSecRef.current = 0;
      pendingSeekTargetRef.current = null;
      isSeekingRef.current = false;
      probedDurationSecRef.current = info.durationSec > 0 ? info.durationSec : 0;
      if (info.durationSec > 0) {
        setDuration(info.durationSec);
        onHostDurationDetected?.(info.durationSec);
      } else {
        setDuration(0);
      }
      onHostDesktopMovieSelected?.(filePath, info.fileName);
      setLocalFileUrl(info.url);
      setIsDesktopLocalStream(true);
      setHasFirstFrame(false);
      capturedStreamRef.current = null;
      capturedSourceUrlRef.current = '';
      attachedMovieVideoSigRef.current = '';
      attachedMovieAudioSigRef.current = '';
      const gb = (info.fileSize / (1024 * 1024 * 1024)).toFixed(1);
      setLargeFileNotice(
        info.mode === 'transcode'
          ? `Auto-Transcode active (${info.videoCodec || 'video'}→H.264, ${info.audioCodec || 'audio'}→Stereo AAC · ${gb} GB)`
          : info.mode === 'remux'
          ? `Fast Remux active (H.264 copy, ${info.audioCodec || 'audio'}→Stereo AAC · ${gb} GB)`
          : info.fileSize > 2.5 * 1024 * 1024 * 1024
          ? `Direct disk stream (${gb} GB) — 0% CPU low-memory mode`
          : null
      );
      setVideoError(null);
      setIsStreamingLive(false);
      setStreamHasAudio(false);

      onSetSource({
        sourceType: 'local',
        title: info.fileName,
        fileSize: info.fileSize,
        durationSec: info.durationSec > 0 ? info.durationSec : undefined,
      });
      setShowPicker(false);
    } catch (err) {
      setVideoError(
        err instanceof Error
          ? err.message
          : 'Could not open selected movie file for local streaming.'
      );
    }
  };

  const handleHostSelectLocalFile = (e: ChangeEvent<HTMLInputElement>) => {
    if (!isHost) return;
    const file = e.target.files?.[0];
    if (!file) return;

    onStopMovieStream();
    if (isTauriDesktop()) {
      void stopNativeLocalMovieServer().catch(() => {});
    }
    if (localObjectUrlRef.current) {
      URL.revokeObjectURL(localObjectUrlRef.current);
    }
    const objUrl = URL.createObjectURL(file);
    localObjectUrlRef.current = objUrl;
    setLocalFileUrl(objUrl);
    setIsDesktopLocalStream(false);
    setDesktopStreamMode(null);
    desktopStreamModeRef.current = null;
    probedDurationSecRef.current = 0;
    setDuration(0);
    setHasFirstFrame(false);
    capturedStreamRef.current = null;
    capturedSourceUrlRef.current = '';
    attachedMovieVideoSigRef.current = '';
    attachedMovieAudioSigRef.current = '';
    setLargeFileNotice(
      file.size > 2.5 * 1024 * 1024 * 1024
        ? `Large file (${(file.size / (1024 * 1024 * 1024)).toFixed(1)} GB): if the browser runs low on memory, use Priwatch Desktop direct streaming or a 1080p MP4 copy.`
        : null
    );
    setVideoError(null);
    setIsStreamingLive(false);
    setStreamHasAudio(false);

    onSetSource({
      sourceType: 'local',
      title: file.name,
      fileSize: file.size,
    });
    setShowPicker(false);
    e.target.value = '';
  };

  const handleHostPlayPause = () => {
    const el = videoRef.current;
    if (!el || !isHost) return;
    const resolvedDur = getEffectiveDuration();
    if (el.paused) {
      void el
        .play()
        .then(() => {
          if (isHostLocalStream) void captureAndPublishHostVideo(el);
        })
        .catch(() => {});
      onControl({
        action: 'play',
        currentTime: seekBaseOffsetSecRef.current + el.currentTime,
        durationSec: resolvedDur > 0 ? resolvedDur : undefined,
        playbackRate: el.playbackRate,
        isPlaying: true,
      });
    } else {
      el.pause();
      onControl({
        action: 'pause',
        currentTime: seekBaseOffsetSecRef.current + el.currentTime,
        durationSec: resolvedDur > 0 ? resolvedDur : undefined,
        playbackRate: el.playbackRate,
        isPlaying: false,
      });
    }
  };

  const handleHostSeekCommit = useCallback((newTime: number) => {
    const el = videoRef.current;
    if (!el || !isHost) return;
    const totalDur = getEffectiveDuration();
    const clamped = Math.max(0, totalDur > 0 ? Math.min(totalDur, newTime) : newTime);
    pendingSeekTargetRef.current = clamped;
    currentTimeRef.current = clamped;
    setCurrentTime(clamped);
    isSeekingRef.current = true;
    releaseSeekLockSoon(desktopStreamMode === 'remux' || desktopStreamMode === 'transcode' ? 4000 : 1800);
    revealControls();

    // For live FFmpeg remux/transcode streams (MKV/HEVC/AC3), restart FFmpeg cleanly at the sought timestamp!
    if (
      isDesktopLocalStream &&
      desktopFilePath &&
      (desktopStreamMode === 'remux' || desktopStreamMode === 'transcode')
    ) {
      const requestId = ++seekRequestIdRef.current;
      void startNativeSmartMovieStream(desktopFilePath, clamped)
        .then((info) => {
          if (requestId !== seekRequestIdRef.current) return;
          seekBaseOffsetSecRef.current = clamped;
          setSeekBaseOffsetSec(clamped);
          setCurrentTime(clamped);
          currentTimeRef.current = clamped;
          if (info.durationSec > probedDurationSecRef.current) {
            probedDurationSecRef.current = info.durationSec;
            setDuration(info.durationSec);
          }
          const finalDur = getEffectiveDuration() || info.durationSec || 0;
          setLocalFileUrl(info.url);
          onControl({
            action: 'seek',
            currentTime: clamped,
            durationSec: finalDur > 0 ? finalDur : undefined,
            playbackRate: el.playbackRate,
            isPlaying: true,
          });
          onHostSeekCommitNotify?.(clamped);
        })
        .catch((err) => {
          if (requestId !== seekRequestIdRef.current) return;
          isSeekingRef.current = false;
          pendingSeekTargetRef.current = null;
          setVideoError(err instanceof Error ? err.message : 'Seek failed.');
        });
      return;
    }

    try {
      el.currentTime = clamped;
    } catch {
      // Metadata not ready yet; keep UI optimistic until seekable
      isSeekingRef.current = false;
      pendingSeekTargetRef.current = null;
      return;
    }
    onControl({
      action: 'seek',
      currentTime: clamped,
      durationSec: totalDur > 0 ? totalDur : undefined,
      playbackRate: el.playbackRate,
      isPlaying: !el.paused,
    });
    onHostSeekCommitNotify?.(clamped);
  }, [
    isHost,
    getEffectiveDuration,
    releaseSeekLockSoon,
    desktopStreamMode,
    revealControls,
    isDesktopLocalStream,
    desktopFilePath,
    onControl,
    onHostSeekCommitNotify,
  ]);

  const handleHostSkip = useCallback((deltaSec: number) => {
    const el = videoRef.current;
    if (!el || !isHost) return;
    const baseTime =
      pendingSeekTargetRef.current !== null
        ? pendingSeekTargetRef.current
        : seekBaseOffsetSecRef.current + (Number.isFinite(el.currentTime) ? el.currentTime : 0);
    handleHostSeekCommit(baseTime + deltaSec);
  }, [isHost, handleHostSeekCommit]);

  const getSeekTimeFromClientX = useCallback(
    (clientX: number): { time: number; pct: number } => {
      const track = seekTrackRef.current;
      const totalDur = getEffectiveDuration();
      if (!track || totalDur <= 0) {
        return { time: 0, pct: 0 };
      }
      const rect = track.getBoundingClientRect();
      const ratio = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
      return { time: ratio * totalDur, pct: ratio * 100 };
    },
    [getEffectiveDuration]
  );

  const handleSeekPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isHost) return;
    const totalDur = getEffectiveDuration();
    if (totalDur <= 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    isDraggingSeekRef.current = true;
    setIsDraggingSeek(true);
    isSeekingRef.current = true;
    const { time, pct } = getSeekTimeFromClientX(e.clientX);
    currentTimeRef.current = time;
    setCurrentTime(time);
    setHoverTime(time);
    setHoverPct(pct);
    revealControls();
  };

  const handleSeekPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const totalDur = getEffectiveDuration();
    if (totalDur <= 0) return;
    const { time, pct } = getSeekTimeFromClientX(e.clientX);
    setHoverTime(time);
    setHoverPct(pct);
    if (isDraggingSeekRef.current && isHost) {
      currentTimeRef.current = time;
      setCurrentTime(time);
      revealControls();
    }
  };

  const handleSeekPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isDraggingSeekRef.current) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture already released
    }
    const { time } = getSeekTimeFromClientX(e.clientX);
    isDraggingSeekRef.current = false;
    setIsDraggingSeek(false);
    handleHostSeekCommit(time);
  };

  const handleSeekPointerCancel = () => {
    if (!isDraggingSeekRef.current) return;
    isDraggingSeekRef.current = false;
    setIsDraggingSeek(false);
    isSeekingRef.current = false;
    scheduleControlsHide();
  };

  // Host keyboard shortcuts: Space/K play-pause, Left/Right seek -10s/+10s, F fullscreen
  useEffect(() => {
    if (!watchParty?.active || !isHost) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleHostSkip(-10);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleHostSkip(10);
      } else if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        revealControls();
        const el = videoRef.current;
        if (!el) return;
        if (el.paused) {
          void el.play().catch(() => {});
          onControl({
            action: 'play',
            currentTime: seekBaseOffsetSecRef.current + el.currentTime,
            durationSec: getEffectiveDuration() || undefined,
            playbackRate: el.playbackRate,
            isPlaying: true,
          });
        } else {
          el.pause();
          onControl({
            action: 'pause',
            currentTime: seekBaseOffsetSecRef.current + el.currentTime,
            durationSec: getEffectiveDuration() || undefined,
            playbackRate: el.playbackRate,
            isPlaying: false,
          });
        }
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        revealControls();
        if (!document.fullscreenElement && stageRef.current?.requestFullscreen) {
          void stageRef.current.requestFullscreen().catch(() => {});
        } else if (document.fullscreenElement && document.exitFullscreen) {
          void document.exitFullscreen().catch(() => {});
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [watchParty?.active, isHost, handleHostSkip, revealControls, onControl, getEffectiveDuration]);

  const handleHostRateChange = (rate: number) => {
    const el = videoRef.current;
    if (!el || !isHost) return;
    el.playbackRate = rate;
    setPlaybackRate(rate);
    const resolvedDur = getEffectiveDuration();
    onControl({
      action: 'rate',
      currentTime: seekBaseOffsetSecRef.current + el.currentTime,
      durationSec: resolvedDur > 0 ? resolvedDur : undefined,
      playbackRate: rate,
      isPlaying: !el.paused,
    });
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && stageRef.current?.requestFullscreen) {
        await stageRef.current.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen API may be restricted on some mobile browsers
    }
  };

  // Initial state: No active movie selected yet (OR host clicked "Source")
  if (!watchParty?.active || (isHost && showPicker)) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center rounded-2xl border border-indigo-500/25 bg-[#0b1120] p-5 sm:p-8 text-slate-100 overflow-y-auto">
        <div className="w-full max-w-lg">
          <div className="flex items-center justify-between gap-2 mb-5">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
                <Film className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-white">Watch Party</h2>
                <p className="text-xs text-slate-400">
                  {isHost
                    ? 'Only you need the movie file — it streams live to everyone via WebRTC.'
                    : 'Waiting for the host to start the movie.'}
                </p>
              </div>
            </div>
            {watchParty?.active && isHost && showPicker && (
              <button
                type="button"
                onClick={() => setShowPicker(false)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {isHost ? (
            <div className="space-y-4">
              {/* Primary Option: Host local movie streamed live via WebRTC */}
              <div className="rounded-2xl border border-emerald-500/35 bg-[#111827] p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-white mb-1.5">
                  <FolderOpen className="h-4 w-4 text-emerald-400" />
                  <span>Stream a Local Movie from Your Device</span>
                </div>
                <p className="text-xs text-slate-400 mb-3.5 leading-relaxed">
                  Select a movie on your computer. It plays directly here and streams video + audio live to every participant via WebRTC &mdash; <strong className="text-slate-200">friends never need the file</strong> and nothing is uploaded to cloud storage.
                </p>
                {isTauriDesktop() ? (
                  <button
                    type="button"
                    onClick={() => void handleHostPickDesktopFile()}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-500 transition cursor-pointer shadow-lg shadow-emerald-950/40"
                  >
                    <FolderOpen className="h-4 w-4" />
                    <span>Choose Local File (Low-Memory Stream)</span>
                  </button>
                ) : (
                  <label className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-500 transition cursor-pointer shadow-lg shadow-emerald-950/40">
                    <FolderOpen className="h-4 w-4" />
                    <span>Choose Local File</span>
                    <input
                      type="file"
                      accept="video/*"
                      onChange={handleHostSelectLocalFile}
                      className="hidden"
                    />
                  </label>
                )}
              </div>

              {/* Optional Secondary Option: Direct compatible URL */}
              <form
                onSubmit={handleLoadUrl}
                className="rounded-2xl border border-slate-800 bg-[#111827] p-4 space-y-3"
              >
                <div className="flex items-center gap-2 text-sm font-medium text-white">
                  <Link2 className="h-4 w-4 text-indigo-400" />
                  <span>Or Load a Direct Video URL</span>
                </div>
                <input
                  type="url"
                  required
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://example.com/movie.mp4 (or .webm)"
                  className="w-full rounded-xl border border-slate-700 bg-[#090d16] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
                <input
                  type="text"
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  placeholder="Optional title (e.g. Movie Night)"
                  className="w-full rounded-xl border border-slate-700 bg-[#090d16] px-3.5 py-2 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="w-full rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white hover:from-indigo-500 hover:to-violet-500 transition cursor-pointer"
                >
                  Load URL for Everyone
                </button>
              </form>

              <div className="flex items-start gap-2 rounded-xl bg-slate-900/70 border border-slate-800 px-3.5 py-2.5 text-[11px] text-slate-400">
                <ShieldCheck className="h-4 w-4 shrink-0 text-indigo-400 mt-0.5" />
                <span>
                  Direct browser capture works best with H.264/AAC <code className="text-slate-300">.mp4</code> or <code className="text-slate-300">.webm</code> files in Chrome/Edge. Does not bypass DRM or streaming-service restrictions.
                  {onSwitchToScreenShare && (
                    <>
                      {' '}Want to share a browser tab instead?{' '}
                      <button
                        type="button"
                        onClick={onSwitchToScreenShare}
                        className="text-indigo-300 underline hover:text-indigo-200 cursor-pointer"
                      >
                        Switch to Live Screen Share
                      </button>
                      .
                    </>
                  )}
                </span>
              </div>
            </div>
          ) : (
            /* Participant Waiting State — NO file picker ever shown! */
            <div className="rounded-2xl border border-slate-800 bg-[#111827] px-6 py-10 text-center">
              <Loader2 className="mx-auto h-7 w-7 animate-spin text-indigo-400 mb-3" />
              <p className="text-base font-medium text-white">Waiting for the host to select a movie</p>
              <p className="mt-1.5 text-xs text-slate-400 leading-relaxed">
                You do not need any movie file on your device. As soon as the host starts playback, the video and audio will stream here automatically.
              </p>
            </div>
          )}
        </div>
      </div>
    );
  }

  const hasRemoteMovieTracks = Boolean(
    isViewerLiveStream && remoteMovieStream && remoteMovieStream.getTracks().length > 0
  );
  const effectiveIsPlaying = isViewerLiveStream ? Boolean(watchParty.isPlaying) : isPlayingLocal;

  const badgeLabel = isHost
    ? isHostLocalStream
      ? isStreamingLive
        ? 'Streaming Live'
        : 'Press Play to Stream'
      : 'Host Control'
    : syncBadge.status === 'buffering' || (isViewerLiveStream && !hasRemoteMovieTracks && !hasFirstFrame)
    ? 'Buffering…'
    : syncBadge.status === 'adjusting'
    ? `Syncing (${syncBadge.driftMs > 0 ? '+' : ''}${Math.round(syncBadge.driftMs)}ms)`
    : isViewerLiveStream
    ? watchParty.isPlaying
      ? 'Live · In Sync'
      : 'Paused by Host'
    : 'In Sync';

  const badgeColor =
    isHost && isStreamingLive
      ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/35'
      : syncBadge.status === 'buffering' || (isViewerLiveStream && !hasRemoteMovieTracks && !hasFirstFrame)
      ? 'bg-amber-500/20 text-amber-200 border-amber-500/30'
      : syncBadge.status === 'adjusting'
      ? 'bg-indigo-500/20 text-indigo-200 border-indigo-500/30'
      : 'bg-emerald-500/20 text-emerald-200 border-emerald-500/30';

  const effectiveDuration = getEffectiveDuration();
  const progressPct =
    effectiveDuration > 0
      ? Math.max(0, Math.min(100, (currentTime / effectiveDuration) * 100))
      : 0;
  const bufferedPct =
    !isHost && bufferActive && effectiveDuration > 0 && bufferedAheadSec > 0
      ? Math.max(progressPct, Math.min(100, ((currentTime + bufferedAheadSec) / effectiveDuration) * 100))
      : progressPct;

  return (
    <div
      ref={stageRef}
      onMouseMove={revealControls}
      onPointerDown={revealControls}
      onMouseLeave={() => {
        if (
          effectiveIsPlaying &&
          !isDraggingSeekRef.current &&
          !bufferMenuOpenRef.current
        ) {
          clearControlsHideTimer();
          setControlsVisible(false);
        }
      }}
      className={`relative flex h-full w-full flex-col overflow-hidden rounded-2xl border border-indigo-500/30 bg-[#04070d] shadow-2xl ${
        !controlsVisible && effectiveIsPlaying ? 'cursor-none' : ''
      }`}
    >
      {/* Top Status Bar — smoothly auto-hides while movie is playing */}
      <div
        onMouseEnter={() => {
          isHoveringControlsRef.current = true;
          clearControlsHideTimer();
          setControlsVisible(true);
        }}
        onMouseLeave={() => {
          isHoveringControlsRef.current = false;
          scheduleControlsHide();
        }}
        className={`absolute top-0 inset-x-0 z-20 flex flex-wrap items-center justify-between gap-2 bg-gradient-to-b from-black/85 via-black/55 to-transparent px-3.5 pt-2.5 pb-6 transition-opacity duration-300 ${
          controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Film className="h-4 w-4 shrink-0 text-indigo-400" />
          <span className="truncate text-xs sm:text-sm font-medium text-white max-w-[160px] sm:max-w-[280px]">
            {watchParty.title}
          </span>
          {resolutionLabel && (
            <span className="rounded-md bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-200 tabular-nums">
              {resolutionLabel}
            </span>
          )}
          {largeFileNotice && isHostLocalStream && (
            <span className="hidden lg:inline-flex items-center rounded-md bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-200">
              {largeFileNotice}
            </span>
          )}
          <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium ${badgeColor}`}>
            {isHost && isStreamingLive && <Radio className="h-3 w-3 animate-pulse" />}
            {!isHost && (isBuffering || (isViewerLiveStream && !hasRemoteMovieTracks)) && (
              <Loader2 className="h-3 w-3 animate-spin" />
            )}
            <span>{badgeLabel}</span>
          </span>
          {!isHost && bufferActive && (
            <span
              className={`hidden md:inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                pausedForCellular
                  ? 'bg-amber-500/20 text-amber-200'
                  : 'bg-sky-500/15 text-sky-200'
              }`}
              title="Pre-buffered movie data ahead of playback"
            >
              {pausedForCellular
                ? 'Wi-Fi Only Paused'
                : `Buf ${Math.round(bufferedAheadSec)}s / ${Math.round(targetBufferSec)}s · ${(bufferedBytes / (1024 * 1024)).toFixed(1)} MB`}
            </span>
          )}
          {(isHostLocalStream || isViewerLiveStream) && (
            <span
              className={`hidden sm:inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                streamHasAudio
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-slate-800 text-slate-400'
              }`}
              title={streamHasAudio ? 'Movie audio track active' : 'Waiting for movie audio track'}
            >
              {streamHasAudio ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
              <span>{streamHasAudio ? 'Audio' : 'No audio'}</span>
            </span>
          )}
        </div>

        {/* Host-only Source & Stop Controls */}
        {isHost && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowPicker(true)}
              className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              Source
            </button>
            <button
              type="button"
              onClick={() => {
                onStopMovieStream();
                if (isTauriDesktop()) {
                  void stopNativeLocalMovieServer().catch(() => {});
                }
                onStop();
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-600/90 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-500 cursor-pointer"
            >
              <X className="h-3 w-3" />
              <span>Stop</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Movie Stage */}
      <div className="relative flex flex-1 items-center justify-center min-h-0 w-full bg-black">
        {/* Dedicated HTML <audio> element for remote movie audio (prevents muted-video silence & duplicate audio) */}
        <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

        <video
          ref={videoRef}
          src={
            isHostLocalStream
              ? localFileUrl || undefined
              : isUrlMode
              ? watchParty.url
              : undefined
          }
          crossOrigin={isHostLocalStream && isDesktopLocalStream ? 'anonymous' : undefined}
          autoPlay={isViewerLiveStream}
          playsInline
          preload={isHostLocalStream ? 'metadata' : 'auto'}
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            updateResolution();
            const elDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
            const mode = desktopStreamModeRef.current;
            // CRITICAL: For FFmpeg fragmented MP4 pipes (remux/transcode), <video>.duration only
            // reports the first 1–2s fragment! NEVER overwrite ffprobe's real full movie duration.
            let resolvedDur = probedDurationSecRef.current;
            if (mode !== 'remux' && mode !== 'transcode') {
              if (elDur > resolvedDur) {
                resolvedDur = elDur;
                probedDurationSecRef.current = elDur;
              }
            } else if (resolvedDur <= 0 && elDur > 0) {
              resolvedDur = elDur;
            }
            if (resolvedDur > 0) {
              setDuration(resolvedDur);
              if (isHost) onHostDurationDetected?.(resolvedDur);
            }
            setVideoError(null);

            if (isHostLocalStream) {
              // Automatically start playback & capture WebRTC movie stream (preserving sought offset on FFmpeg restart!)
              const startOffset = seekBaseOffsetSecRef.current;
              onControl({
                action: 'play',
                currentTime: startOffset,
                durationSec: resolvedDur > 0 ? resolvedDur : undefined,
                playbackRate: el.playbackRate,
                isPlaying: true,
              });
              void el
                .play()
                .then(() => captureAndPublishHostVideo(el))
                .catch(() => {
                  setNeedsTapToPlay(true);
                });
            } else if (!isHost && isUrlMode && watchParty.currentTime > 0) {
              try {
                const nowServer = Date.now() + clockOffsetMs;
                const extra = watchParty.isPlaying
                  ? Math.max(0, (nowServer - watchParty.updatedAt) / 1000) *
                    watchParty.playbackRate
                  : 0;
                el.currentTime = watchParty.currentTime + extra;
                el.playbackRate = watchParty.playbackRate;
                if (watchParty.isPlaying) void el.play().catch(() => setNeedsTapToPlay(true));
              } catch {
                // noop
              }
            }
          }}
          onDurationChange={(e) => {
            const mode = desktopStreamModeRef.current;
            // Ignore fragmented MP4 pipe duration ticks (1s/2s) when ffprobe gave us the real full duration
            if ((mode === 'remux' || mode === 'transcode') && probedDurationSecRef.current > 0) {
              return;
            }
            const elDur = Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0
              ? e.currentTarget.duration
              : 0;
            if (elDur > probedDurationSecRef.current) {
              probedDurationSecRef.current = elDur;
              setDuration(elDur);
              if (isHost) onHostDurationDetected?.(elDur);
            }
          }}
          onLoadedData={(e) => {
            if (e.currentTarget.videoWidth > 0) {
              setHasFirstFrame(true);
              setIsBuffering(false);
              if (isSeekingRef.current && (desktopStreamMode === 'remux' || desktopStreamMode === 'transcode')) {
                isSeekingRef.current = false;
                pendingSeekTargetRef.current = null;
                if (seekLockTimerRef.current) {
                  window.clearTimeout(seekLockTimerRef.current);
                  seekLockTimerRef.current = null;
                }
              }
              updateResolution();
              if (!isHost) reportSync('synced', 0, true);
            }
          }}
          onSeeked={() => {
            if (seekLockTimerRef.current) {
              window.clearTimeout(seekLockTimerRef.current);
              seekLockTimerRef.current = null;
            }
            if (!isDraggingSeekRef.current) {
              isSeekingRef.current = false;
              pendingSeekTargetRef.current = null;
            }
          }}
          onResize={(e) => {
            updateResolution();
            if (e.currentTarget.videoWidth > 0) {
              setHasFirstFrame(true);
              setIsBuffering(false);
            }
          }}
          onTimeUpdate={(e) => {
            if (isViewerLiveStream && e.currentTarget.videoWidth > 0) {
              if (!hasFirstFrame) setHasFirstFrame(true);
              if (isBuffering) setIsBuffering(false);
            }
            if (!isViewerLiveStream && !isSeekingRef.current) {
              const adjusted = seekBaseOffsetSecRef.current + e.currentTarget.currentTime;
              setCurrentTime(adjusted);
              if (isHost) onHostTimeUpdateNotify?.(adjusted, !e.currentTarget.paused);
            }
          }}
          onPlay={(e) => {
            setIsPlayingLocal(true);
            setIsBuffering(false);
            setNeedsTapToPlay(false);
            if (isHostLocalStream) {
              void captureAndPublishHostVideo(e.currentTarget);
            } else if (!isHost) {
              reportSync('synced', syncBadge.driftMs, true);
            }
          }}
          onPause={() => setIsPlayingLocal(false)}
          onWaiting={() => {
            // Do not black out live WebRTC movies on brief frame gaps; show subtle top badge instead
            if (!isViewerLiveStream || !hasFirstFrame) {
              setIsBuffering(true);
              reportSync('buffering', syncBadge.driftMs, true);
            }
          }}
          onPlaying={(e) => {
            setIsBuffering(false);
            setNeedsTapToPlay(false);
            if (e.currentTarget.videoWidth > 0) setHasFirstFrame(true);
            if (isHostLocalStream) {
              void captureAndPublishHostVideo(e.currentTarget);
            }
            reportSync('synced', 0, true);
          }}
          onCanPlay={(e) => {
            setIsBuffering(false);
            if (e.currentTarget.videoWidth > 0) setHasFirstFrame(true);
            if (!isHost && hasRemoteMovieTracks) reportSync('synced', syncBadge.driftMs);
          }}
          onError={() => {
            if (isViewerLiveStream) return;
            setVideoError(
              isHostLocalStream
                ? 'This browser cannot decode this video format natively. Try an H.264/AAC .mp4 or .webm file, or use Live Screen Share.'
                : 'Unable to play this video URL. Confirm it is a direct CORS-friendly .mp4/.webm link (no DRM) or stream a local file.'
            );
            reportSync('buffering', 0, true);
          }}
          onClick={() => {
            revealControls();
            if (isHost) handleHostPlayPause();
          }}
          className={`h-full w-full ${
            fitMode === 'cover' ? 'object-cover' : fitMode === 'fill' ? 'object-fill' : 'object-contain'
          } ${isHost ? 'cursor-pointer' : ''} ${
            isViewerLiveStream && !hasFirstFrame && !hasRemoteMovieTracks ? 'opacity-0' : 'opacity-100'
          }`}
        />

        {/* Viewer waiting / buffering ONLY before the first frame arrives (never blocks active playback!) */}
        {((isViewerLiveStream && !hasFirstFrame) || (!isViewerLiveStream && isBuffering)) && !videoError ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-black/60 px-6 text-center">
            <Loader2 className="h-9 w-9 animate-spin text-indigo-400" />
            <p className="mt-3 text-sm font-medium text-white">
              {isViewerLiveStream && !hasRemoteMovieTracks
                ? 'Connecting to host’s live movie stream…'
                : 'Buffering movie stream…'}
            </p>
            {isViewerLiveStream && !hasRemoteMovieTracks && (
              <p className="mt-1 text-xs text-slate-400 max-w-sm">
                The host is streaming directly from their device. Video and audio will appear automatically once playback begins.
              </p>
            )}
          </div>
        ) : null}

        {/* Explicit Enable Audio button when browser blocks unmuted autoplay */}
        {isViewerLiveStream && needsEnableAudio && streamHasAudio && !speakerMuted && !localMuted && (
          <button
            type="button"
            onClick={() => {
              onUnlockRemoteAudio?.();
              const videoEl = videoRef.current;
              if (!videoEl) return;
              videoEl.muted = false;
              videoEl.volume = localVolume > 0 ? localVolume : 1;
              void videoEl
                .play()
                .then(() => {
                  setNeedsEnableAudio(false);
                  console.log('[PrivateRoom:ViewerAV] Unified movie audio + video enabled by user click');
                })
                .catch((err) => {
                  console.warn('[PrivateRoom:ViewerAV] Failed to enable movie audio', {
                    name: (err as DOMException)?.name,
                    message: (err as DOMException)?.message,
                  });
                });
            }}
            className={`absolute left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-2 rounded-full bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-2xl shadow-indigo-950/60 hover:bg-indigo-500 active:scale-95 transition-all cursor-pointer ${
              controlsVisible ? 'bottom-20' : 'bottom-5'
            }`}
          >
            <Volume2 className="h-4 w-4" />
            <span>Enable Movie Audio</span>
          </button>
        )}

        {/* One-tap play overlay if browser blocks autoplay with sound */}
        {needsTapToPlay && !videoError && (isHostLocalStream || hasRemoteMovieTracks || isUrlMode) && (
          <button
            type="button"
            onClick={() => {
              onUnlockRemoteAudio?.();
              const el = videoRef.current;
              if (!el) return;
              if (audioCtxRef.current?.state === 'suspended') {
                void audioCtxRef.current.resume().catch(() => {});
              }
              if (hostGainNodeRef.current && mediaElementNodeRef.current === el) {
                hostGainNodeRef.current.gain.value = speakerMuted || localMuted ? 0 : localVolume;
                el.muted = false;
                el.volume = 1;
              } else {
                el.muted = speakerMuted || localMuted;
              }
              void el
                .play()
                .then(() => {
                  setNeedsTapToPlay(false);
                  if (isHostLocalStream) void captureAndPublishHostVideo(el);
                })
                .catch(() => {});
            }}
            className="absolute inset-0 flex flex-col items-center justify-center bg-black/55 backdrop-blur-[2px] cursor-pointer"
          >
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-indigo-600 text-white shadow-2xl">
              <Play className="h-7 w-7 ml-0.5" />
            </div>
            <span className="mt-3 text-sm font-semibold text-white">
              {isHost ? 'Click to start streaming movie & audio' : 'Tap to play movie with sound'}
            </span>
          </button>
        )}

        {/* Fullscreen bottom-right ~5cm x 5cm host/participant PiP popup with X close button */}
        {isFullscreen && pipName && !pipDismissed && (
          <div
            className={`absolute right-4 z-40 h-[190px] w-[190px] overflow-hidden rounded-2xl border border-white/25 bg-[#0d1322]/95 shadow-2xl transition-all duration-300 ${
              controlsVisible ? 'bottom-28' : 'bottom-5'
            }`}
          >
            {pipStream && pipStream.getVideoTracks().some((t) => t.readyState === 'live') ? (
              <PipPreviewVideo stream={pipStream} />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-indigo-900 to-slate-900">
                <span className="flex h-16 w-16 items-center justify-center rounded-full bg-indigo-500/30 text-xl font-bold text-white ring-1 ring-white/20">
                  {pipName
                    .trim()
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((s) => s[0]?.toUpperCase() || '')
                    .join('') || '?'}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setPipDismissed(true)}
              aria-label="Close participant preview"
              title="Close participant preview"
              className="absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/75 text-white hover:bg-rose-600 transition cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="pointer-events-none absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 to-transparent px-2.5 py-1.5">
              <p className="truncate text-[11px] font-medium text-white">
                {pipName}
                {pipCamEnabled === false &&
                !(pipStream && pipStream.getVideoTracks().some((t) => t.readyState === 'live'))
                  ? ' · Cam Off'
                  : ''}
              </p>
            </div>
          </div>
        )}

        {isFullscreen && pipName && pipDismissed && (
          <button
            type="button"
            onClick={() => setPipDismissed(false)}
            className={`absolute right-4 z-40 rounded-full border border-white/15 bg-black/80 px-3 py-1.5 text-[11px] font-medium text-slate-100 hover:bg-indigo-600 transition-all duration-300 cursor-pointer ${
              controlsVisible ? 'bottom-28' : 'bottom-5'
            }`}
          >
            Show {pipName}
          </button>
        )}

        {/* Clear Honest Error Banner */}
        {videoError && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/85 p-6">
            <div className="max-w-md rounded-2xl border border-rose-500/40 bg-rose-950/70 p-5 text-center">
              <AlertTriangle className="mx-auto h-7 w-7 text-rose-400 mb-2" />
              <p className="text-sm font-medium text-rose-100">{videoError}</p>
              {isHost && onSwitchToScreenShare && (
                <button
                  type="button"
                  onClick={onSwitchToScreenShare}
                  className="mt-3 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer"
                >
                  Switch to Live Screen Share
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Synchronized Disappearing Overlay Control Bar */}
      <div
        onMouseEnter={() => {
          isHoveringControlsRef.current = true;
          clearControlsHideTimer();
          setControlsVisible(true);
        }}
        onMouseLeave={() => {
          isHoveringControlsRef.current = false;
          scheduleControlsHide();
        }}
        className={`absolute bottom-0 inset-x-0 z-20 bg-gradient-to-t from-black/95 via-black/75 to-transparent px-3.5 pt-8 pb-3 transition-opacity duration-300 ${
          controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Top Row: Modern Full-Width Video Timeline Seek Bar (Ash/Grey unplayed, Red played, Draggable Handle) */}
        <div className="mb-1 flex items-center gap-2">
          <div
            ref={seekTrackRef}
            role="slider"
            tabIndex={isHost ? 0 : -1}
            aria-label="Movie playback position"
            aria-valuemin={0}
            aria-valuemax={Math.round(effectiveDuration)}
            aria-valuenow={Math.round(currentTime)}
            aria-disabled={!isHost}
            onPointerDown={handleSeekPointerDown}
            onPointerMove={handleSeekPointerMove}
            onPointerUp={handleSeekPointerUp}
            onPointerCancel={handleSeekPointerCancel}
            onPointerLeave={() => {
              if (!isDraggingSeekRef.current) setHoverTime(null);
            }}
            className={`group/seek relative flex h-8 flex-1 items-center select-none touch-none ${
              isHost ? 'cursor-pointer' : 'cursor-default opacity-90'
            }`}
          >
            {/* Floating hover/drag timestamp preview pill (clamped so edges never clip) */}
            {isHost && hoverTime !== null && (
              <div
                style={{ left: `${Math.max(4, Math.min(96, hoverPct))}%` }}
                className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-md border border-white/20 bg-black/95 px-2 py-0.5 font-mono text-[11px] font-semibold text-white shadow-xl tabular-nums"
              >
                {formatFullClock(hoverTime)}
              </div>
            )}

            {/* Ash/grey unplayed track */}
            <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-neutral-500/60 transition-all group-hover/seek:h-2">
              {/* Viewer pre-buffered ahead segment */}
              {!isHost && bufferActive && bufferedPct > progressPct && (
                <div
                  style={{ width: `${bufferedPct}%` }}
                  className="absolute inset-y-0 left-0 rounded-full bg-neutral-300/60"
                />
              )}
              {/* High-contrast red played portion */}
              <div
                style={{ width: `${progressPct}%` }}
                className="absolute inset-y-0 left-0 rounded-full bg-red-600"
              />
            </div>

            {/* Small circular draggable scrubber handle */}
            <div
              style={{ left: `${progressPct}%` }}
              className={`pointer-events-none absolute -translate-x-1/2 rounded-full bg-red-500 ring-2 ring-white shadow-lg transition-transform duration-100 ${
                isHost
                  ? isDraggingSeek
                    ? 'h-4 w-4 scale-115'
                    : 'h-3.5 w-3.5 group-hover/seek:scale-125'
                  : 'h-3 w-3 opacity-85'
              }`}
            />
          </div>
        </div>

        {/* Bottom Row: Transport & Player Controls */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {/* Play/Pause */}
            <button
              type="button"
              disabled={!isHost}
              onClick={handleHostPlayPause}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-indigo-600 disabled:opacity-45 disabled:hover:bg-white/10 cursor-pointer disabled:cursor-not-allowed transition"
              title={isHost ? (effectiveIsPlaying ? 'Pause for everyone (Space)' : 'Play for everyone (Space)') : 'Host controls playback'}
            >
              {effectiveIsPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>

            {/* Host Seek -10s / +10s */}
            {isHost && (
              <>
                <button
                  type="button"
                  onClick={() => handleHostSkip(-10)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-200 hover:bg-white/15 hover:text-white cursor-pointer transition"
                  title="Back 10 seconds (Left Arrow)"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleHostSkip(10)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-200 hover:bg-white/15 hover:text-white cursor-pointer transition"
                  title="Forward 10 seconds (Right Arrow)"
                >
                  <RotateCw className="h-4 w-4" />
                </button>
              </>
            )}

            {/* Local player volume */}
            <button
              type="button"
              onClick={() => setLocalMuted((m) => !m)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-200 hover:bg-white/15 hover:text-white cursor-pointer transition"
              title={localMuted || speakerMuted ? 'Unmute movie' : 'Mute movie'}
            >
              {localMuted || speakerMuted ? (
                <VolumeX className="h-4 w-4 text-rose-400" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>

            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={localMuted ? 0 : localVolume}
              onChange={(e) => {
                const v = Number(e.target.value);
                setLocalVolume(v);
                if (v > 0) setLocalMuted(false);
              }}
              className="hidden sm:block w-16 h-1.5 accent-red-500 cursor-pointer"
              aria-label="Movie volume"
            />

            {/* Unified HH:MM:SS / HH:MM:SS readout (host can click to jump straight to any time like 01:00:00!) */}
            {isHost && jumpOpen ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = parseJumpTimeInput(jumpInput);
                  if (parsed !== null) {
                    handleHostSeekCommit(parsed);
                  }
                  setJumpOpen(false);
                }}
                className="flex items-center gap-1 ml-1"
              >
                <input
                  type="text"
                  autoFocus
                  value={jumpInput}
                  onChange={(e) => setJumpInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setJumpOpen(false);
                  }}
                  onBlur={() => setJumpOpen(false)}
                  placeholder="01:00:00"
                  className="w-20 rounded-md border border-red-500/70 bg-black/85 px-1.5 py-0.5 font-mono text-[11px] text-white outline-none tabular-nums"
                  aria-label="Jump to timestamp"
                />
              </form>
            ) : (
              <button
                type="button"
                disabled={!isHost}
                onClick={() => {
                  if (!isHost) return;
                  setJumpInput(formatFullClock(currentTime));
                  setJumpOpen(true);
                  revealControls();
                }}
                title={isHost ? 'Click to jump directly to any timestamp (e.g. 01:00:00)' : 'Current movie timestamp'}
                className={`ml-1 shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] sm:text-xs text-slate-100 tabular-nums drop-shadow ${
                  isHost ? 'hover:bg-white/15 cursor-pointer' : 'cursor-default'
                }`}
              >
                {formatFullClock(currentTime)} <span className="text-neutral-400">/</span>{' '}
                <span className="text-neutral-300">{formatFullClock(effectiveDuration)}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {/* Speed selector */}
            <select
              value={playbackRate}
              disabled={!isHost}
              onChange={(e) => handleHostRateChange(Number(e.target.value))}
              className="rounded-lg border border-white/15 bg-black/55 px-1.5 py-1 text-[11px] font-medium text-slate-100 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
              aria-label="Playback speed"
              title={isHost ? 'Playback speed (synced to everyone)' : 'Synced to host speed'}
            >
              <option value={0.5}>0.5x</option>
              <option value={0.75}>0.75x</option>
              <option value={1}>1x</option>
              <option value={1.25}>1.25x</option>
              <option value={1.5}>1.5x</option>
              <option value={2}>2x</option>
            </select>

          {/* Independent Participant Quality Selector (capped at host's maxQuality ceiling) */}
          {!isHost && onParticipantQualityChange && (
            <select
              value={participantQuality}
              onChange={(e) => onParticipantQualityChange(e.target.value as QualityTier)}
              className="rounded-lg border border-slate-700 bg-slate-800 px-1.5 py-1 text-[11px] font-medium text-indigo-200 cursor-pointer"
              aria-label="Participant video quality"
              title={`Choose your quality (Auto currently ${participantActiveQuality})`}
            >
              <option value="auto">Auto ({participantActiveQuality})</option>
              {getAllowedQualityTiers(hostMaxQuality).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          )}

          {/* Buffering Mode & Data Saver Menu (participants) */}
          {!isHost && onBufferModeChange && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setBufferMenuOpen((v) => !v)}
                className="shrink-0 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-slate-700 cursor-pointer transition"
                title="Buffering & Data Saver Mode"
              >
                {bufferMode === 'data-saver'
                  ? 'Saver'
                  : bufferMode === 'smooth'
                  ? '5m Buf'
                  : 'Bal'}
              </button>
              {bufferMenuOpen && (
                <div className="absolute bottom-full right-0 mb-2 z-50 w-64 rounded-2xl border border-slate-700 bg-[#0f1626] p-3 shadow-2xl space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                      Buffering &amp; Data Saver
                    </span>
                    <button
                      type="button"
                      onClick={() => setBufferMenuOpen(false)}
                      className="text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {BUFFER_MODE_LIST.map((m) => (
                    <button
                      key={m.mode}
                      type="button"
                      onClick={() => onBufferModeChange(m.mode)}
                      className={`w-full rounded-xl border px-2.5 py-2 text-left transition cursor-pointer ${
                        bufferMode === m.mode
                          ? 'border-indigo-500 bg-indigo-500/20 text-white'
                          : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs font-semibold">
                        <span>{m.label}</span>
                        <span className="text-[10px] opacity-75">~{m.approxMbPerMin} MB/m</span>
                      </div>
                      <p className="text-[10px] text-slate-400 mt-0.5">{m.description}</p>
                    </button>
                  ))}
                  {onWifiOnlyChange && (
                    <label className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/60 px-2.5 py-2 text-[11px] text-slate-200 cursor-pointer">
                      <span>Wi-Fi only pre-buffer</span>
                      <input
                        type="checkbox"
                        checked={wifiOnly}
                        onChange={(e) => onWifiOnlyChange(e.target.checked)}
                        className="accent-indigo-500"
                      />
                    </label>
                  )}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() =>
              setFitMode((m) => (m === 'contain' ? 'cover' : m === 'cover' ? 'fill' : 'contain'))
            }
            className="shrink-0 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 hover:text-white cursor-pointer transition"
            title="Change aspect ratio: Fit (full frame), Fill (zoom crop), or Stretch"
          >
            {fitMode === 'contain' ? 'Fit' : fitMode === 'cover' ? 'Fill' : 'Stretch'}
          </button>

          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-200 hover:bg-white/15 hover:text-white cursor-pointer transition"
            title={isFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
          </div>
        </div>
      </div>
    </div>
  );
}
