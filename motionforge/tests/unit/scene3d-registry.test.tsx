/** @vitest-environment jsdom */
/**
 * R6.4 (S-22): 3D object, light and camera properties are registry properties, so the Inspector's
 * property tree, the timeline, the key commands and keying-on-edit all work on them.
 * BUG-42: an object's opacity (its base colour's alpha) is what renders when it is not animated.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { createProject, primaryComposition, validateProjectDocument, type Layer, type ProjectDocument } from '@mf/doc';
import { animateLayer, propertiesOf, propertySpec } from '@mf/anim';
import { evaluateFrame } from '@mf/eval';
import type { Scene3DNode } from '@mf/ir';
import { create3dLayer } from '../../apps/motionforge/src/commands/layerCommands.js';
import { animCommands } from '../../apps/motionforge/src/commands/animCommands.js';
import { keyAnimatedChanges } from '../../apps/motionforge/src/commands/propertyCommands.js';
import { timelineTrackLabel } from '../../apps/motionforge/src/commands/layerProperties.js';
import { keyCommands } from '../../apps/motionforge/src/commands/keyCommands.js';
import { layerTimeCommands } from '../../apps/motionforge/src/commands/layerTimeCommands.js';
import {
  setTargetTransform,
  updateSceneCamera,
  updateSceneObject,
} from '../../apps/motionforge/src/commands/scene3dCommands.js';
import { shownTargetTransform } from '../../apps/motionforge/src/commands/scene3dShown.js';
import { CoordinationProvider, createCoordinationStore } from '../../apps/motionforge/src/app/coordination/store.js';
import { TimelineEditor } from '../../apps/motionforge/src/features/timeline/TimelineEditor.js';

afterEach(cleanup);
beforeAll(() => {
  if (!('PointerEvent' in window)) {
    class PointerEventPolyfill extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    }
    Object.assign(window, { PointerEvent: PointerEventPolyfill });
  }
  Object.assign(HTMLElement.prototype, { setPointerCapture: () => {}, releasePointerCapture: () => {}, hasPointerCapture: () => false });
});

interface Fixture { doc: ProjectDocument; layerId: string; compId: string; objectId: string; lightId: string; cameraId: string }

function scene(): Fixture {
  const ids = sequentialIdSource();
  const base = createProject({ name: '3D', ids, now: () => new Date('2026-01-01T00:00:00.000Z'), width: 320, height: 180 });
  const compId = primaryComposition(base)!.id as string;
  const created = create3dLayer(base, compId, ids)!;
  const doc = created.doc;
  const layer = layerOf(doc, created.layerId!);
  const s = layer.scene!;
  return { doc, layerId: created.layerId!, compId, objectId: s.objects[0]!.id, lightId: s.lights[0]!.id, cameraId: s.cameras[0]!.id };
}
const layerOf = (doc: ProjectDocument, id: string): Layer & { kind: 'scene3d' } =>
  doc.compositions.flatMap((c) => c.layers).find((l) => l.id === id) as Layer & { kind: 'scene3d' };
const node = (doc: ProjectDocument, frame: number, layerId: string): Scene3DNode => {
  const r = evaluateFrame(doc, frame);
  if (!r.ok) throw new Error(r.detail);
  return r.frame.nodes.find((n): n is Scene3DNode => n.kind === 'scene3d' && n.id === layerId)!;
};
const lin = (frame: number, value: number) => ({ frame, value, interpolation: 'linear' as const });
const valid = (doc: ProjectDocument) => {
  const r = validateProjectDocument(JSON.parse(JSON.stringify(doc)));
  return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
};

describe('the registry lists a 3D layer’s scene (R6.4)', () => {
  it('each object, light and camera is a group of its animatable properties', () => {
    const f = scene();
    const layer = layerOf(f.doc, f.layerId);
    const specs = propertiesOf(layer);
    const groups = new Map<string, string[]>();
    for (const s of specs) groups.set(s.groupId, [...(groups.get(s.groupId) ?? []), s.label]);
    expect(groups.get('transform')).toEqual(['Position X', 'Position Y', 'Scale X', 'Scale Y', 'Rotation', 'Opacity']);
    expect(groups.get(`object.${f.objectId}`)).toEqual([
      'Position X', 'Position Y', 'Position Z', 'Rotation X', 'Rotation Y', 'Rotation Z', 'Scale X', 'Scale Y', 'Scale Z', 'Opacity',
    ]);
    expect(groups.get(`light.${f.lightId}`)).toEqual(['Position X', 'Position Y', 'Position Z', 'Rotation X', 'Rotation Y', 'Rotation Z', 'Intensity']);
    expect(groups.get(`camera.${f.cameraId}`)).toEqual(['Position X', 'Position Y', 'Position Z', 'Rotation X', 'Rotation Y', 'Rotation Z', 'Field of view']);
    // Paths are the evaluator's (`scene3dTrackPath`), and the group is named after the target.
    const px = propertySpec(layer, `object.${f.objectId}.position.x`)!;
    expect(px).toMatchObject({ type: 'scalar', group: layer.scene!.objects[0]!.name, unit: '' });
    expect(propertySpec(layer, `object.${f.objectId}.rotation.y`)!.unit).toBe('°');
  });

  it('an orthographic camera lists its height, not a field of view', () => {
    const f = scene();
    const cam = layerOf(f.doc, f.layerId).scene!.cameras[0]!;
    const doc = updateSceneCamera(f.doc, f.layerId, f.cameraId, { camera: { ...cam.camera, kind: 'orthographic' } });
    const labels = propertiesOf(layerOf(doc, f.layerId)).filter((s) => s.groupId === `camera.${f.cameraId}`).map((s) => s.path);
    expect(labels).toContain(`camera.${f.cameraId}.camera.orthoHeight`);
    expect(labels).not.toContain(`camera.${f.cameraId}.camera.fov`);
  });

  it('read and write go to the scene: transform axes, light intensity, camera fov, object opacity', () => {
    const f = scene();
    let layer: Layer = layerOf(f.doc, f.layerId);
    const write = (path: string, v: number) => { layer = propertySpec(layer, path)!.write(layer, v); };
    write(`object.${f.objectId}.position.y`, 2.5);
    write(`object.${f.objectId}.scale.z`, 3);
    write(`light.${f.lightId}.light.intensity`, 7);
    write(`camera.${f.cameraId}.camera.fov`, 30);
    write(`object.${f.objectId}.material.opacity`, 0.25);
    const s = (layer as Layer & { kind: 'scene3d' }).scene!;
    expect(s.objects[0]!.transform.position[1]).toBe(2.5);
    expect(s.objects[0]!.transform.scale[2]).toBe(3);
    expect(s.lights[0]!.light.intensity).toBe(7);
    expect(s.cameras[0]!.camera.fovDeg).toBe(30);
    expect(s.objects[0]!.material.baseColor[3]).toBe(0.25);
    expect(propertySpec(layer, `object.${f.objectId}.material.opacity`)!.read(layer)).toBe(0.25);
    // Writing the value already there returns the same layer.
    expect(propertySpec(layer, `light.${f.lightId}.light.intensity`)!.write(layer, 7)).toBe(layer);
  });

  it('animateLayer leaves the scene to the 3D resolver', () => {
    const f = scene();
    const layer = layerOf(f.doc, f.layerId);
    expect(animateLayer(layer, (path) => (path.startsWith('object.') ? 42 : null))).toBe(layer);
  });
});

describe('3D keys are authored, evaluated and edited like any other (R6.4)', () => {
  function animatedX(): Fixture & { path: string } {
    const f = scene();
    const path = `object.${f.objectId}.position.x`;
    let doc = animCommands.setKey(f.doc, f.layerId, path, lin(0, -1));
    doc = animCommands.setKey(doc, f.layerId, path, lin(10, 3));
    return { ...f, doc, path };
  }

  it('a key set through the registry animates the rendered object, and the document validates', () => {
    const f = animatedX();
    expect(valid(f.doc)).toEqual([]);
    expect(node(f.doc, 0, f.layerId).objects[0]!.position[0]).toBe(-1);
    expect(node(f.doc, 5, f.layerId).objects[0]!.position[0]).toBe(1);
    expect(node(f.doc, 10, f.layerId).objects[0]!.position[0]).toBe(3);
  });

  it('timeline rows are named by target and property', () => {
    const f = animatedX();
    const layer = layerOf(f.doc, f.layerId);
    expect(timelineTrackLabel(f.doc, layer, f.path)).toBe(`${layer.scene!.objects[0]!.name} › Position X`);
    expect(timelineTrackLabel(f.doc, layer, `light.${f.lightId}.light.intensity`)).toBe(`${layer.scene!.lights[0]!.name} › Intensity`);
  });

  it('keys move with the layer, paste, and delete', () => {
    const f = animatedX();
    const frames = (doc: ProjectDocument) => doc.compositions[0]!.tracks.find((t) => t.property === f.path)!.keys.map((k) => k.frame);
    const docOf = (edit: unknown): ProjectDocument => {
      expect(edit && typeof edit === 'object' && 'doc' in edit).toBe(true);
      return (edit as { doc: ProjectDocument }).doc;
    };
    expect(frames(docOf(layerTimeCommands.moveLayers(f.doc, f.compId, [f.layerId], 4)))).toEqual([4, 14]);
    const copied = keyCommands.copyKeys(f.doc, f.compId, [{ layerId: f.layerId, property: f.path, frame: 10 }])!;
    expect(frames(docOf(keyCommands.pasteKeys(f.doc, f.compId, copied, 20, null)))).toEqual([0, 10, 20]);
    expect(frames(docOf(keyCommands.deleteKeys(f.doc, f.compId, [{ layerId: f.layerId, property: f.path, frame: 0 }])))).toEqual([10]);
  });

  it('a direct edit at the playhead keys an animated axis from the shown value and leaves others static', () => {
    const f = animatedX();
    const layer = layerOf(f.doc, f.layerId);
    const target = { kind: 'object' as const, id: f.objectId };
    const shown = shownTargetTransform(f.doc, layer, target, 5)!;
    expect(shown.position).toEqual([1, 0, 0]);
    // A one-unit move in X and Y, as the nudge and the gizmo do it.
    const edited = setTargetTransform(f.doc, f.layerId, target, { ...shown, position: [2, 1, 0] });
    const keyed = keyAnimatedChanges(f.doc, edited, 5);
    const track = keyed.compositions[0]!.tracks.find((t) => t.property === f.path)!;
    expect(track.keys.map((k) => [k.frame, k.value])).toEqual([[0, -1], [5, 2], [10, 3]]);
    // X's stored value is untouched (it is animated); Y is not animated, so it is a static edit.
    expect(layerOf(keyed, f.layerId).scene!.objects[0]!.transform.position).toEqual([0, 1, 0]);
    expect(keyed.compositions[0]!.tracks.filter((t) => t.layerId === f.layerId)).toHaveLength(1);
  });
});

describe('BUG-42: object opacity renders when it is not animated', () => {
  it('the base colour’s alpha is the material opacity; a track still wins', () => {
    const f = scene();
    const object = layerOf(f.doc, f.layerId).scene!.objects[0]!;
    const c = object.material.baseColor;
    const doc = updateSceneObject(f.doc, f.layerId, f.objectId, { material: { ...object.material, baseColor: [c[0], c[1], c[2], 0.4] } });
    expect(node(doc, 0, f.layerId).objects[0]!.material.opacity).toBe(0.4);
    const animated = animCommands.setKey(doc, f.layerId, `object.${f.objectId}.material.opacity`, lin(0, 0.9));
    expect(node(animated, 0, f.layerId).objects[0]!.material.opacity).toBe(0.9);
  });
});

describe('the timeline shows 3D keys as named, draggable rows (R6.4)', () => {
  it('an object’s position key is labelled by object and moves with a drag', () => {
    const f = scene();
    const path = `object.${f.objectId}.position.x`;
    let doc = animCommands.setKey(f.doc, f.layerId, path, lin(10, 2));
    const name = layerOf(doc, f.layerId).scene!.objects[0]!.name;
    const store = createCoordinationStore();
    const commands: string[] = [];
    const ui = () => (
      <CoordinationProvider store={store}>
        <TimelineEditor document={doc} composition={doc.compositions[0]!} snapPx={0} onCommand={(label, fn) => { commands.push(label); doc = fn(doc); view.rerender(ui()); }} />
      </CoordinationProvider>
    );
    const view = render(ui());
    act(() => { store.dispatch({ type: 'toggleExpanded', layerId: f.layerId }); });
    view.rerender(ui());
    const key = screen.getByRole('button', { name: new RegExp(`^Keyframe ${name} › Position X frame 10`) });
    const zoom = store.getState().timelineZoom;
    fireEvent.pointerDown(key, { clientX: 100 });
    fireEvent.pointerMove(key, { clientX: 100 + 2 * zoom });
    fireEvent.pointerUp(key, { clientX: 100 + 2 * zoom });
    expect(commands).toEqual(['Move 1 key']);
    expect(doc.compositions[0]!.tracks.find((t) => t.property === path)!.keys.map((k) => k.frame)).toEqual([12]);
  });
});
