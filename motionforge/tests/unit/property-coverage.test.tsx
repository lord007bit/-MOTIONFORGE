/** @vitest-environment jsdom */
/**
 * R4 acceptance: "every registry property can be keyed from the UI; a property-coverage test fails
 * if a registry entry is unreachable."
 *
 * For a layer of every kind — plus a shape carrying every effect in the catalogue and a mask of
 * every geometry — this renders the real property tree with the real commands behind it, and for
 * **every** entry `propertiesOf` returns:
 *   1. finds its row (expanding its group the way a user would),
 *   2. turns on its stopwatch, and checks the document now has a key for exactly that path at the
 *      playhead, holding the value the property showed,
 *   3. edits its value at another frame, and checks that wrote a second key.
 * It also checks the tree shows nothing the registry does not list.
 *
 * The coverage report `docs/renovation/R4_PROPERTY_COVERAGE.md` is built from what this test
 * actually exercised. The last test compares it with the committed file, so the report cannot go
 * stale. Regenerate it with `MF_WRITE_COVERAGE=1 npx vitest run tests/unit/property-coverage.test.tsx`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CAMERA, DEFAULT_GEOMETRY, DEFAULT_LIGHT, DEFAULT_MATERIAL, DEFAULT_SCENE_3D, addLayer, createProject, type Composition, type Layer, type ProjectDocument, type ShapeGeometry } from '@mf/doc';
import { EFFECT_CATALOGUE, propertiesOf, sameValue, type PropertySpec } from '@mf/anim';
import { PropertyTree } from '../../apps/motionforge/src/features/workspace/PropertyTree.js';
import { propertyCommands, propertyGroups, propertyValueAt } from '../../apps/motionforge/src/commands/propertyCommands.js';
import { defaultEffect, defaultGeometry } from '../../apps/motionforge/src/commands/effectCommands.js';

afterEach(cleanup);

const RED = { r: 1, g: 0, b: 0, a: 1 };
const GEOMETRIES: ShapeGeometry['kind'][] = ['rect', 'ellipse', 'polygon', 'line', 'path'];

function withLayer(extra: Partial<Layer> & Pick<Layer, 'kind'>): ProjectDocument {
  const base = addLayer(createProject(), { kind: 'solid', name: 'L', ids: { next: () => 'L1' } } as never);
  const comp = base.compositions[0]!;
  const { solid: _s, ...plain } = comp.layers[0]!;
  const layer = { ...(extra.kind === 'solid' ? comp.layers[0]! : plain), ...extra } as Layer;
  return { ...base, compositions: [{ ...comp, layers: [layer] }] };
}

/** Every layer kind, and between them every effect type and every mask geometry. */
const CASES: Record<string, () => ProjectDocument> = {
  solid: () => withLayer({ kind: 'solid' }),
  shape: () => withLayer({
    kind: 'shape',
    shape: defaultGeometry('rect'),
    fill: RED,
    stroke: { color: RED, width: 2 },
    masks: GEOMETRIES.map((g, i) => ({ id: `mask-${String(i + 1)}`, name: '', mode: 'intersect' as const, inverted: false, feather: 0, geometry: defaultGeometry(g) })),
    effects: EFFECT_CATALOGUE.map((e, i) => defaultEffect(e.type, `fx-${String(i + 1)}`)),
  }),
  text: () => withLayer({ kind: 'text', text: { text: 'Hi', fontId: 'inter', fontSize: 40, lineHeight: 1.2, align: 'left', color: RED } } as never),
  group: () => withLayer({ kind: 'group' }),
  image: () => withLayer({ kind: 'image', imageAssetId: 'a1' } as never),
  'composition-ref': () => withLayer({ kind: 'composition-ref' }),
  particle: () => withLayer({ kind: 'particle' }),
  // R6.4: a scene with every target kind, and both camera kinds.
  scene3d: () => withLayer({
    kind: 'scene3d',
    scene: {
      ...DEFAULT_SCENE_3D,
      objects: [{ id: 'cube', name: 'Cube', primitive: 'box', geometry: DEFAULT_GEOMETRY, material: DEFAULT_MATERIAL, transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }, visible: true, castShadow: true, receiveShadow: true, parentId: null }],
      lights: [{ id: 'key', name: 'Key light', light: DEFAULT_LIGHT, transform: { position: [3, 5, 4], rotationDeg: [0, 0, 0], scale: [1, 1, 1] }, visible: true }],
      cameras: [
        { id: 'cam', name: 'Camera', camera: DEFAULT_CAMERA, transform: { position: [0, 0, 5], rotationDeg: [0, 0, 0], scale: [1, 1, 1] } },
        { id: 'top', name: 'Top', camera: { ...DEFAULT_CAMERA, kind: 'orthographic' }, transform: { position: [0, 8, 0], rotationDeg: [-90, 0, 0], scale: [1, 1, 1] } },
      ],
    },
  } as never),
};

/** A tiny host: the document is state, and every tree callback runs the real command. */
function Host({ initial, frame, onDoc }: { initial: ProjectDocument; frame: { current: number }; onDoc: (d: ProjectDocument) => void }) {
  const [doc, setDoc] = useStateRef(initial, onDoc);
  const comp = doc.compositions[0]!;
  const layer = comp.layers[0]!;
  const apply = (e: { doc: ProjectDocument } | null) => { if (e) setDoc(e.doc); };
  return (
    <PropertyTree
      groups={propertyGroups(doc, comp, layer, frame.current)}
      frame={frame.current}
      inputSpace="srgb"
      onToggleKey={(p) => { apply(propertyCommands.toggleKey(doc, comp.id, layer.id, p, frame.current)); }}
      onSetAnimated={(p, on) => { apply(propertyCommands.setAnimated(doc, comp.id, layer.id, p, frame.current, on)); }}
      onSetValue={(p, v) => { apply(propertyCommands.setValue(doc, comp.id, layer.id, p, frame.current, v)); }}
      onSeek={() => {}}
    />
  );
}

import { useState } from 'react';
function useStateRef(initial: ProjectDocument, onDoc: (d: ProjectDocument) => void): [ProjectDocument, (d: ProjectDocument) => void] {
  const [doc, set] = useState(initial);
  return [doc, (d) => { onDoc(d); set(d); }];
}

const keysOf = (doc: ProjectDocument, path: string): number[] => {
  const comp: Composition = doc.compositions[0]!;
  const scalar = comp.tracks.find((t) => t.property === path)?.keys.map((k) => k.frame);
  const typed = comp.typedTracks?.find((t) => t.property === path)?.keys.map((k) => k.frame);
  return scalar ?? typed ?? [];
};

/** A value different from `v` and inside the spec's range. */
function another(spec: PropertySpec, v: number | readonly number[]): number | number[] {
  const bump = (x: number) => {
    const step = spec.step ?? 1;
    const up = x + step;
    return spec.max !== undefined && up > spec.max ? x - step : up;
  };
  if (typeof v === 'number') return bump(v);
  if (spec.type === 'color') return v.map((c, i) => (i === 0 ? (c > 0.5 ? 0.2 : 0.8) : c));
  return v.map(bump);
}

/** Type a value into the row's editor, as a user would. */
function editRow(row: HTMLElement, spec: PropertySpec, value: number | number[]) {
  if (spec.type === 'color') {
    const v = value as number[];
    const hex = `#${v.slice(0, 3).map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`;
    const input = within(row).getByRole('textbox');
    fireEvent.change(input, { target: { value: hex } });
    fireEvent.blur(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    return;
  }
  const boxes = within(row).getAllByRole('spinbutton');
  const values = typeof value === 'number' ? [value] : value;
  boxes.forEach((box, i) => {
    fireEvent.change(box, { target: { value: String(values[i]) } });
    fireEvent.blur(box);
  });
}

const covered: { kind: string; group: string; label: string; path: string; type: string }[] = [];

describe('property coverage: every registry entry is reachable and keyable from the property tree', () => {
  for (const [kind, make] of Object.entries(CASES)) {
    it(`${kind}: every property can be animated and keyed`, () => {
      const initial = make();
      const layer = initial.compositions[0]!.layers[0]!;
      const specs = propertiesOf(layer);
      expect(specs.length).toBeGreaterThan(0);
      let doc = initial;
      const frame = { current: 0 };
      const { rerender } = render(<Host initial={initial} frame={frame} onDoc={(d) => { doc = d; }} />);

      // Nothing the registry does not list.
      const expandAll = () => {
        for (const toggle of screen.getByTestId('property-tree').querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')) {
          act(() => { fireEvent.click(toggle); });
        }
      };
      expandAll();
      const shownPaths = [...screen.getByTestId('property-tree').querySelectorAll('[data-path]')].map((e) => e.getAttribute('data-path'));
      expect(shownPaths).toEqual(specs.map((s) => s.path));

      for (const spec of specs) {
        frame.current = 0;
        rerender(<Host initial={initial} frame={frame} onDoc={(d) => { doc = d; }} />);
        const row = screen.getByTestId(`property-row-${spec.path}`);
        const group = specs.find((s) => s.path === spec.path)!.group;
        const before = doc;
        const shown = propertyValueAt(before, before.compositions[0]!, before.compositions[0]!.layers[0]!, spec, 0);

        // 1. Stopwatch on: one key, at the playhead, holding the value shown.
        act(() => { fireEvent.click(within(row).getByRole('button', { name: `Animate ${group} ${spec.label}` })); });
        expect(keysOf(doc, spec.path), `${kind} ${spec.path}: stopwatch`).toEqual([0]);
        const after = doc.compositions[0]!;
        expect(sameValue(propertyValueAt(doc, after, after.layers[0]!, spec, 0), shown)).toBe(true);

        // 2. An edit at another frame keys it there.
        frame.current = 10;
        rerender(<Host initial={initial} frame={frame} onDoc={(d) => { doc = d; }} />);
        const row10 = screen.getByTestId(`property-row-${spec.path}`);
        editRow(row10, spec, another(spec, shown));
        expect(keysOf(doc, spec.path), `${kind} ${spec.path}: edit at frame 10`).toEqual([0, 10]);

        covered.push({ kind, group, label: spec.label, path: spec.path, type: spec.type });
      }
    });
  }

  it('covers colour, vec2 and scalar properties, every effect parameter and every mask geometry', () => {
    const types = new Set(covered.map((c) => c.type));
    expect(types).toEqual(new Set(['scalar', 'vec2', 'color']));
    for (const e of EFFECT_CATALOGUE) {
      for (const p of e.params) {
        // A switch (gradient-ramp shape) is chosen, not animated, so it is deliberately absent.
        const animatable = p.options === undefined;
        expect(covered.some((c) => c.group === e.label && c.label === p.label), `${e.label} › ${p.label}`).toBe(animatable);
      }
      // R5.4: every effect colour (drop shadow, ramp, fill, tint) is animatable too.
      for (const c of e.colors ?? []) expect(covered.some((x) => x.group === e.label && x.label === c.label && x.type === 'color'), `${e.label} › ${c.label}`).toBe(true);
    }
    expect(covered.filter((c) => c.path.startsWith('mask.')).length).toBeGreaterThanOrEqual(GEOMETRIES.length);
  });

  it('the committed coverage report matches what was exercised', () => {
    const lines = [
      '# R4 — animatable property coverage',
      '',
      'Generated by `tests/unit/property-coverage.test.tsx` from the properties it actually reached in the',
      'property tree, animated with the stopwatch and keyed by editing at a second frame. Do not edit by hand:',
      'run `MF_WRITE_COVERAGE=1 npx vitest run tests/unit/property-coverage.test.tsx`.',
      '',
      `**${String(covered.length)} properties across ${String(Object.keys(CASES).length)} layer kinds, all reachable and keyable (${String(covered.length)}/${String(covered.length)}).** The test fails if any registry entry of these layers is missing from the tree or cannot be keyed.`,
      '',
      '| Layer kind | Group | Property | Path | Type | Reached | Stopwatch key | Keyed by edit |',
      '|---|---|---|---|---|---|---|---|',
      ...covered.map((c) => `| ${c.kind} | ${c.group} | ${c.label} | \`${c.path}\` | ${c.type} | ✓ | ✓ | ✓ |`),
      '',
      'The shape layer carries every effect in `EFFECT_CATALOGUE` and a mask of every geometry kind, so every',
      'effect parameter, effect colour and mask property is in the table — except a switch (Gradient Ramp › Shape), which',
      'is chosen rather than animated. 3D scene objects are keyed in the 3D panel (R6), not here.',
      '',
    ];
    const report = lines.join('\n');
    const file = 'docs/renovation/R4_PROPERTY_COVERAGE.md';
    if (process.env['MF_WRITE_COVERAGE']) writeFileSync(file, report);
    expect(readFileSync(file, 'utf8')).toBe(report);
  });
});
