/**
 * The active composition (R3.1, GAP-03).
 *
 * Before R3 every panel read `primaryComposition(document)`, the first composition, and every
 * write went to `compositions[0]`, so a second composition could exist in a file but never be
 * opened or edited. The editor now shows one *active* composition, chosen in the coordination
 * store, and everything that reads or writes "the composition" resolves it here, so there is
 * one rule for which composition that is.
 */
import type { Composition, ProjectDocument } from '@mf/doc';
import { useCoordination } from './coordination/store.js';

/**
 * The composition `id` names, or the first composition when `id` is `null` or no longer exists.
 *
 * Falling back instead of returning nothing is deliberate: a deleted or renamed-away composition
 * must leave the editor on a composition that exists, not on an empty workspace.
 */
export function resolveActiveComposition(document: ProjectDocument | null, id: string | null): Composition | null {
  if (!document) return null;
  if (id !== null) {
    const found = document.compositions.find((c) => c.id === id);
    if (found) return found;
  }
  return document.compositions[0] ?? null;
}

/** The active composition id as stored, `null` meaning "the first composition". */
export function useActiveCompositionId(): string | null {
  return useCoordination((s) => s.activeCompositionId);
}
