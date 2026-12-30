import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  Image,
  Modal,
  PanResponder,
  PermissionsAndroid,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { AudioSession, VideoView } from '@livekit/react-native';
import { ResizeMode, Video } from 'expo-av';
import * as DocumentPicker from 'expo-document-picker';
import { useKeepAwake } from 'expo-keep-awake';
import * as ScreenOrientation from 'expo-screen-orientation';
import {
  Room as LiveKitRoom,
  RoomEvent,
  Track,
  type RemoteParticipant,
  type TrackPublication,
} from 'livekit-client';
import {
  ChevronDown,
  ChevronUp,
  Crown,
  Film,
  Gauge,
  Info,
  Lock,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  PhoneOff,
  UserMinus,
  Users,
  Video as VideoIcon,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react-native';
import { io, type Socket } from 'socket.io-client';
import { SERVER_URL } from '../config';
import {
  MOBILE_BUFFER_MODES,
  MobileEphemeralCache,
  getAllowedMobileTiers,
  type MobileBufferMode,
  type MobileConcreteQuality,
  type MobileQualityTier,
} from '../lib/mobileBufferCache';
import type { ClosedReason, Participant, RoomSession, WatchPartyState } from '../types';

interface RoomScreenProps {
  session: RoomSession;
  onClosed: (reason: ClosedReason, roomName?: string) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatFullClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export function RoomScreen({ session, onClosed }: RoomScreenProps) {
  useKeepAwake();

  const [participants, setParticipants] = useState<Participant[]>([]);
  const [watchParty, setWatchParty] = useState<WatchPartyState | null>(null);
  const [localMovieUri, setLocalMovieUri] = useState<string | null>(null);
  const [micEnabled, setMicEnabled] = useState(true);
  const [camEnabled, setCamEnabled] = useState(true);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [roomLocked, setRoomLocked] = useState(false);
  const [connected, setConnected] = useState(false);
  const [isLandscape, setIsLandscape] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');
  const [pipDismissed, setPipDismissed] = useState(false);
  const [showBufferModal, setShowBufferModal] = useState(false);
  const [bufferMode, setBufferMode] = useState<MobileBufferMode>('balanced');
  const [qualityTier, setQualityTier] = useState<MobileQualityTier>('auto');
  const [hostMaxQuality, setHostMaxQuality] = useState<MobileConcreteQuality>('1080p');
  const [wifiOnly, setWifiOnly] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [stripCollapsed, setStripCollapsed] = useState(false);
  const [showParticipants, setShowParticipants] = useState(false);
  const [showRoomInfo, setShowRoomInfo] = useState(false);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [movieTimeSec, setMovieTimeSec] = useState(0);
  const [movieDurationSec, setMovieDurationSec] = useState(0);
  const [isDraggingSeek, setIsDraggingSeek] = useState(false);
  const [dragSeekSec, setDragSeekSec] = useState(0);
  const [seekBarWidth, setSeekBarWidth] = useState(0);

  // LiveKit remote movie/screen video track & participant camera tracks
  const [remoteMovieTrack, setRemoteMovieTrack] = useState<any>(null);
  const [remoteCamTracks, setRemoteCamTracks] = useState<Record<string, any>>({});
  const [localCamTrack, setLocalCamTrack] = useState<any>(null);
  const [livekitParticipants, setLivekitParticipants] = useState<Participant[]>([]);

  const socketRef = useRef<Socket | null>(null);
  const lkRoomRef = useRef<LiveKitRoom | null>(null);
  const videoRef = useRef<Video | null>(null);
  const closingRef = useRef(false);
  const hideControlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mobileCacheRef = useRef(new MobileEphemeralCache());
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  const seekBarWidthRef = useRef(0);
  const movieDurationRef = useRef(0);
  const isDraggingSeekRef = useRef(false);
  const dragSeekSecRef = useRef(0);
  const isHostRef = useRef(session.isHost);
  isHostRef.current = session.isHost;
  const watchPartyRef = useRef<WatchPartyState | null>(null);
  watchPartyRef.current = watchParty;

  // Keep timeline smoothly synced with host playback on mobile viewers
  useEffect(() => {
    if (!watchParty?.active) {
      setMovieTimeSec(0);
      setMovieDurationSec(0);
      movieDurationRef.current = 0;
      return;
    }
    if (watchParty.durationSec && watchParty.durationSec > 0) {
      setMovieDurationSec(watchParty.durationSec);
      movieDurationRef.current = watchParty.durationSec;
    }
    if (session.isHost && localMovieUri) return;
    const tick = () => {
      if (isDraggingSeekRef.current) return;
      const elapsed = watchParty.isPlaying
        ? Math.max(0, (Date.now() - watchParty.updatedAt) / 1000) * (watchParty.playbackRate || 1)
        : 0;
      const next = watchParty.currentTime + elapsed;
      const dur = watchParty.durationSec || movieDurationRef.current;
      setMovieTimeSec(dur > 0 ? Math.min(dur, next) : next);
    };
    tick();
    const t = setInterval(tick, 500);
    return () => clearInterval(t);
  }, [watchParty, session.isHost, localMovieUri]);

  const commitMobileHostSeek = useCallback((targetSec: number) => {
    if (!session.isHost) return;
    const dur = movieDurationRef.current;
    const clamped = Math.max(0, dur > 0 ? Math.min(dur, targetSec) : targetSec);
    setMovieTimeSec(clamped);
    if (videoRef.current) {
      void videoRef.current.setPositionAsync(Math.round(clamped * 1000)).catch(() => {});
    }
    socketRef.current?.emit('watch-party:control', {
      action: 'seek',
      currentTime: clamped,
      durationSec: dur > 0 ? dur : undefined,
      playbackRate: watchPartyRef.current?.playbackRate || 1,
      isPlaying: watchPartyRef.current?.isPlaying ?? true,
    });
  }, [session.isHost]);

  const seekPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => isHostRef.current && movieDurationRef.current > 0,
      onMoveShouldSetPanResponder: () => isHostRef.current && movieDurationRef.current > 0,
      onPanResponderGrant: (evt) => {
        if (!isHostRef.current || movieDurationRef.current <= 0 || seekBarWidthRef.current <= 0) return;
        isDraggingSeekRef.current = true;
        setIsDraggingSeek(true);
        const ratio = Math.max(0, Math.min(1, evt.nativeEvent.locationX / seekBarWidthRef.current));
        const target = ratio * movieDurationRef.current;
        dragSeekSecRef.current = target;
        setDragSeekSec(target);
        setMovieTimeSec(target);
      },
      onPanResponderMove: (evt) => {
        if (!isDraggingSeekRef.current || movieDurationRef.current <= 0 || seekBarWidthRef.current <= 0) return;
        const ratio = Math.max(0, Math.min(1, evt.nativeEvent.locationX / seekBarWidthRef.current));
        const target = ratio * movieDurationRef.current;
        dragSeekSecRef.current = target;
        setDragSeekSec(target);
        setMovieTimeSec(target);
      },
      onPanResponderRelease: () => {
        if (!isDraggingSeekRef.current) return;
        const finalSec = dragSeekSecRef.current;
        isDraggingSeekRef.current = false;
        setIsDraggingSeek(false);
        commitMobileHostSeek(finalSec);
      },
      onPanResponderTerminate: () => {
        isDraggingSeekRef.current = false;
        setIsDraggingSeek(false);
      },
    })
  ).current;

  const requestAndroidPermissions = useCallback(async () => {
    if (Platform.OS !== 'android') return true;
    try {
      const results = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.CAMERA,
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      ]);
      const camOk = results[PermissionsAndroid.PERMISSIONS.CAMERA] === PermissionsAndroid.RESULTS.GRANTED;
      const micOk =
        results[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] === PermissionsAndroid.RESULTS.GRANTED;
      if (!camOk || !micOk) {
        setMediaNotice('Grant camera & microphone permissions in Android Settings for full calls.');
      }
      return camOk || micOk;
    } catch {
      return false;
    }
  }, []);

  const syncLivekitTracks = useCallback((lkRoom: LiveKitRoom) => {
    let foundMovie: any = null;
    const camMap: Record<string, any> = {};
    const lkPeople: Participant[] = [];

    lkRoom.remoteParticipants.forEach((rp: RemoteParticipant) => {
      let hasCam = false;
      let hasShare = false;
      let hasShareAudio = false;
      rp.trackPublications.forEach((pub: TrackPublication) => {
        if (!pub.track || pub.track.mediaStreamTrack?.readyState === 'ended') return;
        if (pub.source === Track.Source.ScreenShare) {
          foundMovie = pub.track;
          hasShare = true;
        } else if (pub.source === Track.Source.ScreenShareAudio) {
          hasShareAudio = true;
        } else if (pub.source === Track.Source.Camera) {
          camMap[rp.identity] = pub.track;
          hasCam = true;
        }
      });

      let metaIsHost = false;
      try {
        metaIsHost = Boolean(rp.metadata && JSON.parse(rp.metadata)?.isHost);
      } catch {
        // ignore metadata parse error
      }
      lkPeople.push({
        id: rp.identity,
        displayName: rp.name || (metaIsHost ? 'Host' : 'Participant'),
        isHost: metaIsHost,
        joinedAt: Date.now(),
        micEnabled: true,
        camEnabled: hasCam,
        isScreenSharing: hasShare,
        screenHasAudio: hasShareAudio,
        connected: true,
      });
    });

    setRemoteMovieTrack(foundMovie);
    setRemoteCamTracks(camMap);
    setLivekitParticipants(lkPeople);

    const localPub = lkRoom.localParticipant.getTrackPublication(Track.Source.Camera);
    setLocalCamTrack(localPub?.track || null);
  }, []);

  // Main real-time room lifecycle (Socket.IO + LiveKit Cloud SFU)
  useEffect(() => {
    let cancelled = false;
    closingRef.current = false;

    const boot = async () => {
      await requestAndroidPermissions();

      const socket = io(SERVER_URL, {
        auth: { token: session.sessionToken },
        // polling-first fallback handles mobile NATs and Render proxy cleanly
        transports: ['polling', 'websocket'],
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
      });
      socketRef.current = socket;

      socket.on('connect', () => {
        setConnected(true);
        socket.emit('media:state', { micEnabled: true, camEnabled: true });
      });
      socket.on('disconnect', () => {
        if (!closingRef.current) setConnected(false);
      });
      socket.on('room:state', (payload: { state: { participants: Participant[]; watchParty?: WatchPartyState | null; locked: boolean } }) => {
        setParticipants(payload.state.participants);
        setWatchParty(payload.state.watchParty || null);
        setRoomLocked(payload.state.locked);
      });
      socket.on('participant:joined', (payload: { participant: Participant }) => {
        setParticipants((prev) =>
          prev.some((p) => p.id === payload.participant.id)
            ? prev.map((p) => (p.id === payload.participant.id ? payload.participant : p))
            : [...prev, payload.participant]
        );
      });
      socket.on('participant:updated', (payload: { participant: Participant }) => {
        setParticipants((prev) =>
          prev.map((p) => (p.id === payload.participant.id ? payload.participant : p))
        );
      });
      socket.on('participant:left', (payload: { participantId: string }) => {
        setParticipants((prev) => prev.filter((p) => p.id !== payload.participantId));
      });
      socket.on('watch-party:updated', (payload: { watchParty: WatchPartyState }) => {
        setWatchParty(payload.watchParty);
        if (lkRoomRef.current) {
          syncLivekitTracks(lkRoomRef.current);
        }
      });
      socket.on('watch-party:stopped', () => {
        setWatchParty(null);
        setLocalMovieUri(null);
        setRemoteMovieTrack(null);
        mobileCacheRef.current.clear();
      });
      socket.on('buffer:manifest', (payload: { manifest?: { maxQuality?: MobileConcreteQuality } }) => {
        const maxQ = payload?.manifest?.maxQuality;
        if (maxQ === '480p' || maxQ === '720p' || maxQ === '1080p') {
          setHostMaxQuality(maxQ);
        }
      });
      socket.on('buffer:clear', () => {
        mobileCacheRef.current.clear();
      });
      socket.on('room:lock-changed', (payload: { locked: boolean }) => {
        setRoomLocked(payload.locked);
      });
      socket.on('host:muted-you', () => {
        setMicEnabled(false);
        void lkRoomRef.current?.localParticipant.setMicrophoneEnabled(false);
        Alert.alert('Muted', 'The host muted your microphone.');
      });
      socket.on('room:removed', () => {
        closingRef.current = true;
        onClosedRef.current('removed', session.roomName);
      });
      socket.on('room:closed', (payload: { reason?: ClosedReason }) => {
        closingRef.current = true;
        onClosedRef.current(payload?.reason || 'host-closed', session.roomName);
      });

      // Connect to LiveKit Cloud SFU for real-time audio, camera & movie streaming!
      if (session.mediaMode === 'livekit' && session.livekitUrl && session.livekitToken) {
        try {
          // Configure Android audio for movie playback (preserves full dialogue + music, avoids voice-call DSP distortion!)
          await AudioSession.configureAudio({
            android: {
              preferredOutputList: ['bluetooth', 'headset', 'speaker', 'earpiece'],
              audioTypeOptions: {
                manageAudioFocus: true,
                audioMode: 'normal',
                audioFocusMode: 'gain',
                audioStreamType: 'music',
                audioAttributesUsageType: 'media',
                audioAttributesContentType: 'movie',
                forceHandleAudioRouting: true,
              },
            },
          });
          await AudioSession.startAudioSession();
          const lkRoom = new LiveKitRoom({ adaptiveStream: false, dynacast: false });
          lkRoomRef.current = lkRoom;

          const subscribeAll = (lk: LiveKitRoom) => {
            lk.remoteParticipants.forEach((rp) => {
              rp.trackPublications.forEach((pub) => {
                try {
                  if (!pub.isSubscribed) pub.setSubscribed(true);
                } catch {
                  // noop
                }
              });
            });
            syncLivekitTracks(lk);
          };

          lkRoom.on(RoomEvent.TrackPublished, (pub) => {
            try {
              if (!pub.isSubscribed) pub.setSubscribed(true);
            } catch {
              // noop
            }
            syncLivekitTracks(lkRoom);
          });
          lkRoom.on(RoomEvent.TrackSubscribed, () => syncLivekitTracks(lkRoom));
          lkRoom.on(RoomEvent.TrackUnsubscribed, () => syncLivekitTracks(lkRoom));
          lkRoom.on(RoomEvent.TrackUnmuted, () => syncLivekitTracks(lkRoom));
          lkRoom.on(RoomEvent.TrackMuted, () => syncLivekitTracks(lkRoom));
          lkRoom.on(RoomEvent.LocalTrackPublished, () => syncLivekitTracks(lkRoom));
          lkRoom.on(RoomEvent.LocalTrackUnpublished, () => syncLivekitTracks(lkRoom));
          lkRoom.on(RoomEvent.ParticipantConnected, () => subscribeAll(lkRoom));
          lkRoom.on(RoomEvent.ParticipantDisconnected, () => syncLivekitTracks(lkRoom));
          lkRoom.on(RoomEvent.Reconnected, () => subscribeAll(lkRoom));

          await lkRoom.connect(session.livekitUrl, session.livekitToken, {
            autoSubscribe: true,
          });
          if (cancelled) {
            await lkRoom.disconnect();
            return;
          }

          // Enable mic and camera independently so one failing never blocks the other or track sync!
          try {
            await lkRoom.localParticipant.setMicrophoneEnabled(true);
          } catch (micErr) {
            setMicEnabled(false);
            setMediaNotice(
              micErr instanceof Error ? `Mic unavailable: ${micErr.message}` : 'Microphone unavailable.'
            );
          }
          try {
            await lkRoom.localParticipant.setCameraEnabled(
              true,
              { resolution: { width: 640, height: 360, frameRate: 15 } },
              {
                simulcast: false,
                videoEncoding: {
                  maxBitrate: 250_000,
                  maxFramerate: 15,
                },
              }
            );
          } catch (camErr) {
            setCamEnabled(false);
            setMediaNotice(
              camErr instanceof Error ? `Camera unavailable: ${camErr.message}` : 'Camera unavailable.'
            );
          }
          subscribeAll(lkRoom);
        } catch (err) {
          setMediaNotice(
            err instanceof Error
              ? `LiveKit connection warning: ${err.message}`
              : 'Could not connect to LiveKit media server.'
          );
        }
      } else {
        setMediaNotice(
          'LiveKit Cloud is required for Android native video/audio streaming. Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET on your backend.'
        );
      }
    };

    void boot();

    // Pause camera cleanly when app goes to background while keeping audio active
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        void lkRoomRef.current?.localParticipant.setCameraEnabled(false);
      } else if (state === 'active' && camEnabled) {
        void lkRoomRef.current?.localParticipant.setCameraEnabled(true);
      }
    });

    return () => {
      cancelled = true;
      closingRef.current = true;
      mobileCacheRef.current.clear();
      sub.remove();
      void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      void lkRoomRef.current?.disconnect();
      void AudioSession.stopAudioSession();
      socketRef.current?.removeAllListeners();
      socketRef.current?.disconnect();
    };
  }, [session, requestAndroidPermissions, syncLivekitTracks]);

  const toggleMic = async () => {
    const next = !micEnabled;
    setMicEnabled(next);
    await lkRoomRef.current?.localParticipant.setMicrophoneEnabled(next);
    socketRef.current?.emit('media:state', { micEnabled: next, camEnabled });
  };

  const toggleCam = async () => {
    const next = !camEnabled;
    setCamEnabled(next);
    await lkRoomRef.current?.localParticipant.setCameraEnabled(next);
    socketRef.current?.emit('media:state', { micEnabled, camEnabled: next });
  };

  const toggleSpeaker = async () => {
    const next = !speakerMuted;
    setSpeakerMuted(next);
    if (next) {
      await AudioSession.stopAudioSession();
    } else {
      await AudioSession.startAudioSession();
    }
  };

  const clearHideTimer = useCallback(() => {
    if (hideControlsTimerRef.current) {
      clearTimeout(hideControlsTimerRef.current);
      hideControlsTimerRef.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(() => {
    clearHideTimer();
    hideControlsTimerRef.current = setTimeout(() => {
      setControlsVisible(false);
    }, 4000);
  }, [clearHideTimer]);

  const revealControlsTemporarily = useCallback(() => {
    setControlsVisible(true);
    if (isFullscreen) {
      scheduleHideControls();
    }
  }, [isFullscreen, scheduleHideControls]);

  const exitFullscreen = useCallback(async () => {
    clearHideTimer();
    setIsFullscreen(false);
    setPipDismissed(false);
    setControlsVisible(true);
    setIsLandscape(false);
    await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
  }, [clearHideTimer]);

  const toggleFullscreen = useCallback(async () => {
    if (isFullscreen) {
      await exitFullscreen();
    } else {
      setIsFullscreen(true);
      setIsLandscape(true);
      setControlsVisible(true);
      scheduleHideControls();
      await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
    }
  }, [exitFullscreen, isFullscreen, scheduleHideControls]);

  const handleFullscreenStagePress = useCallback(() => {
    if (!isFullscreen) return;
    if (controlsVisible) {
      clearHideTimer();
      setControlsVisible(false);
    } else {
      setControlsVisible(true);
      scheduleHideControls();
    }
  }, [clearHideTimer, controlsVisible, isFullscreen, scheduleHideControls]);

  // Clear auto-hide timer when leaving fullscreen or unmounting
  useEffect(() => {
    if (!isFullscreen) {
      clearHideTimer();
      setControlsVisible(true);
    }
    return () => clearHideTimer();
  }, [clearHideTimer, isFullscreen]);

  // Exit fullscreen cleanly on Android hardware back button
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (isFullscreen) {
        void exitFullscreen();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [exitFullscreen, isFullscreen]);

  const toggleOrientation = async () => {
    await toggleFullscreen();
  };

  const handleHostPickMovie = async () => {
    if (!session.isHost) return;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: 'video/*',
        copyToCacheDirectory: false,
      });
      if (result.canceled || !result.assets?.length) return;
      const file = result.assets[0];
      setLocalMovieUri(file.uri);
      socketRef.current?.emit('watch-party:set-source', {
        sourceType: 'local',
        title: file.name || 'Local Movie',
        fileSize: file.size || undefined,
      });
    } catch {
      Alert.alert('File Error', 'Could not open selected movie file.');
    }
  };

  const handleLeaveOrClose = () => {
    if (session.isHost) {
      Alert.alert('Close Priwatch Room?', 'Closing disconnects everyone and deletes room data.', [
        { text: 'Stay', style: 'cancel' },
        {
          text: 'Close Room',
          style: 'destructive',
          onPress: () => {
            closingRef.current = true;
            socketRef.current?.emit('host:close-room');
            onClosed('host-closed', session.roomName);
          },
        },
      ]);
    } else {
      closingRef.current = true;
      socketRef.current?.emit('room:leave');
      onClosed('left', session.roomName);
    }
  };

  // Merge Socket.IO participants + LiveKit remote participants + self so cross-platform list is ALWAYS complete!
  const mergedParticipantsMap = new Map<string, Participant>();
  mergedParticipantsMap.set(session.participantId, {
    id: session.participantId,
    displayName: session.displayName,
    isHost: session.isHost,
    joinedAt: Date.now(),
    micEnabled,
    camEnabled,
    isScreenSharing: false,
    screenHasAudio: false,
    connected,
  });
  for (const p of livekitParticipants) {
    mergedParticipantsMap.set(p.id, p);
  }
  for (const p of participants) {
    mergedParticipantsMap.set(p.id, p);
  }
  const allParticipants = Array.from(mergedParticipantsMap.values());
  const otherParticipants = allParticipants.filter((p) => p.id !== session.participantId);
  // Fullscreen PiP: participants always see the HOST; host sees a camera-active participant first!
  const hostRemote = otherParticipants.find((p) => p.isHost) || null;
  const pipParticipant = !session.isHost
    ? hostRemote || otherParticipants[0] || null
    : otherParticipants.find(
        (p) => remoteCamTracks[p.id] && remoteCamTracks[p.id].mediaStreamTrack?.readyState !== 'ended'
      ) ||
      otherParticipants[0] ||
      null;
  const pipTrack = pipParticipant ? remoteCamTracks[pipParticipant.id] : null;
  const hasLivePipTrack = Boolean(
    pipTrack && pipTrack.mediaStreamTrack?.readyState !== 'ended'
  );
  const showMovieStage = Boolean(remoteMovieTrack || watchParty?.active || localMovieUri);
  const timelineDuration = Math.max(movieDurationSec, watchParty?.durationSec || 0);
  const timelineCurrent = isDraggingSeek ? dragSeekSec : movieTimeSec;
  const timelinePct =
    timelineDuration > 0 ? Math.max(0, Math.min(100, (timelineCurrent / timelineDuration) * 100)) : 0;

  const renderTimelineBar = (overlay: boolean) =>
    showMovieStage ? (
      <View style={[styles.timelineWrap, overlay && styles.timelineOverlay]}>
        {isDraggingSeek && session.isHost && (
          <View style={[styles.timelinePreviewPill, { left: `${Math.max(8, Math.min(82, timelinePct))}%` }]}>
            <Text style={styles.timelinePreviewText}>{formatFullClock(dragSeekSec)}</Text>
          </View>
        )}
        <View
          style={styles.timelineTouch}
          onLayout={(e) => {
            const w = e.nativeEvent.layout.width;
            setSeekBarWidth(w);
            seekBarWidthRef.current = w;
          }}
          {...(session.isHost ? seekPanResponder.panHandlers : {})}
        >
          <View style={styles.timelineTrackBg}>
            <View style={[styles.timelineTrackPlayed, { width: `${timelinePct}%` }]} />
          </View>
          <View
            style={[
              styles.timelineThumb,
              { left: `${timelinePct}%` },
              isDraggingSeek && styles.timelineThumbActive,
            ]}
          />
        </View>
        <Text style={styles.timelineTimeText}>
          {formatFullClock(timelineCurrent)} / {formatFullClock(timelineDuration)}
        </Text>
      </View>
    ) : null;

  return (
    <View style={styles.root}>
      <StatusBar hidden={isFullscreen} animated />

      {/* Top Bar (hidden in fullscreen so shared screen/movie fills 100% of mobile screen) */}
      {!isFullscreen && (
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Image source={require('../../assets/priwatch-logo.jpg')} style={styles.headerLogo} />
            <View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={styles.roomTitle} numberOfLines={1}>
                  {session.roomName}
                </Text>
                {roomLocked && <Lock color="#fbbf24" size={13} />}
              </View>
              <Text style={styles.statusText}>
                {connected ? '● Connected' : '○ Reconnecting…'} · {allParticipants.length} in room
              </Text>
            </View>
          </View>

          <View style={styles.headerActions}>
            {!session.isHost && (
              <Pressable style={styles.headerBtn} onPress={() => setShowBufferModal(true)}>
                <Gauge color="#34d399" size={17} />
              </Pressable>
            )}
            <Pressable
              style={styles.fitBtn}
              onPress={() => setFitMode((m) => (m === 'contain' ? 'cover' : 'contain'))}
            >
              <Text style={styles.fitBtnText}>{fitMode === 'contain' ? 'Fit' : 'Fill'}</Text>
            </Pressable>
            <Pressable style={styles.headerBtn} onPress={() => void toggleOrientation()}>
              {isLandscape ? <Minimize2 color="#cbd5e1" size={17} /> : <Maximize2 color="#cbd5e1" size={17} />}
            </Pressable>
            <Pressable style={styles.headerBtn} onPress={() => setShowRoomInfo(true)}>
              <Info color="#a5b4fc" size={17} />
            </Pressable>
            <Pressable style={styles.headerBtn} onPress={() => setShowParticipants(true)}>
              <Users color="#cbd5e1" size={17} />
            </Pressable>
          </View>
        </View>
      )}

      {!isFullscreen && mediaNotice && (
        <View style={styles.noticeBar}>
          <Text style={styles.noticeText}>{mediaNotice}</Text>
        </View>
      )}

      {/* Main Movie Stage (100% full screen edge-to-edge when fullscreen is active; tap to show/hide controls!) */}
      <Pressable style={styles.stage} onPress={handleFullscreenStagePress}>
        {remoteMovieTrack ? (
          <VideoView
            key={remoteMovieTrack.sid || remoteMovieTrack.mediaStream?.toURL?.() || 'movie'}
            style={styles.fullVideo}
            videoTrack={remoteMovieTrack}
            objectFit={fitMode}
            mirror={false}
            zOrder={0}
          />
        ) : localMovieUri && session.isHost ? (
          <Video
            ref={videoRef}
            source={{ uri: localMovieUri }}
            style={styles.fullVideo}
            resizeMode={fitMode === 'cover' ? ResizeMode.COVER : ResizeMode.CONTAIN}
            useNativeControls={false}
            shouldPlay
            isMuted={speakerMuted}
            onPlaybackStatusUpdate={(status: any) => {
              if (!status?.isLoaded) return;
              if (typeof status.durationMillis === 'number' && status.durationMillis > 0) {
                const dur = status.durationMillis / 1000;
                movieDurationRef.current = dur;
                setMovieDurationSec(dur);
              }
              if (!isDraggingSeekRef.current && typeof status.positionMillis === 'number') {
                setMovieTimeSec(status.positionMillis / 1000);
              }
            }}
          />
        ) : watchParty?.active && watchParty.sourceType === 'url' && watchParty.url ? (
          <Video
            ref={videoRef}
            source={{ uri: watchParty.url }}
            style={styles.fullVideo}
            resizeMode={fitMode === 'cover' ? ResizeMode.COVER : ResizeMode.CONTAIN}
            useNativeControls={!session.isHost ? false : !isFullscreen || controlsVisible}
            shouldPlay={watchParty.isPlaying}
            isMuted={speakerMuted}
          />
        ) : showMovieStage ? (
          <View style={styles.waitBox}>
            <ActivityIndicator color="#818cf8" size="large" />
            <Text style={styles.waitTitle}>Connecting to host’s live movie stream…</Text>
            <Text style={styles.waitSub}>No local file needed on your phone.</Text>
          </View>
        ) : (
          <View style={styles.waitBox}>
            <Film color="#818cf8" size={40} />
            <Text style={styles.waitTitle}>
              {session.isHost ? 'Ready to stream a movie' : 'Waiting for host to start a movie'}
            </Text>
            <Text style={styles.waitSub}>
              {session.isHost
                ? 'Choose a movie file from your phone or start from Windows Desktop.'
                : 'Movie video and audio appear here automatically — no download required.'}
            </Text>
            {session.isHost && (
              <Pressable style={styles.pickMovieBtn} onPress={() => void handleHostPickMovie()}>
                <Text style={styles.pickMovieText}>Choose Local Movie</Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Fullscreen Overlay Controls — auto-hide after 4 seconds; tap anywhere on video to bring them back */}
        {isFullscreen && controlsVisible && (
          <>
            <View style={styles.fsTopBar}>
              <View style={styles.fsRoomBadge}>
                <Text style={styles.fsRoomTitle} numberOfLines={1}>
                  {session.roomName}
                </Text>
                <Text style={styles.fsStatusDot}>{connected ? '●' : '○'}</Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {!session.isHost && (
                  <Pressable
                    style={styles.fsExitBtn}
                    onPress={() => {
                      revealControlsTemporarily();
                      setShowBufferModal(true);
                    }}
                  >
                    <Text style={styles.fsExitText}>
                      {qualityTier === 'auto' ? 'Auto' : qualityTier}
                    </Text>
                  </Pressable>
                )}
                <Pressable
                  style={styles.fsExitBtn}
                  onPress={() => {
                    revealControlsTemporarily();
                    setFitMode((m) => (m === 'contain' ? 'cover' : 'contain'));
                  }}
                >
                  <Text style={styles.fsExitText}>{fitMode === 'contain' ? 'Fit' : 'Fill'}</Text>
                </Pressable>
                <Pressable
                  style={styles.fsExitBtn}
                  onPress={() => void exitFullscreen()}
                >
                  <Minimize2 color="#fff" size={18} />
                  <Text style={styles.fsExitText}>Exit</Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.fsBottomContainer}>
              {renderTimelineBar(true)}
              <View style={styles.fsBottomBar}>
              <Pressable
                style={[styles.fsCtrlBtn, !micEnabled && styles.ctrlDanger]}
                onPress={() => {
                  revealControlsTemporarily();
                  void toggleMic();
                }}
              >
                {micEnabled ? <Mic color="#fff" size={20} /> : <MicOff color="#fff" size={20} />}
              </Pressable>

              <Pressable
                style={[styles.fsCtrlBtn, !camEnabled && styles.ctrlDanger]}
                onPress={() => {
                  revealControlsTemporarily();
                  void toggleCam();
                }}
              >
                {camEnabled ? <VideoIcon color="#fff" size={20} /> : <VideoOff color="#fff" size={20} />}
              </Pressable>

              <Pressable
                style={[styles.fsCtrlBtn, speakerMuted && styles.ctrlWarn]}
                onPress={() => {
                  revealControlsTemporarily();
                  void toggleSpeaker();
                }}
              >
                {speakerMuted ? <VolumeX color="#fff" size={20} /> : <Volume2 color="#fff" size={20} />}
              </Pressable>

              {session.isHost && (
                <Pressable
                  style={styles.fsCtrlBtn}
                  onPress={() => {
                    revealControlsTemporarily();
                    void handleHostPickMovie();
                  }}
                >
                  <Film color="#a5b4fc" size={20} />
                </Pressable>
              )}

              <Pressable
                style={styles.fsCtrlBtn}
                onPress={() => {
                  revealControlsTemporarily();
                  setShowParticipants(true);
                }}
              >
                <Users color="#fff" size={20} />
              </Pressable>

              <Pressable
                style={styles.fsCtrlBtn}
                onPress={() => void exitFullscreen()}
              >
                <Minimize2 color="#fff" size={20} />
              </Pressable>

              <Pressable
                style={[styles.fsCtrlBtn, styles.ctrlDanger]}
                onPress={handleLeaveOrClose}
              >
                <PhoneOff color="#fff" size={20} />
              </Pressable>
            </View>
            </View>
          </>
        )}

        {/* Fullscreen bottom-right ~5cm x 5cm host/participant PiP popup with X close button */}
        {isFullscreen && pipParticipant && !pipDismissed && (
          <View style={[styles.pipCard, { bottom: controlsVisible ? 128 : 20 }]}>
            {hasLivePipTrack ? (
              <VideoView
                key={`pip-${pipTrack.sid || pipParticipant.id}`}
                style={styles.pipVideo}
                videoTrack={pipTrack}
                mirror={false}
                objectFit="cover"
                zOrder={1}
              />
            ) : (
              <View style={styles.pipFallback}>
                <Text style={styles.pipInitials}>{getInitials(pipParticipant.displayName)}</Text>
              </View>
            )}
            <Pressable
              style={styles.pipCloseBtn}
              onPress={() => setPipDismissed(true)}
            >
              <X color="#fff" size={14} />
            </Pressable>
            <View style={styles.pipNameBar}>
              <Text style={styles.pipName} numberOfLines={1}>
                {pipParticipant.displayName}
                {!hasLivePipTrack ? ' · Cam Off' : ''}
              </Text>
            </View>
          </View>
        )}
        {isFullscreen && pipParticipant && pipDismissed && (
          <Pressable
            style={[styles.pipReopenBtn, { bottom: controlsVisible ? 128 : 20 }]}
            onPress={() => setPipDismissed(false)}
          >
            <Text style={styles.pipReopenText}>Show {pipParticipant.displayName}</Text>
          </Pressable>
        )}
      </Pressable>

      {/* Modern Timeline Seek Bar (non-fullscreen) */}
      {!isFullscreen && renderTimelineBar(false)}

      {/* Collapsible Horizontal Participant Strip (hidden in fullscreen) */}
      {!isFullscreen && (
        <View style={styles.strip}>
          <Pressable style={styles.stripHeader} onPress={() => setStripCollapsed((v) => !v)}>
            <Text style={styles.stripTitle}>
              You &amp; Participants ({otherParticipants.length})
            </Text>
            {stripCollapsed ? <ChevronUp color="#94a3b8" size={16} /> : <ChevronDown color="#94a3b8" size={16} />}
          </Pressable>

          {!stripCollapsed && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.stripScroll}>
              {/* Self card */}
              <View style={styles.thumbCard}>
                {camEnabled && localCamTrack ? (
                  <VideoView
                    key={localCamTrack.sid || 'self-cam'}
                    style={styles.thumbVideo}
                    videoTrack={localCamTrack}
                    mirror
                    objectFit="cover"
                    zOrder={1}
                  />
                ) : (
                  <View style={styles.avatarCircle}>
                    <Text style={styles.avatarText}>{getInitials(session.displayName)}</Text>
                  </View>
                )}
                <Text style={styles.thumbName} numberOfLines={1}>
                  {session.displayName} (You)
                </Text>
              </View>

              {otherParticipants.map((p) => {
                const track = remoteCamTracks[p.id];
                return (
                  <View key={p.id} style={styles.thumbCard}>
                    {track && p.camEnabled !== false ? (
                      <VideoView
                        key={track.sid || p.id}
                        style={styles.thumbVideo}
                        videoTrack={track}
                        mirror={false}
                        objectFit="cover"
                        zOrder={1}
                      />
                    ) : (
                      <View style={[styles.avatarCircle, { backgroundColor: '#312e81' }]}>
                        <Text style={styles.avatarText}>{getInitials(p.displayName)}</Text>
                      </View>
                    )}
                    <Text style={styles.thumbName} numberOfLines={1}>
                      {p.isHost ? '👑 ' : ''}
                      {p.displayName}
                    </Text>
                  </View>
                );
              })}
            </ScrollView>
          )}
        </View>
      )}

      {/* Touch-Friendly Bottom Toolbar (hidden in fullscreen — replaced by auto-hiding floating bar) */}
      {!isFullscreen && (
        <View style={styles.toolbar}>
          <Pressable
            style={[styles.ctrlBtn, !micEnabled && styles.ctrlDanger]}
            onPress={() => void toggleMic()}
          >
            {micEnabled ? <Mic color="#fff" size={22} /> : <MicOff color="#fff" size={22} />}
          </Pressable>

          <Pressable
            style={[styles.ctrlBtn, !camEnabled && styles.ctrlDanger]}
            onPress={() => void toggleCam()}
          >
            {camEnabled ? <VideoIcon color="#fff" size={22} /> : <VideoOff color="#fff" size={22} />}
          </Pressable>

          <Pressable
            style={[styles.ctrlBtn, speakerMuted && styles.ctrlWarn]}
            onPress={() => void toggleSpeaker()}
          >
            {speakerMuted ? <VolumeX color="#fff" size={22} /> : <Volume2 color="#fff" size={22} />}
          </Pressable>

          {session.isHost && (
            <Pressable style={styles.ctrlBtn} onPress={() => void handleHostPickMovie()}>
              <Film color="#a5b4fc" size={22} />
            </Pressable>
          )}

          <Pressable style={styles.ctrlBtn} onPress={() => setShowParticipants(true)}>
            <Users color="#fff" size={22} />
          </Pressable>

          <Pressable style={[styles.ctrlBtn, styles.ctrlDanger]} onPress={handleLeaveOrClose}>
            <PhoneOff color="#fff" size={22} />
          </Pressable>
        </View>
      )}

      {/* Quality & Data Saver Buffering Modal (participants) */}
      <Modal visible={showBufferModal} transparent animationType="fade" onRequestClose={() => setShowBufferModal(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Quality &amp; Buffering</Text>
              <Pressable onPress={() => setShowBufferModal(false)}>
                <X color="#94a3b8" size={20} />
              </Pressable>
            </View>

            <Text style={styles.metaLabel}>VIDEO QUALITY (HOST MAX: {hostMaxQuality.toUpperCase()})</Text>
            <View style={styles.pillRow}>
              <Pressable
                style={[styles.qPill, qualityTier === 'auto' && styles.qPillActive]}
                onPress={() => setQualityTier('auto')}
              >
                <Text style={styles.qPillText}>Auto</Text>
              </Pressable>
              {getAllowedMobileTiers(hostMaxQuality).map((t) => (
                <Pressable
                  key={t}
                  style={[styles.qPill, qualityTier === t && styles.qPillActive]}
                  onPress={() => setQualityTier(t)}
                >
                  <Text style={styles.qPillText}>{t}</Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.metaLabel}>BUFFERING &amp; DATA SAVER MODE</Text>
            {MOBILE_BUFFER_MODES.map((m) => (
              <Pressable
                key={m.mode}
                style={[styles.bufOption, bufferMode === m.mode && styles.bufOptionActive]}
                onPress={() => {
                  setBufferMode(m.mode);
                  if (m.mode === 'data-saver') setQualityTier('480p');
                }}
              >
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={styles.bufTitle}>{m.label}</Text>
                  <Text style={styles.bufRate}>~{m.approxMbPerMin} MB/min</Text>
                </View>
                <Text style={styles.bufDesc}>{m.desc}</Text>
              </Pressable>
            ))}

            <View style={styles.wifiRow}>
              <Text style={styles.bufTitle}>Wi-Fi only pre-buffer</Text>
              <Switch
                value={wifiOnly}
                onValueChange={setWifiOnly}
                trackColor={{ false: '#334155', true: '#4f46e5' }}
                thumbColor="#ffffff"
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* Room Info Modal */}
      <Modal visible={showRoomInfo} transparent animationType="fade" onRequestClose={() => setShowRoomInfo(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Room Details</Text>
              <Pressable onPress={() => setShowRoomInfo(false)}>
                <X color="#94a3b8" size={20} />
              </Pressable>
            </View>
            <Text style={styles.metaLabel}>ROOM NAME</Text>
            <Text style={styles.metaValue} selectable>{session.roomName}</Text>
            {session.hostPassword ? (
              <>
                <Text style={styles.metaLabel}>ROOM PASSWORD</Text>
                <Text style={styles.metaValue} selectable>{session.hostPassword}</Text>
              </>
            ) : (
              <Text style={styles.metaHint}>
                Password is only visible on the host device and never returned from the server.
              </Text>
            )}
          </View>
        </View>
      </Modal>

      {/* Participants Modal */}
      <Modal visible={showParticipants} transparent animationType="slide" onRequestClose={() => setShowParticipants(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Participants ({allParticipants.length})</Text>
              <Pressable onPress={() => setShowParticipants(false)}>
                <X color="#94a3b8" size={20} />
              </Pressable>
            </View>

            <ScrollView style={{ maxHeight: 340 }}>
              {allParticipants.map((p) => {
                const isSelf = p.id === session.participantId;
                return (
                  <View key={p.id} style={styles.personRow}>
                    <View style={styles.personAvatar}>
                      <Text style={styles.avatarText}>{getInitials(p.displayName)}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.personName}>
                        {p.displayName} {isSelf ? '(You)' : ''}
                      </Text>
                      <Text style={styles.personRole}>
                        {p.isHost ? 'Host' : 'Member'} · {p.micEnabled ? 'Mic On' : 'Muted'}
                      </Text>
                    </View>
                    {p.isHost && <Crown color="#fbbf24" size={16} />}
                    {session.isHost && !isSelf && (
                      <Pressable
                        style={styles.removeBtn}
                        onPress={() => socketRef.current?.emit('host:remove-participant', { targetParticipantId: p.id })}
                      >
                        <UserMinus color="#fda4af" size={16} />
                      </Pressable>
                    )}
                  </View>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#090d16' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
    backgroundColor: '#0b101d',
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  headerLogo: { width: 32, height: 32, borderRadius: 8 },
  roomTitle: { color: '#fff', fontSize: 15, fontWeight: '700', maxWidth: 170 },
  statusText: { color: '#94a3b8', fontSize: 11 },
  headerActions: { flexDirection: 'row', gap: 8 },
  headerBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fitBtn: {
    height: 36,
    paddingHorizontal: 11,
    borderRadius: 10,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fitBtnText: { color: '#e2e8f0', fontSize: 12, fontWeight: '700' },
  noticeBar: {
    backgroundColor: 'rgba(245,158,11,0.12)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(245,158,11,0.3)',
  },
  noticeText: { color: '#fde68a', fontSize: 11 },
  stage: { flex: 1, backgroundColor: '#04070d', alignItems: 'center', justifyContent: 'center' },
  fullVideo: { width: '100%', height: '100%' },
  waitBox: { alignItems: 'center', paddingHorizontal: 28, gap: 10 },
  waitTitle: { color: '#fff', fontSize: 16, fontWeight: '600', textAlign: 'center' },
  waitSub: { color: '#94a3b8', fontSize: 13, textAlign: 'center', lineHeight: 19 },
  pickMovieBtn: {
    backgroundColor: '#10b981',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 8,
  },
  pickMovieText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  strip: {
    backgroundColor: '#0d1322',
    borderTopWidth: 1,
    borderTopColor: '#1e293b',
  },
  stripHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  stripTitle: { color: '#cbd5e1', fontSize: 12, fontWeight: '600' },
  stripScroll: { paddingHorizontal: 12, paddingBottom: 10, gap: 10 },
  thumbCard: { width: 112, alignItems: 'center', gap: 4 },
  thumbVideo: { width: 112, height: 68, borderRadius: 12, overflow: 'hidden' },
  avatarCircle: {
    width: 112,
    height: 68,
    borderRadius: 12,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: '#fff', fontSize: 18, fontWeight: '700' },
  thumbName: { color: '#cbd5e1', fontSize: 11 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: 12,
    paddingHorizontal: 10,
    backgroundColor: '#0b101d',
    borderTopWidth: 1,
    borderTopColor: '#1e293b',
  },
  ctrlBtn: {
    width: 50,
    height: 50,
    borderRadius: 16,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlDanger: { backgroundColor: '#e11d48' },
  ctrlWarn: { backgroundColor: '#d97706' },
  fsTopBar: {
    position: 'absolute',
    top: 14,
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    zIndex: 20,
  },
  fsRoomBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(9,13,22,0.72)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  fsRoomTitle: { color: '#fff', fontSize: 13, fontWeight: '700', maxWidth: 220 },
  fsStatusDot: { color: '#34d399', fontSize: 11 },
  fsExitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(9,13,22,0.72)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  fsExitText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  fsBottomContainer: {
    position: 'absolute',
    bottom: 12,
    left: 16,
    right: 16,
    alignItems: 'center',
    gap: 8,
    zIndex: 20,
  },
  fsBottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(9,13,22,0.82)',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  timelineWrap: {
    width: '100%',
    backgroundColor: '#0b101d',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.08)',
  },
  timelineOverlay: {
    backgroundColor: 'rgba(9,13,22,0.72)',
    borderRadius: 14,
    borderTopWidth: 0,
    paddingVertical: 6,
  },
  timelinePreviewPill: {
    position: 'absolute',
    top: -22,
    backgroundColor: 'rgba(0,0,0,0.92)',
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    zIndex: 30,
  },
  timelinePreviewText: { color: '#fff', fontSize: 10, fontWeight: '700' },
  timelineTouch: {
    width: '100%',
    height: 28,
    justifyContent: 'center',
    position: 'relative',
  },
  timelineTrackBg: {
    width: '100%',
    height: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(156,163,175,0.55)',
    overflow: 'hidden',
  },
  timelineTrackPlayed: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: '#ef4444',
  },
  timelineThumb: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    marginLeft: -7,
    backgroundColor: '#ef4444',
    borderWidth: 2,
    borderColor: '#ffffff',
  },
  timelineThumbActive: {
    width: 18,
    height: 18,
    borderRadius: 9,
    marginLeft: -9,
  },
  timelineTimeText: {
    color: '#e2e8f0',
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
  },
  fsCtrlBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(30,41,59,0.9)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pipCard: {
    position: 'absolute',
    bottom: 128,
    right: 14,
    width: 140,
    height: 140,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#0d1322',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.3)',
    elevation: 24,
    zIndex: 40,
  },
  pipVideo: { width: '100%', height: '100%' },
  pipFallback: {
    flex: 1,
    backgroundColor: '#312e81',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pipInitials: { color: '#fff', fontSize: 28, fontWeight: '700' },
  pipCloseBtn: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(0,0,0,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 35,
  },
  pipNameBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(0,0,0,0.65)',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  pipName: { color: '#fff', fontSize: 10, fontWeight: '600' },
  pipReopenBtn: {
    position: 'absolute',
    bottom: 78,
    right: 14,
    backgroundColor: 'rgba(9,13,22,0.8)',
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    zIndex: 30,
  },
  pipReopenText: { color: '#e2e8f0', fontSize: 11, fontWeight: '600' },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8, marginBottom: 14 },
  qPill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: '#090d16',
    borderWidth: 1,
    borderColor: '#334155',
  },
  qPillActive: { backgroundColor: '#4f46e5', borderColor: '#6366f1' },
  qPillText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  bufOption: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#1e293b',
    backgroundColor: '#090d16',
    padding: 12,
    marginTop: 8,
  },
  bufOptionActive: { borderColor: '#6366f1', backgroundColor: 'rgba(79,70,229,0.18)' },
  bufTitle: { color: '#fff', fontSize: 13, fontWeight: '700' },
  bufRate: { color: '#34d399', fontSize: 11, fontWeight: '600' },
  bufDesc: { color: '#94a3b8', fontSize: 11, marginTop: 3 },
  wifiRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#1e293b',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#111827',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 20,
    padding: 20,
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  modalTitle: { color: '#fff', fontSize: 17, fontWeight: '700' },
  metaLabel: { color: '#94a3b8', fontSize: 11, fontWeight: '600', marginTop: 10 },
  metaValue: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
    backgroundColor: '#090d16',
    borderRadius: 10,
    padding: 12,
    marginTop: 4,
  },
  metaHint: { color: '#94a3b8', fontSize: 12, marginTop: 12, lineHeight: 18 },
  personRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  personAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#4f46e5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  personName: { color: '#fff', fontSize: 14, fontWeight: '600' },
  personRole: { color: '#94a3b8', fontSize: 12 },
  removeBtn: {
    width: 34,
    height: 34,
    borderRadius: 9,
    backgroundColor: 'rgba(244,63,94,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
