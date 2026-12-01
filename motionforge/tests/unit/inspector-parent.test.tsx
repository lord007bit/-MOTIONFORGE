/** @vitest-environment jsdom */
/** R3.4 — the Inspector's Parent control. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { addLayer, createProject } from '@mf/doc';
import { InspectorPanel } from '../../apps/motionforge/src/features/workspace/InspectorPanel.js';

afterEach(cleanup);

function setup(parent: Parameters<typeof InspectorPanel>[0]['parent']) {
  const ids = sequentialIdSource(100);
  const doc = addLayer(createProject({ ids: sequentialIdSource() }), { ids, name: 'A', kind: 'solid' });
  const comp = doc.compositions[0]!;
  render(<InspectorPanel project={doc} composition={comp} selectedLayerId={comp.layers[0]!.id as string} parent={parent} chrome="bare" />);
}

describe('Inspector Parent control', () => {
  it('lists None plus the offered groups, indented by depth, and reports the choice', () => {
    const onChange = vi.fn();
    setup({ value: null, options: [{ id: 'g1', name: 'Outer', depth: 0 }, { id: 'g2', name: 'Inner', depth: 1 }], blockedReason: null, onChange });
    const select = screen.getByLabelText('Parent') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['None', 'Outer', '\u2003Inner']);
    expect(select.value).toBe('');
    fireEvent.change(select, { target: { value: 'g2' } });
    expect(onChange).toHaveBeenLastCalledWith('g2');
  });

  it('choosing None reports null', () => {
    const onChange = vi.fn();
    setup({ value: 'g1', options: [{ id: 'g1', name: 'Outer', depth: 0 }], blockedReason: null, onChange });
    fireEvent.change(screen.getByLabelText('Parent'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('is disabled with the reason shown and linked when the layer cannot be reparented', () => {
    setup({ value: null, options: [], blockedReason: 'The layer is locked. Unlock it to change its parent.', onChange: () => {} });
    const select = screen.getByLabelText('Parent') as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    const why = document.getElementById(select.getAttribute('aria-describedby')!);
    expect(why?.textContent).toContain('locked');
  });

  it('is absent when the host does not offer parenting', () => {
    setup(undefined);
    expect(screen.queryByLabelText('Parent')).toBeNull();
  });
});

describe('Inspector layer fields (R3 UX track)', () => {
  function withExtras(extras: Parameters<typeof InspectorPanel>[0]['layerExtras']) {
    const ids = sequentialIdSource(100);
    const doc = addLayer(createProject({ ids: sequentialIdSource() }), { ids, name: 'A', kind: 'solid' });
    const comp = doc.compositions[0]!;
    render(<InspectorPanel project={doc} composition={comp} selectedLayerId={comp.layers[0]!.id as string} layerExtras={extras} chrome="bare" />);
  }
  const type = (name: string, value: string) => {
    const input = screen.getByRole('spinbutton', { name });
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  };

  it('edits a solid’s size (one axis at a time, carrying the other) and colour, and the anchor', () => {
    const onSize = vi.fn();
    const onColour = vi.fn();
    const onAnchor = vi.fn();
    withExtras({ anchor: { x: 0, y: 0, onChange: onAnchor }, solid: { width: 100, height: 50, hex: '#336699', onSize, onColour } });
    type('Size X', '320');
    expect(onSize).toHaveBeenLastCalledWith(320, 50);
    type('Size Y', '180');
    expect(onSize).toHaveBeenLastCalledWith(100, 180);
    type('Anchor Y', '25');
    expect(onAnchor).toHaveBeenLastCalledWith(0, 25);
    const hex = screen.getByLabelText('Colour');
    fireEvent.change(hex, { target: { value: '#ff0000' } });
    fireEvent.keyDown(hex, { key: 'Enter' });
    expect(onColour).toHaveBeenCalledWith('#ff0000');
  });

  it('offers a way into a precomp, and no solid fields for other kinds', () => {
    const onOpen = vi.fn();
    withExtras({ anchor: { x: 0, y: 0, onChange: () => {} }, compositionRef: { name: 'Precomp 2', onOpen } });
    fireEvent.click(screen.getByRole('button', { name: 'Open “Precomp 2”' }));
    expect(onOpen).toHaveBeenCalled();
    expect(screen.queryByRole('spinbutton', { name: 'Size X' })).toBeNull();
  });

  it('puts a Composition settings button on the Composition section when the host offers it', () => {
    const onSettings = vi.fn();
    const doc = createProject({ ids: sequentialIdSource() });
    render(<InspectorPanel project={doc} composition={doc.compositions[0]!} onCompositionSettings={onSettings} chrome="bare" />);
    fireEvent.click(screen.getByRole('button', { name: 'Composition settings' }));
    expect(onSettings).toHaveBeenCalled();
  });
});
