/**
 * Paragraph layout: shaped runs → positioned glyphs on wrapped, aligned lines.
 *
 * ## The order of operations matters
 *
 * Line breaking happens **after** shaping, on shaped clusters, not before on characters.
 * Breaking the string first and shaping each fragment would break a ligature or an
 * Arabic joining pair at every line boundary — the glyphs on either side of every wrap
 * would be wrong, and only a reader of that script would notice. Shaping first and
 * breaking at cluster boundaries is the order HarfBuzz's own examples use, and it is why
 * `shapeRun` returns clusters that index into the original string.
 *
 * ## Cluster granularity
 *
 * A "cluster" is the smallest unit that cannot be split: one Latin letter, but also one
 * whole conjunct in Devanagari and one joined letter in Arabic. Kinetic typography
 * animates clusters, not glyphs — animating glyphs would tear a conjunct apart, which is
 * the classic tool bug that makes Hindi titles look broken.
 */

import { loadedFont } from './font.js';
import { shapeRun, splitRuns, type ShapedGlyph, type ShapedRun, type TextRun } from './shape.js';

export type TextAlign = 'left' | 'center' | 'right';

export interface LayoutOptions {
  /** Point size in composition pixels. One em = this many pixels. */
  readonly fontSize: number;
  /** Wrap width in composition pixels; `null` wraps only at explicit newlines. */
  readonly maxWidth: number | null;
  readonly lineHeight: number;
  readonly align: TextAlign;
  readonly fontId: string;
  /** Font ids tried, in order, when the requested face has no glyph for a character. */
  readonly fallbackFontIds?: readonly string[];
  readonly letterSpacing?: number;
  readonly wordSpacing?: number;
}

/** One cluster — the animation unit — with everything needed to draw it. */
export interface PositionedCluster {
  /** Index into the original string. Stable across relayout, which tracks key off. */
  readonly index: number;
  readonly text: string;
  readonly line: number;
  /** Baseline origin of this cluster, in ems relative to the text block origin. */
  readonly x: number;
  readonly y: number;
  readonly advance: number;
  readonly fontId: string;
  readonly glyphs: readonly ShapedGlyph[];
}

export interface LaidOutLine {
  readonly index: number;
  readonly clusters: readonly PositionedCluster[];
  /** Line advance in ems, before alignment. */
  readonly advance: number;
}

export interface TextLayout {
  readonly lines: readonly LaidOutLine[];
  readonly clusters: readonly PositionedCluster[];
  /** Bounding box in ems, relative to the block origin. */
  readonly width: number;
  readonly height: number;
  /** Characters the font could not draw, for the coverage diagnostic. */
  readonly missing: readonly string[];
}

/**
 * Break a shaped run into lines at cluster boundaries.
 *
 * Greedy, at spaces and at explicit newlines. Greedy is the right choice here for the
 * same reason it is right for a text editor: the alternative needs hyphenation
 * dictionaries per language, and a wrong hyphen is worse than a long line.
 */
/**
 * Shape every run, then wrap.
 *
 * `maxWidth` is compared against the accumulated advance in ems converted to pixels, so
 * the caller's width is in the same units as everything else it owns.
 */
export const layoutText = (text: string, options: LayoutOptions): TextLayout => {
  const { fontSize, maxWidth, lineHeight, align, fontId } = options;
  const letterSpacing = options.letterSpacing ?? 0;
  const fallbacks = options.fallbackFontIds ?? [];

  const paragraphs = text.split('\n');
  const lines: PositionedCluster[][] = [];
  const missing = new Set<string>();

  for (const paragraph of paragraphs) {
    if (paragraph.length === 0) {
      lines.push([]);
      continue;
    }
    const runs = splitRuns(paragraph, fontId);
    const shaped = runs
      .map((run) => {
        const resolved = pickFont(run, fallbacks);
        const result = shapeRun(resolved);
        return result ? { run: resolved, shaped: result } : null;
      })
      .filter((entry): entry is { run: TextRun; shaped: ShapedRun } => entry !== null);

    const current: PositionedCluster[] = [];
    let lineAdvance = 0;
    const breakLine = (): void => {
      lines.push(current.splice(0, current.length));
      lineAdvance = 0;
    };

    for (const { run, shaped: runShaped } of shaped) {
      const byCluster = groupByCluster(runShaped.glyphs, run.text, run.start);
      for (const cluster of byCluster) {
        const advances = cluster.glyphs.reduce((sum, g) => sum + g.advance, 0);
        const width = advances * fontSize + (cluster.isSpace ? options.wordSpacing ?? 0 : 0) + letterSpacing;
        /**
         * Wrap **before** placing, and never on the first cluster of a line: a single
         * overlong word must produce an overflowing line rather than an infinite loop of
         * empty ones. That is the failure mode a naive greedy breaker has, and it hangs
         * the render rather than looking wrong.
         */
        if (maxWidth !== null && current.length > 0 && lineAdvance + width > maxWidth && cluster.isSpace) {
          breakLine();
          // A space that caused the break does not also start the next line.
          continue;
        }
        current.push({
          index: cluster.index,
          text: cluster.text,
          line: lines.length,
          x: lineAdvance / fontSize,
          y: 0,
          advance: advances + (letterSpacing / fontSize),
          fontId: run.fontId,
          glyphs: cluster.glyphs,
        });
        lineAdvance += width;
        if (!fontCoverage(run.fontId, cluster.text)) for (const ch of cluster.text) missing.add(ch);
      }
    }
    if (current.length > 0 || lines.length === 0) breakLine();
  }

  /**
   * Alignment and baseline placement.
   *
   * Done in a second pass because a line's width is not known until it is complete, and
   * centring each cluster as it is added would require knowing that width up front.
   */
  const ascent = fontAscent(fontId);
  const positionedLines: LaidOutLine[] = lines.map((clusters, index) => {
    const advance = clusters.reduce((sum, c) => sum + c.advance, 0);
    const slack = maxWidth === null ? 0 : Math.max(0, maxWidth / fontSize - advance);
    const shift = align === 'center' ? slack / 2 : align === 'right' ? slack : 0;
    const baseline = ascent + index * lineHeight;
    const shifted = clusters.map((c) => ({ ...c, x: c.x + shift, y: baseline, line: index }));
    return { index, clusters: shifted, advance };
  });

  const allClusters = positionedLines.flatMap((line) => line.clusters);
  const width = positionedLines.reduce((max, line) => Math.max(max, line.advance), 0);
  return {
    lines: positionedLines,
    clusters: allClusters,
    width: maxWidth === null ? width : Math.max(width, 0),
    height: positionedLines.length === 0 ? 0 : ascent + (positionedLines.length - 1) * lineHeight - fontDescent(fontId),
    missing: [...missing],
  };
};

interface ClusterGroup {
  readonly index: number;
  readonly text: string;
  readonly glyphs: ShapedGlyph[];
  readonly isSpace: boolean;
}

/**
 * Group a run's glyphs by cluster.
 *
 * A cluster may own several glyphs (a base plus marks) and, in a few fonts, one glyph may
 * span several codepoints (a ligature) — so this cannot be a 1:1 mapping in either
 * direction. Walking the shaped output in order and cutting when the cluster changes keeps
 * the *font's* idea of atomicity, which is the only correct one.
 */
const groupByCluster = (glyphs: readonly ShapedGlyph[], text: string, runStart: number): readonly ClusterGroup[] => {
  const groups: ClusterGroup[] = [];
  let current: ShapedGlyph[] = [];
  let currentIndex = -1;
  const flush = (): void => {
    if (current.length === 0) return;
    const localStart = currentIndex - runStart;
    const nextGlyph = groups.length;
    void nextGlyph;
    groups.push({
      index: currentIndex,
      text: text.slice(localStart, localStart + spanOf(text, localStart, glyphs, currentIndex)),
      glyphs: current,
      isSpace: /\s/.test(text.charAt(localStart)),
    });
    current = [];
  };
  for (const glyph of glyphs) {
    if (glyph.cluster !== currentIndex) {
      flush();
      currentIndex = glyph.cluster;
    }
    current.push(glyph);
  }
  flush();
  return groups;
};

/**
 * How many characters a cluster spans.
 *
 * Derived from the distance to the *next* cluster rather than from the glyph count: a
 * Devanagari cluster is several codepoints and one glyph, a ligature is several codepoints
 * and one glyph, and an Indic mark is one codepoint and one glyph with zero advance. The
 * next cluster's index is the only thing that is true in all three cases.
 */
const spanOf = (text: string, localStart: number, glyphs: readonly ShapedGlyph[], clusterIndex: number): number => {
  const next = glyphs.map((g) => g.cluster).filter((c) => c > clusterIndex).sort((a, b) => a - b)[0];
  if (next === undefined) return Math.max(1, text.length - localStart);
  return Math.max(1, next - clusterIndex);
};

/**
 * Choose the face for a run.
 *
 * Two criteria, in this order, and the order is the whole point:
 *
 * 1. **Script match** — `scripts` lists the scripts the face is *designed* for.
 * 2. **Coverage** — the face has glyphs for every character.
 *
 * Checking coverage first looked obviously right and was wrong: Noto Sans carries a
 * fallback Devanagari range, so `noto-sans` covered `नमस्ते` and won, shaping it into four
 * clusters instead of three with no conjunct — text that renders and is not Devanagari.
 * A face that lists the script is the face the shaper should be given.
 */
const pickFont = (run: TextRun, fallbackIds: readonly string[]): TextRun => {
  const candidates = [run.fontId, ...fallbackIds];
  for (const id of candidates) {
    const font = loadedFont(id);
    if (font && font.scripts.includes(run.script) && fontCoverage(id, run.text)) return { ...run, fontId: id };
  }
  for (const id of candidates) {
    if (loadedFont(id) && fontCoverage(id, run.text)) return { ...run, fontId: id };
  }
  return run;
};

const fontCoverage = (fontId: string, text: string): boolean => {
  const font = loadedFont(fontId);
  if (!font) return false;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint === 0x20 || codePoint === 0x0a) continue;
    if (font.glyphFor(codePoint) === 0) return false;
  }
  return true;
};

/**
 * Ascent/descent of the block's first available face.
 *
 * A single face's metrics govern the block even when fallback fonts are mixed in, which
 * is what keeps a line of Devanagari inside a Latin paragraph from shifting that line's
 * baseline. Mixed-metrics lines are a genuine typographic choice; the simple one is the
 * right default.
 */
const fontAscent = (fontId: string): number => loadedFont(fontId)?.ascender ?? 0.8;
const fontDescent = (fontId: string): number => Math.abs(loadedFont(fontId)?.descender ?? 0.2);
