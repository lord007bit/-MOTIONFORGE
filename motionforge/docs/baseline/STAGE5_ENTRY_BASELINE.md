# Stage 5 entry baseline — Persistence & Recovery

**Date:** 2026-10-31
**Recorded before any Stage 5 code was written.**

## Repository state

- **There is no git repository in this workspace.** `git rev-parse` fails, there is
  no `.git` directory, and no commit SHA can be produced. This is stated rather than
  approximated: every "diff" in the Stage 5 report is a file inventory, and every
  use of `gitCommit` in a generated artefact is the literal string `"unavailable"`.
- Working tree: not applicable (no version control). The file system itself is the
  working tree.

## Verification at entry

| Check | Command | Result |
|---|---|---|
| Types | `npx tsc -p tsconfig.check.json --noEmit` | **0 errors** |
| Unit + integration | `npx vitest run` | **578 passed / 23 files** |
| E2E | `npx playwright test` | **46 passed / 7 files** |
| GPU | `npx playwright test --config playwright.gpu.config.ts` | **35 passed / 5 files** |
| Build | `npm run build` | clean, 306 kB (98 kB gzip) |
| Layers | `npm run lint:layers` | no dependency violations (127 modules) |
| Perf | `npm run perf` | CPU baselines in `docs/evidence/perf/perf-report.json` |

Stage 4 gate passed; `docs/STAGE4_REPORT.md` is the closure record.

## What already exists for persistence

Checked by reading the source, not by assuming the Stage 1–3 reports are accurate.

### `@mf/persistence` (L2 platform, 197 lines)

- `types.ts` — `StorageAdapter` over opaque `StoredRecord {key, value: string,
  updatedAt, bytes}`. Interface is `get`/`put`/`delete`/`list`/`clear`/`estimate`.
  It stores **strings only**; there is no byte store.
- `memory.ts` — in-memory adapter.
- `indexeddb.ts` — IndexedDB adapter, database `motionforge` v1, one object store
  `records`, `keyPath: 'key'`. `isIndexedDbAvailable()` probe. Handles
  `onsuccess`/`onerror`/`onblocked`.
- **No OPFS adapter.** No byte/binary storage of any kind.
- **No journal, no autosave, no recovery.** Grepped: no occurrence of `journal`,
  `autosave`, `recover` or `crash` anywhere in the package.
- **No quota or eviction handling** beyond `estimate()`.

### `@mf/project-store` (L3 engine, 318 lines)

- `repository.ts` — `ProjectRepository` over one storage key per project
  (`project:<id>`), containing the whole serialised document. `list`/`open`/`save`/
  `remove`/`readRaw`. Unreadable records are surfaced as an `Unreadable project`
  summary rather than throwing. Errors are mapped to `DomainError`
  (`STORAGE_QUOTA_EXCEEDED`, `STORAGE_UNAVAILABLE`, `STORAGE_FAILURE`).
- `session.ts` — `ProjectSession`: discriminated `SessionState`
  (`empty | loading | ready{document,dirty} | error`), `markDirty`/`apply`/
  `createNew`/`rename`/`open`/`save`/`listProjects`/`close`. A failed save leaves
  the document dirty. An in-flight save is refused with `CONFLICT`.
- **No save-as, duplicate, or delete-with-confirmation.** `remove` exists but no
  rename-of-id, no copying.
- **No project metadata record separate from the document.** Name, counts and size
  are derived by *parsing the whole document* on every `list()` — that is O(total
  bytes) for a library listing.
- **No versioned-document concept** beyond `schemaVersion` inside the document.

### Error codes (`@mf/core`)

`INVALID_PROJECT`, `UNSUPPORTED_SCHEMA_VERSION`, `MIGRATION_FAILED`, `NOT_FOUND`,
`STORAGE_UNAVAILABLE`, `STORAGE_QUOTA_EXCEEDED`, `STORAGE_FAILURE`, `CONFLICT`.

There is **no** code for: a corrupt archive, a checksum mismatch, an unsupported
archive version, a missing asset, a rejected import, a read-only file system, or
eviction. Stage 5 needs several of these to report failures actionably.

### Serialisation

`serializeProject` sorts keys for stable output; `deserializeProject` never throws,
refuses newer schema versions explicitly, migrates older ones, and validates.
This is reused as-is — it is the canonical document codec and Stage 5 does not
replace it.

### Document schema

v3. `ProjectDocument` has `kind`, `schemaVersion`, `id`, `createdAt`, `updatedAt`,
`name`, `compositions[]`, `colorConfig`. There is **no asset manifest, no font
record, no layer→asset reference** in the document. Stage 5 has to add them.

## Gaps Stage 5 must close

From the brief, mapped against what exists:

| Requirement | Status at entry |
|---|---|
| Storage behind platform adapters (IDB + OPFS where justified) | IDB only; no OPFS, no byte store |
| Separate metadata / canonical doc / asset metadata / asset bytes / journal / recovery info / package | **One key per project.** Everything is one blob |
| No UI component touching storage APIs | Holds today (UI goes through `ProjectSession`) |
| Project library: create/list/open/save/save-as/rename/duplicate/delete-confirm | create/list/open/save exist; save-as, duplicate, delete-confirm do not |
| Dirty state, autosave, progress/error states, metadata, versioned docs | dirty state only |
| OQ-6 (c): library + portable `.mfproj` (manifest, refs, schema version, checksums, validation, no undocumented proprietary binary) | Not started |
| OQ-8 (a): undo history session-only | Undo is already in-memory only; must be asserted and documented, not accidentally persisted |
| Journal + crash recovery (ordered commits, crash-safe sequencing, discovery/preview/completion, corrupt journal, stale temp cleanup, migration, project-vs-journal disagreement) | Not started |
| Quota/permission/eviction/OPFS-unavailable/interrupted-write/corrupt/missing-asset/unsupported-version/migration failures with actionable messages, no promise of permanence | Partial for quota only |
| Asset import: images (capability-probed formats, dimension/memory checks, metadata, decode, colour interpretation, identity/dedup, previews, asset→layer, invalid handling) | Not started |
| Fonts: family/style/weight, licensing/embedding metadata, registration/disposal, portability, missing-font handling | Not started; no `@mf/typography` package exists |
| OQ-4 (b): scoped video import via WebCodecs, capability detection, codec matrix, deterministic frame selection, bounded cache, memory pressure, cancellation, unsupported errors | Not started |

## Approved decisions carried in (not re-litigated)

- **OQ-6 option (c)** — project library **and** a portable `.mfproj` package.
- **OQ-8 option (a)** — undo history is **session-only**; a reload starts a new
  undo session.
- **OQ-4 option (b)** — scoped video import via WebCodecs, import and frame-source
  only. No video editing suite.

## Constraints that shape the design

- `@mf/persistence` must not import `@mf/doc` (enforced by
  `persistence-stores-opaque-data`). Document meaning lives in `@mf/project-store`.
- Strictly downward-only dependencies, enforced by `lint:layers`.
- The canonical document is the persistent source of truth; the IR is derived.
- Preview quality and backend tier are session properties and must never be
  written into a document or a package.
- No promise of permanent browser storage: eviction, private mode and quota
  exhaustion are normal, reportable outcomes.
