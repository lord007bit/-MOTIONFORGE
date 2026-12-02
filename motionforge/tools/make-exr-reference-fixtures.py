#!/usr/bin/env python3
"""
Writes the OpenEXR reference fixtures for the R6 follow-up F2 (EXR environment maps):
`tests/fixtures/environments/exr-reference-*.exr`.

They are written by the **reference OpenEXR library** (the `OpenEXR` package on PyPI, the
Academy Software Foundation's own bindings), not by three.js, so the reader under test is checked
against an independent writer: a missing or doubled row flip cannot pass because a writer and a
reader happen to share a convention.

Every file is the same 16 x 8 equirectangular test card:
  - the top half (rows 0-3) has R = 2.0, the bottom half B = 0.25   -> vertical orientation
  - G rises from 0 at the left edge to 1 at the right edge           -> horizontal orientation

    python3 -m venv /tmp/exr && /tmp/exr/bin/pip install OpenEXR==3.5.5 numpy
    /tmp/exr/bin/python tools/make-exr-reference-fixtures.py

Not run in CI (it needs the PyPI package); the files are tiny and committed, and their SHA-256s
are listed in tests/fixtures/environments/README.md.
"""
import os

import numpy as np
import OpenEXR

H, W = 8, 16
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'tests', 'fixtures', 'environments')

r = np.zeros((H, W), np.float32)
g = np.tile(np.linspace(0.0, 1.0, W, dtype=np.float32), (H, 1))
b = np.zeros((H, W), np.float32)
r[: H // 2, :] = 2.0
b[H // 2 :, :] = 0.25
def card(dtype=np.float16):
    """A fresh channel dict each time: OpenEXR.File converts the dict it is given in place."""
    return {"R": r.astype(dtype), "G": g.astype(dtype), "B": b.astype(dtype)}

tiles = OpenEXR.TileDescription()
tiles.xSize = 8
tiles.ySize = 8
tiles.mode = OpenEXR.ONE_LEVEL
tiles.roundingMode = OpenEXR.ROUND_DOWN

def scan(compression):
    return {"compression": compression, "type": OpenEXR.scanlineimage}

OpenEXR.File(scan(OpenEXR.PIZ_COMPRESSION), card()).write(os.path.join(OUT, 'exr-reference-piz.exr'))
OpenEXR.File(scan(OpenEXR.DWAA_COMPRESSION), card()).write(os.path.join(OUT, 'exr-reference-dwaa.exr'))
OpenEXR.File({"compression": OpenEXR.ZIP_COMPRESSION, "type": OpenEXR.tiledimage, "tiles": tiles}, card()).write(
    os.path.join(OUT, 'exr-reference-tiled.exr'))
OpenEXR.File(scan(OpenEXR.ZIP_COMPRESSION), card(np.float32)).write(
    os.path.join(OUT, 'exr-reference-float.exr'))
# Two parts: the first is the test card, the second a flat grey that must NOT be what is read.
grey = {k: np.full((H, W), 0.5, np.float16) for k in "RGB"}
OpenEXR.File([OpenEXR.Part(scan(OpenEXR.ZIP_COMPRESSION), card(), name="beauty"),
              OpenEXR.Part(scan(OpenEXR.ZIP_COMPRESSION), grey, name="grey")]).write(
    os.path.join(OUT, 'exr-reference-multipart.exr'))
# Luminance only: Y carries the red channel's pattern.
OpenEXR.File(scan(OpenEXR.ZIP_COMPRESSION), {"Y": r.astype(np.float16)}).write(os.path.join(OUT, 'exr-reference-luminance.exr'))
# No colour channels at all: must be refused with a sentence.
OpenEXR.File(scan(OpenEXR.ZIP_COMPRESSION), {"Z": g.astype(np.float16)}).write(os.path.join(OUT, 'exr-reference-depth-only.exr'))
# Non-finite values (an EXR can store them; a half-float overflow is +inf): two bad pixels.
bad = card(np.float32)
bad["R"][0, 0] = np.inf
bad["G"][0, 1] = np.nan
OpenEXR.File(scan(OpenEXR.NO_COMPRESSION), bad).write(os.path.join(OUT, 'exr-reference-nonfinite.exr'))
print('wrote 8 reference EXRs to', os.path.normpath(OUT))
