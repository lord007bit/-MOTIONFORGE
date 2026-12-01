/** @vitest-environment jsdom */
/**
 * R3.7: the export panel picks the composition. It defaults to the one being edited, follows the
 * editor when that changes, describes the chosen composition (not the project), and every job it
 * enqueues names the composition — the e2e J2 export uses the first composition, which is also the
 * fallback, so this is the test that would notice the id going missing.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EncodingCapabilities, ExportJob } from '@mf/export';
import { ExportPanel, type ExportCompositionOption, type ExportPanelProps } from '../../apps/motionforge/src/features/workspace/ExportPanel.js';

afterEach(cleanup);

const COMPS: ExportCompositionOption[] = [
  { id: 'main', name: 'Main', width: 1920, height: 1080, frames: 300, fpsNumerator: 30, fpsDenominator: 1 },
  { id: 'pre', name: 'Precomp 2', width: 640, height: 360, frames: 600, fpsNumerator: 30000, fpsDenominator: 1001 },
];

const CAPS = { videoEncoderPresent: false, audioEncoderPresent: false, video: [], audio: [], containers: [], combinations: [] } as unknown as EncodingCapabilities;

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
    fireEvent.click(screen.getByRole('button', { name: 'Still (PNG)' }));
    expect(props.onEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'still', compositionId: 'pre' }));

    fireEvent.change(picker(), { target: { value: 'main' } });
    expect(summary()).toBe('1920×1080, 300 frames at 30 fps (10.00 s)');
    fireEvent.click(screen.getByRole('button', { name: 'Image sequence' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Still (PNG)' }));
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
