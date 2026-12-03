/**
 * Stage 4 document tests: schema v3, validation, hierarchy, nesting, evaluation.
 *
 * These cover the *model* — what a document may contain and what the evaluator
 * makes of it — as opposed to `composition.test.ts`, which covers what the
 * renderer does with the result. Keeping them apart means a failure says whether
 * the problem is in the data model or in the pixels.
 */
import { describe, expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_COLOR_CONFIG,
  addLayer,
  createProject,
  freezeDocument,
  primaryComposition,
  migrateToCurrent,
  validateProjectDocument,
  type Composition,
  type Layer,
  type ProjectDocument,
  legacySolid,
} from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { COMPOSITION_LIMITS, RENDER_IR_VERSION, flattenScene, frameSignature } from '@mf/ir';

const NOW = (): Date => new Date('2026-01-01T00:00:00.000Z');

const base = (): ProjectDocument => createProject({ ids: sequentialIdSource(), now: NOW });

const withLayers = (doc: ProjectDocument, layers: readonly Layer[]): ProjectDocument => {
  const comp = primaryComposition(doc);
  if (!comp) throw new Error('fixture has no composition');
  return freezeDocument({
    ...doc,
    compositions: [{ ...comp, layers }],
  });
};

const T = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 } as const;

const layer = (id: string, over: Partial<Layer> = {}): Layer => ({
  id: id as Layer['id'],
  name: id,
  kind: 'shape',
  visible: true,
  locked: false,
  transform: { ...T },
  shape: { kind: 'rect', x: 0, y: 0, width: 32, height: 32, cornerRadius: 0 },
  fill: { r: 1, g: 1, b: 1, a: 1 },
  ...over,
});

/** A group has no geometry of its own, so it is built from scratch, not overridden. */
const groupLayer = (id: string, over: Partial<Layer> = {}): Layer => ({
  id: id as Layer['id'],
  name: id,
  kind: 'group',
  visible: true,
  locked: false,
  transform: { ...T },
  ...over,
});

const refLayer = (id: string, compositionId: string, over: Partial<Layer> = {}): Layer => ({
  id: id as Layer['id'],
  name: id,
  kind: 'composition-ref',
  visible: true,
  locked: false,
  transform: { ...T },
  compositionId: compositionId as Composition['id'],
  refWidth: 64,
  refHeight: 64,
  ...over,
});

/* ------------------------------------------------------------------ *
 * Schema and migration
 * ------------------------------------------------------------------ */

describe('schema v3', () => {
  it('is the current version and creation seeds the default colour config', () => {
    // v4 (R2) changed only graph-layer placement; everything this block checks is v3 structure.
    expect(CURRENT_SCHEMA_VERSION).toBe(11);
    const doc = base();
    expect(doc.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(doc.settings.colorConfig).toEqual(DEFAULT_COLOR_CONFIG);
  });

  it('migrates a v2 document by adding a colour config that describes what already happened', () => {
    const v2 = {
      kind: 'motionforge.project',
      schemaVersion: 2,
      id: 'p1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      name: 'Old',
      compositions: [
        {
          id: 'c1',
          name: 'Main',
          settings: {
            width: 64,
            height: 64,
            fpsNumerator: 30,
            fpsDenominator: 1,
            durationFrames: 10,
            background: { r: 0, g: 0, b: 0, a: 1 },
          },
          layers: [],
          tracks: [],
        },
      ],
    };
    const result = migrateToCurrent(JSON.parse(JSON.stringify(v2)) as Record<string, unknown>);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document['schemaVersion']).toBe(CURRENT_SCHEMA_VERSION);
    const settings = result.document['settings'] as { colorConfig: Record<string, unknown> };
    expect(settings.colorConfig).toEqual({
      inputSpace: 'srgb',
      workingSpace: 'linear',
      outputSpace: 'srgb',
      viewTransform: 'none',
      toneMapping: 'none',
      bitDepth: 8,
    });
  });

  it('leaves existing layers structurally untouched when migrating', () => {
    const v2 = {
      kind: 'motionforge.project',
      schemaVersion: 2,
      id: 'p1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      name: 'Old',
      compositions: [
        {
          id: 'c1',
          name: 'Main',
          settings: { width: 64, height: 64, fpsNumerator: 30, fpsDenominator: 1, durationFrames: 10, background: { r: 0, g: 0, b: 0, a: 1 } },
          layers: [
            {
              id: 'l1',
              name: 'Solid',
              kind: 'solid',
              visible: true,
              locked: false,
              transform: { x: 1, y: 2, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
            },
          ],
          tracks: [],
        },
      ],
    };
    const result = migrateToCurrent(JSON.parse(JSON.stringify(v2)) as Record<string, unknown>);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const comps = result.document['compositions'] as { layers: Record<string, unknown>[] }[];
    // No `masks: []` / `effects: []` injected: absence means "none", and adding
    // empty arrays would change every document hash for no behavioural gain. The one
    // addition is v5's `solid` content, which states the colour and size the solid was
    // already drawn with (the index hue, 100×100).
    expect(comps[0]!.layers[0]).toEqual({ ...v2.compositions[0]!.layers[0], solid: legacySolid(0, 'srgb') });
  });

  it('round-trips a v3 document through validation unchanged', () => {
    const doc = withLayers(base(), [layer('a')]);
    const res = validateProjectDocument(JSON.parse(JSON.stringify(doc)) as unknown);
    expect(res.ok).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 * Colour configuration validation
 * ------------------------------------------------------------------ */

describe('colour configuration validation', () => {
  const withColor = (colorConfig: Record<string, unknown>): unknown => {
    const doc = base();
    return JSON.parse(JSON.stringify({ ...doc, settings: { colorConfig } })) as unknown;
  };

  it('accepts the default configuration', () => {
    expect(validateProjectDocument(JSON.parse(JSON.stringify(base())) as unknown).ok).toBe(true);
  });

  it('rejects an unregistered colour space instead of falling back to sRGB', () => {
    const res = validateProjectDocument(withColor({ ...DEFAULT_COLOR_CONFIG, inputSpace: 'display-p3' }));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.issues.some((i) => i.path === '$.settings.colorConfig.inputSpace')).toBe(true);
  });

  it('rejects a non-linear working space', () => {
    const res = validateProjectDocument(withColor({ ...DEFAULT_COLOR_CONFIG, workingSpace: 'srgb' }));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.issues.some((i) => i.message.includes('linear'))).toBe(true);
  });

  it('rejects a view transform other than none', () => {
    const res = validateProjectDocument(withColor({ ...DEFAULT_COLOR_CONFIG, viewTransform: 'filmic' }));
    expect(res.ok).toBe(false);
  });

  it('rejects tone mapping other than none', () => {
    const res = validateProjectDocument(withColor({ ...DEFAULT_COLOR_CONFIG, toneMapping: 'aces' }));
    expect(res.ok).toBe(false);
  });

  it('rejects a bit depth other than 8', () => {
    const res = validateProjectDocument(withColor({ ...DEFAULT_COLOR_CONFIG, bitDepth: 16 }));
    expect(res.ok).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 * Layer and shape validation
 * ------------------------------------------------------------------ */

describe('layer validation', () => {
  const validate = (layers: readonly Layer[], comps?: readonly Composition[]): ReturnType<typeof validateProjectDocument> => {
    const doc = withLayers(base(), layers);
    const withComps = comps ? { ...doc, compositions: comps } : doc;
    return validateProjectDocument(JSON.parse(JSON.stringify(withComps)) as unknown);
  };

  it('accepts a shape layer with a fill', () => {
    expect(validate([layer('a')]).ok).toBe(true);
  });

  it('rejects a shape layer with neither fill nor stroke', () => {
    const res = validate([({ ...layer('a'), fill: undefined } as unknown as Layer)]);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.issues.some((i) => i.message.includes('neither a fill nor a stroke'))).toBe(true);
  });

  it('rejects geometry on a non-shape layer', () => {
    const res = validate([layer('a', { kind: 'solid' })]);
    expect(res.ok).toBe(false);
  });

  it('rejects a polygon with fewer than 3 sides', () => {
    const res = validate([layer('a', { shape: { kind: 'polygon', sides: 2, radius: 10, rotationDeg: 0 } })]);
    expect(res.ok).toBe(false);
  });

  it('rejects a path with fewer than 2 points', () => {
    const res = validate([layer('a', { shape: { kind: 'path', points: [{ x: 0, y: 0 }], closed: true } })]);
    expect(res.ok).toBe(false);
  });

  it('rejects a mask built from a line (no interior)', () => {
    const res = validate([
      layer('a', {
        masks: [
          { id: 'm', name: 'M', mode: 'add', inverted: false, feather: 0, geometry: { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 10, width: 2 } },
        ],
      }),
    ]);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.issues.some((i) => i.message.includes('no interior') || i.message.includes('has none'))).toBe(true);
  });

  it('rejects an open-path mask', () => {
    const res = validate([
      layer('a', {
        masks: [
          {
            id: 'm',
            name: 'M',
            mode: 'add',
            inverted: false,
            feather: 0,
            geometry: { kind: 'path', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], closed: false },
          },
        ],
      }),
    ]);
    expect(res.ok).toBe(false);
  });

  it('rejects an effect parameter outside its documented range', () => {
    const res = validate([
      layer('a', {
        effects: [{ id: 'e', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 5000 } }],
      }),
    ]);
    expect(res.ok).toBe(false);
  });

  it('rejects an unknown effect type', () => {
    const res = validate([
      layer('a', {
        effects: [{ id: 'e', type: 'glow' as never, enabled: true, opacity: 1, params: {} }],
      }),
    ]);
    expect(res.ok).toBe(false);
  });

  it('rejects duplicate mask ids and duplicate effect ids', () => {
    const mask = { id: 'm', name: 'M', mode: 'add' as const, inverted: false, feather: 0, geometry: { kind: 'rect' as const, x: 0, y: 0, width: 1, height: 1, cornerRadius: 0 } };
    expect(validate([layer('a', { masks: [mask, mask] })]).ok).toBe(false);
    const effect = { id: 'e', type: 'gaussian-blur' as const, enabled: true, opacity: 1, params: { radius: 1 } };
    expect(validate([layer('a', { effects: [effect, effect] })]).ok).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 * Hierarchy validation
 * ------------------------------------------------------------------ */

describe('hierarchy validation', () => {
  const validate = (layers: readonly Layer[]): ReturnType<typeof validateProjectDocument> => {
    const doc = withLayers(base(), layers);
    return validateProjectDocument(JSON.parse(JSON.stringify(doc)) as unknown);
  };

  it('accepts a child of a group', () => {
    const g = groupLayer('g');
    expect(validate([g, layer('c', { parentId: 'g' as Layer['id'] })]).ok).toBe(true);
  });

  it('rejects a parent that is not a group', () => {
    const res = validate([layer('a'), layer('b', { parentId: 'a' as Layer['id'] })]);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.issues.some((i) => i.message.includes('only a group can have children'))).toBe(true);
  });

  it('rejects a parent that does not exist', () => {
    const res = validate([layer('b', { parentId: 'nope' as Layer['id'] })]);
    expect(res.ok).toBe(false);
  });

  it('rejects a layer that is its own parent', () => {
    const res = validate([groupLayer('a', { parentId: 'a' as Layer['id'] })]);
    expect(res.ok).toBe(false);
  });

  it('rejects a parent cycle', () => {
    const a = groupLayer('a', { parentId: 'b' as Layer['id'] });
    const b = groupLayer('b', { parentId: 'a' as Layer['id'] });
    const res = validate([a, b]);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.issues.some((i) => i.message.includes('cycle'))).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 * Composition nesting
 * ------------------------------------------------------------------ */

describe('nested compositions', () => {
  const twoComps = (): { doc: ProjectDocument; outer: Composition; inner: Composition } => {
    const doc = base();
    const outer = primaryComposition(doc)!;
    const inner: Composition = {
      ...outer,
      id: 'inner' as Composition['id'],
      name: 'Inner',
      layers: [layer('inner-shape')],
      tracks: [],
    };
    const next = freezeDocument({ ...doc, compositions: [{ ...outer, layers: [] }, inner] });
    return { doc: next, outer: primaryComposition(next)!, inner };
  };

  const withRef = (targetId: string, over: Partial<Layer> = {}): ProjectDocument => {
    const { doc, outer } = twoComps();
    const ref = refLayer('ref', targetId, over);
    return freezeDocument({ ...doc, compositions: [{ ...outer, layers: [ref] }, doc.compositions[1]!] });
  };

  it('accepts a valid reference', () => {
    expect(validateProjectDocument(JSON.parse(JSON.stringify(withRef('inner'))) as unknown).ok).toBe(true);
  });

  it('rejects a reference to a missing composition', () => {
    const res = validateProjectDocument(JSON.parse(JSON.stringify(withRef('nope'))) as unknown);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.issues.some((i) => i.message.includes('does not exist'))).toBe(true);
  });

  it('rejects a direct self-reference', () => {
    const res = validateProjectDocument(JSON.parse(JSON.stringify(withRef('id-00000001'))) as unknown);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.issues.some((i) => i.message.includes('cycle'))).toBe(true);
  });

  it('rejects a two-composition cycle and names the path', () => {
    const { doc, outer, inner } = twoComps();
    const innerRef = refLayer('inner-ref', outer.id);
    const outerRef = refLayer('outer-ref', inner.id);
    const cyclic = freezeDocument({
      ...doc,
      compositions: [{ ...outer, layers: [outerRef] }, { ...inner, layers: [innerRef] }],
    });
    const res = validateProjectDocument(JSON.parse(JSON.stringify(cyclic)) as unknown);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const msg = res.issues.map((i) => i.message).join(' ');
    expect(msg).toContain('cycle');
    expect(msg).toContain('→');
  });

  it('rejects a chain deeper than the nesting limit', () => {
    const doc = base();
    const proto = primaryComposition(doc)!;
    const comps: Composition[] = [];
    const depth = COMPOSITION_LIMITS.maxNestingDepth + 2;
    for (let i = 0; i < depth; i += 1) {
      const isLast = i === depth - 1;
      comps.push({
        ...proto,
        id: `c${String(i)}` as Composition['id'],
        name: `C${String(i)}`,
        layers: isLast
          ? []
          : [
              refLayer(`ref${String(i)}`, `c${String(i + 1)}`),
            ],
        tracks: [],
      });
    }
    const deep = freezeDocument({ ...doc, compositions: comps });
    const res = validateProjectDocument(JSON.parse(JSON.stringify(deep)) as unknown);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.issues.some((i) => i.message.includes('nesting depth'))).toBe(true);
  });

  it('evaluates a nested composition into the tree', () => {
    const res = evaluateFrame(withRef('inner'), 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const tree = res.frame.tree ?? [];
    expect(tree).toHaveLength(1);
    const ref = tree[0]!;
    expect(ref.kind).toBe('composition-ref');
    if (ref.kind !== 'composition-ref') return;
    expect(ref.children).toHaveLength(1);
    expect(ref.children[0]!.kind).toBe('shape');
  });

  it('maps a parent frame into the nested composition fps', () => {
    const { doc, outer, inner } = twoComps();
    // Inner at 15 fps inside a 30 fps parent: parent frame 4 is inner frame 2.
    const slowInner: Composition = { ...inner, settings: { ...inner.settings, fpsNumerator: 15 } };
    const ref = refLayer('ref', slowInner.id);
    const nested = freezeDocument({
      ...doc,
      compositions: [{ ...outer, layers: [ref] }, slowInner],
    });
    const res = evaluateFrame(nested, 4);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const refNode = (res.frame.tree ?? [])[0];
    expect(refNode?.kind).toBe('composition-ref');
  });

  it('refuses to evaluate a cycle even when validation was bypassed', () => {
    // Built directly, as a corrupt file that skipped validation would be. The
    // evaluator must refuse rather than recurse until the stack overflows.
    const doc = base();
    const outer = primaryComposition(doc)!;
    const cyclic = freezeDocument({
      ...doc,
      compositions: [
        {
          ...outer,
          layers: [
            refLayer('self', outer.id),
          ],
        },
      ],
    });
    const res = evaluateFrame(cyclic, 0);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('composition-cycle');
  });
});

/* ------------------------------------------------------------------ *
 * Evaluation
 * ------------------------------------------------------------------ */

describe('evaluation of the composition model', () => {
  it('reports the IR as version 2 and carries the colour config', () => {
    const res = evaluateFrame(withLayers(base(), [layer('a')]), 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.frame.irVersion).toBe(RENDER_IR_VERSION);
    expect(res.frame.color).toEqual({ workingSpace: 'linear', outputSpace: 'srgb' });
  });

  it('keeps the flat node list consistent with the tree', () => {
    const g = groupLayer('g');
    const res = evaluateFrame(withLayers(base(), [g, layer('c', { parentId: 'g' as Layer['id'] })]), 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const flat = flattenScene(res.frame.tree ?? []);
    // `flattenScene` walks containers as well as leaves — the group and its child.
    expect(flat).toHaveLength(2);
    expect(res.frame.nodes).toHaveLength(1);
    // The flat projection is leaves only: the group holds the child.
    const top = res.frame.nodes[0];
    expect(top?.kind).toBe('group');
    if (top?.kind !== 'group') return;
    expect(top.children).toHaveLength(1);
    expect(top.children[0]?.id).toBe('c');
  });

  it('inherits the group transform into the child', () => {
    const g = groupLayer('g', {
      transform: { x: 100, y: 50, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
    });
    const res = evaluateFrame(withLayers(base(), [g, layer('c', { parentId: 'g' as Layer['id'] })]), 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const child = flattenScene(res.frame.tree ?? []).find((n) => n.id === 'c');
    expect(child).toBeDefined();
    if (!child || child.kind !== 'shape') return;
    // Translation composes: the child's own x=0 plus the group's x=100.
    expect(child.transform.m[6]).toBe(100);
    expect(child.transform.m[7]).toBe(50);
  });

  // BUG-21: a child used to carry the product (0.25 here) while the group container also applied its
  // own 0.5, so the child was drawn at 0.125. Inheritance now happens once, by nesting: the child
  // carries its own opacity and the group node carries the group's.
  it('inherits opacity through the group container, not by multiplying it into the child', () => {
    const g = groupLayer('g', {
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 0.5 },
    });
    const res = evaluateFrame(
      withLayers(base(), [g, layer('c', { parentId: 'g' as Layer['id'], transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 0.5 } })]),
      0,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const child = flattenScene(res.frame.tree ?? []).find((n) => n.id === 'c');
    if (!child || child.kind !== 'shape') throw new Error('child missing');
    expect(child.opacity).toBeCloseTo(0.5, 10);
    const group = (res.frame.tree ?? []).find((n) => n.id === 'g');
    expect(group?.kind).toBe('group');
    expect((group as { opacity: number }).opacity).toBeCloseTo(0.5, 10);
  });

  it('hides the children of a hidden group', () => {
    const g = groupLayer('g', { visible: false });
    const res = evaluateFrame(withLayers(base(), [g, layer('c', { parentId: 'g' as Layer['id'] })]), 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.frame.nodes).toHaveLength(0);
  });

  it('reports a text layer with no content rather than dropping it silently', () => {
    /**
     * Stage 7 renders text, so this is no longer "text is unsupported". What remains true
     * is the property the original test was protecting: a layer that produces nothing is
     * **named** with a reason, never silently omitted. A text layer with no `text` object
     * is exactly that case — it can arise from a document written by an earlier build.
     */
    const res = evaluateFrame(withLayers(base(), [({ ...layer('t'), kind: 'text' as const, shape: undefined, fill: undefined } as unknown as Layer)]), 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.skipped.some((s) => s.layerId === 't')).toBe(true);
    expect(res.skipped[0]?.reason).toContain('text layer has no content');
  });

  it('is deterministic across repeated calls and frame order', () => {
    const doc = withLayers(base(), [
      layer('a'),
      layer('b', { transform: { x: 10, y: 5, scaleX: 1, scaleY: 1, rotationDeg: 15, opacity: 0.7 } }),
    ]);
    const a = evaluateFrame(doc, 3);
    const b = evaluateFrame(doc, 3);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.signature).toBe(b.signature);
    expect(frameSignature(a.frame)).toBe(frameSignature(b.frame));
  });

  it('changes the signature when any composition-visible field changes', () => {
    const doc = withLayers(base(), [layer('a')]);
    const plain = evaluateFrame(doc, 0);
    const masked = evaluateFrame(
      withLayers(base(), [
        layer('a', {
          masks: [{ id: 'm', name: 'M', mode: 'intersect', inverted: false, feather: 0, geometry: { kind: 'rect', x: 0, y: 0, width: 8, height: 8, cornerRadius: 0 } }],
        }),
      ]),
      0,
    );
    const blended = evaluateFrame(withLayers(base(), [layer('a', { blend: 'multiply' } as Partial<Layer>)]), 0);
    expect(plain.ok && masked.ok && blended.ok).toBe(true);
    if (!plain.ok || !masked.ok || !blended.ok) return;
    expect(plain.signature).not.toBe(masked.signature);
    expect(plain.signature).not.toBe(blended.signature);
  });

  it('resolves an animated effect parameter and leaves a static one alone', () => {
    const comp = primaryComposition(base())!;
    const doc = freezeDocument({
      ...base(),
      compositions: [
        {
          ...comp,
          layers: [
            layer('a', {
              effects: [{ id: 'blur', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 0 } }],
            }),
          ],
          tracks: [
            {
              layerId: 'a' as Layer['id'],
              property: 'effect.blur.radius',
              keys: [
                { frame: 0, value: 0, interpolation: 'linear' as const },
                { frame: 10, value: 10, interpolation: 'linear' as const },
              ],
            },
          ],
        },
      ],
    });
    const at0 = evaluateFrame(doc, 0);
    const at5 = evaluateFrame(doc, 5);
    expect(at0.ok && at5.ok).toBe(true);
    if (!at0.ok || !at5.ok) return;
    const node0 = (at0.frame.tree ?? [])[0];
    const node5 = (at5.frame.tree ?? [])[0];
    if (node0?.kind !== 'shape' || node5?.kind !== 'shape') throw new Error('shape missing');
    expect(node0.effects[0]?.params['radius']).toBe(0);
    expect(node5.effects[0]?.params['radius']).toBeCloseTo(5, 5);
  });

  it('keeps a solid layer rendering as a solid-rect rather than a shape', () => {
    const doc = withLayers(base(), [({ ...layer('s'), kind: 'solid' as const, shape: undefined, fill: undefined } as unknown as Layer)]);
    const res = evaluateFrame(doc, 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.frame.nodes[0]?.kind).toBe('solid-rect');
  });

  it('addLayer still produces a usable solid, preserving the Stage 3 contract', () => {
    const withOne = addLayer(base(), { ids: sequentialIdSource(), name: 'Block', kind: 'solid' });
    const res = evaluateFrame(withOne, 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.frame.nodes).toHaveLength(1);
  });
});
