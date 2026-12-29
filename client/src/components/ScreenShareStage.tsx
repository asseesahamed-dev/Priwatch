import { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, MonitorUp, Volume2, VolumeX, X } from 'lucide-react';
import { formatResolutionLabel } from '../lib/webrtcQuality';

interface ScreenShareStageProps {
  stream: MediaStream | null;
  sharerName: string;
  isSelf: boolean;
  hasAudio: boolean;
  speakerMuted: boolean;
  qualityLabel?: string;
  onStopSharing?: () => void;
}

export function ScreenShareStage({
  stream,
  sharerName,
  isSelf,
  hasAudio,
  speakerMuted,
  qualityLabel,
  onStopSharing,
}: ScreenShareStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [fitMode, setFitMode] = useState<'contain' | 'cover' | 'fill'>('contain');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [resolutionLabel, setResolutionLabel] = useState<string | null>(null);

  const updateResolution = () => {
    const el = videoRef.current;
    if (!el || !el.videoHeight) return;
    setResolutionLabel(formatResolutionLabel(el.videoHeight));
  };

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      void el.play().catch(() => {});
    }
  }, [stream]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    // Always mute self screen preview to avoid feedback loop
    el.muted = isSelf || speakerMuted;
  }, [isSelf, speakerMuted]);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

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

  return (
    <div
      ref={stageRef}
      className="relative flex h-full w-full flex-col overflow-hidden rounded-2xl border border-indigo-500/30 bg-[#05080f] shadow-2xl"
    >
      {/* Top status bar */}
      <div className="absolute top-3 left-3 right-3 z-10 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
        <div className="pointer-events-auto inline-flex items-center gap-2 rounded-xl bg-slate-950/80 px-3 py-1.5 text-xs sm:text-sm font-medium text-white backdrop-blur-md border border-white/10">
          <MonitorUp className="h-4 w-4 text-indigo-400 shrink-0" />
          <span className="truncate max-w-[200px] sm:max-w-[320px]">
            {isSelf ? 'You are sharing your screen' : `${sharerName} is sharing`}
          </span>
          {resolutionLabel && (
            <span
              className="rounded-md bg-indigo-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-200 tabular-nums"
              title="Live shared screen resolution"
            >
              {resolutionLabel}
            </span>
          )}
          {qualityLabel && (
            <span className="hidden md:inline-flex rounded-md bg-slate-700/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-200">
              {qualityLabel}
            </span>
          )}
          {hasAudio ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[11px] text-emerald-300">
              <Volume2 className="h-3 w-3" />
              <span className="hidden sm:inline">Audio</span>
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 rounded-md bg-slate-700/60 px-1.5 py-0.5 text-[11px] text-slate-300"
              title="No system audio track is being transmitted"
            >
              <VolumeX className="h-3 w-3" />
              <span className="hidden sm:inline">No audio</span>
            </span>
          )}
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5">
          {isSelf && onStopSharing && (
            <button
              type="button"
              onClick={onStopSharing}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 active:scale-[0.98] transition cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              <span>Stop sharing</span>
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              setFitMode((m) => (m === 'contain' ? 'cover' : m === 'cover' ? 'fill' : 'contain'))
            }
            className="rounded-xl bg-slate-950/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 backdrop-blur-md border border-white/10 hover:bg-slate-800 transition cursor-pointer"
            title="Toggle aspect ratio: Fit, Fill, or Stretch"
          >
            {fitMode === 'contain' ? 'Fit' : fitMode === 'cover' ? 'Fill' : 'Stretch'}
          </button>
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-950/80 text-slate-200 backdrop-blur-md border border-white/10 hover:bg-slate-800 transition cursor-pointer"
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* Shared screen video */}
      <div className="relative flex flex-1 items-center justify-center min-h-0 w-full">
        {stream ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={isSelf || speakerMuted}
            onLoadedMetadata={updateResolution}
            onResize={updateResolution}
            className={`h-full w-full ${
              fitMode === 'cover' ? 'object-cover' : fitMode === 'fill' ? 'object-fill' : 'object-contain'
            }`}
          />
        ) : (
          <div className="flex flex-col items-center gap-3 text-slate-400 px-4 text-center">
            <div className="h-10 w-10 rounded-full border-2 border-indigo-400/30 border-t-indigo-400 animate-spin" />
            <p className="text-sm">Connecting to {sharerName}&rsquo;s shared screen&hellip;</p>
          </div>
        )}
      </div>
    </div>
  );
}
