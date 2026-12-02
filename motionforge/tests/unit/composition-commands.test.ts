/**
 * R3.5 / R3.6 — composition management and precompose.
 *
 * "The picture does not change" is measured in pixels through the evaluator and the reference
 * renderer, so a mistake shared by the command and the evaluator cannot make both sides agree.
 * Every resulting document must pass the loader's validator and survive a serialize round trip.
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import {
  addLayer,
  createProject,
  deserializeProject,
  serializeProject,
  validateProjectDocument,
  type CompositionSettings,
  type DocumentTrack,
  type Layer,
  type ProjectDocument,
} from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { renderComposition } from '@mf/render-ref';
import {
  checkCompositionSettings,
  createComposition,
  deleteComposition,
  duplicateComposition,
  placeComposition,
  placementBlockReason,
  precomposeLayers,
  renameComposition,
  setCompositionSettings,
  type CompositionRefusal,
} from '../../apps/motionforge/src/commands/compositionCommands.js';

const T = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 };
const MAIN = 'main';
const BLACK = { r: 0, g: 0, b: 0, a: 1 };

function base(): ProjectDocument {
  const doc = createProject({ ids: sequentialIdSource(), now: () => new Date('2026-11-30T00:00:00Z'), width: 96, height: 64 });
  const c = doc.compositions[0]!;
  return { ...doc, compositions: [{ ...c, id: MAIN as typeof c.id, name: 'Main', settings: { ...c.settings, background: BLACK, durationFrames: 60 } }] };
}

/** Main: Red (animated x 0→40 over 0…30), group G (x+30) ⊃ Green, Blue on top. */
function scene(): ProjectDocument {
  const ids = sequentialIdSource(100);
  let doc = base();
  const add = (name: string, kind: 'solid' | 'group', transform = T, color = BLACK) => {
    doc = addLayer(doc, { ids, compositionId: MAIN, name, kind, transform, ...(kind === 'solid' ? { solid: { width: 20, height: 20, color } } : {}) });
  };
  add('Red', 'solid', T, { r: 1, g: 0, b: 0, a: 1 });
  add('G', 'group', { ...T, x: 30, y: 10, opacity: 0.5 });
  add('Green', 'solid', { ...T, x: 4, y: 4 }, { r: 0, g: 1, b: 0, a: 1 });
  add('Blue', 'solid', { ...T, x: 60, y: 30, rotationDeg: 20 }, { r: 0, g: 0, b: 1, a: 1 });
  const comp = doc.compositions[0]!;
  const id = (n: string) => comp.layers.find((l) => l.name === n)!.id;
  const track: DocumentTrack = {
    layerId: id('Red'),
    property: 'transform.x',
    keys: [
      { frame: 0, value: 0, interpolation: 'linear' },
      { frame: 30, value: 40, interpolation: 'linear' },
    ],
  } as unknown as DocumentTrack;
  const layers = comp.layers.map((l) => (l.name === 'Green' ? ({ ...l, parentId: id('G') } as Layer) : l));
  return { ...doc, compositions: [{ ...comp, layers, tracks: [track] }] };
}

const idOf = (doc: ProjectDocument, name: string, comp = MAIN) => doc.compositions.find((c) => c.id === comp)!.layers.find((l) => l.name === name)!.id as string;
const issues = (doc: ProjectDocument) => {
  const r = validateProjectDocument(JSON.parse(JSON.stringify(doc)));
  return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
};
const pixels = (doc: ProjectDocument, frame: number, comp = MAIN) => {
  const e = evaluateFrame(doc, frame, comp);
  if (!e.ok) throw new Error(e.detail);
  return Array.from(renderComposition(e.frame).data);
};
const roundTrip = (doc: ProjectDocument) => {
  const back = deserializeProject(serializeProject(doc));
  if (!back.ok) throw new Error(JSON.stringify(back));
  return back.document;
};
const isRefusal = (r: unknown): r is CompositionRefusal => typeof r === 'object' && r !== null && 'refused' in r;

describe('create, rename, duplicate, delete', () => {
  it('creates an empty composition with the settings of the one it is created from, after it', () => {
    const doc = scene();
    const r = createComposition(doc, sequentialIdSource(900), MAIN)!;
    expect(r.label).toBe('New composition “Composition 2”');
    expect(r.doc.compositions.map((c) => c.name)).toEqual(['Main', 'Composition 2']);
    const made = r.doc.compositions[1]!;
    expect(made.id).toBe(r.compositionId);
    expect(made.layers).toEqual([]);
    expect(made.settings).toEqual(doc.compositions[0]!.settings);
    expect(issues(r.doc)).toEqual([]);
  });

  it('names new compositions with the first free number and de-duplicates given names', () => {
    let doc = scene();
    const ids = sequentialIdSource(900);
    doc = createComposition(doc, ids, MAIN)!.doc;
    doc = createComposition(doc, ids, MAIN)!.doc;
    expect(doc.compositions.map((c) => c.name)).toEqual(['Main', 'Composition 3', 'Composition 2']);
    expect(createComposition(doc, ids, MAIN, { name: '  Main ' })!.doc.compositions[1]!.name).toBe('Main 2');
  });

  it('renames, trimming, and treats an empty or unchanged name as nothing to do', () => {
    const doc = scene();
    const r = renameComposition(doc, MAIN, '  Hero shot ')!;
    expect(r.label).toBe('Rename composition “Main” to “Hero shot”');
    expect(r.doc.compositions[0]!.name).toBe('Hero shot');
    expect(renameComposition(doc, MAIN, '   ')).toBeNull();
    expect(renameComposition(doc, MAIN, 'Main')).toBeNull();
    expect(renameComposition(doc, 'nope', 'X')).toBeNull();
  });

  it('duplicates with fresh layer ids, remapped parents and tracks, and identical pixels', () => {
    const doc = scene();
    const r = duplicateComposition(doc, MAIN, sequentialIdSource(900))!;
    expect(r.label).toBe('Duplicate composition “Main”');
    const [orig, copy] = r.doc.compositions;
    expect(copy!.name).toBe('Main copy');
    expect(copy!.layers.map((l) => l.name)).toEqual(orig!.layers.map((l) => l.name));
    const origIds = new Set(orig!.layers.map((l) => l.id));
    expect(copy!.layers.some((l) => origIds.has(l.id))).toBe(false);
    const green = copy!.layers.find((l) => l.name === 'Green')!;
    expect(green.parentId).toBe(copy!.layers.find((l) => l.name === 'G')!.id);
    expect(copy!.tracks[0]!.layerId).toBe(copy!.layers.find((l) => l.name === 'Red')!.id);
    expect(issues(r.doc)).toEqual([]);
    for (const f of [0, 15, 30]) expect(pixels(r.doc, f, r.compositionId)).toEqual(pixels(doc, f));
  });

  it('refuses to delete the last composition', () => {
    const r = deleteComposition(scene(), MAIN);
    expect(isRefusal(r) && r.refused).toMatch(/at least one composition/);
  });

  it('refuses to delete a composition another one shows, saying where', () => {
    const ids = sequentialIdSource(900);
    let doc = createComposition(scene(), ids, MAIN, { name: 'Logo' })!.doc;
    const logo = doc.compositions[1]!.id as string;
    doc = (placeComposition(doc, MAIN, logo, ids) as { doc: ProjectDocument }).doc;
    const r = deleteComposition(doc, logo);
    expect(isRefusal(r) && r.refused).toBe('“Logo” is used by 1 layer in “Main”. Delete that layer first.');
  });

  it('deletes, drops audio bindings of its layers, and points at the neighbour', () => {
    const ids = sequentialIdSource(900);
    let doc = duplicateComposition(scene(), MAIN, ids)!.doc;
    const copy = doc.compositions[1]!;
    const copyRed = copy.layers.find((l) => l.name === 'Red')!.id as string;
    const feature = { audioAssetId: 'asset-a', kind: 'amplitude' };
    doc = {
      ...doc,
      audio: {
        clips: [{ id: 'clip-main', assetId: 'asset-a', compositionId: MAIN } as never],
        bindings: [{ id: 'b1', layerId: copyRed, feature } as never, { id: 'b2', layerId: idOf(doc, 'Red'), feature } as never],
      },
    };
    const r = deleteComposition(doc, copy.id as string);
    if (!r || isRefusal(r)) throw new Error('expected an edit');
    expect(r.label).toBe('Delete composition “Main copy”');
    expect(r.doc.compositions.map((c) => c.name)).toEqual(['Main']);
    expect(r.doc.audio!.bindings.map((b) => b.id)).toEqual(['b2']);
    expect(r.compositionId).toBe(MAIN);
  });

  it('R7.7: deleting a composition takes its audio clips, and bindings left with no clip of their asset', () => {
    const ids = sequentialIdSource(900);
    let doc = duplicateComposition(scene(), MAIN, ids)!.doc;
    const copy = doc.compositions[1]!.id as string;
    const red = idOf(doc, 'Red');
    doc = {
      ...doc,
      audio: {
        clips: [
          { id: 'clip-main', assetId: 'asset-a', compositionId: MAIN } as never,
          { id: 'clip-copy', assetId: 'asset-b', compositionId: copy } as never,
        ],
        bindings: [
          { id: 'reads-a', layerId: red, feature: { audioAssetId: 'asset-a', kind: 'amplitude' } } as never,
          { id: 'reads-b', layerId: red, feature: { audioAssetId: 'asset-b', kind: 'rms' } } as never,
        ],
      },
    };
    const r = deleteComposition(doc, copy);
    if (!r || isRefusal(r)) throw new Error('expected an edit');
    expect(r.doc.audio!.clips.map((c) => c.id)).toEqual(['clip-main']);
    expect(r.doc.audio!.bindings.map((b) => b.id)).toEqual(['reads-a']);
    // Deleting the last audio leaves no empty audio block behind.
    const onlyCopy = { ...doc, audio: { clips: [{ id: 'clip-copy', assetId: 'asset-b', compositionId: copy } as never], bindings: [] } };
    const r2 = deleteComposition(onlyCopy, copy);
    if (!r2 || isRefusal(r2)) throw new Error('expected an edit');
    expect('audio' in r2.doc).toBe(false);
  });

  it('R7.7: duplicating a composition copies its audio clips into the copy, under new ids', () => {
    const base = scene();
    const withAudio = { ...base, audio: { clips: [{ id: 'clip-main', assetId: 'asset-a', compositionId: MAIN, startFrame: 12 } as never], bindings: [] } };
    const r = duplicateComposition(withAudio, MAIN, sequentialIdSource(900))!;
    const copy = r.compositionId;
    expect(r.doc.audio!.clips.map((c) => [c.id, c.compositionId, c.startFrame])).toEqual([
      ['clip-main', MAIN, 12],
      ['clip-main-copy', copy, 12],
    ]);
    const again = duplicateComposition(r.doc, MAIN, sequentialIdSource(950))!;
    expect(again.doc.audio!.clips.map((c) => c.id)).toEqual(['clip-main', 'clip-main-copy', 'clip-main-copy-2']);
  });
});

describe('settings', () => {
  const settings = (over: Partial<CompositionSettings> = {}): CompositionSettings => ({ ...scene().compositions[0]!.settings, ...over });

  it('accepts a rational rate and stores it reduced', () => {
    const r = setCompositionSettings(scene(), MAIN, settings({ fpsNumerator: 60000, fpsDenominator: 2002 }));
    if (!r || isRefusal(r)) throw new Error('expected an edit');
    expect(r.label).toBe('Change “Main” settings');
    const s = r.doc.compositions[0]!.settings;
    expect([s.fpsNumerator, s.fpsDenominator]).toEqual([30000, 1001]);
    expect(issues(r.doc)).toEqual([]);
  });

  it('names each bad field', () => {
    const fields = checkCompositionSettings(settings({ width: 0, height: 1.5, fpsNumerator: 1000, durationFrames: 0, background: { r: 2, g: 0, b: 0, a: 1 } })).map((p) => p.field);
    expect(fields).toEqual(['width', 'height', 'fps', 'durationFrames', 'background']);
    expect(isRefusal(setCompositionSettings(scene(), MAIN, settings({ width: 20000 })))).toBe(true);
  });

  it('is nothing to do when unchanged, including the same rate written differently', () => {
    const s = scene().compositions[0]!.settings;
    expect(setCompositionSettings(scene(), MAIN, { ...s, fpsNumerator: s.fpsNumerator * 2, fpsDenominator: s.fpsDenominator * 2 })).toBeNull();
  });

  it('resizes precomp layers that showed the composition 1:1, and only those', () => {
    const ids = sequentialIdSource(900);
    let doc = createComposition(scene(), ids, MAIN, { name: 'Logo' })!.doc;
    const logo = doc.compositions[1]!.id as string;
    doc = (placeComposition(doc, MAIN, logo, ids) as { doc: ProjectDocument }).doc;
    doc = (placeComposition(doc, MAIN, logo, ids) as { doc: ProjectDocument }).doc;
    const main = doc.compositions[0]!;
    const [a, b] = main.layers.filter((l) => l.kind === 'composition-ref');
    doc = { ...doc, compositions: [{ ...main, layers: main.layers.map((l) => (l.id === b!.id ? { ...l, refWidth: 10, refHeight: 10 } : l)) }, doc.compositions[1]!] };
    const r = setCompositionSettings(doc, logo, { ...doc.compositions[1]!.settings, width: 48, height: 32 });
    if (!r || isRefusal(r)) throw new Error('expected an edit');
    const after = r.doc.compositions[0]!.layers;
    expect(after.find((l) => l.id === a!.id)).toMatchObject({ refWidth: 48, refHeight: 32 });
    expect(after.find((l) => l.id === b!.id)).toMatchObject({ refWidth: 10, refHeight: 10 });
  });
});

describe('placing a composition, and the cycle guard', () => {
  it('places a composition as a centred top layer at its own size', () => {
    const ids = sequentialIdSource(900);
    const made = createComposition(scene(), ids, MAIN, { name: 'Logo', settings: { ...base().compositions[0]!.settings, width: 32, height: 16 } })!;
    const r = placeComposition(made.doc, MAIN, made.compositionId, ids);
    if (!r || isRefusal(r)) throw new Error('expected an edit');
    expect(r.label).toBe('Add “Logo” to “Main”');
    const layer = r.doc.compositions[0]!.layers.at(-1)!;
    expect(layer).toMatchObject({ kind: 'composition-ref', name: 'Logo', compositionId: made.compositionId, refWidth: 32, refHeight: 16 });
    expect([layer.transform.x, layer.transform.y]).toEqual([32, 24]);
    expect(issues(r.doc)).toEqual([]);
  });

  it('refuses itself, and any chain that leads back', () => {
    const ids = sequentialIdSource(900);
    let doc = createComposition(scene(), ids, MAIN, { name: 'A' })!.doc;
    const a = doc.compositions[1]!.id as string;
    doc = createComposition(doc, ids, a, { name: 'B' })!.doc;
    const b = doc.compositions[2]!.id as string;
    doc = (placeComposition(doc, MAIN, a, ids) as { doc: ProjectDocument }).doc; // Main ⊃ A
    doc = (placeComposition(doc, a, b, ids) as { doc: ProjectDocument }).doc; // A ⊃ B
    expect(placementBlockReason(doc, a, a)).toBe('“A” cannot be placed inside itself.');
    expect(placementBlockReason(doc, b, MAIN)).toMatch(/“Main” already contains “B”/);
    expect(placementBlockReason(doc, b, a)).toMatch(/already contains/);
    expect(placementBlockReason(doc, MAIN, b)).toBeNull(); // a diamond is fine, not a cycle
    expect(isRefusal(placeComposition(doc, b, MAIN, ids))).toBe(true);
  });
});

describe('precompose (R3.6)', () => {
  it('moves the layers with their animation, leaves a precomp layer in their place, and changes no pixel', () => {
    const doc = scene();
    const r = precomposeLayers(doc, MAIN, [idOf(doc, 'Red'), idOf(doc, 'G')], sequentialIdSource(900), 0);
    if (!r || isRefusal(r)) throw new Error('expected an edit');
    expect(r.label).toBe('Precompose 2 layers');
    expect(r.approximate).toBe(false);
    const [main, pre] = r.doc.compositions;
    expect(pre!.name).toBe('Precomp 2');
    expect(pre!.settings).toEqual(main!.settings);
    expect(pre!.layers.map((l) => l.name)).toEqual(['Red', 'G', 'Green']);
    expect(pre!.layers.map((l) => l.id)).toEqual([idOf(doc, 'Red'), idOf(doc, 'G'), idOf(doc, 'Green')]);
    expect(pre!.tracks).toEqual(doc.compositions[0]!.tracks);
    expect(main!.tracks).toEqual([]);
    expect(main!.layers.map((l) => l.name)).toEqual(['Precomp 2', 'Blue']);
    expect(main!.layers[0]!.id).toBe(r.layerId);
    expect(issues(r.doc)).toEqual([]);
    // The scene is not blank and does move, so equal pixels mean something.
    expect(pixels(doc, 0).some((v, i) => i % 4 !== 3 && v > 0)).toBe(true);
    expect(pixels(doc, 30)).not.toEqual(pixels(doc, 0));
    for (const f of [0, 10, 30, 45]) expect(pixels(r.doc, f)).toEqual(pixels(doc, f));
  });

  it('survives a save and reload with the same pixels', () => {
    const doc = scene();
    const r = precomposeLayers(doc, MAIN, [idOf(doc, 'Blue')], sequentialIdSource(900), 0);
    if (!r || isRefusal(r)) throw new Error('expected an edit');
    // The precomp layer takes the moved layer's place in the paint order, not the bottom.
    expect(r.doc.compositions[0]!.layers.map((l) => l.name)).toEqual(['Red', 'G', 'Green', 'Precomp 2']);
    const back = roundTrip(r.doc);
    expect(back.compositions.map((c) => c.name)).toEqual(['Main', 'Precomp 2']);
    expect(pixels(back, 20)).toEqual(pixels(doc, 20));
  });

  it('keeps a shared group: precomposing a group child puts the precomp layer in that group', () => {
    const doc = scene();
    const r = precomposeLayers(doc, MAIN, [idOf(doc, 'Green')], sequentialIdSource(900), 0);
    if (!r || isRefusal(r)) throw new Error('expected an edit');
    const ref = r.doc.compositions[0]!.layers.find((l) => l.id === r.layerId)!;
    expect(ref.parentId).toBe(idOf(doc, 'G'));
    expect(r.doc.compositions[1]!.layers[0]!.parentId).toBeUndefined();
    expect(issues(r.doc)).toEqual([]);
    expect(pixels(r.doc, 0)).toEqual(pixels(doc, 0));
  });

  it('unparents in place when the layers come from different groups', () => {
    const doc = scene();
    const r = precomposeLayers(doc, MAIN, [idOf(doc, 'Green'), idOf(doc, 'Blue')], sequentialIdSource(900), 0);
    if (!r || isRefusal(r)) throw new Error('expected an edit');
    const ref = r.doc.compositions[0]!.layers.find((l) => l.id === r.layerId)!;
    expect(ref.parentId).toBeUndefined();
    expect(issues(r.doc)).toEqual([]);
    // Green was drawn through G's 50% opacity; outside G it is drawn at full opacity — that is the
    // R3.4 rule (group opacity belongs to the group, it is not baked into a child on unparent).
    // Position is preserved, which is what "in place" means; compare where Green's pixels are.
    const lit = (px: number[]) => px.reduce<number[]>((acc, v, i) => (i % 4 === 1 && v > 0 ? [...acc, i] : acc), []);
    expect(lit(pixels(r.doc, 0))).toEqual(lit(pixels(doc, 0)));
  });

  it('refuses a locked layer and a 3D-scene split', () => {
    const doc = scene();
    const main = doc.compositions[0]!;
    const locked = { ...doc, compositions: [{ ...main, layers: main.layers.map((l) => (l.name === 'Blue' ? { ...l, locked: true } : l)) }] };
    expect((precomposeLayers(locked, MAIN, [idOf(doc, 'Blue')], sequentialIdSource(900), 0) as CompositionRefusal).refused).toMatch(/locked/);
    const placed = { ...doc, compositions: [{ ...main, layers: main.layers.map((l) => (l.name === 'Blue' ? ({ ...l, depthPlacement: { targetSceneLayerId: idOf(doc, 'Red') } } as unknown as Layer) : l)) }] };
    expect((precomposeLayers(placed, MAIN, [idOf(doc, 'Blue')], sequentialIdSource(900), 0) as CompositionRefusal).refused).toMatch(/3D scene/);
  });

  it('nests with exact timing at 29.97: an animated 30 fps precomp inside a 30000/1001 comp', () => {
    // Precompose Red, make the precomp 30 fps and the host 29.97; host frame f shows precomp frame
    // ⌊f · 1001 / 1000⌋, so frame 1000 of the host shows frame 1001 of the precomp.
    const doc = scene();
    const long = { ...doc, compositions: [{ ...doc.compositions[0]!, settings: { ...doc.compositions[0]!.settings, durationFrames: 1100 } }] };
    const ids = sequentialIdSource(900);
    const pre = precomposeLayers(long, MAIN, [idOf(doc, 'Red')], ids, 0);
    if (!pre || isRefusal(pre)) throw new Error('expected an edit');
    let d = pre.doc;
    const s = d.compositions[0]!.settings;
    const host = setCompositionSettings(d, MAIN, { ...s, fpsNumerator: 30000, fpsDenominator: 1001 });
    if (!host || isRefusal(host)) throw new Error('expected an edit');
    d = host.doc;
    const precompId = pre.compositionId;
    const track = d.compositions[1]!.tracks[0]!;
    // Red jumps from x 0 to x 40 exactly at precomp frame 1001.
    const stepped = { ...track, keys: [{ frame: 0, value: 0, interpolation: 'hold' }, { frame: 1001, value: 40, interpolation: 'hold' }] } as unknown as DocumentTrack;
    d = { ...d, compositions: [d.compositions[0]!, { ...d.compositions[1]!, settings: { ...d.compositions[1]!.settings, fpsNumerator: 30, fpsDenominator: 1, durationFrames: 1200 }, tracks: [stepped] }] };
    expect(issues(d)).toEqual([]);
    const redAt = (frame: number) => {
      const px = pixels(d, frame);
      return px[(10 * 96 + 45) * 4]!; // inside Red only once it has moved to x 40
    };
    expect(redAt(999)).toBe(0); // shows precomp frame 999
    expect(redAt(1000)).toBe(255); // shows precomp frame 1001
    expect(precompId).toBe(d.compositions[1]!.id);
  });
});
