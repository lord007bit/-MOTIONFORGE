/**
 * Stage 4 pass-compilation tests.
 *
 * The plan is the contract between deterministic evaluation and any backend, so it
 * must be tested as data — no device, no pixels. These tests assert the properties
 * a correct plan has: distinct source and destination on every pass, dependencies
 * that make ordering explicit, bounded target counts, and no pass type a backend
 * cannot execute.
 */
import { describe, expect, it } from 'vitest';
import type { CompositionRefNode, EvaluatedFrame, GroupNode, ShapeNode, SolidNode } from '@mf/ir';
import { linearFromSrgb, mat3FromTRS } from '@mf/ir';
import { compileFrame, rasterPasses, serializePlan, vertexCount } from '@mf/render';

const W = 240;
const H = 135;

const frameOf = (tree: readonly (SolidNode | ShapeNode | GroupNode | CompositionRefNode)[]): EvaluatedFrame => ({
  irVersion: 2,
  frame: 0,
  timeSeconds: 0,
  width: W,
  height: H,
  background: linearFromSrgb(0, 0, 0, 1),
  nodes: tree,
  tree,
});

const solid = (id: string, x = 0, y = 0): SolidNode => ({
  kind: 'solid-rect',
  id,
  rect: { x: 0, y: 0, width: 40, height: 40 },
  transform: mat3FromTRS(x, y, 1, 1, 0),
  paint: { kind: 'solid', color: linearFromSrgb(1, 0, 0, 1) },
  opacity: 1,
});

const shape = (id: string, over: Partial<ShapeNode> = {}): ShapeNode => ({
  kind: 'shape',
  id,
  geometry: { kind: 'rect', x: 0, y: 0, width: 40, height: 40, cornerRadius: 0 },
  transform: mat3FromTRS(0, 0, 1, 1, 0),
  fill: { r: 1, g: 1, b: 1, a: 1 },
  stroke: null,
  opacity: 1,
  masks: [],
  effects: [],
  blend: 'normal',
  ...over,
});

const mask = (): NonNullable<ShapeNode['masks']>[number] => ({
  id: 'm',
  mode: 'intersect',
  inverted: false,
  feather: 0,
  geometry: { kind: 'rect', x: 0, y: 0, width: 20, height: 40, cornerRadius: 0 },
});

const effect = (type: 'gaussian-blur' | 'brightness-contrast', params: Record<string, number>) => ({
  id: `e-${type}`,
  type,
  enabled: true,
  opacity: 1,
  params,
});

describe('plan structure', () => {
  it('a frame of plain layers is one raster pass with one draw per layer', () => {
    const r = compileFrame(frameOf([solid('a'), solid('b', 20), solid('c', 40)]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rasters = rasterPasses(r.plan);
    expect(rasters).toHaveLength(1);
    expect(rasters[0]!.draws).toHaveLength(3);
    // No offscreen target is created, and nothing is composited.
    expect(r.plan.targets).toHaveLength(1);
    expect(r.plan.peakTargets).toBe(0);
  });

  it('every pass has a destination distinct from every source it reads', () => {
    // The rule WebGPU enforces, checked without a device: a plan that violates it
    // would fail at execution on hardware and pass every CPU test.
    const r = compileFrame(
      frameOf([
        shape('with-mask', { masks: [mask()] }),
        shape('with-fx', { effects: [effect('gaussian-blur', { radius: 4 })] }),
        {
          kind: 'group',
          id: 'g',
          transform: mat3FromTRS(0, 0, 1, 1, 0),
          opacity: 0.5,
          blend: 'normal',
          masks: [],
          effects: [],
          children: [solid('child', 10, 10)],
        } as GroupNode,
      ]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    for (const pass of r.plan.passes) {
      if (pass.kind === 'raster') continue;
      const sources = pass.kind === 'composite' ? [pass.backdrop, pass.source] : [pass.source];
      const destination = pass.kind === 'composite' ? pass.destination : pass.target;
      for (const s of sources) {
        expect(s, `pass ${pass.id} reads and writes ${destination}`).not.toBe(destination);
      }
    }
  });

  it('declares every dependency before it is used', () => {
    const r = compileFrame(frameOf([shape('a', { masks: [mask()], effects: [effect('gaussian-blur', { radius: 3 })] })]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const seen = new Set<string>();
    for (const pass of r.plan.passes) {
      for (const dep of r.plan.dependsOn[pass.id] ?? []) {
        expect(seen, `pass ${pass.id} depends on ${dep} which has not run`).toContain(dep);
      }
      seen.add(pass.id);
    }
  });

  it('a mask becomes its own pass and a blur becomes two separable passes', () => {
    const masked = compileFrame(frameOf([shape('m', { masks: [mask()] })]));
    expect(masked.ok).toBe(true);
    if (masked.ok) expect(masked.plan.passes.filter((p) => p.kind === 'mask')).toHaveLength(1);

    const blurred = compileFrame(frameOf([shape('b', { effects: [effect('gaussian-blur', { radius: 6 })] })]));
    expect(blurred.ok).toBe(true);
    if (!blurred.ok) return;
    const effects = blurred.plan.passes.filter((p) => p.kind === 'effect');
    expect(effects).toHaveLength(2);
    const axes = effects.map((p) => (p.kind === 'effect' ? p.axis : undefined));
    expect(axes).toEqual(['horizontal', 'vertical']);
    // The two passes must alternate targets, or the second would read what it writes.
    if (effects[0]?.kind === 'effect' && effects[1]?.kind === 'effect') {
      expect(effects[0].target).toBe(effects[1].source);
    }
  });

  it('a partially opaque blur keeps its input for the effect mix (R5, BUG-33)', () => {
    const r = compileFrame(frameOf([shape('b', { effects: [{ ...effect('gaussian-blur', { radius: 6 }), opacity: 0.5 }] })]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [h, v] = r.plan.passes.filter((p) => p.kind === 'effect');
    if (h?.kind !== 'effect' || v?.kind !== 'effect') throw new Error('expected two effect passes');
    // The vertical pass mixes against the blur's input, which neither pass may overwrite.
    expect(v.mixSource).toBe(h.source);
    expect(h.target).not.toBe(h.source);
    expect(v.target).not.toBe(h.source);
    expect(v.source).toBe(h.target);
    expect(h.mixSource).toBeUndefined();
    expect(r.plan.dependsOn[v.id]).toContain(h.id);
    // The scratch surface is live alongside the layer's pair, and the plan says so.
    const opaque = compileFrame(frameOf([shape('b', { effects: [effect('gaussian-blur', { radius: 6 })] })]));
    if (!opaque.ok) throw new Error('compile');
    expect(r.plan.peakTargets).toBe(opaque.plan.peakTargets + 1);
  });

  it('a fully opaque blur names no mix source (its output is the blur, unmixed)', () => {
    const r = compileFrame(frameOf([shape('b', { effects: [effect('gaussian-blur', { radius: 6 })] })]));
    if (!r.ok) throw new Error('compile');
    for (const p of r.plan.passes) if (p.kind === 'effect') expect(p.mixSource).toBeUndefined();
  });

  it('two masks produce two passes and the chain composes in order', () => {
    const r = compileFrame(frameOf([shape('m', { masks: [mask(), { ...mask(), id: 'm2', mode: 'subtract' }] })]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const masks = r.plan.passes.filter((p) => p.kind === 'mask');
    expect(masks).toHaveLength(2);
    if (masks[0]?.kind !== 'mask' || masks[1]?.kind !== 'mask') return;
    expect(masks[1].source).toBe(masks[0].target);
  });

  it('a non-normal blend isolates the layer', () => {
    const r = compileFrame(frameOf([shape('a', { blend: 'multiply' })]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.passes.some((p) => p.kind === 'composite')).toBe(true);
    const composite = r.plan.passes.find((p) => p.kind === 'composite');
    if (composite?.kind === 'composite') expect(composite.blend).toBe('multiply');
  });

  it('a group becomes a target plus a composite at the group opacity', () => {
    const g: GroupNode = {
      kind: 'group',
      id: 'g',
      transform: mat3FromTRS(0, 0, 1, 1, 0),
      opacity: 0.5,
      blend: 'normal',
      masks: [],
      effects: [],
      children: [solid('c1'), solid('c2', 20)],
    };
    const r = compileFrame(frameOf([g]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The children share one raster pass into the group's own target.
    const childRaster = rasterPasses(r.plan).find((p) => p.draws.length === 2);
    expect(childRaster).toBeDefined();
    const composite = r.plan.passes.find((p) => p.kind === 'composite');
    expect(composite).toBeDefined();
    if (composite?.kind === 'composite') {
      expect(composite.opacity).toBeCloseTo(0.5, 10);
      expect(childRaster!.target).toBe(composite.source);
    }
  });

  it('the peak target count is bounded and stated', () => {
    const r = compileFrame(
      frameOf([
        shape('a', { masks: [mask(), { ...mask(), id: 'm2' }], effects: [effect('gaussian-blur', { radius: 4 }), effect('brightness-contrast', { brightness: 0.1, contrast: 0.2 })] }),
        shape('b', { blend: 'screen' }),
      ]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Two ping-pong surfaces per isolated layer at a time, plus the root spare.
    expect(r.plan.peakTargets).toBeGreaterThan(0);
    expect(r.plan.peakTargets).toBeLessThanOrEqual(8);
    expect(r.plan.targets.length).toBeLessThanOrEqual(r.plan.peakTargets + 3);
  });

  it('nested compositions compile to their own target and a composite', () => {
    const ref: CompositionRefNode = {
      kind: 'composition-ref',
      id: 'ref',
      compositionId: 'inner',
      transform: mat3FromTRS(0, 0, 1, 1, 0),
      opacity: 1,
      blend: 'normal',
      masks: [],
      effects: [],
      children: [shape('inner-shape')],
      width: W,
      height: H,
    };
    const r = compileFrame(frameOf([ref]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.passes.some((p) => p.kind === 'composite')).toBe(true);
    expect(r.plan.targets.length).toBeGreaterThan(1);
  });

  it('is deterministic and JSON-stable', () => {
    const f = frameOf([shape('a', { masks: [mask()], effects: [effect('gaussian-blur', { radius: 5 })] })]);
    const a = compileFrame(f);
    const b = compileFrame(f);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(serializePlan(a.plan)).toBe(serializePlan(b.plan));
  });

  it('keeps the plan version and source signature', () => {
    const f = frameOf([solid('a')]);
    const r = compileFrame(f);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.version).toBe(2);
    // 64 bits since R5 (BUG-13): a 32-bit signature had real collisions between ordinary edits.
    expect(r.plan.sourceSignature).toMatch(/^[0-9a-f]{16}$/);
  });

  it('never emits a pass kind the backend cannot execute', () => {
    const r = compileFrame(
      frameOf([
        shape('a', { masks: [mask()], effects: [effect('gaussian-blur', { radius: 2 }), effect('brightness-contrast', { brightness: 0.2, contrast: 0 })] }),
      ]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const kinds = new Set(r.plan.passes.map((p) => p.kind));
    for (const k of kinds) expect(['raster', 'mask', 'effect', 'composite']).toContain(k);
  });

  it('a zero-radius blur emits no effect passes at all', () => {
    const r = compileFrame(frameOf([shape('a', { effects: [effect('gaussian-blur', { radius: 0 })] })]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.passes.filter((p) => p.kind === 'effect')).toHaveLength(0);
  });

  it('a disabled effect emits no pass', () => {
    const r = compileFrame(frameOf([shape('a', { effects: [{ ...effect('brightness-contrast', { brightness: 0.5, contrast: 0 }), enabled: false }] })]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.passes.filter((p) => p.kind === 'effect')).toHaveLength(0);
  });

  it('a stroke emits fill and stroke draws into the same layer target', () => {
    const r = compileFrame(
      frameOf([shape('s', { stroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 4 } })]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const draws = rasterPasses(r.plan).flatMap((p) => p.draws);
    expect(draws.length).toBe(2);
    // Fill first, stroke second — the documented paint order.
    expect(draws[0]!.nodeId).toBe('s');
    expect(draws[1]!.nodeId).toBe('s:stroke');
    expect(draws[0]!.opChain).toBe(draws[1]!.opChain);
  });

  it('an ellipse is filled analytically, not tessellated', () => {
    const r = compileFrame(frameOf([shape('e', { geometry: { kind: 'ellipse', x: 0, y: 0, width: 60, height: 60 } })]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // An ellipse is a curve, so rasterising a fan would disagree with the reference
    // renderer's exact implicit equation along the whole silhouette. It is instead
    // filled by a coverage pass that evaluates the same equation, seeded with the
    // fill colour, and emits no triangles at all.
    expect(rasterPasses(r.plan).flatMap((p) => p.draws)).toHaveLength(0);
    const mask = r.plan.passes.find((p) => p.kind === 'mask');
    expect(mask).toBeDefined();
    if (mask?.kind !== 'mask') return;
    expect(mask.masks[0]!.kind).toBe('ellipse');
    expect(mask.masks[0]!.coverageSource?.a).toBeGreaterThan(0);
  });

  it('a hard-edged rectangle keeps the cheaper triangle path', () => {
    const r = compileFrame(frameOf([shape('r', { geometry: { kind: 'rect', x: 0, y: 0, width: 60, height: 40, cornerRadius: 0 } })]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // No curve, no coverage pass: a rect is already exact as two triangles, and a
    // pass per rectangle would cost a surface per layer for nothing.
    expect(r.plan.passes.some((p) => p.kind === 'mask')).toBe(false);
    expect(rasterPasses(r.plan)[0]!.draws[0]!.vertices).toHaveLength(12);
  });

  it('a rounded rectangle has curved edges, so it is also filled analytically', () => {
    const r = compileFrame(frameOf([shape('rr', { geometry: { kind: 'rect', x: 0, y: 0, width: 60, height: 40, cornerRadius: 12 } })]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const mask = r.plan.passes.find((p) => p.kind === 'mask');
    expect(mask?.kind).toBe('mask');
    if (mask?.kind !== 'mask') return;
    expect(mask.masks[0]!.params['cornerRadius']).toBe(12);
  });

  it('an open path emits no fill geometry rather than an invalid triangle', () => {
    const r = compileFrame(
      frameOf([
        shape('p', { geometry: { kind: 'path', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }], closed: false } }),
      ]),
    );
    // The layer produces no drawable geometry; that is a warning, not an error.
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.diagnostics.some((d) => d.code === 'EMPTY_LAYER')).toBe(true);
  });

  it('the vertex upload is the sum over passes, not the largest pass', () => {
    /*
     * The executor packs every raster pass's draws into one contiguous buffer and
     * uploads it in a single `writeBuffer`. A buffer sized to the largest single
     * pass therefore overflows as soon as two passes draw, and WebGPU rejects the
     * write — leaving a blank canvas with nothing wrong in the plan itself.
     *
     * Two layers whose blend modes force isolation cannot batch together, so this
     * frame has more vertices in total than in any one pass. That is the exact
     * condition the allocation must cover.
     */
    const r = compileFrame(
      frameOf([
        shape('a', { geometry: { kind: 'rect', x: 0, y: 0, width: 20, height: 20, cornerRadius: 0 }, blend: 'multiply' }),
        shape('b', { geometry: { kind: 'rect', x: 4, y: 4, width: 40, height: 40, cornerRadius: 0 }, blend: 'screen' }),
      ]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    const rasters = rasterPasses(r.plan);
    expect(rasters.length).toBeGreaterThanOrEqual(2);

    let largest = 0;
    let total = 0;
    for (const pass of rasters) {
      let passBytes = 0;
      for (const draw of pass.draws) {
        // One vertex is two position floats plus a premultiplied colour: 24 bytes.
        expect(draw.vertices.length % 6).toBe(0);
        passBytes += vertexCount(draw) * 24;
      }
      largest = Math.max(largest, passBytes);
      total += passBytes;
    }
    // The frame genuinely contains more vertices than any single pass, so an
    // allocation of `largest` would be too small for the `total` upload.
    expect(total).toBeGreaterThan(largest);
    expect(total).toBeGreaterThan(0);
  });
});
