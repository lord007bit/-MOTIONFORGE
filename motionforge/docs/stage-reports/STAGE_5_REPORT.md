> Historical snapshot; not current release acceptance. See [current Stage 12 status](../stage12/STAGE12_IMPLEMENTATION_REPORT.md).

# Stage 5 — Projects, Portability and Recovery

> **Retrospective note (added 2026-11-02, Correction Stage 2).** This report was written before
> the acceptance rubric was applied to any stage. Its status line means "the stage's own gate
> checklist had a passing test for each item", not "the feature is user-visible and correct" —
> those turned out to be different claims. Behaviour holds. "Verified" refers to fixture-driven tests, which for a rendering engine is close to the right evidence.
>
> See `docs/STAGE_REPORTS_RETROSPECTIVE.md` for what this stage scores with the rubric applied,
> and `docs/audit/ACCEPTANCE_SCORECARD.md` for the procedure. **The report body below is
> unedited**: a stage report is a record of what was believed at the time.


**Status: complete and verified.**
Gate: `tsc` 0 errors · **713/713** unit+integration · **53/53** e2e · **35/35** GPU ·
`lint:layers` clean · build 358.92 kB / 114.81 kB gzip.

Scope was fixed by three earlier decisions and is not re-opened here: **OQ-6(c)** a
project library plus a portable `.mfproj` file; **OQ-8(a)** undo history is
session-only; **OQ-4(b)** scoped video import via WebCodecs.

---

## 1. What a user can now do

| | Where | Verified by |
|---|---|---|
| Save a project, reload the page, reopen it with its layers and animation intact | Save button / `project.open` | `workflow.spec.ts` step 10, `persistence.spec.ts` |
| Keep unsaved work safe and get it back after a crash | automatic; offered in the Media panel | `persistence.spec.ts` recovery tests |
| Export a project to a file and import it on another machine | Export / Import on the Projects panel | `persistence.spec.ts` (origin storage wiped between the two) |
| Duplicate, delete (confirmed) and rename a project | Projects panel row actions | `ProjectPanel` + `recovery.test.ts` |
| Import an image, see its real dimensions and colour-profile status | Media panel | `persistence.spec.ts` |
| Place an imported image on the canvas and see it rendered by the GPU | "Place" in the Media panel | `persistence.spec.ts` "the placed image reaches the GPU preview" |
| See where data is stored, how much space is left, and that storage is not permanent | Media panel → Storage | `persistence.spec.ts` "storage health is reported" |

---

## 2. Architecture

```
apps/motionforge  ── UI, transport binding (download / file input), decode cache
       │
project-store     ── repository · session (autosave, recovery, save-as, import) ·
       │             asset store · recovery · .mfproj package · zip · image sniff ·
       │             media (decode, video capability)
       │
persistence (L1)  ── StorageAdapter (records) · ByteStore (payloads) · journal ·
       │             SHA-256 · failure classification · fault injection
       │
core / ir / doc   ── error codes, IR v2 `ImageNode`, schema v3 with `assets`
```

**Layering rule that shaped this stage:** `persistence` is L1 and may not import
`packages/domain/`. Journal entries therefore stay opaque strings and every
`.mfproj` semantic lives in `project-store`. `lint:layers` enforces it.

### Storage

*Records* (`StorageAdapter`) hold documents, metadata and journals as strings.
*Bytes* (`ByteStore`) hold asset payloads, never base64 in a record.
`createByteStore()` walks **OPFS → IndexedDB → memory**, probing OPFS with a real
write rather than trusting `navigator.storage.getDirectory()` to exist. Every step
down is reported in the UI as a sentence, not a hidden fallback.

### Autosave and recovery

Write path: `journal:<id>:<seq>` first, then `journal-head:<id>` — a head that
points at a missing entry is recoverable, an entry with no head is invisible.
1200 ms debounce after the last change; cleared only after a **successful** save.

`replay()` walks the whole sequence and judges **each entry on its own** hash and
parse. Entries are complete snapshots, so a hole left by ordinary byte-budget
pruning must not hide the intact newer entry — a contiguity-based early exit made
"one deleted middle entry" look like "nothing recoverable". That bug existed and is
now a regression test.

Opening a project is when recovery is offered (not at boot: a stale journal for a
project the author has moved on from should never appear). Accepting restores the
document **dirty**; declining discards the journal so the offer does not return.

### The `.mfproj` file

A stored ZIP (no dependency available, so the writer is in-repo) containing
`manifest.json`, `document.json` (byte-identical to `serializeProject`),
`assets/<id>`, `fonts/<id>`, `thumbnail.png`. Import runs a nine-step validation
ladder ending in full document validation; ZIP64, encryption, non-SHA-256
checksums, unlisted files and newer format/schema versions are refused with a
message naming the actual problem. `packageFileName` reduces to `[A-Za-z0-9_-]`,
which matters because `..` survives most naive filters.

Import is **copy by default** — a file the user opened must not overwrite a
project — and never touches the open document.

### Images

`detectImage` reads the header (PNG/JPEG/GIF/WebP/AVIF/BMP), `checkImageImport`
refuses on dimensions/pixels/bytes **before** any decode, `decodeImage` then goes
through `createImageBitmap` + an `OffscreenCanvas`. Limits come from
`IR_LIMITS.maxImagePixels` (40 MP) rather than a private constant, so the importer
and the renderer cannot drift apart. An embedded ICC profile is reported and the
image is rendered as sRGB — documented behaviour, so it is **not** a warning.

### Video (OQ-4 b)

In scope, and working: container detection from leading bytes, `mvhd`/`tkhd`
parsing for duration and dimensions, and a per-codec capability matrix via
`VideoDecoder.isConfigSupported`.

**Not in scope, and said so in the UI:** frame extraction. `EncodedVideoChunk`
needs encoded samples, which needs a container demuxer; a half-written one returns
frames from the wrong timestamp *silently*, which is the worst possible failure for
a frame source. The capability text in the app states the limitation rather than
implying playback exists.

---

## 3. Defects found and fixed while testing

Each was a real behavioural bug, not a test adjustment:

1. **The render compiler dropped every image layer.** The root dispatch whitelist
   did not include `kind === 'image'`, so a placed image produced
   `UNSUPPORTED_NODE`. Correct behaviour from the compiler (it reported rather than
   skipped), wrong whitelist.
2. **`open()` never looked for a recovery.** The offer could only appear if the UI
   called `checkRecovery` explicitly — which it did not. Recovery is now part of
   opening, and `checkRecovery` delegates to the same function.
3. **Importing a package replaced the open document**, discarding unsaved work on
   an action that never mentioned "open". Import now only stores the project.
4. **Hidden file inputs had no accessible name.** The accessibility scan caught
   them; both now carry `aria-label`.
5. **Two controls shared the accessible name "Layers"** (the rail button and the
   panel it opens). The rail entry is now "Layers panel" — an ambiguity for screen
   readers before it was one for tests.
6. **`LayersPanel` was destroyed** when `ProjectPanel.tsx` was rewritten. Recovered
   verbatim from the previous build's source map and moved to its own file.

---

## 4. Deliberate limitations

* **Undo history does not survive a reload** (OQ-8 a). Restoring a recovery gives
  a document with an empty undo stack.
* **Storage is not permanent.** Browser storage can be evicted; the panel says so
  permanently, and export is the only guarantee.
* **Fonts are persistence-only.** The evaluator skips text layers, so importing a
  font changes nothing on the canvas yet.
* **No thumbnail is rendered** into the package: the field is supported on read and
  omitted on write when absent. Packages therefore open fine but show no preview in
  a file browser.
* **Video frames are not extracted** (above).
* **No image downscaling on import.** A 39 MP file is stored at full size; the
  pixel limit is a ceiling, not a resampling policy.
* **One journal per project, retained after export/import.** Nothing prunes old
  journals other than a successful save or an explicit decline.

---

## 5. Test inventory added in Stage 5

| File | Tests | Focus |
|---|---|---|
| `tests/unit/journal.test.ts` | 20 | ordering, gaps, corrupt entries, head dangling, concurrency |
| `tests/unit/package.test.ts` | 25 | stored-ZIP codec (incl. foreign deflate), round trip, 9-rung validation |
| `tests/unit/recovery.test.ts` | 28 | autosave, discovery, accept/decline, save-as/duplicate/delete, undo session-only |
| `tests/unit/assets.test.ts` | 26 | format sniffing, dedupe, rollback, quota, image layers in doc/validation |
| `tests/unit/image-render.test.ts` | 18 | reference rendering parity, opacity, effects, masks, `ImageOp` compilation |
| `tests/unit/media-and-import.test.ts` | 13 | import copy vs replace, container/codec detection, missing-asset export |
| `tests/integration/assets-roundtrip.test.ts` | 5 | bytes + hash survive a reload; journal cleared by save |
| `tests/e2e/persistence.spec.ts` | 7 | save/reload, crash recovery, decline, portable file, image import, GPU render |

**Counts:** 713 unit+integration across 30 files; 53 e2e; 35 GPU.

---

## 6. Not done, and why it is not pretended otherwise

* **Recovery has no diff.** The banner states timestamps and a layer count; it does
  not show what changed. Writing a scene diff that is trustworthy is its own task.
* **No cross-tab coordination.** Two tabs editing one project will autosave over
  each other's journals. There is no lock, and the UI does not imply one.
* **No storage cleanup UI.** Usage is displayed; eviction of orphaned asset bytes
  is left to the browser.
