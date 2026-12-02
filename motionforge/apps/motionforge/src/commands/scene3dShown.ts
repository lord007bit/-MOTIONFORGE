/**
 * What a 3D target shows at a frame (R6.4).
 *
 * Its own module because it reads animation (`propertyValueAt`), and `propertyCommands` already
 * depends on `layerCommands`, which depends on `scene3dCommands`: putting this in
 * `scene3dCommands` closed that loop (`lint:layers`, no-circular).
 */
import type { Layer, ProjectDocument, Scene3DProperty, SceneObjectTransform } from '@mf/doc';
import { scene3dTrackPath } from '@mf/doc';
import { propertySpec } from '@mf/anim';
import { propertyValueAt } from './propertyCommands.js';
import { targetById, type Scene3DTargetRef } from './scene3dCommands.js';

/**
 * The transform a target **shows** at `frame`: each animated axis sampled from its track, the rest
 * from the document (R6.4).
 *
 * Direct manipulation starts from this, not from the stored transform. An edit to an animated
 * property is keyed at the playhead (`keyAnimatedChanges`), and that keying ignores a value equal to
 * the one shown, so a nudge computed from the stored value would key the wrong number, and an
 * untouched animated axis would be keyed with its stored value.
 */
export function shownTargetTransform(doc: ProjectDocument, layer: Layer, target: Scene3DTargetRef, frame: number): SceneObjectTransform | null {
  const scene = layer.kind === 'scene3d' ? layer.scene : undefined;
  const stored = scene ? targetById(scene, target.id) : null;
  const comp = doc.compositions.find((c) => c.layers.some((l) => l.id === layer.id));
  if (!stored || !comp) return null;
  const axis = (field: 'position' | 'rotation' | 'scale', values: readonly [number, number, number]): [number, number, number] =>
    (['x', 'y', 'z'] as const).map((a, i) => {
      const spec = propertySpec(layer, scene3dTrackPath(target.kind, target.id, `${field}.${a}` as Scene3DProperty));
      const v = spec ? propertyValueAt(doc, comp, layer, spec, frame) : values[i]!;
      return typeof v === 'number' ? v : values[i]!;
    }) as [number, number, number];
  return {
    position: axis('position', stored.transform.position),
    rotationDeg: axis('rotation', stored.transform.rotationDeg),
    scale: target.kind === 'object' ? axis('scale', stored.transform.scale) : stored.transform.scale,
  };
}
