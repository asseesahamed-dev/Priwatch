import { useEffect, useState } from 'react';

/**
 * Monitors real microphone audio RMS level using Web Audio API AnalyserNode.
 * Never fakes speaking activity — returns 0 when muted or no audio track exists.
 */
export function useAudioLevel(stream: MediaStream | null, active: boolean): {
  level: number;
  isSpeaking: boolean;
} {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!stream || !active) {
      setLevel(0);
      return;
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0 || !audioTracks.some((t) => t.readyState === 'live' && t.enabled)) {
      setLevel(0);
      return;
    }

    let audioContext: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let rafId = 0;
    let cancelled = false;

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      audioContext = new AudioCtx();
      // Resume if suspended (mobile browsers may require user gesture)
      if (audioContext.state === 'suspended') {
        void audioContext.resume().catch(() => {});
      }

      const audioOnlyStream = new MediaStream(audioTracks);
      source = audioContext.createMediaStreamSource(audioOnlyStream);
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      let lastUpdate = 0;

      const tick = (now: number) => {
        if (cancelled || !analyser) return;
        if (now - lastUpdate > 65) {
          analyser.getByteTimeDomainData(data);
          let sumSquares = 0;
          for (let i = 0; i < data.length; i += 1) {
            const normalized = (data[i] - 128) / 128;
            sumSquares += normalized * normalized;
          }
          const rms = Math.sqrt(sumSquares / data.length);
          const scaled = Math.min(1, rms * 4.5);
          setLevel(scaled);
          lastUpdate = now;
        }
        rafId = requestAnimationFrame(tick);
      };

      rafId = requestAnimationFrame(tick);
    } catch {
      setLevel(0);
    }

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      try {
        source?.disconnect();
      } catch {
        // noop
      }
      try {
        analyser?.disconnect();
      } catch {
        // noop
      }
      if (audioContext && audioContext.state !== 'closed') {
        void audioContext.close().catch(() => {});
      }
    };
  }, [stream, active]);

  return {
    level,
    isSpeaking: active && level > 0.12,
  };
}
