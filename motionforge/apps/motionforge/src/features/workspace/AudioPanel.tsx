/**
 * Stage 9 inspector: audio clips, features and bindings.
 *
 * ## Drawing rule
 *
 * The waveform is drawn from **precomputed chunks**, never from raw samples and never per frame.
 * A 30-second asset at 44.1 kHz is 1.3 million samples; a canvas draw of that per render would
 * peg the main thread and make every control in the panel feel broken. `WaveformSummary` holds
 * one peak and one RMS per ~250 ms, so a four-minute track is under a thousand bars — and the
 * number of bars drawn is additionally capped by the canvas width, because bars narrower than a
 * pixel are not information.
 *
 * ## Control rules, carried from Stages 4, 7 and 8
 *
 * 1. Every control writes through a command and then `onCommand`, so undo is the only place the
 *    document changes.
 * 2. A control that cannot act says why, rather than being silently disabled.
 * 3. Nothing here computes a feature: values come from the grid the app already built, so what
 *    the panel shows and what the renderer used cannot disagree.
 */
import { useCallback, useMemo, useRef, useEffect, useState } from 'react';
import type {
  AudioBinding,
  AudioClip,
  AudioFeatureKind,
  DocumentAsset,
  Effect,
  Layer,
  ProjectDocument,
} from '@mf/doc';
import { AUDIO_LIMITS } from '@mf/doc';
import { NumberField } from '@mf/ui';
import { FEATURE_LABELS, gridKeyFor, sampleGrid, featureKey, type FeatureGrid } from '@mf/audio';
import { useDispatch } from '../../app/coordination/store.js';
import { audioCommands, makeBinding, nextBindingId } from '../../commands/audioCommands.js';
import { DEMOS, type DemoId } from '../../app/demos.js';
import styles from './Panels.module.css';

export interface AudioPanelProps {
  readonly document: ProjectDocument | null;
  /**
   * The composition being edited (R7.7). The panel lists and edits that composition's clips only;
   * imports land in it. `null` before a project is open.
   */
  readonly compositionId: string | null;
  readonly layer: Layer | null;
  readonly frame: number;
  readonly grids: ReadonlyMap<string, FeatureGrid>;
  readonly assets: readonly DocumentAsset[];
  readonly busy: boolean;
  readonly onImportAudio: (file: File) => void;
  readonly onCreateTestSignal: (kind: 'tone' | 'clicks' | 'sweep') => void;
  readonly onCommand: (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => void;
  readonly onRequestGridRefresh: () => void;
  /** Build a demo composition from the list. */
  readonly onLoadDemo: (id: DemoId) => void;
  /** See the note on `ParticlePanelProps.chrome`. */
  readonly chrome?: 'bare' | 'framed';
}

const FEATURE_KINDS: readonly AudioFeatureKind[] = ['amplitude', 'rms', 'peak', 'band', 'centroid', 'onset'];

const PROPERTIES: readonly { readonly value: string; readonly label: string }[] = [
  { value: 'transform.opacity', label: 'Opacity' },
  { value: 'transform.scaleX', label: 'Scale X' },
  { value: 'transform.scaleY', label: 'Scale Y' },
  { value: 'transform.x', label: 'Position X' },
  { value: 'transform.y', label: 'Position Y' },
  { value: 'transform.rotationDeg', label: 'Rotation' },
];

/**
 * A pyramid of peak levels, built once per grid.
 *
 * ## Why levels exist
 *
 * The zoom control asks for arbitrary sub-ranges, and a naive render would either scan every
 * chunk of the asset per draw (O(chunks) per frame, thousands of chunks on a long file) or, if
 * zoomed in far enough, redraw the same handful of chunks as a staircase with no detail. Level
 * `n` stores one peak per `2^n` chunks, so a draw reads at most `pixels × 2` entries no matter
 * how far in the author zooms. That is the "multiresolution — never draw every sample per UI
 * render" requirement made concrete: cost is bounded by canvas width, not by asset length.
 */
interface PeakLevels {
  readonly base: Float32Array;
  readonly levels: readonly Float32Array[];
  /** Chunks covered by one entry of `levels[n]`. */
  readonly strides: readonly number[];
}

function buildPeakLevels(peaks: Float32Array): PeakLevels {
  const levels: Float32Array[] = [];
  const strides: number[] = [];
  let current = peaks;
  let stride = 1;
  levels.push(current);
  strides.push(stride);
  // Smallest level first, so a draw can pick the coarsest one that still has detail.
  while (current.length > 2) {
    const next = new Float32Array(Math.ceil(current.length / 2));
    for (let i = 0; i < next.length; i += 1) {
      const a = current[i * 2] ?? 0;
      const b = current[i * 2 + 1] ?? a;
      next[i] = Math.max(a, b);
    }
    current = next;
    stride *= 2;
    levels.push(current);
    strides.push(stride);
  }
  return { base: peaks, levels, strides };
}

/**
 * The coarsest level whose entries still average less than one pixel each.
 *
 * Going coarser than this loses detail the canvas could have shown; going finer means reading
 * more entries than there are pixels, which costs time and produces the same picture. So the
 * chosen level always draws in `O(canvas width)` reads regardless of asset length or zoom.
 */
function pickLevel(pyramid: PeakLevels, chunksPerPixel: number): PeakLevels {
  let best = 0;
  for (let i = 0; i < pyramid.levels.length; i += 1) {
    if (pyramid.strides[i]! <= chunksPerPixel) best = i;
  }
  return { ...pyramid, levels: [pyramid.levels[best]!], strides: [pyramid.strides[best]!] };
}

interface WaveformProps {
  readonly grid: FeatureGrid | null;
  readonly frameCount: number;
  readonly frame: number;
  readonly edges: readonly number[];
  readonly features: readonly { readonly key: string; readonly label: string; readonly color: string }[];
  readonly zoom: number;
  readonly offset: number;
  readonly range: { readonly from: number; readonly to: number } | null;
  readonly onSeek: (frame: number) => void;
  readonly onInspect: (
    update: { readonly from: number; readonly to: number } | null | ((prev: { readonly from: number; readonly to: number } | null) => { readonly from: number; readonly to: number } | null),
  ) => void;
}

const RULER_HEIGHT = 14;

/**
 * Draw the waveform together with the things an author needs in order to *judge* it: a time
 * ruler, the playhead, the inspected range, and the feature curves that are actually bound.
 *
 * Overlays come from `grid.byFeature`, the same arrays the renderer resolves bindings from, so
 * the curve on screen and the value in the render cannot disagree. Nothing is recomputed here.
 */
function WaveformCanvas(props: WaveformProps): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { grid, frameCount, frame, edges, features, zoom, offset, range } = props;

  /**
   * Levels are a pure function of the grid, so they are built with `useMemo` rather than kept in
   * a ref: a new grid is a new pyramid, and rebuilding it per render would be wasteful exactly
   * when the author is dragging a slider.
   */
  const pyramid = useMemo(
    () => (grid ? buildPeakLevels(grid.analysis.waveform.peaks) : null),
    [grid],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.max(1, Math.min(2, globalThis.devicePixelRatio ?? 1));
    const cssWidth = canvas.clientWidth || 320;
    const cssHeight = canvas.clientHeight || 86;
    const waveHeight = Math.max(8, cssHeight - RULER_HEIGHT);
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(0, 0, cssWidth, cssHeight);

    const mid = RULER_HEIGHT + waveHeight / 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(cssWidth, mid);
    ctx.stroke();

    if (!grid) {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillText('No analysed audio', 8, mid + 4);
      return;
    }

    const { waveform } = grid.analysis;
    /**
     * The visible window, in **clip-relative frames**. `zoom` 1 shows the whole clip, `zoom` 8
     * shows an eighth of it, and `offset` is the left edge as a fraction of the clip, so the
     * author can pan with shift-drag or the arrow keys without the view jumping.
     */
    const clipFrames = Math.max(1, Math.round(waveform.durationSeconds * grid.fps));
    const viewFrames = clipFrames / zoom;
    const leftClipFrame = Math.min(Math.max(0, offset * clipFrames), Math.max(0, clipFrames - viewFrames));
    const rightClipFrame = leftClipFrame + viewFrames;

    const startFraction = frameCount > 0 ? grid.clipStartFrame / frameCount : 0;
    const clipFraction = frameCount > 0 ? Math.min(1, clipFrames / frameCount) : 1;

    /** Clip-relative frame → canvas x. */
    const xOfClipFrame = (clipFrame: number): number =>
      ((clipFrame - leftClipFrame) / Math.max(1e-6, viewFrames)) * cssWidth;
    /** Project frame → canvas x, across the whole composition. */
    const xOfProjectFrame = (f: number): number =>
      startFraction * cssWidth + (clipFraction * cssWidth * (f - grid.clipStartFrame)) / viewFrames;

    const visibleStartChunk = Math.max(0, Math.floor((leftClipFrame / grid.fps / waveform.chunkSeconds)));
    const visibleEndChunk = Math.min(waveform.chunkCount, Math.ceil((rightClipFrame / grid.fps / waveform.chunkSeconds)));
    const visibleChunks = Math.max(1, visibleEndChunk - visibleStartChunk);

    /**
     * The inspected range is a *background wash*, drawn before the waveform.
     *
     * The first version filled it after the curves, which tinted every bar and line inside the
     * selection — the range you were trying to read became the hardest part of the plot to
     * read. Selection chrome belongs behind data.
     */
    if (range) {
      const fromX = xOfProjectFrame(Math.min(range.from, range.to));
      const toX = xOfProjectFrame(Math.max(range.from, range.to));
      ctx.fillStyle = 'rgba(120, 200, 255, 0.14)';
      ctx.fillRect(fromX, RULER_HEIGHT, Math.max(1, toX - fromX), waveHeight);
    }

    // ---- waveform, from the pyramid ----
    const bars = Math.max(1, Math.round(cssWidth));
    const chunksPerPixel = visibleChunks / bars;
    const chosen = pickLevel(pyramid ?? buildPeakLevels(waveform.peaks), chunksPerPixel);
    const level = chosen.levels[0] ?? new Float32Array(0);
    const levelStride = chosen.strides[0] ?? 1;
    ctx.fillStyle = 'rgba(130, 200, 255, 0.9)';
    for (let b = 0; b < bars; b += 1) {
      const chunk = visibleStartChunk + (b / bars) * visibleChunks;
      const entry = Math.min(level.length - 1, Math.max(0, Math.floor(chunk / Math.max(1, levelStride))));
      const peak = level[entry] ?? 0;
      const h = Math.max(0.5, peak * (waveHeight / 2 - 1));
      ctx.fillRect((b / bars) * cssWidth, mid - h, Math.max(0.6, cssWidth / bars), h * 2);
    }

    // ---- ruler: whole seconds, thinned to what fits ----
    ctx.font = '9px system-ui, sans-serif';
    const secondsVisible = viewFrames / grid.fps;
    const secondStep = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60].find((s) => (s / secondsVisible) * cssWidth >= 44) ?? 120;
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    for (let t = Math.ceil(leftClipFrame / grid.fps / secondStep) * secondStep; t <= rightClipFrame / grid.fps; t += secondStep) {
      const clipFrame = t * grid.fps;
      if (clipFrame < leftClipFrame) continue;
      const x = xOfClipFrame(clipFrame);
      ctx.beginPath();
      ctx.moveTo(x, RULER_HEIGHT - 4);
      ctx.lineTo(x, RULER_HEIGHT);
      ctx.stroke();
      ctx.fillText(`${t.toFixed(secondStep < 1 ? 2 : 0)}s`, x + 2, RULER_HEIGHT - 5);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath();
    ctx.moveTo(0, RULER_HEIGHT);
    ctx.lineTo(cssWidth, RULER_HEIGHT);
    ctx.stroke();

    // ---- onset edges: where a transient binding fires ----
    if (edges.length > 0) {
      ctx.strokeStyle = 'rgba(255, 140, 90, 0.85)';
      ctx.lineWidth = 1;
      for (const edgeFrame of edges) {
        const x = xOfProjectFrame(edgeFrame);
        if (x < 0 || x > cssWidth) continue;
        ctx.beginPath();
        ctx.moveTo(x, RULER_HEIGHT);
        ctx.lineTo(x, cssHeight);
        ctx.stroke();
      }
    }

    // ---- feature curves, scaled to the plot area ----
    /**
     * The vertical scale is fixed to `[0,1]` rather than auto-fitted to the visible window.
     * An auto-fit makes a quiet passage look identical to a loud one, which is exactly the
     * judgement the overlay exists to support.
     */
    for (const feature of features) {
      const values = grid.byFeature.get(feature.key);
      if (!values) continue;
      /**
       * A dark under-stroke first, then the colour: the waveform's peaks are bright and the
       * curve crosses them constantly, so a 1 px line in any single colour loses itself inside
       * the bars. Two passes cost one extra path and make the curve legible at every zoom.
       */
      ctx.strokeStyle = 'rgba(8, 12, 20, 0.55)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      let drew = false;
      const stepProjectFrames = Math.max(1, Math.round((viewFrames / cssWidth) * 1));
      for (let f = grid.clipStartFrame + leftClipFrame; f <= grid.clipStartFrame + rightClipFrame; f += stepProjectFrames) {
        const value = values[Math.max(0, Math.min(values.length - 1, Math.round(f)))] ?? 0;
        const x = xOfProjectFrame(f);
        const y = cssHeight - 2 - Math.max(0, Math.min(1, value)) * (waveHeight - 4);
        if (!drew) {
          ctx.moveTo(x, y);
          drew = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.strokeStyle = feature.color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // ---- playhead ----
    if (frameCount > 0) {
      const px = (frame / frameCount) * cssWidth;
      ctx.strokeStyle = 'rgba(255, 190, 90, 0.95)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, cssHeight);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 190, 90, 0.95)';
      ctx.fillRect(px - 3, 0, 6, 3);
    }
  }, [grid, frameCount, frame, edges, features, zoom, offset, range, pyramid]);

  /** Map a pointer position to the project frame under it. */
  const frameAt = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement> | React.PointerEvent<HTMLCanvasElement>): number => {
      const rect = event.currentTarget.getBoundingClientRect();
      const fraction = (event.clientX - rect.left) / Math.max(1, rect.width);
      return Math.max(0, Math.min(frameCount - 1, Math.round(fraction * frameCount)));
    },
    [frameCount],
  );

  return (
    <canvas
      ref={canvasRef}
      className={styles['waveformCanvas']}
      data-testid="audio-waveform"
      onClick={(event) => {
        // Shift-drag pan and drag-inspect are handled by the wrapper; a plain click seeks.
        if (event.shiftKey) return;
        props.onSeek(frameAt(event));
      }}
      onPointerDown={(event) => {
        /**
         * Pointer capture rather than listeners on the canvas: if the drag ends outside the
         * waveform the canvas still receives the `pointerup`, so the drag cannot be left
         * running. The first version added `pointermove`/`pointerup` to the element directly
         * and leaked the move handler whenever the author released over the timeline.
         */
        event.currentTarget.setPointerCapture(event.pointerId);
        const from = frameAt(event);
        props.onInspect({ from, to: from });
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const to = frameAt(event);
        props.onInspect((prev) => (prev ? { from: prev.from, to } : { from: to, to }));
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
      /**
       * Focusable with keyboard seeking, because click-to-seek alone leaves the waveform
       * unusable without a mouse. Drag-to-inspect stays a pointer affordance and is documented
       * as such: it reports values, it changes nothing, so no edit depends on it.
       */
      tabIndex={grid ? 0 : -1}
      onKeyDown={(event) => {
        if (!grid) return;
        const step = event.shiftKey ? 10 : 1;
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          props.onSeek(Math.min(frameCount - 1, frame + step));
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          props.onSeek(Math.max(0, frame - step));
        } else if (event.key === 'Home') {
          event.preventDefault();
          props.onSeek(0);
        } else if (event.key === 'End') {
          event.preventDefault();
          props.onSeek(frameCount - 1);
        }
      }}
      role="img"
      aria-label={
        grid
          ? `Waveform, ${String(grid.analysis.windowCount)} analysis windows. Click or use the arrow keys to move the playhead; drag to inspect a range.`
          : 'No audio analysed'
      }
    />
  );
}

/**
 * The panel's numeric field: the shared `@mf/ui` field (R8.1) plus the panel's visible hint line.
 * It was a field of its own, which differed from the rest of the inspector in ways a user notices:
 * no arrow-key stepping, no scrubbing, no Escape to abandon an edit.
 */
function Field(props: {
  readonly label: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly testId: string;
  readonly onCommit: (value: number) => void;
  readonly hint?: string;
}): JSX.Element {
  return (
    <div className={styles['audioField']}>
      <NumberField
        label={props.label}
        value={props.value}
        precision={3}
        step={props.step ?? 1}
        testId={props.testId}
        onCommit={props.onCommit}
        {...(props.min !== undefined ? { min: props.min } : {})}
        {...(props.max !== undefined ? { max: props.max } : {})}
        {...(props.hint ? { title: props.hint } : {})}
      />
      {props.hint ? <small className={styles['hintLine']}>{props.hint}</small> : null}
    </div>
  );
}

export function AudioPanel(props: AudioPanelProps): JSX.Element {
  const { document: doc, layer, frame, grids, assets, busy, onCommand } = props;
  const allClips = doc?.audio?.clips ?? [];
  const clips = useMemo(() => allClips.filter((c) => c.compositionId === props.compositionId), [allClips, props.compositionId]);
  const compositionName = doc?.compositions.find((c) => c.id === props.compositionId)?.name ?? '';
  const elsewhere = allClips.length - clips.length;
  const bindings = doc?.audio?.bindings ?? [];

  const audioAssets = useMemo(() => assets.filter((a) => a.kind === 'audio'), [assets]);
  const [chosenClipId, setChosenClipId] = useState<string | null>(null);
  const selectedClip = clips.find((c) => c.id === chosenClipId) ?? clips[0] ?? null;
  /**
   * The grid for **this clip**, keyed by its asset *and* its own analysis settings.
   *
   * Looking up by asset id alone returned whichever clip was analysed first. Because the
   * settings are per clip and editable, that showed one clip's analysis under another's
   * settings — and a settings change appeared to do nothing.
   */
  const grid = selectedClip ? grids.get(gridKeyFor(selectedClip.assetId, selectedClip.analysis)) ?? null : null;

  /**
   * Waveform viewport. `zoom` and `offset` are view state, not document state: how far in the
   * author has zoomed is not part of a project and must not enter undo history.
   */
  const [zoom, setZoom] = useState(1);
  /**
   * The grid key a binding reads.
   *
   * A binding that recorded its own `analysisKey` uses it; one written before the field
   * existed falls back to the settings of a clip using that asset, which reproduces the
   * old asset-only behaviour rather than dropping the binding's grid.
   */
  const bindingGridKey = useCallback(
    (binding: AudioBinding): string => {
      if (binding.feature.analysisKey) return binding.feature.analysisKey;
      // Any composition's clip: bindings are project-level, and the grid is the asset's.
      const clip = allClips.find((c) => c.assetId === binding.feature.audioAssetId);
      return clip ? gridKeyFor(clip.assetId, clip.analysis) : binding.feature.audioAssetId;
    },
    [allClips],
  );

  const [offset, setOffset] = useState(0);
  const [inspect, setInspect] = useState<{ from: number; to: number } | null>(null);
  /** Which feature curves are drawn. Bound features default to on; the rest are opt-in. */
  const [hiddenOverlays, setHiddenOverlays] = useState<ReadonlySet<string>>(new Set());

  /**
   * Was the analysis cut short?
   *
   * Audio may be up to `maxAudioSeconds` (600 s) but only `maxAnalysisSeconds` (120 s) is
   * analysed, so a ten-minute clip gets a grid for its first two minutes and a **held last
   * value** for the rest. That is a defensible cost limit and an indefensible silent one: the
   * author would see bindings freeze part-way through and have nothing to go on. The covered
   * duration is derived here rather than stored, so this stays true if the limits change.
   */
  const analysedSeconds = useMemo(() => {
    if (!grid || !selectedClip) return null;
    /**
     * `AnalysisResult` deliberately does not carry the sample rate — it is an input, not an
     * output — so the rate comes from the asset's recorded metadata. Deriving it from the grid
     * would read `undefined` and print `NaN` seconds, which is how this was first written.
     */
    const sampleRate =
      assets.find((a) => a.id === selectedClip.assetId)?.audio?.sampleRate ?? 0;
    if (sampleRate <= 0) return null;
    const hopSeconds = selectedClip.analysis.hopSize / sampleRate;
    return {
      covered: grid.analysis.windowCount * hopSeconds,
      total: grid.durationSeconds,
    };
  }, [grid, selectedClip, assets]);

  // The audio timeline's composition — the first, as in `rebuildGrids` (store.ts); not the active one.
  const composition = doc?.compositions[0] ?? null;
  const frameCount = composition?.settings.durationFrames ?? 1;
  const dispatch = useDispatch();

  /**
   * The overlay list is derived from the bindings on this document: one curve per distinct
   * `feature` (plus band), so what the author sees is exactly what the renderer will read.
   * A curve for something nobody bound would invite the reader to wire a binding to a feature
   * that is drawn but unused, which is the opposite of this panel's job.
   */
  const overlays = useMemo(() => {
    /**
     * Deliberately **not** blue. The first palette started with `#7fd4ff`, which is within a few
     * points of the waveform's own `rgba(130, 200, 255)` — the curve was drawn, and then could
     * not be seen. A browser probe caught it: hiding the overlay changed 2.5% of the pixels.
     * Every colour here is far from the waveform hue so a curve always reads as a curve.
     */
    const colors = ['#ffc94d', '#c08bff', '#5fe08a', '#ff8a6b', '#ffe066', '#ff7ad9'];
    const seen = new Map<string, { key: string; label: string; color: string }>();
    for (const binding of bindings) {
      const key = featureKey(binding.feature.kind, binding.feature.bandIndex);
      if (seen.has(key)) continue;
      const base = FEATURE_LABELS[binding.feature.kind] ?? binding.feature.kind;
      seen.set(key, {
        key,
        label: binding.feature.bandIndex === undefined ? base : `${base} ${String(binding.feature.bandIndex + 1)}`,
        color: colors[seen.size % colors.length]!,
      });
    }
    return [...seen.values()];
  }, [bindings]);

  const visibleOverlays = useMemo(
    () => overlays.filter((o) => !hiddenOverlays.has(o.key)),
    [overlays, hiddenOverlays],
  );

  /**
   * Frames where an onset crosses the threshold of an onset binding — drawn as edges so the
   * author can see a transient gate firing rather than inferring it from a bump in a curve.
   */
  const edges = useMemo(() => {
    if (!grid) return [];
    const out: number[] = [];
    const seen = new Set<number>();
    for (const binding of bindings) {
      if (binding.feature.kind !== 'onset') continue;
      const values = grid.byFeature.get(featureKey('onset', binding.feature.bandIndex));
      if (!values) continue;
      const threshold = binding.mapping.threshold ?? 0;
      let armed = true;
      for (let f = 0; f < values.length; f += 1) {
        const value = values[f] ?? 0;
        const lit = value > threshold;
        if (lit && armed && !seen.has(f)) {
          seen.add(f);
          out.push(f);
        }
        armed = !lit;
      }
    }
    return out;
  }, [grid, bindings]);

  /** Range inspection: feature values at both ends and the peak between them. */
  const inspection = useMemo(() => {
    if (!grid || !inspect) return null;
    const from = Math.max(0, Math.min(inspect.from, inspect.to));
    const to = Math.min(frameCount - 1, Math.max(inspect.from, inspect.to));
    const at = (f: number): { frame: number } => ({ frame: f });
    const parts = (key: string): { kind: string; band: number | undefined } => {
      const [kind, band] = key.split(':');
      return { kind: kind!, band: band === undefined ? undefined : Number(band) };
    };
    const stats = visibleOverlays.map((overlay) => {
      const { kind, band } = parts(overlay.key);
      let peak = 0;
      for (let f = from; f <= to; f += 1) peak = Math.max(peak, sampleGrid(grid, kind, band, f) ?? 0);
      return { ...overlay, peak, start: sampleGrid(grid, kind, band, from) ?? 0, end: sampleGrid(grid, kind, band, to) ?? 0 };
    });
    /**
     * Reported in **project** time.
     *
     * The first version reported clip-relative seconds, so dragging past the end of a four
     * second clip into empty timeline printed "4.80s" — a time that exists in the composition
     * but not in the audio, which reads as a bug in the analysis. Project seconds are what the
     * drag actually selected; whether that overlaps audio is stated separately.
     */
    const fps = grid.fps;
    const clipEnd = grid.clipStartFrame + Math.round(grid.durationSeconds * fps);
    return {
      from: at(from),
      to: at(to),
      fromSeconds: from / fps,
      toSeconds: to / fps,
      overlapSeconds:
        Math.max(0, Math.min(to, clipEnd) - Math.max(from, grid.clipStartFrame)) / fps,
      stats,
    };
  }, [grid, inspect, frameCount, visibleOverlays]);

  const layerBindings = useMemo(
    () => (layer ? bindings.filter((b) => b.layerId === (layer.id as string)) : []),
    [bindings, layer],
  );

  /**
   * Properties a new binding can drive: the six animatable transforms, minus any already driven
   * on this layer. Offering a property that would be refused is a control that cannot act, and
   * rule 2 says it has to say why rather than fail silently.
   */
  const freeProperties = useMemo(() => {
    const taken = new Set(layerBindings.map((b) => b.property));
    return PROPERTIES.filter((p) => !taken.has(p.value));
  }, [layerBindings]);

  const importRef = useRef<HTMLInputElement | null>(null);

  const addBinding = useCallback(() => {
    if (!layer || !selectedClip) return;
    const property = freeProperties[0]?.value;
    if (!property) return;
    const id = nextBindingId(doc!);
    const binding = makeBinding({
      id,
      layerId: layer.id as string,
      property,
      audioAssetId: selectedClip.assetId,
      kind: 'amplitude',
      // Record which grid this binding reads, so a second clip of the same file cannot
      // re-point it at different settings.
      analysisKey: gridKeyFor(selectedClip.assetId, selectedClip.analysis),
      name: `${FEATURE_LABELS.amplitude} → ${PROPERTIES.find((p) => p.value === property)?.label ?? property}`,
    });
    onCommand('Add audio binding', (d) => audioCommands.addAudioBinding(d, binding));
  }, [doc, freeProperties, layer, onCommand, selectedClip]);

  if (!doc) {
    return (
      <div data-testid="audio-panel" className={styles['stackSection']}>
        <p className={styles['stackEmpty']}>Open a project to work with audio.</p>
      </div>
    );
  }

  return (
    <div data-testid="audio-panel" className={styles['stackSection']} data-chrome={props.chrome ?? 'framed'}>
      {/* ---------------- clips ---------------- */}
      {props.chrome === 'bare' ? null : <h3 className={styles['stackTitle']}>Audio</h3>}

      {clips.length === 0 ? (
        <div className={styles['stackEmpty']} data-testid="audio-empty">
          <p>
            No audio in {compositionName ? `“${compositionName}”` : 'this composition'}. Import a file, or generate a test signal to try the features.
          </p>
        </div>
      ) : null}
      {elsewhere > 0 ? (
        <p className={styles['hintLine']} data-testid="audio-other-compositions">
          {String(elsewhere)} clip{elsewhere === 1 ? '' : 's'} in other compositions. Each composition plays and exports its own audio, and the audio of compositions it places.
        </p>
      ) : null}
      {clips.length > 1 ? (
        <label className={styles['paramRow']}>
          <span>Clip</span>
          <select data-testid="audio-clip-select" value={selectedClip?.id ?? ''} onChange={(e) => { setChosenClipId(e.currentTarget.value); }}>
            {clips.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      ) : null}

      <div className={styles['row']}>
        <button
          type="button"
          data-testid="import-audio"
          className={styles['smallButton']}
          disabled={busy}
          onClick={() => importRef.current?.click()}
        >
          {busy ? 'Working…' : 'Import audio…'}
        </button>
        <input
          ref={importRef}
          type="file"
          accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aiff"
          data-testid="audio-file-input"
          /**
           * Named even though `display: none` keeps it out of the tab order: the input is still
           * reachable by form navigation and by assistive technology that queries controls
           * directly, and an unnamed file control announces as "file upload, no label". The
           * visible button is the labelled path; this is the fallback label for the other one.
           */
          aria-label="Audio file to import"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            if (file) props.onImportAudio(file);
            e.currentTarget.value = '';
          }}
        />
        <button
          type="button"
          data-testid="audio-test-tone"
          className={styles['smallButton']}
          disabled={busy}
          onClick={() => props.onCreateTestSignal('tone')}
        >
          Test tone
        </button>
        <button
          type="button"
          data-testid="audio-test-clicks"
          className={styles['smallButton']}
          disabled={busy}
          onClick={() => props.onCreateTestSignal('clicks')}
        >
          Test clicks
        </button>
        <button
          type="button"
          data-testid="audio-test-sweep"
          className={styles['smallButton']}
          disabled={busy}
          onClick={() => props.onCreateTestSignal('sweep')}
        >
          Test sweep
        </button>
      </div>

      {selectedClip ? (
        <>
          <WaveformCanvas
            grid={grid}
            frameCount={frameCount}
            frame={frame}
            edges={edges}
            features={visibleOverlays}
            zoom={zoom}
            offset={offset}
            range={inspect}
            onSeek={(f) => dispatch({ type: 'setPlayhead', frame: f, max: frameCount - 1 })}
            onInspect={setInspect}
          />

          {/* Navigation: zoom and the inspected range, in one row so neither floats alone. */}
          <div className={styles['waveformControls']} data-testid="audio-waveform-controls">
            <span className={styles['hintLine']}>
              {inspect && inspection
                ? `${inspection.fromSeconds.toFixed(2)}s–${inspection.toSeconds.toFixed(2)}s · frames ${String(inspection.from.frame)}–${String(inspection.to.frame)} · ${inspection.overlapSeconds > 0 ? `${inspection.overlapSeconds.toFixed(2)}s of audio` : 'no audio in range'}`
                : 'Drag on the waveform to inspect a range.'}
            </span>
            <span className={styles['waveformNav']}>
              <button
                type="button"
                className={styles['smallButton']}
                data-testid="audio-zoom-out"
                aria-label="Zoom out"
                disabled={zoom <= 1}
                onClick={() => {
                  const next = Math.max(1, zoom / 2);
                  setZoom(next);
                  if (next === 1) setOffset(0);
                }}
              >
                −
              </button>
              <output className={styles['kv']} data-testid="audio-zoom-readout" aria-live="polite">
                {zoom}×
              </output>
              <button
                type="button"
                className={styles['smallButton']}
                data-testid="audio-zoom-in"
                aria-label="Zoom in"
                disabled={zoom >= 32}
                onClick={() => setZoom(Math.min(32, zoom * 2))}
              >
                +
              </button>
              <button
                type="button"
                className={styles['smallButton']}
                data-testid="audio-pan-left"
                aria-label="Scroll waveform left"
                disabled={zoom <= 1 || offset <= 0}
                onClick={() => setOffset(Math.max(0, offset - 0.5 / zoom))}
              >
                ◀
              </button>
              <button
                type="button"
                className={styles['smallButton']}
                data-testid="audio-pan-right"
                aria-label="Scroll waveform right"
                disabled={zoom <= 1 || offset >= 1 - 1 / zoom}
                onClick={() => setOffset(Math.min(1 - 1 / zoom, offset + 0.5 / zoom))}
              >
                ▶
              </button>
            </span>
          </div>

          {/* Overlay toggles: one per bound feature. Absent when nothing is bound. */}
          {overlays.length > 0 ? (
            <div className={styles['waveformOverlays']} data-testid="audio-overlays">
              {overlays.map((overlay) => {
                const on = !hiddenOverlays.has(overlay.key);
                return (
                  <label key={overlay.key} className={styles['kv']} style={{ color: overlay.color }}>
                    <input
                      type="checkbox"
                      data-testid={`audio-overlay-${overlay.key.replace(':', '-')}`}
                      checked={on}
                      onChange={() => {
                        setHiddenOverlays((prev) => {
                          const next = new Set(prev);
                          if (on) next.add(overlay.key);
                          else next.delete(overlay.key);
                          return next;
                        });
                      }}
                    />{' '}
                    {overlay.label}
                  </label>
                );
              })}
            </div>
          ) : null}

          {/* Range inspection readout: peak per visible feature inside the dragged range. */}
          {inspection ? (
            <p className={styles['kv']} data-testid="audio-range-readout">
              {inspection.stats.length === 0
                ? 'No feature curves to inspect.'
                : inspection.stats
                    .map((stat) => `${stat.label} peak ${(stat.peak).toFixed(3)}`)
                    .join(' · ')}
            </p>
          ) : null}

          <p className={styles['kv']} data-testid="audio-clip-summary">
            {selectedClip.name} · {audioAssets.find((a) => a.id === selectedClip.assetId)?.audio?.container?.toUpperCase() ?? 'WAV'} ·{' '}
            {String(audioAssets.find((a) => a.id === selectedClip.assetId)?.audio?.sampleRate ?? 0)} Hz ·{' '}
            {audioAssets.find((a) => a.id === selectedClip.assetId)?.audio?.channelLayout ?? 'unknown'} ·{' '}
            {grid ? `${String(grid.analysis.windowCount)} analysis windows` : 'not analysed'}
          </p>

          {analysedSeconds && analysedSeconds.covered + 0.5 < analysedSeconds.total ? (
            <p className={styles['hintLine']} data-testid="audio-truncated-warning" role="status">
              Analysis covers the first {analysedSeconds.covered.toFixed(1)}s of {analysedSeconds.total.toFixed(1)}s — the
              rest holds the last analysed value. Shorten the clip or raise the hop size to cover more.
            </p>
          ) : null}

          <Field
            label="Start frame"
            value={selectedClip.startFrame}
            min={0}
            max={100000}
            testId="audio-clip-start"
            onCommit={(v) => onCommand('Move audio clip', (d) => audioCommands.setAudioClipTiming(d, selectedClip.id, { startFrame: v }))}
          />
          <Field
            label="Gain"
            value={selectedClip.gain}
            min={0}
            max={4}
            step={0.05}
            testId="audio-clip-gain"
            onCommit={(v) => onCommand('Set audio gain', (d) => audioCommands.setAudioClipTiming(d, selectedClip.id, { gain: v }))}
          />

          <label className={styles['paramRow']}>
            <span>FFT size</span>
            <select
              data-testid="audio-fft-size"
              value={selectedClip.analysis.fftSize}
              onChange={(e) =>
                onCommand('Set analysis window', (d) =>
                  audioCommands.setAudioClipAnalysis(d, selectedClip.id, { ...selectedClip.analysis, fftSize: Number(e.currentTarget.value) }),
                )
              }
            >
              {[256, 512, 1024, 2048, 4096, 8192].map((n) => (
                <option key={n} value={n}>
                  {String(n)}
                </option>
              ))}
            </select>
            <small className={styles['hintLine']}>Longer windows resolve frequency better, time worse.</small>
          </label>

          <Field
            label="Hop size"
            value={selectedClip.analysis.hopSize}
            min={1}
            max={AUDIO_LIMITS.maxHopSize}
            testId="audio-hop-size"
            onCommit={(v) =>
              onCommand('Set analysis hop', (d) => {
                const next = audioCommands.setAudioClipAnalysis(d, selectedClip.id, { ...selectedClip.analysis, hopSize: v });
                window.setTimeout(props.onRequestGridRefresh, 0);
                return next;
              })
            }
          />
          <Field
            label="Bands"
            value={selectedClip.analysis.bandCount}
            min={1}
            max={AUDIO_LIMITS.maxBands}
            testId="audio-band-count"
            onCommit={(v) =>
              onCommand('Set band count', (d) => {
                const next = audioCommands.setAudioClipAnalysis(d, selectedClip.id, { ...selectedClip.analysis, bandCount: v });
                window.setTimeout(props.onRequestGridRefresh, 0);
                return next;
              })
            }
          />
        </>
      ) : null}

      {/* ---------------- demos ---------------- */}
      <h3 className={styles['stackTitle']}>Demos</h3>
      <p className={styles['hintLine']}>
        Each demo is built from the same commands the panel uses, with generated audio, so every
        control below stays editable.
      </p>
      <div className={styles['row']} data-testid="audio-demos">
        {DEMOS.map((demo) => (
          <button
            key={demo.id}
            type="button"
            className={styles['smallButton']}
            data-testid={`audio-demo-${demo.id}`}
            title={demo.shows}
            disabled={busy}
            onClick={() => props.onLoadDemo(demo.id)}
          >
            {demo.name}
          </button>
        ))}
      </div>
      <p className={styles['hintLine']} data-testid="audio-demo-hint">
        {DEMOS.map((d) => `${d.name}: ${d.shows}`).join(' ')}
      </p>

      {/* ---------------- bindings ---------------- */}
      <h3 className={styles['stackTitle']}>Bindings</h3>
      {!layer ? (
        <p className={styles['stackEmpty']} data-testid="audio-bindings-no-layer">
          Select a layer to bind one of its properties to the audio.
        </p>
      ) : (
        <>
          {/**
            * State the analysis coverage **where the user binds**, not only where they
            * analyse.
            *
            * The cut-off warning lived in the analysis section, above; a user who scrolled
            * straight to Bindings never saw it, and the first symptom of a truncated grid
            * is a bound property freezing part-way through the clip — which reads as a
            * broken binding, not as a limit. Repeating it here costs one line and removes
            * that misreading.
            */}
          {analysedSeconds && analysedSeconds.covered + 0.5 < analysedSeconds.total ? (
            <p className={styles['hintLine']} data-testid="audio-binding-coverage">
              Bindings stop updating after {analysedSeconds.covered.toFixed(1)}s of {analysedSeconds.total.toFixed(1)}s:
              only the first {AUDIO_LIMITS.maxAnalysisSeconds}s of a clip is analysed.
            </p>
          ) : null}
          <div className={styles['row']}>
            <button
              type="button"
              data-testid="add-audio-binding"
              className={styles['smallButton']}
              disabled={freeProperties.length === 0 || !selectedClip}
              onClick={addBinding}
            >
              Bind {freeProperties[0]?.label ?? 'a property'}
            </button>
            {freeProperties.length === 0 ? (
              <small className={styles['hintLine']}>Every animatable property on this layer is already driven by audio.</small>
            ) : null}
            {!selectedClip ? <small className={styles['hintLine']}>Import audio first.</small> : null}
          </div>

          {layerBindings.map((binding) => (
            <BindingEditor
              key={binding.id}
              binding={binding}
              grid={grids.get(bindingGridKey(binding)) ?? null}
              // `Effect` is accepted by `Partial<Omit<AudioBinding, 'id'>>` structurally; the
              // cast below is the one place the panel hands a whole binding back.
              freeProperties={freeProperties}
              frame={frame}
              onCommand={onCommand}
            />
          ))}
        </>
      )}
    </div>
  );
}

function BindingEditor(props: {
  readonly binding: AudioBinding;
  readonly grid: FeatureGrid | null;
  readonly freeProperties: readonly { readonly value: string; readonly label: string }[];
  readonly frame: number;
  readonly onCommand: (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => void;
}): JSX.Element {
  const { binding, grid, onCommand } = props;
  const id = binding.id;
  const mapping = binding.mapping;

  const bandKeys = useMemo(() => {
    if (!grid) return [];
    const bands: number[] = [];
    for (const key of grid.byFeature.keys()) {
      if (key.startsWith('band:')) bands.push(Number(key.slice(5)));
    }
    return bands.sort((a, b) => a - b);
  }, [grid]);

  return (
    <div className={styles['bindingCard']} data-testid={`audio-binding-${id}`}>
      <div className={styles['row']}>
        <strong className={styles['bindingName']}>{binding.name}</strong>
        <button
          type="button"
          data-testid={`audio-binding-remove-${id}`}
          className={styles['smallButton']}
          onClick={() => onCommand('Remove audio binding', (d) => audioCommands.removeAudioBinding(d, id))}
        >
          Remove
        </button>
      </div>

      <label className={styles['paramRow']}>
        <span>Property</span>
        <select
          data-testid={`audio-binding-property-${id}`}
          value={binding.property}
          onChange={(e) =>
            onCommand('Change bound property', (d) =>
              audioCommands.setAudioBinding(d, id, { property: e.currentTarget.value }),
            )
          }
        >
          {PROPERTIES.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </label>

      <label className={styles['paramRow']}>
        <span>Feature</span>
        <select
          data-testid={`audio-binding-feature-${id}`}
          value={binding.feature.kind}
          onChange={(e) => {
            const kind = e.currentTarget.value as AudioFeatureKind;
            onCommand('Change bound feature', (d) =>
              audioCommands.setAudioBinding(d, id, {
                feature: {
                  audioAssetId: binding.feature.audioAssetId,
                  kind,
                  ...(kind === 'band' ? { bandIndex: binding.feature.bandIndex ?? 0 } : {}),
                },
                name: `${FEATURE_LABELS[kind]} → ${PROPERTIES.find((p) => p.value === binding.property)?.label ?? binding.property}`,
              }),
            );
          }}
        >
          {FEATURE_KINDS.map((k) => (
            <option key={k} value={k}>
              {FEATURE_LABELS[k]}
            </option>
          ))}
        </select>
      </label>

      {binding.feature.kind === 'band' ? (
        <label className={styles['paramRow']}>
          <span>Band</span>
          <select
            data-testid={`audio-binding-band-${id}`}
            value={binding.feature.bandIndex ?? 0}
            onChange={(e) =>
              onCommand('Change band', (d) =>
                audioCommands.setAudioBinding(d, id, {
                  feature: { audioAssetId: binding.feature.audioAssetId, kind: 'band', bandIndex: Number(e.currentTarget.value) },
                }),
              )
            }
          >
            {bandKeys.length === 0 ? <option value={0}>0</option> : null}
            {bandKeys.map((b) => (
              <option key={b} value={b}>
                {`Band ${String(b)}`}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className={styles['metaGrid']}>
        <Field label="In min" value={mapping.inMin} step={0.01} testId={`audio-in-min-${id}`} onCommit={(v) => onCommand('Set input range', (d) => audioCommands.setAudioBindingMapping(d, id, { inMin: v }))} />
        <Field label="In max" value={mapping.inMax} step={0.01} testId={`audio-in-max-${id}`} onCommit={(v) => onCommand('Set input range', (d) => audioCommands.setAudioBindingMapping(d, id, { inMax: v }))} />
        <Field label="Out min" value={mapping.outMin} step={0.01} testId={`audio-out-min-${id}`} onCommit={(v) => onCommand('Set output range', (d) => audioCommands.setAudioBindingMapping(d, id, { outMin: v }))} />
        <Field label="Out max" value={mapping.outMax} step={0.01} testId={`audio-out-max-${id}`} onCommit={(v) => onCommand('Set output range', (d) => audioCommands.setAudioBindingMapping(d, id, { outMax: v }))} />
        <Field label="Smoothing" value={mapping.smoothing} min={0} max={1} step={0.05} testId={`audio-smoothing-${id}`} hint="Higher follows slower." onCommit={(v) => onCommand('Set smoothing', (d) => audioCommands.setAudioBindingMapping(d, id, { smoothing: v }))} />
        <Field label="Threshold" value={mapping.threshold} min={0} max={1} step={0.01} testId={`audio-threshold-${id}`} onCommit={(v) => onCommand('Set threshold', (d) => audioCommands.setAudioBindingMapping(d, id, { threshold: v }))} />
        <Field label="Gain" value={mapping.gain} min={0} max={100} step={0.1} testId={`audio-gain-${id}`} onCommit={(v) => onCommand('Set gain', (d) => audioCommands.setAudioBindingMapping(d, id, { gain: v }))} />
        <Field label="Offset" value={mapping.offset} step={0.01} testId={`audio-offset-${id}`} onCommit={(v) => onCommand('Set offset', (d) => audioCommands.setAudioBindingMapping(d, id, { offset: v }))} />
        <Field label="Clamp min" value={mapping.clampMin} step={0.01} testId={`audio-clamp-min-${id}`} onCommit={(v) => onCommand('Set clamp', (d) => audioCommands.setAudioBindingMapping(d, id, { clampMin: v }))} />
        <Field label="Clamp max" value={mapping.clampMax} step={0.01} testId={`audio-clamp-max-${id}`} onCommit={(v) => onCommand('Set clamp', (d) => audioCommands.setAudioBindingMapping(d, id, { clampMax: v }))} />
      </div>

      <p className={styles['kv']} data-testid={`audio-binding-readout-${id}`}>
        At frame {String(props.frame)}:{' '}
        {grid ? `“${FEATURE_LABELS[binding.feature.kind]}” grid ready` : 'no grid — the audio is not analysed'}
      </p>
    </div>
  );
}

// Referenced so the type import is not flagged as unused in builds where effects are off.
export type _AudioPanelEffectAlias = Effect;
export type _AudioPanelClipAlias = AudioClip;
