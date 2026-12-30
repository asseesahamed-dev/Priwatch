import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  ConnectionState,
  Room as LiveKitRoom,
  RoomEvent,
  Track,
  type RemoteParticipant as LiveKitRemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
} from 'livekit-client';
import { SERVER_URL } from '../lib/api';
import { getScreenShareSupport, isInsecureRemoteOrigin, stopStreamTracks } from '../lib/mediaUtils';
import {
  QUALITY_PROFILES,
  applySenderEncoding,
  computeAdaptiveTier,
  setTrackContentHint,
  tuneSdpForQuality,
  type ConcreteQualityTier,
} from '../lib/webrtcQuality';
import type {
  ClosedReason,
  ConnectionStatus,
  NetworkStats,
  Participant,
  QualityTier,
  RemoteMediaStreams,
  RoomSession,
  SyncStatus,
  ToastNotice,
  WatchPartyState,
} from '../types';

interface PeerEntry {
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  polite: boolean;
  iceQueue: RTCIceCandidateInit[];
  streamMeta: Record<string, 'camera' | 'screen' | 'movie'>;
  cameraStream: MediaStream;
  screenStream: MediaStream;
  movieStream: MediaStream;
  screenSenders: RTCRtpSender[];
  movieSenders: RTCRtpSender[];
  cameraSenders: RTCRtpSender[];
  lastPublishedCamSig: string;
  lastPublishedScrSig: string;
  lastPublishedMovSig: string;
  iceRecoverTimer: number | null;
  lastIceRestartAt: number;
}

interface UseWebRTCRoomOptions {
  session: RoomSession | null;
  onClosed: (reason: ClosedReason, roomName?: string) => void;
}

export interface RoomController {
  participants: Participant[];
  socket: Socket | null;
  remoteStreams: Record<string, RemoteMediaStreams>;
  localStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  micEnabled: boolean;
  camEnabled: boolean;
  speakerMuted: boolean;
  isScreenSharing: boolean;
  screenHasAudio: boolean;
  activeScreenSharerId: string | null;
  roomLocked: boolean;
  watchParty: WatchPartyState | null;
  clockOffsetMs: number;
  qualityTier: QualityTier;
  effectiveTier: ConcreteQualityTier;
  camerasPaused: boolean;
  networkStats: NetworkStats;
  connectionStatus: ConnectionStatus;
  peerStates: Record<string, RTCPeerConnectionState | 'connected'>;
  mediaError: string | null;
  toasts: ToastNotice[];
  dismissToast: (id: string) => void;
  toggleMic: () => Promise<void>;
  toggleCam: () => Promise<void>;
  toggleSpeaker: () => void;
  setQualityTier: (tier: QualityTier) => void;
  toggleCamerasPaused: () => void;
  setWatchPartySource: (payload: {
    sourceType: 'url' | 'local';
    url?: string;
    title: string;
    fileSize?: number;
    durationSec?: number;
  }) => void;
  controlWatchParty: (payload: {
    action: 'play' | 'pause' | 'seek' | 'rate' | 'heartbeat';
    currentTime: number;
    durationSec?: number;
    playbackRate: number;
    isPlaying: boolean;
  }) => void;
  stopWatchParty: () => void;
  publishMovieStream: (stream: MediaStream) => Promise<void>;
  stopMovieStream: () => void;
  unlockRemoteAudio: () => void;
  reportSyncStatus: (status: SyncStatus, driftMs: number) => void;
  startScreenShare: () => Promise<void>;
  stopScreenShare: () => void;
  muteParticipant: (targetId: string) => void;
  removeParticipant: (targetId: string) => void;
  toggleRoomLock: () => void;
  leaveRoom: () => void;
  closeRoom: () => void;
}

export function useWebRTCRoom({ session, onClosed }: UseWebRTCRoomOptions): RoomController {
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [socketInstance, setSocketInstance] = useState<Socket | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, RemoteMediaStreams>>({});
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [micEnabled, setMicEnabled] = useState(true);
  const [camEnabled, setCamEnabled] = useState(true);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [screenHasAudio, setScreenHasAudio] = useState(false);
  const [activeScreenSharerId, setActiveScreenSharerId] = useState<string | null>(null);
  const [roomLocked, setRoomLocked] = useState(false);
  const [watchParty, setWatchParty] = useState<WatchPartyState | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [qualityTier, setQualityTierState] = useState<QualityTier>('auto');
  const [effectiveTier, setEffectiveTier] = useState<ConcreteQualityTier>('720p');
  const [camerasPaused, setCamerasPaused] = useState(false);
  const [networkStats, setNetworkStats] = useState<NetworkStats>({
    rttMs: null,
    packetLossPct: null,
    sendBitrateKbps: 0,
    recvBitrateKbps: 0,
    totalDataBytes: 0,
    effectiveTier: '720p',
    sampleTimestamp: Date.now(),
  });
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [peerStates, setPeerStates] = useState<Record<string, RTCPeerConnectionState | 'connected'>>({});
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  const socketRef = useRef<Socket | null>(null);
  const livekitRoomRef = useRef<LiveKitRoom | null>(null);
  const peersRef = useRef<Map<string, PeerEntry>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const localScreenStreamRef = useRef<MediaStream | null>(null);
  const localMovieStreamRef = useRef<MediaStream | null>(null);
  const moviePublishQueueRef = useRef<Promise<void>>(Promise.resolve());
  const micEnabledRef = useRef(true);
  const camEnabledRef = useRef(true);
  const qualityTierRef = useRef<QualityTier>('auto');
  const effectiveTierRef = useRef<ConcreteQualityTier>('720p');
  const activeScreenSharerRef = useRef<string | null>(null);
  const watchPartyActiveRef = useRef(false);
  const camerasPausedRef = useRef(false);
  const closingRef = useRef(false);
  const statsPrevRef = useRef<{
    bytesSent: number;
    bytesRecv: number;
    packetsLost: number;
    packetsTotal: number;
    ts: number;
    stableStreak: number;
  }>({ bytesSent: 0, bytesRecv: 0, packetsLost: 0, packetsTotal: 0, ts: 0, stableStreak: 0 });
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  qualityTierRef.current = qualityTier;
  effectiveTierRef.current = effectiveTier;
  activeScreenSharerRef.current = activeScreenSharerId;
  watchPartyActiveRef.current = Boolean(watchParty?.active);
  camerasPausedRef.current = camerasPaused;

  const applyPeerEncodings = useCallback((entry: PeerEntry) => {
    const profile = QUALITY_PROFILES[effectiveTierRef.current];
    const movieMode =
      Boolean(activeScreenSharerRef.current) ||
      watchPartyActiveRef.current ||
      camerasPausedRef.current ||
      (typeof document !== 'undefined' && document.hidden);

    for (const sender of entry.cameraSenders) {
      if (sender.track?.kind === 'video') {
        void applySenderEncoding(
          sender,
          movieMode ? profile.cameraThumbnailDuringMovie : profile.cameraVideo
        );
      } else if (sender.track?.kind === 'audio') {
        void applySenderEncoding(sender, profile.micAudio);
      }
    }
    for (const sender of entry.screenSenders) {
      if (sender.track?.kind === 'video') {
        void applySenderEncoding(sender, profile.screenVideo);
      } else if (sender.track?.kind === 'audio') {
        void applySenderEncoding(sender, profile.screenAudio);
      }
    }
    for (const sender of entry.movieSenders) {
      if (sender.track?.kind === 'video') {
        void applySenderEncoding(sender, profile.screenVideo);
      } else if (sender.track?.kind === 'audio') {
        void applySenderEncoding(sender, profile.screenAudio);
      }
    }
  }, []);

  const applyAllPeerEncodings = useCallback(() => {
    for (const entry of peersRef.current.values()) {
      applyPeerEncodings(entry);
    }
    // Also update live LiveKit SFU movie/screen senders immediately when quality tier changes!
    const lkRoom = livekitRoomRef.current;
    if (lkRoom && lkRoom.state === ConnectionState.Connected) {
      const profile = QUALITY_PROFILES[effectiveTierRef.current];
      const videoPub = lkRoom.localParticipant.getTrackPublication(Track.Source.ScreenShare);
      const videoSender = videoPub?.track?.sender;
      if (videoSender) {
        const targetH = profile.capture.height;
        const srcH = videoSender.track?.getSettings?.().height || 0;
        const downscale = srcH > targetH ? Math.max(1, Number((srcH / targetH).toFixed(2))) : 1;
        void applySenderEncoding(videoSender, profile.screenVideo).then(() => {
          try {
            const params = videoSender.getParameters();
            if (params.encodings && params.encodings[0]) {
              params.encodings[0].scaleResolutionDownBy = downscale;
              params.degradationPreference = 'balanced';
              void videoSender.setParameters(params).catch(() => {});
            }
          } catch {
            // noop
          }
        });
      }
      const audioPub = lkRoom.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
      const audioSender = audioPub?.track?.sender;
      if (audioSender) {
        void applySenderEncoding(audioSender, profile.screenAudio);
      }
    }
  }, [applyPeerEncodings]);

  // Re-apply sender encodings whenever quality, movie mode, screen sharing, or camera pause changes
  useEffect(() => {
    applyAllPeerEncodings();
  }, [effectiveTier, activeScreenSharerId, watchParty?.active, camerasPaused, applyAllPeerEncodings]);

  // Conserve data automatically when tab/app is hidden in background (keeps audio alive!)
  useEffect(() => {
    const onVisibility = () => applyAllPeerEncodings();
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [applyAllPeerEncodings]);

  // Real WebRTC getStats() monitor (works in BOTH P2P WebRTC and LiveKit SFU modes)
  useEffect(() => {
    if (!session) return;
    const interval = window.setInterval(() => {
      void (async () => {
        const lkRoom = livekitRoomRef.current;
        const hasPeers = peersRef.current.size > 0;
        if (!hasPeers && (!lkRoom || lkRoom.state !== ConnectionState.Connected)) return;

        let totalSent = 0;
        let totalRecv = 0;
        let maxRttMs: number | null = null;
        let packetsLost = 0;
        let packetsTotal = 0;

        const accumulateReport = (report: RTCStatsReport) => {
          report.forEach((stat) => {
            if (stat.type === 'outbound-rtp' && typeof stat.bytesSent === 'number') {
              totalSent += stat.bytesSent;
            }
            if (stat.type === 'inbound-rtp' && typeof stat.bytesReceived === 'number') {
              totalRecv += stat.bytesReceived;
              if (typeof stat.packetsLost === 'number') {
                packetsLost += Math.max(0, stat.packetsLost);
              }
              if (typeof stat.packetsReceived === 'number') {
                packetsTotal += Math.max(0, stat.packetsReceived);
              }
            }
            if (
              stat.type === 'candidate-pair' &&
              stat.state === 'succeeded' &&
              typeof stat.currentRoundTripTime === 'number'
            ) {
              const ms = Math.round(stat.currentRoundTripTime * 1000);
              if (maxRttMs === null || ms > maxRttMs) maxRttMs = ms;
            }
          });
        };

        for (const entry of peersRef.current.values()) {
          try {
            accumulateReport(await entry.pc.getStats());
          } catch {
            // Peer connection may be closing
          }
        }

        // Read real stats from LiveKit SFU publisher/subscriber peer connections
        if (lkRoom && lkRoom.state === ConnectionState.Connected) {
          const seenReports = new Set<string>();
          const collectTrackStats = async (track: { getRTCStatsReport?: () => Promise<RTCStatsReport | undefined> } | undefined) => {
            if (!track || typeof track.getRTCStatsReport !== 'function') return;
            try {
              const rep = await track.getRTCStatsReport();
              if (!rep) return;
              // Deduplicate reports per track ID so bytes aren't double-counted
              let firstId = '';
              rep.forEach((s) => {
                if (!firstId && (s.type === 'outbound-rtp' || s.type === 'inbound-rtp')) {
                  firstId = s.id;
                }
              });
              if (firstId && seenReports.has(firstId)) return;
              if (firstId) seenReports.add(firstId);
              accumulateReport(rep);
            } catch {
              // noop
            }
          };

          for (const pub of lkRoom.localParticipant.trackPublications.values()) {
            await collectTrackStats(pub.track);
          }
          for (const rp of lkRoom.remoteParticipants.values()) {
            for (const pub of rp.trackPublications.values()) {
              await collectTrackStats(pub.track);
            }
          }
        }

        const now = Date.now();
        const prev = statsPrevRef.current;
        const dtSec = prev.ts > 0 ? Math.max(0.5, (now - prev.ts) / 1000) : 2.5;
        const deltaSent = prev.ts > 0 ? Math.max(0, totalSent - prev.bytesSent) : 0;
        const deltaRecv = prev.ts > 0 ? Math.max(0, totalRecv - prev.bytesRecv) : 0;
        const deltaLost = prev.ts > 0 ? Math.max(0, packetsLost - prev.packetsLost) : 0;
        const deltaTotalPkts =
          prev.ts > 0 ? Math.max(0, packetsTotal - prev.packetsTotal) + deltaLost : 0;

        const sendBitrateKbps = (deltaSent * 8) / (dtSec * 1000);
        const recvBitrateKbps = (deltaRecv * 8) / (dtSec * 1000);
        const lossPct =
          deltaTotalPkts > 10 ? Number(((deltaLost / deltaTotalPkts) * 100).toFixed(1)) : null;

        const isHealthy =
          (lossPct === null || lossPct < 1) && (maxRttMs === null || maxRttMs < 110);
        const nextStreak = isHealthy ? prev.stableStreak + 1 : 0;

        statsPrevRef.current = {
          bytesSent: totalSent,
          bytesRecv: totalRecv,
          packetsLost,
          packetsTotal,
          ts: now,
          stableStreak: nextStreak,
        };

        let nextTier = effectiveTierRef.current;
        if (qualityTierRef.current === 'auto') {
          const recommended = computeAdaptiveTier(nextTier, maxRttMs, lossPct, nextStreak);
          if (recommended !== nextTier) {
            nextTier = recommended;
            effectiveTierRef.current = recommended;
            setEffectiveTier(recommended);
            statsPrevRef.current.stableStreak = 0;
          }
        }

        setNetworkStats({
          rttMs: maxRttMs,
          packetLossPct: lossPct,
          sendBitrateKbps,
          recvBitrateKbps,
          totalDataBytes: totalSent + totalRecv,
          effectiveTier: nextTier,
          sampleTimestamp: now,
        });
      })();
    }, 2500);

    return () => window.clearInterval(interval);
  }, [session]);

  const pushToast = useCallback((type: ToastNotice['type'], message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const buildLocalStreamMeta = useCallback((): Record<string, 'camera' | 'screen' | 'movie'> => {
    const meta: Record<string, 'camera' | 'screen' | 'movie'> = {};
    if (localStreamRef.current) {
      meta[localStreamRef.current.id] = 'camera';
    }
    if (localScreenStreamRef.current) {
      meta[localScreenStreamRef.current.id] = 'screen';
    }
    if (localMovieStreamRef.current) {
      meta[localMovieStreamRef.current.id] = 'movie';
    }
    return meta;
  }, []);

  const publishRemoteMedia = useCallback((peerId: string, entry: PeerEntry) => {
    const camTracks = entry.cameraStream.getTracks().filter((t) => t.readyState !== 'ended');
    const scrTracks = entry.screenStream.getTracks().filter((t) => t.readyState !== 'ended');
    const movTracks = entry.movieStream.getTracks().filter((t) => t.readyState !== 'ended');

    const camSig = camTracks.map((t) => t.id).sort().join(',');
    const scrSig = scrTracks.map((t) => t.id).sort().join(',');
    const movSig = movTracks.map((t) => t.id).sort().join(',');

    // Skip state churn if track IDs didn't actually change (prevents HTML5 <video> decoder resets!)
    if (
      camSig === entry.lastPublishedCamSig &&
      scrSig === entry.lastPublishedScrSig &&
      movSig === entry.lastPublishedMovSig
    ) {
      return;
    }

    const camChanged = camSig !== entry.lastPublishedCamSig;
    const scrChanged = scrSig !== entry.lastPublishedScrSig;
    const movChanged = movSig !== entry.lastPublishedMovSig;

    entry.lastPublishedCamSig = camSig;
    entry.lastPublishedScrSig = scrSig;
    entry.lastPublishedMovSig = movSig;

    setRemoteStreams((prev) => {
      const existing = prev[peerId] || {
        cameraStream: null,
        screenStream: null,
        movieStream: null,
      };
      return {
        ...prev,
        [peerId]: {
          cameraStream: camChanged
            ? camTracks.length > 0
              ? new MediaStream(camTracks)
              : null
            : existing.cameraStream,
          screenStream: scrChanged
            ? scrTracks.length > 0
              ? new MediaStream(scrTracks)
              : null
            : existing.screenStream,
          movieStream: movChanged
            ? movTracks.length > 0
              ? new MediaStream(movTracks)
              : null
            : existing.movieStream,
        },
      };
    });
  }, []);

  const cleanupPeer = useCallback((peerId: string) => {
    const entry = peersRef.current.get(peerId);
    if (entry) {
      if (entry.iceRecoverTimer) {
        window.clearTimeout(entry.iceRecoverTimer);
        entry.iceRecoverTimer = null;
      }
      try {
        entry.pc.onnegotiationneeded = null;
        entry.pc.onicecandidate = null;
        entry.pc.ontrack = null;
        entry.pc.onconnectionstatechange = null;
        entry.pc.oniceconnectionstatechange = null;
        entry.pc.close();
      } catch {
        // noop
      }
      peersRef.current.delete(peerId);
    }
    setRemoteStreams((prev) => {
      if (!(peerId in prev)) return prev;
      const copy = { ...prev };
      delete copy[peerId];
      return copy;
    });
    setPeerStates((prev) => {
      if (!(peerId in prev)) return prev;
      const copy = { ...prev };
      delete copy[peerId];
      return copy;
    });
  }, []);

  const cleanupAllMedia = useCallback(() => {
    for (const peerId of Array.from(peersRef.current.keys())) {
      cleanupPeer(peerId);
    }
    stopStreamTracks(localMovieStreamRef.current);
    localMovieStreamRef.current = null;
    stopStreamTracks(localScreenStreamRef.current);
    localScreenStreamRef.current = null;
    setLocalScreenStream(null);
    stopStreamTracks(localStreamRef.current);
    localStreamRef.current = null;
    setLocalStream(null);
    if (livekitRoomRef.current) {
      void livekitRoomRef.current.disconnect();
      livekitRoomRef.current = null;
    }
    if (socketRef.current) {
      socketRef.current.removeAllListeners();
      socketRef.current.disconnect();
      socketRef.current = null;
      setSocketInstance(null);
    }
  }, [cleanupPeer]);

  const stopScreenShareInternal = useCallback(
    (notifyServer = true) => {
      const stream = localScreenStreamRef.current;
      if (!stream && !localScreenStreamRef.current) return;

      // Remove screen senders from all P2P connections WITHOUT touching mic/cam senders
      for (const [peerId, entry] of peersRef.current.entries()) {
        if (entry.screenSenders.length > 0) {
          for (const sender of entry.screenSenders) {
            try {
              entry.pc.removeTrack(sender);
            } catch {
              // Sender may already be removed
            }
          }
          entry.screenSenders = [];
          void peerId;
        }
      }

      stopStreamTracks(stream);
      localScreenStreamRef.current = null;
      setLocalScreenStream(null);
      setIsScreenSharing(false);
      setScreenHasAudio(false);

      if (session?.mediaMode === 'livekit' && livekitRoomRef.current) {
        void livekitRoomRef.current.localParticipant.setScreenShareEnabled(false);
      }

      if (notifyServer && socketRef.current?.connected) {
        socketRef.current.emit('screen-share:stop');
        socketRef.current.emit('webrtc:stream-meta', {
          streamMeta: buildLocalStreamMeta(),
        });
      }
    },
    [buildLocalStreamMeta, session?.mediaMode]
  );

  // Create/get RTCPeerConnection for a remote peer (used in WebRTC P2P mode)
  const ensurePeerConnection = useCallback(
    (peerId: string): PeerEntry | null => {
      if (!session || session.mediaMode !== 'webrtc') return null;

      const existing = peersRef.current.get(peerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection({
        iceServers: session.iceServers.length > 0
          ? session.iceServers
          : [{ urls: 'stun:stun.l.google.com:19302' }],
        iceCandidatePoolSize: 4,
      });

      const polite = session.participantId.localeCompare(peerId) > 0;
      const entry: PeerEntry = {
        pc,
        makingOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        polite,
        iceQueue: [],
        streamMeta: {},
        cameraStream: new MediaStream(),
        screenStream: new MediaStream(),
        movieStream: new MediaStream(),
        screenSenders: [],
        movieSenders: [],
        cameraSenders: [],
        lastPublishedCamSig: '',
        lastPublishedScrSig: '',
        lastPublishedMovSig: '',
        iceRecoverTimer: null,
        lastIceRestartAt: 0,
      };
      peersRef.current.set(peerId, entry);

      // Attach local camera + mic tracks
      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getTracks()) {
          const sender = pc.addTrack(track, localStreamRef.current);
          entry.cameraSenders.push(sender);
        }
      }

      // Attach active screen share tracks (with system audio if captured)
      if (localScreenStreamRef.current) {
        for (const track of localScreenStreamRef.current.getTracks()) {
          const sender = pc.addTrack(track, localScreenStreamRef.current);
          entry.screenSenders.push(sender);
        }
      }

      // Attach active host movie stream tracks (for late-joining viewers!)
      if (localMovieStreamRef.current) {
        for (const track of localMovieStreamRef.current.getTracks()) {
          if (track.readyState !== 'ended') {
            const sender = pc.addTrack(track, localMovieStreamRef.current);
            entry.movieSenders.push(sender);
          }
        }
      }
      applyPeerEncodings(entry);

      pc.onnegotiationneeded = async () => {
        if (!socketRef.current?.connected) return;
        try {
          entry.makingOffer = true;
          const offer = await pc.createOffer();
          const profile = QUALITY_PROFILES[effectiveTierRef.current];
          const hasMediaAudio = Boolean(
            localScreenStreamRef.current?.getAudioTracks().length ||
              localMovieStreamRef.current?.getAudioTracks().length
          );
          const tunedSdp = offer.sdp
            ? tuneSdpForQuality(offer.sdp, {
                maxAudioBitrate: hasMediaAudio
                  ? profile.screenAudio.maxBitrate
                  : profile.micAudio.maxBitrate,
                enableStereo: hasMediaAudio,
              })
            : offer.sdp;
          await pc.setLocalDescription({ type: offer.type, sdp: tunedSdp });
          if (pc.localDescription) {
            socketRef.current.emit('webrtc:offer', {
              to: peerId,
              sdp: pc.localDescription,
              streamMeta: buildLocalStreamMeta(),
            });
          }
          applyPeerEncodings(entry);
        } catch (err) {
          console.error('[webrtc] Negotiation error:', err);
        } finally {
          entry.makingOffer = false;
        }
      };

      pc.onicecandidate = (event) => {
        if (event.candidate && socketRef.current?.connected) {
          socketRef.current.emit('webrtc:ice-candidate', {
            to: peerId,
            candidate: event.candidate.toJSON(),
          });
        }
      };

      pc.ontrack = (event) => {
        const track = event.track;
        const incomingStream = event.streams[0];
        const streamId = incomingStream?.id;

        // Classify track accurately using explicit signaling streamMeta ('camera' | 'screen' | 'movie')
        const kind: 'camera' | 'screen' | 'movie' =
          (streamId && entry.streamMeta[streamId]) ||
          (incomingStream && entry.screenStream.id === incomingStream.id
            ? 'screen'
            : incomingStream && entry.movieStream.id === incomingStream.id
            ? 'movie'
            : 'camera');

        const targetStream =
          kind === 'movie'
            ? entry.movieStream
            : kind === 'screen'
            ? entry.screenStream
            : entry.cameraStream;
        const otherStreams = [entry.cameraStream, entry.screenStream, entry.movieStream].filter(
          (s) => s !== targetStream
        );

        // If previously misplaced before streamMeta arrived, move it
        for (const otherStream of otherStreams) {
          if (otherStream.getTracks().some((t) => t.id === track.id)) {
            otherStream.removeTrack(track);
          }
        }
        if (!targetStream.getTracks().some((t) => t.id === track.id)) {
          targetStream.addTrack(track);
        }

        // Clean up UI immediately when a remote track ends (e.g. screen share stopped)
        if (kind === 'movie' && track.kind === 'audio') {
          console.log('[PrivateRoom:ViewerAudio] Remote movie audio track received', {
            peerId,
            trackId: track.id,
            readyState: track.readyState,
            enabled: track.enabled,
            muted: track.muted,
            streamId,
            subscribed: true,
          });
        }
        track.onended = () => {
          targetStream.removeTrack(track);
          publishRemoteMedia(peerId, entry);
        };
        track.onmute = () => {
          publishRemoteMedia(peerId, entry);
        };
        track.onunmute = () => {
          publishRemoteMedia(peerId, entry);
        };

        publishRemoteMedia(peerId, entry);
      };

      const triggerIceRecovery = () => {
        const now = Date.now();
        if (now - entry.lastIceRestartAt < 6000) return;
        entry.lastIceRestartAt = now;
        try {
          pc.restartIce();
        } catch {
          // noop
        }
      };

      pc.onconnectionstatechange = () => {
        const state = pc.connectionState;
        setPeerStates((prev) => ({ ...prev, [peerId]: state }));
        if (state === 'connected') {
          if (entry.iceRecoverTimer) {
            window.clearTimeout(entry.iceRecoverTimer);
            entry.iceRecoverTimer = null;
          }
        } else if (state === 'failed') {
          triggerIceRecovery();
        } else if (state === 'disconnected' && !entry.iceRecoverTimer) {
          // Wait 4s before ICE restart so transient blips self-heal without disruption
          entry.iceRecoverTimer = window.setTimeout(() => {
            entry.iceRecoverTimer = null;
            if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
              triggerIceRecovery();
            }
          }, 4000);
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          if (entry.iceRecoverTimer) {
            window.clearTimeout(entry.iceRecoverTimer);
            entry.iceRecoverTimer = null;
          }
        } else if (pc.iceConnectionState === 'failed') {
          triggerIceRecovery();
        }
      };

      return entry;
    },
    [applyPeerEncodings, buildLocalStreamMeta, publishRemoteMedia, session]
  );

  // Sync tracks cleanly when a streamMeta map arrives after ontrack
  const applyStreamMeta = useCallback(
    (peerId: string, meta: Record<string, 'camera' | 'screen'>) => {
      const entry = peersRef.current.get(peerId);
      if (!entry) return;
      entry.streamMeta = { ...entry.streamMeta, ...meta };

      // Re-verify any already-received tracks against their remote stream IDs
      for (const receiver of entry.pc.getReceivers()) {
        const track = receiver.track;
        if (!track || track.readyState === 'ended') continue;
        // Find matching transceiver streams via stored meta? If only camera vs screen exists,
        // update UI immediately.
        if (entry.screenStream.getTracks().some((t) => t.id === track.id)) {
          continue;
        }
      }
      publishRemoteMedia(peerId, entry);
    },
    [publishRemoteMedia]
  );

  // Main initialization effect
  useEffect(() => {
    if (!session) return;
    closingRef.current = false;
    let cancelled = false;

    const acquireLocalMedia = async (): Promise<MediaStream | null> => {
      if (isInsecureRemoteOrigin()) {
        setMediaError(
          'Browser blocked camera/mic because this site is opened over plain HTTP. Use HTTPS (or localhost) for real-time audio, video, and screen sharing on Android & desktop.'
        );
        setMicEnabled(false);
        setCamEnabled(false);
        micEnabledRef.current = false;
        camEnabledRef.current = false;
        return null;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setMediaError('Camera and microphone APIs are not supported in this browser.');
        setMicEnabled(false);
        setCamEnabled(false);
        micEnabledRef.current = false;
        camEnabledRef.current = false;
        return null;
      }

      // 1. Try HD video + audio
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: 'user',
          },
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        setMediaError(null);
        setMicEnabled(true);
        setCamEnabled(true);
        micEnabledRef.current = true;
        camEnabledRef.current = true;
        return stream;
      } catch {
        // 1b. Retry with default constraints (some Windows webcams reject ideal 720p/facingMode)
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: true,
          });
          setMediaError(null);
          setMicEnabled(true);
          setCamEnabled(true);
          micEnabledRef.current = true;
          camEnabledRef.current = true;
          return stream;
        } catch {
          // 2. Fallback: audio only
          try {
            const audioStream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
            });
            setCamEnabled(false);
            camEnabledRef.current = false;
            setMicEnabled(true);
            micEnabledRef.current = true;
            setMediaError('Camera unavailable or permission denied. Joined with microphone only.');
            return audioStream;
          } catch {
            // 3. Fallback: video only
            try {
              const videoStream = await navigator.mediaDevices.getUserMedia({
                video: true,
              });
              setMicEnabled(false);
              micEnabledRef.current = false;
              setCamEnabled(true);
              camEnabledRef.current = true;
              setMediaError('Microphone unavailable or permission denied. Joined with camera only.');
              return videoStream;
            } catch {
              // 4. Joined in view-only mode
              setMicEnabled(false);
              setCamEnabled(false);
              micEnabledRef.current = false;
              camEnabledRef.current = false;
              setMediaError(
                'Camera and microphone permissions were denied or no devices were found. You can still watch and listen.'
              );
              return null;
            }
          }
        }
      }
    };

    const connectLiveKit = async (
      stream: MediaStream | null,
      socket: Socket
    ) => {
      if (!session.livekitUrl || !session.livekitToken) return;

      const lkRoom = new LiveKitRoom({
        // Keep adaptiveStream/dynacast off so single-layer movie video never pauses or freezes for viewers
        adaptiveStream: false,
        dynacast: false,
      });
      livekitRoomRef.current = lkRoom;

      const syncRemoteParticipant = (rp: LiveKitRemoteParticipant) => {
        const camStream = new MediaStream();
        const scrStream = new MediaStream();
        const movStream = new MediaStream();
        rp.trackPublications.forEach((pub) => {
          const track = pub.track;
          if (!track || track.mediaStreamTrack?.readyState === 'ended') return;
          if (pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio) {
            // Keep both movie video & audio receivers on a matched 150ms buffer to absorb Wi-Fi jitter cleanly while locking A/V sync
            const rcv = track.receiver as (RTCRtpReceiver & { jitterBufferTarget?: number | null }) | undefined;
            if (rcv && 'jitterBufferTarget' in rcv) {
              try {
                rcv.jitterBufferTarget = 150;
              } catch {
                // Browser may ignore optional jitterBufferTarget
              }
            }
            scrStream.addTrack(track.mediaStreamTrack);
            movStream.addTrack(track.mediaStreamTrack);
            if (pub.source === Track.Source.ScreenShareAudio) {
              console.log('[PrivateRoom:ViewerAudio] LiveKit remote movie audio track subscribed', {
                participant: rp.identity,
                publicationSid: pub.trackSid,
                readyState: track.mediaStreamTrack.readyState,
                enabled: track.mediaStreamTrack.enabled,
                muted: track.mediaStreamTrack.muted,
                subscribed: pub.isSubscribed,
              });
            }
          } else {
            camStream.addTrack(track.mediaStreamTrack);
          }
        });
        setRemoteStreams((prev) => ({
          ...prev,
          [rp.identity]: {
            cameraStream: camStream.getTracks().length > 0 ? camStream : null,
            screenStream: scrStream.getTracks().length > 0 ? scrStream : null,
            movieStream: movStream.getTracks().length > 0 ? movStream : null,
          },
        }));

        // Backfill LiveKit participant into room list if Socket.IO hasn't delivered participant:joined yet
        setParticipants((prev) => {
          if (prev.some((p) => p.id === rp.identity)) return prev;
          let metaIsHost = false;
          try {
            metaIsHost = Boolean(rp.metadata && JSON.parse(rp.metadata)?.isHost);
          } catch {
            // ignore metadata parse error
          }
          return [
            ...prev,
            {
              id: rp.identity,
              displayName: rp.name || 'Participant',
              isHost: metaIsHost,
              joinedAt: Date.now(),
              micEnabled: true,
              camEnabled: camStream.getVideoTracks().length > 0,
              isScreenSharing: scrStream.getVideoTracks().length > 0,
              screenHasAudio: scrStream.getAudioTracks().length > 0,
              connected: true,
            },
          ];
        });
      };

      lkRoom.on(
        RoomEvent.TrackPublished,
        (pub: RemoteTrackPublication, rp: LiveKitRemoteParticipant) => {
          try {
            if (!pub.isSubscribed) pub.setSubscribed(true);
          } catch {
            // noop
          }
          syncRemoteParticipant(rp);
        }
      );
      lkRoom.on(
        RoomEvent.TrackSubscribed,
        (_track: RemoteTrack, _pub: RemoteTrackPublication, rp: LiveKitRemoteParticipant) => {
          syncRemoteParticipant(rp);
        }
      );
      lkRoom.on(
        RoomEvent.TrackUnsubscribed,
        (_track: RemoteTrack, _pub: RemoteTrackPublication, rp: LiveKitRemoteParticipant) => {
          syncRemoteParticipant(rp);
        }
      );
      lkRoom.on(RoomEvent.TrackUnmuted, (_pub, rp) => {
        if (rp instanceof Object && 'trackPublications' in rp) {
          syncRemoteParticipant(rp as LiveKitRemoteParticipant);
        }
      });
      lkRoom.on(RoomEvent.ParticipantConnected, (rp: LiveKitRemoteParticipant) => {
        rp.trackPublications.forEach((pub) => {
          try {
            if (!pub.isSubscribed) pub.setSubscribed(true);
          } catch {
            // noop
          }
        });
        syncRemoteParticipant(rp);
      });
      lkRoom.on(RoomEvent.ParticipantDisconnected, (rp: LiveKitRemoteParticipant) => {
        setRemoteStreams((prev) => {
          const copy = { ...prev };
          delete copy[rp.identity];
          return copy;
        });
      });
      lkRoom.on(RoomEvent.Reconnected, () => {
        lkRoom.remoteParticipants.forEach((rp) => {
          rp.trackPublications.forEach((pub) => {
            try {
              if (!pub.isSubscribed) pub.setSubscribed(true);
            } catch {
              // noop
            }
          });
          syncRemoteParticipant(rp);
        });
        // Re-publish movie stream cleanly if host had a movie active before reconnect
        if (localMovieStreamRef.current) {
          void publishMovieToLiveKit(lkRoom, localMovieStreamRef.current);
        }
      });

      await lkRoom.connect(session.livekitUrl, session.livekitToken, {
        autoSubscribe: true,
      });

      // Attempt audio unlock right away (ignored quietly if autoplay requires a tap)
      void lkRoom.startAudio().catch(() => {});

      if (stream) {
        const audioTrack = stream.getAudioTracks()[0];
        const videoTrack = stream.getVideoTracks()[0];
        if (audioTrack) {
          await lkRoom.localParticipant.publishTrack(audioTrack, {
            source: Track.Source.Microphone,
          });
        }
        if (videoTrack) {
          await lkRoom.localParticipant.publishTrack(videoTrack, {
            source: Track.Source.Camera,
            simulcast: false,
            // Keep webcam light so CPU & upload bandwidth stay dedicated to smooth movie streaming
            videoEncoding: {
              maxBitrate: 300_000,
              maxFramerate: 15,
            },
          });
        }
      }

      // If the host already picked a movie while LiveKit was connecting, publish it immediately!
      if (localMovieStreamRef.current) {
        await publishMovieToLiveKit(lkRoom, localMovieStreamRef.current);
      }

      lkRoom.remoteParticipants.forEach((rp) => {
        rp.trackPublications.forEach((pub) => {
          try {
            if (!pub.isSubscribed) pub.setSubscribed(true);
          } catch {
            // noop
          }
        });
        syncRemoteParticipant(rp);
      });
      void socket;
    };

    const boot = async () => {
      // Connect Socket.IO signaling and attach all handlers IMMEDIATELY
      // so no events (connect, room:state, participant:joined) are missed
      // while waiting for camera/microphone permission prompts.
      const socket = io(SERVER_URL || undefined, {
        auth: { token: session.sessionToken },
        transports: ['websocket', 'polling'],
        reconnection: true,
        // Keep reconnecting reliably throughout a 5-hour movie without giving up
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        randomizationFactor: 0.3,
      });
      socketRef.current = socket;
      setSocketInstance(socket);

      const syncServerClock = () => {
        const t0 = Date.now();
        socket.emit('watch-party:ping', (res: { serverTime?: number }) => {
          if (typeof res?.serverTime === 'number') {
            const rtt = Date.now() - t0;
            const estimatedServerNow = res.serverTime + rtt / 2;
            setClockOffsetMs(estimatedServerNow - Date.now());
          }
        });
      };

      let clockTimer: number | null = null;

      socket.on('connect', () => {
        setConnectionStatus('connected');
        syncServerClock();
        if (clockTimer) window.clearInterval(clockTimer);
        clockTimer = window.setInterval(syncServerClock, 20_000);
        // Sync actual local media & stream meta to room on every reconnect
        socket.emit('media:state', {
          micEnabled: micEnabledRef.current,
          camEnabled: camEnabledRef.current,
        });
        socket.emit('webrtc:stream-meta', {
          streamMeta: buildLocalStreamMeta(),
        });
      });

      socket.on('disconnect', () => {
        if (!closingRef.current) {
          setConnectionStatus('reconnecting');
        }
      });

      socket.io.on('reconnect_attempt', () => {
        if (!closingRef.current) {
          setConnectionStatus('reconnecting');
        }
      });

      socket.io.on('reconnect_failed', () => {
        if (!closingRef.current) {
          setConnectionStatus('disconnected');
        }
      });

      socket.on('connect_error', (err) => {
        if (err.message === 'ROOM_CLOSED' || err.message === 'SESSION_INVALID') {
          closingRef.current = true;
          cleanupAllMedia();
          onClosedRef.current('expired', session.roomName);
        } else if (err.message === 'PARTICIPANT_REMOVED') {
          closingRef.current = true;
          cleanupAllMedia();
          onClosedRef.current('removed', session.roomName);
        } else {
          setConnectionStatus('reconnecting');
        }
      });

      socket.on(
        'room:state',
        (payload: {
          selfParticipantId: string;
          state: {
            participants: Participant[];
            activeScreenSharerId: string | null;
            watchParty?: WatchPartyState | null;
            locked: boolean;
          };
        }) => {
          setParticipants(payload.state.participants);
          setActiveScreenSharerId(payload.state.activeScreenSharerId);
          setWatchParty(payload.state.watchParty || null);
          setRoomLocked(payload.state.locked);

          if (session.mediaMode === 'webrtc') {
            // Establish peer connections with all already-connected peers
            for (const p of payload.state.participants) {
              if (p.id !== session.participantId && p.connected) {
                ensurePeerConnection(p.id);
              }
            }
          }
        }
      );

      socket.on(
        'participant:joined',
        (payload: { participant: Participant; isReconnect: boolean }) => {
          const joined = payload.participant;
          setParticipants((prev) => {
            const exists = prev.some((p) => p.id === joined.id);
            if (exists) {
              return prev.map((p) => (p.id === joined.id ? joined : p));
            }
            return [...prev, joined];
          });

          if (!payload.isReconnect && joined.id !== session.participantId) {
            pushToast('info', `${joined.displayName} joined the room.`);
          }

          if (session.mediaMode === 'webrtc' && joined.id !== session.participantId) {
            if (payload.isReconnect) {
              cleanupPeer(joined.id);
            }
            ensurePeerConnection(joined.id);
          }
        }
      );

      socket.on('participant:updated', (payload: { participant: Participant }) => {
        const updated = payload.participant;
        setParticipants((prev) =>
          prev.map((p) => (p.id === updated.id ? updated : p))
        );
      });

      socket.on(
        'participant:left',
        (payload: { participantId: string; activeScreenSharerId: string | null }) => {
          setParticipants((prev) => {
            const leaving = prev.find((p) => p.id === payload.participantId);
            if (leaving) {
              pushToast('info', `${leaving.displayName} left the room.`);
            }
            return prev.filter((p) => p.id !== payload.participantId);
          });
          setActiveScreenSharerId(payload.activeScreenSharerId);
          cleanupPeer(payload.participantId);
        }
      );

      socket.on(
        'room:screen-share-started',
        (payload: { participantId: string; displayName: string; hasAudio: boolean }) => {
          setActiveScreenSharerId(payload.participantId);
          if (payload.participantId !== session.participantId) {
            pushToast(
              'info',
              payload.hasAudio
                ? `${payload.displayName} started sharing their screen with audio.`
                : `${payload.displayName} started sharing their screen.`
            );
          }
        }
      );

      socket.on('room:screen-share-stopped', (payload: { participantId: string }) => {
        setActiveScreenSharerId((current) =>
          current === payload.participantId ? null : current
        );
        const entry = peersRef.current.get(payload.participantId);
        if (entry) {
          for (const t of entry.screenStream.getTracks()) {
            entry.screenStream.removeTrack(t);
          }
          publishRemoteMedia(payload.participantId, entry);
        }
      });

      socket.on('room:lock-changed', (payload: { locked: boolean }) => {
        setRoomLocked(payload.locked);
        pushToast(
          'info',
          payload.locked
            ? 'The host locked the room. No new participants can join.'
            : 'The host unlocked the room.'
        );
      });

      socket.on('host:muted-you', () => {
        const audioTrack = localStreamRef.current?.getAudioTracks()[0];
        if (audioTrack) {
          audioTrack.enabled = false;
        }
        micEnabledRef.current = false;
        setMicEnabled(false);
        pushToast('warning', 'The host muted your microphone.');
      });

      socket.on('room:removed', () => {
        closingRef.current = true;
        cleanupAllMedia();
        onClosedRef.current('removed', session.roomName);
      });

      socket.on('room:closed', (payload: { reason?: ClosedReason }) => {
        closingRef.current = true;
        if (clockTimer) window.clearInterval(clockTimer);
        cleanupAllMedia();
        onClosedRef.current(payload?.reason || 'host-closed', session.roomName);
      });

      // --- Watch Party real-time synchronization ---
      socket.on(
        'watch-party:updated',
        (payload: { watchParty: WatchPartyState; serverTime?: number }) => {
          if (typeof payload?.serverTime === 'number') {
            setClockOffsetMs(payload.serverTime - Date.now());
          }
          setWatchParty(payload.watchParty);
        }
      );

      socket.on('watch-party:stopped', () => {
        setWatchParty(null);
        // Clear P2P movie tracks
        for (const [peerId, entry] of peersRef.current.entries()) {
          for (const t of entry.movieStream.getTracks()) {
            entry.movieStream.removeTrack(t);
          }
          publishRemoteMedia(peerId, entry);
        }
        // Clear LiveKit SFU remote movieStream so a 2nd movie never attaches dead 1st-movie tracks!
        setRemoteStreams((prev) => {
          const next: Record<string, RemoteMediaStreams> = {};
          for (const [id, entry] of Object.entries(prev)) {
            next[id] = { ...entry, movieStream: null };
          }
          return next;
        });
      });

      // --- WebRTC signaling handlers ---
      socket.on(
        'webrtc:stream-meta',
        (payload: { from: string; streamMeta: Record<string, 'camera' | 'screen'> }) => {
          applyStreamMeta(payload.from, payload.streamMeta);
        }
      );

      socket.on(
        'webrtc:offer',
        async (payload: {
          from: string;
          sdp: RTCSessionDescriptionInit;
          streamMeta?: Record<string, 'camera' | 'screen'>;
        }) => {
          if (session.mediaMode !== 'webrtc') return;
          const entry = ensurePeerConnection(payload.from);
          if (!entry) return;

          if (payload.streamMeta) {
            entry.streamMeta = { ...entry.streamMeta, ...payload.streamMeta };
          }

          const pc = entry.pc;
          try {
            const readyForOffer =
              !entry.makingOffer &&
              (pc.signalingState === 'stable' || entry.isSettingRemoteAnswerPending);
            const offerCollision = !readyForOffer;

            entry.ignoreOffer = !entry.polite && offerCollision;
            if (entry.ignoreOffer) return;

            await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));

            // Flush queued ICE candidates
            while (entry.iceQueue.length > 0) {
              const cand = entry.iceQueue.shift();
              if (cand) await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
            }

            const answer = await pc.createAnswer();
            const profile = QUALITY_PROFILES[effectiveTierRef.current];
            const hasMediaAudio = Boolean(
              localScreenStreamRef.current?.getAudioTracks().length ||
                localMovieStreamRef.current?.getAudioTracks().length
            );
            const tunedAnswerSdp = answer.sdp
              ? tuneSdpForQuality(answer.sdp, {
                  maxAudioBitrate: hasMediaAudio
                    ? profile.screenAudio.maxBitrate
                    : profile.micAudio.maxBitrate,
                  enableStereo: hasMediaAudio,
                })
              : answer.sdp;
            await pc.setLocalDescription({ type: answer.type, sdp: tunedAnswerSdp });
            if (pc.localDescription && socketRef.current?.connected) {
              socketRef.current.emit('webrtc:answer', {
                to: payload.from,
                sdp: pc.localDescription,
                streamMeta: buildLocalStreamMeta(),
              });
            }
            applyPeerEncodings(entry);
          } catch (err) {
            console.error('[webrtc] Offer handling error:', err);
          }
        }
      );

      socket.on(
        'webrtc:answer',
        async (payload: {
          from: string;
          sdp: RTCSessionDescriptionInit;
          streamMeta?: Record<string, 'camera' | 'screen'>;
        }) => {
          if (session.mediaMode !== 'webrtc') return;
          const entry = peersRef.current.get(payload.from);
          if (!entry) return;

          if (payload.streamMeta) {
            entry.streamMeta = { ...entry.streamMeta, ...payload.streamMeta };
          }

          try {
            entry.isSettingRemoteAnswerPending = true;
            await entry.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
            while (entry.iceQueue.length > 0) {
              const cand = entry.iceQueue.shift();
              if (cand) await entry.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
            }
          } catch (err) {
            console.error('[webrtc] Answer handling error:', err);
          } finally {
            entry.isSettingRemoteAnswerPending = false;
          }
        }
      );

      socket.on(
        'webrtc:ice-candidate',
        async (payload: { from: string; candidate: RTCIceCandidateInit }) => {
          if (session.mediaMode !== 'webrtc') return;
          const entry = ensurePeerConnection(payload.from);
          if (!entry) return;

          try {
            if (entry.pc.remoteDescription) {
              await entry.pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
            } else {
              entry.iceQueue.push(payload.candidate);
            }
          } catch (err) {
            if (!entry.ignoreOffer) {
              console.error('[webrtc] ICE candidate error:', err);
            }
          }
        }
      );

      // Acquire local camera/mic right after listeners are attached
      const stream = await acquireLocalMedia();
      if (cancelled) {
        stopStreamTracks(stream);
        return;
      }

      if (stream) {
        setTrackContentHint(stream.getVideoTracks()[0], 'motion');
        setTrackContentHint(stream.getAudioTracks()[0], 'speech');
      }

      localStreamRef.current = stream;
      setLocalStream(stream);

      // Attach acquired tracks to any peer connections created while user answered permission prompt
      if (stream && session.mediaMode === 'webrtc') {
        for (const entry of peersRef.current.values()) {
          if (entry.cameraSenders.length === 0) {
            for (const track of stream.getTracks()) {
              entry.cameraSenders.push(entry.pc.addTrack(track, stream));
            }
          }
        }
      }

      if (socket.connected) {
        socket.emit('media:state', {
          micEnabled: micEnabledRef.current,
          camEnabled: camEnabledRef.current,
        });
        socket.emit('webrtc:stream-meta', {
          streamMeta: buildLocalStreamMeta(),
        });
      }

      // If LiveKit SFU mode is configured on the server, connect to SFU
      if (session.mediaMode === 'livekit' && session.livekitUrl && session.livekitToken) {
        try {
          await connectLiveKit(stream, socket);
        } catch (err) {
          console.error('[livekit] Failed to connect SFU:', err);
          pushToast('error', 'Failed to connect to media server. Please try rejoining.');
        }
      }
    };

    void boot();

    // Ensure clean leave if tab is closed (including mobile Android pagehide)
    const handleBeforeUnload = () => {
      if (socketRef.current?.connected && !closingRef.current) {
        socketRef.current.emit('room:leave');
      }
      stopStreamTracks(localScreenStreamRef.current);
      stopStreamTracks(localStreamRef.current);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handleBeforeUnload);

    return () => {
      cancelled = true;
      closingRef.current = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handleBeforeUnload);
      cleanupAllMedia();
    };
  }, [
    applyStreamMeta,
    buildLocalStreamMeta,
    cleanupAllMedia,
    cleanupPeer,
    ensurePeerConnection,
    publishRemoteMedia,
    pushToast,
    session,
  ]);

  const toggleMic = useCallback(async () => {
    const stream = localStreamRef.current;
    const existingTrack = stream?.getAudioTracks()[0];

    if (existingTrack && existingTrack.readyState === 'live') {
      const next = !micEnabledRef.current;
      existingTrack.enabled = next;
      micEnabledRef.current = next;
      setMicEnabled(next);
      socketRef.current?.emit('media:state', {
        micEnabled: next,
        camEnabled: camEnabledRef.current,
      });
      return;
    }

    // Try acquiring microphone if previously denied or absent
    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const newTrack = micStream.getAudioTracks()[0];
      if (!newTrack) return;

      const targetStream = stream || new MediaStream();
      targetStream.addTrack(newTrack);
      localStreamRef.current = targetStream;
      setLocalStream(new MediaStream(targetStream.getTracks()));

      for (const entry of peersRef.current.values()) {
        const sender = entry.pc.addTrack(newTrack, targetStream);
        entry.cameraSenders.push(sender);
      }

      if (session?.mediaMode === 'livekit' && livekitRoomRef.current) {
        await livekitRoomRef.current.localParticipant.publishTrack(newTrack, {
          source: Track.Source.Microphone,
        });
      }

      micEnabledRef.current = true;
      setMicEnabled(true);
      setMediaError(null);
      socketRef.current?.emit('media:state', {
        micEnabled: true,
        camEnabled: camEnabledRef.current,
      });
    } catch {
      pushToast('error', 'Could not access microphone. Please check browser permissions.');
    }
  }, [pushToast, session?.mediaMode]);

  const toggleCam = useCallback(async () => {
    const stream = localStreamRef.current;
    const existingTrack = stream?.getVideoTracks()[0];

    if (existingTrack && existingTrack.readyState === 'live') {
      const next = !camEnabledRef.current;
      existingTrack.enabled = next;
      camEnabledRef.current = next;
      setCamEnabled(next);
      socketRef.current?.emit('media:state', {
        micEnabled: micEnabledRef.current,
        camEnabled: next,
      });
      return;
    }

    // Try acquiring camera if previously denied or absent
    let camStream: MediaStream;
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      });
    } catch {
      try {
        camStream = await navigator.mediaDevices.getUserMedia({ video: true });
      } catch {
        pushToast('error', 'Could not access camera. Please check browser permissions.');
        return;
      }
    }

    try {
      const newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) return;

      const targetStream = stream || new MediaStream();
      targetStream.addTrack(newTrack);
      localStreamRef.current = targetStream;
      setLocalStream(new MediaStream(targetStream.getTracks()));

      for (const entry of peersRef.current.values()) {
        const sender = entry.pc.addTrack(newTrack, targetStream);
        entry.cameraSenders.push(sender);
      }

      if (session?.mediaMode === 'livekit' && livekitRoomRef.current) {
        await livekitRoomRef.current.localParticipant.publishTrack(newTrack, {
          source: Track.Source.Camera,
        });
      }

      camEnabledRef.current = true;
      setCamEnabled(true);
      setMediaError(null);
      socketRef.current?.emit('media:state', {
        micEnabled: micEnabledRef.current,
        camEnabled: true,
      });
    } catch {
      pushToast('error', 'Could not enable camera track.');
    }
  }, [pushToast, session?.mediaMode]);

  const toggleSpeaker = useCallback(() => {
    setSpeakerMuted((prev) => {
      const next = !prev;
      pushToast('info', next ? 'Speaker audio muted.' : 'Speaker audio unmuted.');
      return next;
    });
  }, [pushToast]);

  const setQualityTier = useCallback(
    (tier: QualityTier) => {
      setQualityTierState(tier);
      if (tier !== 'auto') {
        effectiveTierRef.current = tier;
        setEffectiveTier(tier);
        pushToast(
          'info',
          `Video quality set to ${QUALITY_PROFILES[tier].label} (${QUALITY_PROFILES[tier].description}).`
        );
      } else {
        pushToast(
          'info',
          'Auto – Adaptive Quality enabled. Bitrate adjusts automatically to network conditions.'
        );
      }
    },
    [pushToast]
  );

  const toggleCamerasPaused = useCallback(() => {
    setCamerasPaused((prev) => {
      const next = !prev;
      const videoTrack = localStreamRef.current?.getVideoTracks()[0];
      if (next && videoTrack && videoTrack.readyState === 'live') {
        videoTrack.enabled = false;
        camEnabledRef.current = false;
        setCamEnabled(false);
        socketRef.current?.emit('media:state', {
          micEnabled: micEnabledRef.current,
          camEnabled: false,
        });
      }
      pushToast(
        'info',
        next
          ? 'Low Data Mode: Participant cameras paused. Movie and voice audio stay active.'
          : 'Participant cameras resumed.'
      );
      return next;
    });
  }, [pushToast]);

  const setWatchPartySource = useCallback(
    (payload: {
      sourceType: 'url' | 'local';
      url?: string;
      title: string;
      fileSize?: number;
      durationSec?: number;
    }) => {
      socketRef.current?.emit(
        'watch-party:set-source',
        payload,
        (res: { ok: boolean; error?: string }) => {
          if (!res?.ok) {
            pushToast('error', res?.error || 'Could not load Watch Party video.');
          }
        }
      );
    },
    [pushToast]
  );

  const controlWatchParty = useCallback(
    (payload: {
      action: 'play' | 'pause' | 'seek' | 'rate' | 'heartbeat';
      currentTime: number;
      durationSec?: number;
      playbackRate: number;
      isPlaying: boolean;
    }) => {
      socketRef.current?.emit('watch-party:control', payload);
    },
    []
  );

  const publishMovieToLiveKit = useCallback(
    async (lkRoom: LiveKitRoom, stream: MediaStream) => {
      // Serialize ALL movie publish/unpublish calls so rapid onLoadedMetadata/onPlay/onPlaying/seek
      // events can never race LiveKit with duplicate ScreenShare track publications!
      const run = async () => {
        if (lkRoom.state !== ConnectionState.Connected) {
          console.info('[PrivateRoom:HostAudio] LiveKit not connected yet; queued movie stream for auto-publish');
          return;
        }
        const lp = lkRoom.localParticipant;
        const profile = QUALITY_PROFILES[effectiveTierRef.current];
        const videoTrack = stream.getVideoTracks().find((t) => t.readyState === 'live');
        const audioTrack = stream.getAudioTracks().find((t) => t.readyState === 'live');

        const publishWithRetry = async (
          label: string,
          source: Track.Source,
          track: MediaStreamTrack,
          options: Record<string, unknown>,
          fallbackOptions?: Record<string, unknown>
        ) => {
          const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
          for (let attempt = 1; attempt <= 2; attempt += 1) {
            if (track.readyState !== 'live' || lkRoom.state !== ConnectionState.Connected) {
              return null;
            }
            const existingPub = lp.getTrackPublication(source);
            const existingTrack = existingPub?.track?.mediaStreamTrack;
            if (existingTrack?.id === track.id && existingTrack.readyState === 'live') {
              return existingPub;
            }
            if (existingPub?.track) {
              await lp.unpublishTrack(existingPub.track, false).catch(() => {});
              await wait(120);
            }
            try {
              return await lp.publishTrack(track, options as never);
            } catch (err) {
              console.warn(`[livekit] ${label} publish attempt ${attempt} failed:`, err);
              if (fallbackOptions && attempt === 1) {
                try {
                  return await lp.publishTrack(track, fallbackOptions as never);
                } catch (fbErr) {
                  console.warn(`[livekit] ${label} fallback publish failed:`, fbErr);
                }
              }
              if (attempt === 2) throw err;
              await wait(350);
            }
          }
          return null;
        };

        if (videoTrack) {
          if (!videoTrack.enabled) videoTrack.enabled = true;
          setTrackContentHint(videoTrack, 'motion');
          const targetH = profile.capture.height;
          const srcH = videoTrack.getSettings?.().height || 0;
          const downscale = srcH > targetH ? Math.max(1, Number((srcH / targetH).toFixed(2))) : 1;

          const vPub = await publishWithRetry(
            'movie-video',
            Track.Source.ScreenShare,
            videoTrack,
            {
              source: Track.Source.ScreenShare,
              name: 'movie-video',
              simulcast: false,
              videoCodec: 'vp8',
              degradationPreference: 'balanced',
              videoEncoding: {
                maxBitrate: profile.screenVideo.maxBitrate,
                maxFramerate: 24,
              },
            },
            {
              source: Track.Source.ScreenShare,
              name: 'movie-video',
              simulcast: false,
              videoEncoding: {
                maxBitrate: profile.screenVideo.maxBitrate,
                maxFramerate: 24,
              },
            }
          );
          if (downscale > 1 && vPub?.track?.sender) {
            try {
              const params = vPub.track.sender.getParameters();
              if (params.encodings && params.encodings[0]) {
                params.encodings[0].scaleResolutionDownBy = downscale;
                params.degradationPreference = 'balanced';
                await vPub.track.sender.setParameters(params);
              }
            } catch {
              // Ignore if browser ignores optional scaleResolutionDownBy
            }
          }
          if (vPub) {
            console.log('[PrivateRoom:HostAudio] LiveKit movie video published (VP8 smooth)', {
              publicationSid: vPub.trackSid,
              source: vPub.source,
              maxBitrate: profile.screenVideo.maxBitrate,
              srcHeight: srcH || 'unknown',
              targetHeight: targetH,
              scaleResolutionDownBy: downscale,
            });
          }
        }

        if (audioTrack) {
          if (!audioTrack.enabled) audioTrack.enabled = true;
          setTrackContentHint(audioTrack, 'music');
          const aPub = await publishWithRetry(
            'movie-audio',
            Track.Source.ScreenShareAudio,
            audioTrack,
            {
              source: Track.Source.ScreenShareAudio,
              name: 'movie-audio',
              dtx: false, // Keep quiet movie dialogue & ambient audio uninterrupted
              audioPreset: { maxBitrate: profile.screenAudio.maxBitrate },
            },
            {
              source: Track.Source.ScreenShareAudio,
              name: 'movie-audio',
            }
          );
          if (aPub) {
            console.log('[PrivateRoom:HostAudio] LiveKit movie audio track published', {
              published: true,
              publicationSid: aPub.trackSid,
              trackId: audioTrack.id,
              readyState: audioTrack.readyState,
              enabled: audioTrack.enabled,
            });
          }
        } else {
          console.warn('[PrivateRoom:HostAudio] No live movie audio track found to publish in LiveKit mode');
        }
      };

      const next = moviePublishQueueRef.current.then(run, run);
      moviePublishQueueRef.current = next.catch(() => {});
      return next;
    },
    []
  );

  const unlockRemoteAudio = useCallback(() => {
    if (livekitRoomRef.current) {
      void livekitRoomRef.current.startAudio().catch(() => {});
    }
  }, []);

  const stopMovieStream = useCallback(() => {
    const prevStream = localMovieStreamRef.current;
    for (const entry of peersRef.current.values()) {
      if (entry.movieSenders.length > 0) {
        for (const sender of entry.movieSenders) {
          try {
            entry.pc.removeTrack(sender);
          } catch {
            // noop
          }
        }
        entry.movieSenders = [];
      }
    }
    if (livekitRoomRef.current) {
      const lkRoom = livekitRoomRef.current;
      const unpublishRun = async () => {
        const lp = lkRoom.localParticipant;
        const oldVideoPub = lp.getTrackPublication(Track.Source.ScreenShare);
        const oldAudioPub = lp.getTrackPublication(Track.Source.ScreenShareAudio);
        if (oldVideoPub?.track) {
          await lp.unpublishTrack(oldVideoPub.track, false).catch(() => {});
        }
        if (oldAudioPub?.track) {
          await lp.unpublishTrack(oldAudioPub.track, false).catch(() => {});
        }
      };
      const next = moviePublishQueueRef.current.then(unpublishRun, unpublishRun);
      moviePublishQueueRef.current = next.catch(() => {});
    }
    if (prevStream) {
      stopStreamTracks(prevStream);
      localMovieStreamRef.current = null;
    }
    if (socketRef.current?.connected) {
      socketRef.current.emit('webrtc:stream-meta', {
        streamMeta: buildLocalStreamMeta(),
      });
    }
  }, [buildLocalStreamMeta]);

  const publishMovieStream = useCallback(
    async (stream: MediaStream) => {
      if (!session) return;

      // Replace any previous movie senders cleanly WITHOUT touching mic/camera senders or shared live audio tracks!
      const prevStream = localMovieStreamRef.current;
      if (prevStream && prevStream.id !== stream.id) {
        const nextTrackIds = new Set(stream.getTracks().map((t) => t.id));
        for (const entry of peersRef.current.values()) {
          for (const sender of entry.movieSenders) {
            try {
              entry.pc.removeTrack(sender);
            } catch {
              // noop
            }
          }
          entry.movieSenders = [];
        }
        for (const oldTrack of prevStream.getTracks()) {
          if (!nextTrackIds.has(oldTrack.id)) {
            try {
              oldTrack.stop();
            } catch {
              // noop
            }
          }
        }
      }

      localMovieStreamRef.current = stream;

      const videoTrack = stream.getVideoTracks()[0];
      const audioTracks = stream.getAudioTracks();
      const audioTrack = audioTracks[0];

      // Explicitly ensure captured movie audio track is enabled before publishing
      for (const aTrack of audioTracks) {
        if (!aTrack.enabled) aTrack.enabled = true;
      }

      setTrackContentHint(videoTrack, 'motion');
      setTrackContentHint(audioTrack, 'music');

      console.log('[PrivateRoom:HostAudio] Preparing movie audio track for publish', {
        mediaMode: session.mediaMode,
        movieAudioTrackCount: audioTracks.length,
        audioTrackId: audioTrack?.id || null,
        audioReadyState: audioTrack?.readyState || 'none',
        audioEnabled: audioTrack?.enabled ?? false,
        audioMuted: audioTrack?.muted ?? null,
        streamId: stream.id,
      });

      if (session.mediaMode === 'webrtc') {
        // Tell all peers this MediaStream ID carries 'movie' (separate from mic/cam/screen!)
        const meta = buildLocalStreamMeta();
        socketRef.current?.emit('webrtc:stream-meta', { streamMeta: meta });

        for (const [peerId, entry] of peersRef.current.entries()) {
          const existingIds = new Set(entry.movieSenders.map((s) => s.track?.id));
          for (const track of stream.getTracks()) {
            if (track.readyState !== 'ended' && !existingIds.has(track.id)) {
              const sender = entry.pc.addTrack(track, stream);
              entry.movieSenders.push(sender);
              if (track.kind === 'audio') {
                console.log('[PrivateRoom:HostAudio] Movie audio track published to WebRTC peer', {
                  peerId,
                  trackId: track.id,
                  readyState: track.readyState,
                  enabled: track.enabled,
                  published: true,
                });
              }
            }
          }
          applyPeerEncodings(entry);
        }
      } else if (session.mediaMode === 'livekit') {
        const lkRoom = livekitRoomRef.current;
        if (!lkRoom || lkRoom.state !== ConnectionState.Connected) {
          pushToast('info', 'Connecting to media server — movie stream will start automatically.');
          return;
        }
        try {
          await publishMovieToLiveKit(lkRoom, stream);
        } catch (err) {
          console.error('[livekit] Failed to publish movie stream:', err);
          const reason = err instanceof Error && err.message ? ` (${err.message})` : '';
          pushToast(
            'error',
            `Could not publish movie stream to participants${reason}. Try switching quality or rejoining.`
          );
        }
      }
    },
    [applyPeerEncodings, buildLocalStreamMeta, publishMovieToLiveKit, pushToast, session]
  );

  const stopWatchParty = useCallback(() => {
    stopMovieStream();
    socketRef.current?.emit('watch-party:stop', (res: { ok: boolean; error?: string }) => {
      if (!res?.ok) {
        pushToast('error', res?.error || 'Could not stop Watch Party.');
      }
    });
  }, [pushToast, stopMovieStream]);

  const reportSyncStatus = useCallback((status: SyncStatus, driftMs: number) => {
    socketRef.current?.emit('watch-party:sync-status', { status, driftMs });
  }, []);

  const startScreenShare = useCallback(async () => {
    if (!session) return;

    const support = getScreenShareSupport();
    if (!support.supported) {
      pushToast('error', support.systemAudioHint);
      return;
    }

    if (activeScreenSharerId && activeScreenSharerId !== session.participantId) {
      const sharer = participants.find((p) => p.id === activeScreenSharerId);
      pushToast(
        'warning',
        `${sharer?.displayName || 'Another participant'} is currently sharing their screen.`
      );
      return;
    }

    if (localScreenStreamRef.current) {
      stopScreenShareInternal(true);
      return;
    }

    const describeScreenError = (err: unknown): { type: 'info' | 'error'; message: string } => {
      const domErr = err as DOMException | Error | undefined;
      const name = domErr?.name || '';
      const rawMsg = domErr?.message || '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        if (/permission denied by system/i.test(rawMsg)) {
          return {
            type: 'error',
            message:
              'Screen recording permission is blocked by your OS settings. Enable screen capture for your browser and try again.',
          };
        }
        return {
          type: 'info',
          message: 'Screen sharing permission was cancelled or denied.',
        };
      }
      if (name === 'NotSupportedError' || name === 'NotFoundError' || name === 'InvalidStateError') {
        return {
          type: 'error',
          message:
            `Screen capture is not supported inside this browser view (${name}). Open ${window.location.origin} in Google Chrome or Microsoft Edge to share your screen with system audio.`,
        };
      }
      return {
        type: 'error',
        message:
          `Unable to start screen sharing${name ? ` (${name})` : ''}. If you are using an embedded preview pane, open this link in Chrome or Edge.`,
      };
    };

    const captureProfile = QUALITY_PROFILES[effectiveTierRef.current].capture;
    let screenStream: MediaStream;
    try {
      // Movie-optimized screen capture (24-30 FPS target) + clean stereo system/tab audio
      screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: captureProfile.width, max: captureProfile.width },
          height: { ideal: captureProfile.height, max: captureProfile.height },
          frameRate: { ideal: Math.min(24, captureProfile.frameRate), max: captureProfile.frameRate },
        },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          sampleRate: 48000,
          channelCount: 2,
        },
      });
    } catch (err) {
      const name = (err as DOMException)?.name || '';
      // Only retry simpler constraints if the browser objected to constraint format
      if (name === 'TypeError' || name === 'OverconstrainedError') {
        try {
          screenStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: true,
          });
        } catch (retryErr) {
          const retryName = (retryErr as DOMException)?.name || '';
          if (retryName === 'TypeError' || retryName === 'OverconstrainedError') {
            try {
              screenStream = await navigator.mediaDevices.getDisplayMedia({
                video: true,
                audio: false,
              });
            } catch (finalErr) {
              console.warn('[screen-share] Final fallback failed:', finalErr);
              const desc = describeScreenError(finalErr);
              pushToast(desc.type, desc.message);
              return;
            }
          } else {
            console.warn('[screen-share] Retry failed:', retryErr);
            const desc = describeScreenError(retryErr);
            pushToast(desc.type, desc.message);
            return;
          }
        }
      } else {
        console.warn('[screen-share] getDisplayMedia failed:', err);
        const desc = describeScreenError(err);
        pushToast(desc.type, desc.message);
        return;
      }
    }

    const videoTrack = screenStream.getVideoTracks()[0];
    if (!videoTrack) {
      stopStreamTracks(screenStream);
      pushToast('error', 'No video track was provided for screen sharing.');
      return;
    }

    // Check honestly whether system/tab audio was actually captured!
    const audioTracks = screenStream.getAudioTracks();
    const hasAudio = audioTracks.length > 0;

    // Optimize encoder hints for smooth movie motion & clear system audio
    setTrackContentHint(videoTrack, 'motion');
    if (audioTracks[0]) {
      setTrackContentHint(audioTracks[0], 'music');
    }

    // Ask server to reserve active screen sharer slot
    const ackResult = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      if (!socketRef.current?.connected) {
        resolve({ ok: true });
        return;
      }
      socketRef.current.emit('screen-share:start', { hasAudio }, (res: { ok: boolean; error?: string }) => {
        resolve(res || { ok: true });
      });
    });

    if (!ackResult.ok) {
      stopStreamTracks(screenStream);
      pushToast('warning', ackResult.error || 'Cannot share screen right now.');
      return;
    }

    localScreenStreamRef.current = screenStream;
    setLocalScreenStream(screenStream);
    setIsScreenSharing(true);
    setScreenHasAudio(hasAudio);
    setActiveScreenSharerId(session.participantId);

    // Handle native browser "Stop sharing" button cleanly
    videoTrack.onended = () => {
      stopScreenShareInternal(true);
    };

    // Publish screen stream alongside existing mic/camera stream
    if (session.mediaMode === 'webrtc') {
      const meta = buildLocalStreamMeta();
      socketRef.current?.emit('webrtc:stream-meta', { streamMeta: meta });

      for (const entry of peersRef.current.values()) {
        const added: RTCRtpSender[] = [];
        for (const track of screenStream.getTracks()) {
          added.push(entry.pc.addTrack(track, screenStream));
        }
        entry.screenSenders = added;
        applyPeerEncodings(entry);
      }
    } else if (session.mediaMode === 'livekit' && livekitRoomRef.current) {
      try {
        const profile = QUALITY_PROFILES[effectiveTierRef.current];
        await livekitRoomRef.current.localParticipant.publishTrack(videoTrack, {
          source: Track.Source.ScreenShare,
          simulcast: false,
          videoEncoding: {
            maxBitrate: profile.screenVideo.maxBitrate,
            maxFramerate: profile.screenVideo.maxFramerate,
          },
        });
        if (audioTracks[0]) {
          await livekitRoomRef.current.localParticipant.publishTrack(audioTracks[0], {
            source: Track.Source.ScreenShareAudio,
            dtx: true,
            audioPreset: { maxBitrate: profile.screenAudio.maxBitrate },
          });
        }
      } catch (err) {
        console.error('[livekit] Screen share publish error:', err);
      }
    }

    if (hasAudio) {
      pushToast('success', 'Screen sharing started with audio. Your microphone remains active.');
    } else {
      pushToast(
        'warning',
        `Screen sharing started without system audio. ${support.systemAudioHint}`
      );
    }
  }, [
    activeScreenSharerId,
    applyPeerEncodings,
    buildLocalStreamMeta,
    participants,
    pushToast,
    session,
    stopScreenShareInternal,
  ]);

  const stopScreenShare = useCallback(() => {
    stopScreenShareInternal(true);
  }, [stopScreenShareInternal]);

  const muteParticipant = useCallback(
    (targetId: string) => {
      socketRef.current?.emit(
        'host:mute-participant',
        { targetParticipantId: targetId },
        (res: { ok: boolean; error?: string }) => {
          if (!res?.ok) {
            pushToast('error', res?.error || 'Could not mute participant.');
          } else {
            pushToast('info', 'Mute request sent to participant.');
          }
        }
      );
    },
    [pushToast]
  );

  const removeParticipant = useCallback(
    (targetId: string) => {
      socketRef.current?.emit(
        'host:remove-participant',
        { targetParticipantId: targetId },
        (res: { ok: boolean; error?: string }) => {
          if (!res?.ok) {
            pushToast('error', res?.error || 'Could not remove participant.');
          } else {
            pushToast('info', 'Participant removed from the room.');
          }
        }
      );
    },
    [pushToast]
  );

  const toggleRoomLock = useCallback(() => {
    socketRef.current?.emit(
      'host:toggle-lock',
      { locked: !roomLocked },
      (res: { ok: boolean; locked?: boolean; error?: string }) => {
        if (!res?.ok) {
          pushToast('error', res?.error || 'Could not update room lock.');
        } else if (typeof res.locked === 'boolean') {
          setRoomLocked(res.locked);
        }
      }
    );
  }, [pushToast, roomLocked]);

  const leaveRoom = useCallback(() => {
    closingRef.current = true;
    if (socketRef.current?.connected) {
      socketRef.current.emit('room:leave');
    }
    cleanupAllMedia();
    onClosedRef.current('left', session?.roomName);
  }, [cleanupAllMedia, session?.roomName]);

  const closeRoom = useCallback(() => {
    closingRef.current = true;
    if (socketRef.current?.connected) {
      socketRef.current.emit('host:close-room', () => {
        cleanupAllMedia();
        onClosedRef.current('host-closed', session?.roomName);
      });
      // Safety timeout in case server disconnects immediately before ack arrives
      window.setTimeout(() => {
        cleanupAllMedia();
        onClosedRef.current('host-closed', session?.roomName);
      }, 600);
    } else {
      cleanupAllMedia();
      onClosedRef.current('host-closed', session?.roomName);
    }
  }, [cleanupAllMedia, session?.roomName]);

  return {
    participants,
    socket: socketInstance,
    remoteStreams,
    localStream,
    localScreenStream,
    micEnabled,
    camEnabled,
    speakerMuted,
    isScreenSharing,
    screenHasAudio,
    activeScreenSharerId,
    roomLocked,
    watchParty,
    clockOffsetMs,
    qualityTier,
    effectiveTier,
    camerasPaused,
    networkStats,
    connectionStatus,
    peerStates,
    mediaError,
    toasts,
    dismissToast,
    toggleMic,
    toggleCam,
    toggleSpeaker,
    setQualityTier,
    toggleCamerasPaused,
    setWatchPartySource,
    controlWatchParty,
    stopWatchParty,
    publishMovieStream,
    stopMovieStream,
    unlockRemoteAudio,
    reportSyncStatus,
    startScreenShare,
    stopScreenShare,
    muteParticipant,
    removeParticipant,
    toggleRoomLock,
    leaveRoom,
    closeRoom,
  };
}
