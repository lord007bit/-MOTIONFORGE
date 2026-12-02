/**
 * R5.3 / R5.4, document side: schema v7 track mattes and effect colours through validation,
 * migration, evaluation and the editor's commands.
 *
 * - Validation: a matte names a layer of the same composition, not itself, with a known mode.
 * - Migration: v6 → v7 changes only the version.
 * - Evaluation: the matte source is built as a full layer even when hidden, without a matte of its
 *   own; the matted node carries it; the frame signature follows it.
 * - Commands: setting a matte hides the matte layer and clearing it shows it again; delete,
 *   ungroup, paste and precompose never leave `matte.layerId` dangling (the validator would reject
 *   the document); effect colours and presets produce valid documents.
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource, type IdSource } from '@mf/core';
import {
  addLayer,
  createProject,
  deserializeProject,
  primaryComposition,
  serializeProject,
  validateProjectDocument,
  type Layer,
  type ProjectDocument,
} from '@mf/doc';
import { CURRENT_SCHEMA_VERSION } from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { frameSignature, type SceneNode } from '@mf/ir';
import { setLayerMatte, TRACK_MATTE_MODES } from '../../apps/motionforge/src/commands/matteCommands';
import { copyLayers, deleteLayers, pasteLayers } from '../../apps/motionforge/src/commands/layerCommands';
import { groupLayers, ungroupLayers } from '../../apps/motionforge/src/commands/parentCommands';
import { precomposeLayers } from '../../apps/motionforge/src/commands/compositionCommands';
import { EFFECT_PRESETS, effectCommands } from '../../apps/motionforge/src/commands/effectCommands';
import { EFFECT_CATALOGUE } from '@mf/anim';

const NOW = (): Date => new Date('2026-01-01T00:00:00.000Z');

/** Three solids — "Subject", "Matte", "Other" — in one composition, from one id source. */
function project(): { doc: ProjectDocument; ids: IdSource; compId: string; subject: string; matte: string; other: string } {
  const ids = sequentialIdSource();
  let doc = createProject({ name: 'Mattes', ids, now: NOW, width: 64, height: 32 });
  for (const name of ['Subject', 'Matte', 'Other']) doc = addLayer(doc, { ids, name, kind: 'solid' });
  const comp = primaryComposition(doc)!;
  const [subject, matte, other] = comp.layers.map((l) => l.id as string) as [string, string, string];
  return { doc, ids, compId: comp.id as string, subject, matte, other };
}

const layer = (doc: ProjectDocument, id: string): Layer | undefined => doc.compositions.flatMap((c) => c.layers).find((l) => l.id === id);
const valid = (doc: ProjectDocument) => {
  const r = validateProjectDocument(JSON.parse(JSON.stringify(doc)));
  return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
};

/** Replace one layer's fields directly (bypassing the commands), for validation cases. */
const patch = (doc: ProjectDocument, id: string, fields: Record<string, unknown>): ProjectDocument => ({
  ...doc,
  compositions: doc.compositions.map((c) => ({ ...c, layers: c.layers.map((l) => (l.id === id ? ({ ...l, ...fields } as Layer) : l)) })),
});

describe('schema v7: track matte validation', () => {
  it('accepts every mode against another layer of the composition', () => {
    const { doc, subject, matte } = project();
    for (const { mode } of TRACK_MATTE_MODES) expect(valid(patch(doc, subject, { matte: { layerId: matte, mode } }))).toEqual([]);
  });

  it('rejects a self matte, a missing layer, an unknown mode and a missing mode', () => {
    const { doc, subject, matte } = project();
    expect(valid(patch(doc, subject, { matte: { layerId: subject, mode: 'alpha' } })).join()).toContain('its own matte');
    expect(valid(patch(doc, subject, { matte: { layerId: 'nope', mode: 'alpha' } })).join()).toContain('does not exist');
    expect(valid(patch(doc, subject, { matte: { layerId: matte, mode: 'stencil' } })).join()).toContain('mode must be one of');
    expect(valid(patch(doc, subject, { matte: { layerId: matte } })).join()).toContain('mode must be one of');
  });

  it('a v6 document with no mattes migrates by version only, and a v7 matte round-trips', () => {
    const { doc, subject, matte } = project();
    const v6 = { ...JSON.parse(serializeProject(doc)), schemaVersion: 6 };
    const migrated = deserializeProject(JSON.stringify(v6));
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;
    // 6→7 and the version-only 7→8 (R6.5) and 8→9 (F3): none touches a document with no mattes, models or tone mapping.
    expect(migrated.migrated).toHaveLength(CURRENT_SCHEMA_VERSION - 6);
    expect(JSON.parse(serializeProject(migrated.document))).toEqual(JSON.parse(serializeProject(doc)));
    const withMatte = setLayerMatte(doc, subject, { layerId: matte, mode: 'luma-inverted' });
    const again = deserializeProject(serializeProject(withMatte));
    expect(again.ok && layer(again.document, subject)?.matte).toEqual({ layerId: matte, mode: 'luma-inverted' });
  });
});

describe('evaluation of a track matte', () => {
  const nodes = (doc: ProjectDocument): readonly SceneNode[] => {
    const e = evaluateFrame(doc, 0);
    if (!e.ok) throw new Error(e.detail);
    return e.frame.tree ?? e.frame.nodes;
  };

  it('the matted node carries the matte layer, built even though setting the matte hid it', () => {
    const { doc, subject, matte } = project();
    const matted = setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha' });
    expect(layer(matted, matte)?.visible).toBe(false);
    const top = nodes(matted);
    // The hidden matte layer does not draw itself…
    expect(top.some((n) => n.id === matte)).toBe(false);
    // …but is the subject's matte source.
    const s = top.find((n) => n.id === subject)!;
    expect(s.matte?.mode).toBe('alpha');
    expect(s.matte?.source.id).toBe(matte);
    // The real layer, not the empty stand-in used for a matte that draws nothing.
    expect(s.matte?.source.kind).not.toBe('group');
  });

  it('inside a group used as a matte, a child’s own matte is ignored', () => {
    const { doc, ids, compId, subject, matte, other } = project();
    const grouped = groupLayers(doc, compId, [matte], ids);
    if (!grouped || 'refused' in grouped) throw new Error('group failed');
    const groupId = layer(grouped.doc, matte)!.parentId as string;
    let d = patch(grouped.doc, matte, { matte: { layerId: other, mode: 'alpha' } });
    d = patch(d, subject, { matte: { layerId: groupId, mode: 'alpha' } });
    expect(valid(d)).toEqual([]);
    const s = nodes(d).find((n) => n.id === subject)!;
    const source = s.matte?.source;
    if (source?.kind !== 'group') throw new Error('expected the group as the matte source');
    const child = source.children.find((c) => c.id === matte);
    expect(child).toBeDefined();
    expect(child?.matte).toBeUndefined();
    // Drawn normally, the same child does carry its matte.
    const drawn = nodes(d).find((n) => n.id === groupId);
    if (drawn?.kind !== 'group') throw new Error('expected the group to draw');
    expect(drawn.children.find((c) => c.id === matte)?.matte?.source.id).toBe(other);
  });

  it('a matte’s own matte is ignored, so mutual mattes cannot recurse', () => {
    const { doc, subject, matte } = project();
    let d = patch(doc, subject, { matte: { layerId: matte, mode: 'alpha' } });
    d = patch(d, matte, { matte: { layerId: subject, mode: 'alpha' } });
    expect(valid(d)).toEqual([]);
    const top = nodes(d);
    const s = top.find((n) => n.id === subject)!;
    expect(s.matte?.source.id).toBe(matte);
    expect(s.matte?.source.matte).toBeUndefined();
  });

  it('a self matte that slipped past validation draws the layer unmatted', () => {
    const { doc, subject } = project();
    const s = nodes(patch(doc, subject, { matte: { layerId: subject, mode: 'alpha' } })).find((n) => n.id === subject)!;
    expect(s.matte).toBeUndefined();
  });

  it('changing the matte mode changes the frame signature (cached frames are not reused)', () => {
    const { doc, subject, matte } = project();
    const sig = (d: ProjectDocument) => {
      const e = evaluateFrame(d, 0);
      if (!e.ok) throw new Error(e.detail);
      return frameSignature(e.frame);
    };
    const a = sig(setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha' }));
    const b = sig(setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha-inverted' }));
    expect(a).not.toBe(b);
  });
});

describe('matte commands', () => {
  it('setting hides the matte layer, clearing shows it again, and the result validates', () => {
    const { doc, subject, matte } = project();
    const on = setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha' });
    expect(layer(on, subject)?.matte).toEqual({ layerId: matte, mode: 'alpha' });
    expect(layer(on, matte)?.visible).toBe(false);
    expect(valid(on)).toEqual([]);
    const off = setLayerMatte(on, subject, null);
    expect(layer(off, subject)?.matte).toBeUndefined();
    expect(layer(off, matte)?.visible).toBe(true);
  });

  it('a matte layer still used by another layer stays hidden when one of them lets go', () => {
    const { doc, subject, matte, other } = project();
    let d = setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha' });
    d = setLayerMatte(d, other, { layerId: matte, mode: 'luma' });
    d = setLayerMatte(d, subject, null);
    expect(layer(d, matte)?.visible).toBe(false);
  });

  it('switching to another matte shows the old one and hides the new one', () => {
    const { doc, subject, matte, other } = project();
    const d = setLayerMatte(setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha' }), subject, { layerId: other, mode: 'alpha' });
    expect(layer(d, matte)?.visible).toBe(true);
    expect(layer(d, other)?.visible).toBe(false);
  });

  it('refuses a self matte, an unknown layer or mode, and a no-op, returning the same document', () => {
    const { doc, subject, matte } = project();
    expect(setLayerMatte(doc, subject, { layerId: subject, mode: 'alpha' })).toBe(doc);
    expect(setLayerMatte(doc, subject, { layerId: 'nope', mode: 'alpha' })).toBe(doc);
    expect(setLayerMatte(doc, subject, { layerId: matte, mode: 'stencil' })).toBe(doc);
    expect(setLayerMatte(doc, subject, null)).toBe(doc);
    const on = setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha' });
    expect(setLayerMatte(on, subject, { layerId: matte, mode: 'alpha' })).toBe(on);
  });

  it('deleting the matte layer removes the matte instead of leaving a dangling reference', () => {
    const { doc, compId, subject, matte } = project();
    const edit = deleteLayers(setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha' }), compId, [matte]);
    expect(edit).not.toBeNull();
    expect(layer(edit!.doc, subject)?.matte).toBeUndefined();
    expect(valid(edit!.doc)).toEqual([]);
  });

  it('ungrouping a group used as a matte removes the matte', () => {
    const { doc, ids, compId, subject, other } = project();
    const grouped = groupLayers(doc, compId, [other], ids);
    if (!grouped || 'refused' in grouped) throw new Error('group failed');
    const groupId = layer(grouped.doc, other)!.parentId as string;
    const matted = setLayerMatte(grouped.doc, subject, { layerId: groupId, mode: 'alpha' });
    const ungrouped = ungroupLayers(matted, compId, [groupId], 0);
    if (!ungrouped || 'refused' in ungrouped) throw new Error('ungroup failed');
    expect(layer(ungrouped.doc, subject)?.matte).toBeUndefined();
    expect(valid(ungrouped.doc)).toEqual([]);
  });

  it('pasting a layer with its matte remaps the reference to the pasted matte; alone, it keeps a matte in the same composition', () => {
    const { doc, ids, compId, subject, matte } = project();
    const matted = setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha' });
    const both = pasteLayers(matted, compId, copyLayers(matted, compId, [subject, matte])!, ids);
    if (!both || 'refused' in both) throw new Error('paste failed');
    const pastedSubject = both.layerIds.map((id) => layer(both.doc, id)!).find((l) => l.name === 'Subject')!;
    const pastedMatte = both.layerIds.map((id) => layer(both.doc, id)!).find((l) => l.name === 'Matte')!;
    expect(pastedSubject.matte?.layerId).toBe(pastedMatte.id);
    expect(valid(both.doc)).toEqual([]);
    const alone = pasteLayers(matted, compId, copyLayers(matted, compId, [subject])!, ids);
    if (!alone || 'refused' in alone) throw new Error('paste failed');
    expect(layer(alone.doc, alone.layerIds[0]!)?.matte?.layerId).toBe(matte);
    expect(valid(alone.doc)).toEqual([]);
  });

  it('pasting into another composition drops a matte that was left behind', () => {
    const { doc, ids, compId, subject, matte } = project();
    const matted = setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha' });
    const pre = precomposeLayers(matted, compId, [subject, matte], ids, 0);
    if (!pre || 'refused' in pre) throw new Error('precompose failed');
    // Now copy the subject (inside the precomp) back to the host composition alone.
    const clip = copyLayers(pre.doc, pre.compositionId, [subject])!;
    const pasted = pasteLayers(pre.doc, compId, clip, ids);
    if (!pasted || 'refused' in pasted) throw new Error('paste failed');
    expect(layer(pasted.doc, pasted.layerIds[0]!)?.matte).toBeUndefined();
    expect(valid(pasted.doc)).toEqual([]);
  });

  it('precompose moves a layer and its matte together, and refuses to split them', () => {
    const { doc, ids, compId, subject, matte } = project();
    const matted = setLayerMatte(doc, subject, { layerId: matte, mode: 'alpha' });
    const split = precomposeLayers(matted, compId, [subject], ids, 0);
    expect(split && 'refused' in split ? split.refused : '').toContain('track matte');
    const together = precomposeLayers(matted, compId, [subject, matte], ids, 0);
    if (!together || 'refused' in together) throw new Error('precompose failed');
    expect(valid(together.doc)).toEqual([]);
  });
});

describe('effect colours and presets (R5.4 UI)', () => {
  const withEffect = (type: Parameters<typeof effectCommands.addEffect>[2]) => {
    const { doc, subject } = project();
    return { doc: effectCommands.addEffect(doc, subject, type, 'fx-1'), subject };
  };

  it('a new effect gets the catalogue’s colours, and every new effect validates', () => {
    for (const spec of EFFECT_CATALOGUE) {
      const { doc, subject } = withEffect(spec.type);
      const e = layer(doc, subject)!.effects![0]!;
      for (const c of spec.colors ?? []) expect(e[c.key], `${spec.type}.${c.key}`).toEqual(c.default);
      expect(valid(doc), spec.type).toEqual([]);
    }
  });

  it('a new gradient ramp spans its composition corner to corner', () => {
    const { doc, subject } = withEffect('gradient-ramp');
    expect(layer(doc, subject)!.effects![0]!.params).toMatchObject({ startX: 0, startY: 0, endX: 64, endY: 32 });
  });

  it('setEffectColor clamps, ignores a colour the effect does not offer, and is a no-op for the same value', () => {
    const { doc, subject } = withEffect('tint');
    const set = effectCommands.setEffectColor(doc, subject, 'fx-1', 'secondaryColor', { r: 2, g: 0.5, b: -1, a: 1 });
    expect(layer(set, subject)!.effects![0]!.secondaryColor).toEqual({ r: 1, g: 0.5, b: 0, a: 1 });
    expect(effectCommands.setEffectColor(set, subject, 'fx-1', 'secondaryColor', { r: 1, g: 0.5, b: 0, a: 1 })).toBe(set);
    const fill = withEffect('fill');
    expect(effectCommands.setEffectColor(fill.doc, fill.subject, 'fx-1', 'secondaryColor', { r: 0, g: 0, b: 0, a: 1 })).toBe(fill.doc);
    expect(effectCommands.setEffectColor(doc, subject, 'fx-1', 'color', { r: Number.NaN, g: 0, b: 0, a: 1 })).toBe(doc);
  });

  it('every preset appends its effects with fresh ids, in one step, and validates', () => {
    for (const preset of EFFECT_PRESETS) {
      const { doc, subject } = withEffect('gaussian-blur');
      const next = effectCommands.applyEffectPreset(doc, subject, preset.id);
      const effects = layer(next, subject)!.effects!;
      expect(effects.map((e) => e.type), preset.id).toEqual(['gaussian-blur', ...preset.effects.map((e) => e.type)]);
      expect(new Set(effects.map((e) => e.id)).size).toBe(effects.length);
      expect(valid(next), preset.id).toEqual([]);
    }
    const { doc, subject } = project();
    expect(effectCommands.applyEffectPreset(doc, subject, 'no-such-preset')).toBe(doc);
  });

  it('the sunset-ramp preset resolves its fractional points against the composition', () => {
    const { doc, subject } = project();
    const next = effectCommands.applyEffectPreset(doc, subject, 'sunset-ramp');
    expect(layer(next, subject)!.effects![0]!.params).toMatchObject({ startX: 32, startY: 0, endX: 32, endY: 32, shape: 0 });
  });
});
