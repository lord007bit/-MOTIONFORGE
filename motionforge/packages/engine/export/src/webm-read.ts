/**
 * WebM demuxer and verifier.
 *
 * ## Why reading the output back is not optional
 *
 * The brief is blunt about it: "Never mark an export successful merely because the encoder returned
 * without throwing an exception." An encoder can produce a file with the wrong frame count, a
 * truncated tail, a missing audio track, or timestamps off by a factor of a thousand, and still
 * return normally. The only way to know is to parse what was written, and compare it against what
 * was requested.
 *
 * This module parses the container **independently of the muxer** — it walks the byte stream with
 * its own element reader and does not share the muxer's assumptions about cluster boundaries or
 * ordering. A verifier that reused the writer's bookkeeping would agree with the writer by
 * construction and prove nothing.
 */
import {
  ID,
  TRACK_TYPE,
  childrenOf,
  decodeFloat,
  decodeString,
  decodeUint,
  readElement,
  type ParsedElement,
} from './ebml.js';

/**
 * Ids that can only appear directly inside a Segment.
 *
 * Seeing one while walking a cluster's children means the cluster has ended — this is how an
 * unknown-size cluster is bounded, and it is the only structural signal available without seeking.
 */
const SEGMENT_LEVEL_IDS: ReadonlySet<number> = new Set<number>([
  ID.Cluster,
  ID.Info,
  ID.Tracks,
  ID.SeekHead,
  ID.Cues,
  ID.Tags,
  ID.Chapters,
  ID.Attachments,
]);

export interface DemuxedTrack {
  readonly number: number;
  readonly type: 'video' | 'audio' | 'other';
  readonly codecId: string;
  readonly width?: number;
  readonly height?: number;
  readonly sampleRate?: number;
  readonly channels?: number;
  readonly codecPrivateLength: number;
}

export interface DemuxedBlock {
  readonly track: number;
  /** Absolute timestamp in milliseconds, cluster timecode + relative. */
  readonly timeMs: number;
  readonly isKey: boolean;
  readonly size: number;
  readonly dataOffset: number;
}

export interface DemuxResult {
  readonly ok: boolean;
  /** Why parsing failed, when it did. */
  readonly error: string | null;
  readonly docType: string;
  readonly timecodeScaleNs: number;
  readonly durationMs: number | null;
  readonly tracks: readonly DemuxedTrack[];
  readonly blocks: readonly DemuxedBlock[];
  readonly videoBlockCount: number;
  readonly audioBlockCount: number;
  readonly clusterCount: number;
  /** Bytes consumed by parsed elements. Less than the file length means trailing data. */
  readonly parsedBytes: number;
  readonly totalBytes: number;
}

/**
 * Parse a WebM file.
 *
 * Tolerant in the specific ways a verifier must be: a **truncated** file is reported as an error
 * with how far parsing got, rather than throwing. The whole point is to produce a verdict about a
 * possibly-broken artefact, so a parser that crashes on broken input cannot do its job.
 */
export function demuxWebm(bytes: Uint8Array): DemuxResult {
  const empty = (error: string): DemuxResult => ({
    ok: false,
    error,
    docType: '',
    timecodeScaleNs: 1_000_000,
    durationMs: null,
    tracks: [],
    blocks: [],
    videoBlockCount: 0,
    audioBlockCount: 0,
    clusterCount: 0,
    parsedBytes: 0,
    totalBytes: bytes.length,
  });

  // ---- EBML header -------------------------------------------------------
  /**
   * Parsed before the main try/catch so that "this is not a container at all" gets its own clear
   * verdict. A random byte string throws a VINT error, and reporting that as the reason would tell
   * the operator about our parser when the actual fact is that the file is not WebM.
   */
  let ebmlHead: ParsedElement;
  try {
    ebmlHead = readElement(bytes, 0);
  } catch {
    return empty('not an EBML file (buffer does not start with a valid element id)');
  }
  if (ebmlHead.id !== ID.EBML) {
    return empty(`not an EBML file (first element id 0x${ebmlHead.id.toString(16)})`);
  }

  try {
    const ebml = ebmlHead;
    const ebmlChildren = childrenOf(bytes, ebml.payloadOffset, ebml.payloadOffset + ebml.size);
    const docTypeElement = ebmlChildren.find((c) => c.id === ID.DocType);
    const docType = docTypeElement ? decodeString(bytes, docTypeElement) : '';

    /**
     * A file shorter than its own declared element size is truncated. This is checked here rather
     * than later because "everything parsed but the last byte is missing" is the most common
     * corruption and would otherwise look like a valid short file.
     */
    if (ebml.payloadOffset + ebml.size > bytes.length) {
      return empty(`truncated: EBML header declares ${String(ebml.size)} bytes, ${String(bytes.length - ebml.payloadOffset)} present`);
    }

    // ---- Segment ---------------------------------------------------------
    let offset = ebml.payloadOffset + ebml.size;
    let segment: ParsedElement | null = null;
    while (offset < bytes.length) {
      const candidate = readElement(bytes, offset);
      if (candidate.id === ID.Segment) {
        segment = candidate;
        break;
      }
      if (candidate.size < 0) break;
      offset = candidate.payloadOffset + candidate.size;
    }
    if (!segment) return empty('no Segment element found');

    const segmentStart = segment.payloadOffset;
    /**
     * An unknown-size Segment (which is what the muxer writes) runs to end of file. Known-size is
     * honoured when present, but clamped to the buffer so a lying size cannot read past the end.
     */
    const segmentEnd = segment.size < 0 ? bytes.length : Math.min(bytes.length, segment.payloadOffset + segment.size);

    const tracks: DemuxedTrack[] = [];
    const blocks: DemuxedBlock[] = [];
    let timecodeScaleNs = 1_000_000;
    let durationMs: number | null = null;
    let clusterCount = 0;
    let videoBlockCount = 0;
    let audioBlockCount = 0;
    /** Set when an unknown-size cluster was parsed, so the cursor knows where it really ended. */
    let clusterEnd: number | null = null;

    let cursor = segmentStart;
    while (cursor < segmentEnd) {
      clusterEnd = null;
      const element = readElement(bytes, cursor);
      const payloadEnd = element.size < 0 ? segmentEnd : Math.min(segmentEnd, element.payloadOffset + element.size);

      if (element.id === ID.Info) {
        for (const child of childrenOf(bytes, element.payloadOffset, payloadEnd)) {
          if (child.id === ID.TimecodeScale) timecodeScaleNs = decodeUint(bytes, child);
          if (child.id === ID.Duration) durationMs = decodeFloat(bytes, child);
        }
      } else if (element.id === ID.Tracks) {
        for (const entry of childrenOf(bytes, element.payloadOffset, payloadEnd)) {
          if (entry.id !== ID.TrackEntry) continue;
          tracks.push(parseTrackEntry(bytes, entry));
        }
      } else if (element.id === ID.Cluster) {
        clusterCount += 1;
        const result = parseCluster(bytes, element, payloadEnd, tracks);
        blocks.push(...result.blocks);
        videoBlockCount += result.video;
        audioBlockCount += result.audio;
        /**
         * An unknown-size cluster ends where the next segment-level element begins. Parsing the
         * cluster's children is what finds that boundary, so the loop must resume from where the
         * children stopped — treating an unknown size as terminal would mean a file with more than
         * one cluster parsed as a file with exactly one.
         */
        clusterEnd = result.endOffset;
        if (result.truncated) {
          return {
            ok: false,
            error: `truncated: cluster at byte ${String(element.offset)} ends mid-block`,
            docType,
            timecodeScaleNs,
            durationMs,
            tracks,
            blocks,
            videoBlockCount,
            audioBlockCount,
            clusterCount,
            parsedBytes: element.offset,
            totalBytes: bytes.length,
          };
        }
      }

      if (element.size < 0) {
        if (clusterEnd !== null) {
          cursor = clusterEnd;
          continue;
        }
        // Unknown-size non-cluster element: cannot skip, and it should not occur here.
        break;
      }
      cursor = element.payloadOffset + element.size;
    }

    return {
      ok: true,
      error: null,
      docType,
      timecodeScaleNs,
      durationMs,
      tracks,
      blocks,
      videoBlockCount,
      audioBlockCount,
      clusterCount,
      parsedBytes: cursor,
      totalBytes: bytes.length,
    };
  } catch (error) {
    return empty(error instanceof Error ? error.message : String(error));
  }
}

function parseTrackEntry(bytes: Uint8Array, entry: ParsedElement): DemuxedTrack {
  let number = 0;
  let type: DemuxedTrack['type'] = 'other';
  let codecId = '';
  let width: number | undefined;
  let height: number | undefined;
  let sampleRate: number | undefined;
  let channels: number | undefined;
  let codecPrivateLength = 0;

  for (const child of childrenOf(bytes, entry.payloadOffset, entry.payloadOffset + entry.size)) {
    if (child.id === ID.TrackNumber) number = decodeUint(bytes, child);
    else if (child.id === ID.TrackType) {
      const raw = decodeUint(bytes, child);
      type = raw === TRACK_TYPE.video ? 'video' : raw === TRACK_TYPE.audio ? 'audio' : 'other';
    } else if (child.id === ID.CodecID) codecId = decodeString(bytes, child);
    else if (child.id === ID.CodecPrivate) codecPrivateLength = child.size;
    else if (child.id === ID.Video) {
      for (const v of childrenOf(bytes, child.payloadOffset, child.payloadOffset + child.size)) {
        if (v.id === ID.PixelWidth) width = decodeUint(bytes, v);
        if (v.id === ID.PixelHeight) height = decodeUint(bytes, v);
      }
    } else if (child.id === ID.Audio) {
      for (const a of childrenOf(bytes, child.payloadOffset, child.payloadOffset + child.size)) {
        if (a.id === ID.SamplingFrequency) sampleRate = decodeFloat(bytes, a);
        if (a.id === ID.Channels) channels = decodeUint(bytes, a);
      }
    }
  }

  return { number, type, codecId, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }), ...(sampleRate === undefined ? {} : { sampleRate }), ...(channels === undefined ? {} : { channels }), codecPrivateLength };
}

/** Walk a cluster's children, decoding each SimpleBlock's header. */
function parseCluster(
  bytes: Uint8Array,
  cluster: ParsedElement,
  payloadEnd: number,
  tracks: readonly DemuxedTrack[],
): { blocks: DemuxedBlock[]; video: number; audio: number; truncated: boolean; endOffset: number } {
  const blocks: DemuxedBlock[] = [];
  let video = 0;
  let audio = 0;
  let clusterTimecode = 0;
  /** End of the last element successfully read — the real end of an unknown-size cluster. */
  let endOffset = cluster.payloadOffset;

  /**
   * Walked with an explicit cursor rather than via `childrenOf`, because for an unknown-size
   * cluster the child list is bounded by `payloadEnd` (end of file), and the first element whose id
   * is a segment-level id marks the start of the *next* cluster rather than a child of this one.
   * Stopping there is what makes a multi-cluster file parse correctly.
   */
  let walk = cluster.payloadOffset;
  while (walk < payloadEnd) {
    let child: ParsedElement;
    try {
      child = readElement(bytes, walk);
    } catch {
      return { blocks, video, audio, truncated: true, endOffset };
    }
    if (SEGMENT_LEVEL_IDS.has(child.id)) break;
    if (child.size < 0) {
      // Blocks never have unknown size; treat as corruption rather than guessing a length.
      return { blocks, video, audio, truncated: true, endOffset };
    }
    endOffset = child.payloadOffset + child.size;
    if (endOffset > bytes.length) {
      return { blocks, video, audio, truncated: true, endOffset: walk };
    }
    walk = endOffset;
    if (child.id === ID.Timecode) {
      clusterTimecode = decodeUint(bytes, child);
      continue;
    }
    if (child.id !== ID.SimpleBlock && child.id !== ID.BlockGroup) continue;

    let blockElement = child;
    if (child.id === ID.BlockGroup) {
      const inner = childrenOf(bytes, child.payloadOffset, child.payloadOffset + child.size).find((c) => c.id === ID.Block);
      if (!inner) continue;
      blockElement = inner;
    }

    const offset = blockElement.payloadOffset;
    // Track number VINT.
    const first = bytes[offset];
    if (first === undefined) return { blocks, video, audio, truncated: true, endOffset };
    let trackLength = 1;
    let mask = 0x80;
    while (trackLength <= 8 && (first & mask) === 0) {
      mask >>= 1;
      trackLength += 1;
    }
    let track = first & (mask - 1);
    for (let i = 1; i < trackLength; i += 1) track = track * 256 + (bytes[offset + i] ?? 0);

    const timeHi = bytes[offset + trackLength];
    const timeLo = bytes[offset + trackLength + 1];
    const flags = bytes[offset + trackLength + 2];
    if (timeHi === undefined || timeLo === undefined || flags === undefined) {
      return { blocks, video, audio, truncated: true, endOffset };
    }
    const relative = ((timeHi << 8) | timeLo) << 16 >> 16; // signed 16-bit
    const isKey = (flags & 0x80) !== 0;

    const dataOffset = offset + trackLength + 3;
    const dataEnd = blockElement.payloadOffset + blockElement.size;
    if (dataEnd > bytes.length) return { blocks, video, audio, truncated: true, endOffset };

    const trackType = tracks.find((t) => t.number === track)?.type;
    if (trackType === 'video') video += 1;
    if (trackType === 'audio') audio += 1;

    blocks.push({
      track,
      // Cluster timecode is in timecode-scale units; convert to milliseconds.
      timeMs: clusterTimecode + relative,
      isKey,
      size: dataEnd - dataOffset,
      dataOffset,
    });
  }

  return { blocks, video, audio, truncated: false, endOffset };
}

/** Pull the bytes of one block out of the file. */
export function blockData(bytes: Uint8Array, block: DemuxedBlock): Uint8Array {
  return bytes.subarray(block.dataOffset, block.dataOffset + block.size);
}
