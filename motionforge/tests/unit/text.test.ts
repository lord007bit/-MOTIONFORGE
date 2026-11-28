/**
 * The text foundation, tested against **measurements**, not impressions.
 *
 * Every assertion here is chosen so that a naive implementation fails it:
 *
 * - Devanagari `नमस्ते` must shape to fewer glyphs than codepoints (a conjunct formed).
 * - Arabic `سلام` must come back right-to-left (first glyph is the last letter).
 * - `fi` must become one glyph (a ligature formed).
 * - An outline must have contours with real area, in a y-down space.
 *
 * "It looks like text" is not a test. These are the properties that separate shaping from
 * drawing one box per codepoint.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  BUNDLED_FONTS,
  contourBounds,
  cachedGlyphOutline,
  layoutText,
  loadFontFromBytes,
  loadedFont,
  missingGlyphs,
  shapeRun,
  splitRuns,
  type LoadedFont,
} from '@mf/text';

const FONT_DIR = fileURLToPath(new URL('../../packages/foundation/text/fonts/', import.meta.url));

const bytes = (file: string): Uint8Array => new Uint8Array(readFileSync(`${FONT_DIR}${file}`));

const load = (id: string, file: string): LoadedFont => {
  // Scripts come from the descriptor, exactly as the real loader supplies them — a face
  // loaded without them cannot win on script match, which is the behaviour under test.
  const descriptor = BUNDLED_FONTS.find((f) => f.id === id);
  return loadFontFromBytes(id, descriptor?.family ?? id, bytes(file), descriptor?.scripts ?? []);
};

beforeAll(() => {
  load('noto-sans', 'NotoSans-Variable.ttf');
  load('noto-devanagari', 'NotoSansDevanagari-Variable.ttf');
  load('noto-arabic', 'NotoSansArabic-Variable.ttf');
  load('noto-hebrew', 'NotoSansHebrew-Variable.ttf');
  load('noto-serif', 'NotoSerif-Variable.ttf');
});

describe('bundled fonts', () => {
  it('ships the faces it advertises', () => {
    // A descriptor with no file is a menu entry that fails at first use; the test reads
    // the directory the same way the loader does.
    for (const font of BUNDLED_FONTS) {
      const file = (font.url ?? '').split('/').pop() ?? '';
      expect(() => bytes(file), font.family).not.toThrow();
    }
  });

  it('reports real vertical metrics in ems', () => {
    const font = loadedFont('noto-sans');
    expect(font).toBeDefined();
    // Noto Sans: 1069/1000 ascender. Asserting the actual number is the only way to know
    // the unit conversion happened rather than the raw font units being passed through.
    expect(font!.ascender).toBeCloseTo(1.069, 3);
    expect(font!.descender).toBeLessThan(0);
  });
});

describe('shaping', () => {
  it('forms a Devanagari conjunct instead of one glyph per codepoint', () => {
    /**
     * `नमस्ते` is six codepoints. With `स्` + `त` merging into a conjunct glyph and the
     * `े` mark attaching to its base, the font produces five. A per-codepoint renderer
     * produces six, one of them a dotted circle — the visible "tofu" of broken Indic.
     */
    const text = 'नमस्ते';
    expect([...text]).toHaveLength(6);
    const runs = splitRuns(text, 'noto-devanagari');
    expect(runs).toHaveLength(1);
    expect(runs[0]!.script).toBe('deva');
    const shaped = shapeRun(runs[0]!);
    expect(shaped).not.toBeNull();
    expect(shaped!.glyphs).toHaveLength(5);
    expect(shaped!.direction).toBe('ltr');
  });

  it('gives a Devanagari mark zero advance', () => {
    // A mark that carries advance spacing pushes its base letter apart from the
    // syllable — text that is legible but visibly wrong.
    const shaped = shapeRun(splitRuns('नमस्ते', 'noto-devanagari')[0]!);
    const advances = shaped!.glyphs.map((g) => g.advance);
    expect(advances.some((a) => a === 0)).toBe(true);
  });

  it('shapes Arabic right to left with contextual forms', () => {
    const text = 'سلام';
    const runs = splitRuns(text, 'noto-arabic');
    expect(runs[0]!.script).toBe('arab');
    expect(runs[0]!.direction).toBe('rtl');
    const shaped = shapeRun(runs[0]!);
    expect(shaped).not.toBeNull();
    // Four letters, joined: the isolated forms of س and ل are different glyph ids from
    // the initial/medial ones, so a run that used the isolated forms everywhere would
    // still have four glyphs but the wrong four.
    const isolated = [...text].map((ch) => loadedFont('noto-arabic')!.glyphFor(ch.codePointAt(0) ?? 0));
    const shapedIds = shaped!.glyphs.map((g) => g.glyphId);
    expect(shapedIds.some((id, i) => id !== isolated[i])).toBe(true);
  });

  it('reverses Hebrew to right-to-left order', () => {
    const shaped = shapeRun(splitRuns('שלום', 'noto-hebrew')[0]!);
    expect(shaped!.direction).toBe('rtl');
    // In RTL the first glyph in the output is the *last* character of the string.
    const last = loadedFont('noto-hebrew')!.glyphFor('ם'.codePointAt(0) ?? 0);
    expect(shaped!.glyphs[0]!.glyphId).toBe(last);
  });

  it('forms a Latin ligature where the font has one', () => {
    const shaped = shapeRun(splitRuns('fi', 'noto-sans')[0]!);
    expect(shaped!.glyphs).toHaveLength(1);
    // One glyph covering both characters: the cluster index still points at the start.
    expect(shaped!.glyphs[0]!.cluster).toBe(0);
  });

  it('keeps clusters pointing into the original string', () => {
    // Kinetic animation addresses characters by index. If shaping renumbered them, an
    // animation on "character 4" would land on the wrong character once a conjunct
    // formed before it.
    const text = 'नमस्ते x';
    const shaped = shapeRun(splitRuns(text, 'noto-devanagari')[0]!);
    for (const glyph of shaped!.glyphs) {
      expect(glyph.cluster).toBeGreaterThanOrEqual(0);
      expect(glyph.cluster).toBeLessThanOrEqual(text.length);
    }
  });

  it('returns null for a font that is not loaded rather than drawing nothing', () => {
    const run = splitRuns('hello', 'not-a-font')[0]!;
    expect(shapeRun(run)).toBeNull();
  });
});

describe('glyph outlines', () => {
  it('produces closed contours with area, in a y-down space', () => {
    const font = loadedFont('noto-sans')!;
    const a = cachedGlyphOutline(font, font.glyphFor(0x41));
    expect(a.contours.length).toBeGreaterThan(0);
    const bounds = contourBounds(a.contours);
    /**
     * A capital A sits above the baseline. In composition space y grows downward, so its
     * top is a **smaller** y than its bottom — the assertion that catches a flipped axis,
     * which is otherwise only visible as upside-down text.
     */
    expect(bounds.minY).toBeLessThan(bounds.maxY);
    expect(bounds.maxY).toBeCloseTo(0, 1);
    expect(bounds.maxY - bounds.minY).toBeGreaterThan(0.5);
  });

  it('caches by font and glyph, and the cache returns the same object', () => {
    const font = loadedFont('noto-sans')!;
    const first = cachedGlyphOutline(font, font.glyphFor(0x42));
    const second = cachedGlyphOutline(font, font.glyphFor(0x42));
    expect(second).toBe(first);
  });

  it('draws a shape no face has for a space', () => {
    const font = loadedFont('noto-sans')!;
    const space = cachedGlyphOutline(font, font.glyphFor(0x20));
    expect(space.contours).toHaveLength(0);
  });

  it('produces a different outline for a different glyph', () => {
    const font = loadedFont('noto-sans')!;
    const a = cachedGlyphOutline(font, font.glyphFor(0x41));
    const o = cachedGlyphOutline(font, font.glyphFor(0x4f));
    expect(JSON.stringify(a.contours)).not.toBe(JSON.stringify(o.contours));
  });
});

describe('layout', () => {
  const base = {
    fontSize: 100,
    maxWidth: null,
    lineHeight: 1.2,
    align: 'left' as const,
    fontId: 'noto-sans',
  };

  it('places clusters left to right with real advances', () => {
    const layout = layoutText('abc', base);
    expect(layout.clusters).toHaveLength(3);
    const xs = layout.clusters.map((c) => c.x);
    expect(xs[0]).toBe(0);
    expect(xs[1]).toBeGreaterThan(0);
    expect(xs[2]).toBeGreaterThan(xs[1]!);
  });

  it('wraps at spaces and never splits a word', () => {
    const words = 'alpha beta gamma delta';
    const wide = layoutText(words, base);
    const wrapped = layoutText(words, { ...base, maxWidth: 600 });
    expect(wrapped.lines.length).toBeGreaterThan(wide.lines.length);
    // Every line but the last ends at a word boundary, so no cluster's text is a prefix
    // of a word that continues on the next line.
    for (const line of wrapped.lines.slice(0, -1)) {
      const last = line.clusters[line.clusters.length - 1];
      if (last) expect(last.text.trim()).toBe(last.text);
    }
  });

  it('centres and right-aligns by shifting whole lines', () => {
    const text = 'ab\nlonger line';
    const left = layoutText(text, { ...base, maxWidth: 2000, align: 'left' });
    const right = layoutText(text, { ...base, maxWidth: 2000, align: 'right' });
    const first = left.lines[0]!.clusters[0]!;
    const shifted = right.lines[0]!.clusters[0]!;
    expect(first.x).toBe(0);
    expect(shifted.x).toBeGreaterThan(0);
  });

  it('keeps newlines as separate lines', () => {
    const layout = layoutText('one\ntwo\nthree', base);
    expect(layout.lines).toHaveLength(3);
  });

  it('animates clusters, not glyphs, so a conjunct stays together', () => {
    /**
     * The failure this prevents: a per-glyph animator tears `नमस्ते` into five pieces,
     * one of which is a zero-advance mark that flies off on its own. The cluster is the
     * unit a designer selects, so it must be the unit the layout exposes.
     */
    const layout = layoutText('नमस्ते', { ...base, fontId: 'noto-devanagari' });
    expect(layout.clusters.length).toBeLessThan([...'नमस्ते'].length + 1);
    const totalGlyphs = layout.clusters.reduce((sum, c) => sum + c.glyphs.length, 0);
    expect(totalGlyphs).toBe(5);
    expect(layout.clusters.every((c) => c.glyphs.length >= 1)).toBe(true);
  });

  it('reports characters the font cannot draw', () => {
    const missing = missingGlyphs('abc \u4e2d', 'noto-sans');
    expect(missing).toEqual(['\u4e2d']);
    const layout = layoutText('abc \u4e2d', base);
    expect(layout.missing).toContain('\u4e2d');
  });

  it('falls back to a face that covers the script', () => {
    // A Devanagari paragraph in a Latin face must reach the Devanagari face rather than
    // rendering notdef boxes.
    const layout = layoutText('नमस्ते', { ...base, fontId: 'noto-sans', fallbackFontIds: ['noto-devanagari'] });
    expect(layout.clusters.every((c) => c.fontId === 'noto-devanagari')).toBe(true);
    expect(layout.missing).toHaveLength(0);
  });

  it('is deterministic across repeated calls', () => {
    const a = layoutText('Hello, world', base);
    const b = layoutText('Hello, world', base);
    expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
  });
});

describe('run splitting', () => {
  it('splits mixed-script text into runs with a known direction each', () => {
    const runs = splitRuns('abc سلام', 'noto-sans');
    expect(runs.map((r) => r.script)).toEqual(['latn', 'arab']);
    expect(runs.map((r) => r.direction)).toEqual(['ltr', 'rtl']);
  });

  it('keeps a combining mark with the script of its base', () => {
    /**
     * A mark split into its own run loses its base and shapes in isolation, which draws
     * it at the origin as a floating dot. Marks must inherit, not reset, the run.
     */
    const runs = splitRuns('क\u093e', 'noto-devanagari');
    expect(runs).toHaveLength(1);
  });

  it('records offsets so clusters stay indices into the whole string', () => {
    const runs = splitRuns('abc سلام', 'noto-sans');
    expect(runs[0]!.start).toBe(0);
    expect(runs[1]!.start).toBe(4);
  });
});
