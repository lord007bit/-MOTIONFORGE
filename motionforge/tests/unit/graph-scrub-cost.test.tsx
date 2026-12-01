/** @vitest-environment jsdom */
/**
 * R4 timeline-performance risk: a playhead step must not re-sample the graph's curves or
 * re-render the graph, even when the app shell above it re-renders on every step.
 *
 * The 200-layer measurement (`tests/e2e/r4-timeline-perf.spec.ts`, R4_RESULTS.md) found the graph
 * editor re-sampling all 600 curves at every visible frame on each step — the largest single cost
 * of scrubbing. The fix: curves memoised on tracks / view box / size, the editor memoised, and the
 * playhead read by two small components (`GraphPlayhead`, `PlayheadFrame`) that subscribe alone.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { useCallback } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addLayer, createProject, type ProjectDocument } from '@mf/doc';
import * as anim from '@mf/anim';
import { CoordinationProvider, createCoordinationStore, useCoordination } from '../../apps/motionforge/src/app/coordination/store.js';
import { GraphEditor } from '../../apps/motionforge/src/features/graph/GraphEditor.js';

const sampled = vi.hoisted(() => ({ calls: 0, editorRenders: 0 }));
// KeyframeControls renders exactly when the editor body does (it is not memoised and does not
// subscribe to the playhead), so counting its renders counts the editor's.
vi.mock('../../apps/motionforge/src/features/graph/KeyframeControls.js', () => ({
  KeyframeControls: () => { sampled.editorRenders += 1; return null; },
}));
vi.mock('@mf/anim', async (importOriginal) => {
  const real = await importOriginal<typeof anim>();
  return { ...real, sampleKeys: (...args: Parameters<typeof real.sampleKeys>) => { sampled.calls += 1; return real.sampleKeys(...args); } };
});

afterEach(cleanup);

const lin = (frame: number, value: number) => ({ frame, value, interpolation: 'linear' as const });

function doc(): ProjectDocument {
  const base = addLayer(createProject(), { kind: 'solid', name: 'Dot', ids: { next: () => 'L1' } } as never);
  const comp = base.compositions[0]!;
  return {
    ...base,
    compositions: [{
      ...comp,
      tracks: [
        { layerId: 'L1' as never, property: 'transform.x', keys: [lin(0, 0), lin(30, 100)] },
        { layerId: 'L1' as never, property: 'transform.y', keys: [lin(0, 0), lin(30, 50)] },
      ],
    }],
  };
}

/** Like the app shell: subscribes to the playhead (so it re-renders each step), stable callbacks. */
function Shell({ d }: { readonly d: ProjectDocument }) {
  const playhead = useCoordination((s) => s.playhead);
  const onCommand = useCallback(() => {}, []);
  return (
    <div data-playhead={playhead}>
      <GraphEditor composition={d.compositions[0]!} onCommand={onCommand} document={d} />
    </div>
  );
}

describe('graph editor during playhead steps', () => {
  it('does not re-sample curves; only the playhead line and frame text move', () => {
    const store = createCoordinationStore();
    const d = doc();
    render(<CoordinationProvider store={store}><Shell d={d} /></CoordinationProvider>);
    expect(screen.getAllByTestId('graph-curve')).toHaveLength(2);
    expect(sampled.calls, 'the first render samples the curves').toBeGreaterThan(0);
    sampled.calls = 0;
    sampled.editorRenders = 0;
    const xBefore = document.querySelector('[data-testid="graph-svg"] polygon')!.getAttribute('points');
    for (let f = 1; f <= 10; f += 1) act(() => { store.dispatch({ type: 'setPlayhead', frame: f, max: 299 }); });

    expect(sampled.calls, 'no curve sampling on a playhead step').toBe(0);
    expect(screen.getByTestId('graph-editor').textContent).toContain('frame 10');
    expect(document.querySelector('[data-testid="graph-svg"] polygon')!.getAttribute('points'), 'the playhead head moved').not.toBe(xBefore);
    expect(sampled.editorRenders, 'the editor body did not re-render while the shell did').toBe(0);
    expect(document.querySelector('[data-playhead]')!.getAttribute('data-playhead'), 'the shell did re-render').toBe('10');
  });

  it('an editor re-render that does not change the tracks, view box or size does not re-sample', () => {
    const store = createCoordinationStore();
    const d = doc();
    const onCommand = () => {};
    const view = (onNotice: (m: string) => void) => (
      <CoordinationProvider store={store}>
        <GraphEditor composition={d.compositions[0]!} onCommand={onCommand} onNotice={onNotice} document={d} />
      </CoordinationProvider>
    );
    const { rerender } = render(view(() => {}));
    sampled.calls = 0;
    sampled.editorRenders = 0;
    rerender(view(() => {}));
    expect(sampled.editorRenders, 'a new callback identity does re-render the editor').toBe(1);
    expect(sampled.calls, 'but the curves come from the memo').toBe(0);
  });
});
