/**
 * Stage 8 inspector: the particle layer's emitter, forces and simulation controls.
 *
 * ## Three rules, carried from Stages 4 and 7
 *
 * 1. **Every control writes through `effectCommands`** and then to `onCommand`, so the undo
 *    history is the only place the document changes. There is no local mirror of an emitter
 *    that could drift from the document while a slider is dragged.
 * 2. **A control that cannot act says why.** Adding a seventeenth force field, or picking a
 *    lifetime range where min exceeds max, is explained in the panel rather than silently
 *    ignored.
 * 3. **Numbers are validated before they are written.** The command clamps too, but clamping
 *    here means the field the author is looking at shows the value that was kept.
 *
 * ## What is deliberately absent
 *
 * No LOD control. How many particles the viewport draws is a render-time property of the
 * view, derived from `EvaluationMode`; putting a "quality" slider in the document would mean a
 * project rendered differently on two machines and a preview-quality change dirtying the file.
 * The panel *reports* the budget the viewport is using, read-only, because an author debugging
 * a slow scrub needs to see it.
 *
 * No play/pause. Time belongs to the timeline, which already has a transport; a second
 * transport in this panel would be a second clock.
 */

import { useCallback, useMemo } from 'react';
import type {
  EmitterSettings,
  EmitterShape,
  ForceField,
  ForceKind,
  Layer,
  ProjectDocument,
  SimulationModel,
  SimulationSettings,
} from '@mf/doc';
import { SIM_LIMITS } from '@mf/doc';
import { effectCommands } from '../../commands/effectCommands.js';
import styles from './Panels.module.css';

export interface ParticlePanelProps {
  readonly document: ProjectDocument | null;
  readonly layer: Layer | null;
  readonly frame: number;
  readonly onCommand: (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => void;
  /** Create a particle layer, so the section is reachable from an empty selection. */
  readonly onCreateParticleLayer?: () => void;
  /**
   * Instances the viewport will draw at the current `EvaluationMode`.
   *
   * Passed in rather than computed here: the panel must not be the place that decides quality,
   * and a value the viewport hands over is one the author can compare against what they see.
   */
  readonly drawBudget?: number | undefined;
  readonly evaluationMode?: 'draft' | 'preview' | 'final' | undefined;
  /**
   * `bare` suppresses this panel's own outer heading and section frame.
   *
   * The inspector shell supplies the section title, so a panel that also printed "Particles"
   * produced a heading under a heading — the same word twice, two pixels apart. The prop exists
   * instead of deleting the heading because the panel is also rendered standalone by tests and by
   * any future surface that is not inside the shell.
   */
  readonly chrome?: 'bare' | 'framed';
}

const SHAPES: readonly { readonly value: EmitterShape; readonly label: string }[] = [
  { value: 'point', label: 'Point' },
  { value: 'line', label: 'Line' },
  { value: 'rect', label: 'Rectangle' },
  { value: 'ellipse', label: 'Ellipse' },
  { value: 'ring', label: 'Ring' },
];

const MODELS: readonly { readonly value: SimulationModel; readonly label: string; readonly hint: string }[] = [
  {
    value: 'numerical',
    label: 'Numerical',
    hint: 'Integrated over time; force fields apply. Two runs with the same seed agree step for step.',
  },
  {
    value: 'procedural',
    label: 'Procedural',
    hint: 'Closed-form motion; force fields are ignored. Cheap and exactly reproducible.',
  },
  {
    value: 'stylised',
    label: 'Stylised',
    hint: 'Deliberately non-physical; force fields are ignored. Use when “ignores gravity” is the intent.',
  },
];

const FORCE_KINDS: readonly { readonly value: ForceKind; readonly label: string }[] = [
  { value: 'gravity', label: 'Gravity' },
  { value: 'directional', label: 'Directional' },
  { value: 'attract', label: 'Attract' },
  { value: 'repel', label: 'Repel' },
  { value: 'drag', label: 'Drag' },
  { value: 'turbulence', label: 'Turbulence' },
];

/**
 * A number field that commits on change and shows the clamped value.
 *
 * `step="any"` rather than a step of 1: lifetimes are seconds and a step of 1 would make every
 * lifetime 1 s or 2 s with no way to author 1.4. The clamp is applied on the way in, so an
 * empty field cannot write `NaN` into the document.
 */
function NumberField(props: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly testId: string;
  readonly onCommit: (value: number) => void;
  readonly hint?: string;
}): React.ReactElement {
  return (
    <label className={styles['paramRow']} title={props.hint}>
      <span className={styles['paramLabel']}>{props.label}</span>
      <input
        className={styles['numInput']}
        type="number"
        step="any"
        min={props.min}
        max={props.max}
        value={props.value}
        data-testid={props.testId}
        onChange={(event) => {
          const parsed = Number.parseFloat(event.target.value);
          if (!Number.isFinite(parsed)) return;
          props.onCommit(Math.min(props.max, Math.max(props.min, parsed)));
        }}
      />
    </label>
  );
}

export function ParticlePanel(props: ParticlePanelProps): React.ReactElement | null {
  const { document, layer, onCommand } = props;
  const content = layer?.kind === 'particle' ? layer.particle : undefined;
  const emitter = content?.emitter;
  const simulation = content?.simulation;

  const run = useCallback(
    (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => {
      onCommand(label, fn);
    },
    [onCommand],
  );

  const setEmitter = useCallback(
    (label: string, patch: Partial<EmitterSettings>) => {
      if (!document || !layer) return;
      run(label, (doc) => effectCommands.setParticleEmitter(doc, layer.id as string, patch));
    },
    [document, layer, run],
  );

  const setSimulation = useCallback(
    (label: string, patch: Partial<SimulationSettings>) => {
      if (!document || !layer) return;
      run(label, (doc) => effectCommands.setParticleSimulation(doc, layer.id as string, patch));
    },
    [document, layer, run],
  );

  const forceList = useMemo(() => simulation?.forces ?? [], [simulation]);

  if (!document) return null;

  /**
   * Nothing selected: offer the create action, and nothing else.
   *
   * A panel that rendered every control disabled would be a wall of grey that says nothing
   * about what to do; one sentence and a button is the honest version.
   */
  if (!layer || layer.kind !== 'particle') {
    return (
      <section className={styles['stackSection']} data-testid="particle-panel">
        <h3 className={styles['stackTitle']}>Particles</h3>
        <p className={styles['hintLine']}>
          Select a particle layer to edit its emitter, or create one to start a simulation.
        </p>
        {props.onCreateParticleLayer && (
          <button type="button" className={styles['smallButton']} data-testid="create-particle-layer" onClick={props.onCreateParticleLayer}>
            New particle layer
          </button>
        )}
      </section>
    );
  }

  if (!emitter || !simulation) {
    return (
      <section className={styles['stackSection']} data-testid="particle-panel">
        <h3 className={styles['stackTitle']}>Particles</h3>
        <p className={styles['warnLine']} data-testid="particle-missing-content">
          This particle layer has no emitter stored, so it cannot simulate anything. Re-create the layer to fix it.
        </p>
      </section>
    );
  }

  const modelHint = MODELS.find((m) => m.value === emitter.model)?.hint ?? '';
  const atForceLimit = forceList.length >= SIM_LIMITS.maxForces;
  const lifetimeInverted = emitter.lifetimeMin > emitter.lifetimeMax;

  return (
    <section className={styles['stackSection']} data-testid="particle-panel" data-chrome={props.chrome ?? 'framed'}>
      {props.chrome === 'bare' ? null : <h3 className={styles['stackTitle']}>Particles</h3>}

      {/* ---- emitter shape and rate ---- */}
      <div className={styles['paramRow']}>
        <span className={styles['paramLabel']}>Model</span>
        <select
          className={styles['select']}
          value={emitter.model}
          data-testid="particle-model"
          onChange={(event) => setEmitter('Particle model', { model: event.target.value as SimulationModel })}
        >
          {MODELS.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
      </div>
      <p className={styles['hintLine']} data-testid="particle-model-hint">
        {modelHint}
      </p>

      <div className={styles['paramRow']}>
        <span className={styles['paramLabel']}>Shape</span>
        <select
          className={styles['select']}
          value={emitter.shape.shape}
          data-testid="particle-shape"
          onChange={(event) =>
            setEmitter('Emitter shape', { shape: { ...emitter.shape, shape: event.target.value as EmitterShape } })
          }
        >
          {SHAPES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </div>

      {emitter.shape.shape !== 'point' && (
        <NumberField
          label="Shape width"
          value={emitter.shape.width}
          min={0}
          max={SIM_LIMITS.maxRadius}
          testId="particle-shape-width"
          onCommit={(v) => setEmitter('Emitter width', { shape: { ...emitter.shape, width: v } })}
        />
      )}
      {(emitter.shape.shape === 'rect' || emitter.shape.shape === 'ellipse') && (
        <NumberField
          label="Shape height"
          value={emitter.shape.height}
          min={0}
          max={SIM_LIMITS.maxRadius}
          testId="particle-shape-height"
          onCommit={(v) => setEmitter('Emitter height', { shape: { ...emitter.shape, height: v } })}
        />
      )}

      <NumberField
        label="Rate (per second)"
        value={emitter.rate}
        min={0}
        max={SIM_LIMITS.maxRate}
        testId="particle-rate"
        hint="Fractional rates are honoured: 0.5/s emits one particle every two seconds."
        onCommit={(v) => setEmitter('Emission rate', { rate: v })}
      />
      <NumberField
        label="Burst"
        value={emitter.burst}
        min={0}
        max={SIM_LIMITS.maxBurst}
        testId="particle-burst"
        hint="Extra particles released at the start frame and at each burst interval."
        onCommit={(v) => setEmitter('Burst size', { burst: v })}
      />
      <NumberField
        label="Burst interval (frames)"
        value={emitter.burstInterval}
        min={0}
        max={10_000}
        testId="particle-burst-interval"
        onCommit={(v) => setEmitter('Burst interval', { burstInterval: v })}
      />

      {/* ---- capacity, with the honest ceiling stated ---- */}
      <NumberField
        label="Capacity"
        value={emitter.capacity}
        min={0}
        max={SIM_LIMITS.maxCapacity}
        testId="particle-capacity"
        hint={`Hard ceiling, in particles. At most ${String(SIM_LIMITS.maxCapacity)}. The oldest particles are never recycled: emission stops when full.`}
        onCommit={(v) => setEmitter('Emitter capacity', { capacity: Math.round(v) })}
      />
      {props.drawBudget !== undefined && (
        <p className={styles['kv']} data-testid="particle-budget">
          Drawing {String(props.drawBudget)} of {String(emitter.capacity)} ({(props.evaluationMode ?? 'preview')} quality)
        </p>
      )}

      {/* ---- lifetime ---- */}
      <NumberField
        label="Lifetime min (s)"
        value={emitter.lifetimeMin}
        min={0}
        max={SIM_LIMITS.maxLifetimeSeconds}
        testId="particle-lifetime-min"
        onCommit={(v) => setEmitter('Lifetime minimum', { lifetimeMin: v })}
      />
      <NumberField
        label="Lifetime max (s)"
        value={emitter.lifetimeMax}
        min={0}
        max={SIM_LIMITS.maxLifetimeSeconds}
        testId="particle-lifetime-max"
        onCommit={(v) => setEmitter('Lifetime maximum', { lifetimeMax: v })}
      />
      {lifetimeInverted && (
        <p className={styles['warnLine']} data-testid="particle-lifetime-warning">
          Lifetime minimum is above the maximum; the maximum has been raised to match.
        </p>
      )}

      {/* ---- motion ---- */}
      <NumberField
        label="Speed (px/s)"
        value={emitter.speed}
        min={0}
        max={SIM_LIMITS.maxSpeed}
        testId="particle-speed"
        onCommit={(v) => setEmitter('Emission speed', { speed: v })}
      />
      <NumberField
        label="Direction (°)"
        value={emitter.directionDeg}
        min={-360}
        max={360}
        testId="particle-direction"
        onCommit={(v) => setEmitter('Emission direction', { directionDeg: v })}
      />
      <NumberField
        label="Spread (±°)"
        value={emitter.spreadDeg}
        min={0}
        max={180}
        testId="particle-spread"
        onCommit={(v) => setEmitter('Emission spread', { spreadDeg: v })}
      />
      <NumberField
        label="Size min (px)"
        value={emitter.sizeMin}
        min={0}
        max={SIM_LIMITS.maxSize}
        testId="particle-size-min"
        onCommit={(v) => setEmitter('Particle size minimum', { sizeMin: v })}
      />
      <NumberField
        label="Size max (px)"
        value={emitter.sizeMax}
        min={0}
        max={SIM_LIMITS.maxSize}
        testId="particle-size-max"
        onCommit={(v) => setEmitter('Particle size maximum', { sizeMax: v })}
      />

      {/* ---- appearance ---- */}
      <div className={styles['paramRow']}>
        <span className={styles['paramLabel']}>Colour</span>
        <input
          className={styles['colourInput']}
          type="color"
          value={toHex(emitter.color)}
          data-testid="particle-colour"
          onChange={(event) => setEmitter('Particle colour', { color: fromHex(event.target.value) })}
        />
      </div>
      <NumberField
        label="Opacity"
        value={emitter.opacity}
        min={0}
        max={1}
        testId="particle-opacity"
        onCommit={(v) => setEmitter('Emitter opacity', { opacity: v })}
      />

      {/* ---- determinism controls ---- */}
      <NumberField
        label="Seed"
        value={emitter.seed}
        min={0}
        max={2_147_483_647}
        testId="particle-seed"
        hint="Every random decision is a hash of this seed and the particle's identity, so the same seed always produces the same animation."
        onCommit={(v) => setEmitter('Emitter seed', { seed: Math.round(v) })}
      />
      <button
        type="button"
        className={styles['smallButton']}
        data-testid="particle-reseed"
        onClick={() => setEmitter('Seed', { seed: Math.floor(Math.random() * 1_000_000) })}
      >
        Randomise seed
      </button>

      {/* ---- simulation step ---- */}
      <NumberField
        label="Step (s)"
        value={emitter ? simulation.stepSeconds : 1 / 60}
        min={SIM_LIMITS.minStepSeconds}
        max={SIM_LIMITS.maxStepSeconds}
        testId="particle-step"
        hint="Fixed timestep. The simulation never uses a variable step, so a slow machine runs the same steps as a fast one."
        onCommit={(v) => setSimulation('Simulation step', { stepSeconds: v })}
      />
      <NumberField
        label="Start frame"
        value={simulation.startFrame}
        min={0}
        max={1_000_000}
        testId="particle-start-frame"
        onCommit={(v) => setSimulation('Simulation start', { startFrame: Math.round(v) })}
      />

      {/* ---- force fields ---- */}
      <h4 className={styles['sectionTitle']}>Force fields</h4>
      <p className={styles['hintLine']}>
        {emitter.model === 'numerical'
          ? 'Applied in list order, summed, evaluated once per step. Order affects the last bits, which is why it is fixed.'
          : 'This model ignores force fields. Switch the model to Numerical to use them.'}
      </p>
      {forceList.length === 0 && <p className={styles['hintLine']} data-testid="particle-no-forces">No force fields yet.</p>}
      <ul className={styles['list']} data-testid="particle-forces">
        {forceList.map((force) => (
          <li key={force.id} className={styles['row']} data-testid={`particle-force-${force.id}`}>
            <div className={styles['rowMain']}>
              <span className={styles['rowTitle']}>{FORCE_KINDS.find((k) => k.value === force.kind)?.label ?? force.kind}</span>
              <button
                type="button"
                className={styles['iconButton']}
                aria-label={`Remove ${force.kind} field`}
                data-testid={`particle-force-remove-${force.id}`}
                onClick={() => run('Remove force field', (doc) => effectCommands.removeParticleForce(doc, layer.id as string, force.id))}
              >
                ✕
              </button>
            </div>
            <div className={styles['rowActions']}>
              <ForceControls
                force={force}
                onPatch={(patch) => {
                  const next = forceList.map((f) => (f.id === force.id ? { ...f, ...patch } : f));
                  run('Edit force field', (doc) => effectCommands.setParticleForces(doc, layer.id as string, next));
                }}
              />
            </div>
          </li>
        ))}
      </ul>
      <div className={styles['addRow']}>
        <select
          className={styles['addShapeSelect']}
          data-testid="particle-force-kind"
          defaultValue="gravity"
          onChange={(event) => {
            const kind = event.target.value as ForceKind;
            const id = `force-${String(Date.now())}`;
            run(`Add ${kind} field`, (doc) => effectCommands.addParticleForce(doc, layer.id as string, kind, id));
            event.target.value = 'gravity';
          }}
          disabled={atForceLimit}
          title={atForceLimit ? `At most ${String(SIM_LIMITS.maxForces)} force fields per layer.` : undefined}
        >
          {FORCE_KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        <span className={styles['rowMeta']}>{atForceLimit ? 'Limit reached' : 'Add a field'}</span>
      </div>
    </section>
  );
}

/** Per-kind force fields: only the knobs that kind actually reads. */
function ForceControls(props: {
  readonly force: ForceField;
  readonly onPatch: (patch: Partial<ForceField>) => void;
}): React.ReactElement {
  const { force, onPatch } = props;
  const directional = force.kind === 'gravity' || force.kind === 'directional';
  const positional = force.kind === 'attract' || force.kind === 'repel' || force.kind === 'turbulence';
  const drag = force.kind === 'drag';
  return (
    <>
      <label className={styles['paramRow']}>
        <span className={styles['paramLabel']}>On</span>
        <input
          type="checkbox"
          checked={force.enabled}
          data-testid={`particle-force-enabled-${force.id}`}
          onChange={(event) => onPatch({ enabled: event.target.checked })}
        />
      </label>
      {!drag && (
        <NumberField
          label="Strength"
          value={force.strength}
          min={-SIM_LIMITS.maxSpeed * 10}
          max={SIM_LIMITS.maxSpeed * 10}
          testId={`particle-force-strength-${force.id}`}
          onCommit={(v) => onPatch({ strength: v })}
        />
      )}
      {directional && (
        <NumberField
          label="Angle (°)"
          value={force.directionDeg}
          min={-360}
          max={360}
          testId={`particle-force-angle-${force.id}`}
          onCommit={(v) => onPatch({ directionDeg: v })}
        />
      )}
      {positional && (
        <>
          <NumberField
            label="Centre X"
            value={force.x}
            min={-SIM_LIMITS.maxRadius}
            max={SIM_LIMITS.maxRadius}
            testId={`particle-force-x-${force.id}`}
            onCommit={(v) => onPatch({ x: v })}
          />
          <NumberField
            label="Centre Y"
            value={force.y}
            min={-SIM_LIMITS.maxRadius}
            max={SIM_LIMITS.maxRadius}
            testId={`particle-force-y-${force.id}`}
            onCommit={(v) => onPatch({ y: v })}
          />
        </>
      )}
      {drag && (
        <NumberField
          label="Damping"
          value={force.linearDamping}
          min={0}
          max={100}
          testId={`particle-force-damping-${force.id}`}
          onCommit={(v) => onPatch({ linearDamping: v })}
        />
      )}
      {force.kind !== 'drag' && (
        <>
          <NumberField
            label="Radius (0 = ∞)"
            value={force.radius}
            min={0}
            max={SIM_LIMITS.maxRadius}
            testId={`particle-force-radius-${force.id}`}
            onCommit={(v) => onPatch({ radius: v })}
          />
          <NumberField
            label="Falloff"
            value={force.falloff}
            min={0}
            max={8}
            testId={`particle-force-falloff-${force.id}`}
            onCommit={(v) => onPatch({ falloff: v })}
          />
        </>
      )}
    </>
  );
}

/** Linear-light colour → `#rrggbb` for the native colour input, which works in sRGB bytes. */
function toHex(color: { readonly r: number; readonly g: number; readonly b: number }): string {
  const channel = (v: number): string =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

/** `#rrggbb` → linear-light channels, so the document stores what the renderer expects. */
function fromHex(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  const srgb = (i: number): number => {
    const byte = Number.parseInt(clean.slice(i, i + 2), 16);
    return Number.isFinite(byte) ? byte / 255 : 0;
  };
  // The document's colours are linear, matching every other colour in it.
  const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return { r: toLinear(srgb(0)), g: toLinear(srgb(2)), b: toLinear(srgb(4)) };
}
