import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BUFFER_MODE_CONFIGS,
  clampTierToMax,
  selectAdaptiveSegmentTier,
  type BufferMode,
  type ConcreteQualityTier,
  type ParticipantBufferState,
  type QualityTier,
  type RoomSession,
  type SegmentManifest,
} from '@privateroom/shared';
import type { Socket } from 'socket.io-client';
import {
  ChunkReassembler,
  EphemeralSegmentCache,
  getBufferMinStartSeconds,
  getBufferTargetSeconds,
  isCellularConnection,
  sendSegmentOverDataChannel,
  type ChunkControlMessage,
} from '../lib/bufferEngine';
import {
  checkNativeFfmpeg,
  clearNativeSegmentCache,
  generateNativeMovieSegment,
  isTauriDesktop,
} from '../lib/desktopBridge';

interface UseBufferChannelParams {
  socket: Socket | null;
  session: RoomSession | null;
  hostParticipantId: string | null;
  hostMoviePath: string | null;
  movieTitle: string;
  movieDurationSec: number;
  hostMaxQuality: ConcreteQualityTier;
  currentTimeSec: number;
  isPlaying: boolean;
}

export interface BufferChannelState {
  manifest: SegmentManifest | null;
  ffmpegAvailable: boolean;
  bufferMode: BufferMode;
  qualityTier: QualityTier;
  activeTier: ConcreteQualityTier;
  wifiOnly: boolean;
  pausedForCellular: boolean;
  bufferedAheadSec: number;
  targetBufferSec: number;
  downloadedBytes: number;
  downloadKbps: number;
  bufferReady: boolean;
  participantBuffers: Record<string, ParticipantBufferState>;
  setBufferMode: (mode: BufferMode) => void;
  setQualityTier: (tier: QualityTier) => void;
  setWifiOnly: (enabled: boolean) => void;
  publishSeekEpoch: (timeSec: number) => void;
  clearBuffer: () => void;
}

const SEGMENT_DURATION_SEC = 4;

/**
 * Manages room-authorized DTLS-encrypted WebRTC DataChannel prefetching (up to 5 minutes ahead),
 * independent participant quality selection, Data Saver / Balanced / Smooth Watch modes,
 * Wi-Fi-only guard, and automatic ephemeral cache cleanup.
 *
 * Strictly additive: does not touch existing LiveKit camera/mic/screen-share tracks.
 */
export function useBufferChannel({
  socket,
  session,
  hostParticipantId,
  hostMoviePath,
  movieTitle,
  movieDurationSec,
  hostMaxQuality,
  currentTimeSec,
  isPlaying,
}: UseBufferChannelParams): BufferChannelState {
  const [manifest, setManifest] = useState<SegmentManifest | null>(null);
  const [ffmpegAvailable, setFfmpegAvailable] = useState(false);
  const [bufferMode, setBufferModeState] = useState<BufferMode>('balanced');
  const [qualityTier, setQualityTierState] = useState<QualityTier>('auto');
  const [activeTier, setActiveTier] = useState<ConcreteQualityTier>('720p');
  const [wifiOnly, setWifiOnlyState] = useState(false);
  const [pausedForCellular, setPausedForCellular] = useState(false);
  const [bufferedAheadSec, setBufferedAheadSec] = useState(0);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [downloadKbps, setDownloadKbps] = useState(0);
  const [bufferReady, setBufferReady] = useState(false);
  const [participantBuffers, setParticipantBuffers] = useState<Record<string, ParticipantBufferState>>({});

  const cacheRef = useRef(new EphemeralSegmentCache(160 * 1024 * 1024));
  const peerMapRef = useRef<Map<string, { pc: RTCPeerConnection; dc: RTCDataChannel | null; reassembler: ChunkReassembler }>>(new Map());
  const seekEpochRef = useRef(0);
  const inFlightIdxRef = useRef<number | null>(null);
  const downloadedBytesRef = useRef(0);
  const emaKbpsRef = useRef(0);
  const manifestRef = useRef<SegmentManifest | null>(null);
  const hostMoviePathRef = useRef<string | null>(null);
  const bufferModeRef = useRef<BufferMode>('balanced');
  const qualityTierRef = useRef<QualityTier>('auto');
  const activeTierRef = useRef<ConcreteQualityTier>('720p');
  const wifiOnlyRef = useRef(false);
  const currentTimeRef = useRef(0);
  const isPlayingRef = useRef(false);

  manifestRef.current = manifest;
  hostMoviePathRef.current = hostMoviePath;
  bufferModeRef.current = bufferMode;
  qualityTierRef.current = qualityTier;
  activeTierRef.current = activeTier;
  wifiOnlyRef.current = wifiOnly;
  currentTimeRef.current = currentTimeSec;
  isPlayingRef.current = isPlaying;

  // Check native FFmpeg availability once on Tauri Desktop
  useEffect(() => {
    if (!isTauriDesktop()) return;
    void checkNativeFfmpeg()
      .then((status) => setFfmpegAvailable(Boolean(status.ffmpegAvailable)))
      .catch(() => setFfmpegAvailable(false));
  }, []);

  const cleanupPeers = useCallback(() => {
    for (const entry of peerMapRef.current.values()) {
      try {
        entry.dc?.close();
        entry.pc.close();
      } catch {
        // noop
      }
    }
    peerMapRef.current.clear();
    inFlightIdxRef.current = null;
  }, []);

  const clearBuffer = useCallback(() => {
    cacheRef.current.clear();
    downloadedBytesRef.current = 0;
    setDownloadedBytes(0);
    setBufferedAheadSec(0);
    setBufferReady(false);
    setManifest(null);
    inFlightIdxRef.current = null;
    if (session?.isHost) {
      socket?.emit('buffer:clear');
      if (isTauriDesktop()) {
        void clearNativeSegmentCache().catch(() => {});
      }
    }
  }, [session?.isHost, socket]);

  // Wipe temporary segment cache completely on unmount / leaving room
  useEffect(() => {
    return () => {
      cleanupPeers();
      cacheRef.current.clear();
      if (isTauriDesktop()) {
        void clearNativeSegmentCache().catch(() => {});
      }
    };
  }, [cleanupPeers]);

  // Handle host segment request on DataChannel
  const handleHostSegmentRequest = useCallback(
    async (dc: RTCDataChannel, msg: Extract<ChunkControlMessage, { type: 'req' }>) => {
      const m = manifestRef.current;
      const moviePath = hostMoviePathRef.current;
      if (!m || !moviePath || !isTauriDesktop()) return;
      if (msg.epoch !== seekEpochRef.current) return;

      const tier = clampTierToMax(msg.tier, m.maxQuality);
      try {
        const bytes = await generateNativeMovieSegment({
          sessionId: m.movieSessionId,
          inputPath: moviePath,
          tier,
          segmentIndex: msg.index,
          segmentDurationSec: m.segmentDurationSec,
        });
        if (msg.epoch !== seekEpochRef.current) return;
        await sendSegmentOverDataChannel(dc, msg.epoch, msg.index, tier, bytes);
      } catch (err) {
        if (dc.readyState === 'open') {
          const errMsg: ChunkControlMessage = {
            type: 'err',
            epoch: msg.epoch,
            index: msg.index,
            message: err instanceof Error ? err.message : 'Segment generation failed',
          };
          dc.send(JSON.stringify(errMsg));
        }
      }
    },
    []
  );

  // Request the next uncached segment ahead of playback (participants only)
  const requestNextSegment = useCallback(() => {
    if (!session || session.isHost || !hostParticipantId) return;
    const m = manifestRef.current;
    if (!m || inFlightIdxRef.current !== null) return;

    const targetSec = getBufferTargetSeconds(bufferModeRef.current);
    const cellularBlocked = wifiOnlyRef.current && isCellularConnection();
    setPausedForCellular(cellularBlocked);
    if (cellularBlocked) return;

    const playIdx = Math.max(0, Math.floor(currentTimeRef.current / m.segmentDurationSec));
    cacheRef.current.evictBefore(m.seekEpoch, Math.max(0, playIdx - 2));

    const ahead = cacheRef.current.getBufferedAheadSec(
      m.seekEpoch,
      playIdx,
      m.segmentDurationSec,
      m.totalSegments
    );
    setBufferedAheadSec(ahead);
    const minStart = getBufferMinStartSeconds(bufferModeRef.current);
    setBufferReady(ahead >= minStart || playIdx >= m.totalSegments - 1);

    // Stop prefetching when target ceiling is met (especially when host pauses)
    if (ahead >= targetSec) return;
    if (!isPlayingRef.current && ahead >= Math.min(targetSec, 60)) return;

    // Pick next missing segment sequentially (never re-download cached segments!)
    let nextIdx = -1;
    const maxIdx = Math.min(
      m.totalSegments - 1,
      playIdx + Math.ceil(targetSec / m.segmentDurationSec)
    );
    for (let i = playIdx; i <= maxIdx; i += 1) {
      if (!cacheRef.current.has(m.seekEpoch, i)) {
        nextIdx = i;
        break;
      }
    }
    if (nextIdx < 0) return;

    const entry = peerMapRef.current.get(hostParticipantId);
    if (!entry?.dc || entry.dc.readyState !== 'open') return;

    const desiredTier: ConcreteQualityTier =
      qualityTierRef.current === 'auto'
        ? selectAdaptiveSegmentTier({
            measuredKbps: emaKbpsRef.current,
            bufferedAheadSec: ahead,
            currentTier: activeTierRef.current,
            maxQuality: m.maxQuality,
          })
        : clampTierToMax(qualityTierRef.current, m.maxQuality);

    if (desiredTier !== activeTierRef.current) {
      setActiveTier(desiredTier);
    }

    inFlightIdxRef.current = nextIdx;
    const req: ChunkControlMessage = {
      type: 'req',
      epoch: m.seekEpoch,
      index: nextIdx,
      tier: desiredTier,
    };
    entry.dc.send(JSON.stringify(req));
  }, [hostParticipantId, session]);

  const attachDataChannelHandlers = useCallback(
    (peerId: string, dc: RTCDataChannel) => {
      const entry = peerMapRef.current.get(peerId);
      if (!entry) return;
      dc.binaryType = 'arraybuffer';
      entry.dc = dc;

      dc.onopen = () => {
        if (!session?.isHost) {
          requestNextSegment();
        }
      };

      dc.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          try {
            const msg = JSON.parse(ev.data) as ChunkControlMessage;
            if (msg.type === 'req' && session?.isHost) {
              void handleHostSegmentRequest(dc, msg);
            } else if (msg.type === 'meta' && !session?.isHost) {
              if (msg.epoch !== manifestRef.current?.seekEpoch) {
                entry.reassembler.reset();
                return;
              }
              entry.reassembler.begin(msg);
            } else if (msg.type === 'done' && !session?.isHost) {
              const finished = entry.reassembler.finish();
              inFlightIdxRef.current = null;
              if (finished && finished.segment.epoch === manifestRef.current?.seekEpoch) {
                cacheRef.current.set(finished.segment);
                downloadedBytesRef.current += finished.segment.byteLength;
                emaKbpsRef.current =
                  emaKbpsRef.current > 0
                    ? Math.round(emaKbpsRef.current * 0.7 + finished.kbps * 0.3)
                    : finished.kbps;
                setDownloadedBytes(downloadedBytesRef.current);
                setDownloadKbps(emaKbpsRef.current);
                setActiveTier(finished.segment.tier);
              }
              requestNextSegment();
            } else if (msg.type === 'err' && !session?.isHost) {
              entry.reassembler.reset();
              inFlightIdxRef.current = null;
            }
          } catch {
            // Ignore malformed control frame
          }
        } else if (ev.data instanceof ArrayBuffer && !session?.isHost) {
          entry.reassembler.pushBinary(ev.data);
        }
      };
    },
    [handleHostSegmentRequest, requestNextSegment, session?.isHost]
  );

  const ensureChunkPeer = useCallback(
    (peerId: string, initiator: boolean) => {
      if (!session || !socket) return null;
      const existing = peerMapRef.current.get(peerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection({
        iceServers:
          session.iceServers.length > 0
            ? session.iceServers
            : [{ urls: 'stun:stun.l.google.com:19302' }],
      });
      const entry = { pc, dc: null as RTCDataChannel | null, reassembler: new ChunkReassembler() };
      peerMapRef.current.set(peerId, entry);

      pc.onicecandidate = (ev) => {
        if (ev.candidate && socket.connected) {
          socket.emit('p2p-chunk:ice-candidate', {
            to: peerId,
            candidate: ev.candidate.toJSON(),
          });
        }
      };

      if (initiator) {
        const dc = pc.createDataChannel('priwatch-chunks', { ordered: true });
        attachDataChannelHandlers(peerId, dc);
        void pc
          .createOffer()
          .then((offer) => pc.setLocalDescription(offer))
          .then(() => {
            if (pc.localDescription) {
              socket.emit('p2p-chunk:offer', { to: peerId, sdp: pc.localDescription });
            }
          })
          .catch(() => {});
      } else {
        pc.ondatachannel = (ev) => {
          attachDataChannelHandlers(peerId, ev.channel);
        };
      }
      return entry;
    },
    [attachDataChannelHandlers, session, socket]
  );

  // Attach Socket.IO buffer & DataChannel signaling listeners
  useEffect(() => {
    if (!socket || !session) return;

    const onManifest = (payload: { manifest: SegmentManifest }) => {
      const m = payload?.manifest;
      if (!m) return;
      seekEpochRef.current = m.seekEpoch;
      setManifest(m);
      setActiveTier(clampTierToMax(activeTierRef.current, m.maxQuality));
      if (!session.isHost && hostParticipantId) {
        cacheRef.current.clear();
        inFlightIdxRef.current = null;
        ensureChunkPeer(hostParticipantId, true);
      }
    };

    const onSeekEpoch = (payload: { seekEpoch: number; currentTime: number }) => {
      seekEpochRef.current = payload.seekEpoch;
      inFlightIdxRef.current = null;
      setManifest((prev) => (prev ? { ...prev, seekEpoch: payload.seekEpoch } : prev));
      if (!session.isHost) {
        const targetIdx = Math.max(0, Math.floor(payload.currentTime / SEGMENT_DURATION_SEC));
        cacheRef.current.evictBefore(payload.seekEpoch, targetIdx);
        requestNextSegment();
      }
    };

    const onBufferStatus = (payload: ParticipantBufferState) => {
      if (!payload?.participantId) return;
      setParticipantBuffers((prev) => ({ ...prev, [payload.participantId]: payload }));
    };

    const onClear = () => {
      cacheRef.current.clear();
      inFlightIdxRef.current = null;
      setManifest(null);
      setBufferedAheadSec(0);
      setBufferReady(false);
    };

    const onOffer = async (payload: { from: string; sdp: RTCSessionDescriptionInit }) => {
      const entry = ensureChunkPeer(payload.from, false);
      if (!entry) return;
      try {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
        const answer = await entry.pc.createAnswer();
        await entry.pc.setLocalDescription(answer);
        if (entry.pc.localDescription) {
          socket.emit('p2p-chunk:answer', { to: payload.from, sdp: entry.pc.localDescription });
        }
      } catch {
        // Ignore transient SDP race
      }
    };

    const onAnswer = async (payload: { from: string; sdp: RTCSessionDescriptionInit }) => {
      const entry = peerMapRef.current.get(payload.from);
      if (!entry) return;
      try {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
      } catch {
        // noop
      }
    };

    const onIce = async (payload: { from: string; candidate: RTCIceCandidateInit }) => {
      const entry = peerMapRef.current.get(payload.from);
      if (!entry) return;
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
      } catch {
        // noop
      }
    };

    socket.on('buffer:manifest', onManifest);
    socket.on('buffer:seek-epoch', onSeekEpoch);
    socket.on('buffer:status', onBufferStatus);
    socket.on('buffer:clear', onClear);
    socket.on('p2p-chunk:offer', onOffer);
    socket.on('p2p-chunk:answer', onAnswer);
    socket.on('p2p-chunk:ice-candidate', onIce);

    return () => {
      socket.off('buffer:manifest', onManifest);
      socket.off('buffer:seek-epoch', onSeekEpoch);
      socket.off('buffer:status', onBufferStatus);
      socket.off('buffer:clear', onClear);
      socket.off('p2p-chunk:offer', onOffer);
      socket.off('p2p-chunk:answer', onAnswer);
      socket.off('p2p-chunk:ice-candidate', onIce);
    };
  }, [ensureChunkPeer, hostParticipantId, requestNextSegment, session, socket]);

  // Host publishes segment manifest whenever a local desktop movie with FFmpeg is active
  useEffect(() => {
    if (!session?.isHost || !socket || !hostMoviePath || !ffmpegAvailable || movieDurationSec <= 0) {
      return;
    }
    const totalSegments = Math.max(1, Math.ceil(movieDurationSec / SEGMENT_DURATION_SEC));
    const availableTiers: ConcreteQualityTier[] =
      hostMaxQuality === '1080p'
        ? ['480p', '720p', '1080p']
        : hostMaxQuality === '720p'
        ? ['480p', '720p']
        : ['480p'];

    const newManifest: SegmentManifest = {
      movieSessionId: `${session.roomId}-${Date.now()}`,
      title: movieTitle || 'Movie',
      durationSec: movieDurationSec,
      segmentDurationSec: SEGMENT_DURATION_SEC,
      totalSegments,
      maxQuality: hostMaxQuality,
      availableTiers,
      seekEpoch: seekEpochRef.current,
      mimeCodec: 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"',
      createdAt: Date.now(),
    };
    setManifest(newManifest);
    socket.emit('buffer:manifest', newManifest);
  }, [ffmpegAvailable, hostMaxQuality, hostMoviePath, movieDurationSec, movieTitle, session, socket]);

  // Periodic prefetch & status heartbeat for participants
  useEffect(() => {
    if (!session || session.isHost || !manifest) return;
    const timer = window.setInterval(() => {
      requestNextSegment();
      socket?.emit('buffer:status', {
        bufferedAheadSec,
        targetBufferSec: getBufferTargetSeconds(bufferModeRef.current),
        ready: bufferReady,
        bufferMode: bufferModeRef.current,
        qualityTier: qualityTierRef.current,
        activeTier: activeTierRef.current,
        downloadedBytes: downloadedBytesRef.current,
        downloadKbps: emaKbpsRef.current,
        wifiOnly: wifiOnlyRef.current,
        pausedForCellular: wifiOnlyRef.current && isCellularConnection(),
      });
    }, 2000);
    return () => window.clearInterval(timer);
  }, [bufferReady, bufferedAheadSec, manifest, requestNextSegment, session, socket]);

  const setBufferMode = useCallback((mode: BufferMode) => {
    setBufferModeState(mode);
    const defaultQ = BUFFER_MODE_CONFIGS[mode].defaultQuality;
    if (mode === 'data-saver') {
      setQualityTierState('480p');
      setActiveTier('480p');
    } else if (defaultQ === 'auto') {
      setQualityTierState('auto');
    }
  }, []);

  const setQualityTier = useCallback((tier: QualityTier) => {
    setQualityTierState(tier);
    if (tier !== 'auto') {
      setActiveTier(tier);
    }
  }, []);

  const setWifiOnly = useCallback((enabled: boolean) => {
    setWifiOnlyState(enabled);
    setPausedForCellular(enabled && isCellularConnection());
  }, []);

  const publishSeekEpoch = useCallback(
    (timeSec: number) => {
      if (!session?.isHost || !socket) return;
      const next = seekEpochRef.current + 1;
      seekEpochRef.current = next;
      setManifest((prev) => (prev ? { ...prev, seekEpoch: next } : prev));
      socket.emit('buffer:seek-epoch', { seekEpoch: next, currentTime: timeSec });
    },
    [session?.isHost, socket]
  );

  return {
    manifest,
    ffmpegAvailable,
    bufferMode,
    qualityTier,
    activeTier,
    wifiOnly,
    pausedForCellular,
    bufferedAheadSec,
    targetBufferSec: getBufferTargetSeconds(bufferMode),
    downloadedBytes,
    downloadKbps,
    bufferReady,
    participantBuffers,
    setBufferMode,
    setQualityTier,
    setWifiOnly,
    publishSeekEpoch,
    clearBuffer,
  };
}
