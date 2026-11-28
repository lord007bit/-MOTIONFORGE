/**
 * The one place in this codebase that constructs an `AudioContext`.
 *
 * ## Why it lives in the app
 *
 * `@mf/audio` must run in Node so its analysis can be tested without a browser, and the
 * architecture review's rule 2c says every browser API enters a package through a declared
 * port. This file *is* that port's implementation: `decodeAudioData` behind
 * `AudioDecoderPort`, plus the few lines of browser-specific decode-capability probing.
 *
 * ## Why the context is created lazily and reused
 *
 * Browsers limit the number of `AudioContext` instances a page may create (Chrome allows a
 * handful before it starts throwing). Decoding is not playback, so one context can serve every
 * decode in the session — it is never `start()`ed, never connected to a destination, and never
 * resumed. A context created for decoding alone does not need a user gesture.
 *
 * ## What this does not claim
 *
 * `canDecode` is answered by the *browser*, not by this file: it reports whether
 * `decodeAudioData` is available at all, and every format is handed to it. Browsers differ —
 * Chrome decodes FLAC and MP3, some builds refuse AIFF — so a format this build "supports" on
 * one machine may be unsupported on another. The UI reports the container that was detected and
 * the decoder that handled it, rather than a blanket format list.
 */
import type { AudioContainer, AudioDecoderPort, DecodedAudio } from '@mf/audio';

let shared: AudioContext | null = null;

function context(): AudioContext {
  if (shared && shared.state !== 'closed') return shared;
  const Ctor = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) throw new Error('this browser has no Web Audio implementation');
  shared = new Ctor();
  return shared;
}

/** Release the shared context. Called on teardown so a test run leaves nothing behind. */
export function releaseAudioContext(): void {
  if (shared && shared.state !== 'closed') void shared.close();
  shared = null;
}

/**
 * Decode with `decodeAudioData`.
 *
 * `decodeAudioData` detaches the buffer it is given, so a copy is passed: the caller keeps the
 * original bytes for hashing and for storage, and handing them over directly would empty the
 * array under it — a defect that presents as "the second decode of the same file fails".
 */
export const webAudioDecoder: AudioDecoderPort = {
  name: 'Web Audio decodeAudioData',

  canDecode(_container: AudioContainer): boolean {
    // The browser accepts or rejects each file itself; there is no per-container capability
    // query. Reporting `true` and letting the decode tell the truth is more honest than
    // hard-coding a format matrix that would drift from the actual browser.
    return typeof globalThis.AudioContext !== 'undefined' ||
      typeof (globalThis as unknown as { webkitAudioContext?: unknown }).webkitAudioContext !== 'undefined';
  },

  async decode(bytes: Uint8Array, mimeType: string): Promise<DecodedAudio> {
    const ctx = context();
    // Copy: `decodeAudioData` detaches its input.
    const copy = bytes.slice().buffer;
    const buffer = await ctx.decodeAudioData(copy);

    const channels: Float32Array[] = [];
    for (let c = 0; c < buffer.numberOfChannels; c += 1) {
      /**
       * `getChannelData` returns a view owned by the AudioBuffer. It is copied because the
       * analysis outlives the buffer (the grid is cached, the buffer is not), and a view into a
       * buffer that gets collected is a very hard bug to find.
       */
      channels.push(new Float32Array(buffer.getChannelData(c)));
    }
    void mimeType;
    return {
      sampleRate: buffer.sampleRate,
      channels,
      durationSeconds: buffer.duration,
    };
  },
};

/** What this environment can do, for the import panel to display. */
export function audioEnvironmentReport(): { readonly hasWebAudio: boolean; readonly sampleRate: number | null } {
  try {
    const ctx = context();
    return { hasWebAudio: true, sampleRate: ctx.sampleRate };
  } catch {
    return { hasWebAudio: false, sampleRate: null };
  }
}
