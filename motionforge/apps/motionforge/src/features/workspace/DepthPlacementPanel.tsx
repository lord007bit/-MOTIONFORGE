import type { Composition, Layer, ProjectDocument } from '@mf/doc';
import { NumberField } from '@mf/ui';
import { setDepthPlacement } from '../../commands/depthCommands.js';
import styles from './Panels.module.css';
export function DepthPlacementPanel({ composition, layer, onCommand }: {
  composition: Composition | null; layer: Layer | null;
  onCommand: (label: string, apply: (doc: ProjectDocument) => ProjectDocument) => void;
}) {
  if (!composition || !layer || !['shape','solid','image','text','particle'].includes(layer.kind)) return null;
  const scenes = composition.layers.filter(l => l.kind === 'scene3d' && !l.parentId);
  if (!scenes.length && !layer.depthPlacement) return null;
  const placement = layer.depthPlacement;
  return <fieldset disabled={layer.locked || !!layer.parentId} style={{ border: 0, padding: 0, marginTop: 12 }}>
    <legend>Depth placement</legend>
    <label className={styles['rowMeta']}>3D scene for depth placement
      <select aria-label="3D scene for depth placement" value={placement?.targetSceneLayerId ?? ''} onChange={event => {
        const target = event.currentTarget.value;
        onCommand('Set depth placement', doc => setDepthPlacement(doc, layer.id, target ? { targetSceneLayerId: target, cameraDistance: placement?.cameraDistance ?? 5 } : null));
      }}>
        <option value="">Ordinary layer stack</option>
        {scenes.map(scene => <option key={scene.id} value={scene.id} disabled={composition.layers.some(l => l.id !== layer.id && l.depthPlacement?.targetSceneLayerId === scene.id)}>{scene.name}</option>)}
      </select>
    </label>
    {placement && <NumberField label="Camera distance" value={placement.cameraDistance} min={0.0001} max={1000000} step={0.1} onCommit={value => {
      onCommand('Set camera distance', doc => setDepthPlacement(doc, layer.id, { ...placement, cameraDistance: value }));
    }} />}
    {placement && <p className={styles['rowMeta']}>Screen-aligned plane: smaller distance is nearer. Consumed at the scene’s stack position. Requires WebGPU, an ungrouped opaque scene, identity 2D transform, full opacity, normal blend, and no scene effects, masks or shadows. Unsupported settings are reported in the viewport.</p>}
    {layer.parentId && <p className={styles['rowMeta']}>Ungroup this layer to place it inside a 3D scene.</p>}
  </fieldset>;
}
