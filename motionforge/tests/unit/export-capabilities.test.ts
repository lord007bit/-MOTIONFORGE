/**
 * R7.1 — the capability matrix, with stubbed encoders (supported and unsupported) — and R7.3's
 * MP4 job path through the runner with fake WebCodecs encoders.
 *
 * The matrix is measured, never assumed: these stubs stand in for three real browsers — one that
 * encodes everything (branded Chrome on macOS/Windows), the Linux Chromium shape R7.1 measured
 * (H.264 yes, AAC no), and one with no encoders at all — and check what the export dialog would be
 * told in each, including the sentence for every option it must show disabled.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCapabilityMatrix,
  createJobRunner,
  demuxMp4,
  detectEncodingCapabilities,
  preferredCombination,
  type EncodingCapabilities,
  type ExportJob,
  type ExportSettings,
  type FrameSource,
  type RenderedFrame,
} from '@mf/export';

type Globals = { VideoEncoder?: unknown; AudioEncoder?: unknown; VideoFrame?: unknown; AudioData?: unknown };
const g = globalThis as Globals;
const saved: Globals = { VideoEncoder: g.VideoEncoder, AudioEncoder: g.AudioEncoder, VideoFrame: g.VideoFrame, AudioData: g.AudioData };
afterEach(() => {
  for (const key of Object.keys(saved) as (keyof Globals)[]) {
    if (saved[key] === undefined) delete g[key];
    else g[key] = saved[key];
  }
});

/** A probe-only encoder that accepts the codec strings `accept` matches and records what it was asked. */
function probeStub(accept: (codec: string) => boolean, asked: string[] = []) {
  return {
    isConfigSupported: (config: { codec: string }) => {
      asked.push(config.codec);
      return Promise.resolve({ supported: accept(config.codec) });
    },
  };
}

async function capsWith(video: (codec: string) => boolean, audio: (codec: string) => boolean | null): Promise<EncodingCapabilities> {
  g.VideoEncoder = probeStub(video);
  if (audio('opus') === null) delete g.AudioEncoder;
  else g.AudioEncoder = probeStub((c) => audio(c) === true);
  return detectEncodingCapabilities();
}

describe('capability matrix (stubbed encoders)', () => {
  it('a browser that encodes everything: every cell available, MP4 prefers H.264 + AAC', async () => {
    const caps = await capsWith(() => true, () => true);
    expect(caps.matrix.every((cell) => cell.available && cell.reason === null)).toBe(true);
    expect(caps.containers).toEqual(['webm', 'mp4']);
    expect(preferredCombination(caps, 'mp4', true)).toEqual({ container: 'mp4', videoCodec: 'h264', audioCodec: 'aac' });
    expect(preferredCombination(caps, 'mp4', false)).toEqual({ container: 'mp4', videoCodec: 'h264', audioCodec: null });
    expect(preferredCombination(caps, 'webm', true)).toEqual({ container: 'webm', videoCodec: 'vp9', audioCodec: 'opus' });
  });

  it('the Linux Chromium shape (no AAC): AAC cells are disabled with the browser\'s reason, MP4 falls back to Opus', async () => {
    const caps = await capsWith(() => true, (c) => c === 'opus');
    const aacCells = caps.matrix.filter((cell) => cell.audioCodec === 'aac');
    expect(aacCells.length).toBe(3);
    for (const cell of aacCells) {
      expect(cell.available).toBe(false);
      expect(cell.reason).toBe('The browser reported mp4a.40.2 as unsupported.');
    }
    expect(preferredCombination(caps, 'mp4', true)).toEqual({ container: 'mp4', videoCodec: 'h264', audioCodec: 'opus' });
  });

  it('no H.264 and no AAC: MP4 is AV1 (then VP9) with Opus, per C3', async () => {
    const caps = await capsWith((c) => !c.startsWith('avc1'), (c) => c === 'opus');
    expect(preferredCombination(caps, 'mp4', true)).toEqual({ container: 'mp4', videoCodec: 'av1', audioCodec: 'opus' });
    const noAv1 = await capsWith((c) => c.startsWith('vp'), (c) => c === 'opus');
    expect(preferredCombination(noAv1, 'mp4', true)).toEqual({ container: 'mp4', videoCodec: 'vp9', audioCodec: 'opus' });
    const h264 = caps.matrix.find((cell) => cell.container === 'mp4' && cell.videoCodec === 'h264' && cell.audioCodec === null)!;
    expect(h264.available).toBe(false);
    expect(h264.reason).toContain('avc1.640028');
  });

  it('no encoders at all: nothing available, and every cell says why', async () => {
    delete g.VideoEncoder;
    delete g.AudioEncoder;
    const caps = await detectEncodingCapabilities();
    expect(caps.combinations).toEqual([]);
    expect(caps.containers).toEqual([]);
    expect(caps.matrix.length).toBeGreaterThan(0);
    for (const cell of caps.matrix) expect(cell.reason).toBe('VideoEncoder is not available in this browser.');
    expect(preferredCombination(caps, 'mp4', false)).toBeNull();
  });

  it('probes H.264 at the level the size needs, falling back through the profiles', async () => {
    const asked: string[] = [];
    g.VideoEncoder = probeStub((c) => c === 'avc1.42e028', asked);
    delete g.AudioEncoder;
    const caps = await detectEncodingCapabilities({ width: 1920, height: 1080 });
    expect(asked.filter((c) => c.startsWith('avc1'))).toEqual(['avc1.640028', 'avc1.4d4028', 'avc1.42e028']);
    expect(caps.video.find((v) => v.codec === 'h264')).toMatchObject({ supported: true, codecString: 'avc1.42e028' });
  });

  it('a video codec the container cannot carry never appears in that container', () => {
    const { matrix } = buildCapabilityMatrix(
      [{ codec: 'vp8', supported: true, reason: null }, { codec: 'h264', supported: true, reason: null }],
      [{ codec: 'aac', supported: true, reason: null }],
    );
    expect(matrix.some((c) => c.container === 'mp4' && c.videoCodec === 'vp8')).toBe(false);
    expect(matrix.some((c) => c.container === 'webm' && c.videoCodec === 'h264')).toBe(false);
    expect(matrix.some((c) => c.container === 'webm' && c.audioCodec === 'aac')).toBe(false);
  });
});

// ---- the MP4 job path with fake encoders -----------------------------------------------------------

const AVCC = Uint8Array.from([0x01, 0x64, 0x00, 0x1e, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x1e, 0x01, 0x00, 0x02, 0x68, 0xce]);

interface EncoderLog { configs: Record<string, unknown>[]; frames: number }

function installFakeCodecs(log: EncoderLog, options: { h264?: boolean; aac?: boolean } = {}): void {
  class FakeVideoFrame {
    constructor(_data: unknown, readonly init: { timestamp: number; duration: number }) {}
    close(): void {}
  }
  class FakeAudioData {
    constructor(readonly init: { timestamp: number; numberOfFrames: number; sampleRate: number }) {}
    close(): void {}
  }
  class FakeVideoEncoder {
    static isConfigSupported(config: { codec: string }) {
      return Promise.resolve({ supported: options.h264 === false ? !config.codec.startsWith('avc1') : true });
    }
    encodeQueueSize = 0;
    private config: { codec: string } | null = null;
    private first = true;
    constructor(private readonly init: { output: (chunk: unknown, metadata?: unknown) => void }) {}
    configure(config: { codec: string }) { this.config = config; log.configs.push(config as unknown as Record<string, unknown>); }
    encode(frame: FakeVideoFrame, opts: { keyFrame: boolean }) {
      log.frames += 1;
      const data = new Uint8Array([opts.keyFrame ? 1 : 0, log.frames & 0xff, 0xaa]);
      const metadata = this.first && this.config!.codec.startsWith('avc1') ? { decoderConfig: { codec: this.config!.codec, description: AVCC } } : undefined;
      this.first = false;
      this.init.output({ byteLength: data.length, copyTo: (target: Uint8Array) => target.set(data), timestamp: frame.init.timestamp, duration: frame.init.duration, type: opts.keyFrame ? 'key' : 'delta' }, metadata);
    }
    flush() { return Promise.resolve(); }
    close() {}
  }
  class FakeAudioEncoder {
    static isConfigSupported(config: { codec: string }) {
      return Promise.resolve({ supported: config.codec === 'opus' || options.aac === true });
    }
    encodeQueueSize = 0;
    private codec = '';
    private first = true;
    constructor(private readonly init: { output: (chunk: unknown, metadata?: unknown) => void }) {}
    configure(config: { codec: string }) { this.codec = config.codec; log.configs.push(config as unknown as Record<string, unknown>); }
    encode(audio: FakeAudioData) {
      const data = new Uint8Array([0xf8, 0xff, 0xfe]);
      const description = this.codec === 'opus' ? Uint8Array.from([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]) : Uint8Array.from([0x11, 0x90]);
      const metadata = this.first ? { decoderConfig: { description } } : undefined;
      this.first = false;
      this.init.output({ byteLength: data.length, copyTo: (target: Uint8Array) => target.set(data), timestamp: audio.init.timestamp, duration: Math.round((audio.init.numberOfFrames / audio.init.sampleRate) * 1e6) }, metadata);
    }
    flush() { return Promise.resolve(); }
    close() {}
  }
  g.VideoFrame = FakeVideoFrame;
  g.AudioData = FakeAudioData;
  g.VideoEncoder = FakeVideoEncoder;
  g.AudioEncoder = FakeAudioEncoder;
}

function source(frames: number, width = 64, height = 36): FrameSource {
  return {
    frameCount: frames,
    width,
    height,
    fps: 30,
    renderFrame: (index: number) => Promise.resolve({ index, compositionFrame: index, timeSeconds: index / 30, image: { width, height, data: new Uint8ClampedArray(width * height * 4).fill(90) }, skipped: [] } as RenderedFrame),
    evaluateFrame: () => Promise.resolve({ frame: { nodes: [] } } as unknown as Awaited<ReturnType<FrameSource['evaluateFrame']>>),
    dispose: () => undefined,
  };
}

async function runVideoJob(settings: Partial<ExportSettings>, frames = 12, withBed = false) {
  const files: { fileName: string; mimeType: string; bytes: Uint8Array }[] = [];
  const notes: string[] = [];
  const runner = createJobRunner({
    createSource: () => Promise.resolve(source(frames)),
    imageEncoder: { encode: () => Promise.resolve(new Uint8Array([1])) },
    ...(withBed ? { resolveAudio: () => Promise.resolve({ samples: new Float32Array(48_000 * 2 * (frames / 30)), sampleRate: 48_000, channels: 2 }) } : {}),
  });
  const full: ExportSettings = { kind: 'video', format: 'mp4', compositionId: 'c', scale: 1, startFrame: 0, frameCount: frames, ...settings } as ExportSettings;
  const outcome = await runner({ id: 'j', settings: full } as unknown as ExportJob, {
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    noteSkipped: (_l: string, reason: string) => { notes.push(reason); },
    addArtifact: () => undefined,
    deliverFile: (file) => { files.push(file); },
    setProvenance: () => undefined,
  });
  return { outcome, files, notes };
}

describe('MP4 export through the runner (fake encoders)', () => {
  it('H.264 + AAC: asks for avc format at the size\'s level, writes video/mp4 that reads back with its avcC and esds', async () => {
    const log: EncoderLog = { configs: [], frames: 0 };
    installFakeCodecs(log, { aac: true });
    const { outcome, files } = await runVideoJob({ videoCodec: 'h264', audioCodec: 'aac' }, 12, true);
    expect(outcome, JSON.stringify(outcome)).toEqual({ ok: true });
    const videoConfig = log.configs.find((c) => String(c.codec).startsWith('avc1'))!;
    expect(videoConfig).toMatchObject({ codec: 'avc1.64001e', avc: { format: 'avc' } });
    expect(log.configs.some((c) => c.codec === 'mp4a.40.2')).toBe(true);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ fileName: 'export-c-12f.mp4', mimeType: 'video/mp4' });
    const demuxed = demuxMp4(files[0]!.bytes);
    expect(demuxed.ok, demuxed.error ?? '').toBe(true);
    expect(demuxed.videoBlockCount).toBe(12);
    expect(demuxed.tracks.map((t) => t.codecId)).toEqual(['avc1', 'mp4a']);
    expect(Array.from(demuxed.tracks[0]!.codecConfig!)).toEqual(Array.from(AVCC));
  });

  it('VP9 + Opus in MP4: the Opus head from the encoder becomes dOps with the pre-skip edit', async () => {
    installFakeCodecs({ configs: [], frames: 0 });
    const { outcome, files } = await runVideoJob({ videoCodec: 'vp9', audioCodec: 'opus' }, 9, true);
    expect(outcome, JSON.stringify(outcome)).toEqual({ ok: true });
    const demuxed = demuxMp4(files[0]!.bytes);
    expect(demuxed.tracks.map((t) => t.codecId)).toEqual(['vp09', 'Opus']);
    expect(demuxed.tracks[1]!.editMediaTime).toBe(312);
  });

  it('refuses H.264 when the browser cannot encode it at this size, with the browser\'s answers', async () => {
    installFakeCodecs({ configs: [], frames: 0 }, { h264: false });
    const { outcome, files } = await runVideoJob({ videoCodec: 'h264', audioCodec: null });
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? '' : outcome.failure.code).toBe('unsupported-configuration');
    expect(outcome.ok ? '' : outcome.failure.message).toContain('avc1.64001e');
    expect(files).toHaveLength(0);
  });

  it('refuses a codec the container cannot carry instead of writing it', async () => {
    installFakeCodecs({ configs: [], frames: 0 });
    const vp8 = await runVideoJob({ videoCodec: 'vp8', audioCodec: null });
    expect(vp8.outcome.ok ? '' : vp8.outcome.failure.message).toBe('VP8 cannot be written to MP4 by this exporter.');
    const aacInWebm = await runVideoJob({ format: 'webm', videoCodec: 'vp9', audioCodec: 'aac' });
    expect(aacInWebm.outcome.ok ? '' : aacInWebm.outcome.failure.message).toBe('AAC audio cannot be written to WEBM by this exporter.');
  });
});
