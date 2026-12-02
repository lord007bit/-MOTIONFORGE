import { expect, test, type Page } from '@playwright/test';

/**
 * The export gate: a real browser, a real project document, a real encode, a real decode.
 *
 * ## Why this is not an encoder unit test
 *
 * The Node suite proves container structure using synthetic chunks. Synthetic chunks are not VP8,
 * so nothing in Node can prove that a browser's decoder can read back what the browser's encoder
 * wrote. That is the exact claim an export feature makes, and it is only testable here.
 *
 * ## What the assertions are written against
 *
 * Every assertion is about the *product*, not about the process: the file parses as WebM, it
 * declares a video track of the right size, it contains the number of frames that were asked for,
 * its duration is what the frame count and frame rate imply, sampled frames decode back to pixels,
 * and those pixels resemble the frame that was rendered. An encoder returning without throwing
 * appears nowhere as evidence.
 *
 * The two negative controls matter as much as the positive ones: an unsupported audio combination
 * must **refuse** rather than silently produce a silent video, and a cancelled export must produce
 * no file at all.
 */

const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--no-sandbox',
];

test.use({ launchOptions: { args: GPU_ARGS } });

type FixtureResult = Awaited<ReturnType<NonNullable<Window['__exportFixture']>['run']>>;

async function runFixture(page: Page, options: { frames?: number; width?: number; height?: number; codec?: 'vp8' | 'vp9' | 'av1' } = {}): Promise<FixtureResult> {
  await page.goto('/gpu-fixtures/export-fixture.html');
  await page.waitForFunction(() => typeof window.__exportFixture !== 'undefined', undefined, { timeout: 60_000 });
  return page.evaluate((opts) => window.__exportFixture!.run(opts), options);
}

test.describe('Stage 11: export engine end to end', () => {
  test('detects encoding capability honestly, per codec, with reasons', async ({ page }) => {
    await page.goto('/gpu-fixtures/export-fixture.html');
    await page.waitForFunction(() => typeof window.__exportFixture !== 'undefined', undefined, { timeout: 60_000 });
    const caps = await page.evaluate(() => window.__exportFixture!.capabilities());

    expect(caps).not.toBeNull();
    // The encoders themselves must exist — otherwise nothing downstream is testable.
    expect(caps!.videoEncoderPresent).toBe(true);
    expect(caps!.audioEncoderPresent).toBe(true);

    // Every codec gets an answer, and every unsupported one carries a reason rather than silence.
    expect(caps!.video.map((v) => v.codec).sort()).toEqual(['av1', 'h264', 'vp8', 'vp9']);
    for (const entry of caps!.video) {
      if (!entry.supported) expect(entry.reason, `${entry.codec} must explain why it is unsupported`).toBeTruthy();
      else expect(entry.reason).toBeNull();
    }
    for (const entry of caps!.audio) {
      if (!entry.supported) expect(entry.reason, `${entry.codec} must explain why it is unsupported`).toBeTruthy();
    }

    // At least one video codec must work, or the fixture cannot run at all — and that would be a
    // blocker worth failing on rather than skipping.
    expect(caps!.video.filter((v) => v.supported).length).toBeGreaterThan(0);

    /**
     * No combination may promise audio in a container this exporter cannot write, and no
     * combination may pair a codec with a container that does not carry it.
     */
    const carried = { webm: { video: ['vp8', 'vp9', 'av1'], audio: ['opus'] }, mp4: { video: ['h264', 'av1', 'vp9'], audio: ['aac', 'opus'] } } as const;
    for (const combination of caps!.combinations) {
      const pair = carried[combination.container as keyof typeof carried];
      expect(pair, `${combination.container} is a container this exporter writes (R7)`).toBeDefined();
      expect(pair.video as readonly string[]).toContain(combination.videoCodec);
      if (combination.audioCodec) expect(pair.audio as readonly string[]).toContain(combination.audioCodec);
    }

    // Record what this browser actually supports, so the report can quote it.
    console.log(`CAPS|${JSON.stringify(caps)}`);
  });

  test('exports a still in PNG and JPEG and verifies the decoded pixels', async ({ page }) => {
    const result = await runFixture(page, { frames: 6, width: 320, height: 240 });
    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);

    expect(result.still).not.toBeNull();
    // Both formats produced real bytes.
    expect(result.still!.pngBytes).toBeGreaterThan(0);
    expect(result.still!.jpegBytes).toBeGreaterThan(0);

    /**
     * PNG is lossless, so its round trip must be exact. This is the strongest statement available
     * about the still path: the bytes that came out decode back to the bytes that went in.
     */
    expect(result.still!.pngVerified, 'PNG must round-trip exactly').toBe(true);
    expect(result.still!.pngMeanAbsError).toBe(0);

    // JPEG is lossy; it must be verified, and close.
    expect(result.still!.jpegVerified).toBe(true);
    expect(result.still!.jpegMeanAbsError).not.toBeNull();
    expect(result.still!.jpegMeanAbsError!).toBeLessThan(3);
  });

  test('exports a decodable video whose frame count, size and duration match the request', async ({ page }) => {
    const frames = 24;
    const result = await runFixture(page, { frames, width: 320, height: 240 });
    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);
    expect(result.video).not.toBeNull();

    const video = result.video!;
    expect(video.verificationOk, `failing checks: ${JSON.stringify(video.checks.filter((c) => c.status === 'fail'))}`).toBe(true);
    expect(video.frameCount).toBe(frames);
    expect(video.bytes).toBeGreaterThan(0);

    // Every check that ran passed; nothing is reported as failed.
    expect(video.checks.filter((c) => c.status === 'fail')).toHaveLength(0);

    // The specific structural checks must be present and passing — not merely absent.
    const byName = new Map(video.checks.map((c) => [c.name, c]));
    for (const required of ['container parses', 'video track present', 'frame count matches', 'duration matches the request', 'timestamps are monotonic', 'frame spacing is uniform']) {
      expect(byName.get(required)?.status, `check "${required}" must run and pass`).toBe('pass');
    }

    // The decode check is the one that proves the payload is real video, not just a valid container.
    expect(byName.get('sampled frames decode')?.status, 'sampled frames must decode in a real decoder').toBe('pass');
    expect(video.decodedSamples).toBeGreaterThanOrEqual(3);

    /**
     * And the decoded pixels must resemble the render. Tolerance is generous because VP9 at
     * 2 Mbps on a small frame is not pixel-exact; what this catches is a blank, black, shifted or
     * wrong-frame encode, which produces errors an order of magnitude larger.
     */
    expect(video.worstPixelError, 'decoded frames must resemble the rendered frames').toBeLessThan(12);

    console.log(`VIDEO|${JSON.stringify({ frames: video.frameCount, bytes: video.bytes, chunks: video.videoChunks, peakInFlight: video.peakFramesInFlight, digest: video.digest, decodedSamples: video.decodedSamples, worstPixelError: video.worstPixelError, renderMs: Math.round(video.renderMs), encodeMs: Math.round(video.encodeMs) })}`);
  });

  test('never holds more than a bounded number of frames in flight', async ({ page }) => {
    // The bounded-memory claim, measured rather than asserted. A pipeline that accumulated frames
    // would report a peak that grew with the frame count.
    const result = await runFixture(page, { frames: 40, width: 320, height: 240 });
    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);
    expect(result.video!.peakFramesInFlight).toBe(1);
  });

  test('produces identical bytes on a second run of the same export', async ({ page }) => {
    /**
     * Determinism is what makes "the export matches the document" a checkable statement, and it is
     * the property a viewport capture or an rAF-driven timing model would destroy: two runs would
     * differ by a frame boundary. `message` reports the outcome, and `ok` is true either way, so the
     * assertion is on the message rather than on success.
     */
    const result = await runFixture(page, { frames: 12, width: 320, height: 240 });
    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);
    expect(result.message).toContain('identical bytes');
  });

  test('an audio-video export contains a real audio track when the browser supports Opus', async ({ page }) => {
    const result = await runFixture(page, { frames: 24, width: 320, height: 240 });
    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);

    const caps = result.capabilities!;
    const opusSupported = caps.audio.find((a) => a.codec === 'opus')?.supported ?? false;
    if (!opusSupported) {
      // Honest skip: this browser genuinely has no Opus encoder, so there is nothing to verify.
      console.log('SKIP|audio-video: this browser has no Opus encoder');
      expect(result.audioVideo).toBeNull();
      return;
    }

    expect(result.audioVideo).not.toBeNull();
    const av = result.audioVideo!;
    expect(av.verificationOk, `failing checks: ${JSON.stringify(av.checks.filter((c) => c.status === 'fail'))}`).toBe(true);
    expect(av.audioChunks).toBeGreaterThan(0);

    /**
     * The OQ-5 checks, one by one. These are the ones that would catch "audio silently dropped":
     * the track is present, it declares Opus, it carries its OpusHead, and it has a plausible
     * number of packets for the duration.
     */
    const byName = new Map(av.checks.map((c) => [c.name, c]));
    expect(byName.get('audio track present')?.status).toBe('pass');
    expect(byName.get('audio codec matches')?.status).toBe('pass');
    expect(byName.get('audio has codec private data')?.status).toBe('pass');
    expect(byName.get('audio contains data')?.status).toBe('pass');
    // And the video is still intact alongside the audio.
    expect(byName.get('frame count matches')?.status).toBe('pass');

    console.log(`AUDIO|${JSON.stringify({ chunks: av.audioChunks, bytes: av.bytes })}`);
  });

  test('refuses an unsupported audio combination instead of silently dropping the track', async ({ page }) => {
    /**
     * The negative control for OQ-5. A mock audio encoder that reports itself unsupported stands in
     * for the real case — a browser with a video encoder and no audio encoder for that container.
     * The pipeline must throw with an explanation, not write a silent file.
     */
    const result = await runFixture(page, { frames: 8, width: 320, height: 240 });
    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);
    expect(result.unsupportedAudioRefused).not.toBeNull();
    expect(result.unsupportedAudioRefused!.refused).toBe(true);
    expect(result.unsupportedAudioRefused!.message).toMatch(/Refusing to produce a video-only file/);
  });

  test('cancellation stops the export and produces no file', async ({ page }) => {
    const result = await runFixture(page, { frames: 120, width: 320, height: 240 });
    expect(result.ok, `stage=${result.stage} message=${result.message}`).toBe(true);
    expect(result.cancellation).not.toBeNull();
    expect(result.cancellation!.cancelled, 'the export must stop with an AbortError').toBe(true);
    expect(result.cancellation!.producedArtifact).toBe(false);
  });

  test('reports genuinely unsupported combinations rather than offering them', async ({ page }) => {
    /**
     * Whatever this browser answers for H.264 and AAC (Chromium 147 here: H.264 High/Main yes,
     * AAC no — ADR-0025), each answer comes with a reason when it is "no", MP4 is offered exactly
     * when some MP4 video codec encodes, AAC is never offered in WebM, VP8 never in MP4, and the
     * combination list agrees with the individual codec answers. It must never offer an export
     * the encoders cannot produce.
     */
    await page.goto('/gpu-fixtures/export-fixture.html');
    await page.waitForFunction(() => typeof window.__exportFixture !== 'undefined', undefined, { timeout: 60_000 });
    const caps = (await page.evaluate(() => window.__exportFixture!.capabilities()))!;

    for (const answer of [...caps.video, ...caps.audio]) {
      expect(answer.supported || Boolean(answer.reason), `${answer.codec}: a "no" carries its reason`).toBe(true);
    }
    const mp4VideoEncodes = caps.video.some((v) => ['h264', 'av1', 'vp9'].includes(v.codec) && v.supported);
    expect(caps.combinations.some((c) => c.container === 'mp4')).toBe(mp4VideoEncodes);
    expect(caps.combinations.filter((c) => (c.container === 'webm' && c.audioCodec === 'aac') || (c.container === 'mp4' && c.videoCodec === 'vp8'))).toEqual([]);
    const h264 = caps.video.find((v) => v.codec === 'h264')!;
    expect(caps.combinations.some((c) => c.videoCodec === 'h264')).toBe(h264.supported);
    console.log(`R7 CAPS|h264=${String(h264.supported)} aac=${String(caps.audio.find((a) => a.codec === 'aac')?.supported)}`);

    // And nothing in the offered list contradicts the per-codec answers.
    for (const combination of caps.combinations) {
      const videoOk = caps.video.find((v) => v.codec === combination.videoCodec)?.supported ?? false;
      expect(videoOk).toBe(true);
      if (combination.audioCodec) {
        const audioOk = caps.audio.find((a) => a.codec === combination.audioCodec)?.supported ?? false;
        expect(audioOk).toBe(true);
      }
    }
  });
});
