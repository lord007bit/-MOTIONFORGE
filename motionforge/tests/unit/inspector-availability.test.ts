/**
 * Which inspector sections a layer kind opens. R5 (J5): text and particle layers render masks,
 * effects, blend and track mattes like any other 2D layer, so they must reach the "Effects and
 * masks" section; a 3D scene's node carries none of these and must not offer dead controls.
 */
import { describe, expect, it } from 'vitest';
import { availabilityFor } from '../../apps/motionforge/src/features/workspace/InspectorShell.js';

describe('inspector section availability', () => {
  it('every 2D layer kind reaches effects, masks and the track matte', () => {
    for (const kind of ['shape', 'solid', 'image', 'group', 'composition-ref', 'text', 'particle'] as const) {
      expect(availabilityFor(kind).shape, kind).toBe(true);
    }
  });
  it('a 3D scene and an empty selection do not', () => {
    expect(availabilityFor('scene3d').shape).toBe(false);
    expect(availabilityFor(null)).toEqual({ shape: false, text: false, particles: false, scene3d: false });
  });
  it('kind-specific editors still follow their kind', () => {
    expect(availabilityFor('text')).toMatchObject({ text: true, particles: false, scene3d: false });
    expect(availabilityFor('particle')).toMatchObject({ text: false, particles: true });
  });
});
