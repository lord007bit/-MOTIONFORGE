/**
 * EBML primitives — the encoding layer under a WebM/Matroska container.
 *
 * ## Why this file exists at all
 *
 * There is no muxer in the dependency tree, and the brief requires real container files that a
 * third-party decoder can open. A "video export" that produced frames with no container, or a
 * hand-rolled blob shaped like one, would be exactly the kind of thing that passes a smoke test and
 * fails in a player. So the container is built from the specification, with the structure written
 * down rather than inferred.
 *
 * ## The two EBML concepts that matter here
 *
 * **Elements are `id + size + payload`.** The id is a marker-prefixed byte sequence (not a varint
 * in the arithmetic sense — the leading bit pattern *is* part of the id). The size is a variable
 * length integer (VINT) preceded by its own marker.
 *
 * **Unknown size is legal and is how live muxing works.** A `Segment` may declare itself of unknown
 * size and be closed by end-of-file; this is what lets a single-pass muxer stream without seeking
 * back to patch a length. We use it for the Segment and for the Cluster, which is exactly how
 * browsers produce MediaRecorder output.
 */
import { Buffer } from './buffer.js';

/* ------------------------------------------------------------------ *
 * Element ids (as bytes, since the marker is part of the id)
 * ------------------------------------------------------------------ */

export const ID = {
  EBML: 0x1a45dfa3,
  EBMLVersion: 0x4286,
  EBMLReadVersion: 0x42f7,
  EBMLMaxIDLength: 0x42f2,
  EBMLMaxSizeLength: 0x42f3,
  DocType: 0x4282,
  DocTypeVersion: 0x4287,
  DocTypeReadVersion: 0x4285,

  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  MuxingApp: 0x4d80,
  WritingApp: 0x5741,
  Duration: 0x4489,

  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackUID: 0x73c5,
  TrackType: 0x83,
  FlagLacing: 0x9c,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  DefaultDuration: 0x23e383,
  Video: 0xe0,
  PixelWidth: 0xb0,
  PixelHeight: 0xba,
  Audio: 0xe1,
  SamplingFrequency: 0xb5,
  Channels: 0x9f,
  BitDepth: 0x6264,

  Cluster: 0x1f43b675,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  BlockDuration: 0x9b,

  Tags: 0x1254c367,
  Chapters: 0x1043a770,
  Attachments: 0x1941a469,

  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
} as const;

export const TRACK_TYPE = { video: 1, audio: 2 } as const;

/* ------------------------------------------------------------------ *
 * VINT encoding
 * ------------------------------------------------------------------ */

/**
 * Encode an element id.
 *
 * Ids are **not** written as VINTs. The bytes are already the final representation, including the
 * marker bit — `0x1a45dfa3` is four bytes on the wire because the leading `0x1a` says "four-byte
 * class". Re-encoding them as a numeric VINT would destroy the value.
 */
export function encodeId(id: number): Uint8Array {
  const bytes: number[] = [];
  let value = id;
  while (value > 0) {
    bytes.unshift(value & 0xff);
    value = Math.floor(value / 256);
  }
  return new Uint8Array(bytes);
}

/**
 * Encode a size as a VINT.
 *
 * The marker bit is placed at position `length` of the first byte, so a 1-byte VINT holds 7 usable
 * bits, 2 bytes hold 14, and so on. Values are pushed into the widest length that fits.
 *
 * `null` encodes the reserved "unknown size" pattern (all value bits set), which is used for a
 * Segment that is streamed rather than seeked.
 */
export function encodeSize(value: number | null, width?: number): Uint8Array {
  if (value === null) {
    /**
     * Unknown size: every value bit set. The marker bit lives at bit (8 - length) of the first
     * byte, so the first byte is `0xFF >>> (length - 1)` — 0xFF for a 1-byte VINT, 0x01 for the
     * 8-byte form. Everything after the first byte is all ones.
     *
     * Getting this wrong is subtle and silent: writing eight 0xFF bytes looks like "all ones" but
     * is actually a *1-byte* VINT whose value is 0x7F, followed by seven bytes of payload that the
     * reader then tries to interpret as child elements.
     */
    const length = width ?? 8;
    const bytes = new Uint8Array(length).fill(0xff);
    bytes[0] = 0xff >>> (length - 1);
    return bytes;
  }
  if (value < 0) throw new RangeError(`EBML size cannot be negative: ${String(value)}`);
  for (let length = 1; length <= 8; length += 1) {
    const maximum = Math.pow(2, 7 * length) - 1;
    if (value > maximum && length < 8) continue;
    const actualLength = width ?? length;
    if (value > Math.pow(2, 7 * actualLength) - 1) {
      throw new RangeError(`EBML size ${String(value)} does not fit in ${String(actualLength)} bytes`);
    }
    const out = new Uint8Array(actualLength);
    let remaining = value;
    for (let i = actualLength - 1; i >= 0; i -= 1) {
      out[i] = remaining & 0xff;
      remaining = Math.floor(remaining / 256);
    }
    // Marker: set bit (8 - actualLength) of the first byte.
    out[0] = (out[0] ?? 0) | (0x80 >>> (actualLength - 1));
    return out;
  }
  throw new RangeError('EBML size too large');
}

/** Unsigned integer payload, big-endian, minimum bytes. */
export function encodeUint(value: number, width?: number): Uint8Array {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`EBML uint invalid: ${String(value)}`);
  let length = width ?? 1;
  if (width === undefined) {
    let v = Math.floor(value);
    while (v >= Math.pow(2, 8 * length) && length < 8) length += 1;
  }
  const out = new Uint8Array(length);
  let remaining = Math.floor(value);
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = remaining % 256;
    remaining = Math.floor(remaining / 256);
  }
  return out;
}

/** IEEE-754 float payload, big-endian. 4 or 8 bytes. */
export function encodeFloat(value: number, width: 4 | 8 = 8): Uint8Array {
  const out = new Uint8Array(width);
  const view = new DataView(out.buffer);
  if (width === 4) view.setFloat32(0, value, false);
  else view.setFloat64(0, value, false);
  return out;
}

/** UTF-8 payload. */
export function encodeString(value: string): Uint8Array {
  const encoded = new TextEncoder().encode(value);
  return encoded;
}

/* ------------------------------------------------------------------ *
 * Element construction
 * ------------------------------------------------------------------ */

/** One EBML element: `id`, `size`, `payload`. */
export class Element {
  readonly id: number;
  readonly payload: Uint8Array;
  /** `true` when the size must be written as "unknown" (streamed containers). */
  readonly unknownSize: boolean;

  constructor(id: number, payload: Uint8Array, unknownSize = false) {
    this.id = id;
    this.payload = payload;
    this.unknownSize = unknownSize;
  }

  /** Total bytes this element occupies on the wire. */
  get byteLength(): number {
    const idBytes = encodeId(this.id).length;
    if (this.unknownSize) return idBytes + 8;
    return idBytes + encodeSize(this.payload.length).length + this.payload.length;
  }

  writeTo(buffer: Buffer): void {
    buffer.writeBytes(encodeId(this.id));
    if (this.unknownSize) {
      buffer.writeBytes(encodeSize(null));
    } else {
      buffer.writeBytes(encodeSize(this.payload.length));
    }
    buffer.writeBytes(this.payload);
  }

  toBytes(): Uint8Array {
    const out = new Buffer(this.byteLength);
    this.writeTo(out);
    return out.toUint8Array();
  }
}

/** Build an element from an id and a list of child elements or raw payloads. */
export function element(id: number, children: readonly (Element | Uint8Array)[]): Element {
  let total = 0;
  for (const child of children) total += child instanceof Element ? child.byteLength : child.length;
  const buffer = new Buffer(total);
  for (const child of children) {
    if (child instanceof Element) child.writeTo(buffer);
    else buffer.writeBytes(child);
  }
  return new Element(id, buffer.toUint8Array());
}

/** Convenience constructors for the leaf types. */
export const uint = (id: number, value: number, width?: number): Element =>
  new Element(id, encodeUint(value, width));
export const float = (id: number, value: number, width: 4 | 8 = 8): Element =>
  new Element(id, encodeFloat(value, width));
export const string = (id: number, value: string): Element => new Element(id, encodeString(value));
export const binary = (id: number, value: Uint8Array): Element => new Element(id, value);
/** An element whose size is declared unknown — used for the streamed Segment. */
export const unknownSized = (id: number, payload: Uint8Array): Element => new Element(id, payload, true);

/* ------------------------------------------------------------------ *
 * Reading — used by the verifier to demux what was produced
 * ------------------------------------------------------------------ */

export interface ParsedElement {
  readonly id: number;
  readonly offset: number;
  readonly headerLength: number;
  readonly size: number;
  readonly payloadOffset: number;
}

/** Read a VINT, returning the value and how many bytes it took. */
export function readVint(bytes: Uint8Array, offset: number, keepMarker = false): { value: number; length: number } {
  const first = bytes[offset];
  if (first === undefined) throw new RangeError(`VINT past end of buffer at ${String(offset)}`);
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8) throw new RangeError(`Invalid VINT marker at ${String(offset)}`);
  let value = keepMarker ? first : first & (mask - 1);
  for (let i = 1; i < length; i += 1) {
    const byte = bytes[offset + i];
    if (byte === undefined) throw new RangeError(`VINT truncated at ${String(offset)}`);
    value = value * 256 + byte;
  }
  return { value, length };
}

/** Read an element header at `offset`. */
export function readElement(bytes: Uint8Array, offset: number): ParsedElement {
  const id = readVint(bytes, offset, true);
  const size = readVint(bytes, offset + id.length, false);
  /**
   * An all-ones size means "unknown"; represent it as -1 so callers can distinguish it.
   *
   * Detected on the bytes rather than by comparing `size.value` to `2^(7n) - 1`: at width 8 that
   * threshold is beyond `Number.MAX_SAFE_INTEGER`, so the comparison would depend on both sides
   * being rounded the same way. Reading the bits is unambiguous.
   */
  const sizeStart = offset + id.length;
  const allOnes = (() => {
    if ((bytes[sizeStart] ?? 0) !== (0xff >>> (size.length - 1))) return false;
    for (let i = 1; i < size.length; i += 1) {
      if ((bytes[sizeStart + i] ?? 0) !== 0xff) return false;
    }
    return true;
  })();
  return {
    id: id.value,
    offset,
    headerLength: id.length + size.length,
    size: allOnes ? -1 : size.value,
    payloadOffset: offset + id.length + size.length,
  };
}

/** Iterate the children of a master element payload. */
export function childrenOf(bytes: Uint8Array, start: number, end: number): ParsedElement[] {
  const out: ParsedElement[] = [];
  let offset = start;
  while (offset < end) {
    const element = readElement(bytes, offset);
    out.push(element);
    if (element.size < 0) break; // unknown-size child: cannot skip past it
    offset = element.payloadOffset + element.size;
  }
  return out;
}

/** Decode an unsigned integer payload. */
export function decodeUint(bytes: Uint8Array, element: ParsedElement): number {
  let value = 0;
  for (let i = 0; i < element.size; i += 1) value = value * 256 + (bytes[element.payloadOffset + i] ?? 0);
  return value;
}

/** Decode a float payload (4 or 8 bytes). */
export function decodeFloat(bytes: Uint8Array, element: ParsedElement): number {
  const slice = bytes.subarray(element.payloadOffset, element.payloadOffset + element.size);
  const view = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  return element.size === 4 ? view.getFloat32(0, false) : view.getFloat64(0, false);
}

/** Decode a UTF-8 string payload. */
export function decodeString(bytes: Uint8Array, element: ParsedElement): string {
  return new TextDecoder().decode(bytes.subarray(element.payloadOffset, element.payloadOffset + element.size));
}
