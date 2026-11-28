/**
 * Deterministic test signals, as real WAV bytes.
 *
 * ## Why this exists
 *
 * The audio features need audio to analyse, and a person trying the app should not have to
 * source a file first. These signals are generated from a formula, so the same button produces
 * the same bytes on every machine — which is also what makes the demos reproducible.
 *
 * ## Why it is not a bypass of the import pipeline
 *
 * `writeWav` emits a canonical 16-bit PCM RIFF/WAVE file. It is handed to the *same*
 * `importAudio` path a dropped file takes: detected from its header, decoded, hashed, stored,
 * deduplicated and analysed. Nothing about the analysis is special-cased for generated audio.
 */

export type TestSignalKind = 'tone' | 'clicks' | 'sweep';

export interface TestSignal {
  readonly channels: readonly Float32Array[];
  readonly sampleRate: number;
  readonly seconds: number;
  readonly description: string;
}

const SAMPLE_RATE = 22050;

/** A 4-bar-ish structure at a fixed tempo, so the result is visually interesting. */
export function buildTestSignal(kind: TestSignalKind): TestSignal {
  const seconds = kind === 'tone' ? 4 : 6;
  const n = Math.round(seconds * SAMPLE_RATE);

  if (kind === 'tone') {
    /**
     * A tone whose level pulses — four bars of quiet, loud, quiet, loud — so an amplitude or RMS
     * binding has a shape to follow rather than a flat line.
     */
    const out = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const t = i / SAMPLE_RATE;
      const bar = Math.floor(t / 1);
      const level = bar % 2 === 0 ? 0.15 : 0.9;
      // A 3 ms ramp at each bar boundary, because a step in amplitude is a click.
      const intoBar = t - bar;
      const ramp = Math.min(1, intoBar / 0.003);
      out[i] = Math.sin(2 * Math.PI * 220 * t) * level * ramp;
    }
    return { channels: [out], sampleRate: SAMPLE_RATE, seconds, description: 'Pulsing 220 Hz tone, one-second bars' };
  }

  if (kind === 'clicks') {
    /**
     * Eight transients over six seconds with decaying noise — unambiguous onsets, so the onset
     * feature has something true to find. The gaps differ so a binding's shape is visible.
     */
    const out = new Float32Array(n);
    const times = [0.2, 0.8, 1.3, 2.1, 2.9, 3.4, 4.3, 5.2];
    const decay = 0.09;
    const decaySamples = Math.floor(decay * SAMPLE_RATE);
    for (let k = 0; k < times.length; k += 1) {
      const start = Math.round(times[k]! * SAMPLE_RATE);
      // A per-click noise seed, so the clicks are distinct but reproducible.
      let seed = 1234 + k * 977;
      for (let i = 0; i < decaySamples; i += 1) {
        const index = start + i;
        if (index >= n) break;
        // xorshift32: deterministic, no dependence on Math.random.
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        const noise = ((seed >>> 0) / 0xffffffff) * 2 - 1;
        const env = Math.exp((-5 * i) / decaySamples);
        out[index] = (out[index] ?? 0) + noise * 0.85 * env;
      }
    }
    return { channels: [out], sampleRate: SAMPLE_RATE, seconds, description: 'Eight noise transients over six seconds' };
  }

  /**
   * A linear sweep from 110 Hz to 3 520 Hz, so a band binding visibly hands off from one band to
   * the next as the pitch climbs.
   */
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i += 1) {
    const hz = 110 + (3520 - 110) * (i / n);
    phase += (2 * Math.PI * hz) / SAMPLE_RATE;
    const fade = Math.min(1, i / (0.02 * SAMPLE_RATE), (n - i) / (0.02 * SAMPLE_RATE));
    out[i] = Math.sin(phase) * 0.6 * fade;
  }
  return { channels: [out], sampleRate: SAMPLE_RATE, seconds, description: 'Linear sweep, 110 Hz to 3 520 Hz' };
}

/** Canonical 16-bit PCM WAV, matching the writer the test fixtures use. */
export function writeWav(channels: readonly Float32Array[], sampleRate: number): Uint8Array {
  const channelCount = channels.length;
  const frameCount = channels[0]?.length ?? 0;
  const dataBytes = frameCount * channelCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channelCount * 2, true);
  view.setUint16(32, channelCount * 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let f = 0; f < frameCount; f += 1) {
    for (let c = 0; c < channelCount; c += 1) {
      const sample = Math.max(-1, Math.min(1, channels[c]?.[f] ?? 0));
      // One scale both sides of zero, clamped — see the note in the test fixtures.
      view.setInt16(offset, Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), true);
      offset += 2;
    }
  }
  return bytes;
}
