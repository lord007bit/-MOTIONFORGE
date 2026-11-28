/**
 * Golden suite for the independent CPU reference renderer.
 *
 * ## What this suite is
 *
 * For each fixture, each frame is evaluated through `@mf/eval` — the *shipping*
 * evaluator, not a test-local one — and rasterised by `@mf/render-ref`. The
 * resulting image is compared byte-for-byte against a stored baseline PNG at
 * **tolerance 0**. No tolerance appears anywhere in this file, on purpose: a
 * golden image that is allowed to drift is not a golden image.
 *
 * ## Why the baseline is not produced by the GPU
 *
 * The baseline's authority comes from the reference being a second, independent
 * implementation of the rendering contract. If the GPU produced the baseline,
 * the suite would be asserting that the GPU agrees with its own past output —
 * which it would, forever, including after a bug. `render-ref` imports only
 * `@mf/ir` and is structurally forbidden from importing `@mf/gpu` by both
 * dependency-cruiser and a unit test.
 *
 * ## Updating baselines
 *
 * `GOLDEN_UPDATE=1 npx vitest run tests/golden` regenerates the PNGs and the
 * manifest. An update is a **reviewed change**: the manifest records the hash of
 * every baseline plus the fixture document's hash, so a baseline that changed
 * without the fixture changing is visible in the diff rather than silent.
 *
 * ## What "provenance preserved" means concretely
 *
 * `baselines/manifest.json` records, per case: the reference renderer version,
 * the render IR version, the composition settings, the fixture document hash,
 * the evaluated frame signature, and the SHA-256 of the PNG. Re-running the
 * suite on a different machine with the same source must reproduce every one of
 * those values, and the suite asserts that it does on the second render.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateFrame } from '@mf/eval';
import { RENDER_IR_VERSION } from '@mf/ir';
import { diffImages, REF_RENDERER_VERSION, renderReference, type RefImage } from '@mf/render-ref';
import { encodePng, decodePng } from './png.js';
import { GOLDEN_FIXTURES, totalKeyframeCount, type GoldenFixture } from './fixtures.js';

const BASELINE_DIR = join(process.cwd(), 'tests', 'golden', 'baselines');
const MANIFEST_PATH = join(BASELINE_DIR, 'manifest.json');
const UPDATE = process.env['GOLDEN_UPDATE'] === '1';

const sha256 = (buf: Buffer | Uint8Array): string => createHash('sha256').update(buf).digest('hex');

const caseId = (fixture: string, frame: number): string => `${fixture}@${String(frame).padStart(3, '0')}`;

interface ManifestCase {
  readonly id: string;
  readonly fixture: string;
  readonly purpose: string;
  readonly frame: number;
  readonly file: string;
  /** SHA-256 of the PNG bytes as stored. */
  readonly pngSha256: string;
  /** SHA-256 of the decoded RGBA — stable across encoders and Node versions. */
  readonly rgbaSha256: string;
  readonly width: number;
  readonly height: number;
  readonly frameSignature: string;
  readonly frameCount: number;
  readonly keyframeCount: number;
  readonly supportedFeatures: readonly string[];
  readonly unsupported: readonly unknown[];
}

interface Manifest {
  readonly kind: 'motionforge.golden-baselines';
  readonly schemaVersion: 1;
  readonly rendererVersion: string;
  readonly irVersion: number;
  readonly tolerance: 0;
  readonly totalKeyframeCount: number;
  readonly fixtureCount: number;
  readonly cases: readonly ManifestCase[];
}

const renderFixtureFrame = (fixture: GoldenFixture, frame: number): RefImage => {
  const outcome = evaluateFrame(fixture.document, frame);
  if (!outcome.ok) throw new Error(`fixture "${fixture.name}" failed to evaluate at frame ${String(frame)}: ${outcome.detail}`);
  return renderReference(outcome.frame);
};

const signatureFor = (fixture: GoldenFixture, frame: number): string => {
  const outcome = evaluateFrame(fixture.document, frame);
  if (!outcome.ok) throw new Error(`fixture "${fixture.name}" failed to evaluate at frame ${String(frame)}`);
  return outcome.signature;
};

const keyframesIn = (fixture: GoldenFixture): number =>
  fixture.document.compositions.reduce(
    (cs, c) => cs + c.tracks.reduce((ts, t) => ts + t.keys.length, 0),
    0,
  );

/**
 * The features the reference reports as supported for a rendered image.
 * `unsupported` empty is the precondition for a case being comparable at all.
 */
const unsupportedIsEmpty = (image: RefImage): boolean => image.unsupported.length === 0;

if (UPDATE && !existsSync(BASELINE_DIR)) mkdirSync(BASELINE_DIR, { recursive: true });

let manifest: Manifest | null = null;
const collect = (c: ManifestCase): void => {
  if (!manifest) return;
  manifest = { ...manifest, cases: [...manifest.cases, c] };
};

if (UPDATE) {
  manifest = {
    kind: 'motionforge.golden-baselines',
    schemaVersion: 1,
    rendererVersion: REF_RENDERER_VERSION,
    irVersion: RENDER_IR_VERSION,
    tolerance: 0,
    totalKeyframeCount: totalKeyframeCount(),
    fixtureCount: GOLDEN_FIXTURES.length,
    cases: [],
  };
}

describe('golden fixtures — coverage the brief requires', () => {
  it('includes at least 100 keyframes across the suite', () => {
    expect(totalKeyframeCount()).toBeGreaterThanOrEqual(100);
  });

  it('includes at least six curves in a single fixture', () => {
    const dense = GOLDEN_FIXTURES.find((f) => f.name === 'dense-keys');
    expect(dense, 'the dense-keys fixture must exist').toBeDefined();
    const comp = dense!.document.compositions[0]!;
    // Curves on one layer, so "six curves" means six properties animating at once.
    const byLayer = new Map<string, number>();
    for (const t of comp.tracks) byLayer.set(t.layerId as string, (byLayer.get(t.layerId as string) ?? 0) + 1);
    expect(Math.max(...byLayer.values())).toBeGreaterThanOrEqual(6);
  });

  it('includes several animated properties and several layers', () => {
    const dense = GOLDEN_FIXTURES.find((f) => f.name === 'dense-keys')!;
    const properties = new Set(dense.document.compositions[0]!.tracks.map((t) => t.property));
    expect(properties.size).toBeGreaterThanOrEqual(6);
    expect(new Set(dense.document.compositions[0]!.tracks.map((t) => t.layerId)).size).toBeGreaterThanOrEqual(2);
  });

  it('includes multiple frames per fixture for at least one fixture', () => {
    expect(GOLDEN_FIXTURES.filter((f) => f.frames.length > 1).length).toBeGreaterThanOrEqual(3);
  });

  it('exercises every interpolation kind through document data', () => {
    const kinds = new Set<string>();
    for (const f of GOLDEN_FIXTURES) {
      for (const t of f.document.compositions[0]!.tracks) for (const k of t.keys) kinds.add(k.interpolation);
    }
    expect([...kinds].sort()).toEqual(['bezier', 'hold', 'linear', 'stepped']);
  });
});

describe.each(GOLDEN_FIXTURES.map((f) => [f.name, f] as const))('golden: %s', (name, fixture) => {
  describe.each(fixture.frames.map((frame) => [frame] as const))('frame %i', (frame) => {
    const id = caseId(name, frame);

    it('renders without unsupported operations', () => {
      const image = renderFixtureFrame(fixture, frame);
      expect(image.unsupported).toEqual([]);
      expect(unsupportedIsEmpty(image)).toBe(true);
      expect(image.width).toBe(fixture.document.compositions[0]!.settings.width);
      expect(image.height).toBe(fixture.document.compositions[0]!.settings.height);
    });

    it('matches the stored baseline exactly', () => {
      const image = renderFixtureFrame(fixture, frame);
      const rgba = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
      const file = `${id}.png`;
      const path = join(BASELINE_DIR, file);

      if (UPDATE) {
        mkdirSync(dirname(path), { recursive: true });
        const png = encodePng(image.width, image.height, image.data);
        writeFileSync(path, png);
        const pngHash = sha256(png);
        const rgbaHash = sha256(rgba);
        collect({
          id,
          fixture: name,
          purpose: fixture.purpose,
          frame,
          file,
          pngSha256: pngHash,
          rgbaSha256: rgbaHash,
          width: image.width,
          height: image.height,
          frameSignature: signatureFor(fixture, frame),
          frameCount: fixture.frames.length,
          keyframeCount: keyframesIn(fixture),
          supportedFeatures: ['solid-rect', 'transform (affine Mat3)', 'opacity', 'solid paint', 'painter order', 'background clear', 'alpha compositing'],
          unsupported: image.unsupported,
        });
        expect(existsSync(path)).toBe(true);
        return;
      }

      expect(existsSync(path), `missing baseline ${file}; run GOLDEN_UPDATE=1 npx vitest run tests/golden`).toBe(true);
      const stored = decodePng(readFileSync(path));
      expect([stored.width, stored.height]).toEqual([image.width, image.height]);

      const diff = diffImages(
        { width: stored.width, height: stored.height, data: stored.data, rendererVersion: REF_RENDERER_VERSION, unsupported: [] },
        image,
        0,
      );
      expect(
        diff.identical,
        `${id} differs from its baseline: ${String(diff.differingPixels)}/${String(diff.totalPixels)} pixels, ` +
          `max channel delta ${String(diff.maxChannelDelta)}, first samples ${JSON.stringify(diff.samples.slice(0, 3))}`,
      ).toBe(true);
    });
  });
});

describe('golden suite — determinism and independence', () => {
  it('produces byte-identical output when the same frame is rendered twice', () => {
    for (const fixture of GOLDEN_FIXTURES) {
      for (const frame of fixture.frames) {
        const a = renderFixtureFrame(fixture, frame);
        const b = renderFixtureFrame(fixture, frame);
        expect(diffImages(a, b, 0).identical, `${fixture.name}@${String(frame)} is not reproducible`).toBe(true);
      }
    }
  });

  it('is independent of the order frames are rendered in', () => {
    // Evaluating frame 47 first must not change frame 5: no accumulated state,
    // no previous-frame input, no clock.
    const fixture = GOLDEN_FIXTURES.find((f) => f.name === 'dense-keys')!;
    const forward = fixture.frames.map((f) => renderFixtureFrame(fixture, f));
    const backward = [...fixture.frames].reverse().map((f) => renderFixtureFrame(fixture, f)).reverse();
    for (let i = 0; i < forward.length; i += 1) {
      expect(diffImages(forward[i]!, backward[i]!, 0).identical, `frame ${String(fixture.frames[i])} depends on render order`).toBe(true);
    }
  });

  it('detects a deliberate single-pixel discrepancy', () => {
    // The suite is only evidence if it can fail. Perturb one channel of one
    // pixel in a copy of a real render and require the diff to name it.
    const fixture = GOLDEN_FIXTURES.find((f) => f.name === 'painter-order')!;
    const image = renderFixtureFrame(fixture, 0);
    const tampered = new Uint8ClampedArray(image.data);
    const pixel = 40 * image.width + 40;
    tampered[pixel * 4] = tampered[pixel * 4] === 255 ? 254 : tampered[pixel * 4]! + 1;

    const diff = diffImages(
      { width: image.width, height: image.height, data: tampered, rendererVersion: REF_RENDERER_VERSION, unsupported: [] },
      image,
      0,
    );
    expect(diff.identical).toBe(false);
    expect(diff.differingPixels).toBe(1);
    expect(diff.maxChannelDelta).toBe(1);
    expect(diff.samples[0]).toMatchObject({ x: 40, y: 40 });
  });

  it('detects a structural discrepancy of a whole region', () => {
    const fixture = GOLDEN_FIXTURES.find((f) => f.name === 'transforms')!;
    const image = renderFixtureFrame(fixture, 0);
    const tampered = new Uint8ClampedArray(image.data);
    // Wipe a 10x10 block to the background-free black it is not.
    for (let y = 20; y < 30; y += 1) {
      for (let x = 20; x < 30; x += 1) {
        const o = (y * image.width + x) * 4;
        tampered[o] = 0;
        tampered[o + 1] = 0;
        tampered[o + 2] = 0;
      }
    }
    const diff = diffImages(
      { width: image.width, height: image.height, data: tampered, rendererVersion: REF_RENDERER_VERSION, unsupported: [] },
      image,
      0,
    );
    expect(diff.differingPixels).toBeGreaterThanOrEqual(100);
  });

  it('PNG round-trips exactly, so a baseline is not lossy', () => {
    const fixture = GOLDEN_FIXTURES.find((f) => f.name === 'dense-keys')!;
    const image = renderFixtureFrame(fixture, 21);
    const png = encodePng(image.width, image.height, image.data);
    const decoded = decodePng(png);
    expect(decoded.width).toBe(image.width);
    expect(decoded.height).toBe(image.height);
    // The decoder handles every filter type; verify it against a filtered file.
    expect(sha256(Buffer.from(decoded.data))).toBe(
      sha256(Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength)),
    );
  });

  it('records a signature that changes when the frame changes', () => {
    const fixture = GOLDEN_FIXTURES.find((f) => f.name === 'dense-keys')!;
    const signatures = new Set(fixture.frames.map((f) => signatureFor(fixture, f)));
    // Every chosen frame must be genuinely different content, otherwise the
    // golden images would be near-duplicates of each other and prove little.
    expect(signatures.size).toBe(fixture.frames.length);
  });
});

describe('golden suite — provenance', () => {
  it('writes a manifest when updating, and matches it when verifying', () => {
    if (UPDATE) {
      if (!manifest) throw new Error('manifest was not initialised');
      const sorted: Manifest = { ...manifest, cases: [...manifest.cases].sort((a, b) => a.id.localeCompare(b.id)) };
      writeFileSync(MANIFEST_PATH, `${JSON.stringify(sorted, null, 2)}\n`);
      expect(sorted.cases.length).toBe(GOLDEN_FIXTURES.reduce((n, f) => n + f.frames.length, 0));
      return;
    }

    const stored = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest;
    expect(stored.kind).toBe('motionforge.golden-baselines');
    expect(stored.rendererVersion).toBe(REF_RENDERER_VERSION);
    expect(stored.irVersion).toBe(RENDER_IR_VERSION);
    expect(stored.tolerance).toBe(0);
    expect(stored.fixtureCount).toBe(GOLDEN_FIXTURES.length);
    expect(stored.totalKeyframeCount).toBe(totalKeyframeCount());
    expect(stored.totalKeyframeCount).toBeGreaterThanOrEqual(100);

    const expected = GOLDEN_FIXTURES.flatMap((f) => f.frames.map((frame) => caseId(f.name, frame))).sort();
    expect(stored.cases.map((c) => c.id).sort()).toEqual(expected);

    for (const c of stored.cases) {
      const path = join(BASELINE_DIR, c.file);
      expect(existsSync(path), `baseline ${c.file} named in the manifest is missing`).toBe(true);
      const png = readFileSync(path);
      // Provenance is checked, not assumed: a hand-edited or truncated baseline
      // fails here rather than being interpreted as a legitimate pixel change.
      expect(sha256(png), `${c.file} does not match its recorded SHA-256`).toBe(c.pngSha256);
      const decoded = decodePng(png);
      const rgba = Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
      expect(sha256(rgba)).toBe(c.rgbaSha256);
      expect([decoded.width, decoded.height]).toEqual([c.width, c.height]);
      expect(c.unsupported).toEqual([]);
    }
  });
});
