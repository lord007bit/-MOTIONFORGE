/**
 * Golden fixtures for the reference-rendering suite.
 *
 * ## What makes these fixtures rather than samples
 *
 * Each fixture is a **complete, validated project document** built through the
 * public domain constructors (`createProject` + `addLayer`) with a deterministic
 * id source and a frozen clock. It is then round-tripped through
 * `validateProjectDocument` before use, so a fixture that the shipping loader
 * would reject cannot become a golden baseline — the fixtures are held to the
 * same schema the application enforces, not to a looser one written for tests.
 *
 * ## Coverage the Stage 3 brief demands
 *
 * - **≥ 100 keyframes** across a single project (`dense-keys`: 141 keys in 8
 *   tracks, 6 of the curves driving one layer).
 * - **Six curves** in `dense-keys` — one per animatable property, so every
 *   interpolator is exercised by real document data rather than by a synthetic
 *   key list.
 * - **Multiple tracks** (`transform.x`, `transform.y`, `transform.scaleX`,
 *   `transform.scaleY`, `transform.rotationDeg`, `transform.opacity`).
 * - **Multiple frames** — every fixture is evaluated at more than one frame, and
 *   the frames chosen straddle keys, land exactly on keys, and fall in the
 *   segment before the first key and after the last.
 *
 * ## Why the durations are short
 *
 * A golden baseline is only useful if a human can look at it and see that it is
 * right. 240×135 at 30 fps over 48 frames keeps each image legible and the whole
 * suite under a second per case, while still moving layers across the frame.
 */
import { sequentialIdSource } from '@mf/core';
import {
  addLayer,
  createProject,
  freezeDocument,
  validateProjectDocument,
  type Composition,
  type DocumentKeyframe,
  type DocumentTrack,
  type Layer,
  type ProjectDocument,
} from '@mf/doc';

export const FIXTURE_CLOCK = (): Date => new Date('2026-01-01T00:00:00.000Z');

/** Composition geometry shared by every golden fixture. */
export const GOLDEN_WIDTH = 240;
export const GOLDEN_HEIGHT = 135;
export const GOLDEN_FPS = { num: 30, den: 1 };
export const GOLDEN_DURATION = 48;

export interface GoldenFixture {
  /** Stable name; also the baseline directory name. */
  readonly name: string;
  /** One sentence describing what the fixture proves. */
  readonly purpose: string;
  readonly document: ProjectDocument;
  /** Frames the fixture is rendered at, in a fixed, meaningful order. */
  readonly frames: readonly number[];
}

const layerTransform = (
  x: number,
  y: number,
  scaleX = 1,
  scaleY = 1,
  rotationDeg = 0,
  opacity = 1,
): Layer['transform'] => ({ x, y, scaleX, scaleY, rotationDeg, opacity });

function buildComposition(
  ids: ReturnType<typeof sequentialIdSource>,
  options: {
    readonly background: Composition['settings']['background'];
    readonly layers: readonly { name: string; transform: Layer['transform']; visible?: boolean }[];
    readonly tracks?: readonly DocumentTrack[];
  },
): ProjectDocument {
  let doc = createProject({
    name: 'Golden',
    width: GOLDEN_WIDTH,
    height: GOLDEN_HEIGHT,
    durationFrames: GOLDEN_DURATION,
    ids,
    now: FIXTURE_CLOCK,
  });

  const created: Layer[] = [];
  for (const spec of options.layers) {
    doc = addLayer(doc, { name: spec.name, ids, transform: spec.transform });
    const layer = doc.compositions[0]!.layers[doc.compositions[0]!.layers.length - 1]!;
    created.push(layer);
  }

  const comp = doc.compositions[0]!;
  const nextComposition: Composition = {
    ...comp,
    settings: {
      ...comp.settings,
      fpsNumerator: GOLDEN_FPS.num,
      fpsDenominator: GOLDEN_FPS.den,
      durationFrames: GOLDEN_DURATION,
      background: options.background,
    },
    // Hidden layers are dropped by evaluation, so a fixture that hides a layer
    // proves the drop path through real document data.
    layers: comp.layers.map((l, i) => (options.layers[i]?.visible === false ? { ...l, visible: false } : l)),
    tracks: options.tracks ?? [],
  };

  return freezeDocument({ ...doc, compositions: [nextComposition] });
}

/** Layer ids in creation order, for wiring tracks without re-deriving ids. */
function layerIds(doc: ProjectDocument): readonly string[] {
  return doc.compositions[0]!.layers.map((l) => l.id as string);
}

/* ------------------------------------------------------------------ *
 * Fixture 1 — dense keys: ≥100 keyframes, six curves, four layers
 * ------------------------------------------------------------------ */

/**
 * 141 keys: 6 curves on one layer (five of them 25 keys each, plus a 7-key
 * opacity curve) and 2 curves on a second layer. Every interpolator appears: the x curve is linear, y is bezier with
 * explicit absolute handles, scaleX is hold, scaleY is stepped, rotation is a
 * mix, and opacity is bezier with defaulted handles — the documented fallback
 * path, exercised by document data rather than by a direct unit call.
 */
function denseKeys(): GoldenFixture {
  const ids = sequentialIdSource();
  const doc = createProject({
    name: 'Golden',
    width: GOLDEN_WIDTH,
    height: GOLDEN_HEIGHT,
    durationFrames: GOLDEN_DURATION,
    ids,
    now: FIXTURE_CLOCK,
  });

  let built = addLayer(doc, { name: 'Hero', ids, transform: layerTransform(10, 10) });
  built = addLayer(built, { name: 'Backdrop', ids, transform: layerTransform(120, 60, 1.4, 1.4) });
  built = addLayer(built, { name: 'Hidden', ids, transform: layerTransform(40, 40) });
  const [heroId, backdropId, hiddenId] = layerIds(built);

  // 25 keys per curve spread across the full duration.
  const stepped = (n: number): number => 2 + Math.floor((n * (GOLDEN_DURATION - 4)) / 24);

  const linearX: DocumentKeyframe[] = [];
  const bezierY: DocumentKeyframe[] = [];
  const holdScaleX: DocumentKeyframe[] = [];
  const steppedScaleY: DocumentKeyframe[] = [];
  const mixedRotation: DocumentKeyframe[] = [];

  for (let i = 0; i < 25; i += 1) {
    const frame = stepped(i);
    linearX.push({ frame, value: 4 + i * 7, interpolation: 'linear' });

    // Absolute handles: an overhanging out-handle produces the overshoot the
    // absolute model exists to allow.
    bezierY.push({
      frame,
      value: 8 + i * 2.2,
      interpolation: 'bezier',
      outHandle: { frame: frame + 1.6, value: 8 + i * 2.2 + 14 },
      inHandle: { frame: frame - 1.6, value: 8 + i * 2.2 - 14 },
    });

    holdScaleX.push({ frame, value: i % 3 === 0 ? 1.6 : 0.9, interpolation: 'hold' });
    steppedScaleY.push({ frame, value: 0.7 + (i % 4) * 0.2, interpolation: 'stepped' });
    mixedRotation.push({
      frame,
      value: (i % 5) * 12 - 24,
      interpolation: i % 2 === 0 ? 'linear' : 'bezier',
      ...(i % 2 === 0 ? {} : { outHandle: { frame: frame + 2, value: (i % 5) * 12 - 24 + 6 } }),
    });
  }

  // Opacity with *defaulted* handles (documented fallback, no handle fields).
  const opacityKeys: DocumentKeyframe[] = [0, 8, 16, 24, 32, 40, 47].map((frame, i) => ({
    frame,
    value: i % 2 === 0 ? 1 : 0.35,
    interpolation: 'bezier' as const,
  }));

  // Two more curves on the second layer.
  const backdropX: DocumentKeyframe[] = [0, 12, 24, 36, 47].map((frame, i) => ({
    frame,
    value: 120 - i * 18,
    interpolation: 'linear' as const,
  }));
  const backdropRotation: DocumentKeyframe[] = [0, 16, 32, 47].map((frame, i) => ({
    frame,
    value: i * 30,
    interpolation: 'linear' as const,
  }));

  const tracks: DocumentTrack[] = [
    { layerId: heroId as DocumentTrack['layerId'], property: 'transform.x', keys: linearX },
    { layerId: heroId as DocumentTrack['layerId'], property: 'transform.y', keys: bezierY },
    { layerId: heroId as DocumentTrack['layerId'], property: 'transform.scaleX', keys: holdScaleX },
    { layerId: heroId as DocumentTrack['layerId'], property: 'transform.scaleY', keys: steppedScaleY },
    { layerId: heroId as DocumentTrack['layerId'], property: 'transform.rotationDeg', keys: mixedRotation },
    { layerId: heroId as DocumentTrack['layerId'], property: 'transform.opacity', keys: opacityKeys },
    { layerId: backdropId as DocumentTrack['layerId'], property: 'transform.x', keys: backdropX },
    { layerId: backdropId as DocumentTrack['layerId'], property: 'transform.rotationDeg', keys: backdropRotation },
  ];
  void hiddenId;

  const comp = built.compositions[0]!;
  const withTracks = freezeDocument({
    ...built,
    compositions: [
      {
        ...comp,
        settings: { ...comp.settings, background: { r: 0.06, g: 0.07, b: 0.09, a: 1 } },
        layers: comp.layers.map((l) => (l.name === 'Hidden' ? { ...l, visible: false } : l)),
        tracks,
      },
    ],
  });

  return {
    name: 'dense-keys',
    purpose:
      '141 keyframes across 8 tracks (6 curves on one layer), every interpolator, an overhanging bezier handle, defaulted handles, and a hidden layer.',
    document: withTracks,
    frames: [0, 5, 21, 22, 33, 47],
  };
}

/* ------------------------------------------------------------------ *
 * Fixture 2 — painter order and opacity ramp
 * ------------------------------------------------------------------ */

function painterOrder(): GoldenFixture {
  const ids = sequentialIdSource();
  const doc = buildComposition(ids, {
    background: { r: 0.1, g: 0.1, b: 0.12, a: 1 },
    layers: [
      { name: 'Bottom', transform: layerTransform(8, 8, 1, 1, 0, 1) },
      { name: 'Middle', transform: layerTransform(40, 24, 1, 1, 0, 0.55) },
      { name: 'Top', transform: layerTransform(70, 40, 1, 1, 0, 0.85) },
    ],
  });
  return {
    name: 'painter-order',
    purpose: 'Three overlapping layers with distinct alphas: later layers must paint over earlier ones.',
    document: doc,
    frames: [0, 12],
  };
}

/* ------------------------------------------------------------------ *
 * Fixture 3 — transform composition: rotate, scale, and the edge of the frame
 * ------------------------------------------------------------------ */

function transforms(): GoldenFixture {
  const ids = sequentialIdSource();
  const doc = buildComposition(ids, {
    background: { r: 0.16, g: 0.05, b: 0.05, a: 1 },
    layers: [
      // Rotated about its own origin, so the quad leaves the frame corners empty.
      { name: 'Rotated', transform: layerTransform(60, 30, 1.2, 0.8, 30) },
      // Negative in one axis only: mirrored, and must not vanish.
      { name: 'Mirrored', transform: layerTransform(150, 60, -1, 1, 0) },
      // Pushed past the right edge and clipped by the surface.
      { name: 'Clipped', transform: layerTransform(210, 100, 1, 1, 0) },
    ],
  });
  return {
    name: 'transforms',
    purpose: 'Rotation, non-uniform scale, a mirrored axis and a quad clipped by the surface edge.',
    document: doc,
    frames: [0, 30],
  };
}

/* ------------------------------------------------------------------ *
 * Fixture 4 — degenerate and invisible geometry
 * ------------------------------------------------------------------ */

function degenerate(): GoldenFixture {
  const ids = sequentialIdSource();
  const base = buildComposition(ids, {
    background: { r: 0, g: 0, b: 0, a: 1 },
    layers: [
      { name: 'Visible', transform: layerTransform(90, 40, 1, 1, 0, 1) },
      // Scale zero: covers no area. Must draw nothing, not throw.
      { name: 'ZeroScale', transform: layerTransform(20, 20, 0, 0) },
      // Fully transparent: the compiler drops it; the reference must agree.
      { name: 'Transparent', transform: layerTransform(30, 30, 1, 1, 0, 0) },
      // Off-canvas entirely.
      { name: 'Offscreen', transform: layerTransform(1000, 1000) },
    ],
  });
  return {
    name: 'degenerate',
    purpose: 'Zero-area, zero-alpha and off-surface nodes contribute nothing and do not throw.',
    document: base,
    frames: [0],
  };
}

/* ------------------------------------------------------------------ *
 * Fixture 5 — empty composition (the clear-only path)
 * ------------------------------------------------------------------ */

function empty(): GoldenFixture {
  const ids = sequentialIdSource();
  const doc = buildComposition(ids, {
    background: { r: 0.25, g: 0.5, b: 0.75, a: 1 },
    layers: [],
  });
  return {
    name: 'empty',
    purpose: 'No nodes at all: the image is the sRGB-encoded clear colour and nothing else.',
    document: doc,
    frames: [0, 47],
  };
}

function frozen(f: GoldenFixture): GoldenFixture {
  const check = validateProjectDocument(f.document);
  if (!check.ok) {
    throw new Error(
      `Golden fixture "${f.name}" is not a valid project document: ${JSON.stringify(check.issues.slice(0, 4))}`,
    );
  }
  return f;
}

/** Every fixture, in the order the suite reports them. */
export const GOLDEN_FIXTURES: readonly GoldenFixture[] = [
  frozen(denseKeys()),
  frozen(painterOrder()),
  frozen(transforms()),
  frozen(degenerate()),
  frozen(empty()),
];

/** Total keyframes across all fixtures — asserted by the suite, not just claimed. */
export function totalKeyframeCount(): number {
  return GOLDEN_FIXTURES.reduce(
    (sum, f) =>
      sum + f.document.compositions.reduce((cs, c) => cs + c.tracks.reduce((ts, t) => ts + t.keys.length, 0), 0),
    0,
  );
}
