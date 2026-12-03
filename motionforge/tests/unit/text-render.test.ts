/**
 * Text through the *whole* pipeline: document → evaluation → IR → pixels.
 *
 * The unit tests in `text.test.ts` prove the shaper works. These prove the shaper's output
 * survives the layer pipeline — that a text layer gets a transform, that its opacity
 * applies, that kinetic animation is a function of the frame — by rendering through the
 * reference compositor and reading pixels back.
 *
 * Rendering rather than inspecting IR is deliberate. An IR assertion says "the evaluator
 * produced a node"; a pixel assertion says "the user sees text", and the gap between
 * those two is exactly where a stage like this fails.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addLayer, createProject, type ProjectDocument, type TextContent } from '@mf/doc';
import { effectCommands } from '../../apps/motionforge/src/commands/effectCommands.js';
import { createIdSource } from '@mf/core';
import { evaluateFrame } from '@mf/eval';
import { renderComposition } from '@mf/render-ref';
import { compileFrame } from '@mf/render';
import { BUNDLED_FONTS, loadFontFromBytes } from '@mf/text';

const FONT_DIR = fileURLToPath(new URL('../../packages/foundation/text/fonts/', import.meta.url));

beforeAll(() => {
  for (const descriptor of BUNDLED_FONTS) {
    const file = (descriptor.url ?? '').split('/').pop() ?? '';
    loadFontFromBytes(descriptor.id, descriptor.family, new Uint8Array(readFileSync(`${FONT_DIR}${file}`)), descriptor.scripts);
  }
});

const CONTENT: TextContent = {
  text: 'Hello',
  fontId: 'noto-sans',
  fontSize: 200,
  lineHeight: 1.2,
  align: 'left',
  color: { r: 1, g: 1, b: 1, a: 1 },
};

/** A 640×360 project with one text layer at composition origin. */
const textProject = (overrides: Partial<TextContent> = {}, transform: { x?: number; y?: number; opacity?: number } = {}): ProjectDocument => {
  const ids = createIdSource();
  const base = createProject({ name: 'Text', ids, now: () => new Date('2026-10-31T10:00:00.000Z'), width: 640, height: 360 });
  const withLayer = addLayer(base, {
    ids,
    name: 'Title',
    kind: 'text',
    transform: { x: transform.x ?? 20, y: transform.y ?? 40, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: transform.opacity ?? 1 },
  } as never);
  /**
   * Content is written through the **real command**, not by constructing a layer object.
   * A hand-built fixture would pass even if `setLayerText` dropped a field, and the point
   * of this suite is the path the app actually takes.
   */
  const layerId = withLayer.compositions[0]!.layers[0]!.id as string;
  return effectCommands.setLayerText(withLayer, layerId, { ...CONTENT, ...overrides });
};

/**
 * Render through `renderComposition`, not `renderReference`.
 *
 * `renderReference` is the Stage 2 solid-rectangle path and refuses every other node kind
 * by design — its job is the original golden baselines. The v2/v3 compositor is the one
 * that implements shapes, images, masks, effects and now text, so a text test that called
 * the Stage 2 entry point would assert against a renderer that never claimed to draw text.
 */
type RenderedImage = { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray };
const render = (doc: ProjectDocument, frame = 0): RenderedImage => {
  const evaluated = evaluateFrame(doc, frame);
  if (!evaluated.ok) throw new Error(evaluated.detail);
  return renderComposition(evaluated.frame);
};

/**
 * How many pixels differ from the composition background.
 *
 * The reference renderer fills an opaque background, so alpha is 255 everywhere and
 * "has ink" has to mean "is not the background colour". Sampling the corner also handles
 * a project that later gets a non-default background.
 */
const ink = (image: RenderedImage): number => {
  const corner = [image.data[0]!, image.data[1]!, image.data[2]!];
  let count = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if (
      Math.abs(image.data[i]! - corner[0]!) > 8 ||
      Math.abs(image.data[i + 1]! - corner[1]!) > 8 ||
      Math.abs(image.data[i + 2]! - corner[2]!) > 8
    ) {
      count += 1;
    }
  }
  return count;
};

/** Peak brightness, used where a test cares about alpha coverage rather than area. */
const peak = (image: RenderedImage): number => {
  let max = 0;
  for (let i = 0; i < image.data.length; i += 4) max = Math.max(max, image.data[i]!);
  return max;
};

/**
 * The same project with its text layer shifted by `dx` composition pixels.
 *
 * Transform is a document field, so this is a document edit like any other — the layer's
 * own `transform` is what the evaluator reads and what the compiler applies.
 */
function moveLayer(doc: ProjectDocument, dx: number): ProjectDocument {
  const comp = doc.compositions[0]!;
  const layer = comp.layers[0]!;
  return {
    ...doc,
    compositions: [
      {
        ...comp,
        layers: [{ ...layer, transform: { ...layer.transform, x: layer.transform.x + dx } }, ...comp.layers.slice(1)],
      },
      ...doc.compositions.slice(1),
    ],
  };
}

describe('text rendering', () => {
  it('renders ink where there was nothing', () => {
    const empty = render(
      (() => {
        const ids = createIdSource();
        return createProject({ name: 'Empty', ids, now: () => new Date('2026-10-31T10:00:00.000Z'), width: 640, height: 360 });
      })(),
    );
    expect(ink(empty)).toBe(0);
    expect(ink(render(textProject()))).toBeGreaterThan(1000);
  });

  it('puts the text where the layer transform says', () => {
    const left = render(textProject({}, { x: 20, y: 40 }));
    const right = render(textProject({}, { x: 300, y: 40 }));
    const centroidX = (image: RenderedImage): number => {
      let sum = 0;
      let n = 0;
      for (let y = 0; y < image.height; y += 1) {
        for (let x = 0; x < image.width; x += 1) {
          if (image.data[(y * image.width + x) * 4]! > 60) {
            sum += x;
            n += 1;
          }
        }
      }
      return n === 0 ? 0 : sum / n;
    };
    expect(centroidX(right)).toBeGreaterThan(centroidX(left) + 100);
  });

  it('respects layer opacity', () => {
    /**
     * Half opacity composites white text over the dark background at 50 %, so the
     * brightest pixel is dimmer — and, crucially, the ink *area* is unchanged. Both are
     * asserted: an implementation that skipped the layer entirely would fail the first,
     * and one that scaled the geometry would fail the second.
     */
    const full = render(textProject({}, { opacity: 1 }));
    const half = render(textProject({}, { opacity: 0.5 }));
    expect(peak(half)).toBeLessThan(peak(full));
    expect(Math.abs(ink(half) - ink(full)) / Math.max(1, ink(full))).toBeLessThan(0.05);
  });

  it('renders more ink for more text', () => {
    const short = render(textProject({ text: 'I' }));
    const long = render(textProject({ text: 'Illinois' }));
    expect(ink(long)).toBeGreaterThan(ink(short) * 2);
  });

  it('renders a Devanagari layer without any fallback configured', () => {
    /**
     * `नमस्ते` in a Devanagari layer. The glyph count is asserted in the shaper tests; here
     * the question is whether those shaped glyphs reach pixels at all, which is the half a
     * shaping-only test cannot see.
     */
    const image = render(textProject({ text: 'नमस्ते', fontId: 'noto-devanagari', fontSize: 160 }));
    expect(ink(image)).toBeGreaterThan(800);
  });

  it('reports an empty layer instead of drawing nothing', () => {
    const ids = createIdSource();
    const doc = createProject({ name: 'Empty text', ids, now: () => new Date('2026-10-31T10:00:00.000Z') });
    const withLayer = addLayer(doc, { ids, name: 'Blank', kind: 'text' } as never);
    const layerId = withLayer.compositions[0]!.layers[0]!.id as string;
    const filled = effectCommands.setLayerText(withLayer, layerId, { ...CONTENT, text: '   ' });
    const evaluated = evaluateFrame(filled, 0);
    if (!evaluated.ok) throw new Error(evaluated.detail);
    expect(evaluated.skipped.some((s) => /empty/i.test(s.reason))).toBe(true);
  });

  it('names a font that is not available', () => {
    const doc = textProject({ fontId: 'missing-font' });
    const evaluated = evaluateFrame(doc, 0, { textUnavailable: new Map([['missing-font', 'The font "Missing" is not installed; import the file or choose another font.']]) });
    if (!evaluated.ok) throw new Error(evaluated.detail);
    expect(evaluated.skipped.some((s) => /not installed/i.test(s.reason))).toBe(true);
  });

  /**
   * R8.3 (S-4/M-8): a missing font no longer blanks the layer. The text is drawn in the bundled
   * Noto Sans (OFL-1.1) — deterministically, so the preview and every export agree — and the note
   * still names the missing font, says why, and says what was drawn instead.
   */
  it('draws a missing font in the bundled Noto Sans, pixel for pixel, and says so [R8.3]', () => {
    const reason = 'The font "Missing" is not installed; import the file or choose another font.';
    const missing = textProject({ fontId: 'missing-font' });
    const evaluated = evaluateFrame(missing, 0, { textUnavailable: new Map([['missing-font', reason]]) });
    if (!evaluated.ok) throw new Error(evaluated.detail);
    expect(evaluated.skipped).toEqual([{ layerId: missing.compositions[0]!.layers[0]!.id, reason: `${reason} It is drawn in Noto Sans until the font is available.`, drawn: true }]);
    const drawn = renderComposition(evaluated.frame);
    const reference = render(textProject({ fontId: 'noto-sans' }));
    expect(ink(drawn)).toBeGreaterThan(1000);
    expect(Buffer.from(drawn.data).equals(Buffer.from(reference.data))).toBe(true);
  });

  it('a font id nothing knows is drawn in Noto Sans too, and named [R8.3]', () => {
    const doc = textProject({ fontId: 'font-from-another-machine' });
    const evaluated = evaluateFrame(doc, 0);
    if (!evaluated.ok) throw new Error(evaluated.detail);
    expect(evaluated.skipped.map((s) => s.reason)).toEqual(['The font “font-from-another-machine” is not available. It is drawn in Noto Sans until the font is available.']);
    expect(Buffer.from(renderComposition(evaluated.frame).data).equals(Buffer.from(render(textProject({ fontId: 'noto-sans' })).data))).toBe(true);
  });

  it('is deterministic: the same frame renders identical pixels twice', () => {
    const doc = textProject({ text: 'Determinism', kinetic: { preset: 'rise', stagger: 2, duration: 10 } });
    const a = render(doc, 6);
    const b = render(doc, 6);
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
  });
});

describe('kinetic typography', () => {
  const kinetic = { preset: 'fade-in' as const, stagger: 4, duration: 8 };

  it('reveals progressively as the frame advances', () => {
    /**
     * Ink is the measurement: at frame 0 nothing has started, mid-animation some clusters
     * are in, and after the last cluster's duration everything is visible. A static
     * implementation would report the same number three times.
     */
    const doc = textProject({ text: 'ABCDE', kinetic });
    const f0 = ink(render(doc, 0));
    const f8 = ink(render(doc, 8));
    const f64 = ink(render(doc, 64));
    expect(f0).toBe(0);
    expect(f8).toBeGreaterThan(f0);
    expect(f64).toBeGreaterThan(f8);
  });

  it('finishes rather than glowing forever', () => {
    const doc = textProject({ text: 'ABCDE', kinetic });
    // delay 0 + maxRank 4 * stagger 4 + duration 8 = 24.
    expect(ink(render(doc, 24))).toBe(ink(render(doc, 200)));
  });

  it('staggers by reading order', () => {
    /**
     * With `sequential`, the first cluster starts before the last. At an early frame the
     * leftmost letter is more opaque than the rightmost — the assertion that separates a
     * stagger from a global fade.
     */
    const doc = textProject({ text: 'ABC', kinetic: { preset: 'fade-in', stagger: 10, duration: 4 } });
    const image = render(doc, 8);
    const alphaAt = (x: number): number => {
      let max = 0;
      for (let y = 0; y < image.height; y += 1) max = Math.max(max, image.data[(y * image.width + x) * 4]!);
      return max;
    };
    // Sample the columns the first and last letters occupy.
    expect(alphaAt(60)).toBeGreaterThan(alphaAt(300));
  });

  it('reverse ordering animates the last cluster first', () => {
    const forward = textProject({ text: 'ABC', kinetic: { preset: 'fade-in', stagger: 10, duration: 4 } });
    const reversed = textProject({ text: 'ABC', kinetic: { preset: 'fade-in', stagger: 10, duration: 4, order: 'reverse' } });
    const alphaAt = (doc: ProjectDocument, x: number): number => {
      const image = render(doc, 8);
      let max = 0;
      for (let y = 0; y < image.height; y += 1) max = Math.max(max, image.data[(y * image.width + x) * 4]!);
      return max;
    };
    expect(alphaAt(forward, 60)).toBeGreaterThan(alphaAt(forward, 300));
    expect(alphaAt(reversed, 300)).toBeGreaterThan(alphaAt(reversed, 60));
  });

  it('leaves excluded clusters visible from the first frame', () => {
    /**
     * "Excluded" means "fixed", not "hidden": a designer pinning a character wants it as
     * an anchor while the rest animates. Hiding it would be the opposite instruction.
     */
    const doc = textProject({ text: 'ABC', kinetic: { preset: 'fade-in', stagger: 10, duration: 4, excluded: [0, 1, 2] } });
    expect(ink(render(doc, 0))).toBeGreaterThan(0);
  });

  it('moves a rising cluster upward over time', () => {
    const doc = textProject({ text: 'AB', fontSize: 160, kinetic: { preset: 'rise', stagger: 0, duration: 20 } });
    const topOf = (frame: number): number => {
      const image = render(doc, frame);
      for (let y = 0; y < image.height; y += 1) {
        for (let x = 0; x < image.width; x += 1) {
          if (image.data[(y * image.width + x) * 4]! > 60) return y;
        }
      }
      return image.height;
    };
    // Rising means the topmost ink moves *up* (smaller y) as the animation completes.
    expect(topOf(0)).toBeGreaterThan(topOf(20));
  });
});

/**
 * The **GPU compiler** must route a text node, not only the reference compositor.
 *
 * This suite exists because of a real bug found by a screenshot: `compileLeaf` in
 * `@mf/render` has handled text since Stage 7, but the root router above it still listed
 * only the pre-Stage-7 kinds, so every text layer fell through to `UNSUPPORTED_NODE` and
 * the viewport drew nothing. Every test in this file passed, because they all render
 * through `@mf/render-ref` — a *different* compiler. The gap between "the oracle agrees"
 * and "the app draws" is exactly one dispatch list, and this is the test that closes it.
 */
describe('text through the pass compiler', () => {
  const compileText = (frame: number) => {
    const project = textProject({ text: 'Shaping' });
    const evaluated = evaluateFrame(project, frame);
    if (!evaluated.ok) throw new Error(`evaluation failed: ${evaluated.reason}`);
    return { evaluated, compiled: compileFrame(evaluated.frame) };
  };

  it('compiles a text layer with no unsupported-node diagnostic', () => {
    const { compiled } = compileText(0);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const unsupported = compiled.diagnostics.filter((d) => d.code === 'UNSUPPORTED_NODE');
    expect(unsupported).toEqual([]);
  });

  it('emits one draw per visible cluster, carrying the cluster colour', () => {
    const { evaluated, compiled } = compileText(0);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const node = evaluated.frame.nodes.find((n) => n.kind === 'text');
    expect(node).toBeDefined();
    if (node?.kind !== 'text') return;

    /**
     * Draws are found by the `nodeId` convention the compiler documents: `id:cluster`.
     * Counting them is a direct check that every cluster reached the raster pass rather
     * than being flattened into one draw — which would make a per-cluster kinetic
     * animation impossible to render.
     */
    const draws = compiled.plan.passes
      .filter((pass): pass is Extract<typeof pass, { kind: 'raster' }> => pass.kind === 'raster')
      .flatMap((pass) => pass.draws);
    const textDraws = draws.filter((draw) => draw.nodeId.startsWith(`${node.id}:`));
    expect(textDraws.length).toBe(node.clusters.length);
    // Each draw is non-empty vertex geometry, not a stub.
    for (const draw of textDraws) expect(draw.vertices.length).toBeGreaterThan(5);
  });

  it('emits glyphs upright, not mirrored about the baseline', () => {
    /**
     * Orientation is a property no amount of "does it render ink" testing can see: flipped
     * text has exactly as much ink as text. This asserts the *shape* of the ink.
     *
     * A capital "T" is a vertical stem under a full-width crossbar. Drawn upright, the top
     * rows are wide and the rows below are narrow; drawn upside down, the wide band sits at
     * the bottom. The ratio of the widest row's width to the last row's width therefore
     * distinguishes the two, independent of where the glyph was placed.
     */
    const doc = textProject({ text: 'T', fontSize: 200 });
    const image = render(doc, 0);
    const rowWidth = (y: number): number => {
      let count = 0;
      for (let x = 0; x < image.width; x += 1) if (image.data[(y * image.width + x) * 4]! > 60) count += 1;
      return count;
    };
    const inked: number[] = [];
    for (let y = 0; y < image.height; y += 1) if (rowWidth(y) > 0) inked.push(y);
    expect(inked.length).toBeGreaterThan(20);
    const top = inked[0]!;
    const bottom = inked.at(-1)!;
    // Crossbar is at the top of a T: the first quarter of its height is wide, the last is a stem.
    const widest = Math.max(...inked.map((y) => rowWidth(y)));
    expect(rowWidth(top + Math.floor((bottom - top) * 0.1))).toBeGreaterThan(widest * 0.6);
    expect(rowWidth(bottom - 1)).toBeLessThan(widest * 0.4);
  });

  it('places vertices where the layer transform says, in NDC', () => {
    /**
     * A transform is applied in the compiler, so the vertices it emits are already in
     * normalised device coordinates. Moving the layer by 200 px must move the *centroid of
     * the emitted geometry*, not merely change a matrix in the IR — otherwise the renderer
     * would be handed the wrong points and the picture would not move.
     */
    const centroid = (doc: ProjectDocument): { x: number; y: number } => {
      const evaluated = evaluateFrame(doc, 0);
      if (!evaluated.ok) throw new Error('eval');
      const compiled = compileFrame(evaluated.frame);
      if (!compiled.ok) throw new Error('compile');
      const draws = compiled.plan.passes
        .filter((pass): pass is Extract<typeof pass, { kind: 'raster' }> => pass.kind === 'raster')
        .flatMap((pass) => pass.draws)
        .filter((draw) => draw.nodeId.includes(':'));
      let sx = 0; let sy = 0; let n = 0;
      for (const draw of draws) {
        for (let i = 0; i + 1 < draw.vertices.length; i += 2) {
          sx += draw.vertices[i]!; sy += draw.vertices[i + 1]!; n += 1;
        }
      }
      return { x: sx / n, y: sy / n };
    };

    const base = textProject({ text: 'AB' });
    const moved = moveLayer(base, 300);
    const a = centroid(base);
    const b = centroid(moved);
    /**
     * NDC spans −1..1 across the composition width, so the expected shift is
     * `300 / width * 2`. The width is read from the project rather than assumed: this
     * fixture is a small frame, and the first version of this test hard-coded 1920 and
     * failed by exactly the ratio between the two — which is the assertion doing its job.
     */
    const width = base.compositions[0]!.settings.width;
    expect(b.x - a.x).toBeCloseTo((300 / width) * 2, 2);
    expect(Math.abs(b.y - a.y)).toBeLessThan(0.01);
  });
});
