/**
 * MP4 (ISO-BMFF) reader — the verification half of R7.3.
 *
 * Parses what `mp4.ts` writes, and the progressive MP4 other tools write: the box tree, each
 * track's sample entry and configuration record, and the sample table (`stts`, `stss`, `stsc`,
 * `stsz`, `stco`/`co64`), resolved to one entry per sample with its time and byte range. The result
 * has the same shape as `demuxWebm`'s, so `verify.ts` runs the same checks — frame count, timing,
 * audio presence and alignment, sampled decode — against either container.
 *
 * Like the WebM reader it is tolerant in the way a verifier must be: a truncated or inconsistent
 * file is a result with `ok: false` and a reason, never a throw.
 *
 * Fragmented files (`moof`) are reported as unsupported rather than half-read: this exporter
 * never writes them (ADR-0025), so meeting one here means the file is not ours.
 */
import type { DemuxResult, DemuxedBlock, DemuxedTrack } from './webm-read.js';
import { av1CodecString, avcCodecString, vp9CodecString, aacObjectType } from './codec-config.js';

export interface Mp4Track extends DemuxedTrack {
  /** The four-character code of the sample entry: `avc1`, `vp09`, `av01`, `Opus`, `mp4a`. */
  readonly codecId: string;
  /** Body of the configuration box (`avcC`, `vpcC` without its version/flags, `av1C`, `dOps`, the ASC). */
  readonly codecConfig: Uint8Array | null;
  /** The WebCodecs codec string the configuration describes, when it can be derived. */
  readonly codecString: string | null;
  readonly timescale: number;
  /** Edit-list media time: samples before it are not presented (Opus pre-skip). */
  readonly editMediaTime: number;
  /** `colr` nclx values, when present. */
  readonly colour?: { readonly primaries: number; readonly transfer: number; readonly matrix: number; readonly fullRange: boolean };
}

export interface Mp4DemuxResult extends DemuxResult {
  readonly tracks: readonly Mp4Track[];
  readonly majorBrand: string;
  readonly compatibleBrands: readonly string[];
  /** True when `moov` precedes `mdat` (a "faststart" file a player can start before the end). */
  readonly moovBeforeMdat: boolean;
}

interface Box {
  readonly type: string;
  readonly start: number;
  readonly headerSize: number;
  readonly end: number;
}

const fourcc = (bytes: Uint8Array, offset: number): string => String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);

function readBoxes(bytes: Uint8Array, view: DataView, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = view.getUint32(offset);
    const type = fourcc(bytes, offset + 4);
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > end) throw new Error(`the ${type} box's 64-bit size runs past its parent`);
      size = view.getUint32(offset + 8) * 2 ** 32 + view.getUint32(offset + 12);
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize) throw new Error(`the ${type} box at byte ${String(offset)} declares an impossible size ${String(size)}`);
    if (offset + size > end) throw new Error(`the ${type} box at byte ${String(offset)} runs past the end of the file (truncated?)`);
    boxes.push({ type, start: offset, headerSize, end: offset + size });
    offset += size;
  }
  if (offset !== end && end - offset < 8 && end - offset > 0) throw new Error(`${String(end - offset)} stray bytes after the last box`);
  return boxes;
}

const child = (bytes: Uint8Array, view: DataView, parent: Box, type: string): Box | undefined =>
  readBoxes(bytes, view, parent.start + parent.headerSize, parent.end).find((b) => b.type === type);

const children = (bytes: Uint8Array, view: DataView, parent: Box, type: string): Box[] =>
  readBoxes(bytes, view, parent.start + parent.headerSize, parent.end).filter((b) => b.type === type);

function need(box: Box | undefined, what: string): Box {
  if (!box) throw new Error(`the file has no ${what} box`);
  return box;
}

export function demuxMp4(bytes: Uint8Array): Mp4DemuxResult {
  const empty = (error: string): Mp4DemuxResult => ({
    ok: false,
    error,
    docType: '',
    timecodeScaleNs: 0,
    durationMs: null,
    tracks: [],
    blocks: [],
    videoBlockCount: 0,
    audioBlockCount: 0,
    clusterCount: 0,
    parsedBytes: 0,
    totalBytes: bytes.length,
    majorBrand: '',
    compatibleBrands: [],
    moovBeforeMdat: false,
  });

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || fourcc(bytes, 4) !== 'ftyp') return empty('the file does not start with an ftyp box, so it is not an MP4');
  try {
    const top = readBoxes(bytes, view, 0, bytes.length);
    const ftyp = top.find((b) => b.type === 'ftyp');
    if (!ftyp || top[0] !== ftyp) return empty('the file does not start with an ftyp box, so it is not an MP4');
    const majorBrand = fourcc(bytes, ftyp.start + 8);
    const compatibleBrands: string[] = [];
    for (let o = ftyp.start + 16; o + 4 <= ftyp.end; o += 4) compatibleBrands.push(fourcc(bytes, o));

    if (top.some((b) => b.type === 'moof')) return empty('the file is fragmented (moof boxes); this exporter writes progressive MP4 only');
    const moov = need(top.find((b) => b.type === 'moov'), 'moov');
    const mdats = top.filter((b) => b.type === 'mdat');
    if (mdats.length === 0) return empty('the file has no mdat box');
    const moovBeforeMdat = moov.start < mdats[0]!.start;

    const mvhd = need(child(bytes, view, moov, 'mvhd'), 'mvhd');
    const mvhdVersion = bytes[mvhd.start + 8]!;
    const movieTimescale = view.getUint32(mvhd.start + 8 + (mvhdVersion === 1 ? 20 : 12));
    const movieDuration = mvhdVersion === 1
      ? view.getUint32(mvhd.start + 8 + 24) * 2 ** 32 + view.getUint32(mvhd.start + 8 + 28)
      : view.getUint32(mvhd.start + 8 + 16);

    const tracks: Mp4Track[] = [];
    const blocks: DemuxedBlock[] = [];
    let videoBlockCount = 0;
    let audioBlockCount = 0;

    for (const trak of children(bytes, view, moov, 'trak')) {
      const tkhd = need(child(bytes, view, trak, 'tkhd'), 'tkhd');
      const tkhdVersion = bytes[tkhd.start + 8]!;
      const trackId = view.getUint32(tkhd.start + 8 + (tkhdVersion === 1 ? 20 : 12));
      const mdia = need(child(bytes, view, trak, 'mdia'), 'mdia');
      const mdhd = need(child(bytes, view, mdia, 'mdhd'), 'mdhd');
      const mdhdVersion = bytes[mdhd.start + 8]!;
      const timescale = view.getUint32(mdhd.start + 8 + (mdhdVersion === 1 ? 20 : 12));
      if (!(timescale > 0)) throw new Error(`track ${String(trackId)} has a zero timescale`);
      const hdlr = need(child(bytes, view, mdia, 'hdlr'), 'hdlr');
      const handler = fourcc(bytes, hdlr.start + 16);
      const type: DemuxedTrack['type'] = handler === 'vide' ? 'video' : handler === 'soun' ? 'audio' : 'other';

      let editMediaTime = 0;
      const edts = child(bytes, view, trak, 'edts');
      const elst = edts ? child(bytes, view, edts, 'elst') : undefined;
      if (elst) {
        const version = bytes[elst.start + 8]!;
        const count = view.getUint32(elst.start + 12);
        if (count > 0) {
          editMediaTime = version === 1
            ? view.getInt32(elst.start + 16 + 8) * 2 ** 32 + view.getUint32(elst.start + 16 + 12)
            : view.getInt32(elst.start + 16 + 4);
          if (editMediaTime < 0) editMediaTime = 0; // an empty edit (−1) delays rather than trims
        }
      }

      const stbl = need(child(bytes, view, need(child(bytes, view, mdia, 'minf'), 'minf'), 'stbl'), 'stbl');
      const stsd = need(child(bytes, view, stbl, 'stsd'), 'stsd');
      const entries = readBoxes(bytes, view, stsd.start + 16, stsd.end);
      const entry = entries[0];
      if (!entry) throw new Error(`track ${String(trackId)} has no sample entry`);
      const codecId = entry.type;

      let width: number | undefined;
      let height: number | undefined;
      let sampleRate: number | undefined;
      let channels: number | undefined;
      let configBox: Box | undefined;
      let codecConfig: Uint8Array | null = null;
      let codecString: string | null = null;
      let colour: Mp4Track['colour'];
      if (type === 'video') {
        width = view.getUint16(entry.start + 32);
        height = view.getUint16(entry.start + 34);
        const inner = readBoxes(bytes, view, entry.start + 86, entry.end);
        configBox = inner.find((b) => b.type === 'avcC' || b.type === 'vpcC' || b.type === 'av1C' || b.type === 'hvcC');
        const colr = inner.find((b) => b.type === 'colr' && fourcc(bytes, b.start + 8) === 'nclx');
        if (colr) {
          colour = {
            primaries: view.getUint16(colr.start + 12),
            transfer: view.getUint16(colr.start + 14),
            matrix: view.getUint16(colr.start + 16),
            fullRange: (bytes[colr.start + 18]! & 0x80) !== 0,
          };
        }
        if (configBox) {
          // vpcC is a full box: skip its version and flags.
          const bodyStart = configBox.start + configBox.headerSize + (configBox.type === 'vpcC' ? 4 : 0);
          codecConfig = bytes.slice(bodyStart, configBox.end);
          codecString = configBox.type === 'avcC'
            ? avcCodecString(codecConfig)
            : configBox.type === 'vpcC'
              ? vp9CodecString(codecConfig)
              : configBox.type === 'av1C'
                ? av1CodecString(codecConfig)
                : null;
        }
      } else if (type === 'audio') {
        channels = view.getUint16(entry.start + 24);
        sampleRate = view.getUint32(entry.start + 32) / 0x10000;
        const inner = readBoxes(bytes, view, entry.start + 36, entry.end);
        configBox = inner.find((b) => b.type === 'dOps' || b.type === 'esds');
        if (configBox?.type === 'dOps') {
          codecConfig = bytes.slice(configBox.start + 8, configBox.end);
          codecString = 'opus';
        } else if (configBox?.type === 'esds') {
          const asc = readAudioSpecificConfig(bytes, configBox.start + 12, configBox.end);
          codecConfig = asc;
          codecString = asc ? `mp4a.40.${String(aacObjectType(asc))}` : null;
        }
      }

      // ---- the sample table ----
      const stsz = need(child(bytes, view, stbl, 'stsz'), 'stsz');
      const fixedSize = view.getUint32(stsz.start + 12);
      const sampleCount = view.getUint32(stsz.start + 16);
      if (stsz.start + 20 + (fixedSize === 0 ? sampleCount * 4 : 0) > stsz.end) throw new Error(`track ${String(trackId)}'s stsz is shorter than its sample count`);
      const sizes = Array.from({ length: sampleCount }, (_, i) => (fixedSize !== 0 ? fixedSize : view.getUint32(stsz.start + 20 + i * 4)));

      const stts = need(child(bytes, view, stbl, 'stts'), 'stts');
      const times: number[] = [];
      let clock = 0;
      const sttsCount = view.getUint32(stts.start + 12);
      for (let e = 0; e < sttsCount; e += 1) {
        const count = view.getUint32(stts.start + 16 + e * 8);
        const delta = view.getUint32(stts.start + 20 + e * 8);
        for (let k = 0; k < count && times.length < sampleCount; k += 1) {
          times.push(clock);
          clock += delta;
        }
      }
      if (times.length !== sampleCount) throw new Error(`track ${String(trackId)}'s stts describes ${String(times.length)} samples, stsz ${String(sampleCount)}`);

      const stss = child(bytes, view, stbl, 'stss');
      const sync = stss ? new Set(Array.from({ length: view.getUint32(stss.start + 12) }, (_, i) => view.getUint32(stss.start + 16 + i * 4))) : null;

      const stco = child(bytes, view, stbl, 'stco') ?? child(bytes, view, stbl, 'co64');
      const chunkOffsets: number[] = [];
      if (!stco) throw new Error(`track ${String(trackId)} has no stco or co64 box`);
      const chunkCount = view.getUint32(stco.start + 12);
      for (let c = 0; c < chunkCount; c += 1) {
        chunkOffsets.push(stco.type === 'co64'
          ? view.getUint32(stco.start + 16 + c * 8) * 2 ** 32 + view.getUint32(stco.start + 20 + c * 8)
          : view.getUint32(stco.start + 16 + c * 4));
      }

      const stsc = need(child(bytes, view, stbl, 'stsc'), 'stsc');
      const stscCount = view.getUint32(stsc.start + 12);
      const runs = Array.from({ length: stscCount }, (_, i) => ({
        firstChunk: view.getUint32(stsc.start + 16 + i * 12),
        samplesPerChunk: view.getUint32(stsc.start + 20 + i * 12),
      }));

      let sample = 0;
      for (let c = 0; c < chunkOffsets.length && sample < sampleCount; c += 1) {
        const run = [...runs].reverse().find((r) => r.firstChunk <= c + 1);
        if (!run) throw new Error(`track ${String(trackId)}'s stsc does not cover chunk ${String(c + 1)}`);
        let offset = chunkOffsets[c]!;
        for (let k = 0; k < run.samplesPerChunk && sample < sampleCount; k += 1) {
          const size = sizes[sample]!;
          if (offset + size > bytes.length) throw new Error(`sample ${String(sample + 1)} of track ${String(trackId)} lies beyond the end of the file (truncated?)`);
          blocks.push({
            track: trackId,
            timeMs: ((times[sample]! - editMediaTime) / timescale) * 1000,
            isKey: type !== 'video' || sync === null || sync.has(sample + 1),
            size,
            dataOffset: offset,
          });
          offset += size;
          sample += 1;
        }
      }
      if (sample !== sampleCount) throw new Error(`track ${String(trackId)} has ${String(sampleCount)} samples but its chunks hold ${String(sample)}`);
      if (type === 'video') videoBlockCount += sampleCount;
      if (type === 'audio') audioBlockCount += sampleCount;

      tracks.push({
        number: trackId,
        type,
        codecId,
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
        ...(sampleRate === undefined ? {} : { sampleRate }),
        ...(channels === undefined ? {} : { channels }),
        codecPrivateLength: codecConfig?.length ?? 0,
        codecConfig,
        codecString,
        timescale,
        editMediaTime,
        ...(colour ? { colour } : {}),
      });
    }

    return {
      ok: true,
      error: null,
      docType: 'mp4',
      timecodeScaleNs: 1e9 / Math.max(1, movieTimescale),
      durationMs: movieTimescale > 0 ? (movieDuration / movieTimescale) * 1000 : null,
      tracks,
      blocks,
      videoBlockCount,
      audioBlockCount,
      clusterCount: mdats.length,
      parsedBytes: top[top.length - 1]!.end,
      totalBytes: bytes.length,
      majorBrand,
      compatibleBrands,
      moovBeforeMdat,
    };
  } catch (error) {
    return empty(error instanceof Error ? error.message : String(error));
  }
}

/** Walk an `esds` descriptor chain to the `DecoderSpecificInfo` (tag 5): the AAC config. */
function readAudioSpecificConfig(bytes: Uint8Array, start: number, end: number): Uint8Array | null {
  let offset = start;
  const readLength = (): number => {
    let length = 0;
    for (let i = 0; i < 4; i += 1) {
      const b = bytes[offset++]!;
      length = (length << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return length;
  };
  while (offset < end) {
    const tag = bytes[offset++]!;
    const length = readLength();
    if (tag === 0x03) {
      const flags = bytes[offset + 2]!;
      offset += 3;
      if (flags & 0x80) offset += 2;
      if (flags & 0x40) offset += 1 + bytes[offset]!;
      if (flags & 0x20) offset += 2;
      continue;
    }
    if (tag === 0x04) {
      offset += 13;
      continue;
    }
    if (tag === 0x05) return bytes.slice(offset, offset + length);
    offset += length;
  }
  return null;
}
