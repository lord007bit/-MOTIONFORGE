/**
 * Element ids for graph editing.
 *
 * Ids must be unique within a document and stable across a save/reload, but they carry
 * no meaning — the graph's identity is the *connections and parameters*, not the id
 * text. A monotonically increasing counter with a random prefix therefore satisfies
 * uniqueness without pretending to encode anything.
 *
 * `crypto.randomUUID` is deliberately avoided: it is available in secure contexts only,
 * and a project opened over plain HTTP (a LAN preview, a file:// harness) would fail to
 * create nodes at all.
 */
let counter = 0;

export function createElementId(prefix: 'node' | 'conn' | 'graph'): string {
  counter += 1;
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${random}${String(counter)}`;
}

/** Test seam: makes id sequence deterministic for snapshot-style assertions. */
export const resetElementIds = (): void => {
  counter = 0;
};
