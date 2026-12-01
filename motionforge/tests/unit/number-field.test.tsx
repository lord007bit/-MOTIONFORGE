/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { NumberField } from '@mf/ui';

/**
 * The commit contract, tested because it is what makes undo behave.
 *
 * A number field that commits per keystroke turns typing `0.25` into three undo entries, and
 * the second undo leaves the document at a value the user never chose. The tests below pin the
 * rule down: **one completed interaction, one commit**.
 */

function setup(overrides: Partial<Parameters<typeof NumberField>[0]> = {}) {
  const onCommit = vi.fn();
  const onScrub = vi.fn();
  const props = {
    label: 'Position X',
    value: 10,
    onCommit,
    onScrub,
    testId: 'px',
    ...overrides,
  };
  render(<NumberField {...props} />);
  return { onCommit, onScrub };
}

describe('NumberField — commit semantics', () => {
  it('commits once on blur after typing, not on every keystroke', () => {
    const { onCommit } = setup();
    const input = screen.getByTestId('px');

    // Typing "0.25" must not write 0, then 0.2, then 0.25.
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.change(input, { target: { value: '0.' } });
    fireEvent.change(input, { target: { value: '0.2' } });
    fireEvent.change(input, { target: { value: '0.25' } });
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(0.25);
  });

  it('commits the exact typed value on Enter and does not commit again on the blur that follows', () => {
    const { onCommit } = setup();
    const input = screen.getByTestId('px');
    input.focus(); // Native blur fires synchronously inside the Enter handler.
    fireEvent.change(input, { target: { value: '42' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(42);

    // Enter blurs the field; the blur handler must not produce a second commit.
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('does not commit when the typed value is unchanged', () => {
    const { onCommit } = setup();
    const input = screen.getByTestId('px');
    fireEvent.change(input, { target: { value: '10' } });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('discards a cancelled edit on Escape without committing', () => {
    const { onCommit } = setup();
    const input = screen.getByTestId('px');
    fireEvent.change(input, { target: { value: '999' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('ignores unparseable input rather than writing NaN into the document', () => {
    const { onCommit } = setup();
    const input = screen.getByTestId('px');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('clamps to the declared range on commit', () => {
    const { onCommit } = setup({ min: 0, max: 100 });
    const input = screen.getByTestId('px');
    fireEvent.change(input, { target: { value: '5000' } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith(100);
  });
});

describe('NumberField — keyboard stepping', () => {
  it('steps by `step` on arrow keys, committing each press', () => {
    const { onCommit } = setup({ step: 1 });
    const input = screen.getByTestId('px');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(onCommit).toHaveBeenLastCalledWith(11);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(onCommit).toHaveBeenLastCalledWith(9);
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it('steps by step × coarseMultiplier with Shift', () => {
    const { onCommit } = setup({ step: 1, coarseMultiplier: 10 });
    const input = screen.getByTestId('px');
    fireEvent.keyDown(input, { key: 'ArrowUp', shiftKey: true });
    expect(onCommit).toHaveBeenLastCalledWith(20);
  });

  it('respects sub-unit steps for properties that need them', () => {
    const { onCommit } = setup({ step: 0.05, value: 1 });
    const input = screen.getByTestId('px');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(onCommit).toHaveBeenLastCalledWith(1.05);
  });

  it('does not step past the maximum', () => {
    const { onCommit } = setup({ value: 100, max: 100, step: 1 });
    const input = screen.getByTestId('px');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    // Clamped to the current value, so there is nothing to commit.
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('NumberField — accessibility', () => {
  it('exposes the correct spinbutton role and value range', () => {
    setup({ value: 25, min: 0, max: 50 });
    const input = screen.getByRole('spinbutton', { name: 'Position X' });
    expect(input.getAttribute('aria-valuenow')).toBe('25');
    expect(input.getAttribute('aria-valuemin')).toBe('0');
    expect(input.getAttribute('aria-valuemax')).toBe('50');
  });

  it('labels the scrub handle and makes it focusable for keyboard users', () => {
    setup();
    // Not queryable by accessible name directly without jest-dom, so assert both halves:
    // the handle is a labelled label bound to the input, and it is in the tab order.
    const handle = screen.getByTestId('px-scrub');
    expect(handle.tagName).toBe('LABEL');
    expect(handle.textContent).toBe('Position X');
    expect(handle.getAttribute('tabindex')).toBe('0');
  });

  it('does not enter the tab order when disabled', () => {
    setup({ disabled: true });
    expect(screen.getByTestId('px-scrub').getAttribute('tabindex')).toBe('-1');
    expect((screen.getByTestId('px') as HTMLInputElement).disabled).toBe(true);
  });
});

describe('NumberField — display formatting', () => {
  it('trims trailing zeros so a whole number does not read as measured', () => {
    setup({ value: 50, precision: 2 });
    expect((screen.getByTestId('px') as HTMLInputElement).value).toBe('50');
  });

  it('keeps meaningful decimals', () => {
    setup({ value: 2.5, precision: 2 });
    expect((screen.getByTestId('px') as HTMLInputElement).value).toBe('2.5');
  });

  it('keeps a trailing zero that carries precision', () => {
    setup({ value: 2.05, precision: 2 });
    expect((screen.getByTestId('px') as HTMLInputElement).value).toBe('2.05');
  });
});

describe('NumberField ariaLabel (R4)', () => {
  it('names the input by ariaLabel while the visible label stays short', () => {
    render(<NumberField label="Position X" ariaLabel="Transform Position X" value={1} onCommit={() => {}} />);
    expect(screen.getByRole('spinbutton', { name: 'Transform Position X' })).toBeTruthy();
    expect(screen.getByText('Position X').className).toContain('mf-number-label');
  });
});
