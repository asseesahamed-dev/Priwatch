import { useEffect, useRef, useState } from 'react';
import { Crown, Mic, MicOff, MonitorUp, WifiOff } from 'lucide-react';
import { useAudioLevel } from '../lib/audioLevel';
import { getAvatarGradient, getInitials } from '../lib/mediaUtils';
import type { Participant } from '../types';

interface VideoTileProps {
  participant: Participant;
  stream: MediaStream | null;
  isSelf: boolean;
  speakerMuted: boolean;
  compact?: boolean;
  showNameBelow?: boolean;
  connectionState?: string;
}

export function VideoTile({
  participant,
  stream,
  isSelf,
  speakerMuted,
  compact = false,
  showNameBelow = false,
  connectionState,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const { level, isSpeaking } = useAudioLevel(stream, participant.micEnabled);
  const [, setTrackTick] = useState(0);

  // Re-evaluate live video state whenever tracks are added, removed, unmuted, or ended
  useEffect(() => {
    if (!stream) return;
    const bump = () => setTrackTick((t) => t + 1);
    stream.addEventListener('addtrack', bump);
    stream.addEventListener('removetrack', bump);
    const tracks = stream.getVideoTracks();
    for (const track of tracks) {
      track.addEventListener('unmute', bump);
      track.addEventListener('mute', bump);
      track.addEventListener('ended', bump);
    }
    return () => {
      stream.removeEventListener('addtrack', bump);
      stream.removeEventListener('removetrack', bump);
      for (const track of tracks) {
        track.removeEventListener('unmute', bump);
        track.removeEventListener('mute', bump);
        track.removeEventListener('ended', bump);
      }
    };
  }, [stream]);

  const hasLiveVideo =
    participant.camEnabled &&
    Boolean(
      stream &&
        stream
          .getVideoTracks()
          .some((t) => t.readyState === 'live' && t.enabled)
    );

  // Attach MediaStream to <video> (kept mounted even when camera is off so audio plays reliably!)
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = isSelf || speakerMuted;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      void el.play().catch(() => {
        // Mobile browsers may wait for first tap before autoplay unmutes
      });
    }
  }, [stream, hasLiveVideo, isSelf, speakerMuted]);

  const avatarSize = compact ? 'h-12 w-12 text-base' : 'h-20 w-20 sm:h-24 sm:w-24 text-2xl sm:text-3xl';
  const gradient = getAvatarGradient(participant.id || participant.displayName);
  const initials = getInitials(participant.displayName);
  const isReconnecting =
    !participant.connected ||
    connectionState === 'connecting' ||
    connectionState === 'disconnected' ||
    connectionState === 'failed';

  const mediaFrame = (
    <div
      className={`relative overflow-hidden rounded-2xl bg-[#111827] border transition-colors duration-200 ${
        isSpeaking
          ? 'border-emerald-400/90 ring-2 ring-emerald-400/35'
          : 'border-slate-800/90'
      } ${compact ? 'aspect-video w-full' : 'h-full w-full min-h-[160px]'}`}
    >
      {/* Video element remains mounted for uninterrupted remote audio even when camera is OFF */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isSelf || speakerMuted}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          el.muted = isSelf || speakerMuted;
          void el.play().catch(() => {});
        }}
        className={`h-full w-full object-cover transition-opacity duration-200 ${
          isSelf ? '-scale-x-100' : ''
        } ${hasLiveVideo ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
      />

      {/* Clean initials circle when camera is disabled */}
      {!hasLiveVideo && (
        <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-b from-[#131b2e] to-[#0e1424]">
          <div className="relative flex items-center justify-center">
            {isSpeaking && (
              <span
                className="absolute inset-0 rounded-full bg-emerald-400/20 transition-transform duration-100"
                style={{ transform: `scale(${1.15 + level * 0.4})` }}
              />
            )}
            <div
              className={`relative flex items-center justify-center rounded-full bg-gradient-to-br ${gradient} font-semibold text-white shadow-lg ${avatarSize}`}
            >
              {initials}
            </div>
          </div>
        </div>
      )}

      {/* Top-right indicators */}
      <div className="absolute top-2 right-2 flex items-center gap-1.5">
        {participant.isScreenSharing && (
          <span
            className="flex items-center gap-1 rounded-full bg-indigo-600/90 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm"
            title="Sharing screen"
          >
            <MonitorUp className="h-3 w-3" />
            {!compact && <span>Sharing</span>}
          </span>
        )}
        {isReconnecting && !isSelf && (
          <span
            className="flex items-center gap-1 rounded-full bg-amber-500/90 px-2 py-0.5 text-[10px] font-medium text-slate-950 backdrop-blur-sm"
            title="Reconnecting"
          >
            <WifiOff className="h-3 w-3" />
          </span>
        )}
      </div>

      {/* Bottom overlay pill (used in standard grid layout) */}
      {!showNameBelow && (
        <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2 pointer-events-none">
          <div className="inline-flex min-w-0 items-center gap-1.5 rounded-lg bg-slate-950/75 px-2.5 py-1 text-xs font-medium text-slate-100 backdrop-blur-md">
            {participant.isHost && (
              <Crown className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            )}
            <span className="truncate">
              {participant.displayName}
              {isSelf ? ' (You)' : ''}
            </span>
          </div>

          <div
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg backdrop-blur-md ${
              participant.micEnabled
                ? isSpeaking
                  ? 'bg-emerald-500/90 text-slate-950'
                  : 'bg-slate-950/75 text-slate-200'
                : 'bg-rose-500/90 text-white'
            }`}
            title={participant.micEnabled ? 'Microphone on' : 'Microphone muted'}
          >
            {participant.micEnabled ? (
              <Mic className="h-3.5 w-3.5" />
            ) : (
              <MicOff className="h-3.5 w-3.5" />
            )}
          </div>
        </div>
      )}

      {/* Corner mic icon only when name is rendered below thumbnail */}
      {showNameBelow && (
        <div
          className={`absolute bottom-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-md backdrop-blur-md ${
            participant.micEnabled
              ? isSpeaking
                ? 'bg-emerald-500/90 text-slate-950'
                : 'bg-slate-950/75 text-slate-200'
              : 'bg-rose-500/90 text-white'
          }`}
        >
          {participant.micEnabled ? (
            <Mic className="h-3 w-3" />
          ) : (
            <MicOff className="h-3 w-3" />
          )}
        </div>
      )}
    </div>
  );

  if (showNameBelow) {
    return (
      <div className="flex flex-col gap-1.5 shrink-0">
        {mediaFrame}
        <div className="flex items-center justify-center gap-1 px-1">
          {participant.isHost && (
            <Crown className="h-3 w-3 shrink-0 text-amber-400" />
          )}
          <span className="truncate text-xs font-medium text-slate-200">
            {participant.displayName}
            {isSelf ? ' (You)' : ''}
          </span>
        </div>
      </div>
    );
  }

  return mediaFrame;
}
