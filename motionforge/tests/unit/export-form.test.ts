/**
 * R7 UX track, R7.1 and R7.5: the export dialog's decisions — what it offers, the reason for what
 * it does not, exact frames for every range, presets — with stubbed encoders, supported and not.
 */
import { describe, expect, it } from 'vitest';
import { buildCapabilityMatrix, type EncodingCapabilities, type ExportAudioCodec, type ExportVideoCodec } from '@mf/export';
import { addLayer, createProject } from '@mf/doc';
import {
  BUILT_IN_PRESETS,
  applyPreset,
  audioChoices,
  containerChoices,
  describeExport,
  initialFormState,
  outputSize,
  presetBlocker,
  presetFromState,
  reconcile,
  resolveFrames,
  resolveScale,
  videoCodecChoices,
  withContainer,
  type ExportFormState,
  type FormComposition,
} from '../../apps/motionforge/src/app/export-form.js';
import { deletePreset, nextPresetId, savePreset } from '../../apps/motionforge/src/commands/exportPresetCommands.js';
import { deserializeProject, serializeProject } from '@mf/doc';

/** Stubbed encoders: `encodes` lists what the "browser" says yes to; the rest get its reason. */
function caps(encodes: readonly (ExportVideoCodec | ExportAudioCodec)[]): EncodingCapabilities {
  const video = (['vp8', 'vp9', 'av1', 'h264'] as const).map((codec) => ({ codec, supported: encodes.includes(codec), reason: encodes.includes(codec) ? null : `The browser reported ${codec} as unsupported.` }));
  const audio = (['opus', 'aac'] as const).map((codec) => ({ codec, supported: encodes.includes(codec), reason: encodes.includes(codec) ? null : `The browser reported ${codec} as unsupported.` }));
  return { videoEncoderPresent: true, audioEncoderPresent: true, video, audio, ...buildCapabilityMatrix(video, audio), summarisedAt: 'test' };
}

/** What headless Chromium 147 on Linux measured (R7 notes): no AAC, H.264 at High/Main. */
const LINUX_CHROMIUM = caps(['vp8', 'vp9', 'av1', 'h264', 'opus']);
/** A build with no H.264 and no AV1 (D7: branded-Chrome H.264 is tested with stubs). */
const NO_H264 = caps(['vp8', 'vp9', 'opus']);
/** Every codec, including AAC. */
const EVERYTHING = caps(['vp8', 'vp9', 'av1', 'h264', 'opus', 'aac']);
const NOTHING = caps([]);

const COMP: FormComposition = { id: 'main', name: 'Main', width: 1920, height: 1080, frames: 300, fpsNumerator: 30, fpsDenominator: 1, workArea: { start: 30, end: 120 }, hasAudio: true };
const SQUARE: FormComposition = { ...COMP, id: 'sq', name: 'Square', width: 1080, height: 1080 };
const state = (over: Partial<ExportFormState> = {}): ExportFormState => ({ ...initialFormState(LINUX_CHROMIUM), ...over });

describe('what the dialog offers (R7.1)', () => {
  it('starts on WebM video with the best WebM codec, as the default stays WebM', () => {
    expect(initialFormState(LINUX_CHROMIUM)).toMatchObject({ kind: 'video', container: 'webm', videoCodec: 'vp9', audio: 'none' });
    // Nothing encodes: a still is the only thing that can be made.
    expect(initialFormState(NOTHING).kind).toBe('still');
    expect(initialFormState(null).kind).toBe('still');
    // A build that encodes only H.264 (+ AAC) has no WebM codec at all: start on MP4 instead.
    expect(initialFormState(caps(['h264', 'aac']))).toMatchObject({ kind: 'video', container: 'mp4', videoCodec: 'h264' });
  });

  it('every container and codec is listed; unavailable ones carry the browser\'s reason', () => {
    expect(containerChoices(LINUX_CHROMIUM).map((c) => [c.value, c.available])).toEqual([['webm', true], ['mp4', true]]);
    expect(containerChoices(caps(['vp8'])).find((c) => c.value === 'mp4')!.reason).toBe('None of the codecs this exporter writes to MP4 (H.264, AV1, VP9) encodes in this browser.');
    expect(videoCodecChoices(NO_H264, 'mp4').map((c) => [c.value, c.available, c.reason])).toEqual([
      ['h264', false, 'The browser reported h264 as unsupported.'],
      ['av1', false, 'The browser reported av1 as unsupported.'],
      ['vp9', true, null],
    ]);
    expect(videoCodecChoices(LINUX_CHROMIUM, 'webm').map((c) => c.value)).toEqual(['vp9', 'av1', 'vp8']);
  });

  it('audio: AAC is offered only where it encodes, and nothing is offered for a composition with no audio', () => {
    expect(audioChoices(LINUX_CHROMIUM, 'mp4', 'h264', true).map((c) => [c.value, c.available, c.reason])).toEqual([
      ['none', true, null],
      ['aac', false, 'The browser reported aac as unsupported.'],
      ['opus', true, null],
    ]);
    expect(audioChoices(EVERYTHING, 'mp4', 'h264', true).map((c) => c.available)).toEqual([true, true, true]);
    expect(audioChoices(EVERYTHING, 'webm', 'vp9', false).map((c) => [c.value, c.available, c.reason])).toEqual([
      ['none', true, null],
      ['opus', false, 'This composition has no audio clips, here or in the compositions it places.'],
    ]);
  });

  it('switching container preselects its preferred codec (C3), keeping audio when it can', () => {
    expect(withContainer(LINUX_CHROMIUM, state(), 'mp4')).toMatchObject({ container: 'mp4', videoCodec: 'h264', audio: 'none' });
    expect(withContainer(EVERYTHING, state({ audio: 'opus' }), 'mp4')).toMatchObject({ videoCodec: 'h264', audio: 'aac' });
    expect(withContainer(NO_H264, state({ audio: 'opus' }), 'mp4')).toMatchObject({ videoCodec: 'vp9', audio: 'opus' });
    expect(withContainer(caps(['h264']), state({ audio: 'opus' }), 'mp4')).toMatchObject({ videoCodec: 'h264', audio: 'none' });
  });

  it('switching container keeps the form on something that encodes', () => {
    const s = reconcile(NO_H264, state({ container: 'mp4', videoCodec: 'h264', audio: 'aac' }), true);
    expect([s.videoCodec, s.audio]).toEqual(['vp9', 'none']);
    // An available choice is left alone (same object, no re-render loop).
    const kept = state({ container: 'mp4', videoCodec: 'av1', audio: 'opus' });
    expect(reconcile(LINUX_CHROMIUM, kept, true)).toBe(kept);
    // Audio drops when the composition has none.
    expect(reconcile(LINUX_CHROMIUM, kept, false).audio).toBe('none');
  });
});

describe('exact frames for every range (R7.5)', () => {
  it('whole composition, work area, custom (inclusive), and a still at the playhead or a typed frame', () => {
    expect(resolveFrames(COMP, state({ range: 'composition' }), 0)).toEqual({ ok: true, startFrame: 0, frameCount: 300 });
    expect(resolveFrames(COMP, state({ range: 'workArea' }), 0)).toEqual({ ok: true, startFrame: 30, frameCount: 90 });
    expect(resolveFrames((({ workArea: _w, ...rest }) => rest)(COMP), state({ range: 'workArea' }), 0)).toEqual({ ok: true, startFrame: 0, frameCount: 300 });
    expect(resolveFrames(COMP, state({ range: 'custom', customFrom: 10, customTo: 19 }), 0)).toEqual({ ok: true, startFrame: 10, frameCount: 10 });
    expect(resolveFrames(COMP, state({ range: 'custom', customFrom: 299, customTo: 299 }), 0)).toEqual({ ok: true, startFrame: 299, frameCount: 1 });
    expect(resolveFrames(COMP, state({ kind: 'still' }), 42.4)).toEqual({ ok: true, startFrame: 42, frameCount: 1 });
    expect(resolveFrames(COMP, state({ kind: 'still', stillFrame: 7, range: 'workArea' }), 42)).toEqual({ ok: true, startFrame: 7, frameCount: 1 });
  });

  it('refuses a range outside the composition, reversed, or fractional, and says what is allowed', () => {
    const custom = 'A custom range is two whole frames from 0 to 299, the first not after the last.';
    for (const [from, to] of [[20, 10], [0, 300], [-1, 5], [1.5, 4]]) {
      expect(resolveFrames(COMP, state({ range: 'custom', customFrom: from!, customTo: to! }), 0)).toEqual({ ok: false, reason: custom });
    }
    expect(resolveFrames(COMP, state({ kind: 'still', stillFrame: 300 }), 0)).toEqual({ ok: false, reason: 'The still frame must be a whole frame from 0 to 299.' });
  });

  it('size: a scale, or a height whose width follows the aspect ratio', () => {
    expect(resolveScale(COMP, { scale: 2 })).toBe(2);
    expect(outputSize(COMP, { height: 720 })).toEqual({ width: 1280, height: 720 });
    expect(outputSize({ ...COMP, width: 1280, height: 720 }, { height: 1080 })).toEqual({ width: 1920, height: 1080 });
  });

  it('describes exactly what will be made', () => {
    const frames = resolveFrames(COMP, state({ range: 'workArea' }), 0);
    expect(describeExport(state({ container: 'mp4', videoCodec: 'h264', audio: 'opus' }), COMP, frames)).toBe('MP4 video, H.264 with Opus audio, frames 30–119 (90), 1920 × 1080.');
    expect(describeExport(state({ kind: 'sequence', packaging: 'zip', toDisk: true, size: { scale: 0.5 } }), COMP, frames)).toBe('PNG sequence of frames 30–119 (90), 960 × 540, as one ZIP written to a file you choose.');
    expect(describeExport(state({ kind: 'still' }), COMP, resolveFrames(COMP, state({ kind: 'still' }), 12))).toBe('One PNG of frame 12, 1920 × 1080.');
  });
});

describe('presets (R7.5)', () => {
  const [web, square, master] = BUILT_IN_PRESETS;

  it('web 1080p: MP4, the best codec this browser has, audio when there is audio', () => {
    expect(applyPreset(web!, EVERYTHING, COMP, state())).toEqual({ state: expect.objectContaining({ kind: 'video', container: 'mp4', videoCodec: 'h264', audio: 'aac', size: { height: 1080 }, range: 'composition' }), notes: [] });
    // Linux Chromium: H.264 encodes, AAC does not → H.264 + Opus in MP4 (C3).
    expect(applyPreset(web!, LINUX_CHROMIUM, COMP, state()).state).toMatchObject({ videoCodec: 'h264', audio: 'opus' });
    // No H.264 or AV1: VP9 + Opus in MP4 (D3).
    expect(applyPreset(web!, NO_H264, COMP, state()).state).toMatchObject({ container: 'mp4', videoCodec: 'vp9', audio: 'opus' });
    const silent = applyPreset(web!, EVERYTHING, { ...COMP, hasAudio: false }, state());
    expect(silent.state.audio).toBe('none');
    expect(silent.notes).toEqual(['This composition has no audio, so the video will have none.']);
    const noAudioCodec = applyPreset(web!, caps(['h264']), COMP, state());
    expect([noAudioCodec.state.videoCodec, noAudioCodec.state.audio]).toEqual(['h264', 'none']);
    expect(noAudioCodec.notes).toEqual(['No audio codec encodes into MP4 in this browser, so the video will have none.']);
  });

  it('social square needs a square composition; PNG master is a full-size ZIP of the whole composition', () => {
    expect(presetBlocker(square!, EVERYTHING, COMP)).toBe('Needs a square composition; “Main” is 1920 × 1080. Place it in a square composition and export that.');
    expect(presetBlocker(square!, EVERYTHING, SQUARE)).toBeNull();
    expect(outputSize(SQUARE, applyPreset(square!, EVERYTHING, SQUARE, state()).state.size)).toEqual({ width: 1080, height: 1080 });
    expect(applyPreset(master!, NOTHING, COMP, state()).state).toMatchObject({ kind: 'sequence', packaging: 'zip', size: { scale: 1 }, range: 'composition' });
    expect(presetBlocker(master!, NOTHING, COMP)).toBeNull();
    expect(presetBlocker(web!, caps(['vp8']), COMP)).toBe('None of the codecs this exporter writes to MP4 (H.264, AV1, VP9) encodes in this browser.');
  });

  it('a saved preset records intent: the codec only when it is not the best one', () => {
    expect(presetFromState(state({ container: 'mp4', videoCodec: 'h264', audio: 'opus', size: { height: 720 } }), LINUX_CHROMIUM, 'p', 'Web 720p')).toEqual({ id: 'p', name: 'Web 720p', kind: 'video', container: 'mp4', withAudio: true, height: 720, range: 'workArea' });
    expect(presetFromState(state({ container: 'mp4', videoCodec: 'vp9' }), LINUX_CHROMIUM, 'p', 'VP9').videoCodec).toBe('vp9');
    expect(presetFromState(state({ kind: 'sequence', packaging: 'zip', range: 'custom' }), LINUX_CHROMIUM, 'p', 'Seq')).toEqual({ id: 'p', name: 'Seq', kind: 'sequence', packaging: 'zip', scale: 1, range: 'composition' });
  });

  it('saving and deleting a preset is a document edit that survives save and reload', () => {
    const doc = addLayer(createProject({ name: 'P' }), { ids: { next: () => 'l1' } as never, name: 'S', kind: 'solid', transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 } });
    const preset = presetFromState(state({ container: 'mp4', videoCodec: 'h264' }), LINUX_CHROMIUM, 'ignored', '  Delivery  ');
    const { id: _id, ...intent } = preset;
    const saved = savePreset(doc, intent);
    if ('refused' in saved) throw new Error(saved.refused);
    expect(saved.label).toBe('Save export preset “Delivery”');
    expect(saved.doc.exportPresets).toEqual([{ ...intent, name: 'Delivery', id: 'preset-1' }]);
    const reloaded = deserializeProject(serializeProject(saved.doc));
    if (!reloaded.ok) throw new Error(JSON.stringify(reloaded.error));
    expect(reloaded.document.exportPresets).toEqual(saved.doc.exportPresets);
    expect(nextPresetId(saved.doc)).toBe('preset-2');
    expect(savePreset(saved.doc, { ...intent, name: 'delivery' })).toEqual({ refused: 'This project already has a preset named “delivery”.' });
    expect(savePreset(saved.doc, { ...intent, name: ' ' })).toEqual({ refused: 'Give the preset a name.' });
    const removed = deletePreset(saved.doc, 'preset-1')!;
    expect(removed.label).toBe('Delete export preset “Delivery”');
    expect('exportPresets' in removed.doc).toBe(false);
    expect(deletePreset(saved.doc, 'nope')).toBeNull();
  });
});
