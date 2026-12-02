/**
 * MP4 (ISO-BMFF) muxer — R7.3, route chosen in ADR-0025.
 *
 * Writes one video track (H.264, VP9 or AV1) and at most one audio track (AAC or Opus) from the
 * chunks WebCodecs produces, as a **progressive, moov-first ("faststart") file**:
 *
 * ```
 *   ftyp   brands
 *   moov   mvhd, trak (video), trak (audio)?   — every sample's size, time and offset
 *   mdat   the samples, in the order they arrived (video and audio interleaved)
 * ```
 *
 * ## Why moov-first and not fragmented
 *
 * A fragmented file (`moof`/`mdat` pairs) can be written as it goes; a moov-first file needs the
 * sample table before the data. But the export already holds the encoded file in memory until it
 * is verified and delivered (the WebM path does the same, `webm.ts`), so streaming buys nothing
 * here, and moov-first is the layout every player, editor and upload site reads without
 * conditions: QuickTime, Windows' player and several social sites still handle fragmented files
 * badly or not at all. The muxer therefore collects the samples, and `finish()` lays out the
 * whole file once.
 *
 * ## Timing
 *
 * Video uses a 90 kHz media timescale (exact for 24, 25, 30, 50 and 60 fps, and for 29.97 as
 * 3,003 ticks); audio uses its sample rate, so an Opus packet is exactly 960 ticks. Sample times
 * come from the encoder's timestamps and must not go backwards: decode order must equal
 * presentation order, because this writer has no `ctts`. None of the encoders used reorders
 * (measured), and a chunk that would need it is refused with a sentence rather than written with
 * the wrong time.
 *
 * Opus gets an edit list that skips its pre-skip (Opus-in-ISOBMFF §4.4), so the first audible
 * sample lines up with the first frame rather than 6.5 ms early.
 */
import {
  aacAudioSpecificConfig,
  av1ConfigFromKeyFrame,
  dOpsFromOpusHead,
  dOpsPreSkip,
  stripAv1TemporalDelimiters,
  vp9Config,
} from './codec-config.js';
import { buildOpusHead } from './webm.js';

export type Mp4VideoCodec = 'h264' | 'vp9' | 'av1';
export type Mp4AudioCodec = 'aac' | 'opus';

export interface Mp4VideoTrackConfig {
  readonly codec: Mp4VideoCodec;
  /** The exact codec string the encoder was configured with (VP9's record is built from it). */
  readonly codecString: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
}

export interface Mp4AudioTrackConfig {
  readonly codec: Mp4AudioCodec;
  readonly sampleRate: number;
  readonly channels: number;
}

export interface Mp4MuxerOptions {
  readonly video: Mp4VideoTrackConfig;
  readonly audio?: Mp4AudioTrackConfig | null;
  /**
   * The largest byte offset a 32-bit `stco` may hold before the writer switches to `co64`.
   * Exists so the switch can be tested without writing a 4 GiB file; leave it unset otherwise.
   */
  readonly offsetLimitForTests?: number;
}

/** A chunk as the encoder adapters hand it over. `description` rides on the first chunk. */
export interface Mp4Chunk {
  readonly timestampUs: number;
  readonly durationUs: number;
  readonly data: Uint8Array;
  readonly isKey: boolean;
  readonly description?: Uint8Array | null;
}

interface Sample {
  readonly data: Uint8Array;
  readonly time: number;
  readonly duration: number;
  readonly isKey: boolean;
}

const VIDEO_TIMESCALE = 90_000;
const MOVIE_TIMESCALE = 1_000;
const VIDEO_TRACK_ID = 1;
const AUDIO_TRACK_ID = 2;

// ---- box writing ---------------------------------------------------------------------------------

type Part = Uint8Array | Part[];

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

function u8(...values: number[]): Uint8Array {
  return Uint8Array.from(values, (v) => v & 0xff);
}
function u16(value: number): Uint8Array {
  return u8(value >> 8, value);
}
function u32(value: number): Uint8Array {
  return u8(value >>> 24, value >>> 16, value >>> 8, value);
}
function u64(value: number): Uint8Array {
  const high = Math.floor(value / 2 ** 32);
  return new Uint8Array([...u32(high), ...u32(value >>> 0)]);
}

function partLength(part: Part): number {
  return part instanceof Uint8Array ? part.length : part.reduce((sum, p) => sum + partLength(p), 0);
}

function box(type: string, ...children: Part[]): Part[] {
  const size = 8 + children.reduce((sum, c) => sum + partLength(c), 0);
  return [u32(size), ascii(type), ...children];
}

function fullBox(type: string, version: number, flags: number, ...children: Part[]): Part[] {
  return box(type, u8(version, flags >> 16, flags >> 8, flags), ...children);
}

function flatten(part: Part, out: Uint8Array, offset: number): number {
  if (part instanceof Uint8Array) {
    out.set(part, offset);
    return offset + part.length;
  }
  let cursor = offset;
  for (const child of part) cursor = flatten(child, out, cursor);
  return cursor;
}

const UNITY_MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(u32);

/** Run-length `stts` entries from per-sample durations. */
function timeToSample(samples: readonly Sample[]): Uint8Array[] {
  const runs: [number, number][] = [];
  for (const sample of samples) {
    const last = runs[runs.length - 1];
    if (last && last[1] === sample.duration) last[0] += 1;
    else runs.push([1, sample.duration]);
  }
  return [u32(runs.length), ...runs.flatMap(([count, delta]) => [u32(count), u32(delta)])];
}

// ---- the muxer ---------------------------------------------------------------------------------

export class Mp4Muxer {
  private readonly options: Mp4MuxerOptions;
  /** Every sample in arrival order, with the track it belongs to; this is the `mdat` order. */
  private readonly order: { track: 'video' | 'audio'; index: number }[] = [];
  private readonly video: Sample[] = [];
  private readonly audio: Sample[] = [];
  private videoConfig: Uint8Array | null = null;
  private audioDescription: Uint8Array | null = null;
  private audioDescriptionSource: 'encoder' | 'synthesised' | 'none' = 'none';
  private lastVideoUs = Number.NEGATIVE_INFINITY;
  private lastAudioUs = Number.NEGATIVE_INFINITY;
  private finished = false;

  constructor(options: Mp4MuxerOptions) {
    if (options.video.width <= 0 || options.video.height <= 0) throw new Error('MP4 mux: the video track has no size');
    if (!(options.video.fps > 0)) throw new Error('MP4 mux: the video track has no frame rate');
    this.options = options;
    if (options.video.codec === 'vp9') this.videoConfig = vp9Config(options.video.codecString);
  }

  get chunkCounts(): { readonly video: number; readonly audio: number } {
    return { video: this.video.length, audio: this.audio.length };
  }

  /** Where the audio configuration came from, for the export report (as `WebmMuxer`). */
  audioCodecPrivateSource(): 'encoder' | 'synthesised' | 'none' {
    return this.audioDescriptionSource;
  }

  /** The encoder's audio description (`OpusHead` or `AudioSpecificConfig`), when it supplies one. */
  setAudioCodecPrivate(value: Uint8Array | null): void {
    if (value && value.length > 0 && !this.audioDescription) {
      this.audioDescription = value;
      this.audioDescriptionSource = 'encoder';
    }
  }

  addVideoChunk(chunk: Mp4Chunk): void {
    if (this.finished) throw new Error('MP4 mux: a video chunk arrived after finish()');
    if (chunk.timestampUs < this.lastVideoUs) {
      throw new Error(
        `MP4 mux: video chunk at ${String(chunk.timestampUs)} µs arrived after one at ${String(this.lastVideoUs)} µs; this writer has no composition offsets, so reordered frames cannot be stored`,
      );
    }
    this.lastVideoUs = chunk.timestampUs;
    let data = chunk.data;
    const { codec } = this.options.video;
    if (this.video.length === 0 && !chunk.isKey) throw new Error('MP4 mux: the first video chunk is not a key frame');
    if (codec === 'h264' && !this.videoConfig) {
      if (!chunk.description || chunk.description.length === 0) {
        throw new Error('MP4 mux: the H.264 encoder supplied no avcC description (configure it with avc.format = "avc")');
      }
      this.videoConfig = chunk.description;
    }
    if (codec === 'av1') {
      if (!this.videoConfig) this.videoConfig = av1ConfigFromKeyFrame(data);
      data = stripAv1TemporalDelimiters(data);
    }
    this.order.push({ track: 'video', index: this.video.length });
    this.video.push({ data, time: Math.round((chunk.timestampUs * VIDEO_TIMESCALE) / 1_000_000), duration: 0, isKey: chunk.isKey });
  }

  addAudioChunk(chunk: Mp4Chunk): void {
    if (this.finished) throw new Error('MP4 mux: an audio chunk arrived after finish()');
    const audio = this.options.audio;
    if (!audio) throw new Error('MP4 mux: an audio chunk arrived for a file declared without audio');
    if (chunk.timestampUs < this.lastAudioUs) throw new Error('MP4 mux: audio chunks arrived out of order');
    this.lastAudioUs = chunk.timestampUs;
    if (chunk.description) this.setAudioCodecPrivate(chunk.description);
    this.order.push({ track: 'audio', index: this.audio.length });
    this.audio.push({
      data: chunk.data,
      time: Math.round((chunk.timestampUs * audio.sampleRate) / 1_000_000),
      duration: Math.max(1, Math.round((chunk.durationUs * audio.sampleRate) / 1_000_000)),
      isKey: true,
    });
  }

  /** Lay out the whole file. */
  finish(): Uint8Array {
    if (this.finished) throw new Error('MP4 mux: finish() called twice');
    this.finished = true;
    if (this.video.length === 0) throw new Error('MP4 mux: no video chunks were written');

    // Durations from the next sample's time; the last sample lasts one frame / its own packet.
    const frameTicks = Math.round(VIDEO_TIMESCALE / this.options.video.fps);
    const video = this.video.map((s, i) => ({ ...s, duration: i + 1 < this.video.length ? this.video[i + 1]!.time - s.time : frameTicks }));
    const audio = this.audio.map((s, i) => ({ ...s, duration: i + 1 < this.audio.length ? Math.max(1, this.audio[i + 1]!.time - s.time) : s.duration }));

    const audioConfig = this.options.audio ? this.audioSampleEntry() : null;
    const ftyp = this.ftyp();

    // The moov's size does not depend on the offsets' values, only on whether they need 64 bits.
    const payload = this.order.reduce((sum, e) => sum + (e.track === 'video' ? this.video[e.index]! : this.audio[e.index]!).data.length, 0);
    const moovFor = (offsets: { video: number[]; audio: number[] }, wide: boolean): Part[] => this.moov(video, audio, audioConfig, offsets, wide);
    const zeros = { video: video.map(() => 0), audio: audio.map(() => 0) };
    let wide = false;
    let moovSize = partLength(moovFor(zeros, false));
    let mdatHeader = 8;
    if (partLength(ftyp) + moovSize + 8 + payload > (this.options.offsetLimitForTests ?? 0xffff_ffff)) {
      wide = true;
      moovSize = partLength(moovFor(zeros, true));
      mdatHeader = 16;
    }

    const offsets = { video: new Array<number>(video.length), audio: new Array<number>(audio.length) };
    let cursor = partLength(ftyp) + moovSize + mdatHeader;
    for (const entry of this.order) {
      const sample = entry.track === 'video' ? this.video[entry.index]! : this.audio[entry.index]!;
      offsets[entry.track][entry.index] = cursor;
      cursor += sample.data.length;
    }
    const moov = moovFor(offsets, wide);
    if (partLength(moov) !== moovSize) throw new Error('MP4 mux: the sample table changed size while its offsets were filled in');

    const total = cursor;
    const out = new Uint8Array(total);
    let at = flatten(ftyp, out, 0);
    at = flatten(moov, out, at);
    const mdatSize = mdatHeader + payload;
    if (wide) at = flatten([u32(1), ascii('mdat'), u64(mdatSize)], out, at);
    else at = flatten([u32(mdatSize), ascii('mdat')], out, at);
    for (const entry of this.order) {
      const sample = entry.track === 'video' ? this.video[entry.index]! : this.audio[entry.index]!;
      out.set(sample.data, at);
      at += sample.data.length;
    }
    if (at !== total) throw new Error('MP4 mux: the file length does not match its layout');
    return out;
  }

  // ---- boxes -----------------------------------------------------------------------------------

  private ftyp(): Part[] {
    const brands = ['isom', 'iso2', 'mp41'];
    if (this.options.video.codec === 'h264') brands.push('avc1');
    if (this.options.video.codec === 'av1') brands.push('av01');
    return box('ftyp', ascii('isom'), u32(0x200), ...brands.map(ascii));
  }

  private moov(
    video: readonly Sample[],
    audio: readonly Sample[],
    audioEntry: { entry: Part[]; preSkip: number } | null,
    offsets: { video: number[]; audio: number[] },
    wide: boolean,
  ): Part[] {
    const { width, height } = this.options.video;
    const videoTicks = video.reduce((sum, s) => sum + s.duration, 0);
    const videoMs = Math.round((videoTicks * MOVIE_TIMESCALE) / VIDEO_TIMESCALE);
    const rate = this.options.audio?.sampleRate ?? 48_000;
    const audioTicks = audio.reduce((sum, s) => sum + s.duration, 0) - (audioEntry?.preSkip ?? 0);
    const audioMs = audio.length > 0 ? Math.max(0, Math.round((audioTicks * MOVIE_TIMESCALE) / rate)) : 0;
    const movieMs = Math.max(videoMs, audioMs);
    const hasAudio = this.options.audio != null && audioEntry !== null;

    const mvhd = fullBox(
      'mvhd', 0, 0,
      u32(0), u32(0), u32(MOVIE_TIMESCALE), u32(movieMs),
      u32(0x00010000), u16(0x0100), new Uint8Array(10),
      ...UNITY_MATRIX, new Uint8Array(24),
      u32(hasAudio ? AUDIO_TRACK_ID + 1 : VIDEO_TRACK_ID + 1),
    );

    const videoTrak = this.trak({
      id: VIDEO_TRACK_ID,
      handler: 'vide',
      timescale: VIDEO_TIMESCALE,
      mediaDuration: videoTicks,
      movieDuration: videoMs,
      width,
      height,
      entry: this.videoSampleEntry(),
      samples: video,
      offsets: offsets.video,
      wide,
      edit: null,
    });
    if (!hasAudio) return box('moov', mvhd, videoTrak);

    const audioTrak = this.trak({
      id: AUDIO_TRACK_ID,
      handler: 'soun',
      timescale: rate,
      mediaDuration: audio.reduce((sum, s) => sum + s.duration, 0),
      movieDuration: audioMs,
      width: 0,
      height: 0,
      entry: audioEntry.entry,
      samples: audio,
      offsets: offsets.audio,
      wide,
      edit: audioEntry.preSkip > 0 ? { mediaTime: audioEntry.preSkip, movieDuration: audioMs } : null,
    });
    return box('moov', mvhd, videoTrak, audioTrak);
  }

  private trak(t: {
    id: number;
    handler: 'vide' | 'soun';
    timescale: number;
    mediaDuration: number;
    movieDuration: number;
    width: number;
    height: number;
    entry: Part[];
    samples: readonly Sample[];
    offsets: readonly number[];
    wide: boolean;
    edit: { mediaTime: number; movieDuration: number } | null;
  }): Part[] {
    const isVideo = t.handler === 'vide';
    const tkhd = fullBox(
      'tkhd', 0, 0x3,
      u32(0), u32(0), u32(t.id), u32(0), u32(t.movieDuration),
      new Uint8Array(8), u16(0), u16(0), u16(isVideo ? 0 : 0x0100), u16(0),
      ...UNITY_MATRIX, u32(t.width * 0x10000), u32(t.height * 0x10000),
    );
    const edts = t.edit
      ? [box('edts', fullBox('elst', 0, 0, u32(1), u32(t.edit.movieDuration), u32(t.edit.mediaTime), u16(1), u16(0)))]
      : [];
    const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(t.timescale), u32(t.mediaDuration), u16(0x55c4), u16(0));
    const name = isVideo ? 'MotionForge video' : 'MotionForge audio';
    const hdlr = fullBox('hdlr', 0, 0, u32(0), ascii(t.handler), new Uint8Array(12), ascii(name), u8(0));
    const mediaHeader = isVideo ? fullBox('vmhd', 0, 1, new Uint8Array(8)) : fullBox('smhd', 0, 0, u16(0), u16(0));
    const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));

    const stsd = fullBox('stsd', 0, 0, u32(1), t.entry);
    const stts = fullBox('stts', 0, 0, ...timeToSample(t.samples));
    const keys = t.samples.map((s, i) => (s.isKey ? i + 1 : 0)).filter((i) => i > 0);
    const stss = isVideo && keys.length < t.samples.length ? [fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32))] : [];
    // One sample per chunk: each sample has its own offset, so interleaving needs no bookkeeping.
    const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));
    const stsz = fullBox('stsz', 0, 0, u32(0), u32(t.samples.length), ...t.samples.map((s) => u32(s.data.length)));
    const stco = t.wide
      ? fullBox('co64', 0, 0, u32(t.offsets.length), ...t.offsets.map(u64))
      : fullBox('stco', 0, 0, u32(t.offsets.length), ...t.offsets.map(u32));
    const stbl = box('stbl', stsd, stts, ...stss, stsc, stsz, stco);

    return box('trak', tkhd, ...edts, box('mdia', mdhd, hdlr, box('minf', mediaHeader, dinf, stbl)));
  }

  private videoSampleEntry(): Part[] {
    const { codec, width, height } = this.options.video;
    if (!this.videoConfig) throw new Error(`MP4 mux: no ${codec} configuration record was available`);
    const fourcc = codec === 'h264' ? 'avc1' : codec === 'vp9' ? 'vp09' : 'av01';
    const configBox = codec === 'h264'
      ? box('avcC', this.videoConfig)
      : codec === 'vp9'
        ? fullBox('vpcC', 1, 0, this.videoConfig)
        : box('av1C', this.videoConfig);
    const compressor = new Uint8Array(32);
    // BT.709, limited range: what colour-convert.ts produces.
    const colr = box('colr', ascii('nclx'), u16(1), u16(1), u16(1), u8(0));
    return box(
      fourcc,
      new Uint8Array(6), u16(1),
      u16(0), u16(0), new Uint8Array(12),
      u16(width), u16(height),
      u32(0x00480000), u32(0x00480000), u32(0), u16(1),
      compressor, u16(0x0018), u16(0xffff),
      configBox, colr,
    );
  }

  private audioSampleEntry(): { entry: Part[]; preSkip: number } {
    const audio = this.options.audio!;
    const header = (fourcc: string, rate: number, ...children: Part[]): Part[] =>
      box(fourcc, new Uint8Array(6), u16(1), new Uint8Array(8), u16(audio.channels), u16(16), u16(0), u16(0), u32(rate * 0x10000 >>> 0), ...children);

    if (audio.codec === 'opus') {
      if (!this.audioDescription) {
        this.audioDescription = buildOpusHead(audio.sampleRate, audio.channels);
        this.audioDescriptionSource = 'synthesised';
      }
      const dOps = dOpsFromOpusHead(this.audioDescription);
      // Opus in ISO-BMFF always declares 48 kHz in the sample entry (§4.3.1).
      return { entry: header('Opus', 48_000, box('dOps', dOps)), preSkip: dOpsPreSkip(dOps) };
    }

    if (!this.audioDescription) {
      this.audioDescription = aacAudioSpecificConfig(audio.sampleRate, audio.channels);
      this.audioDescriptionSource = 'synthesised';
    }
    const asc = this.audioDescription;
    const decoderSpecific = [u8(0x05, asc.length), asc];
    const decoderConfig = [u8(0x04, 13 + 2 + asc.length, 0x40, 0x15), u8(0, 0, 0), u32(0), u32(0), ...decoderSpecific];
    const slConfig = u8(0x06, 0x01, 0x02);
    const esLength = 3 + partLength(decoderConfig) + slConfig.length;
    const esds = fullBox('esds', 0, 0, u8(0x03, esLength), u16(0), u8(0), decoderConfig, slConfig);
    return { entry: header('mp4a', audio.sampleRate, esds), preSkip: 0 };
  }
}
