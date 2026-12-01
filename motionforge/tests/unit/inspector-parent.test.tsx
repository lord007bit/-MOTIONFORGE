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
