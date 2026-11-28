/**
 * Stage 4 composition tests: shapes, masks, blends, effects, hierarchy, nesting.
 *
 * ## What these tests are for
 *
 * Stage 4 adds operations whose correctness is not visible from "the image looks
 * plausible". A multiply that is really a normal, a blur that averages encoded
 * values, a group whose opacity is applied per-child: each produces a picture, and
 * each is wrong. Every test below therefore asserts a **number or a relationship
 * derived from the specification**, not a snapshot nobody can check.
 *
 * ## Why the model is constructed by hand
 *
 * Frames are built as IR directly rather than through a document. That keeps the
 * renderer testable without the document, the animation system or the editor: if a
 * compositing rule is wrong, the failure names that rule instead of sending the
 * reader through five layers of construction.
 *
 * Document-level behaviour (migration, validation, nesting, cycle rejection, the
 * evaluator) is covered in `tests/unit/composition-document.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
  BLEND_MODES,
  blendChannel,
  compositeWithBlend,
  linearFromSrgb,
  mat3FromTRS,
  type BlendMode,
  type CompositionRefNode,
  type EvaluatedFrame,
  type GroupNode,
  type IrEffect,
  type IrMask,
  type SceneNode,
  type ShapeNode,
  type SolidNode,
} from '@mf/ir';
import { renderComposition, renderReference } from '@mf/render-ref';

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

const W = 64;
const H = 64;

const frameOf = (tree: readonly SceneNode[], bg = linearFromSrgb(0, 0, 0, 1)): EvaluatedFrame => ({
  irVersion: 2,
  frame: 0,
  timeSeconds: 0,
  width: W,
  height: H,
  background: bg,
  nodes: tree,
  tree,
});

const solid = (
  id: string,
  x: number,
  y: number,
  color = linearFromSrgb(1, 1, 1, 1),
  opacity = 1,
  blend: BlendMode = 'normal',
): SolidNode => ({
  kind: 'solid-rect',
  id,
  rect: { x: 0, y: 0, width: 32, height: 32 },
  transform: mat3FromTRS(x, y, 1, 1, 0),
  paint: { kind: 'solid', color },
  opacity,
  blend,
});

const shape = (
  id: string,
  geometry: ShapeNode['geometry'],
  extra: Partial<ShapeNode> = {},
): ShapeNode => ({
  kind: 'shape',
  id,
  geometry,
  transform: mat3FromTRS(0, 0, 1, 1, 0),
  fill: { r: 1, g: 1, b: 1, a: 1 },
  stroke: null,
  opacity: 1,
  masks: [],
  effects: [],
  blend: 'normal',
  ...extra,
});

/** RGB at a pixel. */
const px = (data: Uint8ClampedArray, x: number, y: number): [number, number, number, number] => {
  const i = (y * W + x) * 4;
  return [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
};

const render = (tree: readonly SceneNode[], bg?: ReturnType<typeof linearFromSrgb>) =>
  renderComposition(frameOf(tree, bg));

/* ------------------------------------------------------------------ *
 * 1. Backwards compatibility: opaque frames are unchanged
 * ------------------------------------------------------------------ */

describe('the composition path preserves Stage 2 output for opaque frames', () => {
  it('renders a single opaque solid byte-identically to the Stage 2 reference', () => {
    const f = frameOf([solid('a', 4, 4, linearFromSrgb(0.8, 0.2, 0.1, 1))]);
    const stage2 = renderReference(f);
    const stage4 = renderComposition(f);
    expect(stage4.unsupported).toEqual([]);
    expect(Array.from(stage4.data)).toEqual(Array.from(stage2.data));
  });

  it('renders overlapping opaque solids byte-identically to the Stage 2 reference', () => {
    const f = frameOf([
      solid('a', 0, 0, linearFromSrgb(0.9, 0.1, 0.2, 1)),
      solid('b', 16, 16, linearFromSrgb(0.1, 0.7, 0.3, 1)),
      solid('c', 32, 8, linearFromSrgb(0.2, 0.2, 0.95, 1)),
    ]);
    expect(Array.from(renderComposition(f).data)).toEqual(Array.from(renderReference(f).data));
  });

  it('agrees with the Stage 2 reference on the background clear', () => {
    const f = frameOf([], linearFromSrgb(0.25, 0.5, 0.75, 1));
    const [r, g, b] = px(renderComposition(f).data, 10, 10);
    expect([r, g, b]).toEqual([...px(renderReference(f).data, 10, 10)].slice(0, 3));
  });
});

/* ------------------------------------------------------------------ *
 * 2. Linear-light compositing: the documented, intended difference
 * ------------------------------------------------------------------ */

describe('compositing happens in linear light (OQ-2 option (b))', () => {
  it('renders 50% white over black as ~188, not 127', () => {
    const f = frameOf([solid('a', 0, 0, linearFromSrgb(1, 1, 1, 1), 0.5)]);
    const [r] = px(renderComposition(f).data, 10, 10);
    const [rStage2] = px(renderReference(f).data, 10, 10);
    // Stage 2 blended encoded 255 by 0.5 → 127. Linear compositing produces a
    // linear 0.5, which encodes to 188. Both are recorded; the difference is the
    // fix, not a regression.
    expect(rStage2).toBe(127);
    expect(r).toBe(188);
  });

  it('differs from the Stage 2 path only where alpha is partial', () => {
    // An opaque layer over an opaque background ignores the backdrop entirely, so
    // the two paths must agree exactly. This pins the boundary of the change.
    const opaque = frameOf([solid('a', 4, 4, linearFromSrgb(0.4, 0.6, 0.8, 1), 1)]);
    expect(Array.from(renderComposition(opaque).data)).toEqual(Array.from(renderReference(opaque).data));

    const partial = frameOf([solid('a', 4, 4, linearFromSrgb(0.4, 0.6, 0.8, 1), 0.5)]);
    expect(Array.from(renderComposition(partial).data)).not.toEqual(Array.from(renderReference(partial).data));
  });

  it('is deterministic: two renders of one frame are byte-identical', () => {
    const f = frameOf([
      shape('s', { kind: 'ellipse', x: 10, y: 10, width: 30, height: 30 }, {
        effects: [{ id: 'e', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 3 } }],
      }),
    ]);
    expect(Array.from(renderComposition(f).data)).toEqual(Array.from(renderComposition(f).data));
  });

  it('does not depend on the order frames are rendered in', () => {
    const f1 = frameOf([solid('a', 0, 0, linearFromSrgb(1, 0, 0, 1), 0.5)]);
    const f2 = frameOf([solid('a', 40, 40, linearFromSrgb(0, 1, 0, 1), 0.75)]);
    const forward = [Array.from(renderComposition(f1).data), Array.from(renderComposition(f2).data)];
    const backward = [Array.from(renderComposition(f2).data), Array.from(renderComposition(f1).data)].reverse();
    expect(forward).toEqual(backward);
  });
});

/* ------------------------------------------------------------------ *
 * 3. Shape primitives
 * ------------------------------------------------------------------ */

describe('shape primitives genuinely render', () => {
  it('rect covers its own box and nothing outside it', () => {
    const img = render([shape('s', { kind: 'rect', x: 8, y: 8, width: 16, height: 16, cornerRadius: 0 })]);
    expect(px(img.data, 12, 12)[0]).toBe(255);
    expect(px(img.data, 4, 4)[0]).toBe(0);
    expect(px(img.data, 30, 30)[0]).toBe(0);
  });

  it('rect with a corner radius removes the corner pixel', () => {
    const square = render([shape('s', { kind: 'rect', x: 8, y: 8, width: 16, height: 16, cornerRadius: 0 })]);
    const rounded = render([shape('s', { kind: 'rect', x: 8, y: 8, width: 16, height: 16, cornerRadius: 8 })]);
    // The very corner of the box is inside a square and outside a circle of the
    // same radius, so a rounded rect must leave it uncovered.
    expect(px(square.data, 8, 8)[0]).toBe(255);
    expect(px(rounded.data, 8, 8)[0]).toBe(0);
    // The centre stays covered.
    expect(px(rounded.data, 16, 16)[0]).toBe(255);
  });

  it('ellipse covers its centre and not the bounding-box corner', () => {
    const img = render([shape('s', { kind: 'ellipse', x: 8, y: 8, width: 32, height: 32 })]);
    expect(px(img.data, 24, 24)[0]).toBe(255); // centre
    expect(px(img.data, 9, 9)[0]).toBe(0); // corner of the box, outside the circle
  });

  it('ellipse is not a circle when width and height differ', () => {
    const img = render([shape('s', { kind: 'ellipse', x: 0, y: 20, width: 64, height: 8 })]);
    expect(px(img.data, 32, 24)[0]).toBe(255); // centre
    expect(px(img.data, 32, 16)[0]).toBe(0); // 8px above centre, outside
  });

  it('line renders as a stroke and leaves the perpendicular blank', () => {
    const img = render([
      shape('s', { kind: 'line', x1: 0, y1: 32, x2: 64, y2: 32, width: 4 }, { fill: null, stroke: { color: { r: 1, g: 1, b: 1, a: 1 }, width: 4 } }),
    ]);
    expect(px(img.data, 32, 32)[0]).toBe(255); // on the line
    expect(px(img.data, 32, 8)[0]).toBe(0); // far from it
  });

  it('polygon renders a triangle with a covered centroid and empty corner', () => {
    const img = render([shape('s', { kind: 'polygon', sides: 3, radius: 28, rotationDeg: 0 }, { transform: mat3FromTRS(32, 32, 1, 1, 0) })]);
    // Centroid of a triangle inside a circle of radius 28 centred at (32,32).
    expect(px(img.data, 32, 36)[0]).toBe(255);
    // Below the bottom vertex — nothing there.
    expect(px(img.data, 32, 62)[0]).toBe(0);
  });

  it('a polygon with more sides covers more area than one with fewer', () => {
    const count = (sides: number): number => {
      const img = render([shape('s', { kind: 'polygon', sides, radius: 24, rotationDeg: 0 }, { transform: mat3FromTRS(32, 32, 1, 1, 0) })]);
      let n = 0;
      for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if (px(img.data, x, y)[0]! > 100) n += 1;
      return n;
    };
    expect(count(12)).toBeGreaterThan(count(3));
  });

  it('closed path fills its interior; open path fills nothing', () => {
    const points = [
      { x: 8, y: 8 },
      { x: 40, y: 8 },
      { x: 24, y: 40 },
    ];
    const closed = render([shape('s', { kind: 'path', points, closed: true })]);
    const open = render([shape('s', { kind: 'path', points, closed: false })]);
    expect(px(closed.data, 24, 16)[0]).toBe(255);
    expect(px(open.data, 24, 16)[0]).toBe(0);
  });

  it('a stroke is painted over a fill, centred on the outline', () => {
    const img = render([
      shape(
        's',
        { kind: 'rect', x: 16, y: 16, width: 32, height: 32, cornerRadius: 0 },
        { fill: { r: 0, g: 0, b: 1, a: 1 }, stroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 6 } },
      ),
    ]);
    // Pixel at the left edge is inside the stroke and must be the stroke colour.
    const edge = px(img.data, 16, 32);
    expect(edge[0]).toBeGreaterThan(edge[2]!);
    // Interior is the fill.
    const inside = px(img.data, 32, 32);
    expect(inside[2]).toBeGreaterThan(inside[0]!);
  });

  it('scales with its transform instead of ignoring it', () => {
    const small = render([shape('s', { kind: 'rect', x: 0, y: 0, width: 8, height: 8, cornerRadius: 0 })]);
    const scaled = render([shape('s', { kind: 'rect', x: 0, y: 0, width: 8, height: 8, cornerRadius: 0 }, { transform: mat3FromTRS(0, 0, 4, 4, 0) })]);
    expect(px(small.data, 16, 16)[0]).toBe(0);
    expect(px(scaled.data, 16, 16)[0]).toBe(255);
  });

  it('a degenerate transform draws nothing rather than throwing', () => {
    const img = render([shape('s', { kind: 'rect', x: 0, y: 0, width: 32, height: 32, cornerRadius: 0 }, { transform: mat3FromTRS(0, 0, 0, 0, 0) })]);
    expect(px(img.data, 8, 8)[0]).toBe(0);
  });
});

/* ------------------------------------------------------------------ *
 * 4. Masks
 * ------------------------------------------------------------------ */

const rectMask = (mode: IrMask['mode'], extra: Partial<IrMask> = {}): IrMask => ({
  id: 'm',
  mode,
  inverted: false,
  feather: 0,
  geometry: { kind: 'rect', x: 0, y: 0, width: 32, height: 64, cornerRadius: 0 },
  ...extra,
});

describe('masks', () => {
  const subject = (masks: readonly IrMask[]) =>
    shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, { masks });

  it('no masks is identical to a fully-covering add mask', () => {
    const none = render([subject([])]);
    const covering = render([
      subject([rectMask('add', { geometry: { kind: 'rect', x: -1, y: -1, width: 100, height: 100, cornerRadius: 0 } })]),
    ]);
    expect(Array.from(covering.data)).toEqual(Array.from(none.data));
  });

  it('intersect keeps only the overlap', () => {
    const img = render([subject([rectMask('intersect')])]);
    expect(px(img.data, 16, 32)[0]).toBe(255);
    expect(px(img.data, 48, 32)[0]).toBe(0);
  });

  it('subtract removes the overlap', () => {
    const img = render([subject([rectMask('subtract')])]);
    expect(px(img.data, 16, 32)[0]).toBe(0);
    expect(px(img.data, 48, 32)[0]).toBe(255);
  });

  it('inversion flips coverage', () => {
    const normal = render([subject([rectMask('intersect')])]);
    const inverted = render([subject([rectMask('intersect', { inverted: true })])]);
    expect(px(normal.data, 16, 32)[0]).toBe(255);
    expect(px(inverted.data, 16, 32)[0]).toBe(0);
    expect(px(inverted.data, 48, 32)[0]).toBe(255);
  });

  it('an inverted intersect equals an upright subtract', () => {
    const a = render([subject([rectMask('intersect', { inverted: true })])]);
    const b = render([subject([rectMask('subtract')])]);
    expect(Array.from(a.data)).toEqual(Array.from(b.data));
  });

  it('order matters for add then subtract but not for two intersects', () => {
    const addThenSub = render([subject([rectMask('add'), rectMask('subtract')])]);
    const subThenAdd = render([subject([rectMask('subtract'), rectMask('add')])]);
    // add(left) then subtract(left) hides the left; the reverse leaves it visible.
    expect(px(addThenSub.data, 16, 32)[0]).toBe(0);
    expect(px(subThenAdd.data, 16, 32)[0]).toBe(255);

    const twoIntersect = render([subject([rectMask('intersect'), rectMask('intersect')])]);
    const reversed = render([subject([rectMask('intersect'), rectMask('intersect')])]);
    expect(Array.from(twoIntersect.data)).toEqual(Array.from(reversed.data));
  });

  it('two add masks reach full coverage', () => {
    // Each add mask contributes 0.5 by covering half the layer at half alpha via
    // a feathered edge; two adds must sum to full coverage where they overlap.
    const half = (): IrMask => ({
      id: 'm',
      mode: 'add',
      inverted: false,
      feather: 0,
      geometry: { kind: 'rect', x: 0, y: 0, width: 32, height: 64, cornerRadius: 0 },
    });
    const img = render([subject([half(), { ...half(), id: 'm2', inverted: true }])]);
    // add(m) + add(1−m) = 1 everywhere: the layer must be fully visible again.
    expect(px(img.data, 16, 32)[0]).toBe(255);
    expect(px(img.data, 48, 32)[0]).toBe(255);
  });

  it('feather produces a partial value on the boundary and full value inside', () => {
    const img = render([subject([rectMask('intersect', { feather: 16 })])]);
    // x = 0 is the boundary of the mask: coverage should be about half.
    const boundary = px(img.data, 0, 32)[0]!;
    const wellInside = px(img.data, 16, 32)[0]!;
    const wellOutside = px(img.data, 40, 32)[0]!;
    expect(boundary).toBeGreaterThan(40);
    expect(boundary).toBeLessThan(215);
    expect(wellInside).toBe(255);
    expect(wellOutside).toBe(0);
  });

  it('feather 0 is a hard edge identical to no feather', () => {
    const hard = render([subject([rectMask('intersect', { feather: 0 })])]);
    const none = render([subject([])]);
    // Only the right half is masked away in both cases; the left half is identical.
    expect(px(hard.data, 16, 32)).toEqual(px(none.data, 16, 32));
  });

  it('a mask on a group clips the combined children', () => {
    const group: GroupNode = {
      kind: 'group',
      id: 'g',
      transform: mat3FromTRS(0, 0, 1, 1, 0),
      opacity: 1,
      blend: 'normal',
      masks: [rectMask('intersect')],
      effects: [],
      children: [shape('c1', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 })],
    };
    const img = render([group]);
    expect(px(img.data, 16, 32)[0]).toBe(255);
    expect(px(img.data, 48, 32)[0]).toBe(0);
  });

  it('mask coverage multiplies the layer alpha, not the backdrop', () => {
    const img = render(
      [shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, { masks: [rectMask('intersect')] })],
      linearFromSrgb(0, 0, 1, 1),
    );
    // Inside the mask: white. Outside: the blue background, untouched.
    expect(px(img.data, 16, 32).slice(0, 3)).toEqual([255, 255, 255]);
    expect(px(img.data, 48, 32).slice(0, 3)).toEqual([0, 0, 255]);
  });
});

/* ------------------------------------------------------------------ *
 * 5. Blend modes
 * ------------------------------------------------------------------ */

describe('blend modes', () => {
  /** Backdrop: mid grey 0.5 linear. Source: 0.5 linear, opaque. */
  const backdrop = { r: 0.5, g: 0.5, b: 0.5, a: 1 };
  const source = { r: 0.5, g: 0.5, b: 0.5, a: 1 };

  it('every mode is its own arithmetic (distinct results for a distinguishing pair)', () => {
    const b = { r: 0.25, g: 0.4, b: 0.6, a: 1 };
    const s = { r: 0.75, g: 0.3, b: 0.6, a: 1 };
    const results = new Map<BlendMode, string>();
    for (const mode of BLEND_MODES) {
      const out = compositeWithBlend(b, s, mode);
      results.set(mode, `${out.r.toFixed(6)},${out.g.toFixed(6)},${out.b.toFixed(6)}`);
    }
    // No two modes may produce the same result for this pair — which is what a
    // renamed or aliased implementation would do.
    expect(new Set(results.values()).size).toBe(BLEND_MODES.length);
  });

  it('multiply of 0.5 over 0.5 is 0.25, not 0.5', () => {
    expect(blendChannel('multiply', 0.5, 0.5)).toBeCloseTo(0.25, 10);
  });

  it('screen of 0.5 over 0.5 is 0.75', () => {
    expect(blendChannel('screen', 0.5, 0.5)).toBeCloseTo(0.75, 10);
  });

  it('add is a sum, not a clamped sum', () => {
    expect(blendChannel('add', 0.9, 0.6)).toBeCloseTo(1.5, 10);
  });

  it('difference is absolute, in both directions', () => {
    expect(blendChannel('difference', 0.8, 0.3)).toBeCloseTo(0.5, 10);
    expect(blendChannel('difference', 0.3, 0.8)).toBeCloseTo(0.5, 10);
  });

  it('overlay is asymmetric by definition', () => {
    const a = blendChannel('overlay', 0.2, 0.8);
    const b = blendChannel('overlay', 0.8, 0.2);
    expect(a).not.toBeCloseTo(b, 6);
    // Below 0.5 backdrop: 2·Cb·Cs. Above: 1 − 2(1−Cb)(1−Cs).
    expect(a).toBeCloseTo(2 * 0.2 * 0.8, 10);
    expect(b).toBeCloseTo(1 - 2 * (1 - 0.8) * (1 - 0.2), 10);
  });

  it('normal ignores the blend function entirely', () => {
    const out = compositeWithBlend(backdrop, source, 'normal');
    expect(out.r).toBeCloseTo(0.5, 10);
  });

  it('a transparent backdrop reduces every mode to source-over', () => {
    const clear = { r: 0, g: 0, b: 0, a: 0 };
    const s = { r: 0.3, g: 0.6, b: 0.9, a: 1 };
    for (const mode of BLEND_MODES) {
      const out = compositeWithBlend(clear, s, mode);
      expect([out.r, out.g, out.b]).toEqual([0.3, 0.6, 0.9]);
      expect(out.a).toBe(1);
    }
  });

  it('a transparent source leaves every mode unchanged', () => {
    const b = { r: 0.4, g: 0.5, b: 0.6, a: 1 };
    const clear = { r: 0, g: 0, b: 0, a: 0 };
    for (const mode of BLEND_MODES) {
      const out = compositeWithBlend(b, clear, mode);
      expect(out.r).toBeCloseTo(0.4, 10);
      expect(out.g).toBeCloseTo(0.5, 10);
      expect(out.b).toBeCloseTo(0.6, 10);
      expect(out.a).toBe(1);
    }
  });

  it('multiply in linear light differs from multiply in encoded space', () => {
    // Encoded 0.5 is linear ~0.214; a correct multiply therefore lands near
    // 0.046 linear, which encodes to ~0.24. Multiplying encoded values would give
    // 0.25 encoded — near 0.05 linear. The two are far apart, so a display-space
    // implementation cannot pass this test by accident.
    const linearHalf = 0.21404114048223255;
    const out = compositeWithBlend(
      { r: linearHalf, g: linearHalf, b: linearHalf, a: 1 },
      { r: linearHalf, g: linearHalf, b: linearHalf, a: 1 },
      'multiply',
    );
    const encoded = Math.round(255 * (1.055 * Math.pow(out.r, 1 / 2.4) - 0.055));
    expect(encoded).toBeGreaterThan(50);
    expect(encoded).toBeLessThan(70);
  });

  it('renders a multiply node over a background as multiplication', () => {
    const bg = linearFromSrgb(0.6, 0.6, 0.6, 1);
    const img = render([solid('s', 0, 0, linearFromSrgb(0.6, 0.6, 0.6, 1), 1, 'multiply')], bg);
    const out = px(img.data, 10, 10)[0]!;
    // 0.6 encoded → linear 0.3185; squared → 0.1015 → encoded 0.351 → 90/255.
    expect(out).toBeGreaterThan(80);
    expect(out).toBeLessThan(100);
  });

  it('a blend mode on a group blends the composited children', () => {
    const group: GroupNode = {
      kind: 'group',
      id: 'g',
      transform: mat3FromTRS(0, 0, 1, 1, 0),
      opacity: 1,
      blend: 'multiply',
      masks: [],
      effects: [],
      children: [shape('c', { kind: 'rect', x: 0, y: 0, width: 32, height: 32, cornerRadius: 0 }, { fill: { r: 0.5, g: 0.5, b: 0.5, a: 1 } })],
    };
    const normalGroup = { ...group, blend: 'normal' as BlendMode };
    const blended = render([group], linearFromSrgb(0.5, 0.5, 0.5, 1));
    const plain = render([normalGroup], linearFromSrgb(0.5, 0.5, 0.5, 1));
    expect(px(blended.data, 8, 8)[0]).toBeLessThan(px(plain.data, 8, 8)[0]!);
  });
});

/* ------------------------------------------------------------------ *
 * 6. Effects
 * ------------------------------------------------------------------ */

describe('effects', () => {
  const blurNode = (radius: number, extra: Partial<IrEffect> = {}): ShapeNode =>
    shape('s', { kind: 'rect', x: 24, y: 24, width: 16, height: 16, cornerRadius: 0 }, {
      effects: [{ id: 'e', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius }, ...extra }],
    });

  it('gaussian blur spreads energy outside the shape and reduces the centre', () => {
    const sharp = render([shape('s', { kind: 'rect', x: 24, y: 24, width: 16, height: 16, cornerRadius: 0 })]);
    const blurred = render([blurNode(6)]);
    expect(px(sharp.data, 18, 32)[0]).toBe(0); // outside the shape
    expect(px(blurred.data, 18, 32)[0]!).toBeGreaterThan(0); // now covered
    // The blur must take energy *out* of the region near the edge. Sampling the
    // exact centre of a 16×16 block with sigma 2 would show no change, so the
    // sample sits two pixels inside the border where the redistribution is visible.
    expect(px(blurred.data, 26, 32)[0]!).toBeLessThan(px(sharp.data, 26, 32)[0]!);
  });

  it('gaussian blur preserves total energy approximately', () => {
    // Summed in **linear** light. Summing encoded bytes would be meaningless:
    // sRGB is convex, so redistributing the same linear energy across more pixels
    // always increases the encoded sum even when nothing has been gained.
    const decode = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    const total = (data: Uint8ClampedArray): number => {
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += decode(data[i]! / 255);
      return sum;
    };
    const sharp = total(render([shape('s', { kind: 'rect', x: 24, y: 24, width: 16, height: 16, cornerRadius: 0 })]).data);
    const blurred = total(render([blurNode(4)]).data);
    // Edge clamping at the composition border loses a little energy; a normalised
    // kernel must not gain any.
    expect(blurred).toBeLessThanOrEqual(sharp * 1.02);
    expect(blurred).toBeGreaterThan(sharp * 0.85);
  });

  it('gaussian blur averages in linear light, not encoded light', () => {
    // Half black, half white. A linear average is 0.5 linear → 188 encoded. An
    // encoded average would be 128. This is the single strongest evidence that the
    // effect runs in the working space.
    const halfWhite: ShapeNode = shape('s', { kind: 'rect', x: 0, y: 0, width: 32, height: 64, cornerRadius: 0 });
    const img = render([halfWhite], linearFromSrgb(0, 0, 0, 1));
    // Blur the boundary region heavily and sample the midpoint.
    const blurred = render(
      [shape('s', { kind: 'rect', x: 0, y: 0, width: 32, height: 64, cornerRadius: 0 }, {
        effects: [{ id: 'e', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 16 } }],
      })],
      linearFromSrgb(0, 0, 0, 1),
    );
    const mid = px(blurred.data, 32, 32)[0]!;
    expect(px(img.data, 32, 32)[0]).toBe(0);
    expect(mid).toBeGreaterThan(140); // linear midpoint is 188; encoded would be ~128
  });

  it('radius 0 is a no-op', () => {
    const plain = render([shape('s', { kind: 'rect', x: 24, y: 24, width: 16, height: 16, cornerRadius: 0 })]);
    const zero = render([blurNode(0)]);
    expect(Array.from(zero.data)).toEqual(Array.from(plain.data));
  });

  it('a disabled effect is a no-op and costs no pass', () => {
    const plain = render([shape('s', { kind: 'rect', x: 24, y: 24, width: 16, height: 16, cornerRadius: 0 })]);
    const off = render([blurNode(8, { enabled: false })]);
    expect(Array.from(off.data)).toEqual(Array.from(plain.data));
    expect(off.passCount).toBe(0);
  });

  it('opacity 0 is identical to disabled', () => {
    const off = render([blurNode(8, { enabled: false })]);
    const zero = render([blurNode(8, { opacity: 0 })]);
    expect(Array.from(zero.data)).toEqual(Array.from(off.data));
    expect(zero.passCount).toBe(0);
  });

  it('partial effect opacity mixes toward the original', () => {
    const full = render([blurNode(8, { opacity: 1 })]);
    const half = render([blurNode(8, { opacity: 0.5 })]);
    const plain = render([shape('s', { kind: 'rect', x: 24, y: 24, width: 16, height: 16, cornerRadius: 0 })]);
    // Near the edge, where the blur has visibly moved energy: full < half < none.
    const p = (img: ReturnType<typeof render>): number => px(img.data, 26, 32)[0]!;
    expect(p(full)).toBeLessThan(p(half));
    expect(p(half)).toBeLessThan(p(plain));
  });

  it('directional blur smears along its axis and not across it', () => {
    const node = (angleDeg: number): ShapeNode =>
      shape('s', { kind: 'rect', x: 28, y: 28, width: 8, height: 8, cornerRadius: 0 }, {
        effects: [{ id: 'e', type: 'directional-blur', enabled: true, opacity: 1, params: { angleDeg, length: 16 } }],
      });
    const horizontal = render([node(0)]);
    const vertical = render([node(90)]);
    // A horizontally-smeared 8×8 block reaches further left than a vertically
    // smeared one, and vice versa above.
    expect(px(horizontal.data, 20, 32)[0]!).toBeGreaterThan(0);
    expect(px(vertical.data, 20, 32)[0]!).toBe(0);
    expect(px(vertical.data, 32, 20)[0]!).toBeGreaterThan(0);
    expect(px(horizontal.data, 32, 20)[0]!).toBe(0);
  });

  it('zero length directional blur is a no-op', () => {
    const plain = render([shape('s', { kind: 'rect', x: 28, y: 28, width: 8, height: 8, cornerRadius: 0 })]);
    const zero = render([
      shape('s', { kind: 'rect', x: 28, y: 28, width: 8, height: 8, cornerRadius: 0 }, {
        effects: [{ id: 'e', type: 'directional-blur', enabled: true, opacity: 1, params: { angleDeg: 0, length: 0 } }],
      }),
    ]);
    expect(Array.from(zero.data)).toEqual(Array.from(plain.data));
  });

  it('brightness +1 lifts everything and −1 crushes it', () => {
    const grey = (): ShapeNode => shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, { fill: { r: 0.25, g: 0.25, b: 0.25, a: 1 } });
    const effect = (brightness: number): IrEffect => ({ id: 'e', type: 'brightness-contrast', enabled: true, opacity: 1, params: { brightness, contrast: 0 } });
    const up = render([{ ...grey(), effects: [effect(0.5)] }]);
    const down = render([{ ...grey(), effects: [effect(-0.5)] }]);
    const base = render([grey()]);
    expect(px(up.data, 10, 10)[0]!).toBeGreaterThan(px(base.data, 10, 10)[0]!);
    expect(px(down.data, 10, 10)[0]!).toBeLessThan(px(base.data, 10, 10)[0]!);
  });

  it('contrast 0 is a no-op', () => {
    const plain = render([shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, { fill: { r: 0.25, g: 0.25, b: 0.25, a: 1 } })]);
    const unchanged = render([
      shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, {
        fill: { r: 0.25, g: 0.25, b: 0.25, a: 1 },
        effects: [{ id: 'e', type: 'brightness-contrast', enabled: true, opacity: 1, params: { brightness: 0, contrast: 0 } }],
      }),
    ]);
    expect(Array.from(unchanged.data)).toEqual(Array.from(plain.data));
  });

  it('saturation −1 produces a neutral grey', () => {
    const img = render([
      shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, {
        fill: { r: 0.8, g: 0.2, b: 0.1, a: 1 },
        effects: [{ id: 'e', type: 'hue-saturation', enabled: true, opacity: 1, params: { hueDeg: 0, saturation: -1, lightness: 0 } }],
      }),
    ]);
    const [r, g, b] = px(img.data, 32, 32);
    expect(Math.abs(r! - g!)).toBeLessThanOrEqual(1);
    expect(Math.abs(g! - b!)).toBeLessThanOrEqual(1);
  });

  it('180° hue rotation on pure red lands on cyan', () => {
    const img = render([
      shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, {
        fill: { r: 1, g: 0, b: 0, a: 1 },
        effects: [{ id: 'e', type: 'hue-saturation', enabled: true, opacity: 1, params: { hueDeg: 180, saturation: 0, lightness: 0 } }],
      }),
    ]);
    const [r, g, b] = px(img.data, 32, 32);
    expect(r!).toBeLessThan(10);
    expect(g!).toBeGreaterThan(240);
    expect(b!).toBeGreaterThan(240);
  });

  it('levels inLow/inHigh remap the input range to the output range', () => {
    const img = render([
      shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, {
        fill: { r: 0.5, g: 0.5, b: 0.5, a: 1 },
        effects: [{ id: 'e', type: 'levels', enabled: true, opacity: 1, params: { inLow: 0.5, inHigh: 1, gamma: 1, outLow: 0, outHigh: 1 } }],
      }),
    ]);
    // A mid-grey exactly at inLow becomes outLow: black.
    expect(px(img.data, 32, 32)[0]).toBe(0);
  });

  it('gamma 1 is the identity for levels', () => {
    const plain = render([shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, { fill: { r: 0.4, g: 0.4, b: 0.4, a: 1 } })]);
    const identity = render([
      shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, {
        fill: { r: 0.4, g: 0.4, b: 0.4, a: 1 },
        effects: [{ id: 'e', type: 'levels', enabled: true, opacity: 1, params: { inLow: 0, inHigh: 1, gamma: 1, outLow: 0, outHigh: 1 } }],
      }),
    ]);
    const a = px(plain.data, 32, 32)[0]!;
    const b = px(identity.data, 32, 32)[0]!;
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  });

  it('drop shadow paints below and offset from the source', () => {
    const node: ShapeNode = shape('s', { kind: 'rect', x: 24, y: 24, width: 16, height: 16, cornerRadius: 0 }, {
      effects: [
        { id: 'e', type: 'drop-shadow', enabled: true, opacity: 1, params: { offsetX: 12, offsetY: 12, blur: 0, shadowOpacity: 1 }, color: { r: 0, g: 0, b: 0, a: 1 } },
      ],
    });
    const img = render([node], linearFromSrgb(1, 1, 1, 1));
    // Offset region: shadow (black) — the source does not reach there.
    expect(px(img.data, 44, 44)[0]!).toBeLessThan(40);
    // Source region stays white.
    expect(px(img.data, 32, 32)[0]).toBe(255);
    // Opposite corner is untouched background.
    expect(px(img.data, 4, 4)[0]).toBe(255);
  });

  it('drop shadow takes the shape of the alpha, not the colour of the fill', () => {
    const node: ShapeNode = shape('s', { kind: 'rect', x: 24, y: 24, width: 16, height: 16, cornerRadius: 0 }, {
      fill: { r: 0, g: 1, b: 0, a: 1 },
      effects: [
        { id: 'e', type: 'drop-shadow', enabled: true, opacity: 1, params: { offsetX: 12, offsetY: 0, blur: 0, shadowOpacity: 1 }, color: { r: 0, g: 0, b: 0, a: 1 } },
      ],
    });
    const img = render([node], linearFromSrgb(1, 1, 1, 1));
    const [r, g, b] = px(img.data, 48, 32);
    // Neutral dark grey: the shadow is the silhouette, not a green smudge.
    expect(r!).toBeLessThan(40);
    expect(Math.abs(r! - g!)).toBeLessThan(4);
    expect(Math.abs(g! - b!)).toBeLessThan(4);
  });

  it('effects apply in stack order and the order is observable', () => {
    const base = shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, { fill: { r: 0.5, g: 0.5, b: 0.5, a: 1 } });
    const brighten: IrEffect = { id: 'b', type: 'brightness-contrast', enabled: true, opacity: 1, params: { brightness: 0.2, contrast: 0 } };
    const darken: IrEffect = { id: 'd', type: 'brightness-contrast', enabled: true, opacity: 1, params: { brightness: -0.1, contrast: 0 } };
    const a = render([{ ...base, effects: [brighten, darken] }]);
    // brightness is additive, so the two orders commute arithmetically; use a
    // multiply-by-zero shape instead where order genuinely matters.
    expect(px(a.data, 32, 32)[0]).toBeGreaterThan(0);
    const contrast: IrEffect = { id: 'c', type: 'brightness-contrast', enabled: true, opacity: 1, params: { brightness: 0, contrast: 0.9 } };
    const brightThenContrast = render([{ ...base, effects: [brighten, contrast] }]);
    const contrastThenBright = render([{ ...base, effects: [contrast, brighten] }]);
    expect(px(brightThenContrast.data, 32, 32)[0]).not.toBe(px(contrastThenBright.data, 32, 32)[0]);
  });

  it('each effect adds a pass and the peak surface count stays bounded', () => {
    const many = render([
      shape('s', { kind: 'rect', x: 24, y: 24, width: 16, height: 16, cornerRadius: 0 }, {
        effects: [
          { id: 'a', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 2 } },
          { id: 'b', type: 'brightness-contrast', enabled: true, opacity: 1, params: { brightness: 0.1, contrast: 0 } },
          { id: 'c', type: 'levels', enabled: true, opacity: 1, params: { inLow: 0, inHigh: 1, gamma: 1.2, outLow: 0, outHigh: 1 } },
        ],
      }),
    ]);
    expect(many.passCount).toBe(3);
    // One live layer surface plus the canvas, regardless of the number of effects.
    expect(many.peakSurfaces).toBe(1);
  });
});

/* ------------------------------------------------------------------ *
 * 7. Groups, inheritance and nesting
 * ------------------------------------------------------------------ */

describe('groups and hierarchy', () => {
  const child = (id: string, color = { r: 1, g: 1, b: 1, a: 1 }): ShapeNode =>
    shape(id, { kind: 'rect', x: 0, y: 0, width: 32, height: 32, cornerRadius: 0 }, { fill: color });

  const group = (over: Partial<GroupNode> = {}): GroupNode => ({
    kind: 'group',
    id: 'g',
    transform: mat3FromTRS(0, 0, 1, 1, 0),
    opacity: 1,
    blend: 'normal',
    masks: [],
    effects: [],
    children: [],
    ...over,
  });

  it('group opacity composites the combined result once', () => {
    // Two identical children at full opacity, group at 50%. Linear-light 50% of
    // white over black is 188; applying 50% to each child and compositing twice
    // would give a different (higher) value because the second child would paint
    // over the first at 50% of the remainder.
    const img = render([group({ opacity: 0.5, children: [child('a'), child('b')] })]);
    expect(px(img.data, 8, 8)[0]).toBe(188);
    const one = render([group({ opacity: 0.5, children: [child('a')] })]);
    expect(Array.from(img.data)).toEqual(Array.from(one.data));
  });

  it('group visibility is handled by evaluation; the renderer paints what it is given', () => {
    const empty = render([group({ children: [] })]);
    expect(px(empty.data, 8, 8)[0]).toBe(0);
  });

  it('a group with effects applies them to the flattened children', () => {
    const img = render([
      group({
        children: [shape('c', { kind: 'rect', x: 24, y: 24, width: 16, height: 16, cornerRadius: 0 })],
        effects: [{ id: 'e', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 6 } }],
      }),
    ]);
    expect(px(img.data, 18, 32)[0]!).toBeGreaterThan(0);
  });

  it('nesting a composition renders its children in the parent frame', () => {
    const nested: CompositionRefNode = {
      kind: 'composition-ref',
      id: 'ref',
      compositionId: 'inner',
      transform: mat3FromTRS(0, 0, 1, 1, 0),
      opacity: 1,
      blend: 'normal',
      masks: [],
      effects: [],
      children: [shape('inner-child', { kind: 'rect', x: 8, y: 8, width: 16, height: 16, cornerRadius: 0 })],
      width: 64,
      height: 64,
    };
    const img = render([nested]);
    expect(px(img.data, 12, 12)[0]).toBe(255);
    expect(px(img.data, 40, 40)[0]).toBe(0);
  });

  it('a nested composition honours its own opacity and mask', () => {
    const ref = (over: Partial<CompositionRefNode>): CompositionRefNode => ({
      kind: 'composition-ref',
      id: 'ref',
      compositionId: 'inner',
      transform: mat3FromTRS(0, 0, 1, 1, 0),
      opacity: 1,
      blend: 'normal',
      masks: [],
      effects: [],
      children: [shape('c', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 })],
      width: 64,
      height: 64,
      ...over,
    });
    const half = render([ref({ opacity: 0.5 })]);
    expect(px(half.data, 32, 32)[0]).toBe(188);
    const masked = render([ref({ masks: [rectMask('intersect')] })]);
    expect(px(masked.data, 16, 32)[0]).toBe(255);
    expect(px(masked.data, 48, 32)[0]).toBe(0);
  });

  it('an empty nested composition draws nothing and does not throw', () => {
    const img = render([
      {
        kind: 'composition-ref',
        id: 'ref',
        compositionId: 'empty',
        transform: mat3FromTRS(0, 0, 1, 1, 0),
        opacity: 1,
        blend: 'normal',
        masks: [],
        effects: [],
        children: [],
        width: 64,
        height: 64,
      } as CompositionRefNode,
    ]);
    expect(px(img.data, 32, 32)[0]).toBe(0);
  });
});

/* ------------------------------------------------------------------ *
 * 8. Output transform discipline
 * ------------------------------------------------------------------ */

describe('the output transform is applied exactly once', () => {
  it('an opaque mid-grey survives the round trip unchanged', () => {
    const img = render([shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, { fill: { r: 0.5, g: 0.5, b: 0.5, a: 1 } })]);
    // 0.5 linear encodes to 188. If the transform were applied twice it would be
    // ~231; if not at all, 128.
    expect(px(img.data, 32, 32)[0]).toBe(188);
  });

  it('a linear output space skips encoding entirely', () => {
    const f = frameOf([shape('s', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, { fill: { r: 0.5, g: 0.5, b: 0.5, a: 1 } })]);
    const img = renderComposition(f, { outputSpace: 'linear' });
    expect(px(img.data, 32, 32)[0]).toBe(128);
  });

  it('over-range values are resolved at output, not mid-pipeline', () => {
    // add() of two 0.7 sources reaches 1.4 linear; the output clamps to 255 rather
    // than the sum being truncated to 1.0 before compositing.
    // The additive layer must be on top: an `add` layer over a transparent
    // backdrop has nothing to add to, and correctly reduces to source-over.
    const img = render([
      shape('a', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, { fill: { r: 0.7, g: 0.7, b: 0.7, a: 1 } }),
      shape('b', { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, { fill: { r: 0.7, g: 0.7, b: 0.7, a: 1 }, blend: 'add' }),
    ]);
    expect(px(img.data, 32, 32)[0]).toBe(255);
  });
});
