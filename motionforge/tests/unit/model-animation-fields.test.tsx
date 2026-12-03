/** @vitest-environment jsdom */
/**
 * R8.8 UI: the model inspector's Animation fields (clip, speed, start frame, loop) and the command
 * behind them. Every control is a native form control, so the keyboard reaches all of it.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProject, type ModelAnimation, type ProjectDocument } from '@mf/doc';
import { ModelAnimationFields } from '../../apps/motionforge/src/features/viewport3d/ModelAnimationFields.js';
import { setModelAnimation } from '../../apps/motionforge/src/commands/scene3dCommands.js';

afterEach(cleanup);

const CLIPS = [{ name: 'Bend', duration: 2 }, { name: 'Wave', duration: 1 }];

function fields(props: Partial<Parameters<typeof ModelAnimationFields>[0]> = {}) {
  const onChange = vi.fn();
  render(<ModelAnimationFields clips={CLIPS} loaded animation={null} onChange={onChange} {...props} />);
  return onChange;
}

describe('ModelAnimationFields', () => {
  it('lists the model\'s clips with their lengths; choosing one plays it from frame 0, looping, at speed 1', () => {
    const onChange = fields();
    const select = screen.getByLabelText('Animation clip') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['None (at rest)', 'Bend (2.00 s)', 'Wave (1.00 s)']);
    expect(select.value).toBe('');
    expect(screen.queryByLabelText('Speed')).toBeNull(); // nothing to tune at rest
    fireEvent.change(select, { target: { value: '1' } });
    expect(onChange).toHaveBeenLastCalledWith({ clip: 1, speed: 1, offsetFrames: 0, loop: true });
  });

  it('speed, start frame and loop edit the chosen clip; None returns the model to rest', () => {
    const animation: ModelAnimation = { clip: 0, speed: 1, offsetFrames: 0, loop: true };
    const onChange = fields({ animation });
    const commit = (label: string, value: string): void => {
      const input = screen.getByLabelText(label);
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: 'Enter' });
    };
    commit('Speed', '0.5');
    expect(onChange).toHaveBeenLastCalledWith({ ...animation, speed: 0.5 });
    commit('Start at frame', '12');
    expect(onChange).toHaveBeenLastCalledWith({ ...animation, offsetFrames: 12 });
    fireEvent.click(screen.getByLabelText('Loop'));
    expect(onChange).toHaveBeenLastCalledWith({ ...animation, loop: false });
    // A half-typed number is not a value: nothing is sent, and the field returns to the document's.
    onChange.mockClear();
    commit('Speed', '');
    expect(onChange).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Speed') as HTMLInputElement).value).toBe('1');
    fireEvent.change(screen.getByLabelText('Animation clip'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('says so when the model has no clips, has not loaded, or lacks the chosen clip', () => {
    fields({ clips: [] });
    expect(screen.getByTestId('model-animation-note').textContent).toBe('This model has no animation.');
    expect(screen.queryByLabelText('Animation clip')).toBeNull();
    cleanup();
    fields({ clips: [], loaded: false, animation: { clip: 1, speed: 1, offsetFrames: 0, loop: true } });
    expect(screen.getByTestId('model-animation-note').textContent).toBe('The model’s clips are listed once it has loaded; clip 2 is chosen.');
    cleanup();
    fields({ animation: { clip: 5, speed: 1, offsetFrames: 0, loop: true } });
    const select = screen.getByLabelText('Animation clip') as HTMLSelectElement;
    expect(select.value).toBe('5');
    expect(select.selectedOptions[0]!.textContent).toBe('Clip 6 (not in this model)');
  });
});

describe('typing in a number field (R8.1: the shared field)', () => {
  it('sends nothing while typing and one edit on Enter, keeps focus, and follows an undo', () => {
    const onChange = vi.fn();
    const animation: ModelAnimation = { clip: 0, speed: 1, offsetFrames: 0, loop: true };
    const { rerender } = render(<ModelAnimationFields clips={CLIPS} loaded animation={animation} onChange={onChange} />);
    const input = screen.getByLabelText('Speed') as HTMLInputElement;
    input.focus();
    for (const typed of ['0', '0.', '0.7', '0.75']) fireEvent.change(input, { target: { value: typed } });
    expect(onChange, 'keystrokes are not edits').not.toHaveBeenCalled();
    expect(input.value).toBe('0.75'); // kept while typing
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({ ...animation, speed: 0.75 });
    rerender(<ModelAnimationFields clips={CLIPS} loaded animation={{ ...animation, speed: 0.75 }} onChange={onChange} />);
    expect(screen.getByLabelText('Speed')).toBe(input); // the same input: no remount
    expect(input.value).toBe('0.75');
    rerender(<ModelAnimationFields clips={CLIPS} loaded animation={animation} onChange={onChange} />); // undo
    expect(input.value).toBe('1');
  });
});

describe('setModelAnimation', () => {
  function docWithModel(): ProjectDocument {
    const doc = createProject();
    const comp = doc.compositions[0]!;
    const layer = {
      id: 'l3d', kind: 'scene3d', name: '3D', visible: true, locked: false,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
      scene: { objects: [
        { id: 'm', name: 'Model', primitive: 'model', modelAssetId: 'a', geometry: {}, material: {}, transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }, visible: true, castShadow: true, receiveShadow: true, parentId: null },
        { id: 'b', name: 'Box', primitive: 'box', geometry: {}, material: {}, transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }, visible: true, castShadow: true, receiveShadow: true, parentId: null },
      ], lights: [], cameras: [] },
    };
    return { ...doc, compositions: [{ ...comp, layers: [layer as never] }] };
  }
  const objectOf = (doc: ProjectDocument, id: string) => (doc.compositions[0]!.layers[0] as unknown as { scene: { objects: { id: string; animation?: ModelAnimation }[] } }).scene.objects.find((o) => o.id === id)!;

  it('sets, clamps, clears, and is a no-op when nothing changes or the object is not a model', () => {
    const doc = docWithModel();
    const set = setModelAnimation(doc, 'l3d', 'm', { clip: 1, speed: 25, offsetFrames: Number.NaN, loop: false });
    expect(objectOf(set, 'm').animation).toEqual({ clip: 1, speed: 10, offsetFrames: 0, loop: false });
    expect(setModelAnimation(set, 'l3d', 'm', { clip: 1, speed: 10, offsetFrames: 0, loop: false })).toBe(set);
    expect(setModelAnimation(set, 'l3d', 'm', { clip: 0.5, speed: 1, offsetFrames: 0, loop: true })).toBe(set);
    const cleared = setModelAnimation(set, 'l3d', 'm', null);
    expect('animation' in objectOf(cleared, 'm')).toBe(false);
    expect(setModelAnimation(cleared, 'l3d', 'm', null)).toBe(cleared);
    expect(setModelAnimation(doc, 'l3d', 'b', { clip: 0, speed: 1, offsetFrames: 0, loop: true })).toBe(doc);
  });
});
