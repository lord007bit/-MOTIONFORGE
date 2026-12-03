/**
 * Composition management and precomps (R3.5, R3.6).
 *
 * Every function is pure: it takes a document and returns `{ label, doc, … }` for one undo entry,
 * `{ refused }` with a sentence for the notice when the edit would break something, or `null` when
 * there is nothing to do. The UI never edits `compositions` itself.
 *
 * Ids: layers keep their ids when they move between compositions (precompose), so tracks, audio
 * bindings and graphs that name them stay valid without remapping. Copies (duplicate) get fresh
 * ids through `pasteLayers`, which already remaps tracks, bindings and parent links.
 */
import type { IdSource } from '@mf/core';
import type { Composition, CompositionSettings, Layer, ProjectDocument, Rgba } from '@mf/doc';
import { MAX_TIMELINE_FRAMES } from '@mf/doc';
import { compositionById, copyLayers, countLabel, lockedInChain, pasteLayers, quoted, withDescendants, withTypedTracks, type LabelledEdit } from './layerCommands.js';
import { setLayerParent } from './parentCommands.js';

export interface CompositionEdit extends LabelledEdit {
  /** The composition the edit created or should leave the editor on. */
  readonly compositionId: string;
}

export interface CompositionRefusal {
  readonly refused: string;
}

export const MAX_COMPOSITION_NAME = 120;
export const MAX_COMPOSITION_SIDE = 16384;
/** Frame rates outside 1–240 fps are refused: nothing plays them and they are almost always typos. */
export const MIN_FPS = 1;
export const MAX_FPS = 240;
/** Ten hours at 240 fps; a bound so a typo cannot allocate a timeline of billions of frames. */
export const MAX_DURATION_FRAMES = MAX_TIMELINE_FRAMES;

/* ------------------------------------------------------------------ *
 * Names
 * ------------------------------------------------------------------ */

/** `base`, or `base 2`, `base 3` … — the first name no composition has. */
export function uniqueCompositionName(doc: ProjectDocument, base: string): string {
  const taken = new Set(doc.compositions.map((c) => c.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base} ${String(n)}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** “<prefix> N” with the first N not in use, counting from the number of compositions. */
function nextNumberedName(doc: ProjectDocument, prefix: string): string {
  const taken = new Set(doc.compositions.map((c) => c.name));
  for (let n = doc.compositions.length + 1; ; n += 1) {
    const candidate = `${prefix} ${String(n)}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/* ------------------------------------------------------------------ *
 * Nesting graph
 * ------------------------------------------------------------------ */

/** Compositions reachable from `from` through composition-ref layers, `from` included. */
export function nestedCompositions(doc: ProjectDocument, from: string): ReadonlySet<string> {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const l of compositionById(doc, id)?.layers ?? []) {
      if (l.kind === 'composition-ref' && l.compositionId) stack.push(l.compositionId as string);
    }
  }
  return seen;
}

/**
 * Why `targetId` cannot be placed in `hostId`, or `null` when it can. The cycle guard: a
 * composition may not show itself, directly or through any chain of precomps.
 */
export function placementBlockReason(doc: ProjectDocument, hostId: string, targetId: string): string | null {
  const host = compositionById(doc, hostId);
  const target = compositionById(doc, targetId);
  if (!host || !target) return 'That composition no longer exists.';
  if (hostId === targetId) return `${quoted(target.name)} cannot be placed inside itself.`;
  if (nestedCompositions(doc, targetId).has(hostId)) {
    return `${quoted(target.name)} already contains ${quoted(host.name)}, so placing it there would nest a composition inside itself.`;
  }
  return null;
}

/** Layers anywhere in the project that show `compositionId`, with the composition they are in. */
export function referencesTo(doc: ProjectDocument, compositionId: string): readonly { readonly composition: Composition; readonly layer: Layer }[] {
  const out: { composition: Composition; layer: Layer }[] = [];
  for (const composition of doc.compositions) {
    for (const layer of composition.layers) {
      if (layer.kind === 'composition-ref' && layer.compositionId === compositionId) out.push({ composition, layer });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Create, rename, duplicate, delete
 * ------------------------------------------------------------------ */

function insertAfter(doc: ProjectDocument, afterId: string | null, comp: Composition): readonly Composition[] {
  const at = afterId === null ? -1 : doc.compositions.findIndex((c) => c.id === afterId);
  if (at < 0) return [...doc.compositions, comp];
  return [...doc.compositions.slice(0, at + 1), comp, ...doc.compositions.slice(at + 1)];
}

/**
 * A new empty composition with the settings of `like` (the active one, as editors do: a second
 * composition is usually the same format as the first), inserted after it.
 */
export function createComposition(
  doc: ProjectDocument,
  ids: IdSource,
  like: string | null,
  options: { readonly name?: string; readonly settings?: CompositionSettings } = {},
): CompositionEdit | null {
  const template = like === null ? doc.compositions[0] : compositionById(doc, like);
  const settings = options.settings ?? template?.settings;
  if (!settings) return null;
  const name = options.name?.trim() ? uniqueCompositionName(doc, options.name.trim().slice(0, MAX_COMPOSITION_NAME)) : nextNumberedName(doc, 'Composition');
  const comp: Composition = { id: ids.next() as Composition['id'], name, settings, layers: [], tracks: [] };
  return {
    label: `New composition ${quoted(name)}`,
    doc: { ...doc, compositions: insertAfter(doc, template ? (template.id as string) : null, comp) },
    compositionId: comp.id as string,
  };
}

export function renameComposition(doc: ProjectDocument, compositionId: string, name: string): CompositionEdit | null {
  const comp = compositionById(doc, compositionId);
  const next = name.trim().slice(0, MAX_COMPOSITION_NAME);
  if (!comp || next.length === 0 || next === comp.name) return null;
  return {
    label: `Rename composition ${quoted(comp.name)} to ${quoted(next)}`,
    doc: { ...doc, compositions: doc.compositions.map((c) => (c === comp ? { ...c, name: next } : c)) },
    compositionId,
  };
}

/**
 * A copy of a composition, named “… copy”, inserted after it. Its layers get fresh ids and carry
 * their animation and audio bindings; precomps inside it are shared, not copied (a copy of a comp
 * that shows “Logo” still shows the same “Logo”, as in every compositor).
 */
export function duplicateComposition(doc: ProjectDocument, compositionId: string, ids: IdSource): CompositionEdit | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const name = uniqueCompositionName(doc, `${comp.name} copy`.slice(0, MAX_COMPOSITION_NAME));
  const copy: Composition = { id: ids.next() as Composition['id'], name, settings: comp.settings, layers: [], tracks: [] };
  let next: ProjectDocument = { ...doc, compositions: insertAfter(doc, compositionId, copy) };
  const clip = copyLayers(doc, compositionId, comp.layers.map((l) => l.id as string));
  if (clip) {
    const pasted = pasteLayers(next, copy.id as string, clip, ids);
    // A paste into a brand-new composition cannot form a cycle; anything else is a bug upstream.
    if (!pasted || 'refused' in pasted) return null;
    next = pasted.doc;
  }
  /** R7.7: the copy has the original's audio too — a duplicate that went silent would not be a copy. */
  const sourceClips = (doc.audio?.clips ?? []).filter((c) => c.compositionId === compositionId);
  if (sourceClips.length > 0) {
    const taken = new Set((next.audio?.clips ?? []).map((c) => c.id));
    const copies = sourceClips.map((clip) => {
      let id = `${clip.id}-copy`;
      for (let n = 2; taken.has(id); n += 1) id = `${clip.id}-copy-${String(n)}`;
      taken.add(id);
      return { ...clip, id, compositionId: copy.id as string };
    });
    next = { ...next, audio: { clips: [...(next.audio?.clips ?? []), ...copies], bindings: next.audio?.bindings ?? [] } };
  }
  return { label: `Duplicate composition ${quoted(comp.name)}`, doc: next, compositionId: copy.id as string };
}

/**
 * Delete a composition. Refused for the last composition (a project always has one to show) and
 * for a composition that other compositions show — deleting it would leave those layers pointing at
 * nothing, which validation rightly rejects; the notice says where it is used.
 */
export function deleteComposition(doc: ProjectDocument, compositionId: string): CompositionEdit | CompositionRefusal | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  if (doc.compositions.length <= 1) return { refused: 'A project needs at least one composition, so the last one cannot be deleted.' };
  const users = referencesTo(doc, compositionId);
  if (users.length > 0) {
    const where = [...new Set(users.map((u) => quoted(u.composition.name)))].join(', ');
    const n = users.length;
    return {
      refused: `${quoted(comp.name)} is used by ${String(n)} ${n === 1 ? 'layer' : 'layers'} in ${where}. Delete ${n === 1 ? 'that layer' : 'those layers'} first.`,
    };
  }
  const gone = new Set(comp.layers.map((l) => l.id as string));
  const at = doc.compositions.indexOf(comp);
  const compositions = doc.compositions.filter((c) => c !== comp);
  /**
   * R7.7: the composition's audio clips go with it (one undo entry brings them back). A binding is
   * dropped when its layer went, or when no remaining clip carries its asset — the rule
   * `removeAudioClip` follows, so the document stays valid.
   */
  const clips = (doc.audio?.clips ?? []).filter((c) => c.compositionId !== compositionId);
  const heard = new Set(clips.map((c) => c.assetId));
  const bindings = (doc.audio?.bindings ?? []).filter((b) => !gone.has(b.layerId) && heard.has(b.feature.audioAssetId));
  const { audio: _audio, ...withoutAudio } = doc;
  const next: ProjectDocument = {
    ...withoutAudio,
    compositions,
    ...(clips.length > 0 || bindings.length > 0 ? { audio: { clips, bindings } } : {}),
  };
  // Leave the editor on the neighbour the deleted tab sat next to.
  const neighbour = compositions[Math.min(at, compositions.length - 1)]!;
  return { label: `Delete composition ${quoted(comp.name)}`, doc: next, compositionId: neighbour.id as string };
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

export interface SettingsProblem {
  readonly field: 'width' | 'height' | 'fps' | 'durationFrames' | 'background';
  readonly message: string;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Settings as typed, checked. Problems name the field so the dialog can mark it. */
export function checkCompositionSettings(s: CompositionSettings): readonly SettingsProblem[] {
  const problems: SettingsProblem[] = [];
  const side = (v: number) => Number.isInteger(v) && v >= 1 && v <= MAX_COMPOSITION_SIDE;
  if (!side(s.width)) problems.push({ field: 'width', message: `Width must be a whole number of pixels from 1 to ${String(MAX_COMPOSITION_SIDE)}.` });
  if (!side(s.height)) problems.push({ field: 'height', message: `Height must be a whole number of pixels from 1 to ${String(MAX_COMPOSITION_SIDE)}.` });
  const wholeRate = Number.isInteger(s.fpsNumerator) && Number.isInteger(s.fpsDenominator) && s.fpsNumerator > 0 && s.fpsDenominator > 0;
  const fps = s.fpsNumerator / s.fpsDenominator;
  if (!wholeRate || fps < MIN_FPS || fps > MAX_FPS) {
    problems.push({ field: 'fps', message: `Frame rate must be a ratio of whole numbers between ${String(MIN_FPS)} and ${String(MAX_FPS)} fps.` });
  }
  if (!Number.isInteger(s.durationFrames) || s.durationFrames < 1 || s.durationFrames > MAX_DURATION_FRAMES) {
    problems.push({ field: 'durationFrames', message: `Duration must be a whole number of frames from 1 to ${String(MAX_DURATION_FRAMES)}.` });
  }
  const unit = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
  const bg: Rgba = s.background;
  if (![bg.r, bg.g, bg.b, bg.a].every(unit)) problems.push({ field: 'background', message: 'Background channels must be between 0 and 1.' });
  return problems;
}

/**
 * Replace a composition's settings, as one undo entry.
 *
 * - The frame rate is stored reduced (60000/2002 becomes 30000/1001), so equal rates compare equal.
 * - Keyframes, in/out points and the playhead are frame numbers and stay on their frames; changing
 *   the rate changes how long those frames last. This is stated in the dialog.
 * - Precomp layers that showed this composition at its own size (1:1) are resized with it, so a
 *   precomp that was not scaled stays unscaled; a reference sized deliberately keeps its size.
 */
export function setCompositionSettings(
  doc: ProjectDocument,
  compositionId: string,
  settings: CompositionSettings,
): CompositionEdit | CompositionRefusal | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const problems = checkCompositionSettings(settings);
  if (problems.length > 0) return { refused: problems.map((p) => p.message).join(' ') };
  const d = gcd(settings.fpsNumerator, settings.fpsDenominator);
  const next: CompositionSettings = { ...settings, fpsNumerator: settings.fpsNumerator / d, fpsDenominator: settings.fpsDenominator / d };
  const old = comp.settings;
  const same =
    next.width === old.width && next.height === old.height && next.fpsNumerator === old.fpsNumerator &&
    next.fpsDenominator === old.fpsDenominator && next.durationFrames === old.durationFrames &&
    next.background.r === old.background.r && next.background.g === old.background.g &&
    next.background.b === old.background.b && next.background.a === old.background.a;
  if (same) return null;
  const resized = next.width !== old.width || next.height !== old.height;
  const compositions = doc.compositions.map((c) => {
    const layers = resized
      ? c.layers.map((l) =>
          l.kind === 'composition-ref' && l.compositionId === compositionId && l.refWidth === old.width && l.refHeight === old.height
            ? { ...l, refWidth: next.width, refHeight: next.height }
            : l,
        )
      : c.layers;
    if (c === comp) return { ...c, settings: next, layers };
    return layers === c.layers ? c : { ...c, layers };
  });
  return { label: `Change ${quoted(comp.name)} settings`, doc: { ...doc, compositions }, compositionId };
}

/* ------------------------------------------------------------------ *
 * Precomps
 * ------------------------------------------------------------------ */

function compositionRefLayer(ids: IdSource, target: Composition, host: Composition): Layer {
  const { width, height } = target.settings;
  return {
    id: ids.next() as Layer['id'],
    name: target.name,
    kind: 'composition-ref',
    visible: true,
    locked: false,
    compositionId: target.id,
    refWidth: width,
    refHeight: height,
    transform: {
      // Centred in the host, as a compositor places a dropped precomp. A precompose's new
      // composition has the host's size, so there this is (0, 0) and nothing moves.
      x: (host.settings.width - width) / 2,
      y: (host.settings.height - height) / 2,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      opacity: 1,
    },
  } as Layer;
}

/** Place a composition in another as a new top layer, centred; refused if it would nest itself. */
export function placeComposition(
  doc: ProjectDocument,
  hostId: string,
  targetId: string,
  ids: IdSource,
): (CompositionEdit & { readonly layerId: string }) | CompositionRefusal | null {
  const blocked = placementBlockReason(doc, hostId, targetId);
  if (blocked) return { refused: blocked };
  const host = compositionById(doc, hostId)!;
  const target = compositionById(doc, targetId)!;
  const layer = compositionRefLayer(ids, target, host);
  return {
    label: `Add ${quoted(target.name)} to ${quoted(host.name)}`,
    doc: { ...doc, compositions: doc.compositions.map((c) => (c === host ? { ...c, layers: [...c.layers, layer] } : c)) },
    compositionId: hostId,
    layerId: layer.id as string,
  };
}

/**
 * Move layers into a new composition and put a layer showing it where they were (R3.6).
 *
 * The picture does not change: the new composition has the host's size, rate and duration, the
 * precomp layer has an identity placement, and the layers keep their transforms, animation, in/out
 * points and ids. Children of a chosen group go with it.
 *
 * Parents: when every chosen layer is in the same group (or none is), the precomp layer takes
 * that place in the hierarchy and nothing is recomputed. When they come from different groups, each
 * is first unparented in place (R3.4's exact reparent), because one layer cannot sit in several
 * groups at once.
 *
 * Refused for locked layers (as every structural edit is) and when the move would split a 3D scene
 * from the layers placed in it, since a depth placement cannot point into another composition.
 */
export function precomposeLayers(
  doc: ProjectDocument,
  compositionId: string,
  layerIds: readonly string[],
  ids: IdSource,
  frame: number,
  name?: string,
): (CompositionEdit & { readonly layerId: string; readonly approximate: boolean }) | CompositionRefusal | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const moving = new Set(withDescendants(comp, layerIds));
  if (moving.size === 0) return null;
  const byId = new Map(comp.layers.map((l) => [l.id as string, l]));

  for (const id of moving) {
    const l = byId.get(id)!;
    if (lockedInChain(comp, l)) return { refused: `${quoted(l.name)} is locked. Unlock it to precompose it.` };
  }
  for (const l of comp.layers) {
    const target = l.depthPlacement?.targetSceneLayerId;
    if (target !== undefined && moving.has(l.id as string) !== moving.has(target)) {
      return { refused: `${quoted(l.name)} is placed in a 3D scene that would end up in a different composition. Precompose the scene and the layers placed in it together.` };
    }
    // A track matte must be in its layer's composition (R5.3).
    const matte = l.matte?.layerId as string | undefined;
    if (matte !== undefined && moving.has(l.id as string) !== moving.has(matte)) {
      return { refused: `${quoted(l.name)} uses ${quoted(byId.get(matte)?.name ?? 'a layer')} as its track matte, and they would end up in different compositions. Precompose them together.` };
    }
  }

  const roots = comp.layers.filter((l) => moving.has(l.id as string) && !(l.parentId && moving.has(l.parentId as string)));
  const parents = new Set(roots.map((l) => (l.parentId as string | undefined) ?? null));
  const sharedParent = parents.size === 1 ? [...parents][0]! : null;

  // Different groups: unparent each in place first, so its world placement survives the move.
  let working = doc;
  let approximate = false;
  if (parents.size > 1) {
    for (const r of roots) {
      if (!r.parentId) continue;
      const edit = setLayerParent(working, compositionId, r.id as string, null, frame);
      if (!edit) continue;
      if ('refused' in edit) return edit;
      working = edit.doc;
      approximate ||= edit.approximate;
    }
  }
  const host = compositionById(working, compositionId)!;

  const precompName = name?.trim() ? uniqueCompositionName(working, name.trim().slice(0, MAX_COMPOSITION_NAME)) : nextNumberedName(working, 'Precomp');
  const movedLayers = host.layers
    .filter((l) => moving.has(l.id as string))
    .map((l) => {
      if (!l.parentId || moving.has(l.parentId as string)) return l;
      // A root of the move whose group stays behind: the precomp layer is in that group instead.
      const { parentId: _p, ...rest } = l;
      return rest as Layer;
    });
  const movedTyped = (host.typedTracks ?? []).filter((t) => moving.has(t.layerId as string));
  const precomp: Composition = {
    id: ids.next() as Composition['id'],
    name: precompName,
    settings: host.settings,
    layers: movedLayers,
    tracks: host.tracks.filter((t) => moving.has(t.layerId as string)),
    ...(movedTyped.length > 0 ? { typedTracks: movedTyped } : {}),
  };
  const ref = compositionRefLayer(ids, precomp, host);
  const placedRef = sharedParent ? ({ ...ref, parentId: sharedParent } as Layer) : ref;

  // The precomp layer takes the paint position of the topmost layer that moved.
  const topmost = host.layers.reduce((top, l, i) => (moving.has(l.id as string) ? i : top), -1);
  const keptBelow = host.layers.slice(0, topmost).filter((l) => !moving.has(l.id as string)).length;
  const kept = host.layers.filter((l) => !moving.has(l.id as string));
  const layers = [...kept.slice(0, keptBelow), placedRef, ...kept.slice(keptBelow)];
  const tracks = host.tracks.filter((t) => !moving.has(t.layerId as string));
  const hostTyped = withTypedTracks(host, (host.typedTracks ?? []).filter((t) => !moving.has(t.layerId as string)));

  const compositions = working.compositions.flatMap((c) => (c.id === host.id ? [{ ...c, layers, tracks, ...hostTyped }, precomp] : [c]));
  const picked = roots.filter((l) => layerIds.includes(l.id as string));
  return {
    label: countLabel('Precompose', picked.length > 0 ? picked : roots),
    doc: { ...working, compositions },
    compositionId: precomp.id as string,
    layerId: placedRef.id as string,
    approximate,
  };
}
