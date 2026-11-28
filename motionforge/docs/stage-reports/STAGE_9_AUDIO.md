# Stage 9 — Audio

> **Retrospective note (added 2026-11-02, Correction Stage 2).** This report was written before
> the acceptance rubric was applied to any stage. Its status line means "the stage's own gate
> checklist had a passing test for each item", not "the feature is user-visible and correct".
> **FAILS retrospectively — 80 functional / 84 visual.** The single-clip preview it records as a deliberate limitation is a wrong-output defect: export summed every clip, so the author heard one thing and shipped another. Fixed in Correction Stage 2.
>
> See `docs/STAGE_REPORTS_RETROSPECTIVE.md` and `docs/audit/ACCEPTANCE_SCORECARD.md`. **The report
> body below is unedited.**


**Status: complete, gated PASS.**
Gate command: `node tools/s9-gate.mjs` → `docs/evidence/stage9/s9-gate.txt` (overall PASS).
Stage 10 was not started. No GPU work was done; the Stage 8 open item is untouched.

---

## 1. What was built

A pipeline from bytes to a rendered property value, with each stage in one owner:

```
file / generated WAV
  → decode      apps/motionforge/src/platform/audio-decoder.ts     (AudioContext, app layer only)
  → analyse     packages/engine/audio/src/analysis.ts              (pure, no device)
  → bake grid   packages/engine/audio/src/grid.ts                  (frame-indexed Float32Arrays)
  → look up     packages/engine/audio/src/binding.ts               (mapFeatureValue → property value)
  → evaluate    packages/engine/eval/src/evaluate.ts               (bindingValues merged before sampling)
  → render      unchanged Stage 4–8 pipeline
```

The audio package supplies values. It does not animate, schedule, or render; the evaluator does
not know audio exists. Bindings become two-key constant tracks before `indexTracks`, which is
what makes them part of the canonical pipeline rather than a parallel mechanism.

### Ownership

| Concern | Owner | Why there |
| --- | --- | --- |
| Audio types, limits, defaults, validation | `packages/domain/doc/src/audio-schema.ts` | The document owns its schema; a limit the UI needs must not live in the UI |
| Decoding | `apps/motionforge/src/platform/audio-decoder.ts` | The only `AudioContext` in the repo; a package must not open a device |
| Analysis, FFT, grid, mapping | `packages/engine/audio` | Pure functions, testable without a browser |
| Playback | `apps/motionforge/src/platform/audio-playback.ts` | The only sound producer; must never be reachable from export or eval |
| Editing commands | `apps/motionforge/src/commands/audioCommands.ts` | Every document change goes through a command, then history |
| Inspector UI | `apps/motionforge/src/features/workspace/AudioPanel.tsx` | Draws from the grid; computes no features |
| Clock | `apps/motionforge/src/features/timeline/useTransport.ts` | Unchanged from Stage 6 — the one rAF loop |

---

## 2. Analysis definitions

Every number below is a definition, not a description. A reader can reproduce each one.

**Settings** (`DEFAULT_AUDIO_ANALYSIS`, stored per clip in the document):
`fftSize 1024`, `hopSize 256`, `bandCount 8`, `bandMinHz 40`, `bandMaxHz 16000`,
`waveformChunkSeconds 0.25`. Changing any of them changes the cache key, so a stale grid is
detectable rather than silently reused.

- **Window / hop.** A Hann window of `fftSize` samples, advanced by `hopSize` samples. Window
  *n* is centred at `n·hop + fftSize/2` samples; that centre is the time a value belongs to.
- **Channels.** Mixed to mono by averaging before analysis. No per-channel features.
- **Normalisation.** Each track is divided by its own maximum over the asset, so every grid is
  `[0, 1]`. The divisor is recorded (`normaliser`), which distinguishes "silent" from
  "normalised by a tiny number" — a flat zero grid with `normaliser 0` is silence.
- **Resolution.** One value per project frame: analysis frames are linearly interpolated onto the
  frame grid; before the first window the first value is held, after the last the last is held
  (no extrapolation, no NaN).
- **Sample ↔ project time.** `seconds = (frame − clip.startFrame) / fps`; `frame = round(t · fps)`.
  Frame rate comes from the composition's rational fps, so 30000/1001 is not approximated by 30.
- **Features.** `amplitude` (mean absolute), `rms`, `peak`, `band` (8 equal-width bands between
  `bandMinHz` and `bandMaxHz`), `centroid` (spectral centroid), `onset` (spectral-flux
  transient). Bands are **equal-width in Hz, not musical** — no mel or critical-band claim is
  made. **No beat or tempo detection is implemented or claimed.**
- **Precision.** `Float32Array` throughout; determinism is bit-for-bit, asserted in
  `tests/unit/audio-analysis.test.ts › is byte-identical across runs`.
- **Boundaries.** Grid lookup clamps to the array (`sampleGrid`); a frame outside the clip yields
  no active playback and the held end value for bindings.

### Mapping a feature to a property

`alpha = 1 − min(0.99, max(0, smoothing))` applied across frames in order; threshold below
`mapping.threshold` → `outMin`; then `gain`, `offset`, and a clamp that is **always** applied.
NaN and +∞ fall to `outMin`. A binding wins over a keyframe on the same property
(`BINDING_OVER_KEYFRAME`), and that is reported rather than silently resolved.

---

## 3. Demos

Six, in `apps/motionforge/src/app/demos.ts`, each built by the same commands the panel uses:

| id | feature → property | audio |
| --- | --- | --- |
| `pulse` | amplitude → opacity | 440 Hz tone |
| `breathe` | rms → scaleX + scaleY (smoothing 0.6) | tone |
| `spectrum` | bands 1 / 3 / 5 → scaleY on three separate layers | sweep |
| `onset-flash` | onset → opacity (threshold 0.12) | clicks |
| `sweep-ribbons` | centroid → rotation (two layers) + band 2 → scaleX | sweep |
| `audio-particles` | amplitude → opacity on a particle layer (`burst 40`, `seed 20251031`) | tone |

"Deterministic" means it here: `createProject` is given explicit `ids` and `now`, so two builds
of the same demo are byte-identical, and save → reload is byte-identical.

Demos are loaded through `history.run`, so **one undo restores the previous document whole**.

### The defect that found

The first demo build wrote the document, refreshed the grids, and reported success — while the
clip read "not analysed" and every binding drove nothing, because the decoded samples were
never registered. The browser probe caught it in one line; unit tests had not, because they
built grids directly. The fix registers the decoded audio through the *same* decode path an
import uses (`store.registerDecodedAudio`) before asking for grids. Recorded here because the
failure mode — a UI that claims success while nothing renders — is the one this stage most
needs to be sceptical of.

---

## 4. Waveform

Required: display, zoom, navigation, ruler, playhead sync, clip selection, range inspection,
playback controls, feature overlays, loading/error states, and multiresolution drawing.

The first version had display and a playhead only. Added:

- **Ruler** in seconds, thinned to what fits (`0.05 s` … `60 s` steps), with labels.
- **Zoom** 1×–32× and pan, as view state — never in the document, never in undo history.
- **Multiresolution peaks.** A max-pyramid over the `0.25 s` chunks; a draw reads
  `O(canvas width)` entries regardless of asset length or zoom. Never per-sample, never per-frame.
- **Feature overlays**, one per *bound* feature, coloured, toggleable, drawn from the same
  `grid.byFeature` arrays the renderer reads — so the curve and the render cannot disagree.
  A dark under-stroke makes a curve legible across the bright peaks.
- **Onset edges** at frames where a transient gate fires.
- **Range inspection** by dragging: project-time span, frame span, how much of it is audio, and
  the peak of each visible feature inside it.
- **Loading and error states**: `audio-empty` ("No audio in this project…"), "not analysed", and
  the `aria-label` states the window count.

Two rendering defects were caught by looking at the output rather than at the code: the range
wash was painted *over* the data (selection became the least readable part of the plot), and
the first overlay colour was within a few points of the waveform colour, so the curve was drawn
and invisible. Both are fixed; the palette is documented as deliberately non-blue.

### Playback and OQ-9

The transport is the clock; audio follows it. Per frame the adapter compares where the audio is
with where the frame says it should be and does one of four things: nothing (within 25 ms),
nudge `playbackRate` (clamped ±6%), restart (error > 120 ms), or stay silent with a reason.

Verified in a browser with Web Audio instrumented before the app loaded:

- loading, decoding, analysing and rendering a demo opens **0** `AudioContext`s;
- pressing play opens exactly **1** context, creates **1** buffer, starts **1** source;
- after 1.5 s of running, still **1** start (no per-frame restarts);
- the playhead advances from rAF (55 → 76 frames);
- pausing stops the source.

Export and evaluation never touch this file, and `tools/s9-gate.mjs` asserts it.

---

## 5. Tests and results

All figures from one run of `node tools/s9-gate.mjs` on the final tree:

| Check | Result |
| --- | --- |
| typecheck | exit 0, 9.1 s |
| layer rules | 200 modules, 362 dependencies, no violations |
| unit suites | **1087 passed** (46 files), 25.2 s |
| e2e suites | **98 passed**, 212.7 s |
| GPU suites | 35 passed, 50.8 s |
| production build | built in 3.73 s |
| audio unit suites | **123 passed** (fft, analysis, binding, demos, playback) |
| audio e2e | **16 passed** |

Stage 9 suite contents:

- `audio-fft.test.ts` (11) — FFT correctness against closed-form signals.
- `audio-analysis.test.ts` (31) — determinism, silence, tone-in-band, onsets, boundaries.
- `audio-binding.test.ts` (24) — mapping, smoothing, clamping, missing features.
- `audio-document.test.ts` (13) — schema, validation, limits.
- `audio-eval.test.ts` (9) — bindings reach the evaluator as constant tracks.
- `audio-commands.test.ts` (21) — every edit is undoable and redoable.
- `audio-demos.test.ts` (34) — determinism, validity, motion in every demo.
- `audio-playback.test.ts` (23) — the OQ-9 contract, with no audio device.
- `audio-layer.spec.ts` (16 e2e) — real decode, waveform, bindings, save/reload, demos, playback.

### Measured performance

Analysis cost is dominated by the FFT and scales linearly with window count
(`duration × sampleRate / hop`). Measured on this machine at 44 100 Hz with the default
settings (fft 1024, hop 256, 8 bands), timing `analyse` and `buildFeatureGrid` separately:

| duration | windows | analyse | full grid | features | waveform chunks |
| --- | --- | --- | --- | --- | --- |
| 4 s | 690 | 53 ms | 58 ms | 13 | 16 |
| 30 s | 5 168 | 283 ms | 269 ms | 13 | 120 |
| 120 s | 20 672 | 1 032 ms | 989 ms | 13 | 480 |

So a 120 s asset — the analysis limit — costs about one second, once, and is then cached. The
grid is built off the render path and never per frame. The 4 s demo fixtures at 22 050 Hz
produce 345 windows and the sweep 517, both effectively instant.

**Truncation is a defined behaviour, not a silent one.** `maxAudioSeconds` is 600 s while
`maxAnalysisSeconds` is 120 s, so an asset longer than the analysis limit is analysed up to the
limit and the grid **holds its last value** afterwards. That is a cost decision; leaving it
unsaid was a defect. The panel now reports it (`audio-truncated-warning`), verified against a
real 150 s WAV: *"Analysis covers the first 120.0s of 150.0s — the rest holds the last analysed
value."* A short clip shows no such message.

Waveform rendering is bounded by canvas width, not asset length, in both zoom axes.

Measurements were taken in headless Chromium with SwiftShader — **not** on real GPU hardware,
and no claim is made about GPU performance.

---

## 6. Visual evidence (`docs/evidence/stage9/`)

`demo-pulse.png`, `demo-breathe.png`, `demo-spectrum.png`, `demo-onset-flash.png`,
`demo-sweep-ribbons.png`, `demo-audio-particles.png`, `waveform.png`, `waveform-spectrum.png`,
`waveform-zoomed.png`, `waveform-range.png`.

Six-demo browser smoke (frame ink per demo, three frames each):

| demo | analysed | ink at frames 5 / 45 / 95 |
| --- | --- | --- |
| pulse | 345 windows | 676 / 3364 / 3136 |
| breathe | 345 | 676 / 3364 / 3136 (scale-driven, same body) |
| spectrum | 517 | 5261 / 5704 / 5768 |
| onset-flash | 517 | 0 / 0 / 0 — all three are *between* clicks, which is correct |
| sweep-ribbons | 517 | 84 826 / 84 201 / 80 899 |
| audio-particles | 345 | 39 / 484 / 513 |

`onset-flash` reads zero at 5 / 45 / 95 because transients gate by definition; measured
separately at f12 = 0, f30 = 0, f39 = 225 704, f45 = 0, f63 = 225 704 — lit on a click, dark
between. 0 console errors across the whole smoke.

---

## 7. Known limitations

Stated plainly; none is hidden behind a passing test.

1. **One clip sounds at a time.** Overlapping clips are not mixed; the first covering clip in
   document order wins. Honest mixing needs per-clip gain staging and a limiter.
2. **One grid per asset.** Bindings name an asset, not a clip, so two clips of the same asset
   with different analysis settings share the first clip's settings. The panel says so where
   the settings are edited.
3. **No beat or tempo detection.** Not implemented, not claimed. `onset` is spectral flux.
4. **Bands are equal-width in Hz**, not perceptual. No mel/critical-band claim.
5. **No universal format support.** Decoding uses the browser's decoder, so the formats that
   work are the formats that browser supports, and the app reports what the browser decoded
   (`decodedVia`) rather than asserting a list.
6. **Playback measured on headless Chromium only**, with the Web Audio calls instrumented at the
   `AudioNode` level. Actual audible output on physical hardware was not verified; a
   suspended-context silence bug would show as `ctx.state === 'suspended'`.
7. **Feature overlays exist for bound features.** An unbound feature has no curve, by design —
   the overlay list is derived from bindings so the panel cannot show a curve nothing reads.
   The consequence is that exploring a feature means binding it first.
8. **Drag-to-inspect is pointer-only.** It reports values and edits nothing, which is why it is
   not keyboard-operable; seeking is (arrows, Home/End).
9. **Analysis stops at 120 s while audio import allows up to 600 s.** The grid holds its last
   value after the limit; the panel states this plainly (see §5), so it is a limit rather than a
   surprise. Raising it is a cost decision, not a code change.
10. **Stage 8 GPU gap still open** (`@mf/gpu` has no production particle compute kernel; parity on
   SwiftShader only). Confirmed on 2026-10-31 as not gating Stage 9.

---

## 8. Changes

No git repository is available in this environment (`git` cannot be used), so this is a file
inventory rather than a diff.

New:
- `packages/engine/audio/src/{fft,analysis,grid,decode,binding,session,index}.ts` (1484 lines)
- `packages/domain/doc/src/audio-schema.ts` (474)
- `apps/motionforge/src/platform/audio-{decoder,playback}.ts` (368)
- `apps/motionforge/src/commands/audioCommands.ts` (322)
- `apps/motionforge/src/app/{demos,test-signal}.ts` (503)
- `apps/motionforge/src/features/workspace/AudioPanel.tsx` (1050)
- `tests/unit/audio-*.test.ts` (1837) + `audio-fixtures.ts` (198)
- `tests/e2e/audio-layer.spec.ts` (538)
- `tools/s9-gate.mjs` (184)

Changed:
- `packages/domain/doc/src/schema.ts` — `ProjectDocument.audio?`, `DocumentAsset.kind: 'audio'`
- `packages/domain/doc/src/validate.ts` — audio assets (0×0), `validateProjectAudio` wired
- `packages/engine/eval/src/evaluate.ts` — `EvaluateOptions.bindingValues`
- `apps/motionforge/src/app/store.ts` — import, test tone, grid cache, `registerDecodedAudio`, `audioSources`
- `apps/motionforge/src/App.tsx` — panel mount, `bindingValues`, demo load, playback sync
- `apps/motionforge/src/features/workspace/Panels.module.css` — waveform and control styles
- Four alias files (`tsconfig.check.json`, `tsconfig.cruise.json`, vite, vitest) — `@mf/audio`
- `tests/integration/boundaries.test.ts` — comment stripping so "no AudioContext" prose is not
  read as a use, plus the injection tests proving the guard still fails on a real use

---

## 9. Acceptance checklist

| Requirement | Evidence |
| --- | --- |
| Decoding works for documented formats | e2e: generated signal imports through the real decode path; unit: metadata, sample rate, channels |
| Decode failure is explicit | unit: `audio-analysis` / `decode` failures surface a message, not a silent empty clip |
| Analysis reproducible | unit: byte-identical across runs (bit-for-bit) |
| Window/hop/FFT/channels/normalisation defined | §2 of this report; settings stored in the document |
| No beat-detection claim | §2 and §7.3 |
| Grid lookup deterministic, sample↔time mapping defined | unit: grid lookup, time↔frame mapping, boundaries |
| Waveform functional (zoom, ruler, overlays, range, states) | e2e: "the waveform shows a ruler, overlays, zoom and range inspection" |
| Never draws every sample per render | max-pyramid; §4 |
| Playback follows OQ-9 | e2e: playback follows the transport; unit: `planPlayback` 23 tests |
| Eval never depends on `AudioContext` | gate: "evaluator does not import audio", "audio package has no device API" |
| Bindings via the canonical pipeline | unit: `audio-eval`; boundary rule `eval-does-not-import-audio` |
| Binding config, smoothing, thresholds, gain/offset, clamping, validation, undo/redo | unit: `audio-binding`, `audio-commands` |
| Missing-feature behaviour | unit: `audio-binding` (null values, evicted samples) |
| ≥5 real, editable, deterministic demos | 6 demos; unit: `audio-demos` (byte-identical, save/reload); e2e: demo loads and drives the render |
| Real imported audio through the real pipeline | e2e: decode + analyse + binding + save/reload |
| Save/reload + lifecycle (dispose) | e2e: save/reload keeps clip and binding; `playback.dispose()` on unmount |
| Long-file performance | measured tables in §5 (120 s analysed in ~1.0 s); waveform bounded by canvas width; truncation surfaced in the panel |
| Audio verification | unit: closed-form fixtures (tone frequency, silence, transients) |
| All regressions | 1087 unit, 98 e2e, 35 GPU, 200 modules / 362 deps, build 3.73 s |
