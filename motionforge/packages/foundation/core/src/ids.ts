/**
 * Branded identifiers. A ProjectId can never be passed where a LayerId is
 * expected, which is the class of bug that unit tests usually miss.
 */
declare const brand: unique symbol;
export type Branded<T, B extends string> = T & { readonly [brand]: B };

export type ProjectId = Branded<string, 'ProjectId'>;
export type CompositionId = Branded<string, 'CompositionId'>;
export type LayerId = Branded<string, 'LayerId'>;
export type AssetId = Branded<string, 'AssetId'>;

/**
 * Id generation is a port, not a global call: tests need deterministic ids and
 * the domain must not reach for a browser global. (proposal §3.1 rule 2)
 */
export interface IdSource {
  next(): string;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{7,63}$/;

export const isWellFormedId = (value: string): boolean => ID_PATTERN.test(value);

/** Deterministic source for tests and fixtures. */
export function sequentialIdSource(seed = 0): IdSource {
  let n = seed;
  return {
    next(): string {
      n += 1;
      return `id-${String(n).padStart(8, '0')}`;
    },
  };
}

/** Production source: crypto.randomUUID is present in Node >= 19 and all target browsers. */
export function createIdSource(): IdSource {
  return {
    next(): string {
      const g = globalThis as { crypto?: { randomUUID?: () => string } };
      const raw = g.crypto?.randomUUID?.();
      if (raw) return raw.replace(/-/g, '').slice(0, 24);
      // Non-cryptographic fallback so a missing global degrades instead of throwing.
      return `fb${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
    },
  };
}

/** Narrow an untrusted string to a branded id after validating its shape. */
export function toProjectId(value: string): ProjectId | null {
  return isWellFormedId(value) ? (value as ProjectId) : null;
}
export function toCompositionId(value: string): CompositionId | null {
  return isWellFormedId(value) ? (value as CompositionId) : null;
}
export function toLayerId(value: string): LayerId | null {
  return isWellFormedId(value) ? (value as LayerId) : null;
}
