/**
 * R2.5 acceptance, continued: the text and 3D drop paths that need real fonts or a 3D scene.
 * (The rest are in `evaluator-drop-paths.test.ts`.)
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addLayer, createProject, DEFAULT_SCENE_3D, type ProjectDocument, type TextContent } from '@mf/doc';
import { createIdSource } from '@mf/core';
import { evaluateFrame } from '@mf/eval';
import { BUNDLED_FONTS, loadFontFromBytes } from '@mf/text';
import { effectCommands } from '../../apps/motionforge/src/commands/effectCommands.js';

const FONT_DIR = fileURLToPath(new URL('../../packages/foundation/text/fonts/', import.meta.url));
beforeAll(() => {
  for (const d of BUNDLED_FONTS) {
    loadFontFromBytes(d.id, d.family, new Uint8Array(readFileSync(`${FONT_DIR}${(d.url ?? '').split('/').pop() ?? ''}`)), d.scripts);
  }
});

const CONTENT: TextContent = { text: 'Hello', fontId: 'noto-sans', fontSize: 80, lineHeight: 1.2, align: 'left', color: { r: 1, g: 1, b: 1, a: 1 } };

function textDoc(overrides: Partial<TextContent>): { doc: ProjectDocument; layerId: string } {
  const ids = createIdSource();
  const withLayer = addLayer(createProject({ ids, name: 'T', width: 640, height: 360 }), { ids, name: 'Title', kind: 'text' } as never);
  const layerId = withLayer.compositions[0]!.layers[0]!.id as string;
  return { doc: effectCommands.setLayerText(withLayer, layerId, { ...CONTENT, ...overrides }), layerId };
}

function skips(doc: ProjectDocument, layerId: string, frame = 0) {
  const r = evaluateFrame(doc, frame, {});
  if (!r.ok) throw new Error(r.reason);
  return { drawn: r.frame.nodes.some((n) => n.id === layerId), skipped: r.skipped.filter((s) => s.layerId === layerId) };
}

describe('text drop paths', () => {
  it('control: plain text is drawn and not reported', () => {
    const { doc, layerId } = textDoc({});
    expect(skips(doc, layerId)).toEqual({ drawn: true, skipped: [] });
  });

  it('text with no visible outlines (zero-width characters only) is reported as such, not blamed on animation', () => {
    const { doc, layerId } = textDoc({ text: '\u200B\u200B' });
    const { drawn, skipped } = skips(doc, layerId);
    expect(drawn).toBe(false);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.reason).toMatch(/glyph|visible/i);
    expect(skipped[0]!.reason).not.toMatch(/kinetic/i);
  });

  it('every character hidden by the kinetic animation at this frame is reported', () => {
    const { doc, layerId } = textDoc({ kinetic: { preset: 'fade-in', stagger: 4, duration: 8 } });
    const atStart = skips(doc, layerId, 0);
    expect(atStart.drawn).toBe(false);
    expect(atStart.skipped).toHaveLength(1);
    expect(atStart.skipped[0]!.reason).toMatch(/kinetic/i);
    // …and it is drawn once the animation has run.
    expect(skips(doc, layerId, 60)).toEqual({ drawn: true, skipped: [] });
  });
});

describe('3D drop paths', () => {
  it('a 3D layer whose render did not arrive is kept (selectable) and reported', () => {
    const ids = createIdSource();
    const base = addLayer(createProject({ ids, name: '3D' }), { ids, name: 'Scene', kind: 'solid' });
    // The same shape the app's "3D scene" menu item produces (scene3dCommands → DEFAULT_SCENE_3D).
    const layer = { ...base.compositions[0]!.layers[0]!, kind: 'scene3d', scene: DEFAULT_SCENE_3D } as never as ProjectDocument['compositions'][number]['layers'][number];
    const doc = { ...base, compositions: [{ ...base.compositions[0]!, layers: [layer] }] } as ProjectDocument;
    const r = evaluateFrame(doc, 0, {});
    if (!r.ok) throw new Error(r.reason);
    expect(r.frame.nodes.find((n) => n.id === layer.id)?.kind).toBe('scene3d');
    const mine = r.skipped.filter((s) => s.layerId === layer.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.reason).toMatch(/no rendered pixels/);
  });
});
