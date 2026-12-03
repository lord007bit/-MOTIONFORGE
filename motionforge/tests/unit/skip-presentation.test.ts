/**
 * R2 UX track — one presentation of not-drawn layers for the viewport caption, the export queue and
 * the inspector (`skip-presentation.ts`).
 */
import { describe, expect, it } from 'vitest';
import { EXPORT_NOTE_ID, reportableSkips, skipLine, skipNoticeFor, skipReasonFor, skipSummary } from '../../apps/motionforge/src/features/workspace/skip-presentation.js';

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

/**
 * BUG-58: a note about a layer that **is** drawn (an environment map not loaded yet, a model's
 * missing clip, a missing font drawn in Noto Sans) was summarised as "1 layer is not drawn". The
 * evaluator now marks those entries `drawn: true`, and the caption tells the two apart.
 */
describe('notes about drawn layers are not omissions (BUG-58)', () => {
  it('a drawn layer\'s note is a note; an omission is still "not drawn"; both can appear', () => {
    const note = { layerId: 'a', reason: 'It is drawn in Noto Sans.', drawn: true as const };
    expect(skipSummary([note], nameOf)).toBe('1 note — “Title”: It is drawn in Noto Sans.');
    expect(skipSummary([note, { layerId: 'b', reason: 'r' }, { ...note, layerId: 'c' }], nameOf)).toBe('1 layer is not drawn — “Sparks”: r. 2 notes — “Title”: It is drawn in Noto Sans.; “Logo”: It is drawn in Noto Sans.');
  });

  it('the inspector says "Not drawn" only for an omission; a drawn layer\'s note reads "On this frame"', () => {
    const note = { layerId: 'a', reason: 'It is drawn in Noto Sans.', drawn: true as const };
    expect(skipNoticeFor([note], 'a')).toBe('On this frame: It is drawn in Noto Sans.');
    expect(skipNoticeFor([note, { layerId: 'a', reason: 'the 3D render failed' }], 'a')).toBe('Not drawn on this frame: the 3D render failed');
    expect(skipNoticeFor([{ layerId: 'b', reason: 'r' }], 'b')).toBe('Not drawn on this frame: r');
    expect(skipNoticeFor([note], 'b')).toBeNull();
  });
});
