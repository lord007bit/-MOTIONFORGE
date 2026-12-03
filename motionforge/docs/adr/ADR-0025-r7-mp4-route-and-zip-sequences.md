# ADR-0025: R7 MP4 route (in-house ISO-BMFF muxer) and ZIP image sequences

Status: **accepted (2026-12-02)**, R7. It answers plan decisions C2 (MP4 route, spike then ADR),
C3 (codec by capability), C4 (ZIP writer) and D3/D7 (what MP4 may contain; how H.264 is tested).

## Context

Before R7, MotionForge exported WebM (VP8/VP9/AV1 + Opus) and PNG/JPEG stills and sequences
saved one file at a time (GAP-09). MP4 is what most people and most upload sites expect, and a
300-frame sequence as 300 downloads is unusable.

WebCodecs encodes; it does not write containers. The app already owns its WebM writer
(`webm.ts`) and its read-back verifier (`webm-read.ts`, `verify.ts`), so an MP4 route has to fit
the same verify-before-deliver pipeline.

### What this browser encodes (measured, Chromium 147 used by CI, 1920 × 1080)

| Codec string | `VideoEncoder` / `AudioEncoder.isConfigSupported` |
|---|---|
| `avc1.640028` (H.264 High 4.0), `avc1.4d0028` (Main 4.0) | yes |
| `avc1.42001f` (Baseline 3.1) | no, not at 1080p |
| `vp09.00.40.08`, `av01.0.08M.08`, `vp8` | yes |
| `hvc1…` (HEVC) | no |
| `mp4a.40.2` (AAC-LC) | **no** |
| `opus` | yes |

So on this build H.264 encodes but AAC does not; branded Chrome adds AAC (and H.264 with the
platform encoder). Plan D7 had expected H.264 to be missing from the CI build. It is present,
so real H.264 output is tested end to end. AAC is the codec that has to be tested with stubs.

## Decision 1 (C2): an in-house muxer, not Mediabunny

The spike compared writing MP4 ourselves with [Mediabunny](https://mediabunny.dev) 1.66.5.

| Criterion | In-house (`mp4.ts` + `codec-config.ts`) | Mediabunny 1.66.5 |
|---|---|---|
| Decode-back correctness | Every combination below is decoded by Chromium's own `<video>` and by `verifyVideo` (frame count, uniform timestamps, duration, first/middle/last frame MAE ≤ 12) in unit and e2e tests | Well tested upstream; we would still need our own read-back |
| Bundle size (minified / gzip) | muxer 12 008 / 4 637 B; muxer + reader 19 029 / 7 233 B | 136 654 / 34 969 B (tree-shaken MP4 output only) |
| Licence | the project's own | MPL-2.0 (file-level copyleft; acceptable but a notice and a boundary to keep) |
| Maintenance | ~1 000 lines we own: `ftyp`/`moov`/`mdat`, `avcC` from the encoder, `vpcC`, `av1C`, `dOps`, `esds`; no fragmented output, no B-frames | an active upstream with its own release rhythm; API changes to follow |
| Ownership of verification | the same reader (`mp4-read.ts`) parses what the writer wrote, and is tested independently on hand-built and browser-made files | a second parser would still be needed for verification |

The deciding points: the export needs a reader anyway (R7.3 read-back), the subset we write is
small and fully specified (one video and at most one audio track, no reordering, progressive), and
the in-house route is about 7× smaller after gzip. Mediabunny remains the fallback if a later
stage needs fragmented MP4, B-frames, or MOV/MKV output.

### The file layout

- **Progressive, moov-first ("faststart").** The export holds the encoded file until it is
  verified, so a fragmented file gains nothing; moov-first plays everywhere, including players and
  sites that handle fragmented files poorly.
- **Timing.** Video timescale 90 kHz (exact for 24/25/30/50/60 and 29.97 = 3 003 ticks); audio
  timescale = sample rate. Decode order must equal presentation order (no `ctts`); none of the
  encoders reorders, and a chunk that would need reordering is refused with a sentence.
- **Opus** gets an edit list skipping its pre-skip, so the first audible sample lines up with frame 0.
- **Brands.** `isom` major; compatible `isom`, `iso2`, `mp41`, plus `avc1` for H.264 and `av01` for AV1.

## Decision 2 (C3, D3): the codec follows the capability matrix

- **Video in MP4:** H.264 first, then AV1, then VP9, the first that `isConfigSupported` accepts at
  the export's size. AV1 and VP9 in MP4 are standard (ISO-BMFF bindings) and acceptable (D3).
- **Audio in MP4:** AAC when it encodes, else Opus in MP4. On the CI build that means Opus.
- **WebM stays the default** (risk listed in the plan): it encodes on every build that has
  WebCodecs at all.
- **VP8 in MP4** and **AAC in WebM** are not written by this exporter; the dialog shows them as
  unavailable with the reason ("VP8 cannot be written to MP4 by this exporter.").
- The export dialog shows the whole matrix ("What this browser can encode"): every
  container × codec row with its measured result, and each unavailable option is disabled with the
  browser's reason ("The browser reported mp4a.40.2 as unsupported.").

### Testing what this build cannot encode (D7)

- AAC: unit tests feed the muxer real AAC-LC frames and an `AudioSpecificConfig` built per ISO
  14496-3 and check `esds` and the sample table; the capability and form tests stub
  `AudioEncoder.isConfigSupported` both ways (supported → AAC selected for MP4; unsupported →
  disabled with the reason, Opus chosen).
- H.264 *is* encodable here, so it is tested for real (e2e J3/J5 MP4, work-area MP4) as well as
  with stubs for the "not available" path.

## Decision 3 (C4): ZIP sequences, STORE only, written as they render

- **In-house STORE writer** (`zip.ts`, 6 694 B min / 2 617 B gzip with reader and CRC-32). PNG
  and JPEG are already compressed, so DEFLATE would buy a few per cent for a compressor in the
  bundle and CPU per frame.
- **Real sizes and CRCs in the local headers** (every entry is complete before it is written), no
  data descriptors.
- **ZIP64 only when required:** an offset past 4 GiB − 1 or more than 65 534 entries. A single
  entry ≥ 4 GiB is refused.
- **Where the bytes go (R7.4, R7.6).** Where the File System Access save picker exists, the dialog
  offers "Save to disk as it is written": the user picks the file before the render starts and each
  frame's PNG is written to it as soon as it is encoded, so memory stays flat however long the
  sequence. Elsewhere, the archive is built in memory under the existing 128 MiB export cap; past
  it the job stops with a sentence naming the cap and how many frames were done, and suggests the
  disk option, a shorter range or a smaller size.
- **Separate files (R7.6, added at R7 completion).** Where the folder picker
  (`showDirectoryPicker`) exists, a sequence of separate files can go to a folder the user picks
  before the render starts: each frame is written, closed and read back (size and digest) before
  the next is rendered, and nothing is kept for the session, so the streamed budget below applies
  to it as well. A folder that cannot be read back is noted once; a failed open or write stops the
  job with the file and the reason. Without the picker, the files stay in memory under the same
  128 MiB cap until saved.
- **Verification.** Before a ZIP is offered, the runner re-reads it (from memory, or from the file
  through `readBack`) and checks every entry's name, size and CRC.
- **Memory budget (R7.6, M-12)**, checked by `tests/perf-browser/export-memory.spec.ts` on a
  60 s 1080p sequence (1 800 frames). Main-thread heap, against the idle baseline after a GC:
  - *Streamed:* memory must not grow with the length of the sequence. At most 8 MiB (one 1080p
    frame) retained after the job; the peak in the second half of the frames at most 32 MiB above
    the first half's; peak growth at most 128 MiB. The peak is a working set of 8 MiB pixel buffers
    awaiting collection, two per frame (the rendered frame and the verification decode), not
    retained data.
  - *In memory:* the job stops at the 128 MiB cap with its sentence, or finishes with peak growth at
    most twice the cap (the chunks and the joined archive, briefly) plus the same 128 MiB working
    set, and retains the archive and nothing more (until it is saved and cleared).
  The harness's first draft asserted 64 MiB of peak growth, chosen before any measurement. The
  measured series showed that figure was a guess about garbage-collection timing, not a property of
  the design; the budget above states what M-12 requires. Measurements: `R7_RESULTS.md`.

## Consequences

- MP4 output on every build that encodes any of H.264/AV1/VP9; AAC wherever the browser can
  encode it, without code changes.
- ~7 kB gzip of container code instead of ~35 kB, and no MPL-2.0 dependency.
- We own the MP4 subset: B-frames (`ctts`), fragmented output and HEVC are out of scope and
  refused with a reason if an encoder ever produces them.
- Long ZIP sequences need the disk option to escape the in-memory cap; browsers without the save
  picker (Firefox, Safari at the time of writing) get the cap and its message.
