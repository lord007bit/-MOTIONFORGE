/**
 * BUG-59: a frame whose picture did not change kept the previous frame's notes.
 *
 * The preview loop skips submitting a frame whose compiled signature equals the last one (nothing
 * to redraw) — and returned before publishing the new evaluation's `skipped` list. So a change
 * that alters the notes but not the pixels left the caption stale. Found by R8.3's e2e: pointing a
 * Noto Sans text layer at a missing font draws the same glyphs (the fallback is Noto Sans), so the
 * signature is unchanged, and the "drawn in Noto Sans" note never appeared. The reverse holds too:
 * choosing the font again must clear it.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createIdSource } from '@mf/core';
import { addLayer, createProject, type ProjectDocument } from '@mf/doc';
import { BUNDLED_FONTS, loadFontFromBytes } from '@mf/text';
import { effectCommands } from '../../apps/motionforge/src/commands/effectCommands.js';
import { createPreviewLoop } from '../../apps/motionforge/src/renderer/PreviewLoop.js';
import type { RendererClient } from '../../apps/motionforge/src/renderer/RendererClient.js';

const FONT_DIR = fileURLToPath(new URL('../../packages/foundation/text/fonts/', import.meta.url));
beforeAll(() => {
  for (const descriptor of BUNDLED_FONTS) {
    const file = (descriptor.url ?? '').split('/').pop() ?? '';
    loadFontFromBytes(descriptor.id, descriptor.family, new Uint8Array(readFileSync(`${FONT_DIR}${file}`)), descriptor.scripts);
  }
});

function textDoc(fontId: string): { doc: ProjectDocument; layerId: string } {
  const ids = createIdSource();
  const base = createProject({ name: 'Notes', ids, now: () => new Date('2026-12-03T00:00:00.000Z'), width: 320, height: 180 });
  const withLayer = addLayer(base, { ids, name: 'Title', kind: 'text' } as never);
  const layerId = withLayer.compositions[0]!.layers[0]!.id as string;
  const doc = effectCommands.setLayerText(withLayer, layerId, { text: 'Hello', fontId, fontSize: 60, lineHeight: 1.2, align: 'left', color: { r: 1, g: 1, b: 1, a: 1 } });
  return { doc, layerId };
}

describe('BUG-59: notes follow the evaluation even when the picture does not change', () => {
  it('a missing font drawn in the same face shows its note, and choosing the font again clears it', () => {
    const snapshots: { skippedLayers: readonly { layerId: string; reason: string }[]; lastSignature: string | null }[] = [];
    const client = { render: vi.fn() } as unknown as RendererClient;
    const loop = createPreviewLoop({ client, onSnapshot: (s) => { snapshots.push(s as never); } });
    const real = textDoc('noto-sans');
    loop.present(real.doc, 0);
    expect(client.render).toHaveBeenCalledTimes(1);
    expect(snapshots.at(-1)!.skippedLayers).toEqual([]);

    const missing = effectCommands.setLayerText(real.doc, real.layerId, { fontId: 'font-from-another-machine' });
    loop.present(missing, 0);
    expect(client.render, 'the same pixels: nothing new to draw').toHaveBeenCalledTimes(1);
    expect(snapshots.at(-1)!.skippedLayers.map((s) => s.reason)).toEqual(['The font “font-from-another-machine” is not available. It is drawn in Noto Sans until the font is available.']);

    loop.present(real.doc, 0);
    expect(client.render).toHaveBeenCalledTimes(1);
    expect(snapshots.at(-1)!.skippedLayers).toEqual([]);
  });
});
