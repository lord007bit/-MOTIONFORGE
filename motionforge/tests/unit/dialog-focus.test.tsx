/** @vitest-environment jsdom */
/**
 * BUG-49: the modal `Dialog` moved focus back to its first control whenever its parent re-rendered.
 * Its focus effect depended on `onClose`, and every caller passes an inline arrow, so each App render
 * (render status, a decode finishing, autosave) re-ran the effect. That restored focus to the opener
 * and then focused the first field again. A user typing in a later field (Height in composition
 * settings) had their keystrokes land in the first one (Width): the e2e journey saw "320180".
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from '@mf/ui';

afterEach(cleanup);

function Harness({ onClose, tick }: { onClose: () => void; tick: number }) {
  return (
    <Dialog open title={`Settings ${String(tick)}`} onClose={() => { onClose(); }}>
      <label>First <input aria-label="First" /></label>
      <label>Second <input aria-label="Second" /></label>
    </Dialog>
  );
}

describe('Dialog focus [BUG-49]', () => {
  it('moves focus into the dialog on open', () => {
    render(<Harness onClose={vi.fn()} tick={0} />);
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  });

  it('keeps focus where the user put it when the parent re-renders with a new onClose', () => {
    const onClose = vi.fn();
    const { rerender } = render(<Harness onClose={onClose} tick={0} />);
    const second = screen.getByLabelText('Second');
    act(() => { second.focus(); });
    for (let tick = 1; tick <= 3; tick += 1) rerender(<Harness onClose={onClose} tick={tick} />);
    expect(document.activeElement).toBe(second);
  });

  it('still calls the latest onClose on Escape after re-renders', () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender } = render(<Harness onClose={first} tick={0} />);
    rerender(<Harness onClose={latest} tick={1} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(latest).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('restores focus to the opener when it closes', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const { rerender } = render(<Harness onClose={vi.fn()} tick={0} />);
    expect(document.activeElement).not.toBe(opener);
    rerender(<Dialog open={false} title="x" onClose={vi.fn()}>{null}</Dialog>);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
