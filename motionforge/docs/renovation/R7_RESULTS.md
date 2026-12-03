# R7 results: media and export

Stage R7 of `MotionForge - Audit and Renovation Plan.md` (§8). Completed 2026-12-02 and awaiting the
owner's sign-off. R1–R6 are signed off; the R6 follow-ups F2–F4 are in ADR-0024 and
[`R6_RESULTS.md`](R6_RESULTS.md).

**Base:** branch `arena/97d7295c-motionforge` at `6529a9e` (R6 follow-ups, CI green).

**Environment** (same as R6):
- Intel Xeon @ 2.60 GHz, 2 vCPU, shared sandbox;
- Node v20.20.2;
- local browser: Chromium 147 headless with a SwiftShader (software) WebGPU adapter. CI uses
  Playwright's pinned Chromium.

No hardware-GPU numbers are claimed. No branded-Chrome job exists (D7); see the capability table.

## Sub-stages

| Task | What shipped |
|---|---|
| R7.1 | **Capability matrix** (`capabilities.ts`): `VideoEncoder`/`AudioEncoder.isConfigSupported` probed per codec, per container, at the export's size. Every container × video × audio cell is listed with its reason. The dialog renders from it: unavailable containers, codecs and audio options are disabled and labelled "(not available)" with the browser's reason; "What this browser can encode" and "Not available in this browser (N)" list the whole matrix. |
| R7.2 | **MP4 route spike and ADR-0025**: in-house ISO-BMFF muxer chosen over Mediabunny 1.66.5 (MPL-2.0). In-house muxer and reader: 19 029 B minified / 7 233 B gzip, against 136 654 / 34 969 B; the reader is needed for verification either way. |
| R7.3 | **MP4 export** (`mp4.ts`, `codec-config.ts`, `mp4-read.ts`): progressive, moov-first; H.264, then AV1, then VP9 by capability (C3); AAC when it encodes, else Opus in MP4 (D3). Opus gets an edit list for its pre-skip. Every MP4 is demuxed and decoded back before it is offered (`verifyVideo`: container, codecs, size, frame count, uniform timestamps, duration, first/middle/last frames). |
| R7.4 | **ZIP sequences** (`zip.ts`): in-house STORE writer with CRC-32 (C4); real sizes and CRCs in the local headers; ZIP64 only past 4 GiB − 1 or 65 534 entries. "Save to disk as it is written" streams through the File System Access save picker; elsewhere the archive is built in memory under the 128 MiB cap, and passing it stops the job with a sentence naming the cap and the frame reached. Every archive is re-read (from memory, or from the file through `getFile()`) and its names, sizes and CRCs checked. |
| R7.5 | **Range and presets** (`export-form.ts`, `exportPresetCommands.ts`, schema v10 `exportPresets`): whole composition, work area or a custom range; a still exports a chosen frame (the playhead by default). Built-in presets "Web 1080p", "Social square (1080 × 1080)" and "PNG sequence master"; project presets are saved and deleted through undo history. A preset that cannot run here is listed under "Presets not available here" with the reason. |
| R7.6 | **Sequence memory** (M-12): streamed ZIP frames go to the picked file as each is encoded; nothing is retained. Measured below. **BUG-52** (found by the 300-frame 1080p acceptance test) fixed. *Completion (after sign-off review):* separate-file sequences were still held in memory until Save; they now go into a picked folder, one file per frame, each written, closed and read back (size and digest) before the next, and nothing is kept for the session. |
| R7.7 | **Per-composition audio** (GAP-10), schema **v10**: `AudioClip.compositionId` is required; the v9 → v10 migration assigns every clip to the first composition. The Audio panel lists and edits the active composition's clips, says how many live in other compositions, and imports into the active one. A composition plays and exports its own clips plus those of the visible compositions it places, recursively, converted through both frame rates and cut to the placement's in/out (`composition-audio.ts`); export re-bases to the range start. |

### Export capability table (completion checkpoint)

Measured in the CI browser (Chromium 147, Linux, SwiftShader), 1920 × 1080, by
`isConfigSupported` in the page; the same probe runs in `e2e/export` and GPU `export`
("R7 CAPS|h264=true aac=false").

| Container | Video | Audio | Offered here | Verified by |
|---|---|---|---|---|
| WebM | VP9 (default), AV1, VP8 | Opus, or none | yes | `e2e/export`, J3/J5 WebM, J6 (VP9 + Opus), GPU `export` |
| MP4 | **H.264** (`avc1.640028` High 4.0), AV1, VP9 | Opus, or none | yes | J3 MP4, J5 MP4, J6 (H.264 + Opus), work-area MP4 (`e2e/r7-export`), `unit/export-mp4` |
| MP4 | any | **AAC** (`mp4a.40.2`) | **no**: "The browser reported mp4a.40.2 as unsupported." | stubs only: `unit/export-mp4` (real AAC-LC frames, `esds`), `unit/export-capabilities`, `unit/export-form` (supported and unsupported) |
| MP4 | VP8 | — | never: "VP8 cannot be written to MP4 by this exporter." | `unit/export-capabilities` |
| WebM | — | AAC | never: "AAC audio cannot be written to WEBM by this exporter." | `unit/export-capabilities` |
| ZIP | PNG / JPEG entries | — | yes, in memory; streamed where `showSaveFilePicker` exists | `unit/export-zip`, `unit/export-zip-sequence`, J2 ZIP, `e2e/r7-export` |

Not encodable in this build: H.264 Baseline at 1080p (`avc1.42001f`), HEVC, AAC. **H.264 on
branded Chrome:** no branded-Chrome job exists, so it is not verified there (D7). Plan D7 expected
H.264 to be missing from the CI browser; it is present, so H.264 is tested end to end on real
output. AAC is the codec tested only with stubs.

## Every R7 defect, with its test

In plan §3.1.

| ID | Sev | Defect | Failing-first test | Mutations |
|---|---|---|---|---|
| BUG-52 | High | Long high-resolution sequence exports lost the GPU device part-way. Each frame created two new 1920 × 1080 `OffscreenCanvas`es (PNG encode, then decode for verification); Chromium backs a 2D canvas with GPU-process memory reclaimed only on garbage collection. The GPU process grew ~17 MB per frame until SwiftShader lost the device near frame 190, and verification then failed the job. | `unit/export-canvas-reuse` (3 tests: fail on the old code, pass on the fix); `e2e/r7-export` 300-frame 1080p ZIP | 5/5 |
| BUG-53 | Low | A still was named `still-<id>-<frame>-0000.png`: `runStill` passed a stem that already ended in the frame through `sequenceFileName(…, 0, 1)`, which appends a sequence index. Harmless-looking while every still was frame 0; with R7.5, frame 12 became `…-0012-0000.png`. Present since the first upload; found by the R7 keyboard walkthrough. | `unit/export-still-name` (3: frame 12, frame 0 and JPEG, frame 12345), `e2e/ux-r7` keyboard walkthrough, J2 still at frame 5 (it checked only that the name contained `0005`; it now checks the whole suffix) | 3/3 |
| BUG-54 | Low | Export queue rows carried `aria-selected` on a plain `div` (axe `aria-allowed-attr`, critical), used to highlight the running job. Present before R7; found by the R7 axe scan. The running job is marked `aria-current="true"` now, styled the same. | `unit/export-panel` "(BUG-54)", `e2e/ux-r7` axe | 2/2 |
| BUG-55 | Low | Every text button in the export panel was drawn with `.layerToggle`, a fixed 24 × 24 px icon box, so the text spilled out of its button: "Clear finished" wrapped over the queue, "Save as preset" ran past the panel edge. The four queue buttons predate R7; found by the R7 screenshots. They are the shared `Button` now, with a 24 px minimum target. | `unit/export-panel` "(BUG-55)" (6 buttons), `e2e/ux-r7` (each text button holds its text, is ≥ 24 px tall and ends inside the panel, at 1440 and 900 px) | 6/6 |
| BUG-56 | Medium | Every finished export was copied on its way into the store of finished files (`bytes.slice()`, meant to avoid pinning a large buffer behind a small view), so it briefly needed twice its size, and an in-memory ZIP three times (chunks, joined archive, copy). Present since the first upload; found by the R7.6 harness: a 95.6 MiB in-memory archive peaked 296 MiB above the baseline. A file that owns its whole buffer is taken over now; a view into a larger buffer is still copied. The ZIP join also drops each chunk as it is copied. | `unit/export-artifacts` (2 new: a whole buffer is taken over, a view running to the end of a larger buffer is copied), `perf-browser/export-memory` | 4/4 |
| BUG-57 | Low | The Audio panel's number fields took their height from the font: 24 px locally, 21 px with CI's fonts, under the 24 px target (axe `target-size` on clip start, gain, hop size and band count). Present before R7; found by the first CI run of the R7 axe scan (run 46930427283), the first CI scan of the Audio panel with a clip selected. The fields now have a 24 px minimum of their own. A first fix put the rule on every parameter row; it pushed a particle force-field row's controls over its Remove button (`e2e/particle-layer` caught it), so it was narrowed to these fields. | `e2e/ux-r7` "(BUG-57)": computed min-height and measured height of every Audio field; it fails without the rule | 2/2 |

**How BUG-52 was found and isolated.** The 300-frame 1080p ZIP test failed at frame 191: the
device was lost and the frame read back with a mean absolute error of 14.194/255, so verification
failed the job. Sampling the GPU process's resident memory during exports (Chromium 147,
SwiftShader):

| Run (1080p, ZIP in memory) | GPU process | Job time |
|---|---|---|
| Before, rectangle, 300 frames | 189 MB → 3.36 GB; device lost at frame 191 | — |
| Before, **empty** composition, 90 frames | 181 MB → 1.24 GB | 16.2 s |
| After, empty composition, 90 frames | flat, ~200 MB | 6.8 s |
| After, rectangle, 300 frames | flat, 233–241 MB | 60.2 s (12.7 MB archive) |
| After, 3D layer, 720p, 120 frames | ~370 MB | — |

The empty-composition run located it: with nothing to draw, memory still grew per frame, so the
growth came from per-frame allocations in the export path, not from layer rendering. The fix keeps
one canvas per role, CPU-backed (`willReadFrequently`), resized only when the size changes; the
decode draws with `copy` so a reused canvas never shows the previous frame through a transparent
pixel. A first hypothesis, pooling the GPU readback buffers, made no difference once the canvases
were fixed, so it was withdrawn rather than kept as untested code.

For BUG-56 the new test failed first on the old code. For BUG-53 and BUG-54 the failing-first evidence is the revert mutation: putting back the old line
fails the new test. For BUG-55 each button's old class was put back one at a time.

Also fixed during R7, in R7's own code before it shipped (no bug number):
- **The Inspector's Audio count** counted every clip in the project after R7.7, so Composition 2
  read "2 clips" over "No audio in “Composition 2”". It now counts the active composition's clips
  (J6 asserts "Audio 0 clips").
- **e2e helper race:** enqueuing is asynchronous (the save picker runs first), so "the newest job"
  could still be the previous, finished one. `startExport` now waits for the new queue row.

## Migration report (schema v9 → v10)

- `tests/fixtures/schema/v9-project.json` and its goldens were captured with the v9 code before
  the bump (not regenerated).
- v9 → v10 is lossless: every clip gains `compositionId = compositions[0].id`; nothing else
  changes. `exportPresets` is optional and omitted when empty.
- **A pre-R7.7 project exports the same audio** (J6 extended): `unit/composition-audio` opens the
  v9 fixture through the migration and mixes it both ways, every clip in the first composition's
  frames (what v9 did) and `compositionAudio` (v10). The two beds are byte-identical; other
  compositions have no clips of their own.

## Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| MP4 plays in the target Chromium and passes read-back for each codec the build supports; H.264 on branded Chrome or its absence stated | **Met** (branded Chrome: absent, stated) | Read-back on every MP4 (`verifyVideo`). Browser playback (`<video>`) of H.264 + Opus (J6), H.264 video-only (J3 MP4 and J5 MP4 decoded at frames 0/5/10 and 15 and compared with the preview; work-area MP4 duration 1 s). AV1 and VP9 in MP4: `unit/export-mp4` boxes plus decode-back of browser-made files. AAC: stubs (not encodable here). |
| A ZIP of a 300-frame 1080p PNG sequence opens in standard unzip tools; each entry's CRC verified in a test | **Met** | `e2e/r7-export`: `unzip -t` reports "No errors detected in compressed data" (it checks every CRC), 300 files, frame 299 decodes to 1920 × 1080, `readZip` names match; the streamed archive is byte-identical entry for entry. `unit/export-zip`: CRC-32 test vectors, per-entry CRC and size checked on read, a flipped byte reported. |
| Work-area export: exactly the expected frame count and timestamps | **Met** | `e2e/r7-export`: work area set with B at frame 10 and N at 39 → `{start: 10, end: 40}`; the MP4 has 30 video samples at k/30 s, duration 1000 ms, brand `isom`; the browser reports 1 s. J8 (R4) still checks PNG work-area naming. |
| Peak memory for a 60 s 1080p sequence export within the documented budget | **Met** (budget below) | `perf-browser/export-memory`, 1 800 frames at 1920 × 1080 with a particle layer: streamed, 2.3 MiB retained, peak flat from the first half of the frames to the second (105.1 → 105.4 MiB), 89.9 MiB peak growth; in memory, 207.0 MiB peak growth (296.1 before BUG-56), retaining the 94.1 MiB archive. Series: `docs/evidence/renovation/r7-perf/export-memory.json` |
| A composition exports only its own and its precomps' audio, timed to it; a pre-R7.7 project exports the same audio (J6 extended) | **Met** | `e2e/r7-export` J6: 440 Hz at frame 0 and 880 Hz at frame 30 measured per 20 ms window in WebM/VP9/Opus and MP4/H.264/Opus (±0.03, silence < 0.02, onset within a frame); Composition 2's 660 Hz clip placed in Composition 1 with content starting at frame 15 sounds only from 0.5 s; Composition 2 exported alone has only its 660 Hz. Pre-R7.7: the migration test above. |

### Budget (R7.6)

The budget is in ADR-0025 (Decision 3) and asserted by `tests/perf-browser/export-memory.spec.ts`
(opt-in, `MF_PERF_EXPORT_MEMORY=1`). Main-thread heap (CDP `Runtime.getHeapUsage`, used size plus
array-buffer backing stores), sampled every 500 ms, against the idle baseline after a forced GC.

| Path | Budget | Measured (60 s, 1080p, 1 800 frames, 94.1 MiB archive) |
|---|---|---|
| Streamed to a picked file | retained after the job ≤ 8 MiB (one frame) | **2.3 MiB** |
| | peak in the second half of the frames ≤ first half + 32 MiB | **105.1 → 105.4 MiB** (thirds 104.7 / 105.2 / 105.4) |
| | peak growth ≤ 128 MiB | **89.9 MiB** (396 s) |
| In memory (no picker) | stop at the 128 MiB cap with its sentence, or peak growth ≤ 2 × cap + 128 MiB = 384 MiB | **207.0 MiB** (388 s), finished: the archive is under the cap |
| | retained ≤ archive + 8 MiB | **94.5 MiB** (the archive, kept for Save) |

**How the budget was set, plainly.** The harness's first draft asserted *peak growth ≤ 64 MiB*, a
figure chosen before anything was measured. The first full run measured 82.4 MiB streamed and
failed it. A second run recorded the whole series and a post-GC reading: 2.3 MiB retained, and a
plateau that did not rise between 10 % and 90 % of the frames. So the peak is garbage awaiting
collection, two 8 MiB pixel buffers per frame (the rendered frame and the verification decode),
not data kept. Its height depends on when V8 collects, not on the length of the sequence. The
published budget states what M-12 asks for, memory that does not grow with length, plus a
ceiling on the working set. The owner may prefer a tighter ceiling; reaching one would mean
pooling the per-frame pixel buffers between the worker and the main thread, which R7 did not do.

The same run found **BUG-56**: the in-memory path peaked at 296.1 MiB over the baseline for a
95.6 MiB archive, i.e. three copies at once (the chunks, the joined archive, and a defensive copy
in the store of finished files). With the fix, 207.0 MiB.

For comparison, the 300-frame 1080p rectangle sequence in `e2e/r7-export` (streamed, Chromium 147)
peaked 5.6 MiB over its baseline (105.7 → 111.3 MiB, no forced GC before the baseline), with a
12.7 MiB archive.

## Testing

| Layer | Added or changed in R7 |
|---|---|
| Unit | `export-folder-sequence` (6, R7 completion: one file per frame into the folder and nothing retained; read-back mismatch, write failure with abort, refused open, an unreadable folder noted once; no folder keeps the in-memory path), `export-still-name` (3, BUG-53), `export-mp4` (21: boxes, `avcC`/`vpcC`/`av1C`/`dOps`/`esds`, timing, edit list, refusals, demux of browser files), `export-zip` (12), `export-zip-sequence` (10: cap message, disk-full message, streamed read-back, ZIP64 with a test threshold), `export-capabilities` (10: stubbed encoders, supported and unsupported), `export-form` (13), `export-sink` (8, 3 for the folder route), `export-panel` (17, 12 new: the R7 dialog and queue, BUG-54, BUG-55, the folder choice, *Open*), `composition-audio` (13, incl. the v9 fixture mix and the Audio panel), `export-canvas-reuse` (3, BUG-52) |
| e2e | `r7-export` (J6 extended; work-area MP4; 300-frame 1080p ZIP in memory and streamed; separate PNGs into a picked folder, then *Open* on a still and an MP4), journeys J2 ZIP, J3 MP4, J5 MP4, J2 still at frame 5; `ux-r7`; every export spec moved to the new dialog through `export-dialog.ts` |
| GPU | `export.spec.ts`: the capability assertions follow the matrix (MP4 offered exactly when an MP4 video codec encodes; never AAC in WebM or VP8 in MP4) |
| Harness | `perf-browser/export-memory.spec.ts` (opt-in, `MF_PERF_EXPORT_MEMORY=1`) |

**Mutations** (each find matches exactly once; `/tmp/mut/r7*.json`, `bug52.json`; the completion's in `motionforge/tmp/mut/r7-folder-open.json`, ignored by Git):

| Area | Killed |
|---|---|
| MP4 muxer and reader | 18/18 |
| ZIP writer, reader and sequence runner | 16/16 |
| R7.7 per-composition audio and migration | 15/15 |
| Export form, sink and presets | 24/24 (one survivor at first, "WebM stays the default only when both encode", killed by a new H.264-only case) |
| Audio panel, active composition only | 2/2 |
| BUG-52 canvas reuse | 5/5 |
| BUG-53 still name, BUG-54 queue row ARIA | 5/5 |
| BUG-55 text buttons | 6/6 |
| BUG-56 artifact store ownership | 4/4 |
| BUG-57 Audio field target size | 2/2 |
| R7 completion: folder sequences (runner, sink, panel gate, app wiring) and *Open* | 12/12 (one survivor at first, "the folder checkbox ignores the capability", killed by a new case: a choice made while a picker was offered does not outlive it) |

## Verification

Local (Chromium 147, SwiftShader), on the final tree:

| Check | Result |
|---|---|
| `tsc -p tsconfig.check.json` | clean |
| `lint:layers` | no violations (319 modules) |
| `vitest run` | **2329 passed**, 161 files at the R7 completion (2317 at the close-out, 2279 at the checkpoint `48bc7f0`) |
| `pnpm run build` | OK |
| Scorecards (stage 3, stage 1–2), `check-links`, model and HDRI fixture checks | pass |
| Full e2e (`playwright test`) | **254 passed**, 27 skipped (capture tools and opt-in specs), 4 failed: `gpu-unavailable`, `persistence` :217 and :268, `remediation-recording`, the same local-only failures as R6 (they pass in CI) |
| GPU `export` + `export-tiled` | 14/14; `R7 CAPS|h264=true aac=false` |
| `e2e/ux-r7` with capture | 5/5 (again at the completion, with the separate-files state) |
| `e2e/r7-export` folder and *Open* test | passes (20 s) |
| `perf-browser/export-memory` (opt-in) | passes, numbers above |

CI: the browser job runs on `[ci browser]`. The first CI run of this close-out (46930427283) passed
the unit job and 268 e2e tests and failed one: the R7 axe scan, with BUG-57, which the local fonts
hide. After the fix, the affected specs were rerun locally (`ux-r7`, `particle-layer`, J6, the
earlier UX scans and inspector specs); the CI run for the final commit is linked from PR #6.

## UX changes

UX track from the plan: export dialog redesign (format, codec, range, preset, capability notes),
queue item states and errors, download/open actions.

- **Export dialog** (Export media):
  - *Composition* (the edited one is marked "(editing)") with its size, length and rate;
  - *Preset*; *Format* (still, image sequence, video); *Container*, *Video codec*, *Audio* for
    video; *Packaging* (separate files or one ZIP) and "Save to disk as it is written" for a ZIP
    or "Save to a folder as they are written" for separate files (each only where the browser
    has that picker; otherwise a note says the files are kept in memory, up to 128 MiB); *Export frames* (whole composition, work area, custom with *First frame* / *Last
    frame*); *Still frame* with a *Playhead* button; *Export size*;
  - a summary line saying exactly what will be made ("MP4 video, H.264 with Opus audio, frames
    0–59 (60), 320 × 180."), which also carries the reason when *Start export* is disabled;
  - unavailable options stay visible, disabled, with "(not available)" and the reason;
  - *Save as preset* / *Delete preset “name”*.
- **Queue:** each job says what it is ("Video — H.264 (MP4) + Opus audio", "Image sequence (PNG) —
  ZIP", "Still (PNG) — frame 12"), its state (queued, exporting with progress, done with time and
  size, failed with the sentence, cancelled), and its action: *Save*, *Save N files*, or "Saved to
  “name”" for a ZIP written to disk, "Saved to “folder/”" for files written to a folder. A
  cancelled or unpicked save says "Export not started: no file was chosen." (or "…no folder was
  chosen."). A finished still or video kept in memory also has *Open*, which shows it in a new
  tab (the browser's own image or video viewer); a blocked pop-up is reported in the notice.
- **Layout at panel width:** the capability table has fixed, padded columns ("Video", "No
  audio", "AAC", "Opus"); *Start export* has its own row; the preset name and *Save as preset* share
  the next one; every text button is the shared small `Button` (BUG-55).
- **Audio panel:** lists the active composition's clips; an empty composition says "No audio in
  “Composition 2”"; "N clips in other compositions" explains where the rest are; the Inspector
  count matches.

**Keyboard-only walkthrough** (`e2e/ux-r7`): open Export media with Enter, choose *Still* with the
arrow keys, type frame 12, *Start export* with Enter, *Save* with Space; the file is
`…-0012.png`.

**axe** (WCAG 2 A/AA, 2.1 AA, 2.2 AA): **0 violations** in the export dialog, the export queue, the
separate-files state with the folder choice, and the per-composition Audio panel, dark and light (`docs/evidence/renovation/r7-ux/axe-r7.json`, local fonts; CI's fonts exposed BUG-57; axe also
marks 2 items per state for manual review, recorded there as a count only). The
first scan found BUG-54.

**Layout** (`e2e/ux-r7`, BUG-55): every text button in the export panel holds its text, is at least
24 px tall and ends inside the panel, at 1440 and 900 px.

**Screenshots:** export dialog, export queue, separate files with the folder choice and
per-composition audio at 1440, 1024 and 900 px, dark and light, in
`docs/evidence/renovation/r7-ux/` (24 images, recaptured for the completion). Below 1024 px both side panels
are drawers; the capture opens the one each state needs.

## Known gaps and limits (not R7 defects)

- **AAC** is written only where the browser encodes it; none of the browsers tested here does.
  Covered by stubs. **H.264 on branded Chrome** is unverified (no such job, D7).
- **The in-memory cap** (128 MiB) bounds long sequences, ZIP or separate files, in browsers
  without a save or folder picker (Firefox, Safari). The limit message names the way out.
- **A folder this browser cannot read back** (a picker that returns write-only handles) gets each
  file verified before writing but not re-read; the job says so once.
- **No B-frames, fragmented MP4 or HEVC** (ADR-0025); an encoder that produced reordered frames
  would be refused with a sentence.
- **MP4/WebM files are still held in memory** until verified and saved (as WebM was before R7).
  Video output is far smaller than PNG sequences (a 60-frame 320 × 180 MP4 is ~35 kB), so only
  sequences stream.
- **R8 items unchanged:** glTF animation (R8.8), same-session 3D scrub comparison (R8.4), KTX2
  and the Draco notice in the release checklist (R8.7).

## Commits

| Commit | Content |
|---|---|
| `48bc7f0` | R7 WIP: MP4 muxer and reader, capability matrix, ZIP writer, schema v10 per-composition audio |
| R7 close-out (PR #6) | Export dialog and queue, presets, ranges, sink, BUG-52, e2e and UX evidence, ADR-0025, this file |
| `69e9b0c` | BUG-57 |
| R7 completion (PR #6) | Separate-file sequences stream to a picked folder; *Open* for a finished still or video |
