/**
 * Text: fonts, shaping and glyph outlines.
 *
 * ## The one rule this package exists to obey
 *
 * Shaping is **not** "one codepoint, one glyph". That assumption is wrong for most of
 * the world's scripts — Devanagari conjuncts merge consonants, Arabic joins letters
 * contextually, Hebrew reverses direction — and a renderer built on it produces text
 * that looks correct to someone who cannot read the script and is wrong to someone who
 * can. So the shaping here goes through HarfBuzz, the same engine browsers and every
 * serious typesetter use, rather than a hand-written advance-width table.
 *
 * ## Layering
 *
 * This is an **L0 foundation** package: no document types, no React, no device. It
 * takes bytes and strings in and returns glyph outlines and positions out. Everything
 * above it — the document schema, the evaluator, the renderer — depends downward on
 * this, never the reverse.
 *
 * ## Determinism
 *
 * HarfBuzz is deterministic for a given font and feature set, and the bundled fonts are
 * fixed files. Two runs of the same text with the same font produce byte-identical
 * outlines, which is what lets the golden tests compare triangles rather than
 * "approximately these pixels".
 */

export * from './font.js';
export * from './shape.js';
export * from './outline.js';
export * from './layout.js';
