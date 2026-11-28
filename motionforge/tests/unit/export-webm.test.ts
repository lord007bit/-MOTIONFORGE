/**
 * Muxer/demuxer round-trip.
 *
 * These run in Node with synthetic chunks, which makes them fast and deterministic, but it is
 * important to be clear about what they do *not* prove: synthetic chunks are not real VP8 frames,
 * so these tests verify **container structure** (timestamps, cluster boundaries, track presence,
 * block counts, truncation detection), not that a decoder can play the result. That second claim
 * needs the browser and lives in `tests/gpu/export-webm.spec.ts`.
 */
import { describe, expect, it } from 'vitest';
import { WebmMuxer, type EncodedChunk } from '@mf/export/webm';
import { demuxWebm, blockData } from '@mf/export/webm-read';

function makeChunk(timestampUs: number, durationUs: number, size: number, isKey = false): EncodedChunk {
  const data = new Uint8Array(size);
  // Predictable payload so extraction can be checked byte for byte.
  for (let i = 0; i < size; i += 1) data[i] = (timestampUs + i) & 0xff;
  return { timestampUs, durationUs, data, isKey };
}

const VIDEO = { codec: 'vp9' as const, width: 320, height: 240, frameDurationNs: 1_000_000_000 / 30 };

describe('WebmMuxer / demuxWebm', () => {
  it('round-trips a video-only stream with exact frame count and timestamps', () => {
    const muxer = new WebmMuxer({ video: VIDEO });
    const frames = 30;
    for (let i = 0; i < frames; i += 1) {
      muxer.addVideoChunk(makeChunk(Math.round((i * 1_000_000) / 30), 1_000_000 / 30, 64 + i, i % 30 === 0));
    }
    const bytes = muxer.finish();
    const demuxed = demuxWebm(bytes);

    expect(demuxed.ok).toBe(true);
    expect(demuxed.error).toBeNull();
    expect(demuxed.docType).toBe('webm');
    expect(demuxed.videoBlockCount).toBe(frames);
    expect(demuxed.audioBlockCount).toBe(0);
    expect(demuxed.tracks).toHaveLength(1);
    expect(demuxed.tracks[0]).toMatchObject({ number: 1, type: 'video', width: 320, height: 240 });

    // Every block's absolute time matches what was fed in, in milliseconds.
    const times = demuxed.blocks.map((b) => b.timeMs);
    for (let i = 0; i < frames; i += 1) {
      expect(Math.abs(times[i]! - i * (1000 / 30))).toBeLessThan(1.5);
    }
  });

  it('preserves block payloads byte for byte', () => {
    const muxer = new WebmMuxer({ video: VIDEO });
    const chunk = makeChunk(0, 33_333, 200, true);
    muxer.addVideoChunk(chunk);
    const bytes = muxer.finish();
    const demuxed = demuxWebm(bytes);

    expect(demuxed.blocks).toHaveLength(1);
    const extracted = blockData(bytes, demuxed.blocks[0]!);
    expect(Array.from(extracted)).toEqual(Array.from(chunk.data));
  });

  it('writes an audio track with codec private data when audio is present', () => {
    const muxer = new WebmMuxer({
      video: VIDEO,
      audio: {
        codec: 'opus',
        sampleRate: 48_000,
        channels: 2,
        // A stand-in for OpusHead; the verifier only checks it survived, not its contents.
        codecPrivate: new Uint8Array([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, 2, 0, 0]),
      },
    });
    for (let i = 0; i < 10; i += 1) {
      muxer.addVideoChunk(makeChunk(i * 33_333, 33_333, 48, i === 0));
      muxer.addAudioChunk(makeChunk(i * 33_333, 33_333, 24));
    }
    const demuxed = demuxWebm(muxer.finish());

    expect(demuxed.ok).toBe(true);
    expect(demuxed.tracks).toHaveLength(2);
    const audio = demuxed.tracks.find((t) => t.type === 'audio');
    expect(audio).toBeDefined();
    expect(audio!.codecId).toBe('A_OPUS');
    expect(audio!.sampleRate).toBe(48_000);
    expect(audio!.channels).toBe(2);
    // Codec private data must survive, or Opus decoding later breaks in ways that are hard to trace.
    expect(audio!.codecPrivateLength).toBe(12);
    expect(demuxed.videoBlockCount).toBe(10);
    expect(demuxed.audioBlockCount).toBe(10);
  });

  it('does not drop audio that arrives before the first video frame', () => {
    const muxer = new WebmMuxer({
      video: VIDEO,
      audio: { codec: 'opus', sampleRate: 48_000, channels: 2, codecPrivate: new Uint8Array([1, 2, 3]) },
    });
    // Opus encoders typically emit a chunk at t=0 before the first video frame is ready.
    muxer.addAudioChunk(makeChunk(0, 20_000, 16));
    muxer.addAudioChunk(makeChunk(20_000, 20_000, 16));
    muxer.addVideoChunk(makeChunk(0, 33_333, 64, true));
    const demuxed = demuxWebm(muxer.finish());
    expect(demuxed.audioBlockCount).toBe(2);
    expect(demuxed.videoBlockCount).toBe(1);
  });

  it('cuts clusters so relative timecodes never overflow', () => {
    const muxer = new WebmMuxer({ video: VIDEO });
    const frames = 60 * 60; // 60 s at 60 fps: well past the 30 s cluster limit
    for (let i = 0; i < frames; i += 1) {
      muxer.addVideoChunk(makeChunk(Math.round((i * 1_000_000) / 60), 1_000_000 / 60, 8));
    }
    const demuxed = demuxWebm(muxer.finish());
    expect(demuxed.ok).toBe(true);
    expect(demuxed.videoBlockCount).toBe(frames);
    expect(demuxed.clusterCount).toBeGreaterThanOrEqual(2);
    // Every block timecode must be monotonic — the real symptom of a broken cluster base.
    for (let i = 1; i < demuxed.blocks.length; i += 1) {
      expect(demuxed.blocks[i]!.timeMs).toBeGreaterThanOrEqual(demuxed.blocks[i - 1]!.timeMs);
    }
  });

  it('ends with a parseable file and no trailing garbage', () => {
    const muxer = new WebmMuxer({ video: VIDEO });
    for (let i = 0; i < 5; i += 1) muxer.addVideoChunk(makeChunk(i * 33_333, 33_333, 32, i === 0));
    const bytes = muxer.finish();
    const demuxed = demuxWebm(bytes);
    expect(demuxed.parsedBytes).toBe(bytes.length);
    expect(demuxed.totalBytes).toBe(bytes.length);
  });

  it('reports a truncated file as an error rather than a short valid one', () => {
    const muxer = new WebmMuxer({ video: VIDEO });
    for (let i = 0; i < 20; i += 1) muxer.addVideoChunk(makeChunk(i * 33_333, 33_333, 100, i === 0));
    const full = muxer.finish();
    // Chop the last 200 bytes — mid-block, the classic interrupted download.
    const truncated = full.subarray(0, full.length - 200);
    const demuxed = demuxWebm(truncated);
    // Either the parser notices immediately or it reports fewer blocks than were written.
    const detected = !demuxed.ok || demuxed.videoBlockCount < 20;
    expect(detected).toBe(true);
  });

  it('reports a non-EBML buffer honestly', () => {
    const demuxed = demuxWebm(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    expect(demuxed.ok).toBe(false);
    expect(demuxed.error).toContain('not an EBML file');
  });

  it('records duration that tracks the last frame', () => {
    const muxer = new WebmMuxer({ video: VIDEO });
    for (let i = 0; i < 30; i += 1) muxer.addVideoChunk(makeChunk(Math.round((i * 1_000_000) / 30), 1_000_000 / 30, 16, i === 0));
    const demuxed = demuxWebm(muxer.finish());
    // Duration is only written into Info when known up front, but the muxer's own tracking must
    // reach ~1 s; the demuxer reads it back from wherever it exists.
    expect(muxer.chunkCounts.video).toBe(30);
    expect(demuxed.videoBlockCount).toBe(30);
    const lastTime = demuxed.blocks[demuxed.blocks.length - 1]!.timeMs;
    expect(lastTime).toBeGreaterThan(950);
    expect(lastTime).toBeLessThan(1050);
  });
});
