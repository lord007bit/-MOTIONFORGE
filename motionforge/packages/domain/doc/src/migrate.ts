/**
 * Migration infrastructure.
 *
 * A migration is a pure function from schema N to schema N+1. The runner walks
 * the chain in order and re-validates afterwards, so a broken migration is a
 * test failure rather than a corrupt document. No migration exists yet — v1 is
 * the first schema — but the chain, the runner and the guard rails are in place
 * so that adding v2 cannot become an ad-hoc `if` inside the save path.
 */
import type { DomainError } from '@mf/core';
import { CURRENT_SCHEMA_VERSION } from './schema.js';

export interface Migration {
  readonly from: number;
  readonly to: number;
  readonly describe: string;
  migrate(input: Record<string, unknown>): Record<string, unknown>;
}

/** Registered migrations, ascending by `from`. */
export const MIGRATIONS: readonly Migration[] = Object.freeze([
  {
    from: 1,
    to: 2,
    describe: 'Add an empty animation track list to every composition (schema v2).',
    migrate(input) {
      // v1 documents have no animation. Adding an empty `tracks` array is the
      // whole change, so an existing project loads with its geometry and timing
      // untouched and simply has nothing animated.
      const compositions = input['compositions'];
      if (!Array.isArray(compositions)) return input;
      return {
        ...input,
        schemaVersion: 2,
        compositions: compositions.map((c) => {
          if (typeof c !== 'object' || c === null) return c;
          const comp = c as Record<string, unknown>;
          return Array.isArray(comp['tracks']) ? comp : { ...comp, tracks: [] };
        }),
      };
    },
  },
  {
    from: 2,
    to: 3,
    describe: 'Add the project ColourConfig and layer/effect fields used by composition (schema v3).',
    migrate(input) {
      /**
       * v3 adds structure, and every added field is optional on a layer. The only
       * thing a v2 document *lacks* that must exist is
       * `project.settings.colorConfig` — and it must be the config the document
       * was actually **authored under**, not whatever the current application
       * default happens to be today. A project saved before colour configuration
       * existed was composited linear and encoded to sRGB once, so `srgb` in,
       * `linear` working, `srgb` out is a description of what already happened,
       * not a new choice imposed on old work.
       *
       * Layers are left structurally untouched: a v2 solid stays a solid. Adding
       * empty `masks`/`effects` arrays would change every layer object and every
       * document hash for no behavioural gain, so absence is used to mean "none",
       * which is stated in the schema types.
       */
      const settings = input['settings'];
      const migrated: Record<string, unknown> = { ...input, schemaVersion: 3 };
      if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) {
        migrated['settings'] = {
          colorConfig: {
            inputSpace: 'srgb',
            workingSpace: 'linear',
            outputSpace: 'srgb',
            viewTransform: 'none',
            toneMapping: 'none',
            bitDepth: 8,
          },
        };
      }
      return migrated;
    },
  },
] satisfies readonly Migration[]);

export type MigrationOutcome =
  | { readonly ok: true; readonly document: Record<string, unknown>; readonly applied: readonly string[] }
  | { readonly ok: false; readonly error: DomainError };

export function needsMigration(schemaVersion: number): boolean {
  return schemaVersion < CURRENT_SCHEMA_VERSION;
}

export function isNewerThanSupported(schemaVersion: number): boolean {
  return schemaVersion > CURRENT_SCHEMA_VERSION;
}

/**
 * Run the migration chain up to CURRENT_SCHEMA_VERSION.
 * Refuses to run backwards, refuses gaps, and refuses a document from the future.
 */
export function migrateToCurrent(raw: Record<string, unknown>, migrations: readonly Migration[] = MIGRATIONS): MigrationOutcome {
  const start = raw['schemaVersion'];
  if (typeof start !== 'number' || !Number.isInteger(start)) {
    return {
      ok: false,
      error: { code: 'MIGRATION_FAILED', message: 'Document has no integer schemaVersion; cannot migrate.' },
    };
  }
  if (isNewerThanSupported(start)) {
    return {
      ok: false,
      error: {
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        message: `Document schema v${String(start)} is newer than this build supports (v${String(CURRENT_SCHEMA_VERSION)}). Update MotionForge to open it.`,
      },
    };
  }
  if (start === CURRENT_SCHEMA_VERSION) {
    return { ok: true, document: raw, applied: [] };
  }

  let current = raw;
  let version = start;
  const applied: string[] = [];

  while (version < CURRENT_SCHEMA_VERSION) {
    const step = migrations.find((m) => m.from === version);
    if (!step) {
      return {
        ok: false,
        error: {
          code: 'MIGRATION_FAILED',
          message: `No migration registered from schema v${String(version)} to v${String(version + 1)}.`,
        },
      };
    }
    try {
      current = step.migrate(current);
    } catch (cause) {
      return {
        ok: false,
        error: { code: 'MIGRATION_FAILED', message: `Migration v${String(step.from)}→v${String(step.to)} threw.`, cause },
      };
    }
    current = { ...current, schemaVersion: step.to };
    applied.push(step.describe);
    version = step.to;
  }

  return { ok: true, document: current, applied };
}
