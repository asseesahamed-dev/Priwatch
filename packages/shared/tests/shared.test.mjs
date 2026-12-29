import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFfmpegHlsArgs,
  buildFfprobeArgs,
  computeAdaptiveQualityTier,
  computeSyncAction,
  computeTargetPlaybackTime,
  formatBitrate,
  formatClock,
  formatDataBytes,
  getInitials,
  isValidHttpUrl,
  needsAudioTranscode,
  needsVideoTranscode,
  normalizeRoomKey,
  validateCreateRoomInput,
  validateJoinRoomInput,
} from '../dist/index.js';

test('room validation accepts valid inputs and rejects bad ones', () => {
  assert.equal(normalizeRoomKey('  Friday Night  '), 'friday night');
  assert.equal(isValidHttpUrl('https://example.com/movie.mp4'), true);
  assert.equal(isValidHttpUrl('javascript:alert(1)'), false);
  assert.equal(isValidHttpUrl('file:///C:/movie.mp4'), false);

  assert.equal(
    validateCreateRoomInput({ roomName: 'MovieNight', password: 'secret', displayName: 'Host' }).ok,
    true
  );
  assert.equal(
    validateCreateRoomInput({ roomName: 'A', password: 'secret', displayName: 'Host' }).ok,
    false
  );
  assert.equal(
    validateCreateRoomInput({ roomName: 'MovieNight', password: '12', displayName: 'Host' }).ok,
    false
  );
  assert.equal(
    validateJoinRoomInput({ roomName: 'MovieNight', password: 'secret', displayName: 'Guest' }).ok,
    true
  );
  assert.equal(
    validateJoinRoomInput({ roomName: '', password: 'secret', displayName: 'Guest' }).ok,
    false
  );
});

test('sync math holds tiny drift, nudges small drift, and seeks large drift', () => {
  const base = { currentTime: 100, isPlaying: true, playbackRate: 1, updatedAt: 10_000 };
  assert.ok(Math.abs(computeTargetPlaybackTime(base, 12_000, 100) - 102.1) < 0.001);

  const hold = computeSyncAction(base, 101.95, 12_000, 100);
  assert.equal(hold.type, 'hold');
  assert.equal(hold.status, 'synced');

  const nudgeAhead = computeSyncAction(base, 101.1, 12_000, 100);
  assert.equal(nudgeAhead.type, 'nudge');
  assert.ok(nudgeAhead.playbackRate > 1);

  const nudgeBehind = computeSyncAction(base, 103.1, 12_000, 100);
  assert.equal(nudgeBehind.type, 'nudge');
  assert.ok(nudgeBehind.playbackRate < 1);

  const seek = computeSyncAction(base, 95, 12_000, 100);
  assert.equal(seek.type, 'seek');
  assert.ok(Math.abs(seek.targetTime - 102.1) < 0.001);
});

test('adaptive quality drops promptly on poor network and recovers cautiously', () => {
  assert.equal(computeAdaptiveQualityTier('1080p', 300, 0.5, 0), '480p');
  assert.equal(computeAdaptiveQualityTier('1080p', 90, 6.0, 0), '480p');
  assert.equal(computeAdaptiveQualityTier('1080p', 180, 1.0, 0), '720p');
  assert.equal(computeAdaptiveQualityTier('720p', 80, 0.2, 3), '720p');
  assert.equal(computeAdaptiveQualityTier('720p', 80, 0.2, 6), '1080p');
  assert.equal(computeAdaptiveQualityTier('480p', 80, 0.2, 6), '720p');
});

test('FFmpeg builders remux H.264/AAC directly and transcode MKV/HEVC cleanly', () => {
  assert.equal(needsVideoTranscode({ videoCodec: 'h264', height: 720 }, '720p'), false);
  assert.equal(needsVideoTranscode({ videoCodec: 'hevc', height: 720 }, '720p'), true);
  assert.equal(needsVideoTranscode({ videoCodec: 'h264', height: 1080 }, '480p'), true);
  assert.equal(needsAudioTranscode({ audioCodec: 'aac' }), false);
  assert.equal(needsAudioTranscode({ audioCodec: 'ac3' }), true);

  const remuxArgs = buildFfmpegHlsArgs({
    inputPath: 'C:/movies/film.mp4',
    outputDir: 'C:/tmp/hls',
    tier: '720p',
    probe: { videoCodec: 'h264', audioCodec: 'aac', height: 720 },
  });
  assert.ok(remuxArgs.includes('copy'));
  assert.ok(!remuxArgs.includes('libx264'));

  const transcodeArgs = buildFfmpegHlsArgs({
    inputPath: 'C:/movies/film.mkv',
    outputDir: 'C:/tmp/hls',
    tier: '480p',
    startTimeSec: 120,
    probe: { videoCodec: 'hevc', audioCodec: 'ac3', height: 1080 },
  });
  assert.ok(transcodeArgs.includes('libx264'));
  assert.ok(transcodeArgs.includes('1000k'));
  assert.ok(transcodeArgs.includes('aac'));
  assert.ok(transcodeArgs.includes('-ss'));

  assert.deepEqual(buildFfprobeArgs('film.mkv').slice(-1), ['film.mkv']);
});

test('formatting helpers behave cleanly', () => {
  assert.equal(formatClock(3661), '1:01:01');
  assert.equal(formatClock(125), '02:05');
  assert.equal(formatDataBytes(512 * 1024), '512 KB');
  assert.equal(formatDataBytes(12.5 * 1024 * 1024), '12.5 MB');
  assert.equal(formatBitrate(2000), '2.00 Mbps');
  assert.equal(formatBitrate(420), '420 kbps');
  assert.equal(getInitials('Assees Singh'), 'AS');
});
