/**
 * R5 golden images: the R5.4 effects (glow, gradient ramp, fill, tint) and the four R5.3 track-matte
 * modes, each through the whole document path — a validated project document, the shipping
 * evaluator, and the reference compositor (`renderComposition`) — compared byte for byte (tolerance
 * 0) against a stored PNG.
 *
 * `golden.test.ts` covers the Stage 3 solid-rectangle reference; effects and mattes need the
 * compositor, so they have their own baselines here (`baselines/r5/`, with `manifest.json` recording
 * every PNG and RGBA hash and the frame signature). The GPU agrees with these images to the
 * documented tolerance: `tests/gpu/reference-comparison.spec.ts`.
 *
 * Update (a reviewed change): `GOLDEN_UPDATE=1 npx vitest run tests/golden`.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import {
  addLayer,
  createProject,
  validateProjectDocument,
  type DocumentTrack,
  type Effect,
  type Layer,
  type ProjectDocument,
  type TrackMatteMode,
} from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { renderComposition } from '@mf/render-ref';
import { decodePng, encodePng } from './png.js';
import { FIXTURE_CLOCK } from './fixtures.js';

const DIR = join(process.cwd(), 'tests', 'golden', 'baselines', 'r5');
const MANIFEST = join(DIR, 'manifest.json');
const UPDATE = process.env['GOLDEN_UPDATE'] === '1';
const W = 160;
const H = 96;

const sha256 = (b: Uint8Array | Uint8ClampedArray) => createHash('sha256').update(b).digest('hex');

interface Fixture {
  readonly name: string;
  readonly purpose: string;
  readonly document: ProjectDocument;
  readonly frames: readonly number[];
}

/** A shape layer: a rect or ellipse at (x, y) in composition pixels, with a fill and effects. */
interface ShapeSpec {
  readonly name: string;
  readonly kind: 'rect' | 'ellipse';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill: { r: number; g: number; b: number; a: number };
  readonly effects?: readonly Effect[];
  readonly visible?: boolean;
}

function build(specs: readonly ShapeSpec[], background = { r: 0.08, g: 0.09, b: 0.12, a: 1 }): { doc: ProjectDocument; ids: Map<string, string> } {
  const idSource = sequentialIdSource();
  let doc = createProject({ name: 'R5 golden', ids: idSource, now: FIXTURE_CLOCK, width: W, height: H, durationFrames: 30 });
  for (const s of specs) doc = addLayer(doc, { ids: idSource, name: s.name, kind: 'shape' });
  const ids = new Map<string, string>();
  const comp = doc.compositions[0]!;
  const layers = comp.layers.map((l, i) => {
    const s = specs[i]!;
    ids.set(s.name, l.id as string);
    const geometry = s.kind === 'rect'
      ? { kind: 'rect' as const, x: 0, y: 0, width: s.width, height: s.height, cornerRadius: 0 }
      : { kind: 'ellipse' as const, x: 0, y: 0, width: s.width, height: s.height };
    return {
      ...l,
      transform: { ...l.transform, x: s.x, y: s.y },
      shape: geometry,
      fill: s.fill,
      visible: s.visible ?? true,
      ...(s.effects ? { effects: s.effects } : {}),
    } as Layer;
  });
  doc = { ...doc, compositions: [{ ...comp, settings: { ...comp.settings, background }, layers }] };
  return { doc, ids };
}

const fx = (id: string, type: Effect['type'], params: Record<string, number>, extra: Partial<Effect> = {}): Effect => ({ id, type, enabled: true, opacity: 1, params, ...extra });

function effectsFixture(): Fixture {
  const { doc, ids } = build([
    // Glow: a bright ellipse, its intensity animated 0.4 → 2 over the clip.
    { name: 'Glow', kind: 'ellipse', x: 12, y: 8, width: 52, height: 36, fill: { r: 1, g: 0.85, b: 0.4, a: 1 }, effects: [fx('fx-1', 'glow', { radius: 10, threshold: 0.3, intensity: 0.4 })] },
    // Gradient ramp, linear across the rect, red → blue.
    { name: 'Ramp', kind: 'rect', x: 88, y: 8, width: 60, height: 36, fill: { r: 1, g: 1, b: 1, a: 1 }, effects: [fx('fx-1', 'gradient-ramp', { startX: 88, startY: 8, endX: 148, endY: 44, shape: 0 }, { color: { r: 0.9, g: 0.1, b: 0.1, a: 1 }, secondaryColor: { r: 0.1, g: 0.2, b: 0.9, a: 1 } })] },
    // Radial ramp then a half-strength fill.
    { name: 'Fill', kind: 'ellipse', x: 12, y: 52, width: 52, height: 36, fill: { r: 1, g: 1, b: 1, a: 1 }, effects: [
      fx('fx-1', 'gradient-ramp', { startX: 38, startY: 70, endX: 64, endY: 70, shape: 1 }),
      fx('fx-2', 'fill', {}, { color: { r: 0.1, g: 0.8, b: 0.4, a: 0.5 } }),
    ] },
    // A grey ramp, tinted deep blue → orange (a duotone), at 80% mix.
    { name: 'Tint', kind: 'rect', x: 88, y: 52, width: 60, height: 36, fill: { r: 1, g: 1, b: 1, a: 1 }, effects: [
      fx('fx-1', 'gradient-ramp', { startX: 88, startY: 52, endX: 148, endY: 52, shape: 0 }),
      fx('fx-2', 'tint', {}, { color: { r: 0.05, g: 0.04, b: 0.3, a: 1 }, secondaryColor: { r: 1, g: 0.6, b: 0.2, a: 1 }, opacity: 0.8 }),
    ] },
  ]);
  const comp = doc.compositions[0]!;
  const track: DocumentTrack = {
    layerId: ids.get('Glow')! as DocumentTrack['layerId'],
    property: 'effect.fx-1.intensity',
    keys: [
      { frame: 0, value: 0.4, interpolation: 'linear' },
      { frame: 29, value: 2, interpolation: 'linear' },
    ],
  } as DocumentTrack;
  return {
    name: 'r5-effects',
    purpose: 'Glow (intensity animated), a linear gradient ramp, a radial ramp under a half fill, and a tint at 80% mix.',
    document: { ...doc, compositions: [{ ...comp, tracks: [track] }] },
    frames: [0, 29],
  };
}

function mattesFixture(): Fixture {
  // Four columns, one per mode. Each subject is an orange rect; its matte (hidden by the command
  // in the app, hidden here directly) is an ellipse carrying a black → white ramp, so alpha and luma
  // give visibly different answers.
  const modes: readonly TrackMatteMode[] = ['alpha', 'alpha-inverted', 'luma', 'luma-inverted'];
  const specs: ShapeSpec[] = [];
  modes.forEach((mode, i) => {
    const x = 4 + i * 39;
    specs.push({ name: `Matte ${mode}`, kind: 'ellipse', x: x + 2, y: 14, width: 32, height: 68, fill: { r: 1, g: 1, b: 1, a: 1 }, visible: false, effects: [
      fx('fx-1', 'gradient-ramp', { startX: x, startY: 14, endX: x, endY: 82, shape: 0 }),
    ] });
    specs.push({ name: `Subject ${mode}`, kind: 'rect', x, y: 8, width: 36, height: 80, fill: { r: 0.95, g: 0.45, b: 0.1, a: 1 } });
  });
  const { doc, ids } = build(specs);
  const comp = doc.compositions[0]!;
  const layers = comp.layers.map((l) => {
    const mode = modes.find((m) => l.name === `Subject ${m}`);
    return mode ? ({ ...l, matte: { layerId: ids.get(`Matte ${mode}`)! as Layer['id'], mode } } as Layer) : l;
  });
  return {
    name: 'r5-mattes',
    purpose: 'One subject per track-matte mode (alpha, alpha inverted, luma, luma inverted) against a hidden ellipse with a vertical ramp.',
    document: { ...doc, compositions: [{ ...comp, layers }] },
    frames: [0],
  };
}

const FIXTURES: readonly Fixture[] = [effectsFixture(), mattesFixture()];

interface Case {
  readonly id: string;
  readonly fixture: string;
  readonly purpose: string;
  readonly frame: number;
  readonly file: string;
  readonly pngSha256: string;
  readonly rgbaSha256: string;
  readonly frameSignature: string;
}
const collected: Case[] = [];

const render = (f: Fixture, frame: number) => {
  const e = evaluateFrame(f.document, frame);
  if (!e.ok) throw new Error(`${f.name}@${String(frame)}: ${e.detail}`);
  return { image: renderComposition(e.frame), signature: e.signature };
};

describe.each(FIXTURES.map((f) => [f.name, f] as const))('R5 golden: %s', (name, fixture) => {
  it('is a valid project document', () => {
    const r = validateProjectDocument(JSON.parse(JSON.stringify(fixture.document)));
    expect(r.ok ? [] : r.issues).toEqual([]);
  });

  for (const frame of fixture.frames) {
    const id = `${name}@${String(frame).padStart(3, '0')}`;
    it(`${id} renders with no unsupported features and matches its baseline exactly`, () => {
      const { image, signature } = render(fixture, frame);
      expect(image.unsupported).toEqual([]);
      const file = `${id}.png`;
      const path = join(DIR, file);
      if (UPDATE) {
        mkdirSync(DIR, { recursive: true });
        const png = encodePng(image.width, image.height, image.data);
        writeFileSync(path, png);
        collected.push({ id, fixture: name, purpose: fixture.purpose, frame, file, pngSha256: sha256(png), rgbaSha256: sha256(image.data), frameSignature: signature });
        return;
      }
      expect(existsSync(path), `${file} baseline`).toBe(true);
      const stored = decodePng(readFileSync(path));
      expect([stored.width, stored.height]).toEqual([image.width, image.height]);
      expect(sha256(stored.data)).toBe(sha256(image.data));
      const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as { cases: Case[] };
      const entry = manifest.cases.find((c) => c.id === id);
      expect(entry?.rgbaSha256).toBe(sha256(image.data));
      expect(entry?.frameSignature).toBe(signature);
    });
  }
});

describe('R5 golden: the fixtures show what they claim', () => {
  it('the animated glow differs between its first and last frame', () => {
    const f = FIXTURES.find((x) => x.name === 'r5-effects')!;
    expect(sha256(render(f, 0).image.data)).not.toBe(sha256(render(f, 29).image.data));
  });

  it('each matte mode column differs from the others', () => {
    const f = FIXTURES.find((x) => x.name === 'r5-mattes')!;
    const { image } = render(f, 0);
    const column = (i: number) => {
      const out: number[] = [];
      // Red channel: the background is opaque, so the matte shows in colour, not alpha.
      for (let y = 0; y < H; y += 1) for (let x = 4 + i * 39; x < 40 + i * 39; x += 1) out.push(image.data[(y * W + x) * 4]!);
      return sha256(Uint8Array.from(out));
    };
    expect(new Set([0, 1, 2, 3].map(column)).size).toBe(4);
  });
});

afterAll(() => {
  if (!UPDATE || collected.length === 0) return;
  writeFileSync(MANIFEST, `${JSON.stringify({ kind: 'motionforge.golden-baselines.r5', tolerance: 0, renderer: '@mf/render-ref renderComposition', cases: collected }, null, 2)}\n`);
});
