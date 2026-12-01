/**
 * Project construction. Creating a project is a domain operation, not a UI
 * operation: the shell passes intent (a name), the domain returns a valid,
 * frozen document.
 */
import {
  createIdSource,
  type CompositionId,
  type IdSource,
  type ProjectId,
} from '@mf/core';
import {
  CURRENT_SCHEMA_VERSION,
  DOCUMENT_KIND,
  DEFAULT_COMPOSITION_SETTINGS,
  DEFAULT_PROJECT_SETTINGS,
  freezeDocument,
  IDENTITY_TRANSFORM,
  type Composition,
  type CompositionSettings,
  type Layer,
  type ProjectDocument,
  type SolidContent,
} from './schema.js';
import { legacySolid } from './solid.js';

export const DEFAULT_PROJECT_NAME = 'Untitled Project';
export const DEFAULT_COMPOSITION_NAME = 'Composition 1';

export interface CreateProjectOptions {
  readonly name?: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationFrames?: number;
  readonly ids?: IdSource;
  readonly now?: () => Date;
}

const trimName = (name: string | undefined, fallback: string): string => {
  const trimmed = name?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : fallback;
};

/** A brand-new project: one empty 1920×1080 / 30 fps / 300-frame composition. */
export function createProject(options: CreateProjectOptions = {}): ProjectDocument {
  const ids = options.ids ?? createIdSource();
  const now = options.now ?? (() => new Date());
  const timestamp = now().toISOString();

  const settings: CompositionSettings = {
    ...DEFAULT_COMPOSITION_SETTINGS,
    ...(options.width !== undefined ? { width: options.width } : {}),
    ...(options.height !== undefined ? { height: options.height } : {}),
    ...(options.durationFrames !== undefined ? { durationFrames: options.durationFrames } : {}),
  };

  const composition: Composition = {
    id: ids.next() as CompositionId,
    name: DEFAULT_COMPOSITION_NAME,
    settings,
    layers: [],
    tracks: [],
  };

  return freezeDocument({
    kind: DOCUMENT_KIND,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: ids.next() as ProjectId,
    createdAt: timestamp,
    updatedAt: timestamp,
    name: trimName(options.name, DEFAULT_PROJECT_NAME),
    settings: DEFAULT_PROJECT_SETTINGS,
    compositions: [composition],
  });
}

export interface CreateLayerOptions {
  readonly name?: string;
  readonly kind?: Layer['kind'];
  readonly ids: IdSource;
  /**
   * Initial transform. Omitted means identity, which places the layer's
   * top-left at the composition origin. Callers that stack several new layers
   * should pass an offset so each one is visible.
   */
  readonly transform?: Layer['transform'];
  /**
   * The composition to add to (R3). Omitted means the first composition, which is what every
   * caller meant before compositions could be managed from the UI. An id that matches no
   * composition is a no-op, like every other command given a missing target.
   */
  readonly compositionId?: string;
  /**
   * A solid's colour and size (v5). Omitted for a solid means the appearance a solid added at this
   * position always had — the index hue and 100×100 — so creating a layer looks as it did before
   * v5; the colour then belongs to the layer and survives reordering. Ignored for other kinds.
   */
  readonly solid?: SolidContent;
}

/** Append a layer (on top of the paint order) to a composition, the first one by default. */
export function addLayer(project: ProjectDocument, options: CreateLayerOptions): ProjectDocument {
  const target = options.compositionId === undefined
    ? project.compositions[0]
    : project.compositions.find((c) => c.id === options.compositionId);
  if (!target) return project;

  const kind = options.kind ?? 'solid';
  const layer: Layer = {
    id: options.ids.next() as Layer['id'],
    name: trimName(options.name, 'New Layer'),
    kind,
    visible: true,
    locked: false,
    transform: options.transform ?? IDENTITY_TRANSFORM,
    ...(kind === 'solid'
      ? { solid: options.solid ?? legacySolid(target.layers.length, project.settings.colorConfig.inputSpace) }
      : {}),
  };

  return freezeDocument({
    ...project,
    compositions: project.compositions.map((c) => (c === target ? { ...c, layers: [...c.layers, layer] } : c)),
  });
}

export function renameProject(project: ProjectDocument, name: string): ProjectDocument {
  const next = trimName(name, project.name);
  if (next === project.name) return project;
  return freezeDocument({ ...project, name: next });
}

export const primaryComposition = (project: ProjectDocument): Composition | undefined =>
  project.compositions[0];
