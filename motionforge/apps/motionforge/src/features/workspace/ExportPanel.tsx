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
import type { EncodingCapabilities, ExportJob, ExportKind, ExportVideoCodec } from '@mf/export';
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
  readonly onEnqueue: (request: { kind: ExportKind; videoCodec?: ExportVideoCodec; withAudio: boolean; scale: number; compositionId: string; range: 'composition' | 'workArea' }) => void;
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
}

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

  /**
   * Only combinations the browser genuinely supports, grouped by video codec so the operator picks a
   * codec rather than a container/codec/audio triple.
   */
  const videoOptions = useMemo(() => {
    if (!capabilities) return [];
    const seen = new Set<ExportVideoCodec>();
    const out: { codec: ExportVideoCodec; withAudio: boolean; label: string }[] = [];
    for (const combination of capabilities.combinations) {
      if (combination.audioCodec === null && !seen.has(combination.videoCodec)) {
        seen.add(combination.videoCodec);
        const hasAudioTwin = capabilities.combinations.some((c) => c.videoCodec === combination.videoCodec && c.audioCodec !== null);
        out.push({ codec: combination.videoCodec, withAudio: hasAudioTwin, label: combination.videoCodec.toUpperCase() });
      }
    }
    return out;
  }, [capabilities]);

  /**
   * Output scale.
   *
   * Held here rather than derived, because it changes what the file *is*: scale 2 of a 1080p
   * composition is a 4K export, and it is the only way to reach a size the composition itself does
   * not have. Options are expressed as resulting pixel dimensions rather than as a factor ("3840 ×
   * 2160" rather than "2×"), because the number the operator cares about is the one in the file.
   */
  const [scale, setScale] = useState(1);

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
  /**
   * Which frames (R4.5). "Work area" is offered only when the chosen composition has one, and is the
   * default then: a work area is set precisely to say "these are the frames I care about".
   */
  const [rangeChoice, setRangeChoice] = useState<'composition' | 'workArea'>('workArea');
  const workArea = chosen?.workArea;
  const range: 'composition' | 'workArea' = workArea ? rangeChoice : 'composition';
  const onEnqueue = (request: { kind: ExportKind; videoCodec?: ExportVideoCodec; withAudio: boolean; scale: number }): void => {
    if (chosen) enqueueFor({ ...request, compositionId: chosen.id, range });
  };

  const audioAvailable = videoOptions.some((o) => o.withAudio);
  const unsupported = useMemo(() => {
    if (!capabilities) return [];
    return [...capabilities.video, ...capabilities.audio].filter((entry) => !entry.supported && entry.reason);
  }, [capabilities]);

  const durationSeconds = fps > 0 ? compositionFrames / fps : 0;
  const finishedCount = jobs.filter((j) => j.state === 'succeeded' || j.state === 'failed' || j.state === 'cancelled').length;

  return (
    <Panel title="Export">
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
            <dt>Video codecs</dt>
            <dd className="mf-mono">
              {videoOptions.length > 0 ? videoOptions.map((o) => o.label).join(', ') : 'none available'}
            </dd>
            <dt>Audio</dt>
            <dd>{audioAvailable ? 'Opus in WebM' : 'not available in this browser'}</dd>
          </dl>

          <div className={styles.sectionTitle}>Export</div>
          <label className={styles.rowMeta} style={{ display: 'flex', alignItems: 'center', gap: 'var(--mf-space-2)', marginBottom: 'var(--mf-space-2)' }}>
            <span>Frames</span>
            <select
              value={range}
              onChange={(event) => { setRangeChoice(event.currentTarget.value === 'workArea' ? 'workArea' : 'composition'); }}
              aria-label="Export frames"
              data-testid="export-range"
              style={{ flex: 1, padding: '2px 4px' }}
            >
              <option value="composition">{`Whole composition (0–${String(Math.max(0, compositionFrames - 1))})`}</option>
              {workArea && <option value="workArea">{`Work area (${String(workArea.start)}–${String(workArea.end - 1)}, ${String(workArea.end - workArea.start)} frames)`}</option>}
            </select>
          </label>
          <label className={styles.rowMeta} style={{ display: 'flex', alignItems: 'center', gap: 'var(--mf-space-2)', marginBottom: 'var(--mf-space-2)' }}>
            <span>Size</span>
            <select
              value={scale}
              onChange={(event) => { setScale(Number(event.currentTarget.value)); }}
              aria-label="Export size"
              style={{ flex: 1, padding: '2px 4px' }}
            >
              {SCALES.map((option) => (
                <option key={option.value} value={option.value}>
                  {`${String(Math.round(compositionWidth * option.value))} × ${String(Math.round(compositionHeight * option.value))}`}
                  {option.value > 1 ? ` (${option.label})` : ''}
                </option>
              ))}
            </select>
          </label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--mf-space-2)' }}>
            <Button disabled={!props.rendererReady} onClick={() => onEnqueue({ kind: 'still', withAudio: false, scale })}>Still (PNG)</Button>
            <Button disabled={!props.rendererReady} onClick={() => onEnqueue({ kind: 'sequence', withAudio: false, scale })}>Image sequence</Button>
            {videoOptions.map((option) => (
              <Button
                key={option.codec}
                disabled={!props.rendererReady}
                onClick={() => onEnqueue({ kind: 'video', videoCodec: option.codec, withAudio: false, scale })}
              >
                Video — {option.label}
              </Button>
            ))}
            {videoOptions
              .filter((o) => o.withAudio)
              .map((option) => (
                <Button
                  key={`${option.codec}-audio`}
                  disabled={!props.rendererReady}
                  onClick={() => onEnqueue({ kind: 'video', videoCodec: option.codec, withAudio: true, scale })}
                >
                  Video + audio — {option.label}
                </Button>
              ))}
          </div>

          {/**
           * Unsupported combinations are named, with the browser's own reason. This is the other half
           * of the OQ-5 decision: not offering them is necessary, and saying why is what stops an
           * operator concluding the feature is broken.
           */}
          {unsupported.length > 0 ? (
            <details style={{ marginTop: 'var(--mf-space-3)' }}>
              <summary className={styles.rowMeta} style={{ cursor: 'pointer' }}>
                Not available in this browser ({String(unsupported.length)})
              </summary>
              <ul className={styles.rowMeta} style={{ margin: 'var(--mf-space-2) 0 0', paddingLeft: 'var(--mf-space-4)' }}>
                {unsupported.map((entry) => (
                  <li key={entry.codec}>
                    <strong>{entry.codec.toUpperCase()}</strong> — {entry.reason}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          <p className={styles.rowMeta} style={{ marginTop: 'var(--mf-space-3)' }}>
            Encoded files are retained in memory up to 128 MiB across jobs. Save files before clearing finished jobs to free that budget. Larger exports fail explicitly; this is not a total browser-memory limit. An export runs while this tab is open. Closing the tab stops it — browsers do not allow a page to
            keep working after it is closed, and this panel will not pretend otherwise. Exports already
            finished are kept in the list below.
          </p>
        </>
      ) : null}

      {restoreNotice ? (
        <div role="status" className={styles.rowMeta} style={{ marginTop: 'var(--mf-space-3)', display: 'flex', gap: 'var(--mf-space-2)', alignItems: 'flex-start' }}>
          <span style={{ flex: 1 }}>{restoreNotice}</span>
          <button type="button" className={styles.layerToggle} onClick={onDismissRestoreNotice}>
            Dismiss
          </button>
        </div>
      ) : null}

      <div className={styles.sectionTitle}>
        Queue
        {finishedCount > 0 ? (
          <button type="button" className={styles.layerToggle} style={{ marginLeft: 'var(--mf-space-2)' }} onClick={onClearFinished}>
            Clear finished
          </button>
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
              <div key={job.id} className={styles.row} aria-selected={isActive} data-testid={`export-job-${job.state}`}>
                <div className={styles.rowMain}>
                  <span className={styles.rowTitle}>
                    {KIND_LABEL[job.settings.kind]}
                    {job.settings.videoCodec ? ` — ${job.settings.videoCodec.toUpperCase()}` : ''}
                    {job.settings.kind === 'video' && job.settings.audioCodec ? ' + audio' : ''}
                  </span>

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
                  {job.artifacts.length > 0 ? (
                    <button type="button" className={styles.layerToggle} onClick={() => onDownload(job.id, job.artifacts[0]!.fileName)}>
                      {job.artifacts.length === 1 ? 'Save' : `Save ${String(job.artifacts.length)} files`}
                    </button>
                  ) : null}
                  {job.state === 'queued' || job.state === 'running' ? (
                    <button type="button" className={styles.layerToggle} onClick={() => onCancel(job.id)}>
                      Cancel
                    </button>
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
