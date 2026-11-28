/**
 * Tiling: planning, stitching, and seam verification.
 *
 * The point of these tests is the *negative* space. Producing an image of the right dimensions is
 * trivially easy and proves almost nothing; what matters is that a seam defect and a hole in the
 * grid are both detected. So most of these tests construct a deliberately broken tiled frame and
 * assert that verification rejects it.
 */
import { describe, expect, it } from 'vitest';
import { planTiles, stitchTiles, verifyTiles, type RenderedTile } from '@mf/export';
import type { RgbaImage } from '@mf/export';

/** A synthetic "render": a smooth gradient so any misalignment is measurable. */
function reference(width: number, height: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      data[i] = (x * 255) / Math.max(1, width - 1);
      data[i + 1] = (y * 255) / Math.max(1, height - 1);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * A high-contrast pattern: vertical stripes 8 px wide.
 *
 * The smooth gradient above is the right reference for exactness tests, but it is the *wrong* one
 * for a seam test: a one-pixel shift on a shallow gradient changes the value by about 1/255, which
 * is genuinely invisible and genuinely below any honest tolerance. Testing seam detection against
 * that would either force the tolerance to zero (and make the check fail on ordinary filtering) or
 * pass while detecting nothing. Stripes put a real edge at a known position.
 */
function striped(width: number, height: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const on = Math.floor(x / 8) % 2 === 0;
      data[i] = on ? 240 : 16;
      data[i + 1] = on ? 240 : 16;
      data[i + 2] = on ? 40 : 200;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Slice a reference into tiles, as a correct renderer would. */
function correctTiles(ref: RgbaImage, tileSize: number): RenderedTile[] {
  const tiles: RenderedTile[] = [];
  for (let y = 0; y < ref.height; y += tileSize) {
    for (let x = 0; x < ref.width; x += tileSize) {
      const w = Math.min(tileSize, ref.width - x);
      const h = Math.min(tileSize, ref.height - y);
      const data = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row += 1) {
        const src = ((y + row) * ref.width + x) * 4;
        data.set(ref.data.subarray(src, src + w * 4), row * w * 4);
      }
      tiles.push({ x, y, width: w, height: h, image: { width: w, height: h, data } });
    }
  }
  return tiles;
}

describe('planTiles', () => {
  it('covers the frame exactly, including partial edge tiles', () => {
    const layout = planTiles(1000, 700, 256);
    expect(layout.tilesX).toBe(4); // 256*3=768, remainder 232
    expect(layout.tilesY).toBe(3); // 256*2=512, remainder 188
    expect(layout.totalTiles).toBe(12);
    expect(layout.tilesX * layout.tileWidth).toBeGreaterThanOrEqual(1000);
  });

  it('reports memory per tile and for the whole frame', () => {
    const layout = planTiles(3840, 2160, 1024);
    expect(layout.bytesPerTile).toBe(1024 * 1024 * 4);
    expect(layout.bytesFullFrame).toBe(3840 * 2160 * 4);
    // Tiling is supposed to bound memory: one tile is a small fraction of the frame.
    expect(layout.bytesPerTile).toBeLessThan(layout.bytesFullFrame / 4);
  });

  it('rejects a tile size too small to be a tile', () => {
    expect(() => planTiles(100, 100, 4)).toThrow(/too small/);
  });

  it('handles a frame smaller than one tile', () => {
    const layout = planTiles(100, 80, 256);
    expect(layout.totalTiles).toBe(1);
    expect(layout.tileWidth).toBe(100);
    expect(layout.tileHeight).toBe(80);
  });
});

describe('stitchTiles', () => {
  it('reproduces the reference exactly when every tile is correct', () => {
    const ref = reference(300, 200);
    const stitched = stitchTiles(correctTiles(ref, 64), 300, 200);
    expect(Array.from(stitched.data)).toEqual(Array.from(ref.data));
  });

  it('leaves a hole transparent rather than repairing it', () => {
    const ref = reference(128, 128);
    const tiles = correctTiles(ref, 64);
    // Drop one tile: a scheduling bug, which the stitcher must not paper over.
    const missing = tiles.filter((t) => !(t.x === 64 && t.y === 64));
    const stitched = stitchTiles(missing, 128, 128);
    const index = ((100 * 128) + 100) * 4;
    expect(stitched.data[index + 3]).toBe(0);
  });
});

describe('verifyTiles', () => {
  it('passes an exact tiled render', () => {
    const ref = reference(300, 200);
    const layout = planTiles(300, 200, 64);
    const result = verifyTiles(stitchTiles(correctTiles(ref, 64), 300, 200), ref, layout);
    expect(result.ok).toBe(true);
    expect(result.worstSeamError).toBe(0);
    expect(result.meanAbsError).toBe(0);
  });

  it('detects a one-pixel horizontal shift in a single tile — a seam defect', () => {
    const ref = striped(300, 200);
    const layout = planTiles(300, 200, 64);
    const tiles = correctTiles(ref, 64);
    // Shift the tile at x=128 by one pixel: the classic off-by-one in a tile offset.
    const broken = tiles.map((tile) => {
      if (tile.x !== 128 || tile.y !== 0) return tile;
      const data = new Uint8ClampedArray(tile.image.data.length);
      // Copy rows shifted one pixel left, so the tile's right edge duplicates a column.
      for (let row = 0; row < tile.height; row += 1) {
        for (let col = 0; col < tile.width; col += 1) {
          const srcCol = Math.max(0, col - 1);
          const s = (row * tile.width + srcCol) * 4;
          const d = (row * tile.width + col) * 4;
          data[d] = tile.image.data[s]!;
          data[d + 1] = tile.image.data[s + 1]!;
          data[d + 2] = tile.image.data[s + 2]!;
          data[d + 3] = tile.image.data[s + 3]!;
        }
      }
      return { ...tile, image: { width: tile.width, height: tile.height, data } };
    });
    const result = verifyTiles(stitchTiles(broken, 300, 200), ref, layout);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('seam');
    // The seam error is the headline; the overall mean stays modest, which is exactly why a
    // mean-error-only check would have missed this.
    expect(result.worstSeamError).toBeGreaterThan(2);
  });

  it('reports uncovered pixels when a tile is missing', () => {
    const ref = reference(128, 128);
    const layout = planTiles(128, 128, 64);
    const tiles = correctTiles(ref, 64).filter((t) => !(t.x === 0 && t.y === 0));
    const result = verifyTiles(stitchTiles(tiles, 128, 128), ref, layout);
    expect(result.ok).toBe(false);
    expect(result.uncoveredPixels).toBeGreaterThan(0);
    expect(result.reason).toContain('no tile');
  });

  it('fails on a size mismatch instead of comparing mismatched buffers', () => {
    const ref = reference(128, 128);
    const layout = planTiles(128, 128, 64);
    const wrong = reference(64, 64);
    const result = verifyTiles(wrong, ref, layout);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('does not match the reference');
  });

  it('tolerates a one-LSB difference, which a correct GPU render can produce', () => {
    const ref = reference(128, 128);
    const layout = planTiles(128, 128, 64);
    const nearly = { width: ref.width, height: ref.height, data: new Uint8ClampedArray(ref.data) };
    // Perturb a pixel far from any seam by 1.
    const i = ((10 * 128) + 10) * 4;
    nearly.data[i] = Math.min(255, nearly.data[i]! + 1);
    const stitched = stitchTiles(correctTiles(nearly, 64), 128, 128);
    const result = verifyTiles(stitched, ref, layout);
    expect(result.ok).toBe(true);
    expect(result.worstSeamError).toBe(0);
    expect(result.worstOverallError).toBe(1);
  });

  it('reports the seam band it used, so the tolerance is not hidden', () => {
    const ref = reference(64, 64);
    const result = verifyTiles(stitchTiles(correctTiles(ref, 32), 64, 64), ref, planTiles(64, 64, 32), { seamBand: 3 });
    expect(result.seamBand).toBe(3);
  });
});

describe('verifyTiles — distinguishing a seam from edge coverage', () => {
  it('reports "identical" when every pixel matches', () => {
    const ref = striped(256, 256);
    const layout = planTiles(256, 256, 64);
    const result = verifyTiles(stitchTiles(correctTiles(ref, 64), 256, 256), ref, layout);
    expect(result.verdict).toBe('identical');
    expect(result.differingPixels).toBe(0);
    expect(result.worstPixel).toBeNull();
  });

  it('reports "edge-coverage" for differences away from every seam, and does not fail', () => {
    /**
     * This is the case a real 4K tiled export produced: eight pixels out of two million differed
     * from a single-pass reference by up to 171/255, all of them on a rotated rectangle's
     * anti-aliased edge and none of them within 500 pixels of a tile boundary. It is a raster rule
     * artefact, not a tiling defect — and a verifier that either failed on it or hid it would be
     * wrong in one direction or the other.
     */
    const ref = striped(256, 256);
    const layout = planTiles(256, 256, 64);
    const nearly = { width: ref.width, height: ref.height, data: new Uint8ClampedArray(ref.data) };
    // Corrupt a handful of pixels in the middle of a tile, far from any boundary.
    for (const [x, y] of [[30, 30], [31, 30], [32, 31]] as const) {
      const i = (y * 256 + x) * 4;
      nearly.data[i] = 255 - nearly.data[i]!;
    }
    const result = verifyTiles(stitchTiles(correctTiles(nearly, 64), 256, 256), ref, layout);
    expect(result.ok).toBe(true);
    expect(result.verdict).toBe('edge-coverage');
    expect(result.differingPixels).toBe(3);
    expect(result.worstSeamError).toBe(0);
    expect(result.worstPixel).not.toBeNull();
    // The diagnosis names a real distance, which is what makes the verdict checkable.
    expect(result.worstPixel!.distanceToSeam).toBeGreaterThan(10);
  });

  it('does NOT call a single boundary pixel a seam — that is edge coverage', () => {
    /**
     * This assertion was originally the opposite, and the change is a correction rather than a
     * relaxation.
     *
     * A single differing pixel on a tile boundary is exactly what a real 256-pixel tiling of a
     * 1080-pixel frame produced: one rotated rectangle's anti-aliased edge happened to cross the
     * tile's last column, and the pixel was covered in the large viewport but not in the small one.
     * Calling that a seam failure would have reported a defect that does not exist.
     *
     * A genuine seam displaces content: it differs on *both* sides of the boundary, along a run.
     * That case is asserted separately below, so the check has not simply been weakened.
     */
    const ref = striped(256, 256);
    const layout = planTiles(256, 256, 64);
    const nearly = { width: ref.width, height: ref.height, data: new Uint8ClampedArray(ref.data) };
    // A single pixel on the tile boundary at x = 64.
    const i = (100 * 256 + 64) * 4;
    nearly.data[i] = 255 - nearly.data[i]!;
    const result = verifyTiles(stitchTiles(correctTiles(nearly, 64), 256, 256), ref, layout);
    expect(result.ok).toBe(true);
    expect(result.verdict).toBe('edge-coverage');
    expect(result.boundariesWithBothSides).toBe(0);
    // It is still counted and located, so nothing is hidden.
    expect(result.differingPixels).toBe(1);
    expect(result.worstPixel!.distanceToSeam).toBeLessThanOrEqual(1);
  });

  it('reports "failed" when the sizes disagree', () => {
    const result = verifyTiles(striped(64, 64), striped(128, 128), planTiles(128, 128, 64));
    expect(result.verdict).toBe('failed');
  });
});

describe('verifyTiles — the seam classifier must still catch a real seam', () => {
  it('fails when a whole boundary column is displaced, with differences on both sides', () => {
    /**
     * This is the control for the edge-versus-seam classifier. Weakening the seam check until
     * everything passes would make it worthless, so here a genuine misplacement is constructed: the
     * column immediately left of the boundary holds the content that belongs on the right, and vice
     * versa. Both sides differ, along a run — the signature of a tile drawn at the wrong offset.
     */
    const ref = striped(256, 256);
    const layout = planTiles(256, 256, 64);
    const shifted = { width: ref.width, height: ref.height, data: new Uint8ClampedArray(ref.data) };
    for (let y = 0; y < 256; y += 1) {
      const left = (y * 256 + 63) * 4;
      const right = (y * 256 + 64) * 4;
      shifted.data[left] = ref.data[right]!;
      shifted.data[left + 1] = ref.data[right + 1]!;
      shifted.data[left + 2] = ref.data[right + 2]!;
      shifted.data[right] = ref.data[left]!;
      shifted.data[right + 1] = ref.data[left + 1]!;
      shifted.data[right + 2] = ref.data[left + 2]!;
    }
    const result = verifyTiles(stitchTiles(correctTiles(shifted, 64), 256, 256), ref, layout);
    expect(result.ok).toBe(false);
    expect(result.verdict).toBe('seam');
    expect(result.boundariesWithBothSides).toBeGreaterThan(0);
    expect(result.reason).toContain('both sides');
  });

  it('does not call an isolated edge pixel on a boundary a seam', () => {
    /**
     * The exact case a 256-pixel tiling of a 1080-pixel frame produced: one differing pixel at the
     * tile's last column. Only one side differs, so it is edge coverage, not misplacement.
     */
    const ref = striped(256, 256);
    const layout = planTiles(256, 256, 64);
    const nearly = { width: ref.width, height: ref.height, data: new Uint8ClampedArray(ref.data) };
    const i = (100 * 256 + 63) * 4; // last column of tile 0
    nearly.data[i] = ref.data[i]! > 128 ? 0 : 255;
    const result = verifyTiles(stitchTiles(correctTiles(nearly, 64), 256, 256), ref, layout);
    expect(result.ok).toBe(true);
    expect(result.boundariesWithBothSides).toBe(0);
    expect(result.verdict).toBe('edge-coverage');
  });
});
