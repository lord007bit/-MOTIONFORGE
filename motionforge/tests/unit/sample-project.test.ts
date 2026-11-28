/**
 * The first-run sample project.
 *
 * These assertions exist because a "sample project" is exactly the kind of feature that can be fake:
 * a hardcoded JSON blob that renders once and cannot be edited, or a document whose layers reference
 * properties the commands do not maintain. Each test below pins one property that separates a real
 * document from a picture of one.
 */
import { describe, expect, it } from 'vitest';
import { primaryComposition, type ProjectDocument } from '@mf/doc';
import { buildSampleProject, SAMPLE_PROJECT_NAME } from '../../apps/motionforge/src/app/sampleProject.js';
import { animCommands } from '../../apps/motionforge/src/commands/animCommands.js';
import { stage4Commands } from '../../apps/motionforge/src/commands/stage4Commands.js';
import { documentCommands } from '../../apps/motionforge/src/commands/documentCommands.js';

const comp = (doc: ProjectDocument) => primaryComposition(doc)!;

describe('first-run sample project', () => {
  it('is deterministic, so a test can assert on its contents', () => {
    const a = JSON.stringify(buildSampleProject());
    const b = JSON.stringify(buildSampleProject());
    expect(a).toBe(b);
  });

  it('has a name that says what it is', () => {
    expect(buildSampleProject().name).toBe(SAMPLE_PROJECT_NAME);
  });

  it('contains the three layers that make the connected workflow visible', () => {
    const layers = comp(buildSampleProject()).layers;
    expect(layers.map((l) => l.name)).toEqual(['Card', 'Title', 'Subtitle']);
    expect(layers.map((l) => l.kind)).toEqual(['shape', 'text', 'text']);
  });

  it('has real keyframes, not a static value dressed up as animation', () => {
    const doc = buildSampleProject();
    const card = comp(doc).layers[0]!;

    /* Tracks live on the composition, keyed by layer id — that is the document model. */
    const tracks = comp(doc).tracks.filter((t) => t.layerId === card.id);
    expect(tracks.length).toBe(2);

    /* Two keys per scale track, at frames 0 and 30, moving from 0.82 to 1. */
    const allKeys = tracks.flatMap((t) => t.keys);
    expect(allKeys.map((k) => k.frame).sort((x, y) => x - y)).toEqual([0, 0, 30, 30]);
    expect(allKeys.some((k) => k.value === 0.82)).toBe(true);
    expect(allKeys.some((k) => k.value === 1)).toBe(true);
  });

  it('has text that is genuinely rendered content, with a real bundled font', () => {
    const doc = buildSampleProject();
    const title = comp(doc).layers[1]!;
    expect(title.kind).toBe('text');
    expect(title.text?.text).toBe('MOTIONFORGE');
    expect(title.text?.fontId).toBe('noto-sans');
  });

  /**
   * The point of the sample is that it is a *starting point*. If none of the commands can change it,
   * it is a picture. Each of these is the command a user's first real interaction would call.
   */
  it('is editable through the same commands a user edit goes through', () => {
    const doc = buildSampleProject();
    const card = comp(doc).layers[0]!;
    const title = comp(doc).layers[1]!;

    /* Move the card: a transform edit, through the same command the inspector uses. */
    const moved = documentCommands.patchLayer(doc, card.id, {
      transform: { ...card.transform, x: 100 },
    });
    expect(comp(moved).layers[0]!.transform.x).toBe(100);

    /* Re-colour it: a fill edit. */
    const recoloured = stage4Commands.setLayerFill(doc, card.id, { r: 1, g: 0, b: 0, a: 1 });
    expect(comp(recoloured).layers[0]!.fill).toEqual({ r: 1, g: 0, b: 0, a: 1 });

    /* Retime the animation: a keyframe edit at an existing key. */
    const retimed = animCommands.editKeyValue(doc, card.id, 'transform.scaleX', 30, 1.4);
    const retimedTrack = comp(retimed).tracks.find(
      (t) => t.layerId === card.id && t.property === 'transform.scaleX',
    );
    expect(retimedTrack?.keys.find((k) => k.frame === 30)?.value).toBe(1.4);

    /* Rewrite the words. */
    const reworded = stage4Commands.setLayerText(doc, title.id, { text: 'HELLO' });
    expect(comp(reworded).layers[1]!.text?.text).toBe('HELLO');
  });

  it('adds a key to the sample without disturbing the existing ones', () => {
    const doc = buildSampleProject();
    const card = comp(doc).layers[0]!;
    const before =
      comp(doc).tracks.find((t) => t.layerId === card.id && t.property === 'transform.scaleX')?.keys
        .length ?? 0;
    const extended = animCommands.setKey(doc, card.id, 'transform.scaleX', {
      frame: 60,
      value: 1.1,
      interpolation: 'linear',
    });
    const after =
      comp(extended).tracks.find((t) => t.layerId === card.id && t.property === 'transform.scaleX')
        ?.keys.length ?? 0;
    expect(after).toBe(before + 1);
  });
});
