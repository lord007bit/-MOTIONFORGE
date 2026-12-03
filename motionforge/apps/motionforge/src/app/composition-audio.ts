/**
 * Which audio a composition plays (schema v10, R7.7, GAP-10).
 *
 * A clip belongs to one composition and is placed in that composition's frames. A composition
 * plays its own clips, and the clips of every composition it places as a precomp — at the
 * placement's time, and only while the placement exists:
 *
 * - **Time.** A precomp layer's `startFrame` is where the precomp's frame 0 sits in the host
 *   (R4.4). A clip at precomp frame `s` therefore starts at host time
 *   `layer.startFrame / hostFps + s / precompFps`. Audio is continuous, so this is kept exact —
 *   fractional host frames — rather than snapped the way `mapFrame` snaps pictures to whole
 *   precomp frames.
 * - **Window.** The placement is heard while the layer exists (`[inPoint, outPoint)`), from the
 *   precomp's frame 0 (before it the precomp has not started, as for pictures), and for the
 *   precomp's own duration — the same span the precomp's audio has when it is exported alone.
 *   Nested windows intersect.
 * - **Hidden layers.** A precomp layer that is switched off contributes no audio. Its pictures are
 *   not in the output, and there is no separate audio switch, so the output contains neither.
 *
 * Used by the export mixdown and by preview playback, so what is heard while editing is what the
 * file contains (OQ-5).
 */
import type { AudioClip, Composition, ProjectDocument } from '@mf/doc';

export interface AudioPlacement {
  readonly clipId: string;
  readonly assetId: string;
  readonly name: string;
  /** Where the clip's first sample plays, in the *requested* composition's frames (may be fractional). */
  readonly startFrame: number;
  readonly gain: number;
  readonly muted: boolean;
  /** Heard only from this frame (inclusive)… — absent: from the start. */
  readonly fromFrame?: number;
  /** …to this frame (exclusive). Absent: to the end. */
  readonly toFrame?: number;
  /** The precomp layers this clip arrives through, outermost first. Empty for the composition's own clips. */
  readonly via: readonly string[];
}

const fpsOf = (c: Composition): number => c.settings.fpsNumerator / c.settings.fpsDenominator;

/** Clips that belong to `compositionId` itself, in document order. */
export function ownClips(doc: ProjectDocument, compositionId: string): readonly AudioClip[] {
  return (doc.audio?.clips ?? []).filter((clip) => clip.compositionId === compositionId);
}

/** Every clip `compositionId` plays — its own and its precomps' — in its frames. */
export function compositionAudio(doc: ProjectDocument, compositionId: string): readonly AudioPlacement[] {
  const byId = new Map(doc.compositions.map((c) => [c.id as string, c]));
  const walk = (id: string, stack: readonly string[]): AudioPlacement[] => {
    const composition = byId.get(id);
    if (!composition || stack.includes(id)) return [];
    const out: AudioPlacement[] = ownClips(doc, id).map((clip) => ({
      clipId: clip.id,
      assetId: clip.assetId,
      name: clip.name,
      startFrame: clip.startFrame,
      gain: clip.gain,
      muted: clip.muted,
      via: [],
    }));
    for (const layer of composition.layers) {
      if (layer.kind !== 'composition-ref' || !layer.visible || !layer.compositionId) continue;
      const target = byId.get(layer.compositionId as string);
      if (!target) continue;
      const offset = layer.startFrame ?? 0;
      /** Host frames per precomp frame. */
      const ratio = fpsOf(composition) / fpsOf(target);
      const from = Math.max(layer.inPoint ?? 0, offset);
      const to = Math.min(layer.outPoint ?? Number.POSITIVE_INFINITY, offset + target.settings.durationFrames * ratio);
      if (!(to > from)) continue;
      for (const inner of walk(target.id as string, [...stack, id])) {
        const innerFrom = inner.fromFrame === undefined ? from : Math.max(from, offset + inner.fromFrame * ratio);
        const innerTo = inner.toFrame === undefined ? to : Math.min(to, offset + inner.toFrame * ratio);
        if (!(innerTo > innerFrom)) continue;
        out.push({
          ...inner,
          startFrame: offset + inner.startFrame * ratio,
          fromFrame: innerFrom,
          toFrame: innerTo,
          via: [layer.id as string, ...inner.via],
        });
      }
    }
    return out;
  };
  return walk(compositionId, []);
}

/**
 * The same placements, re-based so frame 0 is `rangeStart` (an export of a work area starting at
 * frame 120 hears a clip placed at 130 ten frames in).
 */
export function rebaseAudio(placements: readonly AudioPlacement[], rangeStart: number): readonly AudioPlacement[] {
  if (rangeStart === 0) return placements;
  return placements.map((p) => ({
    ...p,
    startFrame: p.startFrame - rangeStart,
    ...(p.fromFrame === undefined ? {} : { fromFrame: p.fromFrame - rangeStart }),
    ...(p.toFrame === undefined ? {} : { toFrame: p.toFrame - rangeStart }),
  }));
}
