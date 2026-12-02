/**
 * The 3D layer inspector panel.
 *
 * ## Why this is a panel and not a modal
 *
 * A 3D layer's settings — ambient light, shadows, active camera — are things an author changes
 * while *looking* at the scene, so they belong beside the viewport, not on top of it. The panel
 * follows the same shape as `EffectsPanel` and `ParticlePanel`: a section in the inspector stack
 * that appears when a layer of its kind is selected, and a creation button when none is.
 *
 * ## Why every control is a command
 *
 * Ambient intensity, shadow toggling, and camera selection all write into the document. Each goes
 * through `onCommand`, which the workspace routes to the undo history. A control bound directly to
 * a local copy of the scene would look identical and silently disagree with the document the
 * moment an undo ran.
 */
import { ENVIRONMENT_INTENSITY_MAX, TONE_MAPPING_EXPOSURE_RANGE, type DocumentAsset, type ProjectDocument, type ToneMappingOperator } from '@mf/doc';
import type { Layer } from '@mf/doc';
import type { IdSource } from '@mf/core';
import {
  removeSceneCamera,
  setSceneEnvironmentAsset,
  updateSceneEnvironment,
  updateSceneToneMapping,
  removeSceneLight,
  setActiveCamera,
  updateSceneCamera,
  updateSceneLight,
  updateSceneSettings,
} from '../../commands/scene3dCommands.js';
import styles from './Panels.module.css';

export interface Scene3DPanelProps {
  readonly document: ProjectDocument | null;
  readonly layer: Layer | null;
  readonly onCreate3dLayer?: () => void;
  /** Run one document command; the workspace wraps it in an undo entry. */
  readonly onCommand: (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => void;
  /** Open or close the 3D viewport surface. */
  readonly onToggleViewport?: () => void;
  readonly viewportOpen?: boolean;
  /** See the note on `ParticlePanelProps.chrome`. */
  readonly chrome?: 'bare' | 'framed';
  readonly ids: IdSource;
  /** Imported HDR environment maps (R6.7), offered as the scene's environment. */
  readonly environmentAssets?: readonly DocumentAsset[];
  /** Asset ids whose map is decoded and ready to light the scene. */
  readonly loadedEnvironmentIds?: ReadonlySet<string>;
  /** Asset id → why its map could not be decoded. */
  readonly environmentProblems?: Readonly<Record<string, string>>;
}

export function Scene3DPanel(props: Scene3DPanelProps): React.ReactElement {
  const { layer, document: doc, onCommand, onToggleViewport, viewportOpen } = props;

  const createButton = props.onCreate3dLayer ? (
    <button type="button" className={styles.smallButton} data-testid="create-3d-layer" onClick={props.onCreate3dLayer}>
      New 3D layer
    </button>
  ) : null;

  if (!layer || layer.kind !== 'scene3d') {
    return (
      <section className={styles.stackSection} data-testid="scene3d-panel">
        <h3 className={styles.stackTitle}>3D</h3>
        <p className={styles.hintLine}>
          Select a 3D layer to edit its scene, or create one to start from a lit cube.
        </p>
        {createButton}
      </section>
    );
  }

  if (!doc) return <section className={styles.stackSection} data-testid="scene3d-panel" />;

  const scene = layer.scene;
  if (!scene) {
    return (
      <section className={styles.stackSection} data-testid="scene3d-panel">
        <h3 className={styles.stackTitle}>3D</h3>
        <p className={styles.warnLine} data-testid="scene3d-missing-content">
          This layer is marked as 3D but has no scene stored, so it renders nothing. Re-create the
          layer to fix it.
        </p>
      </section>
    );
  }

  const layerId = layer.id;
  const run = onCommand;

  return (
    <section className={styles.stackSection} data-testid="scene3d-panel" data-chrome={props.chrome ?? 'framed'}>
      <div className={styles.stackHeader}>
        {props.chrome === 'bare' ? null : <h3 className={styles.stackTitle}>3D</h3>}
        {onToggleViewport ? (
          <button
            type="button"
            className={`${styles.smallButton} ${viewportOpen ? styles.smallButton : ''}`}
            data-testid="toggle-3d-viewport"
            aria-pressed={viewportOpen ?? false}
            onClick={onToggleViewport}
          >
            {viewportOpen ? 'Hide viewport' : 'Open viewport'}
          </button>
        ) : null}
      </div>

      <dl className={styles.row} data-testid="scene3d-stats">
        <div>
          <dt>Objects</dt>
          <dd>{scene.objects.length}</dd>
        </div>
        <div>
          <dt>Lights</dt>
          <dd>{scene.lights.length}</dd>
        </div>
        <div>
          <dt>Cameras</dt>
          <dd>{scene.cameras.length}</dd>
        </div>
      </dl>

      {/* ---- environment ---- */}
      <h4 className={styles.stackTitle}>Environment</h4>
      <label className={styles.row}>
        <span>Ambient intensity</span>
        <input
          type="range"
          min={0}
          max={4}
          step={0.05}
          value={scene.ambientIntensity}
          data-testid="scene3d-ambient"
          onChange={(event) =>
            run('Set ambient intensity', (current) =>
              updateSceneSettings(current, layerId, { ambientIntensity: Number(event.target.value) }),
            )
          }
        />
        <output className={styles.rowMeta}>{scene.ambientIntensity.toFixed(2)}</output>
      </label>

      <label className={styles.row}>
        <input
          type="checkbox"
          checked={scene.shadowsEnabled}
          data-testid="scene3d-shadows"
          onChange={(event) =>
            run('Toggle shadows', (current) =>
              updateSceneSettings(current, layerId, { shadowsEnabled: event.target.checked }),
            )
          }
        />
        <span>Shadows</span>
      </label>

      <EnvironmentMapControls
        scene={scene}
        layerId={layerId}
        doc={doc}
        run={run}
        assets={props.environmentAssets ?? []}
        loaded={props.loadedEnvironmentIds}
        problems={props.environmentProblems ?? {}}
      />

      <ToneMappingControls scene={scene} layerId={layerId} run={run} />

      {/* ---- lights ---- */}
      <h4 className={styles.stackTitle}>Lights</h4>
      {scene.lights.length === 0 ? (
        <p className={styles.hintLine}>No lights. Ambient light only — objects will look flat.</p>
      ) : (
        <ul className={styles.list}>
          {scene.lights.map((light) => (
            <li key={light.id} className={styles.stackSection}>
              <div className={styles.row}>
                <span className={styles.rowTitle} title={light.name}>
                  {light.name}
                </span>
                <span className={styles.rowMeta}>{light.light.kind}</span>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label={`Delete ${light.name}`}
                  onClick={() => run(`Delete ${light.name}`, (current) => removeSceneLight(current, layerId, light.id))}
                >
                  ×
                </button>
              </div>
              <label className={styles.row}>
                <span>Intensity</span>
                <input
                  type="range"
                  min={0}
                  max={20}
                  step={0.1}
                  value={light.light.intensity}
                  onChange={(event) =>
                    run('Set light intensity', (current) =>
                      updateSceneLight(current, layerId, light.id, {
                        light: { ...light.light, intensity: Number(event.target.value) },
                      }),
                    )
                  }
                />
                <output className={styles.rowMeta}>{light.light.intensity.toFixed(1)}</output>
              </label>
              <label className={styles.row}>
                <input
                  type="checkbox"
                  checked={light.light.castShadow}
                  onChange={(event) =>
                    run('Toggle light shadow', (current) =>
                      updateSceneLight(current, layerId, light.id, {
                        light: { ...light.light, castShadow: event.target.checked },
                      }),
                    )
                  }
                />
                <span>Cast shadow</span>
              </label>
            </li>
          ))}
        </ul>
      )}

      {/* ---- cameras ---- */}
      <h4 className={styles.stackTitle}>Cameras</h4>
      {scene.cameras.length === 0 ? (
        <p className={styles.hintLine}>Using the default view camera. Add a camera to animate one.</p>
      ) : (
        <ul className={styles.list}>
          {scene.cameras.map((camera) => (
            <li key={camera.id} className={styles.stackSection}>
              <div className={styles.row}>
                <button
                  type="button"
                  className={`${styles.listName} ${camera.id === scene.activeCameraId ? styles.isActive : ''}`}
                  aria-pressed={camera.id === scene.activeCameraId}
                  onClick={() => run('Set active camera', (current) => setActiveCamera(current, layerId, camera.id))}
                >
                  {camera.name}
                </button>
                <span className={styles.rowMeta}>{camera.camera.kind}</span>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label={`Delete ${camera.name}`}
                  onClick={() => run(`Delete ${camera.name}`, (current) => removeSceneCamera(current, layerId, camera.id))}
                >
                  ×
                </button>
              </div>
              {camera.camera.kind === 'perspective' ? (
                <label className={styles.row}>
                  <span>Field of view</span>
                  <input
                    type="range"
                    min={1}
                    max={179}
                    step={1}
                    value={camera.camera.fovDeg}
                    onChange={(event) =>
                      run('Set camera fov', (current) =>
                        updateSceneCamera(current, layerId, camera.id, {
                          camera: { ...camera.camera, fovDeg: Number(event.target.value) },
                        }),
                      )
                    }
                  />
                  <output className={styles.rowMeta}>{camera.camera.fovDeg}°</output>
                </label>
              ) : (
                <label className={styles.row}>
                  <span>Ortho height</span>
                  <input
                    type="range"
                    min={0.1}
                    max={100}
                    step={0.1}
                    value={camera.camera.orthoHeight}
                    onChange={(event) =>
                      run('Set ortho height', (current) =>
                        updateSceneCamera(current, layerId, camera.id, {
                          camera: { ...camera.camera, orthoHeight: Number(event.target.value) },
                        }),
                      )
                    }
                  />
                  <output className={styles.rowMeta}>{camera.camera.orthoHeight.toFixed(1)}</output>
                </label>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const TONE_MAPPING_LABELS: Record<ToneMappingOperator, string> = {
  none: 'None (clip at white)',
  aces: 'ACES Filmic',
  agx: 'AgX',
  neutral: 'Neutral (Khronos PBR)',
  reinhard: 'Reinhard',
};

/**
 * Tone mapping (F3): the curve that rolls bright light off instead of clipping it, and the
 * exposure (stops) applied before it. Exposure is shown only with a curve: with none it has no
 * effect, and an inert slider would be a control that lies.
 */
function ToneMappingControls(props: {
  readonly scene: NonNullable<Layer['scene']>;
  readonly layerId: string;
  readonly run: (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => void;
}): React.ReactElement {
  const { scene, layerId, run } = props;
  const mapping = scene.toneMapping ?? null;
  const operator: ToneMappingOperator = mapping?.operator ?? 'none';
  return (
    <div data-testid="scene3d-tone-mapping">
      <label className={styles.row}>
        <span>Tone mapping</span>
        <select
          data-testid="scene3d-tone-mapping-operator"
          value={operator}
          onChange={(event) => {
            const next = event.target.value as ToneMappingOperator;
            run(next === 'none' ? 'Turn off tone mapping' : `Tone map with ${TONE_MAPPING_LABELS[next]}`, (current) =>
              updateSceneToneMapping(current, layerId, { operator: next }),
            );
          }}
        >
          {(Object.keys(TONE_MAPPING_LABELS) as ToneMappingOperator[]).map((key) => (
            <option key={key} value={key}>{TONE_MAPPING_LABELS[key]}</option>
          ))}
        </select>
      </label>
      {mapping && operator !== 'none' && (
        <label className={styles.row}>
          <span>Exposure</span>
          <input
            type="range"
            min={-TONE_MAPPING_EXPOSURE_RANGE}
            max={TONE_MAPPING_EXPOSURE_RANGE}
            step={0.1}
            value={mapping.exposure}
            data-testid="scene3d-tone-mapping-exposure"
            aria-valuetext={`${mapping.exposure > 0 ? '+' : ''}${mapping.exposure.toFixed(1)} stops`}
            onChange={(event) =>
              run('Set exposure', (current) => updateSceneToneMapping(current, layerId, { exposure: Number(event.target.value) }))
            }
          />
          <output className={styles.rowMeta}>{`${mapping.exposure > 0 ? '+' : ''}${mapping.exposure.toFixed(1)} EV`}</output>
        </label>
      )}
    </div>
  );
}

/**
 * The scene's HDR environment (R6.7): which map, how strong, and whether it is also the backdrop.
 * The status line says whether the map is actually lighting the scene, because a map that is still
 * decoding or failed to decode looks exactly like a scene without one.
 */
function EnvironmentMapControls(props: {
  readonly scene: NonNullable<Layer['scene']>;
  readonly layerId: string;
  readonly doc: ProjectDocument;
  readonly run: (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => void;
  readonly assets: readonly DocumentAsset[];
  readonly loaded: ReadonlySet<string> | undefined;
  readonly problems: Readonly<Record<string, string>>;
}): React.ReactElement {
  const { scene, layerId, run } = props;
  const environment = scene.environment ?? null;
  const declared = environment ? (props.doc.assets ?? []).find((a) => a.id === environment.assetId) : undefined;
  const options = [...props.assets];
  if (declared && !options.some((a) => a.id === declared.id)) options.push(declared);
  const status = !environment
    ? props.assets.length === 0
      ? 'No environment map. Import a Radiance .hdr or OpenEXR .exr file in the Media panel to light metals and soft fill.'
      : 'No environment map: the scene is lit by its lights and ambient only.'
    : props.problems[environment.assetId]
      ? `Not lighting the scene: ${props.problems[environment.assetId]!}`
      : props.loaded?.has(environment.assetId)
        ? `Lit by ${declared?.name ?? 'its environment map'}.`
        : 'Loading the environment map…';
  return (
    <div data-testid="scene3d-environment">
      <label className={styles.row}>
        <span>Environment map</span>
        <select
          data-testid="scene3d-environment-map"
          value={environment?.assetId ?? ''}
          onChange={(event) => {
            const id = event.target.value;
            if (id === '') {
              run('Remove environment map', (current) => updateSceneEnvironment(current, layerId, null));
              return;
            }
            const asset = options.find((a) => a.id === id);
            if (!asset) return;
            run(`Light with ${asset.name}`, (current) => {
              const lit = setSceneEnvironmentAsset(current, layerId, asset);
              return 'refused' in lit ? current : lit.doc;
            });
          }}
        >
          <option value="">None</option>
          {options.map((asset) => (
            <option key={asset.id} value={asset.id}>{asset.name}</option>
          ))}
        </select>
      </label>
      {environment && (
        <>
          <label className={styles.row}>
            <span>Environment intensity</span>
            <input
              type="range"
              min={0}
              max={ENVIRONMENT_INTENSITY_MAX}
              step={0.05}
              value={environment.intensity}
              data-testid="scene3d-environment-intensity"
              onChange={(event) =>
                run('Set environment intensity', (current) =>
                  updateSceneEnvironment(current, layerId, { intensity: Number(event.target.value) }),
                )
              }
            />
            <output className={styles.rowMeta}>{environment.intensity.toFixed(2)}</output>
          </label>
          <label className={styles.row}>
            <input
              type="checkbox"
              checked={environment.background}
              data-testid="scene3d-environment-background"
              onChange={(event) =>
                run('Toggle environment background', (current) =>
                  updateSceneEnvironment(current, layerId, { background: event.target.checked }),
                )
              }
            />
            <span>Show as background</span>
          </label>
        </>
      )}
      <p className={`${styles.hintLine ?? ''} ${styles.sceneStatus ?? ''}`} role="status" data-testid="scene3d-environment-status">{status}</p>
    </div>
  );
}
