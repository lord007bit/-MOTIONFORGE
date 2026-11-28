import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { addLayer, createProject, primaryComposition } from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import {
  compileFrame,
  rasterPasses,
  serializePlan,
  type DrawCommand,
  type RasterPass,
} from '@mf/render';
import { IR_LIMITS, RENDER_IR_VERSION, frameSignature, linearFromSrgb, mat3FromTRS, applyMat3, srgbBytes } from '@mf/ir';

const now = () => new Date('2026-01-01T00:00:00.000Z');

const projectWith = (layers: number) => {
  const ids = sequentialIdSource();
  let doc = createProject({ name: 'Test', ids, now });
  for (let i = 0; i < layers; i += 1) {
    doc = addLayer(doc, { ids, name: `Layer ${String(i + 1)}`, kind: 'solid' });
  }
  return doc;
};

const frameOf = (layers: number, frame = 0) => {
  const r = evaluateFrame(projectWith(layers), frame);
  if (!r.ok) throw new Error('evaluate failed: ' + r.reason);
  return r.frame;
};

describe('colour space', () => {
  it('round-trips sRGB through linear', () => {
    const lin = linearFromSrgb(0.5, 0.25, 0.75, 1);
    const [r, g, b, a] = srgbBytes(lin);
    expect(r).toBe(128);
    expect(g).toBe(64);
    expect(b).toBe(191);
    expect(a).toBe(255);
  });

  it('converts mid-grey correctly (linear is not sRGB)', () => {
    const lin = linearFromSrgb(0.5, 0.5, 0.5, 1);
    // sRGB 0.5 ≈ linear 0.2140, which is the whole point of the distinction.
    expect(lin.r).toBeCloseTo(0.2140, 3);
  });
});

describe('geometry', () => {
  it('builds a TRS matrix that maps the origin to the translation', () => {
    const m = mat3FromTRS(10, 20, 1, 1, 0);
    expect(applyMat3(m, { x: 0, y: 0 })).toEqual({ x: 10, y: 20 });
  });

  it('scales before translating', () => {
    const m = mat3FromTRS(100, 0, 2, 2, 0);
    expect(applyMat3(m, { x: 1, y: 0 })).toEqual({ x: 102, y: 0 });
  });

  it('rotates 90 degrees about the origin', () => {
    const m = mat3FromTRS(0, 0, 1, 1, Math.PI / 2);
    const p = applyMat3(m, { x: 1, y: 0 });
    expect(p.x).toBeCloseTo(0, 6);
    expect(p.y).toBeCloseTo(1, 6);
  });
});

describe('evaluation determinism', () => {
  it('produces identical IR for the same document and frame', () => {
    const doc = projectWith(3);
    const a = evaluateFrame(doc, 7);
    const b = evaluateFrame(doc, 7);
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(a.signature).toBe(b.signature);
      expect(JSON.stringify(a.frame)).toBe(JSON.stringify(b.frame));
    }
  });

  it('stamps the explicit frame and derives time from rational fps', () => {
    const doc = projectWith(1);
    const r = evaluateFrame(doc, 45);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.frame.frame).toBe(45);
      // 45 frames at 30 fps = 1.5 s exactly.
      expect(r.frame.timeSeconds).toBeCloseTo(1.5, 9);
    }
  });

  it('does not read wall-clock time (two calls far apart agree)', async () => {
    const doc = projectWith(2);
    const a = evaluateFrame(doc, 3);
    await new Promise((r) => setTimeout(r, 25));
    const b = evaluateFrame(doc, 3);
    expect(a.ok && b.ok && a.signature === b.signature).toBe(true);
  });

  it('changes signature when the frame changes', () => {
    const doc = projectWith(2);
    const a = evaluateFrame(doc, 0);
    const b = evaluateFrame(doc, 1);
    if (a.ok && b.ok) expect(a.signature).not.toBe(b.signature);
  });

  it('skips invisible layers', () => {
    const ids = sequentialIdSource();
    let doc = createProject({ ids, now });
    doc = addLayer(doc, { ids, name: 'Visible', kind: 'solid' });
    const comp = primaryComposition(doc)!;
    const hidden = {
      ...doc,
      compositions: [{
        ...comp,
        layers: [
          ...comp.layers,
          { id: 'id-hidden00' as never, name: 'Hidden', kind: 'solid' as const, visible: false, locked: false,
            transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 } },
        ],
      }],
    };
    const r = evaluateFrame(hidden, 0);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.frame.nodes).toHaveLength(1);
  });

  it('rejects a non-integer frame rather than rounding silently', () => {
    const r = evaluateFrame(projectWith(1), 1.5);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('not-finite');
  });

  it('rejects a negative frame', () => {
    const r = evaluateFrame(projectWith(1), -1);
    expect(r.ok).toBe(false);
  });

  it('reports an oversized composition instead of attempting it', () => {
    const ids = sequentialIdSource();
    const doc = createProject({ ids, now, width: IR_LIMITS.maxDimension + 1 });
    const r = evaluateFrame(doc, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('oversize');
  });

  it('stamps the IR version', () => {
    expect(frameOf(1).irVersion).toBe(RENDER_IR_VERSION);
  });
});

describe('pass compilation', () => {
  it('compiles one raster pass targeting the composition for plain layers', () => {
    const r = compileFrame(frameOf(2));
    expect(r.ok).toBe(true);
    if (r.ok) {
      // Two solids with no masks, effects or non-normal blend need no isolation,
      // so the whole frame is one raster pass into the composition target — the
      // exact plan Stage 2 produced. Isolation is a cost paid only where asked.
      expect(r.plan.passes).toHaveLength(1);
      expect(r.plan.targets).toHaveLength(1);
      expect(r.plan.targets[0]?.width).toBe(1920);
      expect(r.plan.passes[0]?.kind).toBe('raster');
      expect(r.plan.peakTargets).toBe(0);
    }
  });

  it('emits two triangles (six vertices) per node', () => {
    const r = compileFrame(frameOf(3));
    expect(r.ok).toBe(true);
    if (r.ok) {
      const draws = rasterPasses(r.plan).flatMap((p) => p.draws);
      expect(draws).toHaveLength(3);
      for (const d of draws) expect(d.vertices).toHaveLength(12);
    }
  });

  it('produces finite vertices, allowing geometry to exceed the viewport', () => {
    // A solid larger than the composition legitimately projects outside NDC and
    // is clipped by the rasteriser. Asserting "inside NDC" would be wrong: it
    // would fail a correct renderer for correctly placing an oversized layer.
    const r = compileFrame(frameOf(4));
    expect(r.ok).toBe(true);
    if (r.ok) {
      for (const d of rasterPasses(r.plan).flatMap((p) => p.draws)) {
        for (const v of d.vertices) expect(Number.isFinite(v)).toBe(true);
      }
    }
  });

  it('places a layer origin exactly at its transform position', () => {
    // A layer's local origin is its top-left, so a layer at (960,540) projects
    // its first corner onto NDC (0,0) — the frame centre. Verified by computing
    // the expected NDC from the formula rather than by eye.
    const ids = sequentialIdSource();
    let doc = createProject({ ids, now });
    doc = addLayer(doc, { ids, name: 'Centred', kind: 'solid' });
    const comp = primaryComposition(doc)!;
    const centred = {
      ...doc,
      compositions: [{
        ...comp,
        layers: comp.layers.map((l) => ({ ...l, transform: { ...l.transform, x: 960, y: 540 } })),
      }],
    };
    const ev = evaluateFrame(centred, 0);
    expect(ev.ok).toBe(true);
    if (!ev.ok) return;
    const c = compileFrame(ev.frame);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const d = rasterPasses(c.plan)[0]!.draws[0]!;
    const xs = d.vertices.filter((_, i) => i % 2 === 0);
    const ys = d.vertices.filter((_, i) => i % 2 === 1);
    // Corner 0 == the layer origin == frame centre.
    expect(d.vertices[0]).toBeCloseTo(0, 9);
    expect(d.vertices[1]).toBeCloseTo(0, 9);
    // The solid is 100px wide in a 1920px frame: 2*100/1920 = 0.104167 in NDC.
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo((100 / 1920) * 2, 5);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo((100 / 1080) * 2, 5);
  });

  it('clips geometry at the frame edge rather than clamping it', () => {
    // Clamping would squash a layer that overhangs; clipping is the rasteriser's job.
    const r = compileFrame(frameOf(1));
    if (!r.ok) throw new Error('compile');
    const d = rasterPasses(r.plan)[0]!.draws[0]!;
    const xs = d.vertices.filter((_, i) => i % 2 === 0);
    // A default layer's origin is the frame's top-left corner, so its minimum
    // x lands exactly on the NDC edge (-1) and is not pushed inward.
    expect(Math.min(...xs)).toBeCloseTo(-1, 9);
  });

  it('premultiplies colour by opacity', () => {
    const ids = sequentialIdSource();
    let doc = createProject({ ids, now });
    doc = addLayer(doc, { ids, name: 'Half', kind: 'solid' });
    const comp = primaryComposition(doc)!;
    const half = {
      ...doc,
      compositions: [{
        ...comp,
        layers: comp.layers.map((l) => ({ ...l, transform: { ...l.transform, opacity: 0.5 } })),
      }],
    };
    const ev = evaluateFrame(half, 0);
    expect(ev.ok).toBe(true);
    if (!ev.ok) return;
    const c = compileFrame(ev.frame);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const draw = (c.plan.passes[0] as RasterPass).draws[0] as DrawCommand;
    expect(draw.color.a).toBeCloseTo(0.5, 6);
    // Premultiplied: rgb <= a for every channel.
    expect(draw.color.r).toBeLessThanOrEqual(draw.color.a + 1e-9);
    expect(draw.color.g).toBeLessThanOrEqual(draw.color.a + 1e-9);
    expect(draw.color.b).toBeLessThanOrEqual(draw.color.a + 1e-9);
  });

  it('is deterministic: identical plans for identical input', () => {
    const f = frameOf(3, 5);
    const a = compileFrame(f);
    const b = compileFrame(f);
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(serializePlan(a.plan)).toBe(serializePlan(b.plan));
  });

  it('declares an empty dependency list for the first pass', () => {
    const r = compileFrame(frameOf(1));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const first = r.plan.passes[0];
    expect(first).toBeDefined();
    if (!first) return;
    // The root pass has nothing to wait for; every subsequent pass lists the pass
    // that produced its source, so execution order is data rather than position.
    expect(r.plan.dependsOn[first.id]).toEqual([]);
    for (const [id, deps] of Object.entries(r.plan.dependsOn)) {
      if (id === first.id) continue;
      expect(deps.length).toBeGreaterThan(0);
    }
  });

  it('warns when the frame has no visible nodes but still produces a plan', () => {
    const r = compileFrame(frameOf(0));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.diagnostics.some((d) => d.code === 'EMPTY_FRAME')).toBe(true);
  });

  it('warns and skips fully transparent nodes', () => {
    const ids = sequentialIdSource();
    let doc = createProject({ ids, now });
    doc = addLayer(doc, { ids, name: 'Invisible-ish', kind: 'solid' });
    const comp = primaryComposition(doc)!;
    const z = {
      ...doc,
      compositions: [{ ...comp, layers: comp.layers.map((l) => ({ ...l, transform: { ...l.transform, opacity: 0 } })) }],
    };
    const ev = evaluateFrame(z, 0);
    if (!ev.ok) throw new Error('eval');
    const c = compileFrame(ev.frame);
    expect(c.ok).toBe(true);
    if (c.ok) {
      expect(c.diagnostics.some((d) => d.code === 'SKIPPED_TRANSPARENT_NODE')).toBe(true);
      // Nothing is drawn at all: no pass is emitted for an invisible layer.
      expect(rasterPasses(c.plan).flatMap((p) => p.draws)).toHaveLength(0);
    }
  });

  it('rejects a zero-size target with a diagnostic', () => {
    const f = { ...frameOf(1), width: 0 };
    const r = compileFrame(f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.diagnostics[0]?.code).toBe('INVALID_TARGET_SIZE');
  });

  it('rejects a fractional target size', () => {
    const f = { ...frameOf(1), width: 1280.5 };
    const r = compileFrame(f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.diagnostics[0]?.code).toBe('NON_INTEGER_TARGET');
  });

  it('reports an unsupported node kind instead of dropping it silently', () => {
    const f = frameOf(1);
    // A node kind the compiler does not know. Constructed without `tree` so the
    // flat list is what gets compiled — the same shape a v1 frame has.
    const { tree: _tree, ...flat } = f;
    /**
     * `text` was the stand-in here until Stage 7 made it a supported kind — at which point
     * this test failed, which is the correct behaviour for it: it is a test about an
     * *unknown* kind, and the fixture had quietly become a known one. A kind that no stage
     * plans to add keeps the test honest about what it checks.
     */
    const broken = {
      ...flat,
      nodes: [{ ...f.nodes[0]!, kind: 'psd-layer' as never }],
    };
    const r = compileFrame(broken as typeof f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.diagnostics.some((d) => d.code === 'UNSUPPORTED_NODE')).toBe(true);
  });

  it('never mutates the evaluated frame it compiles', () => {
    const f = frameOf(2);
    const before = JSON.stringify(f);
    compileFrame(f);
    expect(JSON.stringify(f)).toBe(before);
  });

  it('keeps the source signature on the plan', () => {
    const f = frameOf(2);
    const r = compileFrame(f);
    if (r.ok) expect(r.plan.sourceSignature).toBe(frameSignature(f));
  });
});
