/**
 * Still export, capability gating, and the video pipeline's bounded memory.
 *
 * The video tests use a fake encoder that stands in for WebCodecs. That is not a shortcut: the
 * properties under test — one frame in flight at a time, cancellation leaves no artifact, requested
 * audio is never silently dropped — are properties of `exportVideo`, not of the encoder. A real
 * `VideoEncoder` would make the tests slow, GPU-dependent and non-deterministic while testing the
 * same logic.
 */
import { describe, expect, it } from 'vitest';
import {
  exportStill,
  exportVideo,
  sequenceFileName,
  detectEncodingCapabilities,
  type FrameSource,
  type RgbaImage,
  type VideoEncoderAdapter,
} from '@mf/export';
import { WebmMuxer } from '@mf/export/webm';

const solid = (width: number, height: number, tint = 200): RgbaImage => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = tint;
    data[i + 1] = tint;
    data[i + 2] = tint;
    data[i + 3] = 255;
  }
  return { width, height, data };
};

/** An encoder that records submissions and invents a chunk per frame. */
function fakeVideoEncoder(options: { failAt?: number } = {}): VideoEncoderAdapter & { readonly submitted: number[] } {
  const submitted: number[] = [];
  return {
    submitted,
    supported: true,
    reason: null,
    description: null,
    queueSize: 0,
    chunksProduced: 0,
    encode(_image, frameIndex) {
      if (options.failAt !== undefined && frameIndex === options.failAt) {
        return Promise.reject(new Error('encoder exploded'));
      }
      submitted.push(frameIndex);
      return Promise.resolve();
    },
    finish() {
      return Promise.resolve();
    },
    abort() {
      /* nothing to release in the fake */
    },
  };
}

function sourceOf(frames: number, options: { readonly failAt?: number; readonly fps?: number } = {}): FrameSource {
  return {
    frameCount: frames,
    width: 32,
    height: 32,
    fps: options.fps ?? 30,
    renderFrame(index) {
      if (options.failAt !== undefined && index === options.failAt) {
        return Promise.reject(new Error('render failed'));
      }
      return Promise.resolve({ index, compositionFrame: index, timeSeconds: index / (options.fps ?? 30), image: solid(32, 32, index * 10), skipped: [] });
    },
    evaluateFrame() {
      return Promise.reject(new Error('the video pipeline does not evaluate frames directly'));
    },
    dispose() {
      /* nothing */
    },
  };
}

describe('exportStill', () => {
  const encoder = {
    encode: (image: RgbaImage) => Promise.resolve(new Uint8Array(image.width * image.height).fill(7)),
  };

  it('names the file from the stem and format', async () => {
    const result = await exportStill({ image: solid(8, 8), format: 'png', quality: 1, fileNameStem: 'frame-0001' }, encoder);
    expect(result.fileName).toBe('frame-0001.png');
    expect(result.mimeType).toBe('image/png');
  });

  it('uses .jpg for JPEG', async () => {
    const result = await exportStill({ image: solid(8, 8), format: 'jpeg', quality: 0.8, fileNameStem: 'x' }, encoder);
    expect(result.fileName).toBe('x.jpg');
    expect(result.mimeType).toBe('image/jpeg');
  });

  it('rejects a mismatched buffer before encoding anything', async () => {
    const bad: RgbaImage = { width: 8, height: 8, data: new Uint8ClampedArray(10) };
    await expect(exportStill({ image: bad, format: 'png', quality: 1, fileNameStem: 'x' }, encoder)).rejects.toThrow(/expected 256/);
  });

  it('treats a zero-byte encode as a failure, not a small image', async () => {
    const empty = { encode: () => Promise.resolve(new Uint8Array(0)) };
    await expect(exportStill({ image: solid(4, 4), format: 'png', quality: 1, fileNameStem: 'x' }, empty)).rejects.toThrow(/zero bytes/);
  });

  it('records that verification did not happen when no decoder is supplied', async () => {
    const result = await exportStill({ image: solid(8, 8), format: 'png', quality: 1, fileNameStem: 'x' }, encoder);
    expect(result.verification.checked).toBe(false);
    // Crucially it does not claim a pass.
    expect('ok' in result.verification).toBe(false);
  });

  it('passes verification when the decoded image matches exactly', async () => {
    const image = solid(8, 8);
    const result = await exportStill(
      { image, format: 'png', quality: 1, fileNameStem: 'x' },
      encoder,
      () => Promise.resolve({ width: 8, height: 8, data: new Uint8ClampedArray(image.data) }),
    );
    expect(result.verification).toMatchObject({ checked: true, ok: true });
  });

  it('fails verification when the decoded size differs', async () => {
    const result = await exportStill(
      { image: solid(8, 8), format: 'png', quality: 1, fileNameStem: 'x' },
      encoder,
      () => Promise.resolve(solid(16, 16)),
    );
    expect(result.verification).toMatchObject({ checked: true, ok: false });
  });

  it('fails PNG verification on any real difference, because PNG is lossless', async () => {
    const result = await exportStill(
      { image: solid(8, 8, 200), format: 'png', quality: 1, fileNameStem: 'x' },
      encoder,
      () => Promise.resolve(solid(8, 8, 190)),
    );
    expect(result.verification).toMatchObject({ checked: true, ok: false });
  });

  it('tolerates JPEG compression error but not a wrong image', async () => {
    const near = await exportStill(
      { image: solid(8, 8, 200), format: 'jpeg', quality: 0.9, fileNameStem: 'x' },
      encoder,
      () => Promise.resolve(solid(8, 8, 199)),
    );
    expect(near.verification).toMatchObject({ checked: true, ok: true });

    const wrong = await exportStill(
      { image: solid(8, 8, 200), format: 'jpeg', quality: 0.9, fileNameStem: 'x' },
      encoder,
      () => Promise.resolve(solid(8, 8, 40)),
    );
    expect(wrong.verification).toMatchObject({ checked: true, ok: false });
  });

  it('fails verification when the output cannot be decoded at all', async () => {
    const result = await exportStill(
      { image: solid(8, 8), format: 'png', quality: 1, fileNameStem: 'x' },
      encoder,
      () => Promise.reject(new Error('corrupt')),
    );
    expect(result.verification).toMatchObject({ checked: true, ok: false });
  });
});

describe('sequenceFileName', () => {
  it('zero-pads so an external tool sorts frames correctly', () => {
    expect(sequenceFileName('seq', 9, 100)).toBe('seq-0009');
    expect(sequenceFileName('seq', 10, 100)).toBe('seq-0010');
    // Lexicographic order must equal numeric order.
    expect(sequenceFileName('seq', 9, 100) < sequenceFileName('seq', 10, 100)).toBe(true);
  });

  it('widens for a long sequence', () => {
    expect(sequenceFileName('seq', 0, 100_000)).toBe('seq-00000');
  });
});

describe('detectEncodingCapabilities', () => {
  it('reports nothing supported when the browser has no encoders at all', async () => {
    const hadVideo = (globalThis as { VideoEncoder?: unknown }).VideoEncoder;
    const hadAudio = (globalThis as { AudioEncoder?: unknown }).AudioEncoder;
    delete (globalThis as { VideoEncoder?: unknown }).VideoEncoder;
    delete (globalThis as { AudioEncoder?: unknown }).AudioEncoder;
    try {
      const caps = await detectEncodingCapabilities();
      expect(caps.videoEncoderPresent).toBe(false);
      expect(caps.video.every((v) => !v.supported)).toBe(true);
      expect(caps.combinations).toHaveLength(0);
      expect(caps.containers).toHaveLength(0);
    } finally {
      if (hadVideo) (globalThis as { VideoEncoder?: unknown }).VideoEncoder = hadVideo;
      if (hadAudio) (globalThis as { AudioEncoder?: unknown }).AudioEncoder = hadAudio;
    }
  });

  it('uses try/catch per codec so one throwing probe does not hide the others', async () => {
    const FakeEncoder = {
      isConfigSupported: (config: { codec: string }) => {
        if (config.codec === 'vp8') return Promise.reject(new TypeError('invalid configuration'));
        return Promise.resolve({ supported: config.codec.startsWith('vp0') });
      },
    };
    const hadVideo = (globalThis as { VideoEncoder?: unknown }).VideoEncoder;
    (globalThis as { VideoEncoder?: unknown }).VideoEncoder = FakeEncoder;
    try {
      const caps = await detectEncodingCapabilities();
      const vp8 = caps.video.find((v) => v.codec === 'vp8');
      const vp9 = caps.video.find((v) => v.codec === 'vp9');
      // VP8 threw and is reported as unsupported *with the reason it threw*.
      expect(vp8?.supported).toBe(false);
      expect(vp8?.reason).toContain('threw');
      // VP9 still resolved, which is the property the per-codec catch protects.
      expect(vp9?.supported).toBe(true);
    } finally {
      if (hadVideo) (globalThis as { VideoEncoder?: unknown }).VideoEncoder = hadVideo;
      else delete (globalThis as { VideoEncoder?: unknown }).VideoEncoder;
    }
  });

  it('never offers a codec in a container that cannot carry it (R7.1: AAC and H.264 only in MP4, VP8 only in WebM)', async () => {
    const hadVideo = (globalThis as { VideoEncoder?: unknown }).VideoEncoder;
    const hadAudio = (globalThis as { AudioEncoder?: unknown }).AudioEncoder;
    (globalThis as { VideoEncoder?: unknown }).VideoEncoder = { isConfigSupported: () => Promise.resolve({ supported: true }) };
    (globalThis as { AudioEncoder?: unknown }).AudioEncoder = { isConfigSupported: () => Promise.resolve({ supported: true }) };
    try {
      const caps = await detectEncodingCapabilities();
      expect(caps.video.find((v) => v.codec === 'h264')?.supported).toBe(true);
      for (const combo of caps.combinations) {
        if (combo.container === 'webm') {
          expect(['vp8', 'vp9', 'av1']).toContain(combo.videoCodec);
          if (combo.audioCodec) expect(combo.audioCodec).toBe('opus');
        } else {
          expect(['h264', 'vp9', 'av1']).toContain(combo.videoCodec);
          if (combo.audioCodec) expect(['aac', 'opus']).toContain(combo.audioCodec);
        }
      }
      expect(caps.combinations.some((c) => c.container === 'mp4' && c.videoCodec === 'vp8')).toBe(false);
      expect(caps.combinations.some((c) => c.container === 'webm' && c.audioCodec === 'aac')).toBe(false);
    } finally {
      if (hadVideo) (globalThis as { VideoEncoder?: unknown }).VideoEncoder = hadVideo;
      else delete (globalThis as { VideoEncoder?: unknown }).VideoEncoder;
      if (hadAudio) (globalThis as { AudioEncoder?: unknown }).AudioEncoder = hadAudio;
      else delete (globalThis as { AudioEncoder?: unknown }).AudioEncoder;
    }
  });
});

describe('exportVideo', () => {
  const muxerOf = () =>
    new WebmMuxer({ video: { codec: 'vp9', width: 32, height: 32, frameDurationNs: 33_333_333 } });

  it('encodes every frame exactly once, in order', async () => {
    const encoder = fakeVideoEncoder();
    const muxer = muxerOf();
    const result = await exportVideo({ source: sourceOf(10), videoEncoder: encoder, muxer });
    expect(encoder.submitted).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(result.frameCount).toBe(10);
  });

  it('never holds more than one frame in flight', async () => {
    // The bound the brief asks for: frames are not accumulated. The measurement is part of the
    // result so a claim about memory can cite a number rather than an intention.
    const encoder = fakeVideoEncoder();
    const result = await exportVideo({ source: sourceOf(40), videoEncoder: encoder, muxer: muxerOf() });
    expect(result.peakFramesInFlight).toBe(1);
  });

  it('reports progress in completed units and reaches the total', async () => {
    const units: number[] = [];
    await exportVideo({
      source: sourceOf(5),
      videoEncoder: fakeVideoEncoder(),
      muxer: muxerOf(),
      reportProgress: (u) => units.push(u),
    });
    // 5 frames × (render + encode) + 1 finalise.
    expect(units[units.length - 1]).toBe(11);
    // Strictly increasing, so a consumer cannot see progress go backwards.
    for (let i = 1; i < units.length; i += 1) expect(units[i]!).toBeGreaterThan(units[i - 1]!);
  });

  it('stops immediately when the signal is already aborted', async () => {
    const encoder = fakeVideoEncoder();
    const controller = new AbortController();
    controller.abort();
    await expect(
      exportVideo({ source: sourceOf(10), videoEncoder: encoder, muxer: muxerOf(), signal: controller.signal }),
    ).rejects.toThrow(/cancelled/i);
    expect(encoder.submitted).toHaveLength(0);
  });

  it('aborts the encoders when rendering fails mid-job', async () => {
    let aborted = false;
    const encoder = { ...fakeVideoEncoder(), abort: () => { aborted = true; } };
    await expect(
      exportVideo({ source: sourceOf(10, { failAt: 4 }), videoEncoder: encoder, muxer: muxerOf() }),
    ).rejects.toThrow(/render failed/);
    expect(aborted).toBe(true);
    // Frames after the failure were never submitted.
    expect(encoder.submitted).toEqual([0, 1, 2, 3]);
  });

  it('aborts when the encoder itself fails', async () => {
    await expect(
      exportVideo({ source: sourceOf(10), videoEncoder: fakeVideoEncoder({ failAt: 3 }), muxer: muxerOf() }),
    ).rejects.toThrow(/exploded/);
  });

  it('refuses to produce a video-only file when audio was requested but cannot be encoded', async () => {
    /**
     * The OQ-5 rule, enforced at the last possible moment. Silently dropping the audio track would
     * produce a file that plays, looks correct, and is missing the one thing the operator asked
     * for — the failure mode the whole capability-gating design exists to prevent.
     */
    const audioEncoder = {
      supported: false,
      reason: 'Opus unavailable',
      description: null,
      encode: () => Promise.reject(new Error('nope')),
      finish: () => Promise.resolve(),
      abort: () => undefined,
      queueSize: 0,
      chunksProduced: 0,
    };
    await expect(
      exportVideo({
        source: sourceOf(5),
        videoEncoder: fakeVideoEncoder(),
        muxer: muxerOf(),
        audio: { encoder: audioEncoder, samples: new Float32Array(4800), sampleRate: 48_000, channels: 2 },
      }),
    ).rejects.toThrow(/Refusing to produce a video-only file/);
  });

  it('submits audio ahead of the video and finishes the audio encoder', async () => {
    let audioChunks = 0;
    let finished = false;
    const audioEncoder = {
      supported: true,
      reason: null,
      description: null,
      encode: () => {
        audioChunks += 1;
        return Promise.resolve();
      },
      finish: () => {
        finished = true;
        return Promise.resolve();
      },
      abort: () => undefined,
      queueSize: 0,
      chunksProduced: 0,
    };
    // 1 second of stereo audio at 48 kHz for a 30-frame (1 s) video.
    const samples = new Float32Array(48_000 * 2);
    await exportVideo({
      source: sourceOf(30),
      videoEncoder: fakeVideoEncoder(),
      muxer: muxerOf(),
      audio: { encoder: audioEncoder, samples, sampleRate: 48_000, channels: 2 },
    });
    expect(audioChunks).toBeGreaterThan(0);
    expect(finished).toBe(true);
  });

  it('reports the peak in-flight count as a measured number, not a configured limit', async () => {
    const result = await exportVideo({ source: sourceOf(100), videoEncoder: fakeVideoEncoder(), muxer: muxerOf() });
    expect(result.peakFramesInFlight).toBeGreaterThan(0);
    expect(result.peakFramesInFlight).toBeLessThanOrEqual(1);
  });
});
