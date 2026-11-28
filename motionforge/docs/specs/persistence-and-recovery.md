# Persistence, journal and the `.mfproj` package

Stage 5 specification. Written before the implementation, and the implementation is
checked against it.

Three decisions are already made by the owner and are not revisited here:

- **OQ-6 option (c)** — a project library *and* a portable `.mfproj` package.
- **OQ-8 option (a)** — undo history is **session-only**; a reload starts a new undo
  session.
- **OQ-4 option (b)** — scoped video import through WebCodecs: import and frame
  source only.

## 1. What is authoritative

```
canonical document  ──(save)──▶  project record  ──▶  IndexedDB
        │                                              (durable, async)
        └────────(export)──▶ .mfproj package  ──▶  file on disk
```

The **canonical document** (`ProjectDocument`, schema v3) is the persistent source
of truth. Everything else is a cache, an index, a journal, or a transport:

| Artefact | Authority | Rebuildable |
|---|---|---|
| Canonical document | **source of truth** | — |
| Project metadata (library row) | derived index | yes, from the document |
| Autosave journal | recovery aid | no (it is the only copy of unsaved work) |
| Asset bytes | portion of the project | no |
| `.mfproj` package | transport of the above | not applicable |

The render IR is **never** persisted. It is derived by the evaluator and is
regenerable, so storing it would create a second source of truth that can disagree
with the document.

## 2. Storage layout

### 2.1 Adapters (`@mf/persistence`, L2)

The package stores **opaque values under opaque keys** and knows nothing about
documents. It gains two capabilities it does not have today:

1. **A byte store.** Asset bytes do not belong in an IndexedDB value as base64 —
   that inflates them by a third and forces the whole thing through a JS string.
   `ByteStore` is a separate port with `put/get/delete/list/estimate` over
   `Uint8Array`.
2. **An OPFS implementation**, used only where it is justified: large immutable
   blobs (image and video bytes). Metadata, documents and journals stay in
   IndexedDB, which has transactions, and therefore ordering.

The choice of backend per artefact is fixed, not adaptive:

| Data | Backend | Why |
|---|---|---|
| Project documents | IndexedDB | transactional, small, updated often |
| Project metadata index | IndexedDB | same transaction as the document |
| Autosave journal | IndexedDB | needs ordered commits and atomic append |
| Asset metadata | IndexedDB | small, queried by id |
| Asset **bytes** | OPFS when available, IndexedDB blob otherwise | large, immutable, written once |
| `.mfproj` | `Blob` handed to the user | not storage |

If OPFS is unavailable the asset bytes fall back to IndexedDB and the UI says so.
Nothing silently pretends the bigger store exists.

### 2.2 Key layout

```
mf/meta/v1                              schema marker + layout version
project:<projectId>                     canonical document (JSON text)
project-meta:<projectId>                { name, counts, sizes, schemaVersion, updatedAt }
journal:<projectId>:<seq>               one autosave commit (JSON text)
journal-head:<projectId>                { seq, at, docHash, docId }  last committed entry
asset-meta:<assetId>                    AssetRecord (JSON)
asset-bytes:<assetId>                   bytes (OPFS file or IDB blob)
recovery:<projectId>                    last completed recovery { journalSeq, at }
```

Every key is namespaced and version-tagged. A layout change bumps `mf/meta/v1` and
runs a migration; it never guesses at the meaning of unknown keys.

## 3. Journal and crash recovery

### 3.1 The problem being solved

A save writes one document record. If the tab is closed, the machine sleeps, the
browser kills the page, or the write is interrupted, everything since the last save
is gone. The journal exists to bound that loss to one autosave interval.

### 3.2 Design

The journal is an **append-only sequence of commits**, one per autosave:

```
journal:<id>:1   { seq:1, at, docHash, document }
journal:<id>:2   { seq:2, at, docHash, document }
...
journal-head:<id> { seq:N, at, docHash }
```

Ordering rules, each of which exists because of a specific failure:

1. **Write the entry, then the head.** A head that names a missing entry is
   impossible if the entry lands first. The reverse order can leave a head pointing
   at nothing, and a recovery then "restores" a document that was never written.
2. **A commit is valid only if its `docHash` matches the hash of its document.** A
   torn write inside IndexedDB is unusual, but a corrupt or hand-edited store is
   not, and a hash is cheap.
3. **Only the highest valid contiguous prefix is recoverable.** If entries 1–7 are
   valid and entry 8 is corrupt, recovery offers entry 7 and reports that entries 8+
   were discarded. It never silently skips a hole and calls a later entry "latest".
4. **Entries are pruned after a successful save.** The save supersedes them; keeping
   them wastes quota and makes "recover" ambiguous.
5. **The journal is bounded.** If a document is 4 MB and autosave runs every 30 s,
   an unbounded journal is a quota bomb. The cap is a byte budget
   (`JOURNAL_MAX_BYTES`), pruned oldest-first, with at least the newest entry kept.

### 3.3 Recovery flow

```
discover  →  preview  →  complete | discard
```

- **Discover**: on opening a project, if `journal-head` names a sequence with a
  valid entry whose `docHash` differs from the saved document, recovery is
  *offered*. It is never applied silently: the user is told what will be restored
  and from when.
- **Preview**: name, updated time, layer count, and a summary of what differs. No
  pixel rendering, so it works with the renderer in any state.
- **Complete**: the recovered document is adopted into the session as **dirty** —
  not saved. Choosing to recover must not silently overwrite the last good save; the
  user still decides when to persist.
- **Discard**: journal entries for that project are removed and the saved document
  wins.

### 3.4 Project-vs-journal disagreement

A journal entry is only recoverable if its document still belongs to the project
being opened (`document.id` matches). If it does not, the entry is reported as
foreign and discarded rather than offered — a journal that survived a "delete and
reimport" must not resurrect the deleted project.

### 3.5 Corrupt journal

Three distinct cases, each reported differently:

| Case | Detection | Response |
|---|---|---|
| Unparseable entry JSON | `JSON.parse` throws | entry discarded, counted, reported |
| Hash mismatch | recomputed hash ≠ recorded | entry discarded, reported as corrupt |
| Head names a missing entry | entry lookup returns nothing | head ignored, previous prefix used |

In no case does a corrupt journal prevent the project from opening. The journal is
an aid; it must never become a failure mode for the document it protects.

### 3.6 Stale temp cleanup

Saves stage to a `*.tmp` key and promote it. If the process dies between stage and
promote, the temp key is orphaned. A sweep on store open deletes temp keys older than
one hour. Nothing else uses the `.tmp` suffix.

### 3.7 Journal migration

Journal entries carry `layoutVersion` and `schemaVersion`. An entry from an older
schema goes through the same `migrateToCurrent` path as a saved document. An entry
from a **newer** schema is not migrated and not guessed at: it is reported as
unsupported and left on disk until the build that can read it runs.

## 4. The `.mfproj` package (OQ-6 option (c))

### 4.1 Format

A `.mfproj` file is a **ZIP archive** with a documented layout. ZIP is chosen because
it is inspectable with unzip, `fflate` is already available in the dependency tree,
and the alternative — a bespoke container — would be exactly the "undocumented
proprietary binary format" the brief rules out.

```
manifest.json          see §4.2
document.json          the canonical document, serialised exactly as saved
assets/<assetId>       one file per asset, bytes as-is
fonts/<fontId>         one file per embedded font
thumbnail.png          optional library preview, 512px on the long edge
```

Rules:

- `document.json` is the canonical document, byte-for-byte what
  `serializeProject` produces. No transformation on export or import, so a package
  round trip is provably lossless and diffable.
- Every file listed in `manifest.json` must exist, and every file present must be
  listed. Both directions are validated; an unlisted extra file is an error, not a
  bonus.
- **No undocumented binary format.** Everything a reader needs is in
  `manifest.json`, and this document.

### 4.2 Manifest

```jsonc
{
  "kind": "motionforge.package",
  "formatVersion": 1,
  "schemaVersion": 3,
  "createdAt": "2026-10-31T08:00:00.000Z",
  "producer": { "name": "MotionForge", "version": "0.1.0" },
  "project": { "id": "...", "name": "...", "updatedAt": "..." },
  "checksums": {
    "algorithm": "sha256",
    "files": { "document.json": "<hex>", "assets/abc": "<hex>" }
  },
  "assets": [
    { "id": "abc", "path": "assets/abc", "mimeType": "image/png",
      "bytes": 12345, "width": 800, "height": 600,
      "colourSpace": "srgb", "hash": "<hex>" }
  ],
  "fonts": [
    { "id": "f1", "path": "fonts/f1", "family": "...", "style": "normal",
      "weight": 400, "licence": "OFL-1.1", "embedding": "installable" }
  ]
}
```

`checksums.algorithm` is recorded so a future change is detectable rather than
assumed. A reader that does not know the algorithm refuses the package with a clear
message instead of skipping verification.

### 4.3 Validation on import

In this order, stopping at the first failure, each with its own message:

1. ZIP parses at all (`not a package`)
2. `manifest.json` present and parses (`unreadable manifest`)
3. `kind` and `formatVersion` supported (`unsupported package version`)
4. Every manifest file present in the archive (`missing file in package`)
5. Every checksum matches (`checksum mismatch — this file has been modified or damaged`)
6. Every archive file is listed in the manifest (`unexpected file in package`)
7. `schemaVersion` ≤ current, or migratable (`unsupported document version`)
8. `document.json` passes `validateProjectDocument` (`invalid document`)
9. Asset ids referenced by the document exist in the package (`missing asset`)

A package that fails validation is not partially imported. The import is atomic: it
either produces a project or it produces an error, and it never leaves a half-written
project in the library.

### 4.4 Package does not contain

Session state, undo history, selection, zoom, playback position, preview quality,
backend tier, or any GPU/presentation preference. Those are **session or application
properties** and must never become document or package properties.

## 5. Undo history (OQ-8 option (a))

Undo is **session-only**. The history stack lives in memory in the editor; it is:

- not written to IndexedDB,
- not written into the journal,
- not written into `.mfproj`.

Reloading the page starts a new undo session, and the Stage 5 tests assert the
absence rather than the presence: a saved document and a package must both contain
no trace of undo state, and reopening a project must yield an empty history.

The consequence is stated in the UI: closing a project discards its undo history.
That is the approved trade-off.

## 6. Assets

### 6.1 Images

Import pipeline:

```
file → sniff real type → capability probe → dimension limit → decode
     → identity hash (dedupe) → metadata record → optional thumbnail
```

- **Sniffing, not trusting the extension.** The first bytes decide the format; a
  `.png` that is a JPEG is imported as a JPEG, and a file that is neither is
  rejected with its actual type named.
- **Capability probe.** `createImageBitmap` is attempted for the format before the
  file is accepted. A browser that cannot decode WebP must say so at import, not
  produce a broken layer later.
- **Limits before allocation.** Width × height is checked against
  `COMPOSITION_LIMITS.maxImagePixels` and the file size against the store's budget
  *before* decoding, because a 20000×20000 PNG will exhaust memory during decode and
  the failure is not recoverable in the page.
- **Colour interpretation.** An embedded ICC profile is **reported, not applied**.
  Applying arbitrary profiles needs a colour-management engine this build does not
  have; the asset is tagged `srgb` (assumed) or `unknown-profile` (reported). The
  UI says which. An image is never silently reinterpreted as something it is not.
- **Identity.** SHA-256 of the bytes. Importing the same file twice yields one
  asset, and the second import is reported as a duplicate rather than silently
  ignored.
- **Asset → layer.** Produces a layer that references the asset id. The document
  stores the **reference**, never the bytes.

### 6.2 Fonts

- Metadata: family, style, weight, and licence/embedding information where the font
  file provides it (name table). Where it does not, the fields are `unknown` and the
  UI says so — it does not invent "licensed".
- **Registration and disposal.** importing a font registers a `FontFace` for preview;
  removing it unregisters and disposes. A font removed from the document must not
  stay registered.
- **Portability.** A font is embedded in a package **only** if its embedding
  permission allows it. A font flagged `restricted` is referenced by name in the
  package and **not** embedded; opening that package elsewhere shows a missing-font
  state naming the font, rather than substituting a different face silently.
- **Missing font.** Text layers referencing an unknown family render with the
  documented fallback and are reported in the reference renderer's `skipped[]`.

### 6.3 Video (OQ-4 option (b)) — scope boundary

**In scope:** detecting file type and container, capability-probing a video decoder,
reading metadata (dimensions, duration, frame rate), and decoding **one chosen
frame** at a given time as an image source. Frames are a deterministic function of
the requested time.

**Out of scope, and stated as such in the UI:** playback, transport controls,
trimming, keyframe extraction over ranges, audio, and any editing of video
timelines. This is an import and frame-source capability.

- **Capability detection.** `VideoDecoder.isConfigSupported` per codec. The result
  is reported as a matrix, not a single yes/no: a browser may support H.264 and not
  VP9, and the user is told which.
- **Deterministic frame selection.** A requested time maps to the nearest
  *presented* frame at or before it, using the decoder's timestamps, not wall-clock
  ordering.
- **Bounded frame cache.** A small LRU (default 8 frames) keyed by asset + time.
  Eviction is by count and by a byte budget, and both are reported.
- **Memory pressure.** A decode that would exceed the budget is refused with a
  message rather than throwing an allocation error inside the decoder.
- **Cancellation.** A superseded request aborts the decode loop; the decoder is
  closed and its queue is drained. No leaked `VideoFrame`s: every frame is closed
  in a `finally`.

## 7. Failure reporting

Every failure listed in the brief must produce an actionable sentence. The rule is
that the message says **what happened, what it means, and what the user can do** —
not an error code alone and never a silent no-op.

| Situation | Message shape |
|---|---|
| Quota exceeded | "There is not enough browser storage to save this project (needed ~N MB, N MB available). Delete a project or export and remove assets." |
| Permission denied / private mode | "This browser is blocking local storage, so projects cannot be saved here. Export a `.mfproj` file instead." |
| Eviction | "The browser removed this project's data to reclaim space. It is not recoverable; import a `.mfproj` backup if you have one." |
| OPFS unavailable | "Large-file storage (OPFS) is unavailable; assets are stored in the smaller database instead and the project limit is lower." |
| Interrupted write | "The save was interrupted. Your last autosave is available to restore." |
| Corrupt document | "This project's data is damaged and cannot be opened." + first validation issue |
| Missing asset | "This project refers to an asset that is not in its package: `<id>`." |
| Unsupported version | "This package was made by a newer MotionForge (format v2); this build reads up to v1." |
| Migration failed | "This project uses schema v2 and could not be upgraded: <reason>." |
| Unsupported codec | "This video uses HEVC, which this browser cannot decode. Supported here: H.264, VP9, AV1." |

**No message promises permanent storage.** The library shows the storage backend and
the estimated quota, and the wording is "stored in this browser", never "saved
forever".

## 8. What the code will not do

- No UI component calls `indexedDB`, `navigator.storage`, or `showOpenFilePicker`
  directly. Everything goes through `@mf/project-store` behind interfaces.
- `@mf/persistence` never imports `@mf/doc` (already enforced).
- Nothing writes session state into the document, the journal, or the package.
- No undocumented binary container.
- No silent approximation of an unsupported image, font or codec.
- No claim of durability that the browser does not provide.
