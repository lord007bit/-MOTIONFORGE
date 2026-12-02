/**
 * Parenting commands (R3.4): set a layer's parent group, group and ungroup.
 *
 * ## Reparenting keeps the layer where it is
 *
 * A layer's transform is relative to its parent group. Changing the parent without adjusting it
 * would make the layer jump on screen, which is never what the user means — so every reparent here
 * (the Parent control, Group, Ungroup) rewrites the layer's transform so that it **draws exactly
 * where it did, at the current frame**:
 *
 *     P_new · L′ = P_old · L        ⇒        L′ = M · L,   M = P_new⁻¹ · P_old
 *
 * where `P` is the parent chain's matrix (every ancestor's translate·rotate·scale·(−anchor), the
 * evaluator's convention in `evaluate.ts` `resolveLayer`) at the playhead.
 *
 * `L′ = M · L` must then be written back as translate/rotate/scale. Two things limit that:
 *
 *  - **Shear.** `M·R·S` is a rotation times an axis scale only when it has no shear. A parent with a
 *    non-uniform scale and a child rotated relative to it produces shear, which `Transform2D` cannot
 *    hold; the closest rotation-and-scale is written and the result is flagged `approximate`.
 *  - **Animation.** `M` is the parents' relationship *at the playhead*. Keys are converted with the
 *    same `M`, which is exact for every key whenever the parents are not themselves animated. When
 *    the conversion maps each property on its own (a rotation offset, a uniform scale factor, an
 *    axis-aligned position offset) values, handles and interpolation are kept exactly. When it
 *    couples properties (the new parent is rotated relative to the old, so X depends on Y), the
 *    coupled tracks are rebuilt at the union of their key frames — exact at every key, and flagged
 *    `approximate` when eased or unevenly keyed tracks mean the in-between motion can differ.
 *
 * Opacity and visibility are not compensated: a group's opacity and visibility apply to what it
 * contains, which is the point of putting a layer in it. Likewise a group's in/out range bounds its
 * children (ADR-0015).
 */
import { addLayer, type Composition, type DocumentKeyframe, type DocumentTrack, type Layer, type ProjectDocument } from '@mf/doc';
import type { IdSource } from '@mf/core';
import { resolveTransform, sampleTypedKeys, type AnimatableProperty, type Track } from '@mf/anim';
import { IDENTITY_MAT3, mat3FromTRS, multiplyMat3, type Mat3 } from '@mf/ir';
import { dropMattesTo } from './matteCommands.js';
import {
  compositionById,
  countLabel,
  lockedInChain,
  quoted,
  transformTracks,
  withDescendants,
  type CreatedLayers,
  type LabelledEdit,
} from './layerCommands.js';

const DEG = Math.PI / 180;
const EPS = 1e-9;

/** A reparent's edit, with whether the layer could be kept exactly in place. */
export interface ReparentEdit extends LabelledEdit {
  /** True when shear or coupled eased animation meant the result is the closest representable. */
  readonly approximate: boolean;
}

/** A structural change that was refused, with a sentence saying why. */
export interface ParentRefusal {
  readonly refused: string;
}

/* ------------------------------------------------------------------------------------ matrices */

/** The inverse of an affine `Mat3`, or null when it is singular (a zero scale somewhere). */
export function invertAffine(m: Mat3): Mat3 | null {
  const [a, b, , c, d, , e, f] = m.m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < EPS) return null;
  const ia = d / det;
  const ib = -b / det;
  const ic = -c / det;
  const id = a / det;
  return { m: [ia, ib, 0, ic, id, 0, -(ia * e + ic * f), -(ib * e + id * f), 1] as const };
}

/** One layer's own matrix at `frame`: translate · rotate · scale · (−anchor), as the evaluator builds it. */
function ownMatrix(layer: Layer, tracks: ReadonlyMap<string, Track>, frame: number, comp?: Composition): Mat3 {
  const t = resolveTransform(layer.id as string, layer.transform, tracks, frame);
  let m = mat3FromTRS(t.x, t.y, t.scaleX, t.scaleY, t.rotationDeg * DEG);
  // An animated anchor (v6 typed track) is sampled at this frame, as the evaluator does.
  const typed = comp?.typedTracks?.find((tt) => tt.layerId === layer.id && tt.property === 'anchor' && tt.valueType === 'vec2');
  const sampled = typed ? sampleTypedKeys(typed.keys, frame, 'vec2') : null;
  const anchor = sampled ? { x: sampled[0]!, y: sampled[1]! } : layer.anchor;
  if (anchor && (anchor.x !== 0 || anchor.y !== 0)) {
    m = multiplyMat3(m, mat3FromTRS(-anchor.x, -anchor.y, 1, 1, 0));
  }
  return m;
}

/**
 * The matrix of the space a layer's children live in: the product of the chain from the root down
 * to and including `layerId`. `null` (the composition root) is the identity.
 */
export function chainMatrix(comp: Composition, layerId: string | null, frame: number, tracks = transformTracks(comp)): Mat3 {
  const chain: Layer[] = [];
  const guard = new Set<string>();
  let cursor = layerId ? comp.layers.find((l) => l.id === layerId) : undefined;
  while (cursor && !guard.has(cursor.id as string)) {
    guard.add(cursor.id as string);
    chain.unshift(cursor);
    const parentId: string | null | undefined = cursor.parentId;
    cursor = parentId ? comp.layers.find((l) => l.id === parentId) : undefined;
  }
  return chain.reduce((acc, l) => multiplyMat3(acc, ownMatrix(l, tracks, frame, comp)), IDENTITY_MAT3);
}

/** Rotation-and-scale of a 2×2 linear part, plus how much shear had to be dropped. */
interface Decomposed {
  readonly rotationDeg: number;
  readonly scaleX: number;
  readonly scaleY: number;
  /** |shear| relative to the scale; 0 when the matrix is exactly rotation·scale. */
  readonly shear: number;
}

/**
 * Write `[a c; b d]` as `R(θ)·S(sx, sy)` — the inverse of `mat3FromTRS`'s linear part — keeping the
 * sign of X scale and the rotation's winding nearest to the hints, so a flipped or spun layer is
 * not rewritten as an equivalent but different-looking pair of numbers.
 */
export function decompose(a: number, b: number, c: number, d: number, hintRotationDeg = 0, hintScaleX = 1): Decomposed {
  let sx = Math.hypot(a, b);
  let theta = Math.atan2(b, a);
  if (hintScaleX < 0 && sx > EPS) {
    sx = -sx;
    theta = Math.atan2(-b, -a);
  }
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const sy = -sin * c + cos * d;
  const shearRaw = cos * c + sin * d;
  const scale = Math.max(Math.abs(sx), Math.abs(sy), EPS);
  let rotationDeg = theta / DEG;
  // Unwind to the turn nearest the hint: 350° → −10° is the same pose but a different animation.
  rotationDeg += 360 * Math.round((hintRotationDeg - rotationDeg) / 360);
  return { rotationDeg, scaleX: sx, scaleY: sy, shear: Math.abs(shearRaw) / scale };
}

const SHEAR_TOLERANCE = 1e-6;

/* ------------------------------------------------------------------------- transform rewriting */

const POSITION = ['transform.x', 'transform.y'] as const;
const LINEAR = ['transform.scaleX', 'transform.scaleY', 'transform.rotationDeg'] as const;
type Field = 'x' | 'y' | 'scaleX' | 'scaleY' | 'rotationDeg';
const field = (p: string) => p.split('.')[1] as Field;

interface Pose { readonly x: number; readonly y: number; readonly scaleX: number; readonly scaleY: number; readonly rotationDeg: number }

/** Apply `M` to one pose: the layer's matrix becomes `M · L`. */
function mapPose(M: Mat3, p: Pose): Pose & { readonly shear: number } {
  const [ma, mb, , mc, md, , me, mf] = M.m;
  const L = mat3FromTRS(p.x, p.y, p.scaleX, p.scaleY, p.rotationDeg * DEG).m;
  const a = ma * L[0] + mc * L[1];
  const b = mb * L[0] + md * L[1];
  const c = ma * L[3] + mc * L[4];
  const d = mb * L[3] + md * L[4];
  const dec = decompose(a, b, c, d, p.rotationDeg, p.scaleX);
  return {
    x: ma * p.x + mc * p.y + me,
    y: mb * p.x + md * p.y + mf,
    scaleX: dec.scaleX,
    scaleY: dec.scaleY,
    rotationDeg: dec.rotationDeg,
    shear: dec.shear,
  };
}

/** How `M` acts, when it acts on properties independently (the exact, key-preserving case). */
interface Separable {
  /** Per property, `v ↦ k·v + o`. */
  readonly maps: Record<Field, { readonly k: number; readonly o: number }>;
}

/**
 * When `M`'s linear part is a uniform scale times a rotation (no reflection), rotation and scale
 * keys convert on their own (`θ + φ`, `s · k`). Position converts axis by axis only when, in
 * addition, `φ = 0`. Returns which groups separate.
 */
function separability(M: Mat3): { readonly linear: boolean; readonly position: boolean; readonly maps: Separable['maps'] } {
  const [a, b, , c, d, , e, f] = M.m;
  const k = Math.hypot(a, b);
  const similarity = Math.abs(a - d) < 1e-9 * Math.max(1, k) && Math.abs(b + c) < 1e-9 * Math.max(1, k) && k > EPS;
  const phiDeg = Math.atan2(b, a) / DEG;
  const unrotated = similarity && Math.abs(b) < 1e-12 * Math.max(1, k);
  // Axis-aligned (no rotation, scales may differ): position still separates even if not a similarity.
  const axisAligned = Math.abs(b) < 1e-12 && Math.abs(c) < 1e-12;
  return {
    linear: similarity,
    position: unrotated || axisAligned,
    maps: {
      x: { k: a, o: e },
      y: { k: d, o: f },
      scaleX: { k, o: 0 },
      scaleY: { k, o: 0 },
      rotationDeg: { k: 1, o: phiDeg },
    },
  };
}

const mapKey = (key: DocumentKeyframe, k: number, o: number): DocumentKeyframe => ({
  ...key,
  value: k * key.value + o,
  ...(key.restore !== undefined ? { restore: k * key.restore + o } : {}),
  ...(key.outHandle ? { outHandle: { frame: key.outHandle.frame, value: k * key.outHandle.value + o } } : {}),
  ...(key.inHandle ? { inHandle: { frame: key.inHandle.frame, value: k * key.inHandle.value + o } } : {}),
});

/**
 * Rebuild a group of coupled tracks at the union of their key frames from sampled poses: exact at
 * every key frame. Bezier keys become linear (an eased curve in one property does not map to an
 * eased curve in a mixture of properties); whether the motion between keys survived is measured
 * afterwards by `rewriteTransform`, not guessed here.
 */
function rebuild(
  layer: Layer,
  properties: readonly AnimatableProperty[],
  tracks: ReadonlyMap<string, Track>,
  docTracks: readonly DocumentTrack[],
  convert: (pose: Pose) => Pose,
): readonly DocumentTrack[] {
  const own = properties.map((p) => docTracks.find((t) => t.layerId === layer.id && t.property === p));
  const frames = [...new Set(own.flatMap((t) => t?.keys.map((k) => k.frame) ?? []))].sort((x, y) => x - y);
  const rebuilt = properties.map((property) => {
    const keys: DocumentKeyframe[] = frames.map((frame) => {
      const pose = resolveTransform(layer.id as string, layer.transform, tracks, frame);
      const value = convert(pose)[field(property)];
      // Keep the interpolation of a key that was already here, from this track or a sibling.
      const here = own.map((t) => t?.keys.find((k) => k.frame === frame)).find((k) => k !== undefined);
      const interpolation = here && here.interpolation !== 'bezier' ? here.interpolation : 'linear';
      return { frame, value, interpolation };
    });
    return { layerId: layer.id, property, keys };
  });
  return rebuilt;
}

/**
 * Rewrite a layer's static transform and transform tracks so that `M · L` replaces `L`. Returns the
 * new layer and composition tracks.
 */
function rewriteTransform(
  comp: Composition,
  layer: Layer,
  M: Mat3,
): { readonly layer: Layer; readonly tracks: readonly DocumentTrack[]; readonly approximate: boolean } {
  const tracks = transformTracks(comp);
  const sep = separability(M);
  const staticPose = mapPose(M, layer.transform);
  let approximate = staticPose.shear > SHEAR_TOLERANCE;
  const keyed = (p: string) => comp.tracks.some((t) => t.layerId === layer.id && t.property === p && t.keys.length > 0);
  const linearKeyed = LINEAR.some(keyed);
  const positionKeyed = POSITION.some(keyed);

  let nextTracks: DocumentTrack[] = [...comp.tracks];
  const replace = (property: string, keys: readonly DocumentKeyframe[] | null) => {
    nextTracks = nextTracks.filter((t) => !(t.layerId === layer.id && t.property === property));
    if (keys) nextTracks.push({ layerId: layer.id, property, keys });
  };

  const groups: readonly { readonly props: readonly AnimatableProperty[]; readonly separable: boolean; readonly keyed: boolean }[] = [
    { props: LINEAR, separable: sep.linear, keyed: linearKeyed },
    { props: POSITION, separable: sep.position, keyed: positionKeyed },
  ];
  for (const g of groups) {
    if (!g.keyed) continue;
    if (g.separable) {
      for (const property of g.props) {
        const track = comp.tracks.find((t) => t.layerId === layer.id && t.property === property);
        if (!track) continue;
        const { k, o } = sep.maps[field(property)];
        replace(property, track.keys.map((key) => mapKey(key, k, o)));
      }
    } else {
      // Rotation and scale couple whenever M is not a similarity; position couples whenever it rotates.
      // A pose needs every field, so the sampled pose is the full resolved transform at each key.
      for (const t of rebuild(layer, g.props, tracks, comp.tracks, (pose) => mapPose(M, pose))) replace(t.property, t.keys);
    }
  }

  const { shear: _shear, ...pose } = staticPose;
  const nextLayer: Layer = { ...layer, transform: { ...layer.transform, ...pose } };

  /*
   * Measure rather than predict. The layer is kept in place iff `L′(t) = M · L(t)` — compare the two
   * at every key, between keys, and at the edges. This catches shear, eased curves that were
   * linearised, and tracks keyed at different frames, without a case analysis that could miss one.
   */
  const keyFrames = comp.tracks.filter((t) => t.layerId === layer.id && t.property.startsWith('transform.')).flatMap((t) => t.keys.map((k) => k.frame));
  const sorted = [...new Set(keyFrames)].sort((x, y) => x - y);
  const samples = new Set<number>(sorted);
  for (let i = 0; i + 1 < sorted.length; i += 1) {
    for (const f of [0.25, 0.5, 0.75]) samples.add(sorted[i]! + (sorted[i + 1]! - sorted[i]!) * f);
  }
  if (sorted.length > 0) { samples.add(sorted[0]! - 1); samples.add(sorted[sorted.length - 1]! + 1); }
  samples.add(0);
  const after = transformTracks({ ...comp, tracks: nextTracks });
  const matrixAt = (l: Layer, tr: ReadonlyMap<string, Track>, t: number) => {
    const r = resolveTransform(l.id as string, l.transform, tr, t);
    return mat3FromTRS(r.x, r.y, r.scaleX, r.scaleY, r.rotationDeg * DEG).m;
  };
  for (const t of samples) {
    const want = multiplyMat3(M, { m: matrixAt(layer, tracks, t) }).m;
    const got = matrixAt(nextLayer, after, t);
    const scale = 1 + Math.max(...want.map(Math.abs));
    if (want.some((v, i) => Math.abs(v - got[i]!) > 1e-6 * scale)) { approximate = true; break; }
  }

  return { layer: nextLayer, tracks: nextTracks, approximate };
}

/* -------------------------------------------------------------------------------- parent rules */

/** Why this layer cannot be put in a group at all, or null when it can. */
export function parentBlockReason(comp: Composition, layer: Layer): string | null {
  if (lockedInChain(comp, layer)) return 'The layer is locked. Unlock it to change its parent.';
  if (layer.depthPlacement) return 'A layer placed in a 3D scene must stay at the top level. Remove its depth placement first.';
  if (layer.kind === 'scene3d' && comp.layers.some((l) => l.depthPlacement?.targetSceneLayerId === layer.id)) {
    return 'Other layers are placed in this 3D scene, so it must stay at the top level.';
  }
  return null;
}

/** The groups this layer may be put in: every group except itself and its own descendants. */
export function parentCandidates(comp: Composition, layerId: string): readonly Layer[] {
  const own = new Set(withDescendants(comp, [layerId]));
  return comp.layers.filter((l) => l.kind === 'group' && !own.has(l.id as string));
}

/** How deep each layer sits (0 at the root), for indenting the Layers panel and the Parent list. */
export function layerDepths(comp: Composition): ReadonlyMap<string, number> {
  const byId = new Map(comp.layers.map((l) => [l.id as string, l]));
  const depths = new Map<string, number>();
  const depthOf = (l: Layer, seen: Set<string>): number => {
    const known = depths.get(l.id as string);
    if (known !== undefined) return known;
    const parent = l.parentId ? byId.get(l.parentId as string) : undefined;
    const d = parent && parent.kind === 'group' && !seen.has(parent.id as string) ? depthOf(parent, seen.add(l.id as string)) + 1 : 0;
    depths.set(l.id as string, d);
    return d;
  };
  for (const l of comp.layers) depthOf(l, new Set());
  return depths;
}

/**
 * Put `block` (a layer and its descendants, in paint order) at the top of `parentId`'s contents, or
 * just above `anchorId`'s block at the root. Keeps every group's contents contiguous after it.
 */
function placeBlock(layers: readonly Layer[], block: readonly string[], afterBlockOf: string | null, comp: Composition): Layer[] {
  const moving = layers.filter((l) => block.includes(l.id as string));
  const rest = layers.filter((l) => !block.includes(l.id as string));
  if (!afterBlockOf) return [...rest, ...moving];
  const targetBlock = withDescendants({ ...comp, layers: rest }, [afterBlockOf]);
  const at = rest.findIndex((l) => l.id === targetBlock[targetBlock.length - 1]) + 1;
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

/* ------------------------------------------------------------------------------------ commands */

/**
 * Set a layer's parent group (`null` for the composition root), keeping it where it is drawn at
 * `frame`. The layer moves in the stack to the top of its new group's contents (or, leaving a
 * group, to just above that group), so a group's children always follow it.
 */
export function setLayerParent(
  doc: ProjectDocument,
  compositionId: string,
  layerId: string,
  parentId: string | null,
  frame: number,
): ReparentEdit | ParentRefusal | null {
  const comp = compositionById(doc, compositionId);
  const layer = comp?.layers.find((l) => l.id === layerId);
  if (!comp || !layer) return null;
  if ((layer.parentId ?? null) === parentId) return null;
  const blocked = parentBlockReason(comp, layer);
  if (blocked) return { refused: blocked };
  const parent = parentId ? comp.layers.find((l) => l.id === parentId) : null;
  if (parentId && (!parent || parent.kind !== 'group')) return { refused: 'Only a group can be a parent.' };
  if (parent && !parentCandidates(comp, layerId).includes(parent)) {
    return { refused: `${quoted(parent.name)} is inside ${quoted(layer.name)}, so it cannot also contain it.` };
  }
  if (parent && lockedInChain(comp, parent)) return { refused: `${quoted(parent.name)} is locked. Unlock it to add layers to it.` };

  const tracks = transformTracks(comp);
  const pOld = chainMatrix(comp, (layer.parentId as string | null | undefined) ?? null, frame, tracks);
  const pNewInv = invertAffine(chainMatrix(comp, parentId, frame, tracks));
  if (!pNewInv) return { refused: `${quoted(parent?.name ?? '')} has zero scale, so nothing inside it would be visible.` };
  const rewritten = rewriteTransform(comp, layer, multiplyMat3(pNewInv, pOld));

  const nextLayer: Layer = parentId
    ? { ...rewritten.layer, parentId: parentId as Layer['id'] }
    : (() => { const { parentId: _p, ...rest } = rewritten.layer; return rest as Layer; })();
  const swapped = comp.layers.map((l) => (l === layer ? nextLayer : l));
  const block = withDescendants(comp, [layerId]);
  // Into a group: top of its contents. Out of one: just above the group it left.
  const layers = placeBlock(swapped, block, parentId ?? (layer.parentId as string | null | undefined) ?? null, comp);
  const nextComp: Composition = { ...comp, layers, tracks: rewritten.tracks };
  return {
    label: parent ? `Parent ${quoted(layer.name)} to ${quoted(parent.name)}` : `Unparent ${quoted(layer.name)}`,
    doc: { ...doc, compositions: doc.compositions.map((c) => (c === comp ? nextComp : c)) },
    approximate: rewritten.approximate,
  };
}

/** The next free "Group N" name in a composition. */
function nextGroupName(comp: Composition): string {
  const used = new Set(comp.layers.map((l) => l.name));
  for (let n = 1; ; n += 1) if (!used.has(`Group ${String(n)}`)) return `Group ${String(n)}`;
}

/**
 * Put layers in a new group, at the position of the topmost of them. They must share a parent (the
 * group takes that parent). The group starts at the identity transform, so nothing moves and no
 * transform needs rewriting. The new group is returned in `layerIds` to be selected.
 */
export function groupLayers(
  doc: ProjectDocument,
  compositionId: string,
  layerIds: readonly string[],
  ids: IdSource,
): CreatedLayers | ParentRefusal | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  // A descendant of another picked layer travels with it; only the outermost ones are grouped.
  const picked = comp.layers.filter((l) => layerIds.includes(l.id as string));
  const pickedIds = new Set(picked.map((l) => l.id as string));
  const roots = picked.filter((l) => {
    let p = l.parentId ? comp.layers.find((x) => x.id === l.parentId) : undefined;
    while (p) { if (pickedIds.has(p.id as string)) return false; p = p.parentId ? comp.layers.find((x) => x.id === p!.parentId) : undefined; }
    return true;
  });
  if (roots.length === 0) return null;
  const parentId = roots[0]!.parentId ?? null;
  if (roots.some((l) => (l.parentId ?? null) !== parentId)) return { refused: 'Those layers are in different groups. Group layers that share a parent.' };
  for (const l of roots) {
    const blocked = parentBlockReason(comp, l);
    if (blocked) return { refused: roots.length === 1 ? blocked : `${quoted(l.name)}: ${blocked}` };
  }

  const withGroup = addLayer(doc, { ids, compositionId, kind: 'group', name: nextGroupName(comp) });
  const added = compositionById(withGroup, compositionId)!.layers.at(-1)!;
  const group: Layer = parentId ? { ...added, parentId: parentId as Layer['id'] } : added;

  const block = withDescendants(comp, roots.map((l) => l.id as string));
  const topmost = comp.layers.reduce((top, l, i) => (block.includes(l.id as string) ? i : top), -1);
  // Insert where the topmost picked block ended, measured among the layers that stay.
  const staying = comp.layers.filter((l) => !block.includes(l.id as string));
  const at = staying.filter((l) => comp.layers.indexOf(l) < topmost).length;
  const moved = comp.layers
    .filter((l) => block.includes(l.id as string))
    .map((l) => (roots.includes(l) ? { ...l, parentId: group.id } : l));
  const layers = [...staying.slice(0, at), group, ...moved, ...staying.slice(at)];
  const nextComp: Composition = { ...comp, layers };
  return {
    label: countLabel('Group', roots),
    doc: { ...doc, compositions: doc.compositions.map((c) => (c === comp ? nextComp : c)) },
    layerIds: [group.id as string],
  };
}

/**
 * Dissolve groups: their children move to the group's own parent, keeping where they are drawn at
 * `frame`, and take the group's place in the stack; the group is removed with its tracks.
 *
 * A hidden group hides its contents, so its children are hidden — exact. A group's opacity, blend,
 * masks and effects apply to its contents *composited together*; the group's opacity is folded into
 * each child's (static and keys), which is exact for a single child but not where several overlap,
 * and a group's masks, effects or non-normal blend have nowhere to go. Those cases, and a group
 * whose transform or opacity is *animated* (baked at `frame`), are flagged `approximate`.
 */
export function ungroupLayers(
  doc: ProjectDocument,
  compositionId: string,
  groupIds: readonly string[],
  frame: number,
): (ReparentEdit & { readonly layerIds: readonly string[] }) | ParentRefusal | null {
  let comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const groups = comp.layers.filter((l) => groupIds.includes(l.id as string) && l.kind === 'group');
  if (groups.length === 0) return null;
  const locked = groups.find((g) => lockedInChain(comp!, g));
  if (locked) return { refused: `${quoted(locked.name)} is locked. Unlock it to ungroup it.` };

  let approximate = false;
  const released: string[] = [];
  for (const g of groups) {
    const group = comp.layers.find((l) => l.id === g.id)!;
    const groupParent = (group.parentId as string | null | undefined) ?? null;
    const tracks = transformTracks(comp);
    const animated = comp.tracks.some((t) => t.layerId === group.id && t.keys.length > 0 && t.property.startsWith('transform.'));
    const groupOpacity = resolveTransform(group.id as string, group.transform, tracks, frame).opacity;
    const childCount = comp.layers.filter((l) => l.parentId === group.id).length;
    const ownLook = (group.masks?.length ?? 0) > 0 || (group.effects?.length ?? 0) > 0 || (group.blend ?? 'normal') !== 'normal' || group.graphId !== undefined;
    if (animated || ownLook || (groupOpacity !== 1 && childCount > 1)) approximate = true;
    const M = multiplyMat3(invertAffine(chainMatrix(comp, groupParent, frame, tracks)) ?? IDENTITY_MAT3, chainMatrix(comp, group.id as string, frame, tracks));
    const children = comp.layers.filter((l) => l.parentId === group.id);
    let layers: Layer[] = [...comp.layers];
    let nextTracks = comp.tracks;
    for (const child of children) {
      const rewritten = rewriteTransform({ ...comp, tracks: nextTracks }, child, M);
      if (rewritten.approximate) approximate = true;
      const faded: Layer = {
        ...rewritten.layer,
        visible: rewritten.layer.visible && group.visible,
        transform: { ...rewritten.layer.transform, opacity: rewritten.layer.transform.opacity * groupOpacity },
      };
      const nextChild: Layer = groupParent
        ? { ...faded, parentId: groupParent as Layer['id'] }
        : (() => { const { parentId: _p, ...rest } = faded; return rest as Layer; })();
      layers = layers.map((l) => (l.id === child.id ? nextChild : l));
      nextTracks = groupOpacity === 1
        ? rewritten.tracks
        : rewritten.tracks.map((t) => (t.layerId === child.id && t.property === 'transform.opacity' ? { ...t, keys: t.keys.map((k) => mapKey(k, groupOpacity, 0)) } : t));
      released.push(child.id as string);
    }
    // The children already follow the group in the stack; removing the group leaves them in its place.
    layers = layers.filter((l) => l.id !== group.id);
    nextTracks = nextTracks.filter((t) => t.layerId !== group.id);
    const nextComp: Composition = { ...comp, layers, tracks: nextTracks };
    doc = { ...doc, compositions: doc.compositions.map((c) => (c === comp ? nextComp : c)) };
    comp = nextComp;
  }
  // Bindings and graphs that pointed at a removed group would dangle; so would a track matte.
  const removed = new Set(groups.map((g) => g.id as string));
  {
    const c = comp;
    const layers = dropMattesTo(c.layers, removed);
    if (layers !== c.layers) doc = { ...doc, compositions: doc.compositions.map((x) => (x === c ? { ...c, layers } : x)) };
  }
  if (doc.audio) {
    doc = { ...doc, audio: { ...doc.audio, bindings: doc.audio.bindings.filter((b) => !removed.has(b.layerId)) } };
  }
  return { label: countLabel('Ungroup', groups), doc, approximate, layerIds: released };
}
