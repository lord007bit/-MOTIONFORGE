/**
 * WebM muxer.
 *
 * Writes VP8/VP9/AV1 video and Opus audio into a Matroska-shaped WebM container, from chunks the
 * browser's `VideoEncoder`/`AudioEncoder` produce.
 *
 * ## The three things that make a muxed file playable
 *
 * 1. **Timestamps are in the container's timecode scale**, not seconds and not microseconds.
 *    WebCodecs hands out microsecond timestamps; the container here uses milliseconds
 *    (`TimecodeScale = 1_000_000`). A muxer that wrote raw WebCodecs timestamps produces a file
 *    whose duration is 1000× wrong, and which some players play as a still frame.
 * 2. **Every block carries a relative timecode**, and a Cluster's timecode is the base for its
 *    blocks. A block at an absolute time gets a relative one, and the cluster is cut when the
 *    relative value would exceed a signed 16-bit integer.
 * 3. **Codec private data must be carried through.** Opus needs its `OpusHead` and `OpusTags`
 *    (`CodecPrivate` = `0x4f70757348656164…`); without it a decoder has no channel count or
 *    pre-skip and the audio either fails to decode or starts at the wrong place.
 *
 * ## Streaming rather than seeking
 *
 * The Segment and Cluster sizes are written as **unknown**. This is legal Matroska and is what every
 * browser-side muxer does, because it lets a single pass emit clusters without ever seeking back to
 * patch a length — which matters when the output is a growing buffer rather than a file. The cost
 * is that there is no SeekHead and no Cues; seeking in the result is by linear scan. For an exported
 * short clip that is an acceptable, documented trade rather than an oversight.
 *
 * ## What is deliberately not here
 *
 * No MP4 — that is `mp4.ts` (R7.3), a separate writer behind the same `VideoMuxer` interface.
 * Stage 1 had no MP4 because the probe it ran asked for `avc1.42001f`, a level too low for 1080p,
 * and read the refusal as "no H.264 encoder"; R7.1 re-measured per size (see `capabilities.ts`
 * and ADR-0025). WebM stays the default container, because VP9 + Opus is the combination every
 * Chromium build measured so far can encode.
 */
import { Buffer } from './buffer.js';
import { Element, ID, TRACK_TYPE, element, encodeSize, encodeId, uint, float, string, binary } from './ebml.js';

/** Video codec ids as they appear in `CodecID`, per the Matroska codec registry. */
const VIDEO_CODEC_IDS: Record<string, string> = {
  vp8: 'V_VP8',
  vp9: 'V_VP9',
  av1: 'V_AV1',
};

const AUDIO_CODEC_IDS: Record<string, string> = {
  opus: 'A_OPUS',
  vorbis: 'A_VORBIS',
};

export interface VideoTrackConfig {
  readonly codec: 'vp8' | 'vp9' | 'av1';
  readonly width: number;
  readonly height: number;
  /** Nominal frame duration in nanoseconds. Omitted when unknown. */
  readonly frameDurationNs?: number;
}

export interface AudioTrackConfig {
  readonly codec: 'opus' | 'vorbis';
  readonly sampleRate: number;
  readonly channels: number;
  /**
   * Codec initialisation data from the encoder's `decoderConfig.description`.
   *
   * For Opus this is the `OpusHead` structure. It is **required** in practice: a decoder that
   * cannot find it falls back to guesses and produces either silence or a pitch-shifted track.
   */
  readonly codecPrivate: Uint8Array | null;
}

export interface MuxerOptions {
  readonly video: VideoTrackConfig;
  readonly audio?: AudioTrackConfig | null;
  /** Total duration in milliseconds, when known up front. Written into `Info.Duration`. */
  readonly durationMs?: number;
  readonly writingApp?: string;
}

/** One encoded chunk, in the shape `VideoEncoder`/`AudioEncoder` deliver. */
export interface EncodedChunk {
  /** Microseconds, as WebCodecs reports it. */
  readonly timestampUs: number;
  readonly durationUs: number;
  readonly data: Uint8Array;
  /** `true` for a keyframe. Affects nothing structurally in WebM, but is recorded. */
  readonly isKey: boolean;
}

const VIDEO_TRACK = 1;
const AUDIO_TRACK = 2;

/**
 * Matroska `TimecodeScale` in nanoseconds.
 *
 * 1 ms per tick. This is the value every browser muxer uses, and it keeps the 16-bit relative block
 * timecode meaningful for clusters up to ~32 s.
 */
const TIMECODE_SCALE_NS = 1_000_000;

/** A cluster is cut once the relative timecode would overflow a signed 16-bit integer. */
const MAX_CLUSTER_MS = 30_000;

export class WebmMuxer {
  private readonly options: MuxerOptions;
  private readonly out = new Buffer(1 << 20);
  private headerWritten = false;

  private cluster: Buffer | null = null;
  private clusterStartMs = 0;
  private pendingAudio: EncodedChunk[] = [];

  private videoChunks = 0;
  private audioChunks = 0;
  /**
   * Audio codec private data, supplied late.
   *
   * The Tracks element is written on the **first chunk of either kind**, and Opus only reveals its
   * `OpusHead` through the encoder's `output` metadata — which arrives with the first *audio*
   * chunk. If video is submitted first (the normal case), Tracks has already been written by the
   * time the OpusHead exists.
   *
   * Two ways out: buffer the whole export until both are known (unbounded memory), or write Tracks
   * lazily and patch this field before it is written. This is the second: the runner calls
   * `setAudioCodecPrivate` from the audio sink, and `writeHeader` reads it at write time. The
   * invariant that makes it safe is that **Tracks is written before any cluster**, so the patch
   * always lands before the bytes it affects.
   */
  private audioCodecPrivate: Uint8Array | null = null;
  private readonly frameDurationMs: number;
  private durationMs: number;

  constructor(options: MuxerOptions) {
    this.options = options;
    this.frameDurationMs = (options.video.frameDurationNs ?? 0) / 1_000_000;
    this.durationMs = options.durationMs ?? 0;
  }

  get chunkCounts(): { readonly video: number; readonly audio: number } {
    return { video: this.videoChunks, audio: this.audioChunks };
  }

  /**
   * Patch the audio track's `CodecPrivate` with the encoder's own `OpusHead`.
   *
   * ## Why this is best-effort rather than required
   *
   * The `Tracks` element is written when the first chunk of either kind arrives, and WebCodecs
   * delivers an audio encoder's `decoderConfig.description` with the first *audio* output — which,
   * in the normal case of a video-first pipeline, is after the header. (Measured: it is. The first
   * version of this method threw in that situation and every audio-video export failed.)
   *
   * Neither of the alternatives is acceptable. Buffering the export until both are known is
   * unbounded memory on exactly the path that must stay bounded. Throwing means an audio-video
   * export cannot complete in the ordinary ordering.
   *
   * So the header falls back to a synthesised `OpusHead` built from the fields already declared in
   * the track (`buildOpusHead`), and this method overwrites it with the encoder's own bytes
   * whenever they arrive first. A late arrival is therefore not an error — it is simply unused,
   * and `audioCodecPrivateSource()` reports which of the two ended up in the file so the evidence
   * can say so.
   */
  setAudioCodecPrivate(value: Uint8Array | null): void {
    if (!this.headerWritten && value) this.audioCodecPrivate = value;
  }

  /**
   * Where the audio track's codec private data came from: the encoder, or a synthesised head.
   *
   * Recorded rather than inferred. A verifier that says "the track has CodecPrivate" is telling the
   * truth either way, but a reader deserves to know whether the pre-skip came from the encoder that
   * produced the samples or from this file's defaults.
   */
  audioCodecPrivateSource(): 'encoder' | 'synthesised' | 'none' {
    if (!this.options.audio) return 'none';
    if (this.options.audio.codecPrivate || this.audioCodecPrivate) return 'encoder';
    return 'synthesised';
  }

  /** Write the EBML header, Segment, Info and Tracks. Idempotent. */
  private writeHeader(): void {
    if (this.headerWritten) return;
    this.headerWritten = true;

    this.out.writeBytes(
      element(ID.EBML, [
        uint(ID.EBMLVersion, 1),
        uint(ID.EBMLReadVersion, 1),
        uint(ID.EBMLMaxIDLength, 4),
        uint(ID.EBMLMaxSizeLength, 8),
        string(ID.DocType, 'webm'),
        uint(ID.DocTypeVersion, 4),
        uint(ID.DocTypeReadVersion, 2),
      ]).toBytes(),
    );

    /**
     * Segment with unknown size. Its payload is written sequentially from here on and closed by
     * end-of-file, which is the streaming form described in the file comment.
     */
    this.out.writeBytes(encodeId(ID.Segment));
    this.out.writeBytes(encodeSize(null));

    const info = element(ID.Info, [
      uint(ID.TimecodeScale, TIMECODE_SCALE_NS),
      string(ID.MuxingApp, 'MotionForge'),
      string(ID.WritingApp, this.options.writingApp ?? 'MotionForge'),
      ...(this.durationMs > 0 ? [float(ID.Duration, this.durationMs)] : []),
    ]);
    this.out.writeBytes(info.toBytes());

    const trackEntries: Element[] = [];
    trackEntries.push(
      element(ID.TrackEntry, [
        uint(ID.TrackNumber, VIDEO_TRACK),
        uint(ID.TrackUID, VIDEO_TRACK),
        uint(ID.TrackType, TRACK_TYPE.video),
        uint(ID.FlagLacing, 0),
        string(ID.CodecID, VIDEO_CODEC_IDS[this.options.video.codec] ?? 'V_VP9'),
        ...(this.frameDurationMs > 0
          ? [uint(ID.DefaultDuration, Math.round(this.frameDurationMs * 1_000_000))]
          : []),
        element(ID.Video, [
          uint(ID.PixelWidth, this.options.video.width),
          uint(ID.PixelHeight, this.options.video.height),
        ]),
      ]),
    );

    if (this.options.audio) {
      const audio = this.options.audio;
      const codecPrivate =
        audio.codecPrivate ?? this.audioCodecPrivate ?? (audio.codec === 'opus' ? buildOpusHead(audio.sampleRate, audio.channels) : null);
      trackEntries.push(
        element(ID.TrackEntry, [
          uint(ID.TrackNumber, AUDIO_TRACK),
          uint(ID.TrackUID, AUDIO_TRACK),
          uint(ID.TrackType, TRACK_TYPE.audio),
          uint(ID.FlagLacing, 0),
          string(ID.CodecID, AUDIO_CODEC_IDS[audio.codec] ?? 'A_OPUS'),
          ...(codecPrivate ? [binary(ID.CodecPrivate, codecPrivate)] : []),
          element(ID.Audio, [
            float(ID.SamplingFrequency, audio.sampleRate),
            uint(ID.Channels, audio.channels),
            uint(ID.BitDepth, 16),
          ]),
        ]),
      );
    }

    this.out.writeBytes(element(ID.Tracks, trackEntries).toBytes());
  }

  /** Start a cluster if none is open, or cut one if the current one is full. */
  private ensureCluster(videoMs: number): void {
    if (this.cluster && videoMs - this.clusterStartMs < MAX_CLUSTER_MS) return;
    this.closeCluster();
    this.cluster = new Buffer(256 * 1024);
    this.clusterStartMs = videoMs;
    // Cluster timecode, then every block inside is relative to it.
    this.cluster.writeBytes(uint(ID.Timecode, Math.max(0, Math.round(videoMs))).toBytes());
    // Audio that arrived before the first video frame goes into the first cluster.
    if (this.pendingAudio.length > 0) {
      for (const chunk of this.pendingAudio) this.writeAudioBlock(chunk);
      this.pendingAudio = [];
    }
  }

  /** Write one block header: track VINT, signed 16-bit relative timecode, flags. */
  private writeBlockHeader(track: number, relativeMs: number, isKey: boolean): Uint8Array {
    const header = new Uint8Array(4);
    // Track number as a VINT — 1 byte suffices for tracks 1 and 2.
    header[0] = 0x80 | (track & 0x7f);
    // Relative timecode, signed 16-bit, big-endian.
    const value = Math.max(-32768, Math.min(32767, Math.round(relativeMs))) & 0xffff;
    header[1] = (value >> 8) & 0xff;
    header[2] = value & 0xff;
    // Flags: bit 0x80 = keyframe.
    header[3] = isKey ? 0x80 : 0x00;
    return header;
  }

  private writeAudioBlock(chunk: EncodedChunk): void {
    if (!this.cluster) {
      this.pendingAudio.push(chunk);
      return;
    }
    const relativeMs = chunk.timestampUs / 1000 - this.clusterStartMs;
    if (relativeMs > 32767) {
      // Too far from the cluster base to express; hold it for the next cluster.
      this.pendingAudio.push(chunk);
      return;
    }
    const payload = new Buffer(chunk.data.length + 4);
    payload.writeBytes(this.writeBlockHeader(AUDIO_TRACK, relativeMs, true));
    payload.writeBytes(chunk.data);
    this.cluster.writeBytes(element(ID.SimpleBlock, [payload.toUint8Array()]).toBytes());
    this.audioChunks += 1;
  }

  /** Append an encoded video frame. */
  addVideoChunk(chunk: EncodedChunk): void {
    this.writeHeader();
    const ms = chunk.timestampUs / 1000;
    this.ensureCluster(ms);

    // Audio that arrived early and could not be placed yet belongs before this frame.
    if (this.pendingAudio.length > 0) {
      for (const audio of this.pendingAudio) this.writeAudioBlock(audio);
      this.pendingAudio = [];
    }

    const relativeMs = ms - this.clusterStartMs;
    const header = this.writeBlockHeader(VIDEO_TRACK, relativeMs, chunk.isKey);
    const payload = new Buffer(chunk.data.length + header.length);
    payload.writeBytes(header);
    payload.writeBytes(chunk.data);
    this.cluster!.writeBytes(element(ID.SimpleBlock, [payload.toUint8Array()]).toBytes());
    this.videoChunks += 1;

    this.durationMs = Math.max(this.durationMs, ms + chunk.durationUs / 1000);
  }

  /** Append an encoded audio chunk. Audio may arrive before or between video frames. */
  addAudioChunk(chunk: EncodedChunk): void {
    this.writeHeader();
    if (!this.cluster) {
      this.pendingAudio.push(chunk);
      return;
    }
    this.writeAudioBlock(chunk);
  }

  private closeCluster(): void {
    if (!this.cluster) return;
    /**
     * The Cluster is written with unknown size for the same reason the Segment is: its length is
     * only known now, and the destination is a growing buffer rather than a seekable file.
     */
    this.out.writeBytes(encodeId(ID.Cluster));
    this.out.writeBytes(encodeSize(null));
    this.out.writeBytes(this.cluster.view());
    this.cluster = null;
  }

  /**
   * Flush everything and return the finished file.
   *
   * Any audio chunk still pending is placed in a final cluster of its own rather than dropped:
   * silently losing the tail of an audio track is the kind of defect a duration check would catch
   * but a listener might not notice until the last second of the export.
   */
  finish(): Uint8Array {
    this.writeHeader();
    if (this.pendingAudio.length > 0 && !this.cluster) {
      this.cluster = new Buffer(64 * 1024);
      this.clusterStartMs = this.pendingAudio[0]!.timestampUs / 1000;
      this.cluster.writeBytes(uint(ID.Timecode, Math.round(this.clusterStartMs)).toBytes());
      for (const chunk of this.pendingAudio) this.writeAudioBlock(chunk);
      this.pendingAudio = [];
    } else if (this.pendingAudio.length > 0 && this.cluster) {
      for (const chunk of this.pendingAudio) {
        // Late audio beyond the cluster window gets its own cluster.
        const relative = chunk.timestampUs / 1000 - this.clusterStartMs;
        if (relative > 32767) {
          this.closeCluster();
          this.cluster = new Buffer(64 * 1024);
          this.clusterStartMs = chunk.timestampUs / 1000;
          this.cluster.writeBytes(uint(ID.Timecode, Math.round(this.clusterStartMs)).toBytes());
        }
        this.writeAudioBlock(chunk);
      }
      this.pendingAudio = [];
    }
    this.closeCluster();
    return this.out.toUint8Array();
  }

  /** Bytes produced so far. Useful for progress reporting without finishing the file. */
  get bytesWritten(): number {
    return this.out.length + (this.cluster?.length ?? 0);
  }
}

/**
 * Build an `OpusHead` (RFC 7845 §5.1) from the fields the track already declares.
 *
 * Layout, 19 bytes:
 * ```
 *   0..7   "OpusHead"
 *   8      version (1)
 *   9      channel count
 *   10..11 pre-skip, little-endian  (312 = 6.5 ms, libopus's default)
 *   12..15 input sample rate, LE
 *   16..17 output gain, LE signed    (0 dB)
 *   18     channel mapping family    (0 = mono/stereo)
 * ```
 *
 * The pre-skip matters: it tells the decoder how many samples at the start of the stream are
 * encoder warm-up and must be discarded. Omitting it or setting it to zero makes every exported
 * file begin with a short click, and shifts the whole track earlier against the video by 6.5 ms.
 */
export function buildOpusHead(sampleRate: number, channels: number): Uint8Array {
  const head = new Uint8Array(19);
  head.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0); // "OpusHead"
  head[8] = 1;
  head[9] = channels;
  const preSkip = 312;
  head[10] = preSkip & 0xff;
  head[11] = (preSkip >> 8) & 0xff;
  head[12] = sampleRate & 0xff;
  head[13] = (sampleRate >> 8) & 0xff;
  head[14] = (sampleRate >> 16) & 0xff;
  head[15] = (sampleRate >> 24) & 0xff;
  head[16] = 0; // output gain, 0 dB
  head[17] = 0;
  head[18] = channels <= 2 ? 0 : 1; // mapping family
  return head;
}

export { TIMECODE_SCALE_NS, VIDEO_TRACK, AUDIO_TRACK };
