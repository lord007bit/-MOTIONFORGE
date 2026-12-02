/**
 * Reference scenes for the profiling harness (renovation R1.7, plan §11.2).
 *
 * Every scene is built with the **same constructors and commands the UI uses** (`addLayer`,
 * `effectCommands`, `animCommands`, the scene-3D commands), with a deterministic id source and a
 * frozen clock, and is validated with `validateProjectDocument` before use. A scene the shipping
 * loader would reject cannot become a profiling baseline.
 *
 * | Id | Plan §11.2 | Contents |
 * |---|---|---|
 * | `a-solids-shapes` | (a) | 10 solids + 10 shapes, each with animated position, rotation and opacity |
 * | `b-text` | (b) | 3 text layers, each with a kinetic preset (rise, wave, scale-in) and a keyframed move |
 * | `c-graph` | (c) | one shape layer driven by a 6-node graph (noise → blur → levels → hue/sat → directional blur → output) |
 * | `c2-graph-animated` | (c), R5 | scene (c) with the blur radius keyed 2 → 20 over the timeline: a new graph execution every frame |
 * | `g-effects-mattes` | R5 | full-frame ramp + glow, fill + tint, and a luma-matted solid: the v7 effects and a track matte |
 * | `d-particles` | (d) | one emitter at its 2 000-particle capacity (rate 1 200/s, 2.5 s lifetime, burst 400) |
 * | `e-3d-shadows` | (e) | one 3D layer: 6 primitives, directional + spot light, shadows on, camera |
 * | `f-mixed` | (f) | a production-like mix: background solid, animated card, title + subtitle, particles, a 3D layer |
 *
 * Scene (g), the 60 s 1080p export, is not built here: it is an export-throughput run and is
 * documented in `docs/renovation/PROFILING.md` as a gap to close in R7, where MP4 export lands.
 */
import {
  addLayer,
  createProject,
  DEFAULT_EMITTER,
  DEFAULT_GRAPH_SETTINGS,
  DEFAULT_SIMULATION,
  primaryComposition,
  validateProjectDocument,
  type NodeGraph,
  type ProjectDocument,
} from '@mf/doc';
import { effectCommands } from '../../apps/motionforge/src/commands/effectCommands.js';
import { animCommands } from '../../apps/motionforge/src/commands/animCommands.js';
import { setSolidContent } from '../../apps/motionforge/src/commands/layerCommands.js';
import { addSceneCamera, addSceneLight, addSceneObject, updateSceneSettings } from '../../apps/motionforge/src/commands/scene3dCommands.js';

export interface ReferenceScene {
  readonly id: string;
  readonly purpose: string;
  readonly document: ProjectDocument;
  /** Frames the CPU harness evaluates; the browser harness scrubs `0..scrubFrames-1`. */
  readonly frames: readonly number[];
}

const NOW = (): Date => new Date('2026-01-01T00:00:00.000Z');

function idSource(prefix: string): { next: () => string } {
  let n = 0;
  return { next: () => `${prefix}-${String(++n)}` };
}

const T = (x: number, y: number, opacity = 1) => ({ x, y, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity });

function lastLayerId(doc: ProjectDocument): string {
  return primaryComposition(doc)!.layers.at(-1)!.id as string;
}

function key(doc: ProjectDocument, layerId: string, property: string, frame: number, value: number): ProjectDocument {
  return animCommands.setKey(doc, layerId, property, { frame, value, interpolation: 'bezier' });
}

function base(name: string, prefix: string) {
  const ids = idSource(prefix);
  const doc = createProject({ name, ids: ids as never, now: NOW });
  return { ids, doc };
}

function validated(doc: ProjectDocument, id: string): ProjectDocument {
  const result = validateProjectDocument(JSON.parse(JSON.stringify(doc)) as unknown);
  if (!result.ok) {
    throw new Error(`reference scene ${id} is not a valid document: ${JSON.stringify(result).slice(0, 400)}`);
  }
  return doc;
}

function solidsAndShapes(): ProjectDocument {
  let { ids, doc } = base('Perf (a) solids and shapes', 'a');
  for (let i = 0; i < 20; i += 1) {
    const isShape = i % 2 === 1;
    doc = addLayer(doc, {
      ids: ids as never,
      name: `${isShape ? 'Shape' : 'Solid'} ${String(i + 1)}`,
      kind: isShape ? 'shape' : 'solid',
      transform: T(120 + (i % 5) * 360, 140 + Math.floor(i / 5) * 240),
    });
    const id = lastLayerId(doc);
    if (isShape) {
      const geometry =
        i % 4 === 1
          ? ({ kind: 'ellipse', x: 0, y: 0, width: 160, height: 120 } as const)
          : ({ kind: 'polygon', sides: 6, radius: 80, rotationDeg: 0 } as const);
      doc = effectCommands.setLayerGeometry(doc, id, geometry);
      doc = effectCommands.setLayerFill(doc, id, { r: 0.2 + i * 0.03, g: 0.5, b: 0.9 - i * 0.03, a: 1 });
    }
    doc = key(doc, id, 'transform.x', 0, 120 + (i % 5) * 360);
    doc = key(doc, id, 'transform.x', 299, 220 + (i % 5) * 360);
    doc = key(doc, id, 'transform.rotationDeg', 0, 0);
    doc = key(doc, id, 'transform.rotationDeg', 299, 360);
    doc = key(doc, id, 'transform.opacity', 0, 0.4);
    doc = key(doc, id, 'transform.opacity', 150, 1);
  }
  return doc;
}

function textScene(): ProjectDocument {
  let { ids, doc } = base('Perf (b) text', 'b');
  const lines = ['MOTIONFORGE', 'kinetic typography', 'reference scene b'];
  lines.forEach((text, i) => {
    doc = addLayer(doc, { ids: ids as never, name: `Text ${String(i + 1)}`, kind: 'text', transform: T(960, 360 + i * 180) });
    const id = lastLayerId(doc);
    doc = effectCommands.setLayerText(doc, id, {
      text,
      fontId: 'noto-sans',
      fontSize: i === 0 ? 120 : 64,
      lineHeight: 1.1,
      align: 'center',
      color: { r: 0.95, g: 0.96, b: 1, a: 1 },
    });
    // A real kinetic preset per line (per-glyph animation), plus a keyframed layer move.
    const presets = ['rise', 'wave', 'scale-in'] as const;
    doc = effectCommands.setLayerKinetic(doc, id, { preset: presets[i]!, stagger: 2, duration: 20, order: 'sequential' });
    doc = key(doc, id, 'transform.x', 0, 900);
    doc = key(doc, id, 'transform.x', 299, 1020);
  });
  return doc;
}

const node = (id: string, type: string, params: Record<string, unknown> = {}, x = 0) =>
  ({ id, type, x, y: 0, params }) as unknown as NodeGraph['nodes'][number];
const link = (id: string, from: string, to: string) =>
  ({ id, from: { node: from, port: 'out' }, to: { node: to, port: 'in' } }) as unknown as NodeGraph['connections'][number];

function graphScene(): ProjectDocument {
  let { ids, doc } = base('Perf (c) graph', 'c');
  doc = addLayer(doc, { ids: ids as never, name: 'Graph host', kind: 'shape', transform: T(960, 540) });
  const id = lastLayerId(doc);
  doc = effectCommands.setLayerGeometry(doc, id, { kind: 'rect', x: 0, y: 0, width: 1280, height: 720, cornerRadius: 0 });
  doc = effectCommands.setLayerFill(doc, id, { r: 1, g: 1, b: 1, a: 1 });
  const graph = {
    id: 'graph-c',
    name: 'Graph-heavy',
    version: 1,
    settings: DEFAULT_GRAPH_SETTINGS,
    nodes: [
      node('noise', 'source.noise', {}, 0),
      node('blur', 'filter.blur', {}, 200),
      node('levels', 'colour.levels', {}, 400),
      node('hue', 'colour.hue-saturation', {}, 600),
      node('dblur', 'filter.directional-blur', {}, 800),
      node('out', 'output.result', {}, 1000),
    ],
    connections: [link('l1', 'noise', 'blur'), link('l2', 'blur', 'levels'), link('l3', 'levels', 'hue'), link('l4', 'hue', 'dblur'), link('l5', 'dblur', 'out')],
    outputNodeId: 'out',
  } as unknown as NodeGraph;
  doc = {
    ...doc,
    graphs: [graph],
    compositions: doc.compositions.map((c) => ({ ...c, layers: c.layers.map((l) => (l.id === id ? { ...l, graphId: 'graph-c' } : l)) })),
  } as ProjectDocument;
  return doc;
}

/** Scene (c) with an animated graph parameter (R5.1): every frame is a distinct graph execution. */
function animatedGraphScene(): ProjectDocument {
  let doc = graphScene();
  const id = primaryComposition(doc)!.layers[0]!.id as string;
  doc = { ...doc, name: 'Perf (c2) animated graph' };
  doc = animCommands.setKey(doc, id, 'graph.blur.radius', { frame: 0, value: 2, interpolation: 'linear' });
  doc = animCommands.setKey(doc, id, 'graph.blur.radius', { frame: 299, value: 20, interpolation: 'linear' });
  return doc;
}

/** The R5 effects and a track matte, at 1080p: what a title card with a glow and a ramp costs. */
function effectsMattesScene(): ProjectDocument {
  let { ids, doc } = base('Perf (g) effects and mattes', 'g');
  // A full-frame ramp background with a glow.
  doc = addLayer(doc, { ids: ids as never, name: 'Ramp', kind: 'solid', transform: T(0, 0) });
  const ramp = lastLayerId(doc);
  const full = (d: ProjectDocument, layerId: string) => setSolidContent(d, layerId, { width: 1920, height: 1080 })?.doc ?? d;
  doc = full(doc, ramp);
  doc = effectCommands.addEffect(doc, ramp, 'gradient-ramp', 'g-fx-1');
  doc = effectCommands.addEffect(doc, ramp, 'glow', 'g-fx-2');
  // A card: fill + tint.
  doc = addLayer(doc, { ids: ids as never, name: 'Card', kind: 'shape', transform: T(960, 540) });
  const card = lastLayerId(doc);
  doc = effectCommands.setLayerGeometry(doc, card, { kind: 'rect', x: -400, y: -200, width: 800, height: 400, cornerRadius: 24 });
  doc = effectCommands.setLayerFill(doc, card, { r: 0.9, g: 0.4, b: 0.2, a: 1 });
  doc = effectCommands.addEffect(doc, card, 'fill', 'g-fx-3');
  doc = effectCommands.addEffect(doc, card, 'tint', 'g-fx-4');
  doc = key(doc, card, 'transform.rotationDeg', 0, 0);
  doc = key(doc, card, 'transform.rotationDeg', 299, 30);
  // A solid shown through a luma matte of an ellipse.
  doc = addLayer(doc, { ids: ids as never, name: 'Matte', kind: 'shape', transform: T(960, 540) });
  const matte = lastLayerId(doc);
  doc = effectCommands.setLayerGeometry(doc, matte, { kind: 'ellipse', x: -300, y: -300, width: 600, height: 600 });
  doc = effectCommands.setLayerFill(doc, matte, { r: 1, g: 1, b: 1, a: 1 });
  doc = addLayer(doc, { ids: ids as never, name: 'Matted', kind: 'solid', transform: T(0, 0) });
  const matted = lastLayerId(doc);
  doc = full(doc, matted);
  doc = {
    ...doc,
    compositions: doc.compositions.map((c) => ({
      ...c,
      layers: c.layers.map((l) => (l.id === matted ? { ...l, matte: { layerId: matte, mode: 'luma' } } : l.id === matte ? { ...l, visible: false } : l)),
    })),
  } as ProjectDocument;
  return doc;
}

function particleScene(): ProjectDocument {
  let { ids, doc } = base('Perf (d) particles at capacity', 'd');
  doc = addLayer(doc, { ids: ids as never, name: 'Emitter', kind: 'particle', transform: T(960, 900) });
  doc = effectCommands.createParticleLayer(doc, lastLayerId(doc), {
    emitter: { ...DEFAULT_EMITTER, rate: 1_200, burst: 400, lifetimeMin: 2, lifetimeMax: 2.5, capacity: 2_000, seed: 11, speed: 260 },
    simulation: DEFAULT_SIMULATION,
  });
  return doc;
}

function add3d(doc: ProjectDocument, ids: { next: () => string }, name: string): ProjectDocument {
  doc = addLayer(doc, { ids: ids as never, name, kind: 'scene3d', transform: T(0, 0) });
  const id = lastLayerId(doc);
  const prims = ['box', 'sphere', 'cylinder', 'cone', 'torus', 'plane'] as const;
  prims.forEach((primitive, i) => {
    doc = addSceneObject(
      doc,
      id,
      primitive === 'plane'
        ? { primitive, position: [0, -1, 0], geometry: { width: 10, height: 10 } }
        : { primitive, position: [-2.5 + i, 0, 0] },
      ids as never,
    ).doc;
  });
  doc = addSceneLight(doc, id, 'directional', ids as never, [3, 5, 4]).doc;
  doc = addSceneLight(doc, id, 'spot', ids as never, [-3, 4, 3]).doc;
  doc = addSceneCamera(doc, id, ids as never).doc;
  doc = updateSceneSettings(doc, id, { shadowsEnabled: true });
  return doc;
}

function scene3d(): ProjectDocument {
  const { ids, doc } = base('Perf (e) 3D with shadows', 'e');
  return add3d(doc, ids, '3D scene');
}

function mixed(): ProjectDocument {
  let { ids, doc } = base('Perf (f) mixed', 'f');
  doc = addLayer(doc, { ids: ids as never, name: 'Background', kind: 'solid', transform: T(960, 540) });
  doc = add3d(doc, ids, '3D backdrop');
  doc = addLayer(doc, { ids: ids as never, name: 'Card', kind: 'shape', transform: T(960, 540) });
  const card = lastLayerId(doc);
  doc = effectCommands.setLayerGeometry(doc, card, { kind: 'rect', x: 0, y: 0, width: 720, height: 420, cornerRadius: 18 });
  doc = effectCommands.setLayerFill(doc, card, { r: 0.12, g: 0.16, b: 0.24, a: 0.85 });
  doc = key(doc, card, 'transform.scaleX', 0, 0.82);
  doc = key(doc, card, 'transform.scaleX', 30, 1);
  for (const [i, text] of ['MOTIONFORGE', 'reference scene f'].entries()) {
    doc = addLayer(doc, { ids: ids as never, name: i === 0 ? 'Title' : 'Subtitle', kind: 'text', transform: T(960, 500 + i * 110) });
    doc = effectCommands.setLayerText(doc, lastLayerId(doc), {
      text,
      fontId: 'noto-sans',
      fontSize: i === 0 ? 96 : 40,
      lineHeight: 1.1,
      align: 'center',
      color: { r: 0.95, g: 0.96, b: 1, a: 1 },
    });
  }
  doc = addLayer(doc, { ids: ids as never, name: 'Sparks', kind: 'particle', transform: T(960, 860) });
  doc = effectCommands.createParticleLayer(doc, lastLayerId(doc), {
    emitter: { ...DEFAULT_EMITTER, burst: 40, seed: 7 },
    simulation: DEFAULT_SIMULATION,
  });
  return doc;
}

const FRAMES = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270];

export function buildReferenceScenes(): readonly ReferenceScene[] {
  const defs: [string, string, () => ProjectDocument][] = [
    ['a-solids-shapes', '20 animated solids and shapes', solidsAndShapes],
    ['b-text', '3 text layers with kinetic presets', textScene],
    ['c-graph', 'one layer driven by a 6-node image graph', graphScene],
    ['c2-graph-animated', 'scene (c) with an animated graph parameter: one graph execution per frame', animatedGraphScene],
    ['g-effects-mattes', 'ramp + glow, fill + tint and a luma track matte at 1080p', effectsMattesScene],
    ['d-particles', 'one emitter at 2 000-particle capacity', particleScene],
    ['e-3d-shadows', '3D layer, 6 primitives, 2 shadow-casting lights', scene3d],
    ['f-mixed', 'production-like mix of every common layer kind', mixed],
  ];
  return defs.map(([id, purpose, build]) => ({ id, purpose, document: validated(build(), id), frames: FRAMES }));
}
