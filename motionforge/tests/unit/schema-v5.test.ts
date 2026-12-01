/**
 * Schema v5 (R3.3): solid content, in/out points and the anchor — validation and evaluation.
 *
 * The migration and pixel preservation of older documents are covered by `schema-fixtures.test.ts`
 * against the golden frames; this file pins what the new fields *do*.
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import {
  addLayer,
  createProject,
  DEFAULT_EMITTER,
  DEFAULT_SIMULATION,
  isLayerActiveAt,
  legacySolid,
  validateProjectDocument,
  type Layer,
  type ProjectDocument,
} from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { applyMat3, type SceneNode } from '@mf/ir';

const T = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 };

function project(): ProjectDocument {
  return createProject({ ids: sequentialIdSource(), now: () => new Date('2026-11-30T00:00:00Z'), width: 320, height: 180 });
}

/** One solid, patched. */
function withSolid(patch: Partial<Layer> = {}): { doc: ProjectDocument; id: string } {
  const ids = sequentialIdSource(50);
  const base = addLayer(project(), { ids, name: 'S', kind: 'solid', transform: T });
  const comp = base.compositions[0]!;
  const layer = { ...comp.layers[0]!, ...patch } as Layer;
  return { doc: { ...base, compositions: [{ ...comp, layers: [layer] }] }, id: layer.id as string };
}

const issuesOf = (doc: ProjectDocument) => {
  const r = validateProjectDocument(JSON.parse(JSON.stringify(doc)));
  return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
};

const nodesAt = (doc: ProjectDocument, frame: number): readonly SceneNode[] => {
  const e = evaluateFrame(doc, frame);
  if (!e.ok) throw new Error(e.detail);
  return e.frame.nodes;
};

describe('v5 validation', () => {
  it('a new solid from the factory carries its colour and 100×100, and validates', () => {
    const { doc } = withSolid();
    expect(doc.compositions[0]!.layers[0]!.solid).toEqual(legacySolid(0, 'srgb'));
    expect(issuesOf(doc)).toEqual([]);
  });

  it('a solid without solid content is damaged data', () => {
    const { doc } = withSolid();
    const stripped = JSON.parse(JSON.stringify(doc)) as { compositions: { layers: Record<string, unknown>[] }[] };
    delete stripped.compositions[0]!.layers[0]!['solid'];
    expect(issuesOf(stripped as unknown as ProjectDocument).some((m) => m.includes('.solid: solid layers require'))).toBe(true);
  });

  it('rejects bad colour channels, non-positive or oversized sides, and solid content on other kinds', () => {
    const bad = withSolid({ solid: { color: { r: 2, g: 0, b: 0, a: 1 }, width: 0, height: 20000 } }).doc;
    const messages = issuesOf(bad);
    expect(messages.some((m) => m.includes('solid.color.r'))).toBe(true);
    expect(messages.some((m) => m.includes('solid.width'))).toBe(true);
    expect(messages.some((m) => m.includes('solid.height'))).toBe(true);
    const ids = sequentialIdSource(70);
    const group = addLayer(project(), { ids, kind: 'group', name: 'G' });
    const comp = group.compositions[0]!;
    const groupWithSolid = { ...group, compositions: [{ ...comp, layers: [{ ...comp.layers[0]!, solid: legacySolid(0, 'srgb') }] }] };
    expect(issuesOf(groupWithSolid).some((m) => m.includes('only valid on solid layers'))).toBe(true);
  });

  it('in/out points are whole non-negative frames with out after in; the anchor is finite', () => {
    expect(issuesOf(withSolid({ inPoint: 5, outPoint: 10 }).doc)).toEqual([]);
    expect(issuesOf(withSolid({ inPoint: 1.5 }).doc).some((m) => m.includes('inPoint'))).toBe(true);
    expect(issuesOf(withSolid({ outPoint: -1 }).doc).some((m) => m.includes('outPoint'))).toBe(true);
    expect(issuesOf(withSolid({ inPoint: 10, outPoint: 10 }).doc).some((m) => m.includes('must be after inPoint'))).toBe(true);
    expect(issuesOf(withSolid({ anchor: { x: 1, y: Number.NaN } }).doc).some((m) => m.includes('anchor'))).toBe(true);
  });
});

describe('v5 evaluation', () => {
  it('a solid draws at its own size and colour', () => {
    const { doc } = withSolid({ solid: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 64, height: 32 } });
    const node = nodesAt(doc, 0)[0] as Extract<SceneNode, { kind: 'solid-rect' }>;
    expect(node.rect).toEqual({ x: 0, y: 0, width: 64, height: 32 });
    expect(node.paint).toEqual({ kind: 'solid', color: { r: 1, g: 0, b: 0, a: 1 } });
  });

  it('isLayerActiveAt: in inclusive, out exclusive, absent bounds open', () => {
    expect([4, 5, 9, 10].map((f) => isLayerActiveAt({ inPoint: 5, outPoint: 10 }, f))).toEqual([false, true, true, false]);
    expect(isLayerActiveAt({}, 0)).toBe(true);
    expect(isLayerActiveAt({ outPoint: 3 }, 0)).toBe(true);
  });

  it('outside [in, out) a layer is absent from the frame, and not reported as skipped', () => {
    const { doc, id } = withSolid({ inPoint: 5, outPoint: 10 });
    const present = (frame: number) => nodesAt(doc, frame).some((n) => n.id === id);
    expect([0, 4, 5, 9, 10, 30].map(present)).toEqual([false, false, true, true, false, false]);
    const e = evaluateFrame(doc, 2);
    expect(e.ok && e.skipped).toEqual([]);
  });

  it("a group's range removes its children with it", () => {
    const ids = sequentialIdSource(80);
    let doc = addLayer(project(), { ids, kind: 'group', name: 'G', transform: T });
    doc = addLayer(doc, { ids, kind: 'solid', name: 'Child', transform: T });
    const comp = doc.compositions[0]!;
    const [group, child] = comp.layers;
    doc = {
      ...doc,
      compositions: [{ ...comp, layers: [{ ...group!, outPoint: 3 }, { ...child!, parentId: group!.id }] }],
    };
    expect(issuesOf(doc)).toEqual([]);
    expect(JSON.stringify(nodesAt(doc, 2))).toContain(child!.id as string);
    expect(nodesAt(doc, 3)).toEqual([]);
  });

  it('the anchor is what the position places, and rotation pivots about it', () => {
    const { doc } = withSolid({
      transform: { ...T, x: 100, y: 50, rotationDeg: 90 },
      anchor: { x: 50, y: 50 },
    });
    const node = nodesAt(doc, 0)[0]!;
    // The anchor point lands exactly on the position…
    const anchorAt = applyMat3(node.transform, { x: 50, y: 50 });
    expect(anchorAt.x).toBeCloseTo(100, 9);
    expect(anchorAt.y).toBeCloseTo(50, 9);
    // …and the rest of the square turns around it: the top-left corner goes from (−50,−50)
    // relative to the anchor to (+50,−50) after 90°.
    const corner = applyMat3(node.transform, { x: 0, y: 0 });
    expect(corner.x).toBeCloseTo(150, 9);
    expect(corner.y).toBeCloseTo(0, 9);
  });

  it('no anchor and a zero anchor leave the transform exactly as v4 built it', () => {
    const plain = nodesAt(withSolid({ transform: { ...T, x: 10, rotationDeg: 30 } }).doc, 0)[0]!;
    const zero = nodesAt(withSolid({ transform: { ...T, x: 10, rotationDeg: 30 }, anchor: { x: 0, y: 0 } }).doc, 0)[0]!;
    expect(zero.transform).toEqual(plain.transform);
  });

  it('a particle layer is not simulated before its in point: its first frame is a fresh emitter', () => {
    const ids = sequentialIdSource(90);
    let doc = addLayer(project(), { ids, kind: 'particle', name: 'P', transform: { ...T, x: 160, y: 140 } });
    const comp = doc.compositions[0]!;
    const particle = { emitter: { ...DEFAULT_EMITTER, burst: 20, seed: 3 }, simulation: DEFAULT_SIMULATION };
    const at = (inPoint: number | undefined, frame: number) => {
      const layer = { ...comp.layers[0]!, particle, ...(inPoint === undefined ? {} : { inPoint }) };
      doc = { ...doc, compositions: [{ ...comp, layers: [layer] }] };
      return JSON.stringify(nodesAt(doc, frame));
    };
    // Trimmed to start at 12, frame 12 looks like the untrimmed layer at 0; frame 15 like 3.
    expect(at(12, 12)).toBe(at(undefined, 0));
    expect(at(12, 15)).toBe(at(undefined, 3));
    expect(at(12, 15)).not.toBe(at(undefined, 15));
    expect(at(12, 11)).toBe('[]');
  });
});
