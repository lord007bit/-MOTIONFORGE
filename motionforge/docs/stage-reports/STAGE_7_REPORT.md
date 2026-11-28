> Historical snapshot; not current release acceptance. See [current Stage 12 status](../stage12/STAGE12_IMPLEMENTATION_REPORT.md).

# Stage 7 — Kinetic typography and text shaping

> **Retrospective note (added 2026-11-02, Correction Stage 2).** This report was written before
> the acceptance rubric was applied to any stage. Its status line means "the stage's own gate
> checklist had a passing test for each item", not "the feature is user-visible and correct" —
> those turned out to be different claims. Holds, with one partial: nothing verifies what the graph produced against what the layer shows.
>
> See `docs/STAGE_REPORTS_RETROSPECTIVE.md` for what this stage scores with the rubric applied,
> and `docs/audit/ACCEPTANCE_SCORECARD.md` for the procedure. **The report body below is
> unedited**: a stage report is a record of what was believed at the time.


**Status: complete and verified.**
Gate: `tsc` 0 errors · **832/832** unit+integration · **72/72** e2e · **35/35** GPU ·
`lint:layers` clean (171 modules / 292 dependencies) · build 498.40 kB / 158.84 kB gzip
app + 7.24 MB of font assets + 444 kB HarfBuzz WASM · P9 **12/12** measurements green.

Scope was fixed before the work began and is not re-opened: a **text layer** the author can
type into, style and animate; **real HarfBuzz shaping**; glyphs through the **existing
render path**; and **three font sources** — bundled, installed, imported.

---

## 1. What a user can now do

| | Where | Verified by |
|---|---|---|
| Create a text layer and type into it | Inspector → *Add a text layer*, then the content field | `text-layer.spec.ts` |
| Set family, size, leading, tracking, word space, alignment and colour | Inspector → Type | `text-layer.spec.ts` "every style control writes the document" |
| Pick a **bundled** face | Font menu → *Bundled* (six faces) | `text-layer.spec.ts`, `03`/`04`/`05` evidence |
| Pick a face **installed on this machine** | Font menu → *Use installed fonts* | §6 limitation; control is capability-detected and explains itself |
| **Import a font file**; it is stored with the project and survives reload | Font menu → *Import font file…* | `text-layer.spec.ts` "imports a font file from disk"; evidence `08` |
| Animate per character, word or line | Inspector → Per-character animation | `text-layer.spec.ts`, `07` evidence |
| Move, scale and rotate the whole block with the existing keyframe system | Viewport gizmo / Inspector transform | unchanged Stage 3–4 paths; text is a normal layer |
| See *why* a text layer draws nothing | Inspector warning + layer skip reason | `text-layer.spec.ts` "a missing font is named" |

Evidence: `docs/evidence/stage7/` — nine screenshots from a production build by
`tools/capture-stage7-evidence.mjs`, each after real user actions and each self-checking
(the script throws if the typed string is not in the document, if the imported face did not
become the layer's font, or if a missing font is not named). `p9-output.txt` holds the raw
P9 tables.

---

## 2. Architecture

```
@mf/text (L0)    font.ts · faces, caches, coverage
                 shape.ts · splitRuns → HarfBuzz → clusters
                 outline.ts · glyph → flattened contours (cached)
                 layout.ts · wrapping, alignment, spacing

@mf/doc          TextContent, KineticSettings, TEXT_LIMITS, validateTextContent

@mf/eval         buildTextNode: layout every frame → TextNode in the IR
                 kinetic.ts: pure frame → per-cluster transform

@mf/render       compile.ts: one draw per cluster
                 tessellate.ts: contours → non-zero-winding triangles

app              fonts/registry.ts · the three sources
                 app/useFontLibrary.ts · React binding + the unavailable map
                 features/workspace/TextPanel.tsx · authoring
```

Two seams carry the weight:

- **Text is a `SceneNode`, not a new renderer.** `TextNode` sits beside `SolidNode` and
  `ImageNode` in the same IR, so a text layer gets transform, opacity, masks, effects and
  blend from code that already did those things. No pass kind was added.
- **The atlas is absent by design.** The IR carries **polygons**, so the renderer needs no
  texture handle and no second resource lifetime to manage. P9 §2 measures what a raster
  atlas *would* cost, and the answer (§4) is that it is small enough to add later without
  re-deciding anything.

---

## 3. Bugs this stage found and fixed

Each was invisible to the tests that existed before it. Two were found by looking at a
screenshot; two by running suites the earlier work never touched.

1. **Every text layer hit `UNSUPPORTED_NODE`.** `compileLeaf` handled text from the start,
   but the *root router* above it still listed only the three pre-Stage-7 kinds, so the
   viewport drew nothing and reported "Node kind "text" is not supported by this compiler"
   in small type under the canvas. Every unit test passed, because they render through
   `@mf/render-ref` — a **different compiler**. Fixed by adding the kind, and locked with a
   test that compiles a text node and asserts draws arrive with no `UNSUPPORTED_NODE`.
   *Recorded as a rule: a new `SceneNode` kind needs a grep for kind lists in `compile.ts`,
   not just a branch inside `compileLeaf`.*

2. **Glyphs were mirrored about the baseline.** `@mf/text` emits outlines in a y-**down**
   space (capital T: baseline `y = 0`, cap height `y = −0.71`), and cluster origins arrive
   y-down too. The evaluator negated the point's `y`, flipping every glyph upside down
   while leaving the layout in place — text at exactly the right position, rendered as
   mirrored nonsense. One sign. A screenshot caught it; the new orientation test
   (`emits glyphs upright, not mirrored about the baseline`) pins it by comparing the
   ink-width profile of a "T".

3. **A fan per contour filled every counter.** The first triangulation emitted a triangle
   fan per contour, which cuts straight across the hole in "o" and the two in "B", so
   letters rendered as blobs. Correct output needs the **non-zero winding rule** the
   reference compositor uses. `tessellate.ts` now extracts fill spans per scanline and emits
   one quad per run — exact vertical edges, half-pixel horizontal quantisation, no stencil
   attachment and no new pass kind.

4. **`npm run dev` was broken by adding HarfBuzz.** Two independent causes, both found only
   because the GPU fixture suite runs a dev server: (a) `harfbuzzjs` uses top-level await
   and the dev/optimiser target defaulted to es2020 while `build.target` was es2022; (b)
   the dependency optimiser relocated the module, so its `new URL('harfbuzz.wasm',
   import.meta.url)` fetched `index.html` and the browser tried to compile `<!do` as
   WebAssembly. Both fixed in `vite.config.ts` with the reasons written down.

5. **The notice toast covered the inspector indefinitely.** The "New project created" card
   parked over the bottom-right for the life of the session, sealing the text panel's type
   controls. Notices now auto-dismiss after 5 s, **errors do not**, and the container is
   `pointer-events: none` with only the dismiss button interactive — so even while visible
   it cannot swallow a click.

6. **The inspector's third panel was unreachable.** The right dock was `flex: 1 1 auto` with
   `min-height: 0` and `overflow: hidden`, so adding a third section meant each panel was
   squeezed to a fraction of the column and their contents drew on top of each other — a
   click on an effect control landed on a paragraph from the text panel. The dock now
   scrolls with natural-height children.

7. **A test used `text` as its stand-in for "unknown node kind".** It failed the moment text
   became supported, which is the correct outcome: the fixture had silently become a known
   kind. Repointed at a kind no stage plans to add.

---

## 4. P9 measurements

Raw output: `docs/evidence/stage7/p9-output.txt`. Harness: `tests/evidence/p9-shaping.test.ts`,
run with `npm run evidence:p9`. It measures the **real** stack — real HarfBuzz WASM, the real
bundled font files, the real evaluator — not a stand-in.

### 4.1 Shaping correctness

| Claim | Measurement |
|---|---|
| `fi` ligates | `"fi"` → glyph **1654**, identical to precomposed U+FB01 |
| `ffi`/`ff` ligate | `"office"` → 6 letters, **4 glyphs** (82, 1656, 70, 72) |
| Devanagari conjuncts | `क्ष` (KA+VIRAMA+SSA, 3 codepoints) → **1 glyph** |
| Devanagari clusters | `नमस्ते` 6 codepoints → **4 clusters**, 5 glyphs |
| Arabic joining | `ببب` → base glyphs **15, 16, 19** — initial, medial, final of one letter |
| Arabic isolation | `ب` alone → glyph **14**, distinct from all three joined forms |
| Arabic non-joining | `د` keeps one form in `دد` (right-joining letter) |
| Hebrew direction | `שלום` → visual order `ם@0.00 ו@0.67 ל@0.92 ש@1.41`, source indices `[3,2,1,0]` |
| Kerning | `AV` = 1.199 em vs 1.239 em for `A` + `V` alone (**4 px** tighter at 100 px) |

The Arabic row is the argument for the whole stage: three identical characters, three
different glyphs, chosen by context. No codepoint-table renderer produces that.

### 4.2 Memory — outlines and the atlas that is not there

| Script | chars | clusters | glyphs | distinct | contour points | IR bytes |
|---|---|---|---|---|---|---|
| Latin (printable ASCII) | 95 | 95 | 95 | 95 | 12 609 | 99 KB |
| Latin-1 supplement | 96 | 96 | 96 | 96 | 27 562 | 216 KB |
| Devanagari | 53 | 43 | 55 | 52 | 13 634 | 107 KB |
| Arabic | 28 | 28 | 43 | 25 | 11 025 | 86 KB |
| Hebrew | 22 | 22 | 22 | 22 | 2 386 | 19 KB |

A raster atlas over the full Latin printable set, measured from real ink boxes plus 2 px
padding and a 1.75 × sheared-shelf packing factor:

| Size | glyphs | packed | retained (2×) | texture |
|---|---|---|---|---|
| 64 px | 95 | 243 KiB | 487 KiB | **1024×1024 R8 = 1 MiB** |
| 96 px | 95 | 506 KiB | 1013 KiB | **1024×1024 R8 = 1 MiB** |

So a texture atlas for this library is a one-megabyte resource. That is the number that
matters for the ledger: the IR's polygon representation was not chosen to dodge a large
cost, it was chosen because it needs no second resource lifetime — and the alternative would
have been cheap.

### 4.3 Re-shape throughput

Full document → IR evaluation, warm outline cache (the steady state a scrub runs in):

| Case | frames | ms/frame | headroom at 60 fps |
|---|---|---|---|
| headline, 18 chars | 300 | **0.288** | 57.9 × |
| paragraph, 152 chars | 120 | **4.654** | 3.6 × |

Per script, same document shape:

| Script | codepoints | ms/frame |
|---|---|---|
| Latin | 33 | 0.286 |
| Devanagari | 24 | 0.297 |
| Arabic | 20 | 0.29 |
| Hebrew | 17 | 0.10 |

Outline cache: **0.33 µs** per glyph, warm (38 glyphs × 100 passes in 1.2 ms).

Two honest readings:

- The evaluator re-lays-out **every frame** by design (no layout cache — the invalidation key
  would be the whole document), and P9 says that is affordable: a headline costs a third of
  a millisecond. A 152-character paragraph at 4.7 ms is 28 % of a 60 fps budget. Text is
  therefore safe but not free, and the report says so rather than claiming headroom it does
  not have. Caching layout per (text, style) tuple is the obvious next optimisation, and the
  measured number is what would justify it.
- Complex scripts are not slower than Latin in this harness. HarfBuzz's work is per-cluster
  and small; what dominates a paragraph is contour copying, which every script pays.

---

## 5. P10(b) — script classification

**This is a proposal, not an approval.** P10 remains unapproved in both halves per
`ARCHITECTURE_REVIEW_FLAGS.md`; P10(a) scoped these cases before P9 ran, and P10(b) is the
classification P9's evidence supports.

| Script | Class | Basis |
|---|---|---|
| Latin (incl. Latin-1, Latin Ext-A) | **supported** | ligatures, kerning and diacritic positioning measured; two Latin faces bundled |
| Devanagari | **supported** | conjuncts form, matras reorder, `नमस्ते` renders with no fallback; one face bundled |
| Arabic | **supported** | contextual joining in all three positions measured; one face bundled. **Caveat:** no bidi *paragraph* handling (below) |
| Hebrew | **supported** | RTL ordering measured per run; one face bundled |
| Greek, Cyrillic | **supported (Latin faces)** | coverage present in Noto Sans/Serif; not separately measured — treat as covered by the Latin result |
| CJK (Han, Kana, Hangul) | **experimental** | no bundled face; works only if the user imports or installs one, and no line-breaking rules for those scripts exist |
| Thai, Khmer, Myanmar, Tamil, Telugu, Kannada, Malayalam, Sinhala | **experimental** | shaping would be correct with a supplied face, but no bundled face, no measured evidence, and no cluster-boundary tests |
| Mixed-direction text (Arabic + Latin in one line) | **not supported** | runs are split *per paragraph*, not bidirectionally resolved; a Latin word inside an Arabic sentence will render in the wrong place |
| Emoji, colour fonts | **not supported** | COLR/CPAL glyph painting is not implemented; a colour font draws as monochrome or nothing |

The line is drawn at **"measured, with a bundled face"** versus "would probably work if you
supply the font". Saying Thai is supported because HarfBuzz can shape Thai would be the
exact dishonesty P10 exists to prevent.

---

## 6. Limitations, stated plainly

- **System fonts are Chromium-only.** `queryLocalFonts` is behind a permission prompt and
  does not exist in Firefox or Safari. The control detects this, is disabled there, and the
  panel says why. Bundled and imported faces work everywhere.
- **System font families are listed one face each.** A family's bold and italic faces are not
  exposed, so a project using an installed family renders its regular weight only.
- **Imported families lose their display casing.** The id is derived from the `name` table and
  the family is recovered from the id, so an import named "My Face" comes back as "my face".
  Cosmetic; the glyphs and the id are unaffected.
- **Font embedding in `.mfpkg` export is not wired.** `buildPackage` accepts font inputs and
  the archive has a `fonts/` directory, but `bootstrap.ts` passes no fonts, so an exported
  project carries the *reference* to an imported font and not its bytes. Imported fonts are
  persisted in this browser's byte store and survive reload; they do not yet travel with the
  file. **This is the largest gap in the stage** and is called out rather than buried.
- **No bidirectional paragraph resolution.** Two same-direction runs of different scripts
  work; interleaved LTR/RTL does not (see P10(b)).
- **No text box or wrapping width.** `maxWidth` is `null` everywhere: text wraps only at
  explicit newlines. A text layer is autosised from its ink.
- **`roughness`, stroke, fill-pattern and per-cluster styling** are not modelled; text has one
  colour, one face and one size per layer.
- **The kinetic system is a closed set of eight presets** with no per-character keyframe
  tracks. That is a deliberate design decision (see `kinetic.ts`): per-cluster delays derived
  from an order cannot be stored without going stale when the text is edited.
- **Text is not hit-testable as a box** — clicking uses the ink polygons, so clicking the hole
  in an "o" selects whatever is behind it.
- **The inspector's text section scrolls.** At 1080 px of viewport the third panel is below the
  fold. It is reachable and no longer clipped, but a tabbed or collapsible inspector is the
  right fix and is not in this stage.

---

## 7. Gate detail

| Check | Command | Result |
|---|---|---|
| Typecheck | `npx tsc -p tsconfig.check.json --noEmit` | 0 errors |
| Unit + integration | `npx vitest run` | **832/832** |
| Evidence (P9) | `npm run evidence:p9` | **12/12**, numbers above |
| Browser e2e | `npx playwright test` | **72/72** |
| GPU suites | `npx playwright test --config playwright.gpu.config.ts` | **35/35** |
| Layering | `npm run lint:layers` | clean — 171 modules, 292 dependencies |
| Build | `npm run build` | 498.40 kB / 158.84 kB gzip + 7.24 MB fonts + 444 kB WASM |
| Dev server | `npm run dev` | text renders, no console errors |

Stage 4, 5 and 6 e2e suites are unchanged and green in the same run. The Stage 4 effect test
that broke did so because the inspector gained a third panel, and it was fixed by making the
dock scroll — not by relaxing the test.
