/**
 * Schema policy (plan §6.4) for the R2 bump to v4: fixture projects for **every** prior version,
 * round-trip, and visual preservation.
 *
 * `tests/fixtures/schema/v{1,2,3}-project.json` are the same small project — a graph layer with a
 * non-identity (and, before v4, inert) transform and transform keyframes, plus a moving solid —
 * as each schema version stored it. v1 has no tracks, so it is compared at frame 0 only.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION, deserializeProject, serializeProject, type ProjectDocument } from '@mf/doc';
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
  (raw as unknown as Record<string, unknown>)['schemaVersion'] = CURRENT_SCHEMA_VERSION;
  const r = deserializeProject(JSON.stringify(raw));
  if (!r.ok) throw new Error(r.error.message);
  return render(r.document, frame);
}

describe('schema fixtures for every prior version (v1, v2, v3 → v4)', () => {
  for (const v of [1, 2, 3]) {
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

    it(`v${String(v)} renders exactly as v3 did at frame 0`, () => {
      expect(render(open(v), 0).equals(v3Reference(0))).toBe(true);
    });
  }

  it('animated frames are preserved too (v2 and v3 at frame 15)', () => {
    const reference = v3Reference(15);
    expect(render(open(3), 15).equals(reference)).toBe(true);
    expect(render(open(2), 15).equals(reference)).toBe(true);
    // And the solid really moved, so the comparison is not of two static frames.
    expect(reference.equals(v3Reference(0))).toBe(false);
  });
});
