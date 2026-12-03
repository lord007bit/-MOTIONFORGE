/** @vitest-environment jsdom */
/**
 * R3.7: the export panel picks the composition. It defaults to the one being edited, follows the
 * editor when that changes, describes the chosen composition (not the project), and every job it
 * enqueues names the composition — the e2e J2 export uses the first composition, which is also the
 * fallback, so this is the test that would notice the id going missing.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCapabilityMatrix, type EncodingCapabilities, type ExportJob } from '@mf/export';
import { ExportPanel, type ExportCompositionOption, type ExportPanelProps } from '../../apps/motionforge/src/features/workspace/ExportPanel.js';

afterEach(cleanup);

const COMPS: ExportCompositionOption[] = [
  { id: 'main', name: 'Main', width: 1920, height: 1080, frames: 300, fpsNumerator: 30, fpsDenominator: 1 },
  { id: 'pre', name: 'Precomp 2', width: 640, height: 360, frames: 600, fpsNumerator: 30000, fpsDenominator: 1001 },
];

const CAPS = { videoEncoderPresent: false, audioEncoderPresent: false, video: [], audio: [], containers: [], combinations: [], matrix: [] } as unknown as EncodingCapabilities;

/** Stubbed encoders (R7 capability tests): what the "browser" encodes. */
function stubCaps(encodes: readonly string[]): EncodingCapabilities {
  const video = (['vp8', 'vp9', 'av1', 'h264'] as const).map((codec) => ({ codec, supported: encodes.includes(codec), reason: encodes.includes(codec) ? null : `The browser reported ${codec} as unsupported.` }));
  const audio = (['opus', 'aac'] as const).map((codec) => ({ codec, supported: encodes.includes(codec), reason: encodes.includes(codec) ? null : `The browser reported ${codec} as unsupported.` }));
  return { videoEncoderPresent: true, audioEncoderPresent: true, video, audio, ...buildCapabilityMatrix(video, audio), summarisedAt: 'test' };
}
const exportButton = () => screen.getByRole('button', { name: 'Start export' });
const choose = (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); };

function panel(over: Partial<ExportPanelProps> = {}) {
  const props: ExportPanelProps = {
    rendererReady: true,
    capabilities: CAPS,
    capabilitiesError: null,
    jobs: [],
    activeJobId: null,
    compositions: COMPS,
    activeCompositionId: 'pre',
    onEnqueue: vi.fn(),
    onCancel: vi.fn(),
    onDownload: vi.fn(),
    onClearFinished: vi.fn(),
    restoreNotice: null,
    onDismissRestoreNotice: vi.fn(),
    ...over,
  };
  const view = render(<ExportPanel {...props} />);
  return { props, view };
}

const picker = () => screen.getByLabelText('Composition') as HTMLSelectElement;
const summary = () => screen.getByTestId('export-composition-summary').textContent;

describe('export composition picker (R3.7)', () => {
  it('defaults to the composition being edited and marks it', () => {
    panel();
    expect(picker().value).toBe('pre');
    expect([...picker().options].map((o) => o.textContent)).toEqual(['Main', 'Precomp 2 (editing)']);
    expect(summary()).toBe('640×360, 600 frames at 29.97 fps (20.02 s)');
    expect(screen.getAllByRole('option').some((o) => o.textContent === '640 × 360')).toBe(true);
  });

  it('enqueues the chosen composition, and another after the user picks it', () => {
    const { props } = panel();
    choose('Format', 'still');
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'still', compositionId: 'pre' }));

    fireEvent.change(picker(), { target: { value: 'main' } });
    expect(summary()).toBe('1920×1080, 300 frames at 30 fps (10.00 s)');
    choose('Format', 'sequence');
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'sequence', compositionId: 'main' }));
  });

  it('follows the editor to another composition', () => {
    const { props, view } = panel();
    fireEvent.change(picker(), { target: { value: 'main' } });
    act(() => { view.rerender(<ExportPanel {...props} activeCompositionId="main" />); });
    act(() => { view.rerender(<ExportPanel {...props} activeCompositionId="pre" />); });
    expect(picker().value).toBe('pre');
  });

  it('falls back to the first composition when nothing is active', () => {
    const { props } = panel({ activeCompositionId: null });
    expect(picker().value).toBe('main');
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ compositionId: 'main' }));
  });
});

describe('saving a finished job (BUG-25)', () => {
  const job = (n: number) => ({
    id: `job-${String(n)}`,
    settings: { kind: n === 1 ? 'still' : 'sequence', compositionId: 'main' },
    state: 'succeeded',
    progress: { completed: n, total: n },
    createdAt: 0, startedAt: 0, finishedAt: 1, failure: null,
    artifacts: Array.from({ length: n }, (_, i) => ({ fileName: `f-${String(i)}.png`, byteLength: 10, mimeType: 'image/png' })),
    provenance: null, skippedLayers: [], elapsedMs: 1,
  }) as unknown as ExportJob;

  it('offers Save for one file and "Save N files" for a sequence, and saves the job', () => {
    const { props } = panel({ jobs: [job(1), job(12)] });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(props.onDownload).toHaveBeenLastCalledWith('job-1', 'f-0.png');
    fireEvent.click(screen.getByRole('button', { name: 'Save 12 files' }));
    expect(props.onDownload).toHaveBeenLastCalledWith('job-12', 'f-0.png');
  });
});

describe('the export dialog (R7 UX track)', () => {
  it('video: container, codec and audio come from the matrix; unavailable options are disabled and the reasons listed', () => {
    const { props } = panel({ capabilities: stubCaps(['vp8', 'vp9', 'av1', 'h264', 'opus']), compositions: [{ ...COMPS[0]!, hasAudio: true }], activeCompositionId: 'main' });
    expect((screen.getByLabelText('Format') as HTMLSelectElement).value).toBe('video');
    expect((screen.getByLabelText('Container') as HTMLSelectElement).value).toBe('webm');
    choose('Container', 'mp4');
    expect((screen.getByLabelText('Video codec') as HTMLSelectElement).value).toBe('h264');
    const aac = [...(screen.getByLabelText('Audio') as HTMLSelectElement).options].find((o) => o.value === 'aac')!;
    expect([aac.disabled, aac.textContent]).toEqual([true, 'AAC (not available)']);
    expect(screen.getByTestId('export-audio-note').textContent).toBe('AAC: The browser reported aac as unsupported.');
    choose('Audio', 'opus');
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith({
      kind: 'video', compositionId: 'main', scale: 1, range: { startFrame: 0, frameCount: 300 }, withAudio: true, container: 'mp4', videoCodec: 'h264', audioCodec: 'opus',
    });
    expect(screen.getByTestId('capability-mp4-h264').textContent).toBe('H.264 in MP4yesnoyes');
    expect(screen.getByText(/Not available in this browser \(1\)/)).toBeTruthy();
  });

  it('no video encoder at all: Video cannot be chosen, and a still is the default', () => {
    panel({ capabilities: stubCaps([]) });
    expect((screen.getByLabelText('Format') as HTMLSelectElement).value).toBe('still');
    expect([...(screen.getByLabelText('Format') as HTMLSelectElement).options].find((o) => o.value === 'video')!.disabled).toBe(true);
  });

  it('a still exports the playhead frame, or the frame typed', () => {
    const { props } = panel({ playhead: 42 });
    choose('Format', 'still');
    expect((screen.getByLabelText('Still frame') as HTMLInputElement).value).toBe('42');
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'still', stillFrame: 42, range: { startFrame: 42, frameCount: 1 } }));
    choose('Still frame', '7');
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ stillFrame: 7, range: { startFrame: 7, frameCount: 1 } }));
    choose('Still frame', '900');
    expect((exportButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('export-summary').textContent).toBe('The still frame must be a whole frame from 0 to 599.');
  });

  it('work area and custom ranges export exactly those frames', () => {
    const { props } = panel({ compositions: [{ ...COMPS[0]!, workArea: { start: 30, end: 120 } }], activeCompositionId: 'main' });
    choose('Format', 'sequence');
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ range: { startFrame: 30, frameCount: 90 } }));
    choose('Export frames', 'custom');
    expect([(screen.getByLabelText('First frame') as HTMLInputElement).value, (screen.getByLabelText('Last frame') as HTMLInputElement).value]).toEqual(['30', '119']);
    choose('First frame', '100');
    choose('Last frame', '149');
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ range: { startFrame: 100, frameCount: 50 } }));
  });

  it('a ZIP sequence offers "save to disk" only where the browser can stream, and says so otherwise', () => {
    const { props, view } = panel({ canStreamToDisk: false });
    choose('Format', 'sequence');
    choose('Packaging', 'zip');
    expect(screen.getByTestId('export-zip-memory-note').textContent).toContain('built in memory, up to 128 MiB');
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'sequence', packaging: 'zip' }));
    expect(props.onEnqueue).not.toHaveBeenLastCalledWith(expect.objectContaining({ saveToDisk: true }));
    act(() => { view.rerender(<ExportPanel {...props} canStreamToDisk />); });
    fireEvent.click(screen.getByLabelText(/Save to disk as it is written/));
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ packaging: 'zip', saveToDisk: true }));
  });

  it('separate files offer "save to a folder" only where the browser has a folder picker, and say so otherwise (R7.6)', () => {
    const { props, view } = panel({ canStreamToFolder: false });
    choose('Format', 'sequence');
    choose('Packaging', 'files');
    expect(screen.getByTestId('export-files-memory-note').textContent).toContain('kept in memory, up to 128 MiB, until you save them');
    expect(screen.queryByLabelText(/Save to a folder as they are written/)).toBeNull();
    fireEvent.click(exportButton());
    expect(props.onEnqueue).not.toHaveBeenLastCalledWith(expect.objectContaining({ saveToDisk: true }));
    act(() => { view.rerender(<ExportPanel {...props} canStreamToFolder />); });
    fireEvent.click(screen.getByLabelText(/Save to a folder as they are written/));
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'sequence', packaging: 'files', saveToDisk: true }));
    // A choice made while a picker was offered does not outlive the picker.
    act(() => { view.rerender(<ExportPanel {...props} canStreamToFolder={false} />); });
    fireEvent.click(exportButton());
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.not.objectContaining({ saveToDisk: true }));
    act(() => { view.rerender(<ExportPanel {...props} canStreamToFolder />); });
    // The ZIP checkbox is its own: a folder picker does not make a ZIP stream.
    choose('Packaging', 'zip');
    expect(screen.queryByLabelText(/Save to disk as it is written/)).toBeNull();
  });

  it('presets: built-ins apply, blocked ones say why, and the current settings save to the project', () => {
    const onSavePreset = vi.fn();
    const onDeletePreset = vi.fn();
    const presets = [{ id: 'preset-1', name: 'Mine', kind: 'sequence' as const, packaging: 'files' as const, scale: 0.5, range: 'composition' as const }];
    panel({ capabilities: stubCaps(['vp9', 'h264', 'opus']), compositions: [{ ...COMPS[0]!, hasAudio: true }], activeCompositionId: 'main', presets, onSavePreset, onDeletePreset });
    const square = [...(screen.getByLabelText('Preset') as HTMLSelectElement).options].find((o) => o.value === 'builtin-social-square')!;
    expect([square.disabled, square.textContent]).toEqual([true, 'Social square (1080 × 1080) (not available here)']);
    expect(screen.getByText(/Needs a square composition/)).toBeTruthy();
    choose('Preset', 'builtin-web-1080p');
    expect(screen.getByTestId('export-summary').textContent).toBe('MP4 video, H.264 with Opus audio, frames 0–299 (300), 1920 × 1080.');
    choose('Preset', 'preset-1');
    expect(screen.getByTestId('export-summary').textContent).toBe('PNG sequence of frames 0–299 (300), 960 × 540, as separate PNG files.');
    fireEvent.click(screen.getByRole('button', { name: 'Delete preset “Mine”' }));
    expect(onDeletePreset).toHaveBeenCalledWith('preset-1');
    fireEvent.change(screen.getByLabelText('Preset name'), { target: { value: 'Half seq' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save as preset' }));
    expect(onSavePreset).toHaveBeenCalledWith({ name: 'Half seq', kind: 'sequence', packaging: 'files', scale: 0.5, range: 'composition' });
  });

  it('queue rows say what each job makes, and a ZIP written to disk says where instead of offering Save', () => {
    const zipJob = {
      id: 'job-z', settings: { kind: 'sequence', packaging: 'zip', compositionId: 'main', startFrame: 0, frameCount: 300, format: 'png', scale: 1 }, state: 'succeeded',
      progress: { completed: 1, total: 1, fraction: 1 }, createdAt: 0, startedAt: 0, finishedAt: 1, failure: null,
      artifacts: [{ fileName: 'sequence-main-000-299.zip', byteLength: 10, mimeType: 'application/zip', digest: 'x' }], provenance: null, skippedLayers: [], elapsedMs: 1,
    } as unknown as ExportJob;
    const mp4Job = { ...zipJob, id: 'job-m', settings: { kind: 'video', format: 'mp4', videoCodec: 'h264', audioCodec: 'opus', compositionId: 'main', startFrame: 0, frameCount: 1, scale: 1 } } as unknown as ExportJob;
    panel({ jobs: [zipJob, mp4Job], savedTo: new Map([['job-z', 'master.zip']]) });
    const rows = screen.getAllByTestId('export-job-succeeded');
    expect(rows[0]!.textContent).toContain('Image sequence (PNG) — ZIP');
    expect(rows[0]!.textContent).toContain('Saved to “master.zip”');
    expect(rows[0]!.querySelector('button')).toBeNull();
    expect(rows[1]!.textContent).toContain('Video — H.264 (MP4) + Opus audio');
  });

  it('the running job is marked with aria-current, never aria-selected, which a plain row may not carry (BUG-54)', () => {
    const base = {
      settings: { kind: 'still', compositionId: 'main', startFrame: 0, frameCount: 1, format: 'png', scale: 1 },
      progress: { completed: 0, total: 1, fraction: 0 }, createdAt: 0, startedAt: 0, finishedAt: null, failure: null,
      artifacts: [], provenance: null, skippedLayers: [], elapsedMs: 0,
    };
    const running = { ...base, id: 'job-r', state: 'running' } as unknown as ExportJob;
    const queued = { ...base, id: 'job-q', state: 'queued' } as unknown as ExportJob;
    panel({ jobs: [running, queued], activeJobId: 'job-r' });
    const all = [...screen.getAllByTestId('export-job-running'), ...screen.getAllByTestId('export-job-queued')];
    for (const row of all) expect(row.hasAttribute('aria-selected')).toBe(false);
    expect(screen.getByTestId('export-job-running').getAttribute('aria-current')).toBe('true');
    expect(screen.getByTestId('export-job-queued').hasAttribute('aria-current')).toBe(false);
  });
});

describe('text buttons are sized for their text (BUG-55)', () => {
  /**
   * Every text button in the export panel used `.layerToggle`, a fixed 24 x 24 px icon box, so
   * "Save as preset", "Clear finished" and the rest spilled out of their own buttons (seen in the R7
   * screenshots: "Save as pre" cut off at the panel edge, "Clear finished" wrapped). They are the
   * shared `Button` now, with a 24 px minimum target. The geometry is checked in a real browser by
   * `e2e/ux-r7`; jsdom has no layout, so this pins the component.
   */
  it('every button with text, in the form and the queue, is a Button and none is an icon box', () => {
    const base = {
      settings: { kind: 'sequence', compositionId: 'main', startFrame: 0, frameCount: 3, format: 'png', scale: 1 },
      progress: { completed: 3, total: 3, fraction: 1 }, createdAt: 0, startedAt: 0, finishedAt: 1, failure: null,
      artifacts: [1, 2, 3].map((i) => ({ fileName: `f-${String(i)}.png`, byteLength: 1, mimeType: 'image/png' })),
      provenance: null, skippedLayers: [], elapsedMs: 1,
    };
    const done = { ...base, id: 'job-d', state: 'succeeded' } as unknown as ExportJob;
    const running = { ...base, id: 'job-r', state: 'running', artifacts: [], finishedAt: null } as unknown as ExportJob;
    panel({ jobs: [done, running], activeJobId: 'job-r', restoreNotice: 'Two exports were interrupted.' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Format', exact: true }), { target: { value: 'still' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: /Still frame/ }), { target: { value: '3' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Preset name' }), { target: { value: 'x' } });
    // The panel is a named region, so it can be reached as a landmark (and measured by `e2e/ux-r7`).
    expect(screen.getByRole('region', { name: 'Export' })).toBeTruthy();
    const names = ['Playhead', 'Save as preset', 'Dismiss', 'Clear finished', 'Save 3 files', 'Cancel'];
    for (const name of names) {
      const button = screen.getByRole('button', { name, exact: true });
      expect(button.className, name).toContain('mf-button');
      expect(button.className, name).not.toMatch(/layerToggle/);
    }
  });
});

describe('opening a finished file (R7 UX track: download/open actions)', () => {
  const done = (id: string, artifacts: { fileName: string; mimeType: string }[], kind = 'still') => ({
    id, settings: { kind, compositionId: 'main', startFrame: 0, frameCount: artifacts.length, format: 'png', scale: 1 }, state: 'succeeded',
    progress: { completed: 1, total: 1, fraction: 1 }, createdAt: 0, startedAt: 0, finishedAt: 1, failure: null,
    artifacts: artifacts.map((a) => ({ ...a, byteLength: 10, digest: 'x' })), provenance: null, skippedLayers: [], elapsedMs: 1,
  }) as unknown as ExportJob;

  it('offers Open for one image or video the browser can show, and opens that job', () => {
    const onOpen = vi.fn();
    panel({
      onOpen,
      jobs: [
        done('job-still', [{ fileName: 'still-main-0012.png', mimeType: 'image/png' }]),
        done('job-video', [{ fileName: 'video-main.mp4', mimeType: 'video/mp4' }], 'video'),
        done('job-zip', [{ fileName: 'sequence-main-0000-0009.zip', mimeType: 'application/zip' }], 'sequence'),
        done('job-files', [{ fileName: 'a.png', mimeType: 'image/png' }, { fileName: 'b.png', mimeType: 'image/png' }], 'sequence'),
      ],
    });
    const opens = screen.getAllByRole('button', { name: /^Open / });
    expect(opens.map((b) => b.getAttribute('aria-label'))).toEqual(['Open still-main-0012.png', 'Open video-main.mp4']);
    fireEvent.click(opens[1]!);
    expect(onOpen).toHaveBeenCalledWith('job-video');
  });

  it('a file written to disk, or a panel without an open handler, offers no Open', () => {
    const job = done('job-still', [{ fileName: 'still-main-0000.png', mimeType: 'image/png' }]);
    const { view, props } = panel({ jobs: [job], savedTo: new Map([['job-still', 'renders/']]), onOpen: vi.fn() });
    expect(screen.queryByRole('button', { name: /^Open / })).toBeNull();
    act(() => { view.rerender(<ExportPanel {...props} savedTo={new Map()} onOpen={undefined} />); });
    expect(screen.queryByRole('button', { name: /^Open / })).toBeNull();
  });
});
