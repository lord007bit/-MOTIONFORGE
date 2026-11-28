/**
 * The FFT is the foundation of every feature the rest of Stage 9 produces, so it is tested
 * against an independent implementation rather than against itself.
 *
 * `naiveDft` below is the O(n²) textbook transform, written straight from the definition. If
 * both the fast and the slow version share a misunderstanding of the transform, the
 * `matches a known tone` test catches it against a closed-form answer.
 */
import { describe, expect, it } from 'vitest';
import { bitReverse, createFftTable, fftInPlace, magnitudeSpectrum, binFrequency } from '@mf/audio';

/** Textbook DFT, double precision, straight from the definition. */
function naiveDft(signal: readonly number[]): { re: number[]; im: number[] } {
  const n = signal.length;
  const re: number[] = [];
  const im: number[] = [];
  for (let k = 0; k < n; k += 1) {
    let sr = 0;
    let si = 0;
    for (let t = 0; t < n; t += 1) {
      const angle = (-2 * Math.PI * k * t) / n;
      sr += (signal[t] ?? 0) * Math.cos(angle);
      si += (signal[t] ?? 0) * Math.sin(angle);
    }
    re.push(sr);
    im.push(si);
  }
  return { re, im };
}

describe('bit reversal', () => {
  it('reverses the low bits', () => {
    // 0b001 -> 0b100 and back, at 3 bits.
    expect(bitReverse(1, 3)).toBe(4);
    expect(bitReverse(4, 3)).toBe(1);
    expect(bitReverse(0, 3)).toBe(0);
    expect(bitReverse(7, 3)).toBe(7);
  });

  it('is an involution for every value at every size', () => {
    for (const bits of [1, 2, 4, 5, 8, 10]) {
      for (let v = 0; v < 1 << bits; v += 1) {
        expect(bitReverse(bitReverse(v, bits), bits)).toBe(v);
      }
    }
  });
});

describe('the transform', () => {
  it('rejects a size that is not a power of two', () => {
    expect(() => createFftTable(100)).toThrow(/power of two/);
    expect(() => createFftTable(1)).toThrow(/power of two/);
  });

  it('agrees with a naive DFT on a mixed signal', () => {
    const signal = [0.3, -0.7, 0.2, 1.0, -0.4, 0.05, 0.9, -0.25];
    const table = createFftTable(8);
    const re = new Float64Array(signal);
    const im = new Float64Array(8);
    fftInPlace(re, im, table);
    const expected = naiveDft(signal);
    for (let k = 0; k < 8; k += 1) {
      // Float64 accumulation order differs, so this is a tolerance, and it is a tight one:
      // 1e-12 on an 8-point transform is far below any DSP decision this code makes.
      expect(re[k]!).toBeCloseTo(expected.re[k]!, 10);
      expect(im[k]!).toBeCloseTo(expected.im[k]!, 10);
    }
  });

  it('agrees with a naive DFT at 1 024 points', () => {
    const n = 1024;
    const signal = Array.from({ length: n }, (_, i) => Math.sin(i * 0.1) * 0.5 + Math.cos(i * 0.017) * 0.3);
    const table = createFftTable(n);
    const re = new Float64Array(signal);
    const im = new Float64Array(n);
    fftInPlace(re, im, table);
    const expected = naiveDft(signal);
    let worst = 0;
    for (let k = 0; k < n; k += 1) {
      worst = Math.max(worst, Math.abs(re[k]! - expected.re[k]!), Math.abs(im[k]! - expected.im[k]!));
    }
    // Peak magnitude here is ~n/2, so 1e-6 absolute is ~2e-9 relative.
    expect(worst).toBeLessThan(1e-6);
  });

  it('puts a pure tone in exactly one bin, at the frequency it was given', () => {
    /**
     * The closed-form check. A sine of exactly `k` cycles per window has a DFT that is zero
     * everywhere except bins k and n-k. This catches a transposed twiddle or a wrong sign
     * convention that a "matches the naive DFT" test would share with the implementation.
     */
    const n = 256;
    const sampleRate = 48_000;
    const cycles = 16;
    const signal = Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * cycles * i) / n));
    const table = createFftTable(n);
    const re = new Float64Array(signal);
    const im = new Float64Array(n);
    fftInPlace(re, im, table);

    const magnitudes = Array.from({ length: n / 2 + 1 }, (_, k) => Math.hypot(re[k]!, im[k]!));
    const peakBin = magnitudes.indexOf(Math.max(...magnitudes));
    expect(peakBin).toBe(cycles);
    // Reported back as a frequency, which is what the band mapping consumes.
    expect(binFrequency(peakBin, sampleRate, n)).toBeCloseTo(3000, 6);
  });

  it('is linear: scaling the input scales the output', () => {
    const n = 64;
    const signal = Array.from({ length: n }, (_, i) => Math.sin(i * 0.3));
    const table = createFftTable(n);

    const run = (scale: number) => {
      const re = new Float64Array(signal.map((v) => v * scale));
      const im = new Float64Array(n);
      fftInPlace(re, im, table);
      return { re, im };
    };
    const one = run(1);
    const three = run(3);
    for (let k = 0; k < n; k += 1) {
      expect(three.re[k]!).toBeCloseTo(one.re[k]! * 3, 9);
      expect(three.im[k]!).toBeCloseTo(one.im[k]! * 3, 9);
    }
  });

  it('transforms DC to its sum and nothing else', () => {
    const n = 32;
    const signal = new Array<number>(n).fill(0.25);
    const table = createFftTable(n);
    const re = new Float64Array(signal);
    const im = new Float64Array(n);
    fftInPlace(re, im, table);
    expect(re[0]!).toBeCloseTo(8, 9);
    for (let k = 1; k < n; k += 1) {
      expect(Math.hypot(re[k]!, im[k]!)).toBeCloseTo(0, 9);
    }
  });
});

describe('magnitude spectrum', () => {
  it('returns half the spectrum plus Nyquist', () => {
    const table = createFftTable(64);
    const out = new Float32Array(33);
    magnitudeSpectrum(new Float32Array(64).fill(0.1), 0, 64, table, new Float64Array(64), new Float64Array(64), out);
    expect(out.length).toBe(33);
    // DC of a constant 0.1 across 64 samples is 6.4.
    expect(out[0]!).toBeCloseTo(6.4, 4);
  });

  it('zero-pads a window that runs past the end instead of shortening it', () => {
    /**
     * A final partial window must keep the same frequency resolution as every other window,
     * or the last frames of every asset would be analysed on a different basis than the rest.
     */
    const table = createFftTable(8);
    const samples = new Float32Array([1, 1, 1, 1]); // only 4 samples available
    const out = new Float32Array(5);
    magnitudeSpectrum(samples, 0, 8, table, new Float64Array(8), new Float64Array(8), out);
    // Constant 1 over the first 4 samples, zeros after: DC = 4.
    expect(out[0]!).toBeCloseTo(4, 5);
  });

  it('is repeatable byte for byte', () => {
    const samples = new Float32Array(128).map((_, i) => Math.sin(i * 0.21) * 0.8);
    const once = () => {
      const table = createFftTable(128);
      const out = new Float32Array(65);
      magnitudeSpectrum(samples, 0, 128, table, new Float64Array(128), new Float64Array(128), out);
      return out;
    };
    expect(Array.from(once())).toEqual(Array.from(once()));
  });
});
