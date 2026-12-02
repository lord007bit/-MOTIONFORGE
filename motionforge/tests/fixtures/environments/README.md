# Environment map fixture (R6.7)

One file, as the plan allows ("one small CC0 test asset only; no asset packs", §4.2).

| File | Contents | Used by |
|---|---|---|
| `studio-small-03-256.hdr` | Poly Haven's **Studio Small 03**, reduced from 1024 × 512 to 256 × 128 by a 4 × 4 box filter in linear light, written as uncompressed Radiance RGBE (131 203 bytes). Peak radiance about 3 450 (the softboxes); mean about 1.6–2.1 per channel. | `unit/scene3d-environment`, GPU `scene3d-model` (R6.7 cases), e2e J4 (R6.7 journey) |

## Provenance and licence

- **Source:** “Studio Small 03” by Poly Haven, https://polyhaven.com/a/studio_small_03, the 1k
  `.hdr`. Licence: **CC0 1.0** (public domain dedication); no attribution is required, and this
  note is given for traceability.
- **Copy used:** the CC0 mirror in `pmndrs/assets` at commit
  `7364e7cedc15c1ddfa3d817391a32b3f2a43f1a1`, file `src/hdri/studio.hdr` (git blob
  `3565559df49fe13dece328c2118710f6770bc162`, SHA-256 `29267a4a…7224a35`). drei maps its `studio`
  preset to `studio_small_03_1k.hdr` (`pmndrs/drei`, `src/helpers/environment-assets.ts`).
- **Derivation:** `node tools/make-hdri-fixture.mjs --from <studio.hdr>` checks the source hash,
  reduces it and writes this file; the output is deterministic. `--check` verifies the committed
  file against the pinned output hash and its header, offline (the source is not committed).
