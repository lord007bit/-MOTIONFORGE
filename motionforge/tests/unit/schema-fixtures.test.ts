/**
 * Schema policy (plan §6.4): fixture projects for **every** prior version, round-trip, and visual
 * preservation — extended for the R3 bump to v5.
 *
 * `tests/fixtures/schema/v{1,2,3}-project.json` are the same small project — a graph layer with a
 * non-identity (and, before v4, inert) transform and transform keyframes, plus a moving solid —
 * as each schema version stored it. v1 has no tracks, so it is compared at frame 0 only.
 * `v4-project.json` is a richer v4 project (seven layers: solids at several indices including a
 * hidden one, a group with a parented child, an ellipse, animated layers).
 *
 * `v5-project.json` (R4.3) is a v5 project with two compositions — the second at 29.97 fps, shown
 * through a composition reference — solids with anchors, sizes and in/out points, a solid parented to
 * a rotating, scaled group, and an ellipse with fill, stroke, a feathered intersect mask and blur.
 *
 * `v6-project.json` (R5) is a v6 project: a graph layer whose graph is a gradient through a tint,
 * typed tracks (an animated solid colour and an animated anchor), parenting, a precomp, and an
 * ellipse with masks and effects.
 *
 * `v7-project.json` (R6) is a v7 project: everything the v6 fixture has, plus a track matte (a blue
 * solid matted by a red one) and a 29.97 fps precomp.
 *
 * `v8-project.json` (R6 follow-up F3) is the v7 project saved by the v8 app with what v8 added: a
 * model asset, an environment asset, and a 3D layer whose object is the model and whose scene is lit
 * by the environment at intensity 1.5, shown as background. The layer is hidden — the CPU reference
 * renderer has no 3D path — so its goldens are the 2D frames; what matters for v8→v9 is that every
 * 3D field survives migration unchanged, which the lossless test checks.
 *
 * `v9-project.json` (R7.7) is the v8 project saved by the v9 app with what v9 added (AgX tone
 * mapping at +0.5 EV on the 3D layer) plus project-level audio: one asset placed three times (at
 * frames 0 and 15, and a muted copy at 30), in the v9 shape — clips with no composition. The v10
 * migration assigns them to the first composition; `the v9 → v10 migration` below checks that is the
 * only change.
 *
 * `v10-project.json` (R8.8) is the v9 project saved by the v10 app with what v10 added: a fourth
 * audio clip that belongs to the second composition, and two export presets. Its 3D layer's model
 * object has no `animation` (v11), which the lossless test checks survives as absent.
 *
 * The visual-preservation reference is `golden/manifest.json`: SHA-256 of the RGBA8 frames the
 * evaluator of the fixture's own era rendered — the **v4** evaluator for v1–v4 (captured before any
 * v5 change), the **v5** evaluator for v5 (captured at 23a3527, before any R4 change) and the **v6**
 * evaluator for v6 (captured at e49110a, R4 signed off, before any R5 change) and the **v7** evaluator
 * for v7 (captured at 3ee6b71, before any v8 change) and the **v8** evaluator for v8 (captured at
 * 38986f4, R6 signed off, before any v9 change) and the **v9** evaluator for v9 (captured at 6529a9e
 * plus the R7 export work, before any v10 change; v10 changes no evaluator code) and the **v10**
 * evaluator for v10 (captured at 4d7520d, R7 complete, before any v11 change). A migrated document
 * must reproduce every one of them exactly.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  deserializeProject,
  legacySolid,
  serializeProject,
  type ProjectDocument,
} from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { renderComposition } from '@mf/render-ref';
import { evaluateGraphPixels } from '../../apps/motionforge/src/renderer/graph-pixels.js';

const fixture = (v: number) => readFileSync(`tests/fixtures/schema/v${String(v)}-project.json`, 'utf8');

function open(v: number): ProjectDocument {
  const r = deserializeProject(fixture(v));
  if (!r.ok) throw new Error(`v${String(v)} fixture did not open: ${r.error.message}`);
  return r.document;
}

function render(doc: ProjectDocument, frame: number): Buffer {
  const graphs = evaluateGraphPixels(doc, new Map());
  const e = evaluateFrame(doc, frame, { imagePixels: graphs.pixels });
  if (!e.ok) throw new Error(e.detail);
  expect(e.skipped).toEqual([]);
  return Buffer.from(renderComposition(e.frame).data);
}

/** What v3 drew for the graph layer: its output full-frame at identity, with the layer's opacity. */
function v3Reference(frame: number): Buffer {
  const raw = JSON.parse(fixture(3)) as { compositions: { layers: { graphId?: string; transform: Record<string, number> }[]; tracks: { layerId: string; property: string }[] }[] };
  const comp = raw.compositions[0]!;
  const graphLayerIds = new Set<string>();
  for (const l of comp.layers) {
    if (l.graphId) {
      graphLayerIds.add((l as unknown as { id: string }).id);
      Object.assign(l.transform, { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 });
    }
  }
  comp.tracks = comp.tracks.filter((t) => !(graphLayerIds.has(t.layerId) && t.property !== 'transform.opacity'));
  // The v3→v4 change is applied by hand above; the remaining steps (v4→v5) run as normal.
  (raw as unknown as Record<string, unknown>)['schemaVersion'] = 4;
  const r = deserializeProject(JSON.stringify(raw));
  if (!r.ok) throw new Error(r.error.message);
  return render(r.document, frame);
}

const golden = JSON.parse(readFileSync('tests/fixtures/schema/golden/manifest.json', 'utf8')) as {
  readonly frames: readonly number[];
  readonly sha256OfRenderedRgba8: Record<string, Record<string, string>>;
};
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe(`schema fixtures for every prior version (v1–v10 → v${String(CURRENT_SCHEMA_VERSION)})`, () => {
  it('has a fixture and golden frames for every version before the current one', () => {
    for (let v = 1; v < CURRENT_SCHEMA_VERSION; v += 1) {
      expect(() => fixture(v), `v${String(v)} fixture`).not.toThrow();
      expect(Object.keys(golden.sha256OfRenderedRgba8[`v${String(v)}`] ?? {}), `v${String(v)} golden`).toEqual(golden.frames.map(String));
    }
  });

  for (const v of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    it(`v${String(v)} opens, migrates to v${String(CURRENT_SCHEMA_VERSION)} and validates`, () => {
      const r = deserializeProject(fixture(v));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.document.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(r.migrated.length).toBe(CURRENT_SCHEMA_VERSION - v);
    });

    it(`v${String(v)} round-trips after migration (load → save → load)`, () => {
      const once = open(v);
      const again = deserializeProject(serializeProject(once));
      expect(again.ok).toBe(true);
      if (!again.ok) return;
      expect(again.migrated).toEqual([]);
      expect(serializeProject(again.document)).toBe(serializeProject(once));
    });

    it(`v${String(v)} renders every golden frame of the evaluator that wrote it, byte for byte`, () => {
      const doc = open(v);
      const expected = golden.sha256OfRenderedRgba8[`v${String(v)}`]!;
      for (const frame of golden.frames) {
        expect({ frame, sha: sha256(render(doc, frame)) }).toEqual({ frame, sha: expected[String(frame)] });
      }
    });
  }

  for (const v of [1, 2, 3]) {
    it(`v${String(v)} renders exactly as v3 did at frame 0`, () => {
      expect(render(open(v), 0).equals(v3Reference(0))).toBe(true);
    });
  }

  // v5 → v6 (R4.3), v6 → v7 (R5), v7 → v8 (R6.5), v8 → v9 (F3) and v10 → v11 (R8.8) only add optional fields, so all are version-only.
  for (const v of [5, 6, 7, 8, 10]) {
    it(`v${String(v)} → v${String(CURRENT_SCHEMA_VERSION)} is lossless: the document is identical apart from the version number`, () => {
      const raw = JSON.parse(fixture(v)) as Record<string, unknown>;
      const migrated = JSON.parse(serializeProject(open(v))) as Record<string, unknown>;
      expect(migrated['schemaVersion']).toBe(CURRENT_SCHEMA_VERSION);
      expect({ ...migrated, schemaVersion: v }).toEqual(raw);
    });
  }

  it('the v10 fixture exercises what v11 must preserve (per-composition audio, export presets, a model object with no clip)', () => {
    const doc = open(10);
    expect(doc.audio!.clips.map((c) => c.compositionId)).toEqual(['comp-main', 'comp-main', 'comp-main', 'comp-pre']);
    expect((doc.exportPresets ?? []).map((p) => p.name)).toEqual(['Web MP4', 'Half-size ZIP']);
    const object = doc.compositions.flatMap((c) => c.layers).find((l) => l.scene)!.scene!.objects[0]!;
    expect([object.primitive, 'animation' in object]).toEqual(['model', false]);
  });

  it('the v9 fixture exercises what v10 must preserve (tone mapping, and audio clips with no composition)', () => {
    const raw = JSON.parse(fixture(9)) as { audio: { clips: Record<string, unknown>[] } };
    expect(raw.audio.clips.map((c) => 'compositionId' in c)).toEqual([false, false, false]);
    const doc = open(9);
    const scene = doc.compositions.flatMap((c) => c.layers).find((l) => l.scene)!.scene!;
    expect(scene.toneMapping).toEqual({ operator: 'agx', exposure: 0.5 });
    expect(doc.audio!.clips.map((c) => [c.id, c.startFrame, c.muted])).toEqual([['clip-tone-v9', 0, false], ['clip-tone-v9-2', 15, false], ['clip-tone-v9-3', 30, true]]);
  });

  it('the v8 fixture exercises what v9 must preserve (a model asset and object, an environment asset and its settings)', () => {
    const doc = open(8);
    expect((doc.assets ?? []).map((a) => a.kind).sort()).toEqual(['environment', 'model']);
    const scene = doc.compositions.flatMap((c) => c.layers).find((l) => l.scene)!.scene!;
    expect(scene.objects.some((o) => o.primitive === 'model' && o.modelAssetId === 'asset-crate-v8')).toBe(true);
    expect(scene.environment).toEqual({ assetId: 'asset-studio-v8', intensity: 1.5, background: true });
    expect('toneMapping' in scene).toBe(false);
  });

  it('the v7 fixture exercises what v8 must preserve (a track matte, a graph layer, typed tracks, parenting, a precomp, masks, effects)', () => {
    const doc = open(7);
    const layers = doc.compositions.flatMap((c) => c.layers);
    expect(layers.some((l) => l.matte)).toBe(true);
    expect(layers.some((l) => l.graphId)).toBe(true);
    expect(doc.compositions.some((c) => (c.typedTracks ?? []).length > 0)).toBe(true);
    expect(layers.some((l) => l.kind === 'composition-ref')).toBe(true);
    expect(layers.some((l) => l.parentId)).toBe(true);
    expect(layers.some((l) => (l.masks ?? []).length > 0)).toBe(true);
    expect(layers.some((l) => (l.effects ?? []).length > 0)).toBe(true);
    expect(new Set(Object.values(golden.sha256OfRenderedRgba8['v7']!)).size).toBeGreaterThan(2);
  });

  it('the v6 fixture exercises what v7 must preserve (a graph layer, typed tracks, parenting, a precomp, masks, effects)', () => {
    const doc = open(6);
    const layers = doc.compositions.flatMap((c) => c.layers);
    expect((doc.graphs ?? []).length).toBeGreaterThan(0);
    expect(layers.some((l) => l.graphId)).toBe(true);
    expect(new Set(doc.compositions.flatMap((c) => (c.typedTracks ?? []).map((t) => t.valueType)))).toEqual(new Set(['color', 'vec2']));
    expect(layers.some((l) => l.kind === 'composition-ref')).toBe(true);
    expect(layers.some((l) => l.parentId)).toBe(true);
    expect(layers.some((l) => (l.masks ?? []).length > 0)).toBe(true);
    expect(layers.some((l) => (l.effects ?? []).length > 0)).toBe(true);
    expect(new Set(Object.values(golden.sha256OfRenderedRgba8['v6']!)).size).toBeGreaterThan(2);
  });

  it('the v5 fixture exercises what v6 must preserve (precomp at another fps, parenting, masks, effects, anchors)', () => {
    const doc = open(5);
    const layers = doc.compositions.flatMap((c) => c.layers);
    expect(doc.compositions.length).toBeGreaterThanOrEqual(2);
    expect(new Set(doc.compositions.map((c) => c.settings.fpsNumerator / c.settings.fpsDenominator)).size).toBeGreaterThan(1);
    expect(layers.some((l) => l.kind === 'composition-ref')).toBe(true);
    expect(layers.some((l) => l.parentId)).toBe(true);
    expect(layers.some((l) => (l.masks ?? []).length > 0)).toBe(true);
    expect(layers.some((l) => (l.effects ?? []).length > 0)).toBe(true);
    expect(layers.some((l) => l.anchor && (l.anchor.x !== 0 || l.anchor.y !== 0))).toBe(true);
    // And it really animates between the golden frames.
    const shas = new Set(Object.values(golden.sha256OfRenderedRgba8['v5']!));
    expect(shas.size).toBeGreaterThan(2);
  });

  it('animated frames are preserved too (v2 and v3 at frame 15)', () => {
    const reference = v3Reference(15);
    expect(render(open(3), 15).equals(reference)).toBe(true);
    expect(render(open(2), 15).equals(reference)).toBe(true);
    // And the solid really moved, so the comparison is not of two static frames.
    expect(reference.equals(v3Reference(0))).toBe(false);
  });
});

describe('the v9 → v10 migration (R7.7: every audio clip gets a composition)', () => {
  it('assigns each clip to the first composition, and changes nothing else', () => {
    const raw = JSON.parse(fixture(9)) as Record<string, unknown> & { audio: { clips: Record<string, unknown>[] }; compositions: { id: string }[] };
    const migrated = JSON.parse(serializeProject(open(9))) as Record<string, unknown> & { audio: { clips: Record<string, unknown>[] } };
    expect(migrated.audio.clips.map((c) => c['compositionId'])).toEqual(['comp-main', 'comp-main', 'comp-main']);
    expect(raw.compositions[0]!.id).toBe('comp-main');
    const expected = { ...raw, schemaVersion: CURRENT_SCHEMA_VERSION, audio: { ...raw.audio, clips: raw.audio.clips.map((c) => ({ ...c, compositionId: 'comp-main' })) } };
    expect(migrated).toEqual(expected);
  });

  it('keeps a composition already present, and leaves a project with no audio alone', async () => {
    const { migrateToCurrent } = await import('@mf/doc');
    const raw = JSON.parse(fixture(9)) as Record<string, unknown> & { audio: { clips: Record<string, unknown>[] } };
    raw.audio.clips[1]!['compositionId'] = 'comp-pre';
    const r = migrateToCurrent(raw);
    if (!r.ok) throw new Error(r.error.message);
    expect((r.document['audio'] as { clips: { compositionId: string }[] }).clips.map((c) => c.compositionId)).toEqual(['comp-main', 'comp-pre', 'comp-main']);
    const silent = JSON.parse(fixture(8)) as Record<string, unknown>;
    const r8 = migrateToCurrent({ ...silent, schemaVersion: 9 });
    if (!r8.ok) throw new Error(r8.error.message);
    expect('audio' in r8.document).toBe(false);
  });

  it('a v10 clip that names no composition, or one that does not exist, does not validate', () => {
    const doc = open(9);
    const without = { ...doc, audio: { ...doc.audio!, clips: doc.audio!.clips.map(({ compositionId: _c, ...rest }) => rest) } };
    const r1 = deserializeProject(JSON.stringify(without));
    expect(r1.ok).toBe(false);
    expect(r1.ok ? '' : JSON.stringify(r1.error)).toContain('required composition id (schema v10)');
    const dangling = { ...doc, audio: { ...doc.audio!, clips: doc.audio!.clips.map((c) => ({ ...c, compositionId: 'comp-gone' })) } };
    const r2 = deserializeProject(JSON.stringify(dangling));
    expect(r2.ok ? '' : JSON.stringify(r2.error)).toContain('no composition with id “comp-gone” in this project');
  });
});

describe('the v4 → v5 migration (solids own their colour and size)', () => {
  it('bakes the index colour and 100×100 into every solid, at its stored index, hidden ones included', () => {
    const raw = JSON.parse(fixture(4)) as { compositions: { layers: { id: string; kind: string }[] }[] };
    const doc = open(4);
    const migratedComps = doc.compositions;
    raw.compositions.forEach((comp, ci) => {
      comp.layers.forEach((layer, index) => {
        const migrated = migratedComps[ci]!.layers[index]!;
        expect(migrated.id).toBe(layer.id);
        if (layer.kind === 'solid') expect(migrated.solid).toEqual(legacySolid(index, 'srgb'));
        else expect(migrated.solid).toBeUndefined();
      });
    });
    expect(migratedComps.flatMap((c) => c.layers).filter((l) => l.kind === 'solid').length).toBeGreaterThan(1);
  });

  it('reordering a migrated solid no longer recolours it (BUG-11)', () => {
    const doc = open(4);
    const comp = doc.compositions[0]!;
    const solid = comp.layers.find((l) => l.kind === 'solid' && l.visible && !l.parentId)!;
    const others = comp.layers.filter((l) => l !== solid);
    // Move it to the other end of the stack, so its index really changes.
    const layers = comp.layers.indexOf(solid) === 0 ? [...others, solid] : [solid, ...others];
    expect(layers.indexOf(solid)).not.toBe(comp.layers.indexOf(solid));
    const reordered: ProjectDocument = { ...doc, compositions: [{ ...comp, layers }, ...doc.compositions.slice(1)] };
    const paintOf = (d: ProjectDocument) => {
      const e = evaluateFrame(d, 0, { imagePixels: evaluateGraphPixels(d, new Map()).pixels });
      if (!e.ok) throw new Error(e.detail);
      const find = (nodes: readonly { id: string; kind: string; children?: unknown }[]): unknown => {
        for (const n of nodes) {
          if (n.id === (solid.id as string)) return (n as unknown as { paint: unknown }).paint;
          const inner = n.children ? find(n.children as never) : undefined;
          if (inner) return inner;
        }
        return undefined;
      };
      return find(e.frame.nodes as never);
    };
    expect(paintOf(reordered)).toEqual(paintOf(doc));
  });

  it('a linear-input project keeps its exact colour (the bake is in the input space)', () => {
    const raw = JSON.parse(fixture(4)) as { settings: { colorConfig: { inputSpace: string } } };
    raw.settings.colorConfig.inputSpace = 'linear';
    const asV4 = deserializeProject(JSON.stringify(raw));
    if (!asV4.ok) throw new Error(asV4.error.message);
    // The v4 evaluator decoded the index hue as sRGB regardless of input space; reproduce that by
    // stripping the baked content (the evaluator's fallback is the v4 code path).
    const v4Path: ProjectDocument = {
      ...asV4.document,
      compositions: asV4.document.compositions.map((c) => ({
        ...c,
        layers: c.layers.map((l) => {
          if (l.kind !== 'solid') return l;
          const { solid: _baked, ...rest } = l;
          return rest as typeof l;
        }),
      })),
    };
    for (const frame of [0, 29]) expect(render(asV4.document, frame).equals(render(v4Path, frame))).toBe(true);
  });
});
