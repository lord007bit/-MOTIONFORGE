/**
 * Font loading, caching and the bundled library.
 *
 * A `LoadedFont` wraps a HarfBuzz face with the metrics layout needs. Everything is
 * created lazily and memoised by id, because parsing a 2 MB TrueType file costs
 * milliseconds and a preview asks for the same font on every frame.
 *
 * ## Why fonts are addressed by id, never by object
 *
 * The document stores a **string** (`fontId`). That keeps a project file portable and
 * makes "this project uses a font you do not have" a state the UI can name, rather than
 * a crash inside a parser. Resolving id → bytes is this module's job.
 */

import { Blob, Face, Font } from 'harfbuzzjs';

/**
 * Script identifiers are **ISO 15924 codes** (`latn`, `deva`, `arab`, `hebr`) everywhere.
 *
 * One vocabulary, deliberately: `splitRuns` derives codes from Unicode ranges and a
 * descriptor written with the script's English name ("devanagari") silently never
 * matches, so the script-match rule falls through to plain coverage and picks the wrong
 * face — with no error, because both strings are valid.
 */

/** Where a font's bytes came from, which is what decides whether it can be trusted. */
export type FontOrigin = 'bundled' | 'system' | 'imported';

export interface FontDescriptor {
  readonly id: string;
  /** Family name for the UI, e.g. "Noto Sans". */
  readonly family: string;
  /** Scripts this face is expected to cover; used for the coverage classification. */
  readonly scripts: readonly string[];
  readonly origin: FontOrigin;
  /** Only bundled fonts have a build-time URL; imported ones live in the asset store. */
  readonly url?: string;
}

/**
 * The fonts shipped with the build.
 *
 * Six faces, not sixty. The set is chosen to answer the shaping question rather than to
 * look complete: Latin (sans, serif, mono) proves the ordinary path, and Devanagari,
 * Arabic and Hebrew are the three script families where a naive per-codepoint renderer
 * is *visibly* wrong — conjuncts, contextual joining and bidirectional order
 * respectively. CJK is deliberately absent: it is a coverage problem, not a shaping
 * problem, and 17 MB of glyphs does not belong in a repository to prove something
 * HarfBuzz already does.
 */
export const BUNDLED_FONTS: readonly FontDescriptor[] = Object.freeze([
  { id: 'noto-sans', family: 'Noto Sans', scripts: ['latn', 'grek', 'cyrl'], origin: 'bundled', url: 'noto/NotoSans-Variable.ttf' },
  { id: 'noto-serif', family: 'Noto Serif', scripts: ['latn', 'grek', 'cyrl'], origin: 'bundled', url: 'noto/NotoSerif-Variable.ttf' },
  { id: 'noto-mono', family: 'Noto Sans Mono', scripts: ['latn'], origin: 'bundled', url: 'noto/NotoSansMono-Variable.ttf' },
  { id: 'noto-devanagari', family: 'Noto Sans Devanagari', scripts: ['deva'], origin: 'bundled', url: 'noto/NotoSansDevanagari-Variable.ttf' },
  { id: 'noto-arabic', family: 'Noto Sans Arabic', scripts: ['arab'], origin: 'bundled', url: 'noto/NotoSansArabic-Variable.ttf' },
  { id: 'noto-hebrew', family: 'Noto Sans Hebrew', scripts: ['hebr'], origin: 'bundled', url: 'noto/NotoSansHebrew-Variable.ttf' },
]);

export const defaultFontId = 'noto-sans';

/**
 * A face plus the metrics layout needs, all in **em** units.
 *
 * Everything downstream works in ems and multiplies by the point size once. Storing
 * font units instead would mean every consumer re-derives the division and one of them
 * would forget — the classic cause of text that is 2048× too large.
 */
export interface LoadedFont {
  readonly id: string;
  readonly family: string;
  readonly hb: Font;
  /**
   * Scripts this face is designed for.
   *
   * Coverage is not enough to pick a face: Noto Sans contains a *fallback* Devanagari
   * range copied from another design, so it reports "has glyphs for क" while shaping
   * `नमस्ते` into the wrong glyph count, with no conjunct. Preferring a face whose
   * `scripts` includes the run's script, and falling back to bare coverage only when no
   * such face exists, is what makes the choice match the typographer's intent rather
   * than the cmap's contents.
   */
  readonly scripts: readonly string[];
  /** Distance above the baseline, in ems. */
  readonly ascender: number;
  /** Distance below the baseline, in ems, as a negative number. */
  readonly descender: number;
  readonly lineGap: number;
  /** Glyph index for a codepoint, or 0 when the face has no glyph for it. */
  glyphFor(codePoint: number): number;
}

/** Raw bytes for a font id, fetched or supplied by the caller. */
export type FontBytes = (descriptor: FontDescriptor) => Promise<Uint8Array | null>;

const cache = new Map<string, LoadedFont>();
const descriptors = new Map<string, FontDescriptor>(BUNDLED_FONTS.map((f) => [f.id, f]));

/** Register a font that is not in the build — a system face or a user import. */
export const registerFont = (descriptor: FontDescriptor): void => {
  descriptors.set(descriptor.id, descriptor);
};

export const fontDescriptor = (id: string): FontDescriptor | undefined => descriptors.get(id);

export const listFonts = (): readonly FontDescriptor[] => [...descriptors.values()];

/**
 * Is this face's glyph table the one that covers `codePoint`?
 *
 * Used by the fallback chain. Asking HarfBuzz is exact — the alternative, a hand-written
 * Unicode range table per font, is wrong for every font it was not written for.
 */
export const covers = (font: LoadedFont, codePoint: number): boolean => font.glyphFor(codePoint) !== 0;

/**
 * Build a `LoadedFont` from bytes.
 *
 * Exported so tests can build a face from a fixture without a fetch, and so the worker
 * can load bytes it already owns.
 */
export const loadFontFromBytes = (id: string, family: string, bytes: Uint8Array, scripts: readonly string[] = []): LoadedFont => {
  const face = new Face(new Blob(bytes));
  const hb = new Font(face);
  /**
   * Scale to the em.
   *
   * HarfBuzz works in font units (2048 or 1000 per em, varying by face). Normalising
   * here means `shapeGlyphs` returns advances in ems for every font, so a size change
   * is one multiplication wherever it happens rather than a scale correction that has
   * to be remembered per font.
   */
  const upem = face.upem;
  hb.setScale(upem, upem);
  const extents = hb.hExtents();
  const loaded: LoadedFont = {
    id,
    family,
    hb,
    scripts: descriptorScripts(id, scripts),
    ascender: extents.ascender / upem,
    descender: extents.descender / upem,
    lineGap: extents.lineGap / upem,
    // `nominalGlyph` returns `undefined` for a codepoint the face has no glyph for.
    // Mapping that to 0 — notdef — keeps the call site free of a second null check and
    // makes `covers` a plain comparison.
    glyphFor: (codePoint: number): number => hb.nominalGlyph(codePoint) ?? 0,
  };
  cache.set(id, loaded);
  return loaded;
};

/**
 * Resolve a font id, loading it once.
 *
 * Returns `null` rather than throwing when the bytes are unavailable: a missing font is
 * an authoring state ("import the file"), not an exception, and every caller here has a
 * better thing to do than crash — the evaluator reports it on the layer.
 */
/** Scripts for a loaded face: explicit, else the descriptor's, else empty (any). */
const descriptorScripts = (id: string, explicit: readonly string[]): readonly string[] =>
  explicit.length > 0 ? explicit : (descriptors.get(id)?.scripts ?? []);

export const resolveFont = async (id: string, bytes: FontBytes): Promise<LoadedFont | null> => {
  const cached = cache.get(id);
  if (cached) return cached;
  const descriptor = descriptors.get(id);
  if (!descriptor) return null;
  const data = await bytes(descriptor);
  if (!data) return null;
  return loadFontFromBytes(descriptor.id, descriptor.family, data, descriptor.scripts);
};

/** Synchronous lookup for a font already resolved in this session. */
export const loadedFont = (id: string): LoadedFont | undefined => cache.get(id);

/** Forget every face. Tests use this; the app never has a reason to. */
export const clearFontCache = (): void => {
  cache.clear();
  for (const descriptor of BUNDLED_FONTS) descriptors.set(descriptor.id, descriptor);
};
