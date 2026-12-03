/** @vitest-environment jsdom */
/**
 * R5.1 / R5.5: graph parameter keyframing from the node inspector.
 *
 * Two halves: the document edits behind the stopwatch (`graphParamCommands`), checked against the
 * evaluator's own sampling so "what the inspector shows" and "what renders" cannot drift; and the
 * inspector contract — stopwatch toggles, an edit to an animated parameter keys it at the playhead
 * rather than changing the authored value, and the field shows the animated value.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NodeGraph, ProjectDocument } from '@mf/doc';
import { graphParamPath } from '@mf/graph';
import { NodeGraphEditor, type GraphParamAnimation } from '../../apps/motionforge/src/features/graph/NodeGraphEditor.js';
import {
  graphParamValueAt,
  hasGraphParamKeyAt,
  isGraphParamAnimated,
  removeGraphParamKey,
  setGraphParamKey,
  toggleGraphParamAnimation,
} from '../../apps/motionforge/src/commands/graphParamCommands.js';
import { evaluateFrame } from '@mf/eval';
import { createGraphFrameCache, createGraphFrameRenderer, createGraphGeometryRenderer } from '../../apps/motionforge/src/renderer/graph-pixels.js';
import { withGraphOutputView } from '../../apps/motionforge/src/features/graph/document-graphs.js';
import { graphNode, projectWithGraph, solidGraph } from '../support/graph-docs.js';

afterEach(cleanup);

function fixture(): { doc: ProjectDocument; graph: NodeGraph; layerId: string } {
  const graph = solidGraph([0.2, 0.4, 0.6, 1]);
  const doc = projectWithGraph(graph);
  return { doc, graph, layerId: doc.compositions[0]!.layers[0]!.id as string };
}

describe('graphParamCommands (R5.1)', () => {
  it('the stopwatch keys a number parameter on the host layer at graph.<node>.<param>', () => {
    const { doc, graph, layerId } = fixture();
    expect(isGraphParamAnimated(doc, graph, layerId, 'src', 'opacity')).toBe(false);
    const next = toggleGraphParamAnimation(doc, graph, layerId, 'src', 'opacity', 5, 0.75);
    const track = next.compositions[0]!.tracks.find((t) => t.property === graphParamPath('src', 'opacity'));
    expect(track?.layerId).toBe(layerId);
    expect(track?.keys.map((k) => [k.frame, k.value])).toEqual([[5, 0.75]]);
    expect(isGraphParamAnimated(next, graph, layerId, 'src', 'opacity')).toBe(true);
    expect(hasGraphParamKeyAt(next, graph, layerId, 'src', 'opacity', 5)).toBe(true);
    expect(hasGraphParamKeyAt(next, graph, layerId, 'src', 'opacity', 6)).toBe(false);
    // The authored value is untouched: removing the animation brings it back.
    expect(next.graphs).toBe(doc.graphs);
    const cleared = toggleGraphParamAnimation(next, graph, layerId, 'src', 'opacity', 9, 0);
    expect(cleared.compositions[0]!.tracks.some((t) => t.property === graphParamPath('src', 'opacity'))).toBe(false);
  });

  it('keys interpolate, replace in place, and the last removal ends the animation', () => {
    const { doc, graph, layerId } = fixture();
    let d = setGraphParamKey(doc, graph, layerId, 'src', 'opacity', 0, 0);
    d = setGraphParamKey(d, graph, layerId, 'src', 'opacity', 10, 1);
    expect(graphParamValueAt(d, graph, layerId, 'src', 'opacity', 5)).toBeCloseTo(0.5, 9);
    d = setGraphParamKey(d, graph, layerId, 'src', 'opacity', 10, 0.5);
    const keys = d.compositions[0]!.tracks.find((t) => t.property === graphParamPath('src', 'opacity'))!.keys;
    expect(keys.map((k) => [k.frame, k.value])).toEqual([[0, 0], [10, 0.5]]);
    // Re-setting the same value is not an edit (no undo entry).
    expect(setGraphParamKey(d, graph, layerId, 'src', 'opacity', 10, 0.5)).toBe(d);
    d = removeGraphParamKey(d, graph, layerId, 'src', 'opacity', 0);
    expect(isGraphParamAnimated(d, graph, layerId, 'src', 'opacity')).toBe(true);
    d = removeGraphParamKey(d, graph, layerId, 'src', 'opacity', 10);
    expect(isGraphParamAnimated(d, graph, layerId, 'src', 'opacity')).toBe(false);
    expect(d.compositions[0]!.tracks.some((t) => t.property === graphParamPath('src', 'opacity'))).toBe(false);
  });

  it('colour parameters key a typed colour track holding linear values', () => {
    const { doc, graph, layerId } = fixture();
    let d = setGraphParamKey(doc, graph, layerId, 'src', 'color', 0, [0, 0, 0, 1]);
    d = setGraphParamKey(d, graph, layerId, 'src', 'color', 10, [1, 0.5, 0.25, 1]);
    const typed = d.compositions[0]!.typedTracks!.find((t) => t.property === graphParamPath('src', 'color'))!;
    expect(typed.valueType).toBe('color');
    expect(typed.keys.map((k) => k.value)).toEqual([[0, 0, 0, 1], [1, 0.5, 0.25, 1]]);
    const mid = graphParamValueAt(d, graph, layerId, 'src', 'color', 5) as readonly number[];
    // Linear interpolation of linear values — the evaluator samples graph colours the same way.
    expect(mid[0]).toBeCloseTo(0.5, 6);
    expect(mid[1]).toBeCloseTo(0.25, 6);
    expect(mid[2]).toBeCloseTo(0.125, 6);
    // Removing the last typed track drops the (optional) typedTracks list.
    d = toggleGraphParamAnimation(d, graph, layerId, 'src', 'color', 0, [0, 0, 0, 1]);
    expect(d.compositions[0]!.typedTracks).toBeUndefined();
  });

  it('rejects edits that cannot be keyed: unknown params, non-animatable types, wrong values, other layers', () => {
    const { doc, graph, layerId } = fixture();
    expect(setGraphParamKey(doc, graph, layerId, 'src', 'nope', 0, 1)).toBe(doc);
    expect(setGraphParamKey(doc, graph, layerId, 'missing', 'opacity', 0, 1)).toBe(doc);
    expect(setGraphParamKey(doc, graph, layerId, 'src', 'opacity', 0, Number.NaN)).toBe(doc);
    expect(setGraphParamKey(doc, graph, layerId, 'src', 'opacity', 1.5, 1)).toBe(doc);
    expect(setGraphParamKey(doc, graph, layerId, 'src', 'color', 0, 1)).toBe(doc);
    expect(setGraphParamKey(doc, graph, layerId, 'src', 'opacity', 0, [1, 1, 1, 1])).toBe(doc);
    expect(setGraphParamKey(doc, graph, 'not-a-layer', 'src', 'opacity', 0, 1)).toBe(doc);
    // A graph the layer does not host: keys there would animate nothing.
    expect(setGraphParamKey(doc, { ...graph, id: 'graph-2' } as NodeGraph, layerId, 'src', 'opacity', 0, 1)).toBe(doc);
  });
});

function animationFor(over: Partial<GraphParamAnimation> = {}): GraphParamAnimation {
  return {
    frame: 12,
    hostName: 'Graph host',
    isAnimated: () => false,
    hasKeyAt: () => false,
    valueAt: () => null,
    onToggle: vi.fn(),
    onKey: vi.fn(),
    ...over,
  };
}

function openSolidNode(animation: GraphParamAnimation | undefined, onEdit = vi.fn()) {
  render(<NodeGraphEditor graph={solidGraph([0.2, 0.4, 0.6, 1])} onEdit={onEdit} animation={animation} />);
  // Keyboard path into the canvas: Tab selects the first node (the solid source).
  fireEvent.keyDown(screen.getByRole('application'), { key: 'Tab' });
  return onEdit;
}

describe('node inspector keyframing (R5.1 UI)', () => {
  it('offers a stopwatch for number and colour parameters, keyed at the playhead with the shown value', () => {
    const animation = animationFor();
    openSolidNode(animation);
    expect(screen.getByTestId('graph-param-animation-hint').textContent).toContain('frame 12');
    const opacity = screen.getByRole('button', { name: 'Animate Opacity' });
    expect(opacity.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(opacity);
    expect(animation.onToggle).toHaveBeenCalledWith('src', 'opacity', 1);
    fireEvent.click(screen.getByRole('button', { name: 'Animate Colour' }));
    expect(animation.onToggle).toHaveBeenCalledWith('src', 'color', [0.2, 0.4, 0.6, 1]);
  });

  it('an animated parameter shows its value at the playhead and an edit keys it instead of changing the authored value', () => {
    const animation = animationFor({
      isAnimated: (_n, p) => p === 'opacity',
      hasKeyAt: () => false,
      valueAt: (_n, p) => (p === 'opacity' ? 0.25 : null),
    });
    const onEdit = openSolidNode(animation);
    const input = document.getElementById('param-opacity') as HTMLInputElement;
    expect(input.value).toBe('0.25');
    const stop = screen.getByRole('button', { name: 'Stop animating Opacity' });
    expect(stop.getAttribute('aria-pressed')).toBe('true');
    expect(stop.textContent).toBe('◇');
    fireEvent.change(input, { target: { value: '0.5' } });
    fireEvent.blur(input); // the shared field commits on blur or Enter (R8.1)
    expect(animation.onKey).toHaveBeenCalledWith('src', 'opacity', 0.5);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('shows the animated value clamped to the parameter range, as the node receives it', () => {
    openSolidNode(animationFor({ isAnimated: () => true, hasKeyAt: () => true, valueAt: (_n, p) => (p === 'opacity' ? 3 : null) }));
    expect((document.getElementById('param-opacity') as HTMLInputElement).value).toBe('1');
    expect(screen.getByRole('button', { name: 'Stop animating Opacity' }).textContent).toBe('◆');
  });

  it('without a host layer the inspector edits authored values only', () => {
    const onEdit = openSolidNode(undefined);
    expect(screen.queryByRole('button', { name: /Animate/ })).toBeNull();
    expect(screen.queryByTestId('graph-param-animation-hint')).toBeNull();
    const input = document.getElementById('param-opacity') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '0.5' } });
    fireEvent.blur(input);
    expect(onEdit).toHaveBeenCalled();
  });

  it('a value typed key by key is one edit, made on Enter, not one per keystroke (R8.1, BUG-67)', () => {
    const onEdit = openSolidNode(undefined);
    const input = document.getElementById('param-opacity') as HTMLInputElement;
    for (const typed of ['0', '0.', '0.4', '0.45']) fireEvent.change(input, { target: { value: typed } });
    expect(onEdit, 'nothing is written while typing').not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('Escape abandons a typed value', () => {
    const onEdit = openSolidNode(undefined);
    const input = document.getElementById('param-opacity') as HTMLInputElement;
    const before = input.value;
    fireEvent.change(input, { target: { value: '0.3' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe(before);
    fireEvent.blur(input);
    expect(onEdit).not.toHaveBeenCalled();
  });
});

describe('graph layers on the canvas: hit-test geometry (R5.1)', () => {
  it('the viewport evaluation keeps a working graph layer as a full-frame node, without executing it', () => {
    const { doc, layerId } = fixture();
    // Before: no graph pixels in the viewport's evaluation, so the layer was skipped — not clickable.
    const without = evaluateFrame(doc, 0, {});
    expect(without.ok && without.frame.nodes.some((n) => n.id === layerId)).toBe(false);
    const result = evaluateFrame(doc, 0, { graphFrame: createGraphGeometryRenderer(doc) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const node = result.frame.nodes.find((n) => n.id === layerId) as { kind: string; rect: { width: number; height: number } } | undefined;
    expect(node?.kind).toBe('image');
    const settings = doc.compositions[0]!.settings;
    expect(node?.rect).toEqual({ x: 0, y: 0, width: settings.width, height: settings.height });
  });

  it('a graph that cannot render is skipped by both, for the same reason', () => {
    const broken = { ...solidGraph(), nodes: [graphNode('src', 'source.solid'), graphNode('out', 'output.result')], connections: [] } as unknown as NodeGraph;
    const doc = projectWithGraph(broken);
    const geometry = evaluateFrame(doc, 0, { graphFrame: createGraphGeometryRenderer(doc) });
    const pixels = evaluateFrame(doc, 0, { graphFrame: createGraphFrameRenderer(doc, createGraphFrameCache()) });
    expect(geometry.ok && pixels.ok).toBe(true);
    if (!geometry.ok || !pixels.ok) return;
    expect(geometry.frame.nodes).toHaveLength(0);
    expect(geometry.skipped.map((s) => s.reason)).toEqual(pixels.skipped.map((s) => s.reason));
    expect(geometry.skipped).toHaveLength(1);
  });
});

describe('View on canvas (R5.5)', () => {
  const twoStage = (): NodeGraph => ({
    ...solidGraph([1, 0, 0, 1]),
    nodes: [graphNode('src', 'source.solid', { color: [1, 0, 0, 1] }), graphNode('thr', 'filter.threshold'), graphNode('out', 'output.result')],
    connections: [
      { id: 'c1', from: { node: 'src', port: 'out' }, to: { node: 'thr', port: 'in' } },
      { id: 'c2', from: { node: 'thr', port: 'out' }, to: { node: 'out', port: 'in' } },
    ],
  } as unknown as NodeGraph);

  it('the preview document retargets only that graph, and is the same object when there is nothing to view', () => {
    const doc = projectWithGraph(twoStage());
    const viewed = withGraphOutputView(doc, { graphId: 'graph-1', nodeId: 'src' })!;
    expect(viewed.graphs![0]!.outputNodeId).toBe('src');
    expect(doc.graphs![0]!.outputNodeId).toBe('out');
    expect(viewed.compositions).toBe(doc.compositions);
    expect(withGraphOutputView(doc, null)).toBe(doc);
    expect(withGraphOutputView(doc, { graphId: 'graph-1', nodeId: 'gone' })).toBe(doc);
    expect(withGraphOutputView(doc, { graphId: 'nope', nodeId: 'src' })).toBe(doc);
    expect(withGraphOutputView(doc, { graphId: 'graph-1', nodeId: 'out' })).toBe(doc);
    expect(withGraphOutputView(null, { graphId: 'graph-1', nodeId: 'src' })).toBeNull();
  });

  it('the viewed node is what the preview renders', () => {
    const doc = projectWithGraph(twoStage());
    const layerId = doc.compositions[0]!.layers[0]!.id as string;
    const render = (d: ProjectDocument) => {
      const r = evaluateFrame(d, 0, { graphFrame: createGraphFrameRenderer(d, createGraphFrameCache()) });
      if (!r.ok) throw new Error('evaluation failed');
      return (r.frame.nodes.find((n) => n.id === layerId) as { revision?: string } | undefined)?.revision;
    };
    const normal = render(doc);
    const viewed = render(withGraphOutputView(doc, { graphId: 'graph-1', nodeId: 'src' })!);
    expect(normal).toBeDefined();
    expect(viewed).toBeDefined();
    expect(viewed).not.toBe(normal);
  });

  it('the inspector offers the toggle for image-producing nodes and reports the pressed state', () => {
    const onChange = vi.fn();
    const { rerender } = render(<NodeGraphEditor graph={solidGraph()} onEdit={vi.fn()} canvasView={{ nodeId: null, onChange }} />);
    fireEvent.keyDown(screen.getByRole('application'), { key: 'Tab' });
    const toggle = screen.getByTestId('graph-view-on-canvas');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith('src');
    rerender(<NodeGraphEditor graph={solidGraph()} onEdit={vi.fn()} canvasView={{ nodeId: 'src', onChange }} />);
    expect(screen.getByTestId('graph-view-on-canvas').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('status').textContent).toContain('Saving and export are unchanged');
    fireEvent.click(screen.getByTestId('graph-view-on-canvas'));
    expect(onChange).toHaveBeenLastCalledWith(null);
    // The output node produces no image of its own: no toggle there.
    fireEvent.keyDown(screen.getByRole('application'), { key: 'Tab' });
    expect(screen.queryByTestId('graph-view-on-canvas')).toBeNull();
  });
});
