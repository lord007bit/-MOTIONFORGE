# Stage 11 — Export Engine

> **Retrospective note (added 2026-11-02, Correction Stage 2).** This report was written before
> the acceptance rubric was applied to any stage. Its status line means "the stage's own gate
> checklist had a passing test for each item", not "the feature is user-visible and correct".
> **FAILS retrospectively — 85 functional / 80.5 visual.** The still-export path never read `frame.skipped`, so a still could omit content silently while sequence and video reported it. Fixed in Correction Stage 1.
>
> See `docs/STAGE_REPORTS_RETROSPECTIVE.md` and `docs/audit/ACCEPTANCE_SCORECARD.md`. **The report
> body below is unedited.**


**Status: implementation complete; gate PASS (see §2).**
Evidence: `docs/evidence/stage11/s11-gate.txt`

---

## 1. What was built

An export system that renders **from the canonical document through the deterministic evaluator**,
never from the viewport, and that produces files whose claims are checked against something other
than themselves.

| Deliverable | Where |
| --- | --- |
| Job model + reducer | `packages/engine/export/src/jobs.ts` |
| Serial queue, cancellation, adoption | `packages/engine/export/src/render-queue.ts` |
| Frame source (document → pixels) | `packages/engine/export/src/frame-source.ts` |
| Tiling: plan, remap, stitch, verify | `packages/engine/export/src/tiled.ts` |
| WebM/Matroska muxer | `packages/engine/export/src/webm.ts`, `ebml.ts`, `buffer.ts` |
| WebM demuxer (for verification) | `packages/engine/export/src/webm-read.ts` |
| Encoder adapters | `packages/engine/export/src/encoders.ts` |
| Verification | `packages/engine/export/src/verify.ts`, `still.ts` |
| Queue persistence | `packages/engine/export/src/queue-store.ts` |
| Runner | `packages/engine/export/src/runner.ts` |
| Worker rasterise message | `packages/platform/runtime/src/protocol.ts`, `apps/motionforge/src/workers/render.worker.ts` |
| App frame source | `apps/motionforge/src/app/export-runtime.ts` |
| Audio mixdown | `apps/motionforge/src/app/audio-mixdown.ts` |
| Queue UI | `apps/motionforge/src/features/workspace/ExportPanel.tsx` |
| Queue hook | `apps/motionforge/src/app/useExport.ts` |
| GPU evidence | `tests/gpu/export.spec.ts` (9), `tests/gpu/export-tiled.spec.ts` (5) |
| App evidence | `tests/e2e/export.spec.ts` (7) |
| Gate | `tools/s11-gate.mjs` |

## 2. Gate results

**PASS — 0 failures, 22 checks, 464.9 s.**
Full transcript: `docs/evidence/stage11/s11-gate.txt` (structured: `s11-gate.json`)

This script grades nothing; it runs each suite and writes down what happened. The sixteen claims are
the parts a green suite does not prove — each one names a defect that would have shipped behind a
passing test.

| # | Check | Result | Time | Detail |
| --- | --- | --- | --- | --- |
| 1 | the export engine has no GPU dependency of its own | **pass** | 0.0s | pixels arrive through an injected rasteriser |
| 2 | export renders from the document through the evaluator, never from the viewport | **pass** | 0.0s | evaluator only — no canvas, no clock |
| 3 | the application rasterises exports through the worker that owns the device | **pass** | 0.0s | through the render worker; no device on the main thread |
| 4 | the main thread creates no GPU device | **pass** | 0.0s | no requestAdapter/requestDevice anywhere in the app |
| 5 | colour is encoded exactly once on every export path | **pass** | 0.0s | the renderer applies the transfer function; readbacks are copied |
| 6 | a tiled export is compared with an independent CPU reference | **pass** | 0.0s | independent reference, and the test asserts zero flat-region differences |
| 7 | every offered video format is one the browser was measured to encode | **pass** | 0.0s | rendered from the measured combinations only |
| 8 | an audio export that cannot be produced fails instead of shipping silence | **pass** | 0.0s | the flag reaches the settings, and an absent bed fails the job with a reason |
| 9 | progress is completed work, never elapsed time | **pass** | 0.0s | fraction of completed units, no clock, bar not animated |
| 10 | the panel states that closing the tab stops an export | **pass** | 0.0s | stated where the operator would otherwise assume background work |
| 11 | a reloaded queue shows interrupted work as cancelled, not running | **pass** | 0.0s | running → cancelled on restore; the store is versioned |
| 12 | tiling remaps the plan and measures peak memory from the tracker | **pass** | 0.0s | remapped per tile; peak from the tracker; records released |
| 13 | the seam classifier distinguishes a seam from edge coverage in both directions | **pass** | 0.0s | seamDensity + both-sides; real seam and single boundary pixel both controlled |
| 14 | no format is advertised in a container this build cannot write | **pass** | 0.0s | every codec maps to webm or null; no MP4 writer; the absence is documented |
| 15 | the report exists and quotes measured numbers | **pass** | 0.0s | quotes measured values and the gate result |
| 16 | nothing can wait on a decoder forever | **pass** | 0.0s | flush called, drain bounded, every frame wait has a deadline |
| 17 | typecheck | **pass** | 12.9s | exit 0 |
| 18 | layer rules | **pass** | 5.3s | 242 modules, 449 dependencies cruised |
| 19 | unit suites | **pass** | 42.7s | Tests  1325 passed (1325) |
| 20 | production build | **pass** | 8.9s | built in 8.29s |
| 21 | e2e suites | **pass** | 294.9s | 111 passed (4.9m) |
| 22 | gpu suites | **pass** | 100.2s | 63 passed (1.6m) |

### 2.1 The controls

A claim that has never been seen to fail is not evidence. Three were broken deliberately, one at a
time, and the gate was re-run against the broken tree:

| Property broken | Claim | Reported |
| --- | --- | --- |
| `fraction` derived from `Date.now()` | progress is completed work | `FAIL — the job reducer does not compute fraction from units` |
| an `OffscreenCanvas` constructed in `frame-source.ts` | renders from the document, never the viewport | `FAIL — frame-source.ts references a presentation or clock API: true` |
| a hardcoded `['h264']` list in the panel | every offered format is measured | `FAIL — the panel names a codec the measurements may not support` |
| the drain replaced by `void 0` | nothing can wait on a decoder forever | `FAIL — the verifier does not call a supplied flush` |

Each control was reverted and the gate returns to PASS. Two of the claims were themselves wrong on
first writing, and both are recorded rather than quietly fixed:

- The MP4 claim searched for `mp4a` in `capabilities.ts` and failed on `mp4a.40.2` — the **codec
  string used to probe** whether a browser can encode AAC. The property worth asserting is narrower:
  no codec is mapped to a container that has no writer.
- The same claim then read the muxer's *comment* documenting the absence through the comment
  stripper, so it was unconditionally false. Documentation checks read raw source; structural checks
  read stripped source.

## 3. Test growth

| Suite | Stage 10 | Stage 11 | Δ |
| --- | --- | --- | --- |
| unit | 1193 | 1325 | +132 |
| e2e | 104 | 111 | +7 |
| gpu | 48 | 63 | +15 |

## 4. Defects found and fixed during the stage

These are the parts worth reading. Every one was found by a test that could fail.

### 4.1 The tiled export was 53/255 too bright on every pixel, and every test passed

The worst defect in the stage, because the suite was *green* while it was true.

`export-tiled.ts` read a tile back and applied `linearToSrgb` to every byte, on the reasoning that
`rgba8unorm` is not an sRGB format and therefore holds linear values. That reasoning is wrong for
this renderer: `PlanExecutor` builds its raster pipeline with
`encode: format !== INTERMEDIATE_FORMAT`, so drawing into any byte-storing format **already** emits
sRGB-encoded bytes — the clear colour included. The readback was encoded a second time.

Measured on a 0.25/0.50/0.75 fill: `64/128/191` became **`137/188/224`**.

Why nothing caught it:

- The **seam check** compares the stitched frame with a single-pass render made by the *same*
  rasteriser. Both sides were double-encoded, so they agreed perfectly with each other. The 4K test
  reported `verdict: 'identical', differingPixels: 0` while looking at a brightened image.
- The **PNG verification** decodes the PNG and compares it with the source buffer — the same bytes
  that went in. A round-trip check cannot see a transfer-function error.
- The **video verification** re-renders from the same source. Same problem.

The fix is the removal of the conversion (the renderer owns the output transfer function, because
the renderer knows the target format). The fix for the *class* of defect is a comparison against
`@mf/render-ref`, which composites in linear light on the CPU and shares no rendering code with the
GPU path.

### 4.2 A whole tile shifted one pixel passed the seam check

The seam classifier originally failed a tile only when the difference appeared **on both sides** of
a boundary. A tile misplaced inward differs on one side at each of its two edges — so
`boundariesWithBothSides` was `0` while 448 pixels were wrong, and the check waved it through.

The signal that works is **density along the boundary line**: a misplacement corrupts a whole
column or row, while a rasterised edge corrupts a handful of scattered pixels. The rule is now

```
seamDensity = differingPixels / longestBoundary
fail iff worstSeam > tolerance && (boundariesWithBothSides > 0 || seamDensity > 0.05)
```

with *both* directions controlled by tests: a displaced column → `verdict: 'seam'`; a single
boundary pixel → `ok`, `differingPixels: 1`.

### 4.3 Peak memory reported 2× the frame, and the pipeline was innocent

The tiled fixture tracked each tile's texture and readback buffer but never released the tracker
records when it destroyed them. `peakAlive` therefore meant "bytes ever allocated", not "peak live":
a 12-tile export reported exactly twice the full frame and looked like tiling was saving nothing.

The measurement was the defect. After releasing in `finally`, a 1920×1080 export in 12 tiles
measures `peakBytesObserved 2 099 200`, `peakFractionOfFullFrame 0.253`, `tilesPlusOverhead 2.00` —
one colour attachment plus one readback buffer, exactly what the design implies. `aliveAfterTiling 3`
is asserted alongside the peak, so a future leak cannot hide inside a plausible-looking average.

### 4.4 The panel offered "Video + audio" and silently produced a silent video

`ExportPanel` accepted `withAudio` and `useExport` built the job's settings without it. The button
worked, the export succeeded, and the file had no audio track — the exact dishonesty the OQ-5
decision forbids, and the failure mode where the operator discovers it after sending the file to
somebody.

Fixed by passing `audioCodec: request.withAudio ? 'opus' : null`, and by a mixdown that returns
`null` only when the composition genuinely has no clips. A requested bed that cannot be produced now
**fails the job** with a sentence naming the reason.

### 4.5 The Save button referred to bytes that were never stored

`addArtifact` records a file name, a size and a digest for the persisted queue. Nothing kept the
bytes. `download` looked them up in a map no code path filled, so Save reported "those bytes are no
longer in memory" for a job that had finished a second earlier.

Fixed with an explicit `deliverFile` sink on `RunContext`, separate from `addArtifact` on purpose:
metadata goes to the persisted history (which must stay small), bytes go to a sink the app owns
(which may be 200 MB). The sequence path delivers each frame as it is encoded, which is what keeps a
300-frame 4K sequence from being 9 GB.

### 4.6 A rail button called "Export" broke two earlier stages' tests

Adding the panel put a second control named `Export` in the document. The Projects panel already had
one (it writes a `.mfproj` package), so the Stage 5 `persistence` and Stage 7 `text-layer` suites —
which click `Export` and wait for a package download — started selecting the new rail button and
timing out.

The codebase had already solved this problem once, for the Layers control, which is named "Layers
**panel**" for the same reason. The new control is `Export panel`. Two controls with the same
accessible name is a screen-reader ambiguity first and a test failure second.

### 4.8 A video export could hang forever at "Exporting — 100%" — one run in three

Found by the gate, not by a test I wrote to look for it. The second full gate run reported
`e2e suites — 110 passed` where the first had said `111`, and the run took 490 s instead of 285 s.
The failing test's log is the whole diagnosis:

```
Expected string: "Done"
Received string: "Video — VP9Exporting — 100%0 file(s)Cancel"
```

**100% progress, zero files, still "Exporting".** Not slow — stuck. It reproduced about one run in
three and only at 300 frames.

#### The cause

`verifyVideo` decodes sampled frames to prove the encoded pixels are real. Its loop was:

```ts
for (const run of merged) {
  for (let i = run.start; i <= run.end; i += 1) {
    const image = await decodeFrame({ ... }, i);   // waits for THIS frame to be emitted
  }
}
```

`decodeFrame` resolves when the decoder emits a frame with the matching timestamp. **A `VideoDecoder`
is entitled to hold decoded frames internally until it is flushed.** That is normal platform
behaviour, and it is what a player triggers by calling `flush()` when the stream ends.

Nobody called `flush()`. So a frame still inside the decoder never emitted, its promise never
settled, `verifyVideo` never returned, and the job could not complete, could not be cancelled and
could not fail. The operator sees a bar at 100% and no file.

It is intermittent because it depends on how many frames the decoder happens to be holding when the
loop ends — which is a scheduling detail of the software decoder, and why five consecutive runs of
the spec can pass.

The `decodeFrame` **deadlock is the general case**, not a quirk of one browser: any decoder that
buffers will do it. The queue's own `while (videoEncoder.queueSize > MAX_ENCODER_QUEUE) await` loop
had the same shape of risk in the encoder direction, and was already bounded.

#### The fix, in three parts

1. **Call `flush()`** — the runner now passes `decoder.flush` into `verifyVideo`, which drains the
   decoder after submission. This is the actual repair.
2. **Submit, then flush, then collect** — not `await` inside the submit loop. Awaiting frame *n*
   blocks the loop that would have flushed, so the flush is unreachable exactly when it is needed.
   The promises are created first, the drain runs, then they are collected.
3. **A deadline on every frame wait (5 s), and on the flush (20 s)** — because a verifier must not be
   the component that makes an export unkillable. A frame that does not arrive is *reported missing*
   and the corresponding check fails, which is a true statement about what was read back. The job
   ends with a reason instead of a progress bar at 100%.

The flush runs on the **error path too**: a decoder that failed part-way is still holding whatever it
decoded before the failure, and that is the case where the operator is most waiting for an answer.

`tests/unit/export-verify-flush.test.ts` (4 tests) reproduces it with a fake decoder that withholds
its last frame until flushed — browser-free, so it runs on every suite rather than only on the runs
where the platform happens to buffer.

#### Three mistakes while fixing it

- My first fix added the flush but kept the `await` inside the submit loop. Withholding flush until
  *after* the loop cannot fix a loop that cannot reach the loop's end. The test caught it.
- The test then raced `verifyVideo` against a 2 s guard while the verifier's own deadline was 5 s, so
  the **guard** produced the timeout the test was asserting. A timeout guard has to outlast the
  deadline it watches, or it measures itself.
- Then Vitest's default 5 s per-test budget became the binding constraint. There were three timeouts
  in one test — the guard (12 s), the verifier's deadline (5 s) and the runner's default (5 s) — and
  only the shortest is named in the failure message. The test now passes `20_000` explicitly.

#### The smaller lesson

The gate caught this because it ran the suite a second time and compared the counts. A single green
run would have closed the stage with a one-in-three hang shipped, and the hang is in the *verification*
path — the code that exists to make the export trustworthy. Evidence that is only collected once
says nothing about the runs it did not see.

### 4.9 Smaller ones

- **The panel hardcoded `scale: 1`**, so the 4K requirement was unreachable from the UI. There is now
  a size selector listing resulting pixel dimensions ("3840 × 2160 (4K from 1080p)") rather than
  factors, because the number that matters is the one in the file.
- **The worker's `rasterise` needed `bytesPerRow` padded to 256** and the padding stripped before
  transfer; without the strip, a 100-pixel-wide tile would have come back with 156 bytes of garbage
  per row.
- **`isConfigSupported` throwing** is reported as "capabilities could not be determined" and no video
  buttons are offered. Falling back to "assume VP9 works" would move the failure to the click.

## 5. Measurements

All numbers below are from SwiftShader (software WebGPU) in a headless container. They are valid for
correctness and for relative comparisons; they are **not** hardware performance figures.

### Tiled export, 1920×1080 in 12 tiles (`TILED|`)

```
seams:  ok true, meanAbsError 0.000276, worstSeamError 0,
        worstOverallError 198, uncoveredPixels 0, seamBand 2,
        differingPixels 8, verdict "edge-coverage",
        worstPixel {x 501, y 152, error 198, distanceToSeam 10}
memory: peakBytesObserved 2099200, bytesFullFrame 8294400,
        peakFractionOfFullFrame 0.25309, tilesPlusOverhead 2.00195,
        aliveAfterTiling 3, releasedAfterwards true, wallMs 86
still:  pngBytes 48161, verified true, meanAbsError 0
video:  frames 6, bytes 27067, perFrameEncodeMs 44.8
deviceLimit 8192
```

The eight differing pixels are the anti-aliased edge of a rotated rectangle: a triangle's edge is
sampled at different sub-pixel positions in a 512×512 viewport than in a 1920×1080 one. The seam
band is exactly zero, and the verdict says `edge-coverage` rather than claiming pixel identity.

### True 4K, 3840×2160 in 12 tiles of 1024² (`TRUE4K|`)

```
seams:  ok true, meanAbsError 0, worstSeamError 0, worstOverallError 0,
        uncoveredPixels 0, differingPixels 0, verdict "identical"
memory: peakBytesObserved 8390656, bytesFullFrame 33177600,
        peakFractionOfFullFrame 0.25290, tilesPlusOverhead 2.0005,
        aliveAfterTiling 3, releasedAfterwards true, wallMs 145.7,
        msPerTile 12.14
pngBytes 154451
```

At this tile size the stitched frame is **pixel-identical** to a single-pass reference. Peak memory
is 25.3% of one full-frame colour attachment.

### Colour against the independent CPU compositor (`COLOUR|`)

```
mean 0.008198/255, max 215, differing 16, edge 16, flat 0, centre [72, 77, 230]
```

All sixteen differences are on colour transitions (one-pixel raster-rule variance). **Zero**
differ in a flat region — which is the assertion, because a transfer-function error has no geometric
explanation. With the double encode reintroduced as a control, the same check reports
`248 652` flat-region differences and a mean of `53.30`; with the fix it reports `0` and `0.008`.

### Video, verified by decode (`VIDEO|`)

```
frames 24, bytes 6742, chunks 24, peakInFlight 1, digest c7645495,
decodedSamples 3, worstPixelError 2.58, encodeMs 474
```

24 frames, 24 chunks, one frame in flight at a time — the backpressure bound.

### Capabilities (`CAPS|`)

```
vp8 true, vp9 true, av1 true, h264 false  ("No h264 container is implemented by this exporter.")
opus true, aac false  ("No aac container is implemented by this exporter.")
combinations: 6 (webm × {vp8, vp9, av1} × {no audio, opus})
```

### Audio/video sync, on a real export from the running application (P5b)

A 300-frame 1920×1080 VP9 + Opus file exported through the UI, then verified:

```
measured: videoFrames 300, audioFrames 501, durationMs 10000,
          width 1920, height 1080, byteLength 99690
PASS  audio and video start together
      first audio packet at 0.0 ms, first video frame at 0.0 ms (delta 0.0 ms, tolerance 33.3 ms)
PASS  audio covers the picture
      last audio packet at 10000.0 ms, last video frame at 9967.0 ms (delta 33.0 ms, tolerance 66.7 ms)
```

**What this establishes and what it does not.** It establishes that the two tracks are on the same
time base at the container level: same start, same span. It does **not** establish sample-accurate
sync, because this build has no Opus decoder to decode both tracks and cross-correlate them. That
limitation is stated in the check's own documentation rather than left for a reader to assume
otherwise. The control is a unit test that shifts the audio track by 333 ms and requires the check to
fail, and one that shifts it by 10 ms and requires it to pass.

### App export timings (SwiftShader, one core of a shared container)

| Job | Result |
| --- | --- |
| Still, 1920×1080 | 354–398 ms, 37.8–40.7 kB PNG |
| Still, 3840×2160 (scale 2) | produced, 3840×2160 confirmed from the PNG header |
| Video VP9, 300 frames, no audio | 13.7 s in the e2e suite |
| Video VP9 + Opus, 300 frames | 14.2 s, 97.4 kB |

## 6. Acceptance list

| # | Requirement | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Renders from the document through the evaluator, never the viewport | **Yes** | `frame-source.ts` has no canvas and no clock; gate claim |
| 2 | Export uses the preview's own device | **Yes** | `rasterise` protocol message; app calls the worker; no device on the main thread |
| 3 | Still (PNG), sequence, video (WebM) | **Yes** | e2e 7/7; `export.spec.ts` 9/9 |
| 4 | 4K / tiled export with seam verification | **Yes** | `TRUE4K|` `differingPixels 0`; e2e 4K test reads a 3840×2160 PNG header |
| 5 | Peak memory proportional to a tile | **Yes** | 25.3% of the frame; `tilesPlusOverhead 2.00`; `aliveAfterTiling 3` |
| 6 | Colour correctness against an independent reference | **Yes** | `flat 0`; control reproduces 248 652 flat differences |
| 7 | Audio in video export, or a stated refusal | **Yes** | Real 300-frame file with Opus; absent bed → failed job with a reason |
| 8 | A/V sync measured (P5b) | **Yes, at container level** | delta 0.0 ms; sample-accurate sync explicitly not claimed |
| 9 | Progress from completed work | **Yes** | `fraction = completedUnits / totalUnits`; bar width is that fraction |
| 10 | Queue survives a reload; running becomes cancelled | **Yes** | 3 queue tests; e2e reload test |
| 11 | Every offered format is measurable (OQ-5) | **Yes** | Panel renders measured combinations only; H.264/AAC named as unavailable |
| 12 | No MP4 claim | **Yes** | No MP4 writer; absence stated in capabilities and the panel |
| 13 | Cancellation | **Yes** | `cancel` aborts the frame loop; cancelled job keeps its progress |
| 14 | Skipped layers reported, not hidden | **Yes** | `job.skippedLayers`, surfaced in the panel row |
| 15 | A verification step can never hang a job | **Yes** | flush + per-frame deadline; `export-verify-flush` 4/4; 35 consecutive green runs of the export spec |

## 7. What was not built, and why

- **MP4.** No H.264 or AAC encoder exists in this environment (measured, `CAPS|`). A writer for a
  container that could not be verified would be exactly the "label it available" failure OQ-5
  rejects.
- **Sample-accurate A/V sync.** Requires an Opus decoder, which this build does not have. The
  container-level check is stated as what it is.
- **A ZIP for image sequences.** A sequence is saved as N staggered downloads. Adding a ZIP writer
  would introduce a correctness burden of its own to hide that an image sequence is a directory's
  worth of files.
- **Resuming an export after a reload.** The page that was doing the work is gone; the encoder's
  state did not survive it. The queue reports the job as cancelled instead.
- **Background export.** Browsers do not guarantee work after the page closes, so the panel says so
  in the place where the assumption would otherwise form.

## 8. Known limitations

- **Exports compete with the preview for one device.** That is the consequence of the single-owner
  rule, and it is the honest trade: the alternative is a second device, which the boundary test
  forbids. A long export visibly affects preview responsiveness on a software rasteriser.
- **Sequence export keeps delivered files in memory** for the life of the session (up to `clear`).
  The sink exists precisely so this can later become an OPFS write without changing the runner.
- **Resampling in the mixdown is nearest-neighbour.** Adequate for a 44.1 → 48 kHz mixdown, and
  stated rather than presented as mastering.
- **Frame rate is the composition's**, stored as a rational pair; an export cannot re-time.
- **Software-renderer numbers.** Every timing in §5 is SwiftShader, in a container, and should not be
  read as hardware performance.
