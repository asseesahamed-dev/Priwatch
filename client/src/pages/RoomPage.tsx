import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Film,
  Gauge,
  Info,
  LayoutGrid,
  Lock,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  PhoneOff,
  Share2,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Navigate, useNavigate } from 'react-router-dom';
import { BrandLogo } from '../components/BrandLogo';
import { ParticipantsDrawer } from '../components/ParticipantsDrawer';
import { ScreenShareStage } from '../components/ScreenShareStage';
import { ShareRoomModal } from '../components/ShareRoomModal';
import { VideoTile } from '../components/VideoTile';
import { WatchPartyPlayer } from '../components/WatchPartyPlayer';
import { useSession } from '../context/SessionContext';
import { useBufferChannel } from '../hooks/useBufferChannel';
import { useWebRTCRoom } from '../hooks/useWebRTCRoom';
import { getScreenShareSupport } from '../lib/mediaUtils';
import {
  QUALITY_TIER_OPTIONS,
  formatBitrate,
  formatDataBytes,
} from '../lib/webrtcQuality';
import type { ClosedReason, Participant, SyncStatus } from '../types';

function formatElapsed(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function getGridClass(count: number): string {
  if (count <= 1) return 'grid-cols-1 max-w-4xl mx-auto';
  if (count === 2) return 'grid-cols-1 md:grid-cols-2';
  if (count <= 4) return 'grid-cols-1 sm:grid-cols-2';
  if (count <= 6) return 'grid-cols-2 lg:grid-cols-3';
  return 'grid-cols-2 md:grid-cols-3 xl:grid-cols-4';
}

export function RoomPage() {
  const navigate = useNavigate();
  const { session, clearAndClose } = useSession();

  const [participantsOpen, setParticipantsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [watchPartyViewOpen, setWatchPartyViewOpen] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [mobileStripCollapsed, setMobileStripCollapsed] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [hostDesktopMoviePath, setHostDesktopMoviePath] = useState<string | null>(null);
  const [hostMovieTitle, setHostMovieTitle] = useState('');
  const [hostMovieDurationSec, setHostMovieDurationSec] = useState(0);
  const [hostMovieCurrentTime, setHostMovieCurrentTime] = useState(0);
  const [hostMoviePlaying, setHostMoviePlaying] = useState(false);

  const screenSupport = useMemo(() => getScreenShareSupport(), []);

  const handleClosed = useCallback(
    (reason: ClosedReason, roomName?: string) => {
      clearAndClose(reason, roomName);
      navigate('/closed', { replace: true });
    },
    [clearAndClose, navigate]
  );

  const room = useWebRTCRoom({ session, onClosed: handleClosed });

  const hostPeer = room.participants.find((p) => p.isHost) || null;
  const bufferChannel = useBufferChannel({
    socket: room.socket,
    session,
    hostParticipantId: hostPeer?.id || null,
    hostMoviePath: session?.isHost ? hostDesktopMoviePath : null,
    movieTitle: hostMovieTitle || room.watchParty?.title || 'Movie',
    movieDurationSec: hostMovieDurationSec || room.watchParty?.durationSec || 0,
    hostMaxQuality: room.effectiveTier,
    currentTimeSec: session?.isHost
      ? hostMovieCurrentTime
      : room.watchParty?.currentTime || 0,
    isPlaying: session?.isHost
      ? hostMoviePlaying
      : Boolean(room.watchParty?.isPlaying),
  });

  // Automatically open Watch Party view for everyone when host starts a Watch Party
  useEffect(() => {
    if (room.watchParty?.active) {
      setWatchPartyViewOpen(true);
    }
  }, [room.watchParty?.active]);

  useEffect(() => {
    if (!session) return;
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [session]);

  if (!session) {
    return <Navigate to="/" replace />;
  }

  // Merge self into participant list reliably even before initial socket snapshot arrives
  const selfParticipant: Participant = {
    id: session.participantId,
    displayName: session.displayName,
    isHost: session.isHost,
    joinedAt:
      room.participants.find((p) => p.id === session.participantId)?.joinedAt || Date.now(),
    micEnabled: room.micEnabled,
    camEnabled: room.camEnabled,
    isScreenSharing: room.isScreenSharing,
    screenHasAudio: room.screenHasAudio,
    connected: room.connectionStatus === 'connected',
  };

  const otherParticipants: Participant[] = room.participants.filter(
    (p) => p.id !== session.participantId
  );

  const displayParticipants: Participant[] = [selfParticipant, ...otherParticipants];

  const activeSharer = room.activeScreenSharerId
    ? displayParticipants.find((p) => p.id === room.activeScreenSharerId) || null
    : null;
  const isLocalSharing =
    room.isScreenSharing && room.activeScreenSharerId === session.participantId;
  const activeScreenStream = isLocalSharing
    ? room.localScreenStream
    : room.activeScreenSharerId
    ? room.remoteStreams[room.activeScreenSharerId]?.screenStream || null
    : null;
  const isScreenShareActive = Boolean(activeSharer);
  const hostParticipant = displayParticipants.find((p) => p.isHost) || null;
  const remoteMovieStream =
    !session.isHost && hostParticipant
      ? room.remoteStreams[hostParticipant.id]?.movieStream || null
      : null;
  // Fullscreen PiP: participants always see the HOST; host sees a camera-active participant first!
  const pipParticipant: Participant | null = !session.isHost
    ? hostParticipant && hostParticipant.id !== session.participantId
      ? hostParticipant
      : otherParticipants[0] || null
    : otherParticipants.find((p) =>
        room.remoteStreams[p.id]?.cameraStream
          ?.getVideoTracks()
          .some((t) => t.readyState === 'live')
      ) ||
      otherParticipants[0] ||
      null;
  const pipCameraStream = pipParticipant
    ? room.remoteStreams[pipParticipant.id]?.cameraStream || null
    : null;
  const isWatchPartyView = Boolean(room.watchParty?.active) || watchPartyViewOpen;
  const effectiveStageMode: 'watch-party' | 'screen-share' | 'grid' = isScreenShareActive
    ? 'screen-share'
    : isWatchPartyView
    ? 'watch-party'
    : 'grid';
  const isSidePanelMode = effectiveStageMode !== 'grid';

  const syncDotClass = (status?: SyncStatus) =>
    status === 'buffering'
      ? 'bg-amber-400 animate-pulse'
      : status === 'adjusting'
      ? 'bg-indigo-400'
      : status === 'no-source'
      ? 'bg-rose-400'
      : 'bg-emerald-400';

  const statusColor =
    room.connectionStatus === 'connected'
      ? 'bg-emerald-400'
      : room.connectionStatus === 'disconnected'
      ? 'bg-rose-400'
      : 'bg-amber-400 animate-pulse';

  const statusText =
    room.connectionStatus === 'connected'
      ? 'Connected'
      : room.connectionStatus === 'connecting'
      ? 'Connecting...'
      : room.connectionStatus === 'reconnecting'
      ? 'Reconnecting...'
      : 'Disconnected';

  return (
    <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-[#090d16] text-slate-100">
      {/* Top Bar */}
      <header className="pt-safe flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0b101d]/95 px-3 py-2.5 sm:px-5 sm:py-3">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3.5">
          <img
            src="/priwatch-logo.jpg"
            alt="Priwatch"
            className="h-8 w-8 rounded-lg object-cover ring-1 ring-white/10 md:hidden shrink-0"
          />
          <div className="hidden md:block">
            <BrandLogo size="sm" />
          </div>
          <div className="hidden md:block h-5 w-px bg-slate-800" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm sm:text-base font-semibold text-white">
                {session.roomName}
              </span>
              {room.roomLocked && (
                <span
                  className="inline-flex shrink-0 items-center rounded-md bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
                  title="Room locked by host"
                >
                  <Lock className="h-3 w-3" />
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${statusColor}`} />
                <span>{statusText}</span>
              </span>
              <span>&middot;</span>
              <span className="font-mono tabular-nums">{formatElapsed(elapsedSeconds)}</span>
              <span className="hidden sm:inline">&middot;</span>
              <span className="hidden sm:inline uppercase tracking-wide text-[10px] text-slate-500">
                {session.mediaMode === 'livekit' ? 'SFU' : 'WebRTC'}
              </span>
              <span className="hidden lg:inline text-slate-600">&middot;</span>
              <span className="hidden lg:inline text-[10px] text-slate-500">
                by Assees Ahamed A
              </span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {/* Live Data & Quality Settings Button */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setQualityOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-medium transition cursor-pointer ${
                room.qualityTier === '480p'
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
              }`}
              title="Video quality targets, adaptive bitrate, and live data usage"
            >
              <Gauge className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">
                {room.qualityTier === 'auto'
                  ? `Auto (${room.effectiveTier})`
                  : room.qualityTier}
              </span>
              <span className="hidden md:inline text-[10px] opacity-75 font-mono tabular-nums">
                &middot; {formatDataBytes(room.networkStats.totalDataBytes)}
              </span>
            </button>

            {qualityOpen && (
              <div className="fixed sm:absolute right-3 sm:right-0 top-14 sm:top-full sm:mt-2 z-50 w-[min(320px,calc(100vw-1.5rem))] rounded-2xl border border-slate-700/80 bg-[#0f1626] p-4 shadow-2xl">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Quality &amp; Data Saver
                  </span>
                  <button
                    type="button"
                    onClick={() => setQualityOpen(false)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Quality Tier Options */}
                <div className="space-y-1.5">
                  {QUALITY_TIER_OPTIONS.map((opt) => {
                    const active = room.qualityTier === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => room.setQualityTier(opt.value)}
                        className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                          active
                            ? 'border-indigo-500/60 bg-indigo-500/20 text-white'
                            : 'border-slate-800 bg-[#131c31] text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <span className="font-medium">{opt.label}</span>
                        <span className="text-[10px] text-slate-400">{opt.hint}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Pause Participant Cameras Toggle */}
                <button
                  type="button"
                  onClick={room.toggleCamerasPaused}
                  className={`mt-3 flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium transition cursor-pointer ${
                    room.camerasPaused
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                      : 'border-slate-800 bg-[#131c31] text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <EyeOff className="h-3.5 w-3.5" />
                    <span>Pause Participant Cameras</span>
                  </span>
                  <span className="text-[10px] uppercase">
                    {room.camerasPaused ? 'ON' : 'OFF'}
                  </span>
                </button>

                {/* Real Measured Network Performance */}
                <div className="mt-3 rounded-xl border border-slate-800 bg-[#090d16] p-3 text-[11px] space-y-1.5">
                  <div className="flex justify-between text-slate-400">
                    <span>Call Data Used (WebRTC)</span>
                    <span className="font-mono text-white tabular-nums">
                      {formatDataBytes(room.networkStats.totalDataBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Send / Receive Rate</span>
                    <span className="font-mono text-slate-200 tabular-nums">
                      {formatBitrate(room.networkStats.sendBitrateKbps)} /{' '}
                      {formatBitrate(room.networkStats.recvBitrateKbps)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>RTT / Packet Loss</span>
                    <span className="font-mono text-slate-200 tabular-nums">
                      {room.networkStats.rttMs !== null ? `${room.networkStats.rttMs} ms` : '—'} /{' '}
                      {room.networkStats.packetLossPct !== null
                        ? `${room.networkStats.packetLossPct}%`
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Effective Target</span>
                    <span className="font-medium text-indigo-300">
                      {room.effectiveTier}
                      {room.qualityTier === 'auto' ? ' (adaptive)' : ''}
                    </span>
                  </div>
                  <p className="pt-1 text-[10px] text-slate-500">
                    Bitrates are configurable targets, not guaranteed speeds. Watch Party video streams independently from the host/source.
                  </p>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShareOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-500/35 bg-indigo-500/10 px-3 py-2 text-xs font-medium text-indigo-200 hover:bg-indigo-500/20 transition cursor-pointer"
          >
            <Share2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Room Info</span>
          </button>

          <button
            type="button"
            onClick={() => setParticipantsOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-800/70 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition cursor-pointer"
          >
            <Users className="h-3.5 w-3.5" />
            <span>{displayParticipants.length}</span>
          </button>
        </div>
      </header>

      {/* Media permission / capability alert */}
      {room.mediaError && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span className="flex-1">{room.mediaError}</span>
        </div>
      )}

      {/* Floating Toasts */}
      {room.toasts.length > 0 && (
        <div className="pointer-events-none fixed top-16 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 flex-col gap-2">
          {room.toasts.map((toast) => (
            <div
              key={toast.id}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs sm:text-sm shadow-xl backdrop-blur-md ${
                toast.type === 'error'
                  ? 'border-rose-500/40 bg-rose-950/90 text-rose-100'
                  : toast.type === 'warning'
                  ? 'border-amber-500/40 bg-amber-950/90 text-amber-100'
                  : toast.type === 'success'
                  ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-100'
                  : 'border-slate-700/90 bg-slate-900/90 text-slate-100'
              }`}
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0 opacity-85" />
              <span className="flex-1">{toast.message}</span>
              <button
                type="button"
                onClick={() => room.dismissToast(toast.id)}
                className="shrink-0 opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Main Stage Area */}
      <main className="relative flex flex-1 min-h-0 overflow-hidden p-2.5 sm:p-4">
        {isSidePanelMode ? (
          /* MOVIE / WATCH PARTY / SCREEN SHARING LAYOUT:
             - Desktop (lg+): ~78% main stage on left, ~22% vertical scrollable thumbnails on right
             - Android/Mobile (< lg): main stage on top, horizontally scrollable collapsible bottom strip */
          <div className="flex h-full w-full flex-col lg:flex-row gap-3 min-h-0">
            {/* Main Stage (~78% desktop width) */}
            <div className="flex flex-1 flex-col min-h-0 min-w-0 gap-2">
              {effectiveStageMode === 'screen-share' &&
                session.mediaMode === 'webrtc' &&
                otherParticipants.length >= 2 && (
                  <div className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
                    <span>
                      P2P screen share sends one stream per viewer. For 3+ viewers, use{' '}
                      <strong>Watch Party</strong> mode (preferred) or configure LiveKit SFU to save upload data.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        if (isLocalSharing) room.stopScreenShare();
                        setWatchPartyViewOpen(true);
                      }}
                      className="shrink-0 rounded-lg bg-amber-500/20 px-2 py-1 text-[10px] font-semibold text-amber-100 hover:bg-amber-500/30 cursor-pointer"
                    >
                      Use Watch Party
                    </button>
                  </div>
                )}

              <div className="flex-1 min-h-0 min-w-0">
                {effectiveStageMode === 'screen-share' && activeSharer ? (
                  <ScreenShareStage
                    stream={activeScreenStream}
                    sharerName={activeSharer.displayName}
                    isSelf={isLocalSharing}
                    hasAudio={isLocalSharing ? room.screenHasAudio : activeSharer.screenHasAudio}
                    speakerMuted={room.speakerMuted}
                    qualityLabel={
                      room.qualityTier === 'auto'
                        ? `Auto · ${room.effectiveTier}`
                        : room.qualityTier
                    }
                    onStopSharing={isLocalSharing ? room.stopScreenShare : undefined}
                  />
                ) : (
                  <WatchPartyPlayer
                    watchParty={room.watchParty}
                    remoteMovieStream={remoteMovieStream}
                    clockOffsetMs={room.clockOffsetMs}
                    isHost={session.isHost}
                    speakerMuted={room.speakerMuted}
                    onSetSource={room.setWatchPartySource}
                    onControl={room.controlWatchParty}
                    onPublishMovieStream={room.publishMovieStream}
                    onStopMovieStream={room.stopMovieStream}
                    onUnlockRemoteAudio={room.unlockRemoteAudio}
                    onStop={() => {
                      bufferChannel.clearBuffer();
                      setHostDesktopMoviePath(null);
                      room.stopWatchParty();
                      setWatchPartyViewOpen(false);
                    }}
                    onReportSyncStatus={room.reportSyncStatus}
                    onHostDesktopMovieSelected={(filePath, title) => {
                      setHostDesktopMoviePath(filePath);
                      setHostMovieTitle(title);
                    }}
                    onHostDurationDetected={(dur) => setHostMovieDurationSec(dur)}
                    onHostTimeUpdateNotify={(t, playing) => {
                      setHostMovieCurrentTime(t);
                      setHostMoviePlaying(playing);
                    }}
                    onHostSeekCommitNotify={(t) => bufferChannel.publishSeekEpoch(t)}
                    hostMaxQuality={bufferChannel.manifest?.maxQuality || room.effectiveTier}
                    participantQuality={bufferChannel.qualityTier}
                    participantActiveQuality={bufferChannel.activeTier}
                    onParticipantQualityChange={bufferChannel.setQualityTier}
                    bufferMode={bufferChannel.bufferMode}
                    onBufferModeChange={bufferChannel.setBufferMode}
                    wifiOnly={bufferChannel.wifiOnly}
                    onWifiOnlyChange={bufferChannel.setWifiOnly}
                    bufferedAheadSec={bufferChannel.bufferedAheadSec}
                    targetBufferSec={bufferChannel.targetBufferSec}
                    bufferedBytes={bufferChannel.downloadedBytes}
                    pausedForCellular={bufferChannel.pausedForCellular}
                    bufferActive={Boolean(bufferChannel.manifest)}
                    pipStream={pipCameraStream}
                    pipName={pipParticipant?.displayName || ''}
                    pipCamEnabled={Boolean(
                      pipParticipant?.camEnabled ||
                        pipCameraStream?.getVideoTracks().some((t) => t.readyState === 'live')
                    )}
                    onSwitchToScreenShare={() => {
                      setWatchPartyViewOpen(false);
                      void room.startScreenShare();
                    }}
                  />
                )}
              </div>
            </div>

            {/* Desktop RIGHT-SIDE vertical scrollable panel (~22% width) */}
            <aside className="hidden lg:flex w-[260px] xl:w-[300px] 2xl:w-[320px] shrink-0 flex-col min-h-0 rounded-2xl border border-slate-800/80 bg-[#0d1322]/90">
              {/* Self camera preview always visible to creator/user */}
              <div className="shrink-0 border-b border-slate-800/80 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
                    Your Camera
                  </span>
                  {room.camerasPaused && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-medium text-amber-200">
                      Low Data
                    </span>
                  )}
                </div>
                <VideoTile
                  participant={selfParticipant}
                  stream={room.localStream}
                  isSelf
                  speakerMuted={room.speakerMuted}
                  compact
                  showNameBelow
                />
              </div>

              <div className="flex shrink-0 items-center justify-between border-b border-slate-800/80 px-3.5 py-2.5">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Participants ({otherParticipants.length})
                </span>
                {effectiveStageMode === 'watch-party' && !room.watchParty?.active && (
                  <button
                    type="button"
                    onClick={() => setWatchPartyViewOpen(false)}
                    className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:text-white cursor-pointer"
                  >
                    <LayoutGrid className="h-3 w-3" />
                    <span>Grid</span>
                  </button>
                )}
              </div>
              <div className="flex-1 overflow-y-auto p-3 space-y-3">
                {otherParticipants.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-800 px-3 py-5 text-center text-xs text-slate-500">
                    Waiting for others to join&hellip;
                  </p>
                ) : (
                  otherParticipants.map((p) => (
                    <div key={p.id} className="space-y-1">
                      <VideoTile
                        participant={
                          room.camerasPaused ? { ...p, camEnabled: false } : p
                        }
                        stream={room.remoteStreams[p.id]?.cameraStream || null}
                        isSelf={false}
                        speakerMuted={room.speakerMuted}
                        compact
                        showNameBelow
                        connectionState={room.peerStates[p.id]}
                      />
                      {room.watchParty?.active && (
                        <div className="flex items-center justify-center gap-1.5 text-[10px] text-slate-400">
                          <span className={`h-1.5 w-1.5 rounded-full ${syncDotClass(p.syncStatus)}`} />
                          <span>
                            {p.syncStatus === 'buffering'
                              ? 'Buffering'
                              : p.syncStatus === 'adjusting'
                              ? 'Syncing'
                              : 'In Sync'}
                          </span>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </aside>

            {/* Mobile / Android horizontally scrollable collapsible bottom strip */}
            <div className="lg:hidden flex shrink-0 flex-col rounded-2xl border border-slate-800/80 bg-[#0d1322]/95">
              <button
                type="button"
                onClick={() => setMobileStripCollapsed((v) => !v)}
                className="flex items-center justify-between px-3 py-1.5 text-[11px] font-medium text-slate-300"
              >
                <span>You &amp; Participants ({otherParticipants.length})</span>
                {mobileStripCollapsed ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>
              {!mobileStripCollapsed && (
                <div className="flex gap-2.5 overflow-x-auto px-2.5 pb-2.5">
                  <div className="w-[132px] shrink-0">
                    <VideoTile
                      participant={selfParticipant}
                      stream={room.localStream}
                      isSelf
                      speakerMuted={room.speakerMuted}
                      compact
                      showNameBelow
                    />
                  </div>
                  {otherParticipants.map((p) => (
                    <div key={p.id} className="w-[132px] shrink-0">
                      <VideoTile
                        participant={
                          room.camerasPaused ? { ...p, camEnabled: false } : p
                        }
                        stream={room.remoteStreams[p.id]?.cameraStream || null}
                        isSelf={false}
                        speakerMuted={room.speakerMuted}
                        compact
                        showNameBelow
                        connectionState={room.peerStates[p.id]}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* STANDARD ADAPTIVE VIDEO GRID (always shows creator/self video clearly) */
          <div className="flex h-full w-full items-center justify-center overflow-y-auto">
            {displayParticipants.length === 1 ? (
              <div className="w-full max-w-4xl aspect-video max-h-full">
                <VideoTile
                  participant={selfParticipant}
                  stream={room.localStream}
                  isSelf
                  speakerMuted={room.speakerMuted}
                />
              </div>
            ) : (
              <div
                className={`grid w-full h-full max-h-full gap-3 ${getGridClass(
                  displayParticipants.length
                )} auto-rows-fr`}
              >
                {displayParticipants.map((p) => {
                  const isSelf = p.id === session.participantId;
                  const mediaStream = isSelf
                    ? room.localStream
                    : room.remoteStreams[p.id]?.cameraStream || null;
                  return (
                    <VideoTile
                      key={p.id}
                      participant={p}
                      stream={mediaStream}
                      isSelf={isSelf}
                      speakerMuted={room.speakerMuted}
                      connectionState={room.peerStates[p.id]}
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Bottom Touch-Friendly Control Toolbar */}
      <footer className="pb-safe shrink-0 border-t border-slate-800/80 bg-[#0b101d]/95 px-2 pt-2.5 sm:px-5 sm:pt-3">
        <div className="mx-auto flex max-w-3xl items-center justify-center gap-2 sm:gap-3">
          {/* Microphone */}
          <button
            type="button"
            onClick={() => void room.toggleMic()}
            className={`flex min-h-[46px] min-w-[46px] sm:min-w-[54px] flex-col items-center justify-center gap-0.5 rounded-2xl px-3 py-2 text-[10px] font-medium transition active:scale-95 cursor-pointer ${
              room.micEnabled
                ? 'bg-slate-800 text-slate-100 hover:bg-slate-700'
                : 'bg-rose-600 text-white hover:bg-rose-500'
            }`}
            aria-label={room.micEnabled ? 'Mute microphone' : 'Unmute microphone'}
            title={room.micEnabled ? 'Mute microphone' : 'Unmute microphone'}
          >
            {room.micEnabled ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}
            <span className="hidden sm:inline">{room.micEnabled ? 'Mic' : 'Muted'}</span>
          </button>

          {/* Camera */}
          <button
            type="button"
            onClick={() => void room.toggleCam()}
            className={`flex min-h-[46px] min-w-[46px] sm:min-w-[54px] flex-col items-center justify-center gap-0.5 rounded-2xl px-3 py-2 text-[10px] font-medium transition active:scale-95 cursor-pointer ${
              room.camEnabled
                ? 'bg-slate-800 text-slate-100 hover:bg-slate-700'
                : 'bg-rose-600 text-white hover:bg-rose-500'
            }`}
            aria-label={room.camEnabled ? 'Turn camera off' : 'Turn camera on'}
            title={room.camEnabled ? 'Turn camera off' : 'Turn camera on'}
          >
            {room.camEnabled ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />}
            <span className="hidden sm:inline">{room.camEnabled ? 'Camera' : 'Off'}</span>
          </button>

          {/* Speaker Mute / Unmute */}
          <button
            type="button"
            onClick={room.toggleSpeaker}
            className={`flex min-h-[46px] min-w-[46px] sm:min-w-[54px] flex-col items-center justify-center gap-0.5 rounded-2xl px-3 py-2 text-[10px] font-medium transition active:scale-95 cursor-pointer ${
              room.speakerMuted
                ? 'bg-amber-600 text-white hover:bg-amber-500'
                : 'bg-slate-800 text-slate-100 hover:bg-slate-700'
            }`}
            aria-label={room.speakerMuted ? 'Unmute speaker' : 'Mute speaker'}
            title={room.speakerMuted ? 'Unmute speaker' : 'Mute speaker'}
          >
            {room.speakerMuted ? (
              <VolumeX className="h-5 w-5" />
            ) : (
              <Volume2 className="h-5 w-5" />
            )}
            <span className="hidden sm:inline">{room.speakerMuted ? 'Deafened' : 'Speaker'}</span>
          </button>

          {/* Watch Party Mode (Mode 1 - Preferred for movies) */}
          <button
            type="button"
            onClick={() => setWatchPartyViewOpen((v) => (room.watchParty?.active ? true : !v))}
            className={`flex min-h-[46px] min-w-[46px] sm:min-w-[68px] flex-col items-center justify-center gap-0.5 rounded-2xl px-3 py-2 text-[10px] font-medium transition active:scale-95 cursor-pointer ${
              effectiveStageMode === 'watch-party'
                ? 'bg-indigo-600 text-white ring-2 ring-indigo-400/50 hover:bg-indigo-500'
                : 'bg-slate-800 text-slate-100 hover:bg-indigo-600/80'
            }`}
            aria-label="Watch Party mode"
            title="Mode 1: Synchronized Watch Party (preferred — saves bandwidth)"
          >
            <Film className="h-5 w-5" />
            <span className="hidden sm:inline">Movie</span>
          </button>

          {/* Screen Share / Stop Sharing (Mode 2) */}
          <button
            type="button"
            onClick={() =>
              isLocalSharing ? room.stopScreenShare() : void room.startScreenShare()
            }
            className={`flex min-h-[46px] min-w-[46px] sm:min-w-[68px] flex-col items-center justify-center gap-0.5 rounded-2xl px-3 py-2 text-[10px] font-medium transition active:scale-95 cursor-pointer ${
              isLocalSharing
                ? 'bg-indigo-600 text-white ring-2 ring-indigo-400/50 hover:bg-indigo-500'
                : screenSupport.supported
                ? 'bg-slate-800 text-slate-100 hover:bg-indigo-600/80'
                : 'bg-slate-900 text-slate-500 border border-slate-800'
            }`}
            aria-label={isLocalSharing ? 'Stop screen sharing' : 'Share screen'}
            title={
              isLocalSharing
                ? 'Stop sharing your screen'
                : screenSupport.systemAudioHint
            }
          >
            {isLocalSharing ? (
              <MonitorOff className="h-5 w-5" />
            ) : (
              <MonitorUp className="h-5 w-5" />
            )}
            <span className="hidden sm:inline">{isLocalSharing ? 'Stop' : 'Share'}</span>
          </button>

          {/* Participants */}
          <button
            type="button"
            onClick={() => setParticipantsOpen(true)}
            className="flex min-h-[46px] min-w-[46px] sm:min-w-[60px] flex-col items-center justify-center gap-0.5 rounded-2xl bg-slate-800 px-3 py-2 text-[10px] font-medium text-slate-100 hover:bg-slate-700 transition active:scale-95 cursor-pointer"
            aria-label="Open participants"
            title="Participants"
          >
            <Users className="h-5 w-5" />
            <span className="hidden sm:inline">People</span>
          </button>

          {/* Leave / Close Room */}
          <button
            type="button"
            onClick={() => {
              if (session.isHost) {
                setCloseConfirmOpen(true);
              } else {
                room.leaveRoom();
              }
            }}
            className="flex min-h-[46px] min-w-[56px] sm:min-w-[74px] flex-col items-center justify-center gap-0.5 rounded-2xl bg-rose-600 px-3.5 py-2 text-[10px] font-semibold text-white hover:bg-rose-500 transition active:scale-95 cursor-pointer"
            aria-label={session.isHost ? 'End or leave room' : 'Leave room'}
            title={session.isHost ? 'Close or leave room' : 'Leave room'}
          >
            <PhoneOff className="h-5 w-5" />
            <span className="hidden sm:inline">{session.isHost ? 'End' : 'Leave'}</span>
          </button>
        </div>
      </footer>

      {/* Participants Drawer */}
      <ParticipantsDrawer
        open={participantsOpen}
        onClose={() => setParticipantsOpen(false)}
        participants={displayParticipants}
        selfParticipantId={session.participantId}
        isHost={session.isHost}
        roomLocked={room.roomLocked}
        watchPartyActive={Boolean(room.watchParty?.active)}
        onToggleLock={room.toggleRoomLock}
        onMuteParticipant={room.muteParticipant}
        onRemoveParticipant={room.removeParticipant}
      />

      {/* Share Room Credentials Modal */}
      <ShareRoomModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        roomName={session.roomName}
        hostPassword={session.hostPassword}
      />

      {/* Host Close Room Confirmation Modal */}
      {closeConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-2xl border border-slate-700/80 bg-[#101729] p-6 shadow-2xl">
            <h2 className="text-lg font-semibold text-white">Close Priwatch Room?</h2>
            <p className="mt-2 text-sm text-slate-400">
              Closing this room will immediately disconnect all participants and permanently erase all temporary room data.
            </p>
            <div className="mt-5 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setCloseConfirmOpen(false);
                  room.closeRoom();
                }}
                className="w-full rounded-xl bg-rose-600 px-4 py-3 text-sm font-semibold text-white hover:bg-rose-500 transition cursor-pointer"
              >
                Close Room for Everyone
              </button>
              <button
                type="button"
                onClick={() => setCloseConfirmOpen(false)}
                className="w-full rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800 transition cursor-pointer"
              >
                Stay in Room
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
