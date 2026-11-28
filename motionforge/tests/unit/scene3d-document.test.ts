/**
 * 3D document round-trip and undo/redo.
 *
 * These are the two gate items that are about *persistence* rather than rendering: a 3D scene must
 * survive save and reload without losing anything, and every 3D edit must be undoable.
 *
 * They run entirely in Node against real document functions, because that is where the claims
 * live. A save/reload test that went through a browser would additionally test IndexedDB — which
 * Stage 5 already proves — and would not test the thing that can actually break here, which is the
 * 3D schema surviving a JSON round trip and re-validation.
 */
import { describe, expect, it } from 'vitest';
import { createProject, validateProjectDocument, primaryComposition, addLayer, type ProjectDocument } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import { evaluateFrame } from '@mf/eval';
import {
  addSceneCamera,
  addSceneLight,
  addSceneObject,
  removeSceneCamera,
  removeSceneObject,
  setActiveCamera,
  setObjectTransform,
  updateSceneObject,
  updateSceneSettings,
  convertLayerTo3d,
} from '../../apps/motionforge/src/commands/scene3dCommands.js';

/** A project with one 3D layer containing a cube. */
function project3d(): { doc: ProjectDocument; layerId: string; objectId: string } {
  const ids = sequentialIdSource();
  let doc = createProject({ ids, width: 800, height: 450, durationFrames: 60 });
  doc = addLayer(doc, { ids, name: '3D', kind: 'scene3d' });
  const layerId = primaryComposition(doc)!.layers.at(-1)!.id;
  const result = addSceneObject(doc, layerId, { primitive: 'box' }, ids);
  return { doc: result.doc, layerId, objectId: result.objectId };
}

const sceneOf = (doc: ProjectDocument, layerId: string) =>
  primaryComposition(doc)!.layers.find((l) => l.id === layerId)!.scene!;

describe('save and reload', () => {
  it('survives a JSON round trip with every field intact', () => {
    const { doc, layerId, objectId } = project3d();
    const withLight = addSceneLight(doc, layerId, 'spot', sequentialIdSource(1000), [2, 3, 4]).doc;
    const withCamera = addSceneCamera(withLight, layerId, sequentialIdSource(2000)).doc;
    const configured = updateSceneSettings(withCamera, layerId, { ambientIntensity: 2.5, shadowsEnabled: true });

    // The transport form: exactly what persistence writes.
    const reloaded = JSON.parse(JSON.stringify(configured)) as ProjectDocument;

    const result = validateProjectDocument(reloaded);
    expect(result.ok).toBe(true);

    const before = sceneOf(configured, layerId);
    const after = sceneOf(reloaded, layerId);
    expect(after).toEqual(before);
    expect(after.objects[0]!.id).toBe(objectId);
    expect(after.lights[0]!.light.kind).toBe('spot');
    expect(after.cameras).toHaveLength(1);
    expect(after.activeCameraId).toBe(after.cameras[0]!.id);
    expect(after.ambientIntensity).toBe(2.5);
    expect(after.shadowsEnabled).toBe(true);
  });

  it('produces an equivalent render after a round trip', () => {
    /**
     * Equality of the stored data is necessary but not sufficient — the point of saving is that the
     * picture comes back. Evaluating both documents and comparing the IR signature checks the part
     * that actually matters.
     */
    const { doc, layerId } = project3d();
    const withCamera = addSceneCamera(doc, layerId, sequentialIdSource(2000)).doc;
    const reloaded = JSON.parse(JSON.stringify(withCamera)) as ProjectDocument;

    const a = evaluateFrame(withCamera, 0);
    const b = evaluateFrame(reloaded, 0);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (a.ok && b.ok) expect(b.signature).toBe(a.signature);
  });

  it('keeps colour values exact through the round trip', () => {
    /**
     * A material colour is a linear-light triple. JSON preserves doubles exactly, but a validator
     * that rounded or clamped would change the material, and a colour that shifts on save is the
     * kind of bug that is only noticed after the project is finished.
     */
    const { doc, layerId, objectId } = project3d();
    const edited = updateSceneObject(doc, layerId, objectId, {
      material: { ...sceneOf(doc, layerId).objects[0]!.material, baseColor: [0.123456789, 0.5, 0.987654321, 0.75] },
    });
    const reloaded = JSON.parse(JSON.stringify(edited)) as ProjectDocument;
    const colour = sceneOf(reloaded, layerId).objects[0]!.material.baseColor;
    expect(colour[0]).toBe(0.123456789);
    expect(colour[1]).toBe(0.5);
    expect(colour[2]).toBe(0.987654321);
    expect(colour[3]).toBe(0.75);
  });

  it('rejects a 3D layer with no scene on reload', () => {
    // The validator must not accept a layer marked 3D whose scene vanished — that is a document
    // that will render nothing with no explanation.
    const { doc, layerId } = project3d();
    const broken = JSON.parse(JSON.stringify(doc)) as {
      compositions: { layers: { scene?: unknown }[] }[];
    };
    delete broken.compositions[0]!.layers[0]!.scene;
    const result = validateProjectDocument(broken);
    // Validation either repairs or rejects; it must not silently accept a scene3d layer with no scene.
    if (result.ok) {
      const repaired = primaryComposition(result.document)!.layers[0]!;
      expect(repaired.scene).toBeDefined();
    } else {
      expect(result.issues.length).toBeGreaterThan(0);
    }
    void layerId;
  });
});

describe('undo and redo', () => {
  /**
   * The commands are pure `ProjectDocument → ProjectDocument`, so undo is "keep the previous
   * document" and redo is "keep the next one". These tests model the history stack directly rather
   * than through the app's hook, which is what makes them run in Node.
   */
  class History {
    private readonly stack: ProjectDocument[] = [];
    private index = 0;
    constructor(initial: ProjectDocument) {
      this.stack.push(initial);
    }
    get current(): ProjectDocument {
      return this.stack[this.index]!;
    }
    run(_label: string, next: ProjectDocument): void {
      if (next === this.current) return; // no-op commands do not create entries
      this.stack.length = this.index + 1;
      this.stack.push(next);
      this.index += 1;
    }
    undo(): boolean {
      if (this.index === 0) return false;
      this.index -= 1;
      return true;
    }
    redo(): boolean {
      if (this.index >= this.stack.length - 1) return false;
      this.index += 1;
      return true;
    }
    get depth(): number {
      return this.stack.length;
    }
  }

  it('undoes adding an object', () => {
    const { doc, layerId } = project3d();
    const history = new History(doc);
    const ids = sequentialIdSource(3000);
    history.run('Add sphere', addSceneObject(history.current, layerId, { primitive: 'sphere' }, ids).doc);

    expect(sceneOf(history.current, layerId).objects).toHaveLength(2);
    expect(history.undo()).toBe(true);
    expect(sceneOf(history.current, layerId).objects).toHaveLength(1);
    expect(history.redo()).toBe(true);
    expect(sceneOf(history.current, layerId).objects).toHaveLength(2);
  });

  it('undoes a transform change and restores the exact previous values', () => {
    const { doc, layerId, objectId } = project3d();
    const history = new History(doc);
    history.run(
      'Move cube',
      setObjectTransform(history.current, layerId, objectId, {
        position: [3, 4, 5],
        rotationDeg: [10, 20, 30],
        scale: [2, 2, 2],
      }),
    );

    expect(sceneOf(history.current, layerId).objects[0]!.transform.position).toEqual([3, 4, 5]);
    history.undo();
    expect(sceneOf(history.current, layerId).objects[0]!.transform.position).toEqual([0, 0, 0]);
    expect(sceneOf(history.current, layerId).objects[0]!.transform.rotationDeg).toEqual([0, 0, 0]);
  });

  it('undoes a deletion, restoring the object', () => {
    const { doc, layerId, objectId } = project3d();
    const history = new History(doc);
    history.run('Delete', removeSceneObject(history.current, layerId, objectId));
    expect(sceneOf(history.current, layerId).objects).toHaveLength(0);
    history.undo();
    expect(sceneOf(history.current, layerId).objects).toHaveLength(1);
    expect(sceneOf(history.current, layerId).objects[0]!.id).toBe(objectId);
  });

  it('undoes adding a light and a camera', () => {
    const { doc, layerId } = project3d();
    const history = new History(doc);
    history.run('Add light', addSceneLight(history.current, layerId, 'point', sequentialIdSource(4000)).doc);
    history.run('Add camera', addSceneCamera(history.current, layerId, sequentialIdSource(5000)).doc);

    expect(sceneOf(history.current, layerId).lights).toHaveLength(1);
    expect(sceneOf(history.current, layerId).cameras).toHaveLength(1);
    history.undo();
    history.undo();
    expect(sceneOf(history.current, layerId).lights).toHaveLength(0);
    expect(sceneOf(history.current, layerId).cameras).toHaveLength(0);
  });

  it('does not record an entry for a command that changes nothing', () => {
    /**
     * A history full of no-ops makes undo look broken: the first three presses do nothing visible,
     * which reads as a bug rather than as a limitation. Commands return the same reference for a
     * no-op and the history refuses to record it.
     */
    const { doc, layerId, objectId } = project3d();
    const history = new History(doc);
    const before = history.depth;
    history.run('Rename to same name', updateSceneObject(history.current, layerId, objectId, { name: 'Box' }));
    expect(history.depth).toBe(before);
    // Undo finds nothing to undo.
    expect(history.undo()).toBe(false);
  });

  it('keeps a long edit sequence reversible to the start', () => {
    const { doc, layerId, objectId } = project3d();
    const history = new History(doc);
    const original = JSON.stringify(sceneOf(doc, layerId));

    for (let i = 1; i <= 20; i += 1) {
      history.run(
        `Move ${String(i)}`,
        setObjectTransform(history.current, layerId, objectId, {
          position: [i, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
        }),
      );
    }
    expect(sceneOf(history.current, layerId).objects[0]!.transform.position).toEqual([20, 0, 0]);

    for (let i = 0; i < 20; i += 1) expect(history.undo()).toBe(true);
    // Back to exactly the starting scene, not merely a scene that looks similar.
    expect(JSON.stringify(sceneOf(history.current, layerId))).toBe(original);
  });

  it('truncates the redo branch after a new edit', () => {
    const { doc, layerId, objectId } = project3d();
    const history = new History(doc);
    history.run('Move A', setObjectTransform(history.current, layerId, objectId, { position: [1, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }));
    history.run('Move B', setObjectTransform(history.current, layerId, objectId, { position: [2, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }));
    history.undo();
    // A new edit from here must discard the "Move B" future.
    history.run('Move C', setObjectTransform(history.current, layerId, objectId, { position: [9, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }));
    expect(history.redo()).toBe(false);
    expect(sceneOf(history.current, layerId).objects[0]!.transform.position).toEqual([9, 0, 0]);
  });
});

describe('converting a layer to 3D', () => {
  it('keeps the layer id so tracks and masks survive', () => {
    /**
     * Converting must be additive. The obvious implementation — delete the layer and add a 3D one —
     * would break every track, mask and effect that referenced the old id, and the author would
     * discover it after their animation stopped working.
     */
    const ids = sequentialIdSource();
    let doc = createProject({ ids, width: 800, height: 450 });
    doc = addLayer(doc, { ids, name: 'Solid', kind: 'solid' });
    const layerId = primaryComposition(doc)!.layers.at(-1)!.id;

    const converted = convertLayerTo3d(doc, layerId);
    const layer = primaryComposition(converted)!.layers[0]!;
    expect(layer.id).toBe(layerId);
    expect(layer.kind).toBe('scene3d');
    expect(layer.scene).toBeDefined();
    expect(layer.scene!.objects).toHaveLength(0);
  });

  it('is a no-op on a layer that is already 3D', () => {
    const { doc, layerId } = project3d();
    expect(convertLayerTo3d(doc, layerId)).toBe(doc);
  });

  it('undoes cleanly', () => {
    const ids = sequentialIdSource();
    let doc = createProject({ ids, width: 800, height: 450 });
    doc = addLayer(doc, { ids, name: 'Solid', kind: 'solid' });
    const layerId = primaryComposition(doc)!.layers.at(-1)!.id;
    const converted = convertLayerTo3d(doc, layerId);
    // Undo is the previous document.
    expect(primaryComposition(doc)!.layers[0]!.kind).toBe('solid');
    expect(primaryComposition(converted)!.layers[0]!.kind).toBe('scene3d');
  });
});

describe('active camera selection', () => {
  it('falls back to the first camera when the active one is removed', () => {
    /**
     * Removing the active camera without updating `activeCameraId` leaves the scene pointing at an
     * id that no longer exists, and the adapter silently falls back to the default view camera —
     * a different picture from the one the author composed, with no indication why.
     */
    const { doc, layerId } = project3d();
    const ids = sequentialIdSource(2000);
    const first = addSceneCamera(doc, layerId, ids);
    const second = addSceneCamera(first.doc, layerId, ids);
    const scene = sceneOf(second.doc, layerId);
    expect(scene.cameras).toHaveLength(2);
    expect(scene.activeCameraId).toBe(first.cameraId);

    const activated = setActiveCamera(second.doc, layerId, second.cameraId);
    expect(sceneOf(activated, layerId).activeCameraId).toBe(second.cameraId);

    const removed = removeSceneCamera(activated, layerId, second.cameraId);
    expect(sceneOf(removed, layerId).activeCameraId).toBe(first.cameraId);
  });
});
