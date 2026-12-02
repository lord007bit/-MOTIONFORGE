/**
 * The first-run sample project.
 *
 * ## Why this exists, and what it is not
 *
 * The brief asks for a real first-run experience, explicitly *not* a tour. A tour is words about
 * controls; this is a document. Opening it puts a user in front of a composition that already has
 * a shape with keyframes, a text layer and a colour — then every panel in the product has something
 * true to show, and every capability it demonstrates (scrub, retime, re-colour, export) works
 * because it is the same engine as any other project.
 *
 * It is **not** a special mode. The document it produces is an ordinary `ProjectDocument`: it is
 * editable, undoable, saveable, packageable and exportable, and nothing in the UI knows it started
 * as a sample. There is no "sample mode" flag and no locked layers.
 *
 * ## Determinism
 *
 * Ids and the timestamp are fixed, exactly as in `demos.ts`, so two builds of this function produce
 * byte-identical documents. That is what lets a test assert on the sample's contents, and it is why
 * `createProject` takes `ids` and `now` at all.
 */
import {
  addLayer,
  createProject,
  primaryComposition,
  type ProjectDocument,
} from '@mf/doc';
import { effectCommands } from '../commands/effectCommands.js';
import { animCommands } from '../commands/animCommands.js';

export const SAMPLE_PROJECT_NAME = 'Sample — Animated title';

/** A fixed instant, so the sample's "modified" line does not change between builds. */
const SAMPLE_NOW = (): Date => new Date('2026-01-01T09:00:00.000Z');

/**
 * Build the sample.
 *
 * The construction deliberately goes through the same commands the UI uses —
 * `addLayer`, `effectCommands.setLayerFill`, `animCommands.setKey` — rather than writing a hand-made
 * document literal. A sample that were assembled by bypassing the command layer could encode a
 * document shape the commands cannot actually produce, and would then be the one project in the
 * application that behaves differently.
 */
export function buildSampleProject(): ProjectDocument {
  let counter = 0;
  const ids = { next: () => `sample-${String(++counter)}` } as never;

  let doc = createProject({ name: SAMPLE_PROJECT_NAME, ids, now: SAMPLE_NOW });
  const comp = primaryComposition(doc);
  if (!comp) return doc;
  const { width, height } = comp.settings;

  /* ------------------------------------------------------------------ 1. Shape, with keyframes */

  doc = addLayer(doc, {
    ids,
    name: 'Card',
    kind: 'shape',
    transform: { x: width / 2, y: height / 2, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
  });
  const cardId = primaryComposition(doc)!.layers.at(-1)!.id;
  doc = effectCommands.setLayerGeometry(doc, cardId, {
    kind: 'rect',
    x: 0,
    y: 0,
    width: 720,
    height: 420,
    cornerRadius: 18,
  });
  doc = effectCommands.setLayerFill(doc, cardId, { r: 0.12, g: 0.16, b: 0.24, a: 1 });

  /*
   * Two keys on scale. This is what gives the timeline something real to draw, the graph editor a
   * curve to show, and the inspector a property with a non-static value — so a first-run user can
   * press play and *see* the motion engine work without being told about it.
   */
  doc = animCommands.setKey(doc, cardId, 'transform.scaleX', {
    frame: 0,
    value: 0.82,
    interpolation: 'bezier',
  });
  doc = animCommands.setKey(doc, cardId, 'transform.scaleX', {
    frame: 30,
    value: 1,
    interpolation: 'bezier',
  });
  doc = animCommands.setKey(doc, cardId, 'transform.scaleY', {
    frame: 0,
    value: 0.82,
    interpolation: 'bezier',
  });
  doc = animCommands.setKey(doc, cardId, 'transform.scaleY', {
    frame: 30,
    value: 1,
    interpolation: 'bezier',
  });

  /* ------------------------------------------------------------------ 2. Text, editable */

  doc = addLayer(doc, {
    ids,
    name: 'Title',
    kind: 'text',
    transform: { x: width / 2, y: height / 2 - 40, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
  });
  const titleId = primaryComposition(doc)!.layers.at(-1)!.id;
  doc = effectCommands.setLayerText(doc, titleId, {
    text: 'MOTIONFORGE',
    fontId: 'noto-sans',
    fontSize: 96,
    lineHeight: 1.1,
    align: 'center',
    color: { r: 0.95, g: 0.96, b: 1, a: 1 },
  });

  /* ------------------------------------------------------------------ 3. A subtitle */

  doc = addLayer(doc, {
    ids,
    name: 'Subtitle',
    kind: 'text',
    transform: { x: width / 2, y: height / 2 + 70, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
  });
  const subtitleId = primaryComposition(doc)!.layers.at(-1)!.id;
  doc = effectCommands.setLayerText(doc, subtitleId, {
    text: 'a real, editable project',
    fontId: 'noto-sans',
    fontSize: 40,
    lineHeight: 1.2,
    align: 'center',
    color: { r: 0.62, g: 0.72, b: 0.9, a: 1 },
  });

  return doc;
}
