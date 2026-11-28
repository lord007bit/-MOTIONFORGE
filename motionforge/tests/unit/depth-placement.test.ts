import { describe, expect, it } from 'vitest';
import { evaluateFrame } from '@mf/eval';
import { deserializeProject, serializeProject, validateProjectDocument } from '@mf/doc';
import { depthProject } from '../../apps/motionforge/gpu-fixtures/depth-project.js';
const frame = (doc = depthProject(), distance = 5) => {
  const id = doc.compositions[0]!.layers[0]!.id;
  const pixels = new Uint8ClampedArray(64 * 64 * 4);
  const result = evaluateFrame(doc, 0, { scene3dRenders: new Map([[id, { width: 64, height: 64, pixels, contentHash: 'test', partition: { distance, nearPixels: pixels } }]]) });
  if (!result.ok) throw new Error(result.detail);
  return result;
};
describe('authored depth placement', () => {
  it('serializes and validates the relation', () => {
    const doc = depthProject();
    expect(validateProjectDocument(doc).ok).toBe(true);
    const loaded = deserializeProject(serializeProject(doc));
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.document.compositions[0]!.layers[1]!.depthPlacement?.cameraDistance).toBe(5);
  });
  it('schedules far, inserted layer, near exactly once at the scene slot', () => {
    const doc = depthProject(); const ids = doc.compositions[0]!.layers.map(l => l.id);
    expect(frame(doc).frame.nodes.map(n => n.id)).toEqual([ids[0], ids[1], `${ids[0]}:depth-near`]);
  });
  it('does not consume stale partitions after a depth edit', () => {
    const result = frame(depthProject(1), 5);
    expect(result.frame.nodes).toHaveLength(1);
    expect(result.skipped.some(s => /matching 3D partitions/.test(s.reason))).toBe(true);
  });
  it('refuses missing target rather than silently drawing on top', () => {
    const doc = depthProject(); const comp = doc.compositions[0]!;
    const bad = { ...doc, compositions: [{ ...comp, layers: [comp.layers[1]!] }] };
    expect(validateProjectDocument(bad).ok).toBe(false);
    expect(frame(bad).frame.nodes).toHaveLength(0);
  });
});

it('3D content and depth edits change the frame signature', () => {
  const a = frame(depthProject(5), 5);
  const b = frame(depthProject(1), 1);
  expect(a.signature).not.toBe(b.signature);
});
it('unsupported scene transparency is explicitly reported, not silently flattened', () => {
  const doc = depthProject(); const comp = doc.compositions[0]!; const scene = comp.layers[0]!;
  const bad = { ...doc, compositions: [{ ...comp, layers: [{ ...scene, transform: { ...scene.transform, opacity: 0.5 } }, comp.layers[1]!] }] };
  const result = frame(bad);
  expect(result.frame.nodes).toHaveLength(1);
  expect(result.skipped.some(s => /requires an untransformed opaque scene/.test(s.reason))).toBe(true);
});
it('rejects nonfinite distance and duplicate target relations on load', () => {
  const doc = depthProject(); const comp = doc.compositions[0]!; const plane = comp.layers[1]!;
  expect(validateProjectDocument({ ...doc, compositions: [{ ...comp, layers: [comp.layers[0], { ...plane, depthPlacement: { ...plane.depthPlacement!, cameraDistance: NaN } }] }] }).ok).toBe(false);
  expect(validateProjectDocument({ ...doc, compositions: [{ ...comp, layers: [...comp.layers, { ...plane, id: 'other' }] }] }).ok).toBe(false);
});
