/**
 * Frame signatures (R5): BUG-13 (32-bit collisions) and BUG-32 (text and particle nodes unsigned).
 *
 * The preview skips a frame whose signature equals the last one at the same frame number, and the
 * worker skips a plan whose signature equals the last one it drew. Two visibly different frames with
 * one signature are therefore a stale picture, with no recovery until something else changes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addLayer, createProject, type ProjectDocument, type TextContent } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import { evaluateFrame } from '@mf/eval';
import { frameSignature, signatureOfNode, type CompositionRefNode, type EvaluatedFrame, type GroupNode, type ParticleNode, type SolidNode } from '@mf/ir';
import { BUNDLED_FONTS, loadFontFromBytes } from '@mf/text';
import { effectCommands } from '../../apps/motionforge/src/commands/effectCommands.js';

const FONT_DIR = fileURLToPath(new URL('../../packages/foundation/text/fonts/', import.meta.url));
beforeAll(() => {
  for (const d of BUNDLED_FONTS) {
    loadFontFromBytes(d.id, d.family, new Uint8Array(readFileSync(`${FONT_DIR}${(d.url ?? '').split('/').pop() ?? ''}`)), d.scripts);
  }
});

const frameOf = (nodes: EvaluatedFrame['nodes']): EvaluatedFrame => ({
  irVersion: 2,
  frame: 0,
  timeSeconds: 0,
  width: 320,
  height: 180,
  background: { r: 0, g: 0, b: 0, a: 1 },
  nodes,
});

describe('BUG-13: the frame signature is wide enough not to collide on ordinary edits', () => {
  /**
   * A real pair, found by a birthday search over one solid's translation under the old 32-bit
   * FNV-1a signature (both hashed to `8a072634`). Moving a layer from one position to the other on
   * a paused frame left the first position on screen.
   */
  const solidAt = (tx: number, ty: number): SolidNode => ({
    kind: 'solid-rect',
    id: 'layer-1',
    rect: { x: 0, y: 0, width: 100, height: 100 },
    transform: { m: [1, 0, tx, 0, 1, ty, 0, 0, 1] },
    paint: { kind: 'solid', color: { r: 1, g: 0, b: 0, a: 1 } },
    opacity: 1,
  });

  it('the pair that collided under 32 bits has two signatures', () => {
    expect(frameSignature(frameOf([solidAt(128, 489)]))).not.toBe(frameSignature(frameOf([solidAt(307, 4)])));
  });

  it('is 64 bits', () => {
    expect(frameSignature(frameOf([solidAt(0, 0)]))).toMatch(/^[0-9a-f]{16}$/);
  });

  it('has no collision across 200 000 positions of one layer', () => {
    const seen = new Set<string>();
    for (let v = 0; v < 200_000; v += 1) seen.add(frameSignature(frameOf([solidAt(Math.floor(v / 1000), v % 1000)])));
    expect(seen.size).toBe(200_000);
  });
});

describe('BUG-32: text and particle nodes are part of the signature', () => {
  const CONTENT: TextContent = { text: 'Hello', fontId: 'noto-sans', fontSize: 80, lineHeight: 1.2, align: 'left', color: { r: 1, g: 1, b: 1, a: 1 } };

  function textDoc(overrides: Partial<TextContent>): ProjectDocument {
    const ids = sequentialIdSource();
    const withLayer = addLayer(createProject({ ids, name: 'T', width: 640, height: 360 }), { ids, name: 'Title', kind: 'text' } as never);
    const layerId = withLayer.compositions[0]!.layers[0]!.id as string;
    return effectCommands.setLayerText(withLayer, layerId, { ...CONTENT, ...overrides });
  }
  const signatureOf = (doc: ProjectDocument): string => {
    const r = evaluateFrame(doc, 0, {});
    if (!r.ok) throw new Error(r.reason);
    expect(r.frame.nodes.some((n) => n.kind === 'text')).toBe(true);
    return r.signature;
  };

  it('a text colour edit on the same frame changes the signature', () => {
    expect(signatureOf(textDoc({ color: { r: 1, g: 0, b: 0, a: 1 } }))).not.toBe(signatureOf(textDoc({})));
  });

  it('a text content edit changes the signature', () => {
    expect(signatureOf(textDoc({ text: 'Hellp' }))).not.toBe(signatureOf(textDoc({})));
  });

  it('a font size edit changes the signature', () => {
    expect(signatureOf(textDoc({ fontSize: 81 }))).not.toBe(signatureOf(textDoc({})));
  });

  it('an unchanged text layer keeps its signature (the dedupe still works)', () => {
    expect(signatureOf(textDoc({}))).toBe(signatureOf(textDoc({})));
  });

  const particles = (over: Partial<ParticleNode> = {}): ParticleNode => {
    const n = 3;
    const f = (...v: number[]) => Float32Array.from(v);
    return {
      kind: 'particle',
      id: 'p',
      transform: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      opacity: 1,
      masks: [],
      effects: [],
      blend: 'normal',
      count: n,
      x: f(1, 2, 3),
      y: f(4, 5, 6),
      size: f(2, 2, 2),
      rotation: f(0, 0, 0),
      opacityPerInstance: f(1, 1, 1),
      r: f(1, 1, 1),
      g: f(1, 1, 1),
      b: f(1, 1, 1),
      instanceIds: Int32Array.from([0, 1, 2]),
      budget: n,
      trails: null,
      bounds: { x: 0, y: 0, width: 10, height: 10 },
      ...over,
    };
  };

  it('a particle moving changes the signature', () => {
    expect(signatureOfNode(particles({ x: Float32Array.from([1, 2, 3.5]) }))).not.toBe(signatureOfNode(particles()));
  });

  it('a particle colour, size, opacity or budget change changes the signature', () => {
    const base = signatureOfNode(particles());
    expect(signatureOfNode(particles({ g: Float32Array.from([1, 0.5, 1]) }))).not.toBe(base);
    expect(signatureOfNode(particles({ size: Float32Array.from([2, 3, 2]) }))).not.toBe(base);
    expect(signatureOfNode(particles({ opacityPerInstance: Float32Array.from([1, 1, 0.2]) }))).not.toBe(base);
    expect(signatureOfNode(particles({ budget: 2 }))).not.toBe(base);
  });

  it('slots past `count` do not affect the signature (they are not drawn)', () => {
    const a = particles({ x: Float32Array.from([1, 2, 3, 99]) });
    const b = particles({ x: Float32Array.from([1, 2, 3, 7]) });
    expect(signatureOfNode(a)).toBe(signatureOfNode(b));
  });

  it('no node kind the evaluator emits is signed as unknown', () => {
    expect(signatureOfNode(particles())).not.toMatch(/^unknown:/);
  });
});

describe('BUG-37: everything a solid or a container draws is signed', () => {
  /**
   * The preview skips a frame whose signature equals the last one at the same frame, and the worker
   * skips a plan whose signature equals the last one drawn. A solid's masks, effects and blend, and
   * every child of a group or precomp, were outside the signature: editing them on a paused frame
   * left the old picture on screen.
   */
  const identity = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1] } as const;
  const solid = (extra: Partial<SolidNode> = {}): SolidNode => ({
    kind: 'solid-rect',
    id: 's',
    rect: { x: 0, y: 0, width: 10, height: 10 },
    transform: identity,
    paint: { kind: 'solid', color: { r: 1, g: 0, b: 0, a: 1 } },
    opacity: 1,
    ...extra,
  });
  const sig = (n: SolidNode | GroupNode | CompositionRefNode) => frameSignature(frameOf([n]));
  const blur = (radius: number) => [{ id: 'e', type: 'gaussian-blur' as const, enabled: true, opacity: 1, params: { radius } }];
  const rectMask = (feather: number) => [
    { id: 'm', mode: 'add' as const, inverted: false, feather, geometry: { kind: 'rect' as const, x: 0, y: 0, width: 5, height: 5, cornerRadius: 0 } },
  ];
  const group = (child: SolidNode): GroupNode => ({
    kind: 'group', id: 'g', transform: identity, opacity: 1, blend: 'normal', masks: [], effects: [], children: [child],
  });
  const ref = (child: SolidNode): CompositionRefNode => ({
    kind: 'composition-ref', id: 'r', compositionId: 'c2', width: 10, height: 10, transform: identity, opacity: 1, blend: 'normal', masks: [], effects: [], children: [child],
  } as unknown as CompositionRefNode);

  it("a solid's effect parameters change its signature", () => {
    expect(sig(solid({ effects: blur(2) }))).not.toBe(sig(solid({ effects: blur(9) })));
  });
  it("a solid's masks change its signature", () => {
    expect(sig(solid({ masks: rectMask(0) }))).not.toBe(sig(solid({ masks: rectMask(4) })));
  });
  it("a solid's blend mode changes its signature", () => {
    expect(sig(solid({ blend: 'normal' }))).not.toBe(sig(solid({ blend: 'screen' })));
  });
  it('a v1 solid (no masks, effects or blend) keeps the signature it always had', () => {
    expect(signatureOfNode(solid())).toBe(signatureOfNode(solid({ masks: [], effects: [], blend: 'normal' })));
    expect(signatureOfNode(solid())).toBe('s:rect:0,0,10,10:1.00000,0.00000,0.00000,1.00000:1.0000:1.0000,0.0000,0.0000,0.0000,1.0000,0.0000,0.0000,0.0000,1.0000');
  });
  it("a group's child content changes the group's signature, not just the child count", () => {
    const green = solid({ paint: { kind: 'solid', color: { r: 0, g: 1, b: 0, a: 1 } } });
    expect(sig(group(solid()))).not.toBe(sig(group(green)));
    expect(sig(group(solid()))).not.toBe(sig(group(solid({ effects: blur(3) }))));
  });
  it("a precomp's child content changes its signature", () => {
    expect(sig(ref(solid()))).not.toBe(sig(ref(solid({ opacity: 0.5 }))));
  });
});
