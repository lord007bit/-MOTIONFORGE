/**
 * R7.3 — the MP4 muxer, its reader, and the codec configuration records.
 *
 * Synthetic chunks, like `export-webm.test.ts`: these prove **container structure** (box layout,
 * sample tables, timing, configuration records, refusals), not that a decoder plays the result.
 * The decode-back claim is browser-side, in `tests/e2e/export-mp4.spec.ts` and J5.
 *
 * The AV1 sequence headers below are the first bytes Chromium 147's AV1 encoder produced for a
 * 1920 × 1080 and a 3840 × 2160 key frame (R7.1 probe): WebCodecs gives AV1 no description, so
 * the av1C written into the file is built from exactly these bytes.
 */
import { describe, expect, it } from 'vitest';
import {
  Mp4Muxer,
  demuxMp4,
  blockData,
  verifyVideo,
  WebmMuxer,
  buildOpusHead,
  h264Level,
  vp9Level,
  av1Level,
  codecStringCandidates,
  parseAv1SequenceHeader,
  av1ConfigFromKeyFrame,
  av1CodecString,
  stripAv1TemporalDelimiters,
  dOpsFromOpusHead,
  dOpsPreSkip,
  aacAudioSpecificConfig,
  vp9Config,
  vp9CodecString,
  avcCodecString,
  type Mp4Chunk,
} from '@mf/export';

const hex = (text: string): Uint8Array => Uint8Array.from(text.match(/../g)!.map((b) => parseInt(b, 16)));

/**
 * Temporal delimiter, then the 1080p sequence header OBU as Chromium wrote it, then a stand-in
 * frame OBU (type 6, 4 payload bytes): the real frame OBU runs on for kilobytes.
 */
const AV1_1080_KEY = hex('12000a0e00000042abbfc374068830303020' + '320401020304');
const AV1_2160_SEQ_PAYLOAD = hex('00000062efbfe1bd01a20c0c0c08');
/** The avcC Chromium 147's H.264 encoder returned for High 4.0 at 1080p (R7.1 probe). */
const AVCC_1080 = hex('01640c28ffe1001467640c28ac18d00f0044fcb3506060607844235001000468ce3c80fdf8f800');

const FPS = 30;
const frameUs = (i: number): number => Math.round((i * 1_000_000) / FPS);

function payload(seed: number, size: number): Uint8Array {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) data[i] = (seed * 31 + i) & 0xff;
  return data;
}

function videoChunk(i: number, keyEvery = 10, extra: Partial<Mp4Chunk> = {}): Mp4Chunk {
  return { timestampUs: frameUs(i), durationUs: 33_333, data: payload(i, 40 + i), isKey: i % keyEvery === 0, ...extra };
}

/** 30 frames of "VP9" with 20 ms Opus packets interleaved, the way `exportVideo` submits them. */
function vp9OpusFile(frames = 30, offsetLimitForTests?: number): { bytes: Uint8Array; videoData: Uint8Array[] } {
  const muxer = new Mp4Muxer({
    video: { codec: 'vp9', codecString: 'vp09.00.40.08', width: 320, height: 180, fps: FPS },
    audio: { codec: 'opus', sampleRate: 48_000, channels: 2 },
    ...(offsetLimitForTests === undefined ? {} : { offsetLimitForTests }),
  });
  muxer.setAudioCodecPrivate(buildOpusHead(48_000, 2));
  const videoData: Uint8Array[] = [];
  let audioUs = 0;
  let packet = 0;
  for (let i = 0; i < frames; i += 1) {
    const chunk = videoChunk(i);
    videoData.push(chunk.data);
    muxer.addVideoChunk(chunk);
    while (audioUs < frameUs(i + 1)) {
      muxer.addAudioChunk({ timestampUs: audioUs, durationUs: 20_000, data: payload(1000 + packet, 3), isKey: true });
      audioUs += 20_000;
      packet += 1;
    }
  }
  return { bytes: muxer.finish(), videoData };
}

const fourccAt = (bytes: Uint8Array, offset: number): string => String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
const sizeAt = (bytes: Uint8Array, offset: number): number => new DataView(bytes.buffer, bytes.byteOffset).getUint32(offset);

describe('codec strings at the right level', () => {
  it('chooses the lowest H.264 level that admits the size and rate', () => {
    expect(h264Level(1280, 720, 30)).toBe(31);
    expect(h264Level(1920, 1080, 30)).toBe(40);
    expect(h264Level(1920, 1080, 60)).toBe(42);
    expect(h264Level(3840, 2160, 30)).toBe(51);
    expect(h264Level(320, 180, 30)).toBe(30);
  });

  it('offers High, then Main, then Constrained Baseline for H.264 at that level', () => {
    expect(codecStringCandidates('h264', 1920, 1080, 30)).toEqual(['avc1.640028', 'avc1.4d4028', 'avc1.42e028']);
  });

  it('chooses VP9 and AV1 levels from the picture size', () => {
    expect(vp9Level(1920, 1080, 30)).toBe(40);
    expect(vp9Level(3840, 2160, 30)).toBe(50);
    expect(av1Level(1920, 1080, 30)).toBe(8);
    expect(av1Level(3840, 2160, 30)).toBe(12);
    expect(codecStringCandidates('vp9', 1920, 1080, 30)).toEqual(['vp09.00.40.08']);
    expect(codecStringCandidates('av1', 3840, 2160, 30)).toEqual(['av01.0.12M.08']);
  });
});

describe('configuration records', () => {
  it('parses the AV1 sequence headers Chromium writes, at 1080p and 2160p', () => {
    const obus = AV1_1080_KEY.subarray(4, 18);
    const hd = parseAv1SequenceHeader(obus);
    expect(hd).toMatchObject({ seqProfile: 0, seqLevelIdx0: 8, seqTier0: 0, highBitdepth: 0, monochrome: 0, chromaSubsamplingX: 1, chromaSubsamplingY: 1, maxFrameWidth: 1920, maxFrameHeight: 1080 });
    const uhd = parseAv1SequenceHeader(AV1_2160_SEQ_PAYLOAD);
    expect(uhd).toMatchObject({ seqLevelIdx0: 12, maxFrameWidth: 3840, maxFrameHeight: 2160 });
  });

  it('builds av1C from the key frame: marker, profile/level, colour format, then the sequence header OBU', () => {
    const av1C = av1ConfigFromKeyFrame(AV1_1080_KEY);
    expect(av1C[0]).toBe(0x81);
    expect(av1C[1]).toBe((0 << 5) | 8);
    expect(av1C[2]).toBe(0b0000_1100); // tier 0, 8-bit, not mono, 4:2:0, position 0
    expect(Array.from(av1C.subarray(4))).toEqual(Array.from(AV1_1080_KEY.subarray(2, 18)));
    expect(av1CodecString(av1C)).toBe('av01.0.08M.08');
  });

  it('refuses an AV1 key frame without a sequence header rather than writing an empty av1C', () => {
    expect(() => av1ConfigFromKeyFrame(hex('1200' + '3203050607'))).toThrow(/sequence header/);
  });

  it('strips temporal delimiters from AV1 samples and keeps every other OBU', () => {
    const stripped = stripAv1TemporalDelimiters(AV1_1080_KEY.subarray(0, 18));
    expect(Array.from(stripped)).toEqual(Array.from(AV1_1080_KEY.subarray(2, 18)));
  });

  it('converts OpusHead (little-endian) to dOps (big-endian, version 0)', () => {
    const dOps = dOpsFromOpusHead(buildOpusHead(48_000, 2));
    expect(Array.from(dOps)).toEqual([0, 2, 0x01, 0x38, 0x00, 0x00, 0xbb, 0x80, 0, 0, 0]);
    expect(dOpsPreSkip(dOps)).toBe(312);
  });

  it('builds an AAC-LC AudioSpecificConfig and VP9 / H.264 codec strings that round-trip', () => {
    expect(Array.from(aacAudioSpecificConfig(48_000, 2))).toEqual([0x11, 0x90]);
    expect(Array.from(aacAudioSpecificConfig(44_100, 1))).toEqual([0x12, 0x08]);
    expect(vp9CodecString(vp9Config('vp09.00.40.08'))).toBe('vp09.00.40.08');
    expect(avcCodecString(AVCC_1080)).toBe('avc1.640c28');
  });
});

describe('Mp4Muxer → demuxMp4', () => {
  it('writes ftyp, then moov, then mdat (faststart), with brands for the codec', () => {
    const { bytes } = vp9OpusFile();
    expect(fourccAt(bytes, 0)).toBe('ftyp');
    const moovAt = sizeAt(bytes, 0);
    expect(fourccAt(bytes, moovAt)).toBe('moov');
    const mdatAt = moovAt + sizeAt(bytes, moovAt);
    expect(fourccAt(bytes, mdatAt)).toBe('mdat');
    expect(mdatAt + sizeAt(bytes, mdatAt)).toBe(bytes.length);
    const demuxed = demuxMp4(bytes);
    expect(demuxed.ok, demuxed.error ?? '').toBe(true);
    expect(demuxed.majorBrand).toBe('isom');
    expect(demuxed.compatibleBrands).toEqual(['isom', 'iso2', 'mp41']);
    expect(demuxed.moovBeforeMdat).toBe(true);
  });

  it('round-trips a VP9 + Opus file: tracks, records, frame count, times, key frames and payloads', () => {
    const { bytes, videoData } = vp9OpusFile();
    const demuxed = demuxMp4(bytes);
    expect(demuxed.ok, demuxed.error ?? '').toBe(true);
    const video = demuxed.tracks.find((t) => t.type === 'video')!;
    const audio = demuxed.tracks.find((t) => t.type === 'audio')!;
    expect(video).toMatchObject({ codecId: 'vp09', width: 320, height: 180, codecString: 'vp09.00.40.08', timescale: 90_000, colour: { primaries: 1, transfer: 1, matrix: 1, fullRange: false } });
    expect(audio).toMatchObject({ codecId: 'Opus', sampleRate: 48_000, channels: 2, codecString: 'opus', timescale: 48_000, editMediaTime: 312 });
    expect(Array.from(audio.codecConfig!)).toEqual([0, 2, 0x01, 0x38, 0x00, 0x00, 0xbb, 0x80, 0, 0, 0]);

    const videoBlocks = demuxed.blocks.filter((b) => b.track === video.number);
    expect(demuxed.videoBlockCount).toBe(30);
    expect(videoBlocks.map((b) => Math.round(b.timeMs * 1000) / 1000)).toEqual(Array.from({ length: 30 }, (_, i) => Math.round((i * 3000 / 90) * 1000) / 1000));
    expect(videoBlocks.map((b, i) => (b.isKey ? i : -1)).filter((i) => i >= 0)).toEqual([0, 10, 20]);
    videoBlocks.forEach((block, i) => expect(Array.from(blockData(bytes, block))).toEqual(Array.from(videoData[i]!)));

    // The edit list skips Opus's pre-skip: the first packet is presented 6.5 ms before frame 0.
    const audioBlocks = demuxed.blocks.filter((b) => b.track === audio.number);
    expect(audioBlocks[0]!.timeMs).toBeCloseTo(-6.5, 5);
    expect(audioBlocks[1]!.timeMs - audioBlocks[0]!.timeMs).toBeCloseTo(20, 5);
    expect(demuxed.durationMs).toBe(1000);
  });

  it('stores H.264 with the encoder\'s avcC and AAC with an esds the reader turns back into mp4a.40.2', () => {
    const muxer = new Mp4Muxer({
      video: { codec: 'h264', codecString: 'avc1.640028', width: 1920, height: 1080, fps: FPS },
      audio: { codec: 'aac', sampleRate: 48_000, channels: 2 },
    });
    muxer.addVideoChunk(videoChunk(0, 10, { description: AVCC_1080 }));
    for (let i = 1; i < 5; i += 1) muxer.addVideoChunk(videoChunk(i));
    for (let k = 0; k < 8; k += 1) muxer.addAudioChunk({ timestampUs: Math.round((k * 1024 * 1e6) / 48_000), durationUs: Math.round((1024 * 1e6) / 48_000), data: payload(k, 9), isKey: true });
    const demuxed = demuxMp4(muxer.finish());
    expect(demuxed.ok, demuxed.error ?? '').toBe(true);
    expect(demuxed.compatibleBrands).toContain('avc1');
    const video = demuxed.tracks.find((t) => t.type === 'video')!;
    expect(video.codecId).toBe('avc1');
    expect(Array.from(video.codecConfig!)).toEqual(Array.from(AVCC_1080));
    const audio = demuxed.tracks.find((t) => t.type === 'audio')!;
    expect(audio).toMatchObject({ codecId: 'mp4a', codecString: 'mp4a.40.2', editMediaTime: 0 });
    expect(Array.from(audio.codecConfig!)).toEqual([0x11, 0x90]);
    expect(muxer.audioCodecPrivateSource()).toBe('synthesised');
  });

  it('stores AV1 with an av1C built from the first key frame and no temporal delimiters in the samples', () => {
    const muxer = new Mp4Muxer({ video: { codec: 'av1', codecString: 'av01.0.04M.08', width: 1920, height: 1080, fps: FPS } });
    muxer.addVideoChunk({ timestampUs: 0, durationUs: 33_333, data: AV1_1080_KEY, isKey: true });
    muxer.addVideoChunk({ timestampUs: frameUs(1), durationUs: 33_333, data: hex('1200' + '3203050607'), isKey: false });
    const bytes = muxer.finish();
    const demuxed = demuxMp4(bytes);
    expect(demuxed.ok, demuxed.error ?? '').toBe(true);
    expect(demuxed.compatibleBrands).toContain('av01');
    const video = demuxed.tracks[0]!;
    // The level is the one the bitstream declares (4.0), not the one in the encoder's string.
    expect(video.codecString).toBe('av01.0.08M.08');
    expect(Array.from(blockData(bytes, demuxed.blocks[0]!))).toEqual(Array.from(AV1_1080_KEY.subarray(2)));
    expect(Array.from(blockData(bytes, demuxed.blocks[1]!))).toEqual(Array.from(hex('3203050607')));
  });

  it('keeps one offset per sample, each inside mdat, in arrival order', () => {
    const { bytes } = vp9OpusFile(6);
    const demuxed = demuxMp4(bytes);
    const sorted = [...demuxed.blocks].sort((a, b) => a.dataOffset - b.dataOffset);
    const moovEnd = sizeAt(bytes, 0) + sizeAt(bytes, sizeAt(bytes, 0));
    expect(sorted[0]!.dataOffset).toBe(moovEnd + 8);
    for (let i = 1; i < sorted.length; i += 1) expect(sorted[i]!.dataOffset).toBe(sorted[i - 1]!.dataOffset + sorted[i - 1]!.size);
    expect(sorted[sorted.length - 1]!.dataOffset + sorted[sorted.length - 1]!.size).toBe(bytes.length);
    // Interleaved: the first audio packet comes right after the first video frame.
    expect(demuxed.blocks.find((b) => b.track === 2)!.dataOffset).toBe(sorted[1]!.dataOffset);
  });

  it('refuses what it cannot store correctly, with a sentence', () => {
    const vp9 = (): Mp4Muxer => new Mp4Muxer({ video: { codec: 'vp9', codecString: 'vp09.00.40.08', width: 64, height: 64, fps: FPS } });
    const delta = vp9();
    expect(() => delta.addVideoChunk(videoChunk(1))).toThrow(/first video chunk is not a key frame/);
    const reordered = vp9();
    reordered.addVideoChunk(videoChunk(0));
    reordered.addVideoChunk(videoChunk(2));
    expect(() => reordered.addVideoChunk(videoChunk(1))).toThrow(/no composition offsets/);
    const silent = vp9();
    expect(() => silent.addAudioChunk({ timestampUs: 0, durationUs: 20_000, data: payload(0, 3), isKey: true })).toThrow(/declared without audio/);
    const h264 = new Mp4Muxer({ video: { codec: 'h264', codecString: 'avc1.640028', width: 64, height: 64, fps: FPS } });
    expect(() => h264.addVideoChunk(videoChunk(0))).toThrow(/avcC/);
    expect(() => vp9().finish()).toThrow(/no video chunks/);
  });
});

describe('demuxMp4 on broken input', () => {
  it('reports a truncated file instead of throwing', () => {
    const { bytes } = vp9OpusFile();
    const result = demuxMp4(bytes.subarray(0, bytes.length - 100));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/truncated|past the end/);
  });

  it('switches to 64-bit chunk offsets (co64) and a large mdat when offsets would pass the 32-bit limit', () => {
    const narrow = vp9OpusFile(10);
    const wide = vp9OpusFile(10, 64);
    const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);
    expect(text(narrow.bytes)).toContain('stco');
    expect(text(narrow.bytes)).not.toContain('co64');
    expect(text(wide.bytes)).toContain('co64');
    expect(text(wide.bytes)).not.toContain('stco');
    const demuxed = demuxMp4(wide.bytes);
    expect(demuxed.ok, demuxed.error ?? '').toBe(true);
    expect(demuxed.videoBlockCount).toBe(10);
    for (let i = 0; i < 10; i += 1) {
      expect(Array.from(blockData(wide.bytes, demuxed.blocks.filter((b) => b.track === 1)[i]!))).toEqual(Array.from(wide.videoData[i]!));
    }
  });

  it('names the box that was cut when the file ends inside the sample table', () => {
    const { bytes } = vp9OpusFile();
    const result = demuxMp4(bytes.subarray(0, 120));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/the moov box at byte \d+ runs past the end of the file/);
  });

  it('does not take a WebM for an MP4', () => {
    const webm = new WebmMuxer({ video: { codec: 'vp9', width: 64, height: 64 } });
    webm.addVideoChunk({ timestampUs: 0, durationUs: 33_333, data: payload(0, 10), isKey: true });
    const result = demuxMp4(webm.finish());
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/ftyp/);
  });
});

describe('verifyVideo with container: mp4', () => {
  const expectation = { container: 'mp4' as const, frameCount: 30, fps: FPS, width: 320, height: 180, expectAudio: true, videoCodecId: 'vp09', audioCodecId: 'Opus' };

  it('passes a correct file on every structural check, and says the pixel check was skipped', async () => {
    const report = await verifyVideo(vp9OpusFile().bytes, expectation);
    const failed = report.checks.filter((c) => c.status === 'fail');
    expect(failed, JSON.stringify(failed)).toEqual([]);
    const names = report.checks.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['container is MP4', 'sample table precedes the media data', 'frame count matches', 'duration matches the request', 'audio and video start together', 'audio covers the picture']));
    expect(report.checks.find((c) => c.name === 'sampled frames decode')?.status).toBe('skip');
  });

  it('fails a file with a dropped frame, and a WebM handed in as an MP4', async () => {
    const dropped = await verifyVideo(vp9OpusFile(29).bytes, expectation);
    expect(dropped.checks.find((c) => c.name === 'frame count matches')?.status).toBe('fail');
    const webm = new WebmMuxer({ video: { codec: 'vp9', width: 320, height: 180 } });
    webm.addVideoChunk({ timestampUs: 0, durationUs: 33_333, data: payload(0, 10), isKey: true });
    const wrong = await verifyVideo(webm.finish(), expectation);
    expect(wrong.ok).toBe(false);
    expect(wrong.checks[0]).toMatchObject({ name: 'container parses', status: 'fail' });
  });
});
