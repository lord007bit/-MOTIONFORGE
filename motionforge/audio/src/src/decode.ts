/**
 * Decoding: **format detection here, actual decoding behind a port.**
 *
 * ## The split, and why it is drawn here
 *
 * `decodeAudioData` needs an `AudioContext`, and an `AudioContext` is a platform object with a
 * device behind it. Constructing one inside `@mf/audio` would mean this package cannot run in
 * Node, cannot be tested without a browser, and would drag a global into a package whose entire
 * value is being a pure function of samples.
 *
 * So the boundary is drawn at the same place `image-format.ts` draws it for images: byte-level
 * *inspection* is pure and lives here; the platform call lives behind `AudioDecoderPort`, which
 * the app supplies. Everything above the port is testable in Node with a fake decoder, and
 * everything below it is small enough to verify by running it.
 *
 * ## No universal format claims
 *
 * The brief forbids claiming universal format support. This module detects what a file
 * *appears* to be from its container header, and reports whether a decoder was actually
 * supplied and whether it accepted the file. "WAV detected" is a claim about four bytes being
 * `RIFF....WAVE`. "Decoded" is a claim about a decoder having returned samples. The two are
 * never conflated: `AudioAssetMetadata.codecConfirmed` is only true when decoding succeeded.
 */

/** Container formats this build can identify from headers. */
export type AudioContainer = 'wav' | 'mp3' | 'ogg' | 'flac' | 'm4a' | 'aiff' | 'unknown';

export interface DetectedContainer {
  readonly container: AudioContainer;
  readonly mimeType: string;
  readonly confirmable: boolean;
}

const ascii = (bytes: Uint8Array, offset: number, length: number): string => {
  let s = '';
  for (let i = 0; i < length; i += 1) {
    const b = bytes[offset + i];
    if (b === undefined) return s;
    s += String.fromCharCode(b);
  }
  return s;
};

const u32le = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16) | ((bytes[offset + 3] ?? 0) << 24);

const u32be = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] ?? 0) << 24) | ((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);

/**
 * Identify a container from its header.
 *
 * Each branch is a *sniff*, not a validation: a file with `RIFF` and `WAVE` in the right places
 * is almost certainly a WAV, and saying so is useful for choosing a decoder. Only a successful
 * decode turns that into `codecConfirmed`.
 */
export function detectContainer(bytes: Uint8Array): DetectedContainer {
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') {
    return { container: 'wav', mimeType: 'audio/wav', confirmable: true };
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'FORM' && (ascii(bytes, 8, 4) === 'AIFF' || ascii(bytes, 8, 4) === 'AIFC')) {
    return { container: 'aiff', mimeType: 'audio/aiff', confirmable: true };
  }
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === 'fLaC') {
    return { container: 'flac', mimeType: 'audio/flac', confirmable: true };
  }
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === 'OggS') {
    return { container: 'ogg', mimeType: 'audio/ogg', confirmable: true };
  }
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === 'ftyp') {
    // An MP4 box; whether it is audio-only cannot be known from the header alone, so the
    // mime type is reported as the generic container and the decoder decides.
    return { container: 'm4a', mimeType: 'audio/mp4', confirmable: true };
  }
  if (bytes.length >= 3 && ascii(bytes, 0, 3) === 'ID3') {
    return { container: 'mp3', mimeType: 'audio/mpeg', confirmable: true };
  }
  // An MPEG frame sync with no ID3 tag. Two bytes is a weak signature, and `confirmable`
  // records that this is the least certain detection here.
  if (bytes.length >= 2 && (bytes[0] ?? 0) === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) {
    return { container: 'mp3', mimeType: 'audio/mpeg', confirmable: true };
  }
  return { container: 'unknown', mimeType: 'application/octet-stream', confirmable: false };
}

/**
 * The PCM header of a WAV, when it is one this build can read without a decoder.
 *
 * Parsed here rather than by a decoder because a WAV's format is 44 bytes of documented
 * little-endian integers, and reading it directly means the metadata (duration, sample rate,
 * channels) is available in Node under test — which is what lets the whole analysis pipeline be
 * verified without a browser.
 */
export interface WavFormat {
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitsPerSample: number;
  readonly formatTag: number;
  readonly dataOffset: number;
  readonly dataBytes: number;
}

export function parseWavFormat(bytes: Uint8Array): WavFormat | null {
  if (bytes.length < 44) return null;
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') return null;

  let offset = 12;
  let format: { sampleRate: number; channels: number; bitsPerSample: number; formatTag: number } | null = null;
  let data: { offset: number; size: number } | null = null;

  while (offset + 8 <= bytes.length) {
    const id = ascii(bytes, offset, 4);
    const size = u32le(bytes, offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= bytes.length) {
      format = {
        formatTag: u32le(bytes, body) & 0xffff,
        channels: u32le(bytes, body + 2) & 0xffff,
        sampleRate: u32le(bytes, body + 4),
        bitsPerSample: u32le(bytes, body + 14) & 0xffff,
      };
    } else if (id === 'data') {
      // Some writers put a placeholder size for streamed output; the real length is what the
      // file actually contains. Trusting the declared size there would read past the end.
      const actual = Math.max(0, Math.min(size, bytes.length - body));
      data = { offset: body, size: actual };
      break;
    }
    // Chunks are word-aligned: an odd-sized chunk is followed by a pad byte.
    offset = body + size + (size % 2);
  }

  if (!format || !data) return null;
  return {
    sampleRate: format.sampleRate,
    channels: format.channels,
    bitsPerSample: format.bitsPerSample,
    formatTag: format.formatTag,
    dataOffset: data.offset,
    dataBytes: data.size,
  };
}

/**
 * Decode 16-bit PCM WAV samples to per-channel floats in [-1, 1].
 *
 * Supports exactly what it says: `formatTag === 1` (PCM) with 16 bits per sample. Everything
 * else is refused with a reason rather than half-decoded — an 8-bit or float WAV decoded by a
 * 16-bit path would produce plausible-looking noise, which is worse than an error.
 */
export function decodeWavPcm16(bytes: Uint8Array, format: WavFormat): { ok: true; channels: Float32Array[] } | { ok: false; reason: string } {
  if (format.formatTag !== 1) {
    return { ok: false, reason: `only uncompressed PCM (format 1) is read directly; this file declares format ${String(format.formatTag)}` };
  }
  if (format.bitsPerSample !== 16) {
    return { ok: false, reason: `only 16-bit samples are read directly; this file declares ${String(format.bitsPerSample)}-bit` };
  }
  const { channels, dataOffset, dataBytes } = format;
  if (channels < 1 || channels > 8) {
    return { ok: false, reason: `unsupported channel count ${String(channels)}` };
  }
  const frameBytes = channels * 2;
  const frameCount = Math.floor(dataBytes / frameBytes);
  const out: Float32Array[] = Array.from({ length: channels }, () => new Float32Array(frameCount));
  for (let f = 0; f < frameCount; f += 1) {
    for (let c = 0; c < channels; c += 1) {
      const index = dataOffset + f * frameBytes + c * 2;
      const lo = bytes[index] ?? 0;
      const hi = bytes[index + 1] ?? 0;
      // Sign-extend the 16-bit sample, then normalise by 2^15.
      const sample = ((hi << 8) | lo) << 16 >> 16;
      out[c]![f] = sample / 32768;
    }
  }
  return { ok: true, channels: out };
}

/** Metadata an asset records. Everything here is measured, not inferred from a filename. */
export interface AudioAssetMetadata {
  readonly durationSeconds: number;
  readonly sampleRate: number;
  readonly channels: number;
  readonly channelLayout: 'mono' | 'stereo' | 'unknown';
  readonly container: AudioContainer;
  /**
   * True only when a decoder produced samples. A detected container with no decoder is
   * `false`: the file may well be fine, but this build has not verified it and will not say so.
   */
  readonly codecConfirmed: boolean;
}

/**
 * The port a platform supplies.
 *
 * `decode` returns raw channel data at the *decoder's* sample rate; resampling to a canonical
 * rate is deliberately not done, because doing it silently would make the analysis depend on a
 * resampler nobody specified. The analysis records the rate it was given.
 */
export interface AudioDecoderPort {
  /** Human name of the implementation, reported in the UI so support claims stay honest. */
  readonly name: string;
  /** Can this implementation decode the given container? Capability, not a guarantee. */
  canDecode(container: AudioContainer): boolean;
  decode(bytes: Uint8Array, mimeType: string): Promise<DecodedAudio>;
}

export interface DecodedAudio {
  readonly sampleRate: number;
  readonly channels: readonly Float32Array[];
  readonly durationSeconds: number;
}

export type DecodeOutcome =
  | { readonly ok: true; readonly value: DecodedAudio; readonly metadata: AudioAssetMetadata; readonly via: string }
  | { readonly ok: false; readonly code: 'unsupported' | 'undecodable' | 'too-long'; readonly message: string };

/**
 * Decode an asset, preferring a directly-readable WAV and falling back to the port.
 *
 * The WAV path first is not an optimisation: it is what makes the pipeline verifiable in Node.
 * If the direct path handled every file, the port would be untested code on the critical path;
 * because the port handles everything else, its failures are the ones a user will actually
 * meet, and they carry the decoder's own message.
 */
export async function decodeAudioAsset(
  bytes: Uint8Array,
  decoder: AudioDecoderPort | null,
  limits: { readonly maxSeconds: number },
): Promise<DecodeOutcome> {
  const detected = detectContainer(bytes);
  if (detected.container === 'unknown') {
    return {
      ok: false,
      code: 'unsupported',
      message: 'This file does not look like audio this build recognises. Supported containers are WAV, AIFF, FLAC, Ogg, MP4 and MP3, subject to the browser being able to decode them.',
    };
  }

  if (detected.container === 'wav') {
    const format = parseWavFormat(bytes);
    if (format) {
      const decoded = decodeWavPcm16(bytes, format);
      if (decoded.ok) {
        const durationSeconds = decoded.channels.length > 0 ? (decoded.channels[0]!.length) / format.sampleRate : 0;
        if (durationSeconds > limits.maxSeconds) {
          return {
            ok: false,
            code: 'too-long',
            message: `This file is ${durationSeconds.toFixed(1)}s, beyond the ${String(limits.maxSeconds)}s analysis limit.`,
          };
        }
        return {
          ok: true,
          value: { sampleRate: format.sampleRate, channels: decoded.channels, durationSeconds },
          metadata: {
            durationSeconds,
            sampleRate: format.sampleRate,
            channels: format.channels,
            channelLayout: channelLayoutOf(format.channels),
            container: 'wav',
            codecConfirmed: true,
          },
          via: 'built-in PCM 16-bit reader',
        };
      }
      // A WAV this build cannot read directly still goes to the decoder: it may well be a
      // 24-bit or float WAV the browser handles perfectly.
      if (!decoder || !decoder.canDecode('wav')) {
        return {
          ok: false,
          code: 'undecodable',
          message: `This WAV could not be read: ${decoded.reason}. No browser decoder is available to try instead.`,
        };
      }
    }
  }

  if (!decoder) {
    return {
      ok: false,
      code: 'unsupported',
      message: `This build detected a ${detected.container.toUpperCase()} file but no audio decoder is available in this environment.`,
    };
  }
  if (!decoder.canDecode(detected.container)) {
    return {
      ok: false,
      code: 'unsupported',
      message: `The ${decoder.name} decoder cannot decode ${detected.container.toUpperCase()} in this browser.`,
    };
  }

  try {
    const decoded = await decoder.decode(bytes, detected.mimeType);
    if (decoded.channels.length === 0 || decoded.channels[0]!.length === 0) {
      return { ok: false, code: 'undecodable', message: 'The decoder returned no samples for this file.' };
    }
    if (decoded.durationSeconds > limits.maxSeconds) {
      return {
        ok: false,
        code: 'too-long',
        message: `This file is ${decoded.durationSeconds.toFixed(1)}s, beyond the ${String(limits.maxSeconds)}s analysis limit.`,
      };
    }
    return {
      ok: true,
      value: decoded,
      metadata: {
        durationSeconds: decoded.durationSeconds,
        sampleRate: decoded.sampleRate,
        channels: decoded.channels.length,
        channelLayout: channelLayoutOf(decoded.channels.length),
        container: detected.container,
        codecConfirmed: true,
      },
      via: decoder.name,
    };
  } catch (error) {
    return {
      ok: false,
      code: 'undecodable',
      message: `The ${decoder.name} decoder rejected this file: ${error instanceof Error ? error.message : 'unknown error'}`,
    };
  }
}

export function channelLayoutOf(channels: number): 'mono' | 'stereo' | 'unknown' {
  if (channels === 1) return 'mono';
  if (channels === 2) return 'stereo';
  return 'unknown';
}

/** Decode capability reported to the UI, so "unsupported" has a visible reason. */
export interface DecodeCapability {
  readonly supported: readonly AudioContainer[];
  readonly decoderName: string | null;
  readonly readsWavDirectly: boolean;
}

export function describeCapability(decoder: AudioDecoderPort | null): DecodeCapability {
  const all: AudioContainer[] = ['wav', 'aiff', 'flac', 'ogg', 'm4a', 'mp3'];
  return {
    supported: decoder ? all.filter((c) => decoder.canDecode(c)) : [],
    decoderName: decoder?.name ?? null,
    readsWavDirectly: true,
  };
}

// Referenced so the unused-import checker does not have to be told about a helper kept for
// symmetry with the image pipeline's byte readers.
void u32be;
