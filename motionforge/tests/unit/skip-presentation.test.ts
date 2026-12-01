/**
 * R2 UX track — one presentation of not-drawn layers for the viewport caption, the export queue and
 * the inspector (`skip-presentation.ts`).
 */
import { describe, expect, it } from 'vitest';
import { EXPORT_NOTE_ID, reportableSkips, skipLine, skipReasonFor, skipSummary } from '../../apps/motionforge/src/features/workspace/skip-presentation.js';

const names: Record<string, string> = { a: 'Title', b: 'Sparks', c: 'Logo', d: 'Backdrop' };
const nameOf = (id: string) => names[id];

describe('skip presentation', () => {
  it('never reports an empty reason (particle emitter before its start frame)', () => {
    expect(skipSummary([{ layerId: 'b', reason: '' }], nameOf)).toBeNull();
    expect(reportableSkips([{ layerId: 'b', reason: '  ' }, { layerId: 'a', reason: 'x' }])).toEqual([{ layerId: 'a', reason: 'x' }]);
  });

  it('names layers the way the Layers panel does, not by id', () => {
    expect(skipSummary([{ layerId: 'a', reason: 'The font could not be loaded.' }], nameOf)).toBe('1 layer is not drawn — “Title”: The font could not be loaded.');
  });

  it('leaves export-level notes and unknown layers unprefixed', () => {
    expect(skipLine({ layerId: EXPORT_NOTE_ID, reason: 'Audio was dropped.' }, nameOf)).toBe('Audio was dropped.');
    expect(skipLine({ layerId: 'zz', reason: 'r' }, nameOf)).toBe('r');
  });

  it('caps the caption and counts the rest', () => {
    const skips = ['a', 'b', 'c', 'd'].map((layerId) => ({ layerId, reason: 'r' }));
    expect(skipSummary(skips, nameOf)).toBe('4 layers are not drawn — “Title”: r; “Sparks”: r; “Logo”: r; and 1 more');
  });

  it('finds the selected layer’s reason for the inspector', () => {
    const skips = [{ layerId: 'a', reason: 'missing' }, { layerId: 'b', reason: '' }];
    expect(skipReasonFor(skips, 'a')).toBe('missing');
    expect(skipReasonFor(skips, 'b')).toBeNull();
    expect(skipReasonFor(skips, null)).toBeNull();
  });
});
