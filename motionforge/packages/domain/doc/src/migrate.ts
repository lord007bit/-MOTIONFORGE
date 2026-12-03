/**
 * Migration infrastructure.
 *
 * A migration is a pure function from schema N to schema N+1. The runner walks
 * the chain in order and re-validates afterwards, so a broken migration is a
 * test failure rather than a corrupt document. Steps registered: v1→v2 (tracks),
 * v2→v3 (colour config), v3→v4 (graph-layer placement, R2), v4→v5 (solid colour and size,
 * R3), v5→v6 (typed tracks, markers, work area, layer time offset; R4).
 */
import type { DomainError } from '@mf/core';
import { CURRENT_SCHEMA_VERSION, type ColorSpaceName } from './schema.js';
import { legacySolid } from './solid.js';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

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
  {
    from: 3,
    to: 4,
    describe: 'Graph layers: the layer transform now places the graph output; reset the previously inert transform so existing projects render identically (schema v4).',
    migrate(input) {
      /**
       * Before v4 a layer with a `graphId` composited its graph output **full-frame at identity**:
       * its transform, its parent and its transform keyframes were all ignored for its own pixels.
       * From v4 (R2.2, BUG-02) the transform places the output exactly as it places a photo, so the
       * layer can be moved, scaled and rotated like any other.
       *
       * Migrating means stating what already happened, not imposing a change on old work: every
       * value that had no visible effect is reset so the picture is pixel-identical.
       *
       * - static `x`, `y`, `scaleX`, `scaleY`, `rotationDeg` → identity (`opacity` always applied
       *   and is kept);
       * - transform keyframe tracks other than opacity are removed (they never moved it either).
       *
       * `parentId` is kept: only a group can be a parent, and the group's opacity, masks and
       * effects did apply to the graph layer, so removing it from the group would change the
       * picture. The one case not reproduced exactly is a graph layer inside a group whose own
       * transform is not the identity: from v4 the output follows the group, as every other child
       * does. No UI can build that arrangement (GAP-01), so it can only come from a hand-edited file.
       */
      const compositions = input['compositions'];
      const migrated: Record<string, unknown> = { ...input, schemaVersion: 4 };
      if (!Array.isArray(compositions)) return migrated;
      const INERT_TRACKS = new Set(['transform.x', 'transform.y', 'transform.scaleX', 'transform.scaleY', 'transform.rotationDeg']);
      migrated['compositions'] = compositions.map((c) => {
        if (typeof c !== 'object' || c === null) return c;
        const comp = c as Record<string, unknown>;
        const layers = Array.isArray(comp['layers']) ? (comp['layers'] as Record<string, unknown>[]) : [];
        const reset = new Set<string>();
        const nextLayers = layers.map((layer) => {
          if (typeof layer !== 'object' || layer === null) return layer;
          if (typeof layer['graphId'] !== 'string' || typeof layer['id'] !== 'string') return layer;
          reset.add(layer['id']);
          const transform = (typeof layer['transform'] === 'object' && layer['transform'] !== null ? layer['transform'] : {}) as Record<string, unknown>;
          return { ...layer, transform: { ...transform, x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 } };
        });
        if (reset.size === 0) return comp;
        const tracks = Array.isArray(comp['tracks'])
          ? (comp['tracks'] as Record<string, unknown>[]).filter(
              (t) => !(reset.has(t?.['layerId'] as string) && INERT_TRACKS.has(t?.['property'] as string)),
            )
          : comp['tracks'];
        return { ...comp, layers: nextLayers, ...(tracks === undefined ? {} : { tracks }) };
      });
      return migrated;
    },
  },
  {
    from: 4,
    to: 5,
    describe: 'Solid layers: bake the colour and 100×100 size each solid was drawn with into the layer, so reordering no longer recolours it (schema v5).',
    migrate(input) {
      /**
       * Before v5 a solid's colour was a hue from its index in the composition's layer list and its
       * size was always 100×100 (BUG-11). Both are written into the layer exactly as they were
       * drawn (D9 = A), in the project's input space so the decoded colour is bit-identical — see
       * `legacySolidColor`. The index is the position in the stored `layers` array, which is the
       * one the old evaluator used, groups and every other kind included.
       *
       * `inPoint`, `outPoint` and `anchor` are optional and their absence means what every v4
       * layer did (always present, origin anchor), so nothing is written for them.
       */
      const settings = input['settings'];
      const colorConfig = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>)['colorConfig'] : undefined;
      const declared = typeof colorConfig === 'object' && colorConfig !== null ? (colorConfig as Record<string, unknown>)['inputSpace'] : undefined;
      const inputSpace: ColorSpaceName = declared === 'linear' || declared === 'rec709' ? declared : 'srgb';
      const compositions = input['compositions'];
      const migrated: Record<string, unknown> = { ...input, schemaVersion: 5 };
      if (!Array.isArray(compositions)) return migrated;
      migrated['compositions'] = compositions.map((c) => {
        if (typeof c !== 'object' || c === null) return c;
        const comp = c as Record<string, unknown>;
        const layers = comp['layers'];
        if (!Array.isArray(layers)) return comp;
        let changed = false;
        const nextLayers = layers.map((layer: unknown, index: number) => {
          if (typeof layer !== 'object' || layer === null) return layer;
          const l = layer as Record<string, unknown>;
          if (l['kind'] !== 'solid' || l['solid'] !== undefined) return layer;
          changed = true;
          return { ...l, solid: legacySolid(index, inputSpace) };
        });
        return changed ? { ...comp, layers: nextLayers } : comp;
      });
      return migrated;
    },
  },
  {
    from: 5,
    to: 6,
    describe: 'Version only: v6 adds colour/vec2 tracks, markers, a work area and a layer time offset, all absent from v5 projects (schema v6).',
    migrate(input) {
      /**
       * Every v6 addition is optional and its absence means exactly what a v5 project did: no
       * colour or vec2 animation, no markers, the whole composition as the work area, and every
       * layer's frame 0 at the composition's frame 0. So nothing is written; the document is
       * identical apart from `schemaVersion`, which `schema-fixtures.test.ts` asserts.
       */
      return { ...input, schemaVersion: 6 };
    },
  },
  {
    from: 6,
    to: 7,
    describe: 'Version only: v7 adds track mattes, glow / gradient-ramp / fill / tint effects and a second effect colour, all absent from v6 projects (schema v7, R5).',
    migrate(input) {
      /**
       * Every v7 addition is optional or a new enum value, and its absence means exactly what a v6
       * project did: no matte, and only the six v6 effect types. Nothing is written; the document is
       * identical apart from `schemaVersion`, which `schema-fixtures.test.ts` asserts.
       */
      return { ...input, schemaVersion: 7 };
    },
  },
  {
    from: 7,
    to: 8,
    describe: 'Version only: v8 adds imported 3D models (a model asset kind and model scene objects), absent from v7 projects (schema v8, R6).',
    migrate(input) {
      /**
       * A v7 project has no model assets and no model objects, and both are new enum values whose
       * absence means exactly what v7 did. Nothing is written; `schema-fixtures.test.ts` asserts the
       * migrated document is identical apart from `schemaVersion`.
       */
      return { ...input, schemaVersion: 8 };
    },
  },
  {
    from: 8,
    to: 9,
    describe: 'Version only: v9 adds scene tone mapping (a curve and an exposure), absent from v8 projects (schema v9, R6 follow-up F3).',
    migrate(input) {
      /**
       * A v8 scene has no `toneMapping`, and its absence means exactly what v8 drew: no curve.
       * Nothing is written; `schema-fixtures.test.ts` asserts the migrated document is identical
       * apart from `schemaVersion`.
       */
      return { ...input, schemaVersion: 9 };
    },
  },
  {
    from: 9,
    to: 10,
    describe: 'v10 gives every audio clip a composition: existing clips are assigned to the first composition, whose frames they were already placed in; export presets are new and absent (schema v10, R7.7/R7.5).',
    migrate(input) {
      /**
       * Before v10 clips were project-level, but every consumer — playback, analysis grids and the
       * export mixdown — read their `startFrame` in the frames of `compositions[0]` (R3.5). Assigning
       * them to that composition therefore changes nothing that plays or exports from it: J6
       * checks a pre-v10 project exports the same audio as before. Nothing else is written.
       */
      const audio = input['audio'];
      if (!isRecord(audio) || !Array.isArray(audio['clips'])) return { ...input, schemaVersion: 10 };
      const compositions = input['compositions'];
      const first = Array.isArray(compositions) && isRecord(compositions[0]) ? compositions[0]['id'] : undefined;
      if (typeof first !== 'string') return { ...input, schemaVersion: 10 };
      const clips = audio['clips'].map((clip: unknown) => (isRecord(clip) && clip['compositionId'] === undefined ? { ...clip, compositionId: first } : clip));
      return { ...input, audio: { ...audio, clips }, schemaVersion: 10 };
    },
  },
  {
    from: 10,
    to: 11,
    describe: 'Version only: v11 lets a model object play one of its model\'s animation clips, absent from v10 projects (schema v11, R8.8).',
    migrate(input) {
      /**
       * A v10 model object has no `animation`, and its absence means exactly what v10 drew: the
       * model at rest. Nothing is written; `schema-fixtures.test.ts` asserts the migrated document is
       * identical apart from `schemaVersion`.
       */
      return { ...input, schemaVersion: 11 };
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
