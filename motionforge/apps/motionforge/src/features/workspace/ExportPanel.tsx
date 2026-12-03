import { reportableSkips, skipLine } from './skip-presentation.js';
/**
 * The export panel: what can be exported, what is queued, and what actually happened.
 *
 * ## The two honesty rules this panel is built around
 *
 * **1. The format list comes from measurement.** `capabilities.combinations` is the result of
 * probing the browser's encoders. The panel renders exactly that list and nothing else — there is no
 * "MP4 (recommended)" entry that fails when clicked, and no audio option in a container that cannot
 * carry audio. When the browser has no audio encoder, the audio switch does not appear at all, and
 * the reason is shown for the combinations that are missing. The alternative — offering everything
 * and failing later — is what the OQ-5 decision rejected.
 *
 * **2. Progress is a ratio of completed work, never a timer.** The bar's width is literally
 * `job.progress.fraction`, which the job model only advances when a unit of work finishes. There is
 * no animation, no interpolation and no "about a minute remaining": between updates the bar is
 * simply still. A stalled export therefore looks stalled, which is the behaviour an operator needs.
 *
 * ## What the panel says about closing the tab
 *
 * The brief forbids promising background export beyond real browser guarantees. So the panel does
 * not claim the export will continue if the page is closed — it says the opposite, in the place
 * where the operator would otherwise assume it.
 */
import { useEffect, useMemo, useState } from 'react';
import { Button, EmptyState, Panel } from '@mf/ui';
import { CONTAINER_CODECS, codecLabel, type EncodingCapabilities, type ExportAudioCodec, type ExportContainer, type ExportJob, type ExportKind, type ExportVideoCodec } from '@mf/export';
import type { ExportPreset } from '@mf/doc';
import {
  BUILT_IN_PRESETS,
  CONTAINER_LABEL,
  applyPreset,
  audioChoices,
  containerChoices,
  describeExport,
  initialFormState,
  outputSize,
  presetBlocker,
  presetFromState,
  reconcile,
  resolveFrames,
  resolveScale,
  videoCodecChoices,
  withContainer,
  type AudioChoice,
  type ExportFormState,
  type FormKind,
  type RangeChoice,
} from '../../app/export-form.js';
import styles from './Panels.module.css';

export interface ExportPanelProps {
  readonly rendererReady: boolean;
  readonly capabilities: EncodingCapabilities | null;
  readonly capabilitiesError: string | null;
  readonly jobs: readonly ExportJob[];
  /** Layer id → the name the Layers panel shows; used to name skipped layers. */
  readonly layerName?: (layerId: string) => string | undefined;
  readonly activeJobId: string | null;
  /** Every composition in the project, in project order (R3.7). */
  readonly compositions: readonly ExportCompositionOption[];
  /** The composition being edited: the default choice, and the choice again whenever it changes. */
  readonly activeCompositionId: string | null;
  readonly onEnqueue: (request: ExportPanelRequest) => void;
  /** The playhead: a still exports this frame unless another is typed (R7.5). */
  readonly playhead?: number;
  /** Presets saved in the project (schema v10), after the built-in ones. */
  readonly presets?: readonly ExportPreset[];
  readonly onSavePreset?: (preset: Omit<ExportPreset, 'id'>) => void;
  readonly onDeletePreset?: (id: string) => void;
  /** Whether a ZIP can be written to a picked file as it is made (the save picker exists). */
  readonly canStreamToDisk?: boolean;
  /** Whether separate sequence files can be written into a picked folder as they are made (R7.6). */
  readonly canStreamToFolder?: boolean;
  /** Open a finished single image or video in a new browser tab. Absent: no Open action. */
  readonly onOpen?: (jobId: string) => void;
  /** Job id → the file it was written to, for jobs that streamed to disk. */
  readonly savedTo?: ReadonlyMap<string, string>;
  readonly onCancel: (jobId: string) => void;
  readonly onDownload: (jobId: string, fileName: string) => void;
  readonly onClearFinished: () => void;
  /**
   * Why the previous session's queue could not be restored, or what happened to a job that was
   * interrupted. `null` when there is nothing to say.
   *
   * Part of the panel rather than a toast because it is about the list directly below it, and it
   * stays until dismissed — a toast that disappears leaves the operator looking at a queue with
   * missing entries and no explanation.
   */
  readonly restoreNotice: string | null;
  readonly onDismissRestoreNotice: () => void;
}

/**
 * Output scales offered.
 *
 * Quarter and half for drafts, 1 for native, 2 for a 4K deliverable from a 1080p composition. The
 * list is fixed rather than free-form: an arbitrary scale produces arbitrary pixel dimensions, and a
 * composition rendered at 0.37× is a resize nobody asked for.
 */
const SCALES: readonly { readonly value: number; readonly label: string }[] = Object.freeze([
  { value: 0.25, label: 'quarter' },
  { value: 0.5, label: 'half' },
  { value: 1, label: 'native' },
  { value: 2, label: '4K from 1080p' },
]);

const KIND_LABEL: Readonly<Record<ExportKind, string>> = Object.freeze({
  still: 'Still (PNG)',
  sequence: 'Image sequence (PNG)',
  video: 'Video',
});

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const formatMs = (ms: number): string => (ms < 1000 ? `${String(Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`);

const STATE_LABEL: Readonly<Record<ExportJob['state'], string>> = Object.freeze({
  queued: 'Queued',
  running: 'Exporting',
  succeeded: 'Done',
  cancelled: 'Cancelled',
  failed: 'Failed',
});

/** What the Export button asks for: exact frames, scale and codecs, already checked here. */
export interface ExportPanelRequest {
  readonly kind: ExportKind;
  readonly compositionId: string;
  readonly scale: number;
  readonly range: { readonly startFrame: number; readonly frameCount: number };
  readonly stillFrame?: number;
  readonly withAudio: boolean;
  readonly container?: ExportContainer;
  readonly videoCodec?: ExportVideoCodec;
  readonly audioCodec?: ExportAudioCodec;
  readonly packaging?: 'files' | 'zip';
  readonly saveToDisk?: boolean;
}

const EMPTY_SAVED: ReadonlyMap<string, string> = new Map();

/** The queue row's title: what the job makes. */
export function jobTitle(settings: ExportJob['settings']): string {
  if (settings.kind === 'still') return `${KIND_LABEL.still} — frame ${String(settings.startFrame)}`;
  if (settings.kind === 'sequence') return `${KIND_LABEL.sequence}${settings.packaging === 'zip' ? ' — ZIP' : ''}`;
  const codec = settings.videoCodec ? ` — ${codecLabel(settings.videoCodec)}` : '';
  const container = settings.format === 'mp4' ? ' (MP4)' : '';
  const audio = settings.audioCodec ? ` + ${codecLabel(settings.audioCodec)} audio` : '';
  return `${KIND_LABEL.video}${codec}${container}${audio}`;
}

export interface ExportCompositionOption {
  readonly id: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  /** The composition's work area `[start, end)`, when it has one (R4.5). */
  readonly workArea?: { readonly start: number; readonly end: number };
  /** Whether the composition, or a composition it places, has audio clips (R7.7). */
  readonly hasAudio?: boolean;
}


/** What a browser tab can show on its own: an image or a video. A ZIP cannot be opened, only saved. */
const OPENABLE = /^(image\/(png|jpeg)|video\/(webm|mp4))$/;
export function ExportPanel(props: ExportPanelProps): React.ReactElement {
  const {
    capabilities,
    capabilitiesError,
    jobs,
    layerName,
    activeJobId,
    compositions,
    activeCompositionId,
    onEnqueue: enqueueFor,
    onCancel,
    onDownload,
    onClearFinished,
    restoreNotice,
    onDismissRestoreNotice,
  } = props;
  const playhead = props.playhead ?? 0;
  const projectPresets = props.presets ?? [];
  const savedTo = props.savedTo ?? EMPTY_SAVED;

  /**
   * Which composition to export (R3.7). Defaults to the one being edited and follows it when the
   * user switches compositions, so "export" never silently means a composition the user is not
   * looking at; picking another here is an explicit, visible choice.
   */
  const [chosenId, setChosenId] = useState<string | null>(activeCompositionId);
  useEffect(() => { setChosenId(activeCompositionId); }, [activeCompositionId]);
  const chosen = compositions.find((c) => c.id === chosenId) ?? compositions.find((c) => c.id === activeCompositionId) ?? compositions[0] ?? null;
  const compositionWidth = chosen?.width ?? 0;
  const compositionHeight = chosen?.height ?? 0;
  const compositionFrames = chosen?.frames ?? 0;
  const fps = chosen ? chosen.fpsNumerator / chosen.fpsDenominator : 0;
  const hasAudio = chosen?.hasAudio ?? false;
  const workArea = chosen?.workArea;

  /**
   * The form (R7 UX track). Held raw and reconciled on every render against the measured matrix, so
   * a codec that stops being available (another composition, no audio) can never stay selected.
   */
  const [raw, setRaw] = useState<ExportFormState | null>(null);
  const [presetId, setPresetId] = useState('');
  const [presetNotes, setPresetNotes] = useState<readonly string[]>([]);
  const [presetName, setPresetName] = useState('');
  const base = raw ?? initialFormState(capabilities);
  const form = capabilities ? reconcile(capabilities, base, hasAudio) : base;
  const update = (patch: Partial<ExportFormState>): void => {
    setRaw({ ...form, ...patch });
    setPresetId('');
    setPresetNotes([]);
  };

  const frames = chosen ? resolveFrames(chosen, form, playhead) : ({ ok: false, reason: 'There is no composition to export.' } as const);
  const containers = capabilities ? containerChoices(capabilities) : [];
  const codecs = capabilities ? videoCodecChoices(capabilities, form.container) : [];
  const audios = capabilities ? audioChoices(capabilities, form.container, form.videoCodec, hasAudio) : [];
  const videoPossible = codecs.some((c) => c.available);
  const blocked = !props.rendererReady || !frames.ok || (form.kind === 'video' && !videoPossible);

  const presets = useMemo(() => [...BUILT_IN_PRESETS, ...projectPresets], [projectPresets]);
  const presetBlockers = useMemo(
    () => new Map(capabilities && chosen ? presets.map((p) => [p.id, presetBlocker(p, capabilities, chosen)] as const) : []),
    [presets, capabilities, chosen],
  );
  const choosePreset = (id: string): void => {
    const preset = presets.find((p) => p.id === id);
    if (!preset || !capabilities || !chosen) {
      setPresetId('');
      return;
    }
    const applied = applyPreset(preset, capabilities, chosen, form);
    setRaw(applied.state);
    setPresetId(id);
    setPresetNotes(applied.notes);
  };
  const selectedProjectPreset = projectPresets.find((p) => p.id === presetId) ?? null;

  const onExport = (): void => {
    if (!chosen || !frames.ok || blocked) return;
    enqueueFor({
      kind: form.kind,
      compositionId: chosen.id,
      scale: resolveScale(chosen, form.size),
      range: { startFrame: frames.startFrame, frameCount: frames.frameCount },
      ...(form.kind === 'still' ? { stillFrame: frames.startFrame } : {}),
      withAudio: form.kind === 'video' && form.audio !== 'none',
      ...(form.kind === 'video'
        ? { container: form.container, videoCodec: form.videoCodec, ...(form.audio === 'none' ? {} : { audioCodec: form.audio }) }
        : {}),
      ...(form.kind === 'sequence'
        ? {
            packaging: form.packaging,
            ...(form.toDisk && (form.packaging === 'zip' ? props.canStreamToDisk : props.canStreamToFolder) ? { saveToDisk: true } : {}),
          }
        : {}),
    });
  };

  /** Everything this exporter could write but this browser cannot, with the browser's reason (R7.1). */
  const unavailable = useMemo(() => {
    if (!capabilities) return [];
    const out: { key: string; label: string; reason: string }[] = [];
    for (const c of containerChoices(capabilities)) if (!c.available && c.reason) out.push({ key: `c-${c.value}`, label: c.label, reason: c.reason });
    for (const entry of [...capabilities.video, ...capabilities.audio]) {
      if (!entry.supported && entry.reason) out.push({ key: entry.codec, label: codecLabel(entry.codec), reason: entry.reason });
    }
    return out;
  }, [capabilities]);

  const durationSeconds = fps > 0 ? compositionFrames / fps : 0;
  const finishedCount = jobs.filter((j) => j.state === 'succeeded' || j.state === 'failed' || j.state === 'cancelled').length;
  const sizeValue = 'scale' in form.size ? String(form.size.scale) : `h${String(form.size.height)}`;
  const rowStyle = { display: 'flex', alignItems: 'center', gap: 'var(--mf-space-2)', marginBottom: 'var(--mf-space-2)' } as const;
  const selectStyle = { flex: 1, padding: '2px 4px', minWidth: 0 } as const;
  const lastFrame = Math.max(0, compositionFrames - 1);

  return (
    <Panel title="Export" labelledBy="export-panel-title">
      {!props.rendererReady && <p role="status" className={styles.rowMeta}>Media export requires a ready WebGPU renderer.</p>}
      {capabilitiesError ? (
        <p role="alert" className={styles.rowMeta}>
          Encoding capabilities could not be determined: {capabilitiesError}. Export is unavailable rather than
          offered blindly.
        </p>
      ) : null}

      {!capabilities && !capabilitiesError ? (
        <p className={styles.rowMeta} role="status">
          Checking what this browser can encode…
        </p>
      ) : null}

      {capabilities ? (
        <>
          <dl className={`${styles.kv} ${styles.kvWide}`}>
            <dt><label htmlFor="export-composition">Composition</label></dt>
            <dd>
              <select
                id="export-composition"
                value={chosen?.id ?? ''}
                onChange={(event) => { setChosenId(event.currentTarget.value); }}
                style={{ maxWidth: '100%', padding: '2px 4px' }}
                aria-describedby="export-composition-summary"
              >
                {compositions.map((c) => (
                  <option key={c.id} value={c.id}>{c.id === activeCompositionId ? `${c.name} (editing)` : c.name}</option>
                ))}
              </select>
              <span id="export-composition-summary" className={styles.rowMeta} style={{ display: 'block' }} data-testid="export-composition-summary">
                {String(compositionWidth)}×{String(compositionHeight)}, {String(compositionFrames)} frames at{' '}
                {fps.toFixed(3).replace(/\.?0+$/, '')} fps ({durationSeconds.toFixed(2)} s)
              </span>
            </dd>
          </dl>

          <div className={styles.sectionTitle}>Export</div>
          <label className={styles.rowMeta} style={rowStyle}>
            <span>Preset</span>
            <select value={presetId} onChange={(e) => { choosePreset(e.currentTarget.value); }} aria-label="Preset" data-testid="export-preset" style={selectStyle}>
              <option value="">Custom</option>
              <optgroup label="Built in">
                {BUILT_IN_PRESETS.map((p) => (
                  <option key={p.id} value={p.id} disabled={presetBlockers.get(p.id) != null}>{p.name}{presetBlockers.get(p.id) != null ? ' (not available here)' : ''}</option>
                ))}
              </optgroup>
              {projectPresets.length > 0 ? (
                <optgroup label="This project">
                  {projectPresets.map((p) => (
                    <option key={p.id} value={p.id} disabled={presetBlockers.get(p.id) != null}>{p.name}{presetBlockers.get(p.id) != null ? ' (not available here)' : ''}</option>
                  ))}
                </optgroup>
              ) : null}
            </select>
          </label>
          {presetNotes.length > 0 ? <p className={styles.rowMeta} role="status" data-testid="export-preset-notes">{presetNotes.join(' ')}</p> : null}

          <label className={styles.rowMeta} style={rowStyle}>
            <span>Format</span>
            <select value={form.kind} onChange={(e) => { update({ kind: e.currentTarget.value as FormKind }); }} aria-label="Format" data-testid="export-format" style={selectStyle}>
              <option value="still">Still (PNG)</option>
              <option value="sequence">Image sequence (PNG)</option>
              <option value="video" disabled={!videoPossible && !containers.some((c) => c.available)}>Video</option>
            </select>
          </label>

          {form.kind === 'video' ? (
            <>
              <label className={styles.rowMeta} style={rowStyle}>
                <span>Container</span>
                <select value={form.container} onChange={(e) => { update(withContainer(capabilities, form, e.currentTarget.value as ExportContainer)); }} aria-label="Container" style={selectStyle}>
                  {containers.map((c) => <option key={c.value} value={c.value} disabled={!c.available}>{c.label}{c.available ? '' : ' (not available)'}</option>)}
                </select>
              </label>
              <label className={styles.rowMeta} style={rowStyle}>
                <span>Video codec</span>
                <select value={form.videoCodec} onChange={(e) => { update({ videoCodec: e.currentTarget.value as ExportVideoCodec }); }} aria-label="Video codec" style={selectStyle}>
                  {codecs.map((c) => <option key={c.value} value={c.value} disabled={!c.available}>{c.label}{c.available ? '' : ' (not available)'}</option>)}
                </select>
              </label>
              <label className={styles.rowMeta} style={rowStyle}>
                <span>Audio</span>
                <select value={form.audio} onChange={(e) => { update({ audio: e.currentTarget.value as AudioChoice }); }} aria-label="Audio" aria-describedby="export-audio-note" style={selectStyle}>
                  {audios.map((c) => <option key={c.value} value={c.value} disabled={!c.available}>{c.label}{c.available ? '' : ' (not available)'}</option>)}
                </select>
              </label>
              <p id="export-audio-note" className={styles.rowMeta} data-testid="export-audio-note">
                {audios.filter((c) => !c.available && c.reason).map((c) => `${c.label}: ${c.reason!}`).join(' ') || (hasAudio ? 'Mixes this composition’s audio and the audio of compositions it places.' : '')}
              </p>
            </>
          ) : null}

          {form.kind === 'sequence' ? (
            <>
              <label className={styles.rowMeta} style={rowStyle}>
                <span>Packaging</span>
                <select value={form.packaging} onChange={(e) => { update({ packaging: e.currentTarget.value === 'zip' ? 'zip' : 'files' }); }} aria-label="Packaging" style={selectStyle}>
                  <option value="files">Separate PNG files</option>
                  <option value="zip">One ZIP archive</option>
                </select>
              </label>
              {form.packaging === 'zip' ? (
                props.canStreamToDisk ? (
                  <label className={styles.rowMeta} style={rowStyle}>
                    <input type="checkbox" checked={form.toDisk} onChange={(e) => { update({ toDisk: e.currentTarget.checked }); }} />
                    <span>Save to disk as it is written (asks where; no memory limit)</span>
                  </label>
                ) : (
                  <p className={styles.rowMeta} data-testid="export-zip-memory-note">
                    This browser cannot write a file as it is made, so the ZIP is built in memory, up to 128 MiB. A longer or larger sequence stops with a message; export a shorter range or a smaller size.
                  </p>
                )
              ) : props.canStreamToFolder ? (
                <label className={styles.rowMeta} style={rowStyle}>
                  <input type="checkbox" checked={form.toDisk} onChange={(e) => { update({ toDisk: e.currentTarget.checked }); }} />
                  <span>Save to a folder as they are written (asks which; nothing kept in memory)</span>
                </label>
              ) : (
                <p className={styles.rowMeta} data-testid="export-files-memory-note">
                  This browser cannot write files into a folder, so the frames are kept in memory, up to 128 MiB, until you save them. Choose a ZIP or a shorter range for longer sequences.
                </p>
              )}
            </>
          ) : null}

          {form.kind === 'still' ? (
            <label className={styles.rowMeta} style={rowStyle}>
              <span>Frame</span>
              <input
                type="number"
                min={0}
                max={lastFrame}
                step={1}
                value={form.stillFrame ?? Math.min(Math.max(0, Math.round(playhead)), lastFrame)}
                onChange={(e) => { update({ stillFrame: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) }); }}
                aria-label="Still frame"
                style={selectStyle}
              />
              <Button className={styles.textButton} size="sm" variant="ghost" onClick={() => { update({ stillFrame: null }); }} disabled={form.stillFrame === null}>Playhead</Button>
            </label>
          ) : (
            <>
              <label className={styles.rowMeta} style={rowStyle}>
                <span>Frames</span>
                <select
                  value={form.range === 'workArea' && !workArea ? 'composition' : form.range}
                  onChange={(e) => {
                    const range = e.currentTarget.value as RangeChoice;
                    update(range === 'custom' && form.range !== 'custom'
                      ? { range, customFrom: workArea?.start ?? 0, customTo: workArea ? workArea.end - 1 : lastFrame }
                      : { range });
                  }}
                  aria-label="Export frames"
                  data-testid="export-range"
                  style={selectStyle}
                >
                  <option value="composition">{`Whole composition (0–${String(lastFrame)})`}</option>
                  {workArea && <option value="workArea">{`Work area (${String(workArea.start)}–${String(workArea.end - 1)}, ${String(workArea.end - workArea.start)} frames)`}</option>}
                  <option value="custom">Custom range</option>
                </select>
              </label>
              {form.range === 'custom' ? (
                <div className={styles.rowMeta} style={rowStyle}>
                  <label style={{ display: 'flex', gap: 'var(--mf-space-1)', alignItems: 'center', flex: 1 }}>
                    <span>From</span>
                    <input type="number" min={0} max={lastFrame} step={1} value={form.customFrom} onChange={(e) => { update({ customFrom: Number(e.currentTarget.value) }); }} aria-label="First frame" style={selectStyle} />
                  </label>
                  <label style={{ display: 'flex', gap: 'var(--mf-space-1)', alignItems: 'center', flex: 1 }}>
                    <span>to</span>
                    <input type="number" min={0} max={lastFrame} step={1} value={form.customTo} onChange={(e) => { update({ customTo: Number(e.currentTarget.value) }); }} aria-label="Last frame" style={selectStyle} />
                  </label>
                </div>
              ) : null}
            </>
          )}

          <label className={styles.rowMeta} style={rowStyle}>
            <span>Size</span>
            <select
              value={sizeValue}
              onChange={(event) => {
                const v = event.currentTarget.value;
                update({ size: v.startsWith('h') ? { height: Number(v.slice(1)) } : { scale: Number(v) } });
              }}
              aria-label="Export size"
              style={selectStyle}
            >
              {'height' in form.size && chosen ? (
                <option value={sizeValue}>{`${String(outputSize(chosen, form.size).width)} × ${String(outputSize(chosen, form.size).height)} (preset)`}</option>
              ) : null}
              {SCALES.map((option) => (
                <option key={option.value} value={String(option.value)}>
                  {`${String(Math.round(compositionWidth * option.value))} × ${String(Math.round(compositionHeight * option.value))}`}
                  {option.value > 1 ? ` (${option.label})` : ''}
                </option>
              ))}
            </select>
          </label>

          <p className={styles.rowMeta} id="export-summary" data-testid="export-summary" role={frames.ok ? undefined : 'alert'}>
            {chosen ? describeExport(form, chosen, frames) : 'There is no composition to export.'}
            {form.kind === 'video' && !videoPossible ? ` No video codec encodes into ${CONTAINER_LABEL[form.container]} in this browser.` : ''}
          </p>
          <div style={{ marginBottom: 'var(--mf-space-2)' }}>
            <Button disabled={blocked} onClick={onExport} aria-describedby="export-summary">Start export</Button>
          </div>
          {/* Saving a preset is secondary to exporting, so it gets its own row rather than squeezing beside Start export. */}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 'var(--mf-space-2)', alignItems: 'center' }}>
            <input
              type="text"
              value={presetName}
              onChange={(e) => { setPresetName(e.currentTarget.value); }}
              aria-label="Preset name"
              placeholder="Preset name"
              maxLength={80}
              style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', padding: '2px 4px' }}
            />
            <Button
              className={styles.textButton}
              size="sm"
              disabled={!props.onSavePreset || presetName.trim().length === 0}
              onClick={() => {
                if (!capabilities || !props.onSavePreset) return;
                const { id: _id, ...preset } = presetFromState(form, capabilities, 'new', presetName.trim());
                props.onSavePreset(preset);
                setPresetName('');
              }}
            >
              Save as preset
            </Button>
            {selectedProjectPreset && props.onDeletePreset ? (
              <Button className={styles.textButton} size="sm" variant="danger" style={{ gridColumn: '1 / -1', justifySelf: 'start' }} onClick={() => { props.onDeletePreset?.(selectedProjectPreset.id); setPresetId(''); }}>
                Delete preset “{selectedProjectPreset.name}”
              </Button>
            ) : null}
          </div>

          {/**
           * The capability matrix (R7.1): every container/codec pair this exporter writes, as the
           * browser answered it. Unsupported ones are named with the browser's own reason — not
           * offering them is necessary, and saying why is what stops an operator concluding the
           * feature is broken.
           */}
          <details style={{ marginTop: 'var(--mf-space-3)' }} data-testid="export-capabilities">
            <summary className={styles.rowMeta} style={{ cursor: 'pointer' }}>What this browser can encode</summary>
            {/* Fixed layout and padded cells: the panel is ~250 px wide, and auto layout ran the headers together. */}
            <table className={`${styles.rowMeta} ${styles.capabilityTable}`}>
              <colgroup><col style={{ width: '46%' }} /><col /><col /><col /></colgroup>
              <thead>
                <tr><th scope="col" style={{ textAlign: 'left' }}>Video</th><th scope="col">No audio</th><th scope="col">AAC</th><th scope="col">Opus</th></tr>
              </thead>
              <tbody>
                {(['webm', 'mp4'] as const).flatMap((container) => CONTAINER_CODECS[container].video.map((codec) => {
                  const mark = (audio: 'aac' | 'opus' | null): string => {
                    const c = capabilities.matrix.find((m) => m.container === container && m.videoCodec === codec && m.audioCodec === audio);
                    return c ? (c.available ? 'yes' : 'no') : '—';
                  };
                  return (
                    <tr key={`${container}-${codec}`} data-testid={`capability-${container}-${codec}`}>
                      <th scope="row" style={{ textAlign: 'left', fontWeight: 'normal', whiteSpace: 'nowrap' }}>{`${codecLabel(codec)} in ${CONTAINER_LABEL[container]}`}</th>
                      <td>{mark(null)}</td><td>{mark('aac')}</td><td>{mark('opus')}</td>
                    </tr>
                  );
                }))}
              </tbody>
            </table>
          </details>
          {unavailable.length > 0 ? (
            <details style={{ marginTop: 'var(--mf-space-2)' }}>
              <summary className={styles.rowMeta} style={{ cursor: 'pointer' }}>
                Not available in this browser ({String(unavailable.length)})
              </summary>
              <ul className={styles.rowMeta} style={{ margin: 'var(--mf-space-2) 0 0', paddingLeft: 'var(--mf-space-4)' }}>
                {unavailable.map((entry) => (
                  <li key={entry.key}>
                    <strong>{entry.label}</strong> — {entry.reason}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {[...presetBlockers].some(([, reason]) => reason != null) ? (
            <details style={{ marginTop: 'var(--mf-space-2)' }}>
              <summary className={styles.rowMeta} style={{ cursor: 'pointer' }}>Presets not available here</summary>
              <ul className={styles.rowMeta} style={{ margin: 'var(--mf-space-2) 0 0', paddingLeft: 'var(--mf-space-4)' }}>
                {presets.filter((p) => presetBlockers.get(p.id) != null).map((p) => (
                  <li key={p.id}><strong>{p.name}</strong> — {presetBlockers.get(p.id)}</li>
                ))}
              </ul>
            </details>
          ) : null}

          <p className={styles.rowMeta} style={{ marginTop: 'var(--mf-space-3)' }}>
            Finished files are kept in memory, up to 128 MiB across jobs, until you clear them; a ZIP or a folder of files saved to disk as it is written is not. Save files before clearing finished jobs to free that budget. An export runs while this tab is open. Closing the tab stops it — browsers do not allow a page to
            keep working after it is closed, and this panel will not pretend otherwise. Exports already
            finished are kept in the list below.
          </p>
        </>
      ) : null}

      {restoreNotice ? (
        <div role="status" className={styles.rowMeta} style={{ marginTop: 'var(--mf-space-3)', display: 'flex', gap: 'var(--mf-space-2)', alignItems: 'flex-start' }}>
          <span style={{ flex: 1 }}>{restoreNotice}</span>
          <Button className={styles.textButton} size="sm" variant="ghost" onClick={onDismissRestoreNotice}>
            Dismiss
          </Button>
        </div>
      ) : null}

      <div className={styles.sectionTitle}>
        Queue
        {finishedCount > 0 ? (
          <Button className={styles.textButton} size="sm" variant="ghost" style={{ marginLeft: 'var(--mf-space-2)', textTransform: 'none', letterSpacing: 'normal' }} onClick={onClearFinished}>
            Clear finished
          </Button>
        ) : null}
      </div>

      {jobs.length === 0 ? (
        <EmptyState title="Nothing exported yet">
          Exports you start appear here with their real progress and result.
        </EmptyState>
      ) : (
        <div className={styles.list} data-testid="export-queue">
          {jobs.map((job) => {
            const isActive = job.id === activeJobId;
            const percent = Math.round(job.progress.fraction * 100);
            return (
              <div key={job.id} className={styles.row} aria-current={isActive ? 'true' : undefined} data-testid={`export-job-${job.state}`}>
                <div className={styles.rowMain}>
                  <span className={styles.rowTitle}>{jobTitle(job.settings)}</span>

                  <span className={styles.rowMeta}>
                    {STATE_LABEL[job.state]}
                    {job.state === 'running' ? ` — ${String(percent)}%` : ''}
                    {job.elapsedMs !== null ? ` — ${formatMs(job.elapsedMs)}` : ''}
                  </span>

                  {/**
                   * The bar's width is the completed fraction and nothing else. During a stall it does
                   * not move; a screen reader hears the same number the eyes see.
                   */}
                  {job.state === 'running' || job.state === 'queued' ? (
                    <div
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent}
                      aria-label={`${KIND_LABEL[job.settings.kind]} progress`}
                      style={{
                        height: 4,
                        marginTop: 4,
                        background: 'var(--mf-surface-2)',
                        borderRadius: 2,
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: `${String(percent)}%`,
                          height: '100%',
                          background: 'var(--mf-accent)',
                          transition: 'none',
                        }}
                      />
                    </div>
                  ) : null}

                  {job.failure ? (
                    <span className={styles.rowMeta} role="alert">
                      {job.failure.code}: {job.failure.message}
                    </span>
                  ) : null}

                  {/**
                   * Skipped layers are surfaced here rather than buried: an export missing a layer is
                   * something the operator has to be told, not something to discover in the file.
                   */}
                  {reportableSkips(job.skippedLayers).length > 0 ? (
                    <span className={styles.rowMeta} data-testid="export-skipped-layers">
                      {String(reportableSkips(job.skippedLayers).length)} note(s):{' '}
                      {reportableSkips(job.skippedLayers)
                        .slice(0, 3)
                        .map((s) => skipLine(s, layerName ?? (() => undefined)))
                        .join('; ')}
                    </span>
                  ) : null}

                  <span className={styles.rowMeta}>
                    {job.artifacts.length} file(s)
                    {job.artifacts.length > 0 ? ` — ${formatBytes(job.artifacts.reduce((sum, a) => sum + a.byteLength, 0))}` : ''}
                  </span>
                </div>

                <div style={{ display: 'flex', gap: 'var(--mf-space-1)', alignItems: 'center' }}>
                  {/* BUG-25: this was `length === 1`, so a finished image sequence (N files) had no
                      Save button at all and could never leave the browser, although `useExport`
                      saves N files (staggered). Present since the first commit; no test had saved
                      a sequence until the R3 J2 journey. */}
                  {savedTo.has(job.id) ? (
                    <span className={styles.rowMeta} data-testid="export-saved-to">Saved to “{savedTo.get(job.id)}”</span>
                  ) : job.artifacts.length > 0 ? (
                    <>
                      {props.onOpen && job.state === 'succeeded' && job.artifacts.length === 1 && OPENABLE.test(job.artifacts[0]!.mimeType) ? (
                        <Button
                          className={styles.textButton}
                          size="sm"
                          variant="ghost"
                          aria-label={`Open ${job.artifacts[0]!.fileName}`}
                          title="Open in a new tab"
                          onClick={() => props.onOpen?.(job.id)}
                        >
                          Open
                        </Button>
                      ) : null}
                      <Button className={styles.textButton} size="sm" onClick={() => onDownload(job.id, job.artifacts[0]!.fileName)}>
                        {job.artifacts.length === 1 ? 'Save' : `Save ${String(job.artifacts.length)} files`}
                      </Button>
                    </>
                  ) : null}
                  {job.state === 'queued' || job.state === 'running' ? (
                    <Button className={styles.textButton} size="sm" variant="ghost" onClick={() => onCancel(job.id)}>
                      Cancel
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
