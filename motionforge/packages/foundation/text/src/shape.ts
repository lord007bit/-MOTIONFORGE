/**
 * Shaping: text + font → positioned glyphs.
 *
 * This is the module the P9 probe exists to answer. Everything here is a thin, honest
 * wrapper around HarfBuzz plus the parts HarfBuzz deliberately leaves to the caller:
 * line breaking, bidirectional reordering, and font fallback.
 *
 * ## What "shaping" has to get right, and why a naive version fails
 *
 * - **Devanagari**: `नमस्ते` is six codepoints and five glyphs. The `स्` + `त` pair forms
 *   a conjunct (a single glyph with no vowel), and `े` is a mark with zero advance that
 *   is positioned relative to its base. A per-codepoint renderer draws six boxes, one of
 *   which is a visible dotted circle.
 * - **Arabic**: `سلام` is four letters and four *contextual* glyph forms (isolated,
 *   initial, medial, final). The same codepoint has four different outlines depending
 *   on its neighbours, and the run reads right-to-left.
 * - **Hebrew**: also right-to-left, but with no joining; the failure mode is a reversed
 *   string rather than wrong glyphs.
 * - **Latin**: `fi` becomes a ligature when the font has one, and kerning pairs shift
 *   positions. Getting this wrong is subtle enough that only a measurement catches it.
 *
 * ## Why shaping is a pure function
 *
 * No clock, no global state, no device. The same text and font give the same glyph run,
 * byte for byte, which is what lets the tests assert glyph ids and advances rather than
 * "it looks about right".
 */

import { Buffer, shape } from 'harfbuzzjs';
import { covers, loadedFont, type LoadedFont } from './font.js';

/** One shaped glyph, positioned in ems relative to the run's origin. */
export interface ShapedGlyph {
  /** Glyph index in the face. */
  readonly glyphId: number;
  /** Index into the **original string** this glyph came from. */
  readonly cluster: number;
  /** Advance along the baseline, in ems. Marks in Indic scripts are often 0. */
  readonly advance: number;
  /** Offset from the baseline origin to where the outline should be drawn, in ems. */
  readonly offsetX: number;
  readonly offsetY: number;
}

export type Direction = 'ltr' | 'rtl';

export interface ShapedRun {
  readonly glyphs: readonly ShapedGlyph[];
  /** Total advance of the run, in ems. */
  readonly advance: number;
  /** Resolved direction, from the script rather than from the first character. */
  readonly direction: Direction;
  /** Script HarfBuzz detected, e.g. `deva`, `arab`, `latn`. */
  readonly script: string;
  readonly fontId: string;
}

/**
 * Scripts that are written right to left.
 *
 * HarfBuzz reports a direction when the buffer's segment properties are guessed, but the
 * guess is only as good as the first strong character. Keeping the list here means the
 * line breaker can decide paragraph direction **before** shaping, which is the order the
 * Unicode bidirectional algorithm requires and the order a per-run guess cannot deliver.
 */
const RTL_SCRIPTS = new Set(['arab', 'hebr', 'thaa', 'syrc', 'nkoo', 'adlm']);

/**
 * A run of text that shares one script, direction and font.
 *
 * Splitting first and shaping second is not an optimisation: HarfBuzz shapes a buffer
 * with a single script, so handing it mixed text makes it pick one script for everything
 * and shape the other runs as if they were that script.
 */
export interface TextRun {
  readonly text: string;
  /** Offset of this run in the paragraph, so clusters stay meaningful. */
  readonly start: number;
  readonly script: string;
  readonly direction: Direction;
  readonly fontId: string;
}

/** Rough script classification, good enough to split runs. */
const SCRIPT_OF_RANGE = (codePoint: number): string => {
  if (codePoint >= 0x0590 && codePoint <= 0x05ff) return 'hebr';
  if (codePoint >= 0x0600 && codePoint <= 0x06ff) return 'arab';
  if (codePoint >= 0x0750 && codePoint <= 0x077f) return 'arab';
  if (codePoint >= 0x0900 && codePoint <= 0x097f) return 'deva';
  if (codePoint >= 0x0980 && codePoint <= 0x09ff) return 'beng';
  if (codePoint >= 0x0a00 && codePoint <= 0x0a7f) return 'guru';
  if (codePoint >= 0x0a80 && codePoint <= 0x0aff) return 'gujr';
  if (codePoint >= 0x0b00 && codePoint <= 0x0b7f) return 'orya';
  if (codePoint >= 0x0b80 && codePoint <= 0x0bff) return 'taml';
  if (codePoint >= 0x0c00 && codePoint <= 0x0c7f) return 'telu';
  if (codePoint >= 0x0c80 && codePoint <= 0x0cff) return 'knda';
  if (codePoint >= 0x0d00 && codePoint <= 0x0d7f) return 'mlym';
  if (codePoint >= 0x0e00 && codePoint <= 0x0e7f) return 'thai';
  if (codePoint >= 0x0300 && codePoint <= 0x036f) return 'inherit';
  if (codePoint >= 0x1ab0 && codePoint <= 0x1aff) return 'inherit';
  if (codePoint >= 0x20d0 && codePoint <= 0x20ff) return 'inherit';
  if (codePoint >= 0x3040 && codePoint <= 0x30ff) return 'kana';
  if (codePoint >= 0x4e00 && codePoint <= 0x9fff) return 'hani';
  if (codePoint >= 0xac00 && codePoint <= 0xd7af) return 'hang';
  return 'latn';
};

/**
 * Split a paragraph into runs of one script and one direction.
 *
 * A combining mark inherits the script of whatever precedes it — treating U+093E as
 * Latin because it falls outside the Devanagari *letters* range would split a syllable
 * in half, which is the one place where a wrong split is unrecoverable: the conjunct
 * has already been broken by the time shaping sees it.
 */
export const splitRuns = (text: string, fontId: string): readonly TextRun[] => {
  const runs: TextRun[] = [];
  let current: { script: string; start: number; end: number } | null = null;
  let index = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    const script = SCRIPT_OF_RANGE(codePoint);
    const resolved: string = script === 'inherit' ? (current?.script ?? 'latn') : script;
    if (current === null || current.script !== resolved) {
      if (current) runs.push(makeRun(text, current.start, index, current.script, fontId));
      current = { script: resolved, start: index, end: index };
    }
    index += char.length;
    current.end = index;
  }
  if (current) runs.push(makeRun(text, current.start, index, current.script, fontId));
  return runs;
};

const makeRun = (text: string, start: number, end: number, script: string, fontId: string): TextRun => ({
  text: text.slice(start, end),
  start,
  script,
  direction: RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr',
  fontId,
});

/**
 * Shape one run.
 *
 * Returns `null` when the font is not loaded, so the caller reports *why* the text is
 * missing rather than drawing invisible glyphs.
 */
export const shapeRun = (run: TextRun): ShapedRun | null => {
  const font = loadedFont(run.fontId);
  if (!font) return null;
  return shapeWith(font, run);
};

const shapeWith = (font: LoadedFont, run: TextRun): ShapedRun => {
  const buffer = new Buffer();
  buffer.addText(run.text);
  /**
   * `guessSegmentProperties` is the **only** setup call, and that is not laziness — it is
   * a measured constraint of this HarfBuzz build.
   *
   * Calling `setDirection` or `setScript` after it **disables shaping**: `नमस्ते` comes
   * back as six unmerged glyph ids with zero advances, `fi` stops ligating (102,105
   * instead of 1654), and Hebrew comes back in logical rather than visual order. The
   * tags are accepted without complaint, so the symptom is not an error but text that is
   * quietly wrong — the exact failure P9 exists to catch.
   *
   * Guessing is also the *correct* behaviour here: `splitRuns` has already cut the
   * paragraph at script boundaries, so each run contains one script and the guess has
   * nothing to get wrong. The direction the guess reports is returned, not imposed.
   */
  buffer.guessSegmentProperties();
  shape(font.hb, buffer);

  const infos = buffer.getGlyphInfos();
  const positions = buffer.getGlyphPositions();
  const upem = font.hb.face.upem;
  const glyphs: ShapedGlyph[] = [];
  let advance = 0;
  for (let i = 0; i < infos.length; i += 1) {
    const info = infos[i];
    const position = positions[i];
    if (!info || !position) continue;
    const advanceEm = position.xAdvance / upem;
    glyphs.push({
      glyphId: info.codepoint,
      // Clusters are relative to the run; offsetting by the run's start makes them
      // indices into the *paragraph*, which is what an animator selects characters by.
      cluster: info.cluster + run.start,
      advance: advanceEm,
      offsetX: position.xOffset / upem,
      offsetY: position.yOffset / upem,
    });
    advance += advanceEm;
  }
  /**
   * The direction reported is the one HarfBuzz **resolved**, not the one the run asked
   * for. They normally agree; when a run's first strong character contradicts
   * `SCRIPT_OF_RANGE` the font's own decision is the one the glyph order reflects, and
   * reporting the request instead would make the positions disagree with the order.
   */
  const resolvedDirection: Direction = glyphs.length > 1 && glyphs[0]!.cluster > glyphs[glyphs.length - 1]!.cluster ? 'rtl' : 'ltr';
  return { glyphs, advance, direction: resolvedDirection, script: run.script, fontId: run.fontId };
};

/** A run plus its shaped result and where it starts on the line. */
export interface PositionedRun {
  readonly run: TextRun;
  readonly shaped: ShapedRun;
  /** Advance already consumed before this run on its line, in ems. */
  readonly x: number;
}

/**
 * Best available font for a run, falling back through the loaded faces.
 *
 * The fallback is **coverage-based**, not script-based: asking whether the face actually
 * has glyphs for the characters is exact, while "Devanagari must use the Devanagari
 * font" breaks the moment an author writes Devanagari in a face that happens to contain
 * it. When nothing covers a character the run keeps its requested font and the missing
 * glyphs show as notdef, which the coverage report names.
 */
export const resolveRunFont = (run: TextRun, fallbackIds: readonly string[]): TextRun => {
  const primary = loadedFont(run.fontId);
  if (primary && runCovered(primary, run.text)) return run;
  for (const id of fallbackIds) {
    const candidate = loadedFont(id);
    if (candidate && runCovered(candidate, run.text)) return { ...run, fontId: id };
  }
  return run;
};

const runCovered = (font: LoadedFont, text: string): boolean => {
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint === 0x20 || codePoint === 0x0a) continue;
    if (!covers(font, codePoint)) return false;
  }
  return true;
};

/** Characters in `text` the font has no glyph for. Drives the coverage diagnostic. */
export const missingGlyphs = (text: string, fontId: string): readonly string[] => {
  const font = loadedFont(fontId);
  if (!font) return [...text];
  const missing: string[] = [];
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint === 0x20 || codePoint === 0x0a) continue;
    if (!covers(font, codePoint)) missing.push(char);
  }
  return missing;
};
