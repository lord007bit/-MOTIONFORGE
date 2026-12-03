/**
 * Codec strings and codec configuration records (R7.3).
 *
 * Two jobs, both about telling a decoder what it is about to receive:
 *
 * 1. **Codec strings at the right level.** A codec string names a profile *and a level*, and the
 *    level is a promise about picture size and rate. `avc1.42001f` (Baseline, level 3.1) caps a
 *    frame at 3,600 macroblocks — 1280 × 720 — so a browser that can encode H.264 at 1080p
 *    correctly answers `supported: false` for it at 1920 × 1080. Measured in R7.1 on Chromium 147:
 *    `avc1.42001f` false, `avc1.640028` (High, 4.0) true, at the same size. Part of "no H.264 in
 *    this build" in earlier stages was this level, not a missing encoder. So the strings are
 *    computed from the size and rate here, from each standard's level table.
 * 2. **Configuration records for ISO-BMFF** (`vpcC`, `av1C`, `dOps`, the AAC `esds`). WebCodecs
 *    hands out an `avcC` for H.264 and an `OpusHead` for Opus, but nothing for VP9, and nothing for
 *    AV1 (measured: `decoderConfig.description` is `undefined` for both), so those records are
 *    built from the codec string and, for AV1, from the sequence header in the first key frame.
 *
 * Nothing here knows about a container's layout; `mp4.ts` places these bytes, `mp4-read.ts`
 * reads them back and turns them into the codec string a decoder is configured with.
 */

// ---- levels ------------------------------------------------------------------------------------

/** H.264 Table A-1: level_idc, max macroblocks per second, max frame size in macroblocks. */
const H264_LEVELS: readonly (readonly [number, number, number])[] = [
  [30, 40_500, 1_620],
  [31, 108_000, 3_600],
  [32, 216_000, 5_120],
  [40, 245_760, 8_192],
  [42, 522_240, 8_704],
  [50, 589_824, 22_080],
  [51, 983_040, 36_864],
  [52, 2_073_600, 36_864],
  [60, 4_177_920, 139_264],
  [61, 8_355_840, 139_264],
  [62, 16_711_680, 139_264],
];

/** The lowest H.264 level that admits this picture size and rate. */
export function h264Level(width: number, height: number, fps: number): number {
  const frameMbs = Math.ceil(width / 16) * Math.ceil(height / 16);
  const mbps = frameMbs * fps;
  for (const [level, maxMbps, maxFs] of H264_LEVELS) {
    if (frameMbs <= maxFs && mbps <= maxMbps) return level;
  }
  return 62;
}

/** VP9 levels (VP9 bitstream spec, Annex A): level × 10, max luma picture size, max luma rate. */
const VP9_LEVELS: readonly (readonly [number, number, number])[] = [
  [10, 36_864, 829_440],
  [11, 73_728, 2_764_800],
  [20, 122_880, 4_608_000],
  [21, 245_760, 9_216_000],
  [30, 552_960, 20_736_000],
  [31, 983_040, 36_864_000],
  [40, 2_228_224, 83_558_400],
  [41, 2_228_224, 160_432_128],
  [50, 8_912_896, 311_951_360],
  [51, 8_912_896, 588_251_136],
  [52, 8_912_896, 1_176_502_272],
  [60, 35_651_584, 1_176_502_272],
  [61, 35_651_584, 2_353_004_544],
  [62, 35_651_584, 4_706_009_088],
];

export function vp9Level(width: number, height: number, fps: number): number {
  const size = width * height;
  for (const [level, maxSize, maxRate] of VP9_LEVELS) {
    if (size <= maxSize && size * fps <= maxRate) return level;
  }
  return 62;
}

/** AV1 Annex A.3: seq_level_idx, max picture size, max width, max height, max display rate. */
const AV1_LEVELS: readonly (readonly [number, number, number, number, number])[] = [
  [0, 147_456, 2_048, 1_152, 4_423_680],
  [1, 278_784, 2_816, 1_584, 8_363_520],
  [4, 665_856, 4_352, 2_448, 19_975_680],
  [5, 1_065_024, 5_504, 3_096, 31_950_720],
  [8, 2_359_296, 6_144, 3_456, 70_778_880],
  [9, 2_359_296, 6_144, 3_456, 141_557_760],
  [12, 8_912_896, 8_192, 4_352, 267_386_880],
  [13, 8_912_896, 8_192, 4_352, 534_773_760],
  [14, 8_912_896, 8_192, 4_352, 1_069_547_520],
  [16, 35_651_584, 16_384, 8_704, 1_069_547_520],
  [17, 35_651_584, 16_384, 8_704, 2_139_095_040],
  [18, 35_651_584, 16_384, 8_704, 4_278_190_080],
];

export function av1Level(width: number, height: number, fps: number): number {
  const size = width * height;
  for (const [level, maxSize, maxW, maxH, maxRate] of AV1_LEVELS) {
    if (size <= maxSize && width <= maxW && height <= maxH && size * fps <= maxRate) return level;
  }
  return 18;
}

const hex2 = (value: number): string => value.toString(16).padStart(2, '0');
const dec2 = (value: number): string => String(value).padStart(2, '0');

/**
 * Candidate codec strings for one codec at one size, in order of preference.
 *
 * H.264 offers High, then Main, then Constrained Baseline at the same level: an encoder may
 * support only some profiles, and High compresses best. VP9 is profile 0 (8-bit 4:2:0) and AV1
 * Main profile 8-bit, the only formats the exporter feeds (I420, `colour-convert.ts`).
 */
export function codecStringCandidates(codec: 'h264' | 'vp9' | 'av1' | 'vp8', width: number, height: number, fps: number): readonly string[] {
  switch (codec) {
    case 'h264': {
      const level = hex2(h264Level(width, height, fps));
      return [`avc1.6400${level}`, `avc1.4d40${level}`, `avc1.42e0${level}`];
    }
    case 'vp9':
      return [`vp09.00.${dec2(vp9Level(width, height, fps))}.08`];
    case 'av1':
      return [`av01.0.${dec2(av1Level(width, height, fps))}M.08`];
    case 'vp8':
      return ['vp8'];
    default:
      return [];
  }
}

// ---- bit reader ----------------------------------------------------------------------------------

class BitReader {
  private bit = 0;
  constructor(private readonly bytes: Uint8Array, private readonly end = bytes.length) {}
  read(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1) {
      const byte = this.bit >> 3;
      if (byte >= this.end) throw new Error('AV1 sequence header ended early');
      value = value * 2 + ((this.bytes[byte]! >> (7 - (this.bit & 7))) & 1);
      this.bit += 1;
    }
    return value;
  }
  uvlc(): number {
    let leadingZeros = 0;
    while (this.read(1) === 0) {
      leadingZeros += 1;
      if (leadingZeros >= 32) return 2 ** 32 - 1;
    }
    return leadingZeros === 0 ? 0 : this.read(leadingZeros) + 2 ** leadingZeros - 1;
  }
}

// ---- AV1 ---------------------------------------------------------------------------------------

/** One OBU located in a temporal unit. */
export interface Av1Obu {
  readonly type: number;
  /** Offset of the OBU header. */
  readonly start: number;
  /** Offset just past the payload. */
  readonly end: number;
  /** Offset of the payload. */
  readonly payloadStart: number;
}

function readLeb128(bytes: Uint8Array, offset: number): { value: number; length: number } {
  let value = 0;
  for (let i = 0; i < 8; i += 1) {
    const byte = bytes[offset + i];
    if (byte === undefined) throw new Error('AV1 OBU size ran past the end of the data');
    value += (byte & 0x7f) * 2 ** (7 * i);
    if ((byte & 0x80) === 0) return { value, length: i + 1 };
  }
  throw new Error('AV1 OBU size is longer than 8 bytes');
}

/** Split a low-overhead-format temporal unit (what WebCodecs emits) into its OBUs. */
export function av1Obus(data: Uint8Array): Av1Obu[] {
  const out: Av1Obu[] = [];
  let offset = 0;
  while (offset < data.length) {
    const header = data[offset]!;
    if (header & 0x80) throw new Error('AV1 OBU forbidden bit is set');
    const type = (header >> 3) & 0x0f;
    const extension = (header >> 2) & 1;
    const hasSize = (header >> 1) & 1;
    let cursor = offset + 1 + extension;
    let size: number;
    if (hasSize) {
      const leb = readLeb128(data, cursor);
      cursor += leb.length;
      size = leb.value;
    } else {
      size = data.length - cursor;
    }
    const end = cursor + size;
    if (end > data.length) throw new Error('AV1 OBU runs past the end of the temporal unit');
    out.push({ type, start: offset, end, payloadStart: cursor });
    offset = end;
  }
  return out;
}

export const AV1_OBU_SEQUENCE_HEADER = 1;
export const AV1_OBU_TEMPORAL_DELIMITER = 2;

export interface Av1SequenceInfo {
  readonly seqProfile: number;
  readonly seqLevelIdx0: number;
  readonly seqTier0: number;
  readonly highBitdepth: number;
  readonly twelveBit: number;
  readonly monochrome: number;
  readonly chromaSubsamplingX: number;
  readonly chromaSubsamplingY: number;
  readonly chromaSamplePosition: number;
  readonly maxFrameWidth: number;
  readonly maxFrameHeight: number;
}

/** Parse the fields `av1C` repeats from a sequence header OBU payload (AV1 spec §5.5). */
export function parseAv1SequenceHeader(payload: Uint8Array): Av1SequenceInfo {
  const r = new BitReader(payload);
  const seqProfile = r.read(3);
  r.read(1); // still_picture
  const reduced = r.read(1);
  let seqLevelIdx0 = 0;
  let seqTier0 = 0;
  if (reduced) {
    seqLevelIdx0 = r.read(5);
  } else {
    const timingInfoPresent = r.read(1);
    let decoderModelInfoPresent = 0;
    let bufferDelayLength = 0;
    if (timingInfoPresent) {
      r.read(32); // num_units_in_display_tick
      r.read(32); // time_scale
      if (r.read(1)) r.uvlc(); // equal_picture_interval → num_ticks_per_picture_minus_1
      decoderModelInfoPresent = r.read(1);
      if (decoderModelInfoPresent) {
        bufferDelayLength = r.read(5) + 1;
        r.read(32); // num_units_in_decoding_tick
        r.read(5); // buffer_removal_time_length_minus_1
        r.read(5); // frame_presentation_time_length_minus_1
      }
    }
    const initialDisplayDelayPresent = r.read(1);
    const operatingPoints = r.read(5) + 1;
    for (let i = 0; i < operatingPoints; i += 1) {
      r.read(12); // operating_point_idc
      const level = r.read(5);
      const tier = level > 7 ? r.read(1) : 0;
      if (i === 0) {
        seqLevelIdx0 = level;
        seqTier0 = tier;
      }
      if (decoderModelInfoPresent && r.read(1)) {
        r.read(bufferDelayLength);
        r.read(bufferDelayLength);
        r.read(1);
      }
      if (initialDisplayDelayPresent && r.read(1)) r.read(4);
    }
  }
  const widthBits = r.read(4) + 1;
  const heightBits = r.read(4) + 1;
  const maxFrameWidth = r.read(widthBits) + 1;
  const maxFrameHeight = r.read(heightBits) + 1;
  const frameIdNumbersPresent = reduced ? 0 : r.read(1);
  if (frameIdNumbersPresent) {
    r.read(4);
    r.read(3);
  }
  r.read(1); // use_128x128_superblock
  r.read(1); // enable_filter_intra
  r.read(1); // enable_intra_edge_filter
  if (!reduced) {
    r.read(1); // enable_interintra_compound
    r.read(1); // enable_masked_compound
    r.read(1); // enable_warped_motion
    r.read(1); // enable_dual_filter
    const enableOrderHint = r.read(1);
    if (enableOrderHint) {
      r.read(1); // enable_jnt_comp
      r.read(1); // enable_ref_frame_mvs
    }
    const chooseScreenContentTools = r.read(1);
    const forceScreenContentTools = chooseScreenContentTools ? 2 : r.read(1);
    if (forceScreenContentTools > 0) {
      const chooseIntegerMv = r.read(1);
      if (!chooseIntegerMv) r.read(1);
    }
    if (enableOrderHint) r.read(3);
  }
  r.read(1); // enable_superres
  r.read(1); // enable_cdef
  r.read(1); // enable_restoration
  // color_config()
  const highBitdepth = r.read(1);
  let twelveBit = 0;
  if (seqProfile === 2 && highBitdepth) twelveBit = r.read(1);
  const monochrome = seqProfile === 1 ? 0 : r.read(1);
  let primaries = 2;
  let transfer = 2;
  let matrix = 2;
  if (r.read(1)) {
    primaries = r.read(8);
    transfer = r.read(8);
    matrix = r.read(8);
  }
  let sx = 1;
  let sy = 1;
  let chromaSamplePosition = 0;
  if (monochrome) {
    r.read(1);
  } else if (primaries === 1 && transfer === 13 && matrix === 0) {
    sx = 0;
    sy = 0;
  } else {
    r.read(1); // color_range
    if (seqProfile === 0) {
      sx = 1;
      sy = 1;
    } else if (seqProfile === 1) {
      sx = 0;
      sy = 0;
    } else if (twelveBit) {
      sx = r.read(1);
      sy = sx ? r.read(1) : 0;
    } else {
      sx = 1;
      sy = 0;
    }
    if (sx && sy) chromaSamplePosition = r.read(2);
  }
  return {
    seqProfile,
    seqLevelIdx0,
    seqTier0,
    highBitdepth,
    twelveBit,
    monochrome,
    chromaSubsamplingX: sx,
    chromaSubsamplingY: sy,
    chromaSamplePosition,
    maxFrameWidth,
    maxFrameHeight,
  };
}

/**
 * Build an `AV1CodecConfigurationRecord` (AV1-ISOBMFF §2.3) from the first key frame.
 *
 * The fixed four bytes repeat the sequence header's profile, level, tier and colour format, and
 * `configOBUs` carries the sequence header itself, so a decoder configured from the file alone
 * knows the stream before the first sample.
 */
export function av1ConfigFromKeyFrame(data: Uint8Array): Uint8Array {
  const sequence = av1Obus(data).find((obu) => obu.type === AV1_OBU_SEQUENCE_HEADER);
  if (!sequence) throw new Error('the first AV1 key frame carries no sequence header, so no av1C can be written');
  const info = parseAv1SequenceHeader(data.subarray(sequence.payloadStart, sequence.end));
  const obu = data.subarray(sequence.start, sequence.end);
  const out = new Uint8Array(4 + obu.length);
  out[0] = 0x81; // marker 1, version 1
  out[1] = (info.seqProfile << 5) | info.seqLevelIdx0;
  out[2] =
    (info.seqTier0 << 7) |
    (info.highBitdepth << 6) |
    (info.twelveBit << 5) |
    (info.monochrome << 4) |
    (info.chromaSubsamplingX << 3) |
    (info.chromaSubsamplingY << 2) |
    info.chromaSamplePosition;
  out[3] = 0; // no initial_presentation_delay
  out.set(obu, 4);
  return out;
}

/** Remove temporal delimiter OBUs, which AV1-ISOBMFF §2.4 says samples should not contain. */
export function stripAv1TemporalDelimiters(data: Uint8Array): Uint8Array {
  const obus = av1Obus(data);
  if (!obus.some((obu) => obu.type === AV1_OBU_TEMPORAL_DELIMITER)) return data;
  const kept = obus.filter((obu) => obu.type !== AV1_OBU_TEMPORAL_DELIMITER);
  const out = new Uint8Array(kept.reduce((sum, obu) => sum + (obu.end - obu.start), 0));
  let offset = 0;
  for (const obu of kept) {
    out.set(data.subarray(obu.start, obu.end), offset);
    offset += obu.end - obu.start;
  }
  return out;
}

// ---- VP9 ---------------------------------------------------------------------------------------

/**
 * `VPCodecConfigurationRecord` (VP-ISOBMFF §2.2), the body of a version-1 `vpcC` full box, for
 * the profile and level in a `vp09.PP.LL.DD` string. 4:2:0 co-sited, limited range, BT.709 — what
 * `colour-convert.ts` produces.
 */
export function vp9Config(codecString: string): Uint8Array {
  const match = /^vp09\.(\d\d)\.(\d\d)\.(\d\d)/.exec(codecString);
  if (!match) throw new Error(`"${codecString}" is not a vp09 codec string`);
  const profile = Number(match[1]);
  const level = Number(match[2]);
  const bitDepth = Number(match[3]);
  return new Uint8Array([
    profile,
    level,
    (bitDepth << 4) | (1 << 1) | 0, // bitDepth, chroma 4:2:0 co-sited (1), limited range
    1, // colour primaries BT.709
    1, // transfer BT.709
    1, // matrix BT.709
    0,
    0, // no codec initialisation data
  ]);
}

// ---- Opus --------------------------------------------------------------------------------------

/**
 * `OpusSpecificBox` body (Opus-in-ISOBMFF §4.3.2) from an `OpusHead` (RFC 7845 §5.1).
 *
 * Same fields, different byte order: `OpusHead` is little-endian, `dOps` big-endian, and its
 * version is 0 where the head's is 1. Copying the head verbatim — the obvious shortcut — writes a
 * pre-skip of 14,337 samples for 312 and a sample rate of 2,159,738,880 Hz.
 */
export function dOpsFromOpusHead(head: Uint8Array): Uint8Array {
  if (head.length < 19 || String.fromCharCode(...head.subarray(0, 8)) !== 'OpusHead') {
    throw new Error('the Opus encoder description is not an OpusHead');
  }
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const channels = head[9]!;
  const family = head[18]!;
  const mapping = family === 0 ? new Uint8Array(0) : head.subarray(19, 19 + 2 + channels);
  const out = new Uint8Array(11 + mapping.length);
  const o = new DataView(out.buffer);
  o.setUint8(0, 0);
  o.setUint8(1, channels);
  o.setUint16(2, view.getUint16(10, true));
  o.setUint32(4, view.getUint32(12, true));
  o.setInt16(8, view.getInt16(16, true));
  o.setUint8(10, family);
  out.set(mapping, 11);
  return out;
}

/** The pre-skip, in 48 kHz samples, recorded in a `dOps` body. */
export function dOpsPreSkip(dOps: Uint8Array): number {
  return dOps.length >= 4 ? (dOps[2]! << 8) | dOps[3]! : 0;
}

// ---- AAC ---------------------------------------------------------------------------------------

const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

/** A two-byte AAC-LC `AudioSpecificConfig`, for an encoder that did not supply one. */
export function aacAudioSpecificConfig(sampleRate: number, channels: number): Uint8Array {
  const index = AAC_RATES.indexOf(sampleRate);
  if (index < 0) throw new Error(`AAC cannot describe a ${String(sampleRate)} Hz stream with a sample-rate index`);
  const value = (2 << 11) | (index << 7) | (channels << 3);
  return new Uint8Array([value >> 8, value & 0xff]);
}

/** Read the audio object type from an `AudioSpecificConfig` (for the `mp4a.40.N` string). */
export function aacObjectType(asc: Uint8Array): number {
  return asc.length > 0 ? asc[0]! >> 3 : 0;
}

// ---- codec strings read back from a file -----------------------------------------------------------

/** `avc1.PPCCLL` from an `avcC` body: profile, constraint flags and level are bytes 1–3. */
export function avcCodecString(avcC: Uint8Array): string {
  if (avcC.length < 4) throw new Error('the avcC record is too short');
  return `avc1.${hex2(avcC[1]!)}${hex2(avcC[2]!)}${hex2(avcC[3]!)}`;
}

/** `vp09.PP.LL.DD` from a `vpcC` body. */
export function vp9CodecString(vpcC: Uint8Array): string {
  if (vpcC.length < 3) throw new Error('the vpcC record is too short');
  return `vp09.${dec2(vpcC[0]!)}.${dec2(vpcC[1]!)}.${dec2(vpcC[2]! >> 4)}`;
}

/** `av01.P.LLT.DD` from an `av1C` body. */
export function av1CodecString(av1C: Uint8Array): string {
  if (av1C.length < 4 || av1C[0] !== 0x81) throw new Error('the av1C record has no marker/version byte 0x81');
  const profile = av1C[1]! >> 5;
  const level = av1C[1]! & 0x1f;
  const tier = av1C[2]! >> 7 ? 'H' : 'M';
  const highBitdepth = (av1C[2]! >> 6) & 1;
  const twelveBit = (av1C[2]! >> 5) & 1;
  const depth = highBitdepth ? (twelveBit ? 12 : 10) : 8;
  return `av01.${String(profile)}.${dec2(level)}${tier}.${dec2(depth)}`;
}
