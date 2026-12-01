/**
 * R5, BUG-36: how mask modes combine, in the reference and in the GPU plan.
 *
 * Spec §3.1 (as amended in R5): coverage starts at **0 when the first mask is `add`** and at 1
 * otherwise; `add` is `min(1, coverage + m)`, `subtract` is `coverage · (1 − m)`, `intersect` is
 * `coverage · m`. Before R5 the reference always started at 1, so a lone `add` mask — the default
 * mode in the UI — changed nothing there, while the GPU clipped to it; and the GPU applied every
 * `add` as a multiply, so `add, add` showed the intersection instead of the union.
 *
 * The GPU half is covered by `tests/gpu/reference-comparison.spec.ts` (`mask: a single add`,
 * `mask: add then add (union)`, `mask: subtract then add`, all exact). These tests pin the reference
 * semantics and the plan routing that makes the union expressible.
 */
import { describe, expect, it } from 'vitest';
import type { EvaluatedFrame, IrMask, ShapeNode } from '@mf/ir';
import { linearFromSrgb, mat3FromTRS } from '@mf/ir';
import { compileFrame } from '@mf/render';
import { renderComposition } from '@mf/render-ref';

const W = 64;
const H = 32;

const subject = (masks: readonly IrMask[]): ShapeNode => ({
  kind: 'shape',
  id: 's',
  geometry: { kind: 'rect', x: 0, y: 0, width: W, height: H, cornerRadius: 0 },
  transform: mat3FromTRS(0, 0, 1, 1, 0),
  fill: { r: 1, g: 1, b: 1, a: 1 },
  stroke: null,
  opacity: 1,
  masks,
  effects: [],
  blend: 'normal',
});

const frameOf = (node: ShapeNode): EvaluatedFrame => ({
  irVersion: 2,
  frame: 0,
  timeSeconds: 0,
  width: W,
  height: H,
  background: linearFromSrgb(0, 0, 0, 0),
  nodes: [node],
  tree: [node],
});

/** Left box: x 0..16. Right box: x 40..56. */
const box = (id: string, mode: IrMask['mode'], x: number, inverted = false): IrMask => ({
  id,
  mode,
  inverted,
  feather: 0,
  geometry: { kind: 'rect', x, y: 0, width: 16, height: H, cornerRadius: 0 },
});

const alphaAt = (masks: readonly IrMask[], x: number): number => {
  const img = renderComposition(frameOf(subject(masks)));
  return img.data[(16 * W + x) * 4 + 3]!;
};

describe('BUG-36: mask modes in the reference renderer', () => {
  it('a single add mask reveals only where the mask is', () => {
    const masks = [box('a', 'add', 0)];
    expect(alphaAt(masks, 8)).toBe(255);
    expect(alphaAt(masks, 30)).toBe(0);
  });

  it('two add masks show the union', () => {
    const masks = [box('a', 'add', 0), box('b', 'add', 40)];
    expect(alphaAt(masks, 8)).toBe(255);
    expect(alphaAt(masks, 48)).toBe(255);
    expect(alphaAt(masks, 30)).toBe(0);
  });

  it('a first subtract still starts from full coverage', () => {
    const masks = [box('a', 'subtract', 0)];
    expect(alphaAt(masks, 8)).toBe(0);
    expect(alphaAt(masks, 30)).toBe(255);
  });

  it('subtract then add re-reveals the added region only', () => {
    const masks = [box('a', 'subtract', 0), box('b', 'add', 0)];
    expect(alphaAt(masks, 8)).toBe(255);
    expect(alphaAt(masks, 30)).toBe(255);
  });

  it('a first intersect keeps only where the mask is', () => {
    const masks = [box('a', 'intersect', 40)];
    expect(alphaAt(masks, 48)).toBe(255);
    expect(alphaAt(masks, 8)).toBe(0);
  });
});

describe('BUG-36: the GPU plan can express a union', () => {
  const maskPasses = (masks: readonly IrMask[]) => {
    const r = compileFrame(frameOf(subject(masks)));
    if (!r.ok) throw new Error('compile failed');
    return { plan: r.plan, passes: r.plan.passes.filter((p) => p.kind === 'mask') };
  };

  it('a later add mask reads the unmasked layer, which no pass in the chain overwrites', () => {
    const { passes } = maskPasses([box('a', 'add', 0), box('b', 'add', 40), box('c', 'add', 20)]);
    expect(passes).toHaveLength(3);
    const [first, second, third] = passes;
    if (first?.kind !== 'mask' || second?.kind !== 'mask' || third?.kind !== 'mask') throw new Error('expected mask passes');
    expect(first.unmaskedSource).toBeUndefined();
    const unmasked = first.source;
    expect(second.unmaskedSource).toBe(unmasked);
    expect(third.unmaskedSource).toBe(unmasked);
    for (const p of passes) if (p.kind === 'mask') expect(p.target).not.toBe(unmasked);
    // Each pass still reads its predecessor's result.
    expect(second.source).toBe(first.target);
    expect(third.source).toBe(second.target);
  });

  it('a chain with no later add needs no extra surface and names no unmasked source', () => {
    const plain = maskPasses([box('a', 'add', 0), box('b', 'subtract', 4), box('c', 'intersect', 0)]);
    for (const p of plain.passes) if (p.kind === 'mask') expect(p.unmaskedSource).toBeUndefined();
    const union = maskPasses([box('a', 'subtract', 0), box('b', 'add', 40), box('c', 'intersect', 0)]);
    expect(union.plan.peakTargets).toBe(plain.plan.peakTargets + 1);
  });
});
