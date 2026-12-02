/** @vitest-environment jsdom */
/**
 * Presets per effect (R5 UX track): named looks applied to one effect already in the stack.
 *
 * - every catalogue effect offers at least two, each naming only parameters and colours that effect
 *   has, with values inside their ranges;
 * - applying one sets the effect's parameters (unnamed ones back to defaults) and colours, and
 *   keeps its identity, place in the stack, mix and enabled state;
 * - ramp points are resolved against the composition;
 * - the effect body offers them, and choosing one is one undoable command.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { addLayer, createProject, primaryComposition, validateProjectDocument, type Effect, type Layer, type ProjectDocument } from '@mf/doc';
import { EFFECT_CATALOGUE } from '@mf/anim';
import { EFFECT_PARAM_PRESETS, defaultEffect, effectCommands } from '../../apps/motionforge/src/commands/effectCommands.js';
import { EffectsPanel } from '../../apps/motionforge/src/features/workspace/EffectsPanel.js';

afterEach(cleanup);

function withEffects(effects: readonly Effect[]): { doc: ProjectDocument; layerId: string } {
  const ids = sequentialIdSource();
  let doc = createProject({ name: 'Presets', ids, now: () => new Date('2026-01-01T00:00:00.000Z'), width: 200, height: 100 });
  doc = addLayer(doc, { ids, name: 'Subject', kind: 'solid' });
  const layerId = primaryComposition(doc)!.layers[0]!.id as string;
  doc = { ...doc, compositions: doc.compositions.map((c) => ({ ...c, layers: c.layers.map((l) => (l.id === layerId ? { ...l, effects } : l)) })) };
  return { doc, layerId };
}
const effectsOf = (doc: ProjectDocument, layerId: string): readonly Effect[] =>
  doc.compositions.flatMap((c) => c.layers).find((l) => l.id === layerId)!.effects ?? [];
const valid = (doc: ProjectDocument) => {
  const r = validateProjectDocument(JSON.parse(JSON.stringify(doc)));
  return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
};

describe('EFFECT_PARAM_PRESETS', () => {
  it('every catalogue effect has at least two presets, with unique ids, known keys and in-range values', () => {
    for (const spec of EFFECT_CATALOGUE) {
      const presets = EFFECT_PARAM_PRESETS[spec.type];
      expect(presets?.length ?? 0, spec.type).toBeGreaterThanOrEqual(2);
      expect(new Set(presets.map((p) => p.id)).size, spec.type).toBe(presets.length);
      const colourKeys = new Set((spec.colors ?? []).map((c) => c.key));
      for (const preset of presets) {
        for (const [key, value] of Object.entries(preset.params ?? {})) {
          const param = spec.params.find((p) => p.key === key);
          expect(param, `${spec.type}/${preset.id}: ${key}`).toBeDefined();
          // Ramp points are fractions of the composition, resolved when applied.
          if (spec.type === 'gradient-ramp' && key !== 'shape') expect(value >= 0 && value <= 1, `${preset.id}.${key}`).toBe(true);
          else expect(value >= param!.min && value <= param!.max, `${spec.type}/${preset.id}: ${key}=${String(value)}`).toBe(true);
        }
        if (preset.color) expect(colourKeys.has('color'), `${spec.type}/${preset.id}: color`).toBe(true);
        if (preset.secondaryColor) expect(colourKeys.has('secondaryColor'), `${spec.type}/${preset.id}: secondaryColor`).toBe(true);
      }
    }
  });

  it('every preset applies to its effect and leaves a valid document', () => {
    for (const spec of EFFECT_CATALOGUE) {
      for (const preset of EFFECT_PARAM_PRESETS[spec.type]) {
        const { doc, layerId } = withEffects([defaultEffect(spec.type, 'fx-1')]);
        const next = effectCommands.applyEffectParamPreset(doc, layerId, 'fx-1', preset.id);
        expect(valid(next), `${spec.type}/${preset.id}`).toEqual([]);
        const applied = effectsOf(next, layerId)[0]!;
        for (const [key, value] of Object.entries(preset.params ?? {})) {
          if (spec.type === 'gradient-ramp' && key !== 'shape') continue;
          expect(applied.params[key], `${spec.type}/${preset.id}: ${key}`).toBe(value);
        }
        if (preset.color) expect(applied.color).toEqual(preset.color);
        if (preset.secondaryColor) expect(applied.secondaryColor).toEqual(preset.secondaryColor);
      }
    }
  });
});

describe('applyEffectParamPreset', () => {
  it('keeps the effect’s id, position, mix and enabled state', () => {
    const blur: Effect = { ...defaultEffect('gaussian-blur', 'fx-2'), enabled: false, opacity: 0.4, params: { radius: 50 } };
    const { doc, layerId } = withEffects([defaultEffect('fill', 'fx-1'), blur, defaultEffect('glow', 'fx-3')]);
    const next = effectCommands.applyEffectParamPreset(doc, layerId, 'fx-2', 'subtle');
    const effects = effectsOf(next, layerId);
    expect(effects.map((e) => e.id)).toEqual(['fx-1', 'fx-2', 'fx-3']);
    expect(effects[1]).toMatchObject({ id: 'fx-2', type: 'gaussian-blur', enabled: false, opacity: 0.4, params: { radius: 2 } });
    expect(effects[0]).toBe(effectsOf(doc, layerId)[0]);
    expect(effects[2]).toBe(effectsOf(doc, layerId)[2]);
  });

  it('a preset is a complete look: parameters it does not name return to their defaults', () => {
    const hs: Effect = { ...defaultEffect('hue-saturation', 'fx-1'), params: { hueDeg: 40, saturation: 0.5, lightness: 0.3 } };
    const { doc, layerId } = withEffects([hs]);
    const next = effectCommands.applyEffectParamPreset(doc, layerId, 'fx-1', 'desaturate');
    expect(effectsOf(next, layerId)[0]!.params).toEqual({ hueDeg: 0, saturation: -1, lightness: 0 });
  });

  it('resolves ramp points against the composition size', () => {
    const { doc, layerId } = withEffects([defaultEffect('gradient-ramp', 'fx-1')]);
    const next = effectCommands.applyEffectParamPreset(doc, layerId, 'fx-1', 'spotlight');
    expect(effectsOf(next, layerId)[0]!.params).toMatchObject({ startX: 100, startY: 50, endX: 200, endY: 50, shape: 1 });
  });

  it('ignores an unknown preset, a preset of another effect type and an unknown effect', () => {
    const { doc, layerId } = withEffects([defaultEffect('glow', 'fx-1')]);
    expect(effectCommands.applyEffectParamPreset(doc, layerId, 'fx-1', 'no-such')).toBe(doc);
    expect(effectCommands.applyEffectParamPreset(doc, layerId, 'fx-1', 'desaturate')).toBe(doc);
    expect(effectCommands.applyEffectParamPreset(doc, layerId, 'fx-9', 'soft')).toBe(doc);
  });
});

describe('the effect body offers its presets', () => {
  it('each preset is a named button, and pressing one is one command that applies it', () => {
    const { doc: start, layerId } = withEffects([defaultEffect('fill', 'fx-1'), defaultEffect('glow', 'fx-2')]);
    let doc = start;
    const labels: string[] = [];
    const layerOf = (d: ProjectDocument): Layer => d.compositions.flatMap((c) => c.layers).find((l) => l.id === layerId)!;
    const ui = () => (
      <EffectsPanel
        document={doc}
        layer={layerOf(doc)}
        frame={0}
        onCommand={(label, fn) => { labels.push(label); doc = fn(doc); view.rerender(ui()); }}
      />
    );
    const view = render(ui());
    fireEvent.click(screen.getByRole('button', { name: 'Glow parameters' }));
    const group = screen.getByRole('group', { name: 'Glow presets' });
    expect([...group.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Apply the Soft preset to Glow', 'Apply the Tight preset to Glow', 'Apply the Bloom preset to Glow',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Apply the Bloom preset to Glow' }));
    expect(labels).toEqual(['Apply Glow preset Bloom']);
    expect(effectsOf(doc, layerId)[1]!.params).toEqual({ radius: 40, threshold: 0.8, intensity: 1.2 });
    expect(effectsOf(doc, layerId)[0]).toBe(effectsOf(start, layerId)[0]);
  });
});
