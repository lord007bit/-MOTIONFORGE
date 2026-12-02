# Environment map fixtures (R6.7, F2)

One CC0 image, as the plan allows ("one small CC0 test asset only; no asset packs", §4.2), in
the two formats the app reads; plus eight tiny synthetic OpenEXR files written in-house.

| File | Contents | Used by |
|---|---|---|
| `studio-small-03-256.hdr` | Poly Haven's **Studio Small 03**, reduced from 1024 × 512 to 256 × 128 by a 4 × 4 box filter in linear light, written as uncompressed Radiance RGBE (131 203 bytes). Peak radiance about 3 450 (the softboxes); mean about 1.6–2.1 per channel. | `unit/scene3d-environment`, GPU `scene3d-model` (R6.7 cases), e2e J4 (R6.7 journey) |
| `studio-small-03-256.exr` | The same image as OpenEXR (R6 follow-up F2): derived from the committed `.hdr` by `tools/make-hdri-fixture.mjs --exr` with three's `EXRExporter`, half-float, ZIP-compressed — the form most EXR environment maps take. Scaled by 256/255 so it reads as the app reads the `.hdr` (three's `HDRLoader` divides the RGBE mantissa by 255, Ward's decoder by 256); the two decode within 2 × 10⁻³ relative. SHA-256 `6c6d2854…a552a2`. | `unit/scene3d-environment-exr`, GPU `scene3d-model` (F2 case), e2e J4 (R6.7 journey) |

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

## OpenEXR reference files (F2)

`exr-reference-*.exr` are written by the **reference OpenEXR library** (the Academy Software
Foundation's `OpenEXR` 3.5.5 bindings from PyPI, with numpy) by `tools/make-exr-reference-fixtures.py`,
not by three.js: the reader is tested against an independent writer, so a row flip that a writer
and a reader both got wrong cannot pass. Generated in-house; no third-party image. Each is the same
16 × 8 test card — the top half R = 2, the bottom half B = 0.25, G rising 0 → 1 from left to
right — so orientation, range above 1 and channel order are all checked. Used by
`unit/scene3d-environment-exr`.

| File | What it exercises | SHA-256 |
|---|---|---|
| `exr-reference-piz.exr` | PIZ compression, half | `0bf41b05…bebd6` |
| `exr-reference-dwaa.exr` | DWAA (lossy) compression | `7d8f6add…7c858` |
| `exr-reference-tiled.exr` | Tiled (8 × 8) instead of scanline | `bcbd7644…2b638` |
| `exr-reference-float.exr` | 32-bit float channels | `967cdc21…1911b` |
| `exr-reference-multipart.exr` | Two parts; the first (“beauty”) is used, and the import says so | `5c8c2a6c…10dd` |
| `exr-reference-luminance.exr` | Luminance only (Y): read as grey | `114f9dea…2d52b` |
| `exr-reference-depth-only.exr` | Only a Z channel: refused with a sentence | `36c4aa45…cd300` |
| `exr-reference-nonfinite.exr` | Two NaN / ∞ values: set to 0, and the import says how many | `18309bca…964b6` |

Regenerate (not in CI; it needs the PyPI package, and the files are committed):

    python3 -m venv /tmp/exr && /tmp/exr/bin/pip install OpenEXR==3.5.5 numpy
    /tmp/exr/bin/python tools/make-exr-reference-fixtures.py
    sha256sum tests/fixtures/environments/exr-reference-*.exr   # compare with the table

The output is deterministic for a given OpenEXR version.
