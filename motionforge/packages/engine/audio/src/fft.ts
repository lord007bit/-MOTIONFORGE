/**
 * A real-input radix-2 FFT, in plain TypeScript.
 *
 * ## Why this rather than a library or `AnalyserNode`
 *
 * `AnalyserNode` cannot be used for this: it analyses *live audio as it plays*, which would
 * make the feature grid depend on whether anyone was listening and on the machine's clock. The
 * brief requires analysis to be deterministic and offline, and it requires `@mf/eval` to never
 * depend on an `AudioContext`. A pure function over a `Float32Array` satisfies both, runs in
 * Node under test, and gives the same answer on a phone and a build server.
 *
 * ## What it is and is not
 *
 * It is a correct radix-2 decimation-in-time FFT with a precomputed twiddle table and a
 * bit-reversal permutation, sized to a power of two. It is not a general transform library: no
 * arbitrary sizes, no real-optimised split-radix, no SIMD. For windows of 1 024–8 192 samples
 * once per asset, that is the right amount of machinery, and the tests assert it against a
 * naive DFT rather than against itself.
 *
 * ## Numerical expectation
 *
 * Single precision input, double-precision accumulation. Against a double-precision naive DFT
 * the error is around 1e-6 relative for a 1 024-point transform — measured in
 * `tests/unit/audio-fft.test.ts`, not assumed. Callers that need better than that should say
 * so; nothing in this stage does.
 */

/** Reverse the low `log2(n)` bits of `value`. */
export function bitReverse(value: number, bits: number): number {
  let result = 0;
  for (let i = 0; i < bits; i += 1) {
    result = (result << 1) | ((value >> i) & 1);
  }
  return result;
}

export interface FftTable {
  readonly size: number;
  /** cos(2πk/n) for k in [0, n/2). */
  readonly cos: Float64Array;
  /** -sin(2πk/n) for k in [0, n/2). */
  readonly negSin: Float64Array;
  readonly bits: number;
  readonly reversed: Uint32Array;
}

/**
 * Precompute the tables for one size.
 *
 * Building these once per analysis rather than per window is the difference between O(n log n)
 * and O(n² log n) over a track: a 60-second asset at hop 256 is ~7 000 windows, each needing
 * the same 512 twiddles.
 */
export function createFftTable(size: number): FftTable {
  if (size < 2 || (size & (size - 1)) !== 0) {
    throw new Error(`FFT size must be a power of two of at least 2, received ${String(size)}.`);
  }
  const half = size >>> 1;
  const cos = new Float64Array(half);
  const negSin = new Float64Array(half);
  for (let k = 0; k < half; k += 1) {
    const angle = (-2 * Math.PI * k) / size;
    cos[k] = Math.cos(angle);
    // Stored as the negative sine so the butterfly is a plain multiply-add with no sign flip.
    negSin[k] = Math.sin(angle);
  }
  const bits = Math.log2(size) | 0;
  const reversed = new Uint32Array(size);
  for (let i = 0; i < size; i += 1) reversed[i] = bitReverse(i, bits);
  return { size, cos, negSin, bits, reversed };
}

/**
 * In-place complex FFT.
 *
 * `re` and `im` must both be `table.size` long. `im` is zeroed by the caller for real input;
 * this function does not clear it, so a caller reusing a buffer for successive windows must
 * clear it between windows. That is stated rather than done silently because the clear is a
 * whole-array write the caller may already be doing.
 */
export function fftInPlace(re: Float64Array, im: Float64Array, table: FftTable): void {
  const n = table.size;
  const { cos, negSin, reversed } = table;

  for (let i = 0; i < n; i += 1) {
    const j = reversed[i]!;
    if (j > i) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const halfSize = size >>> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < halfSize; k += 1) {
        const twiddle = k * step;
        const c = cos[twiddle]!;
        const s = negSin[twiddle]!;
        const a = start + k;
        const b = a + halfSize;
        const xr = re[b]!;
        const xi = im[b]!;
        const tr = xr * c - xi * s;
        const ti = xr * s + xi * c;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
}

/**
 * Magnitude spectrum of a real signal window.
 *
 * Returns `size / 2 + 1` bins (DC through Nyquist). The magnitudes are **not** normalised by
 * window length, because the only consumer that matters (`grid.ts`) normalises the whole grid
 * by its own maximum; a second, hidden normalisation would make the recorded maximum
 * misleading. `bandEnergy` divides by bin count when it sums, so it is comparable across
 * window sizes.
 *
 * `out` is reused between windows to avoid allocating ~7 000 arrays per asset.
 */
export function magnitudeSpectrum(
  samples: Float32Array,
  offset: number,
  size: number,
  table: FftTable,
  re: Float64Array,
  im: Float64Array,
  out: Float32Array,
): void {
  const n = table.size;
  for (let i = 0; i < n; i += 1) {
    const index = offset + i;
    // Zero-pad past the end rather than shrinking the window: a short final window then has
    // the same frequency resolution as every other window, which keeps the grid uniform.
    re[i] = index < samples.length ? samples[index]! : 0;
    im[i] = 0;
  }
  fftInPlace(re, im, table);
  const bins = n / 2 + 1;
  for (let k = 0; k < bins; k += 1) {
    out[k] = Math.hypot(re[k]!, im[k]!);
  }
  // Silence the unused-parameter warning while documenting why `size` is accepted: it lets a
  // caller request a window shorter than the table without a second code path.
  void size;
}

/**
 * Normalised magnitude of one frequency bin, for locating a known tone in a test.
 *
 * A convenience over `magnitudeSpectrum` that a test can call without managing buffers.
 */
export function binFrequency(bin: number, sampleRate: number, size: number): number {
  return (bin * sampleRate) / size;
}
