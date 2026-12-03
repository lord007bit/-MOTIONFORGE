/**
 * Stage 4 inspector sections: blend mode, the effect stack, and masks.
 *
 * The brief for Stage 4 says every visible control must work, and that a control
 * which cannot run must say why rather than sit there accepting input. That rule
 * shapes this file:
 *
 *  - Every mutation goes through `effectCommands` and then to `onCommand`, which
 *    the caller routes through the undo history. There is no local state that
 *    could drift from the document, so undo and redo update this panel for free.
 *  - Controls are disabled only when the document genuinely cannot accept the
 *    edit (no layer, non-shape layer, already at the end of the stack), and the
 *    reason is in the `title` and the accessible name.
 *  - Effect parameters come from `EFFECT_CATALOGUE`, so the slider range, the step
 *    and the "reset" value are one definition shared with the command layer.
 *
 * The panel is deliberately not keyframeable yet: effect parameters are not in
 * `ANIMATABLE_PROPERTIES`, and `@mf/anim` remains the sole animation authority.
 * Offering a keying button that wrote nowhere would be the fake control the brief
 * forbids, so the limitation is stated in the panel and in the report instead.
 */
import { useState } from 'react';
import type { BlendMode, Effect, Layer, Mask, ProjectDocument, Rgba } from '@mf/doc';
import {
  BLEND_MODE_LABELS,
  EFFECT_CATALOGUE,
  EFFECT_PARAM_PRESETS,
  EFFECT_PRESETS,
  MASK_MODES,
  defaultGeometry,
  effectSpec,
  nextSubId,
  effectCommands,
} from '../../commands/effectCommands.js';
import { matteCandidates, setLayerMatte, TRACK_MATTE_MODES } from '../../commands/matteCommands.js';
import { NumberField } from '@mf/ui';
import styles from './Panels.module.css';

export interface EffectsPanelProps {
  /** Present only so handlers can bail when there is nothing to edit. */
  readonly document: ProjectDocument | null;
  readonly layer: Layer | null;
  /** One undoable command. The caller resolves it against the live document. */
  readonly onCommand: (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => void;
  /**
   * Opens and closes one undo entry around a slider drag (R8.1). Without it every step of a drag is
   * its own entry, which is how effect sliders behaved until R8: dragging Blur from 0 to 20 needed
   * twenty undos. Optional so the panel still works (one entry per step) where no history exists.
   */
  readonly onGesture?: { readonly begin: (label: string) => void; readonly end: () => void };
  /** See the note on `ParticlePanelProps.chrome`. These panels have no outer heading, so it only
   *  marks the section frame. */
  readonly chrome?: 'bare' | 'framed';
  /** Shared playhead, shown because effect values may be animated in future. */
  readonly frame?: number;
  /**
   * Create a new shape layer of the given kind.
   *
   * Shape layers are the subject of this whole panel, so creating one belongs
   * here rather than in the Layers panel — and it keeps the Layers panel's
   * existing markup and test contracts untouched.
   */
  readonly onCreateShapeLayer?: (kind: 'rect' | 'ellipse' | 'polygon' | 'line' | 'path') => void;
}

/** `#rrggbb` for a colour input, ignoring alpha (which the input cannot show). Same mapping as the Text panel. */
function toHex(color: Rgba): string {
  const channel = (v: number): string => Math.round(Math.min(Math.max(v, 0), 1) * 255).toString(16).padStart(2, '0');
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

function fromHex(hex: string, alpha: number): Rgba | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const part = (offset: number): number => Number.parseInt(match[1]!.slice(offset, offset + 2), 16) / 255;
  return { r: part(0), g: part(2), b: part(4), a: alpha };
}

/** Format a number for display without trailing zeros. */
function fmt(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

function EffectRow({
  effect,
  index,
  count,
  disabled,
  onCommand,
  onGesture,
  layerId,
}: {
  readonly effect: Effect;
  readonly index: number;
  readonly count: number;
  readonly disabled: boolean;
  readonly onCommand: EffectsPanelProps['onCommand'];
  readonly onGesture: EffectsPanelProps['onGesture'];
  readonly layerId: string;
}) {
  const [open, setOpen] = useState(false);
  const spec = effectSpec(effect.type);
  // An effect type that is in the document but not in the catalogue came from an
  // imported file. It is shown, and it is editable in the sense that it can be
  // reordered, disabled or removed — but it cannot be re-created, so the panel says
  // so instead of rendering an empty parameter list with no explanation.
  const label = spec?.label ?? effect.type;

  return (
    <div
      className={styles['stackItem']}
      data-enabled={effect.enabled && effect.opacity > 0}
      data-selected={open}
      data-testid={`effect-item-${effect.id}`}
      data-effect-type={effect.type}
    >
      <div className={styles['stackItemHead']}>
        <button
          type="button"
          className={styles['iconButton']}
          data-on={effect.enabled}
          aria-pressed={effect.enabled}
          aria-label={`${effect.enabled ? 'Disable' : 'Enable'} ${label}`}
          title={effect.enabled ? 'Disable this effect' : 'Enable this effect'}
          disabled={disabled}
          onClick={() => {
            onCommand(`${effect.enabled ? 'Disable' : 'Enable'} ${label}`, (doc) =>
              effectCommands.setEffectEnabled(doc, layerId, effect.id, !effect.enabled),
            );
          }}
        >
          {effect.enabled ? '◉' : '○'}
        </button>
        <button
          type="button"
          className={styles['stackItemName']}
          aria-expanded={open}
          aria-label={`${label} parameters`}
          onClick={() => { setOpen((v) => !v); }}
        >
          {label}
        </button>
        <span className={styles['stackItemKind']}>{open ? '▾' : '▸'}</span>
        <button
          type="button"
          className={styles['iconButton']}
          aria-label={`Move ${label} earlier in the stack`}
          title="Move earlier"
          disabled={disabled || index === 0}
          onClick={() => {
            onCommand(`Move ${label} earlier`, (doc) => effectCommands.moveEffect(doc, layerId, effect.id, -1));
          }}
        >
          ↑
        </button>
        <button
          type="button"
          className={styles['iconButton']}
          aria-label={`Move ${label} later in the stack`}
          title="Move later"
          disabled={disabled || index === count - 1}
          onClick={() => {
            onCommand(`Move ${label} later`, (doc) => effectCommands.moveEffect(doc, layerId, effect.id, 1));
          }}
        >
          ↓
        </button>
        <button
          type="button"
          className={styles['iconButton']}
          aria-label={`Remove ${label}`}
          title="Remove this effect"
          disabled={disabled}
          onClick={() => {
            onCommand(`Remove ${label}`, (doc) => effectCommands.removeEffect(doc, layerId, effect.id));
          }}
        >
          ×
        </button>
      </div>

      {open && (
        <div className={styles['stackItemBody']}>
          {spec ? (
            <>
              <p className={styles['hintLine']}>{spec.description}</p>
              {spec.params.map((param) => {
                const value = effect.params[param.key] ?? param.default;
                if (param.options) {
                  // A switch (gradient-ramp shape): labelled choices, one pressed.
                  return (
                    <div key={param.key} className={styles['paramRow']}>
                      <span className={styles['paramLabel']} id={`fx-${effect.id}-${param.key}`}>{param.label}</span>
                      <div role="group" aria-labelledby={`fx-${effect.id}-${param.key}`} style={{ display: 'flex', gap: 4 }}>
                        {param.options.map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            className={styles['addButton']}
                            aria-pressed={value === option.value}
                            data-testid={`param-option-${effect.id}-${param.key}-${option.value}`}
                            disabled={disabled}
                            onClick={() => {
                              onCommand(`Set ${label} ${param.label} to ${option.label}`, (doc) =>
                                effectCommands.setEffectParam(doc, layerId, effect.id, param.key, option.value),
                              );
                            }}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                }
                const setParam = (next: number): void => {
                  onCommand(`Set ${label} ${param.label}`, (doc) => effectCommands.setEffectParam(doc, layerId, effect.id, param.key, next));
                };
                return (
                  <div key={param.key}>
                    {/* The shared field (R8.1): the name, the exact value (typed, stepped, or scrubbed
                        on the name), committed once per edit. It replaces a name / read-out row and a
                        raw number box that committed on every keystroke. */}
                    <NumberField
                      label={param.label}
                      ariaLabel={`${label} ${param.label} value`}
                      value={value}
                      min={param.min}
                      max={param.max}
                      step={param.step}
                      precision={3}
                      disabled={disabled}
                      testId={`param-value-${effect.id}-${param.key}`}
                      {...(param.unit ? { unit: param.unit } : {})}
                      onCommit={setParam}
                    />
                    <div className={styles['sliderLine']}>
                      <input
                        className={styles['slider']}
                        type="range"
                        min={param.min}
                        max={param.max}
                        step={param.step}
                        value={value}
                        aria-label={`${label} ${param.label}`}
                        disabled={disabled}
                        onPointerDown={() => { onGesture?.begin(`Set ${label} ${param.label}`); }}
                        onPointerUp={() => { onGesture?.end(); }}
                        onPointerCancel={() => { onGesture?.end(); }}
                        onChange={(e) => { setParam(Number(e.currentTarget.value)); }}
                      />
                    </div>
                  </div>
                );
              })}
              {(spec.colors ?? []).map((colorSpec) => {
                const colour = effect[colorSpec.key] ?? colorSpec.default;
                const inputId = `fx-${effect.id}-${colorSpec.key}`;
                return (
                  <div key={colorSpec.key}>
                    <div className={styles['paramRow']}>
                      <label className={styles['paramLabel']} htmlFor={inputId}>{colorSpec.label}</label>
                      <input
                        id={inputId}
                        type="color"
                        className={styles['colourInput']}
                        data-testid={`effect-colour-${effect.id}-${colorSpec.key}`}
                        value={toHex(colour)}
                        disabled={disabled}
                        onChange={(e) => {
                          const next = fromHex(e.currentTarget.value, colour.a);
                          if (!next) return;
                          onCommand(`Set ${label} ${colorSpec.label}`, (doc) =>
                            effectCommands.setEffectColor(doc, layerId, effect.id, colorSpec.key, next),
                          );
                        }}
                      />
                    </div>
                    {effect.type === 'fill' ? (
                      // A fill's colour opacity is how much of the colour replaces the layer's own.
                      <div className={styles['sliderLine']}>
                        <input
                          className={styles['slider']}
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={colour.a}
                          aria-label={`${label} ${colorSpec.label} opacity`}
                          data-testid={`effect-colour-alpha-${effect.id}-${colorSpec.key}`}
                          disabled={disabled}
                          onChange={(e) => {
                            const a = Number(e.currentTarget.value);
                            onCommand(`Set ${label} ${colorSpec.label} opacity`, (doc) =>
                              effectCommands.setEffectColor(doc, layerId, effect.id, colorSpec.key, { ...colour, a }),
                            );
                          }}
                        />
                        <span className={styles['paramValue']}>{Math.round(colour.a * 100)}%</span>
                      </div>
                    ) : null}
                  </div>
                );
              })}
              <div>
                <div className={styles['paramRow']}>
                  <span className={styles['paramLabel']}>Mix</span>
                  <span className={styles['paramValue']}>{Math.round(effect.opacity * 100)}%</span>
                </div>
                <div className={styles['sliderLine']}>
                  <input
                    className={styles['slider']}
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={effect.opacity}
                    aria-label={`${label} mix`}
                    disabled={disabled}
                    onChange={(e) => {
                      const next = Number(e.currentTarget.value);
                      onCommand(`Set ${label} mix`, (doc) =>
                        effectCommands.setEffectOpacity(doc, layerId, effect.id, next),
                      );
                    }}
                  />
                </div>
              </div>
              {(EFFECT_PARAM_PRESETS[effect.type] ?? []).length > 0 ? (
                // Presets per effect (R5 UX track): one button per look, like the stack presets
                // below — each reachable with Tab and named for what it does.
                <div className={styles['addRow']} role="group" aria-label={`${label} presets`}>
                  {EFFECT_PARAM_PRESETS[effect.type]!.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={styles['addButton']}
                      data-testid={`effect-preset-${effect.id}-${preset.id}`}
                      title={preset.description}
                      aria-label={`Apply the ${preset.label} preset to ${label}`}
                      disabled={disabled}
                      onClick={() => {
                        onCommand(`Apply ${label} preset ${preset.label}`, (doc) =>
                          effectCommands.applyEffectParamPreset(doc, layerId, effect.id, preset.id),
                        );
                      }}
                    >
                      ✦ {preset.label}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className={styles['addRow']}>
                <button
                  type="button"
                  className={styles['addButton']}
                  aria-label={`Reset ${label} to its defaults`}
                  disabled={disabled}
                  onClick={() => {
                    onCommand(`Reset ${label}`, (doc) => effectCommands.resetEffect(doc, layerId, effect.id));
                  }}
                >
                  Reset
                </button>
              </div>
            </>
          ) : (
            <p className={styles['warnLine']}>
              This effect type is not offered by the editor, so it has no parameter controls.
              It can still be reordered, disabled or removed, and the renderer reports it
              explicitly if it cannot draw it.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function MaskRow({
  mask,
  index,
  count,
  disabled,
  onCommand,
  layerId,
}: {
  readonly mask: Mask;
  readonly index: number;
  readonly count: number;
  readonly disabled: boolean;
  readonly onCommand: EffectsPanelProps['onCommand'];
  readonly layerId: string;
}) {
  const [open, setOpen] = useState(false);
  const modeLabel = MASK_MODES.find((m) => m.mode === mask.mode)?.label ?? mask.mode;

  return (
    <div
      className={styles['stackItem']}
      data-enabled={true}
      data-selected={open}
      data-testid={`mask-item-${mask.id}`}
      data-mask-mode={mask.mode}
      data-mask-inverted={mask.inverted}
    >
      <div className={styles['stackItemHead']}>
        <button
          type="button"
          className={styles['iconButton']}
          data-on={mask.inverted}
          aria-pressed={mask.inverted}
          aria-label={`${mask.inverted ? 'Un-invert' : 'Invert'} mask ${mask.name}`}
          title={mask.inverted ? 'Inverted: coverage is flipped' : 'Invert coverage'}
          disabled={disabled}
          onClick={() => {
            onCommand(`${mask.inverted ? 'Un-invert' : 'Invert'} mask`, (doc) =>
              effectCommands.setMaskInverted(doc, layerId, mask.id, !mask.inverted),
            );
          }}
        >
          {mask.inverted ? '◑' : '◐'}
        </button>
        <button
          type="button"
          className={styles['stackItemName']}
          aria-expanded={open}
          aria-label={`Mask ${mask.name} parameters`}
          onClick={() => { setOpen((v) => !v); }}
        >
          {mask.name}
        </button>
        <span className={styles['stackItemKind']}>{modeLabel}</span>
        <button
          type="button"
          className={styles['iconButton']}
          aria-label={`Move mask ${mask.name} earlier`}
          title="Move earlier in the mask order"
          disabled={disabled || index === 0}
          onClick={() => {
            onCommand('Move mask earlier', (doc) => effectCommands.moveMask(doc, layerId, mask.id, -1));
          }}
        >
          ↑
        </button>
        <button
          type="button"
          className={styles['iconButton']}
          aria-label={`Move mask ${mask.name} later`}
          title="Move later in the mask order"
          disabled={disabled || index === count - 1}
          onClick={() => {
            onCommand('Move mask later', (doc) => effectCommands.moveMask(doc, layerId, mask.id, 1));
          }}
        >
          ↓
        </button>
        <button
          type="button"
          className={styles['iconButton']}
          aria-label={`Remove mask ${mask.name}`}
          title="Remove this mask"
          disabled={disabled}
          onClick={() => {
            onCommand('Remove mask', (doc) => effectCommands.removeMask(doc, layerId, mask.id));
          }}
        >
          ×
        </button>
      </div>

      {open && (
        <div className={styles['stackItemBody']}>
          <div className={styles['paramRow']}>
            <span className={styles['paramLabel']}>Mode</span>
          </div>
          <select
            className={styles['select']}
            value={mask.mode}
            aria-label="Mask mode"
            disabled={disabled}
            onChange={(e) => {
              const mode = e.currentTarget.value as Mask['mode'];
              onCommand(`Set mask mode to ${mode}`, (doc) => effectCommands.setMaskMode(doc, layerId, mask.id, mode));
            }}
          >
            {MASK_MODES.map((m) => (
              <option key={m.mode} value={m.mode}>{m.label} — {m.hint}</option>
            ))}
          </select>

          <div className={styles['paramRow']}>
            <span className={styles['paramLabel']}>Feather</span>
            <span className={styles['paramValue']}>{fmt(mask.feather)}px</span>
          </div>
          <div className={styles['sliderLine']}>
            <input
              className={styles['slider']}
              type="range"
              min={0}
              max={100}
              step={1}
              value={mask.feather}
              aria-label="Mask feather"
              disabled={disabled}
              onChange={(e) => {
                const next = Number(e.currentTarget.value);
                onCommand('Set mask feather', (doc) => effectCommands.setMaskFeather(doc, layerId, mask.id, next));
              }}
            />
          </div>

          <div className={styles['paramRow']}>
            <span className={styles['paramLabel']}>Shape</span>
          </div>
          <select
            className={styles['select']}
            value={mask.geometry.kind}
            aria-label="Mask shape"
            disabled={disabled}
            onChange={(e) => {
              const kind = e.currentTarget.value as Mask['geometry']['kind'];
              // A shape change resets the geometry to a visible default: carrying
              // the old numbers across a kind change would produce a mask with
              // fields the new shape does not read.
              const geometry = defaultGeometry(kind);
              onCommand(`Set mask shape to ${kind}`, (doc) =>
                effectCommands.setMaskGeometry(doc, layerId, mask.id, geometry),
              );
            }}
          >
            <option value="rect">Rectangle</option>
            <option value="ellipse">Ellipse</option>
            <option value="polygon">Polygon</option>
            <option value="path">Path</option>
          </select>
          <p className={styles['hintLine']}>
            Line masks are rejected at validation: a zero-area mask has no defined inside.
          </p>
        </div>
      )}
    </div>
  );
}

/** `+ Shape` buttons used both for creating a layer and for changing one's kind. */
function ShapeKindButtons({
  kinds,
  labelPrefix,
  testIdPrefix,
  onPick,
}: {
  readonly kinds: readonly ('rect' | 'ellipse' | 'polygon' | 'line' | 'path')[];
  readonly labelPrefix: string;
  readonly testIdPrefix: string;
  readonly onPick: (kind: 'rect' | 'ellipse' | 'polygon' | 'line' | 'path') => void;
}) {
  return (
    <div className={styles['addRow']}>
      {kinds.map((kind) => (
        <button
          key={kind}
          type="button"
          className={styles['addButton']}
          data-testid={`${testIdPrefix}${kind}`}
          aria-label={`${labelPrefix} ${kind}`}
          onClick={() => { onPick(kind); }}
        >
          {kind}
        </button>
      ))}
    </div>
  );
}

/**
 * Track matte (R5.3): which layer of the composition mattes this one, and how. The Layers panel
 * offers the same modes against the layer directly above; this picks any layer.
 */
function TrackMatteSection({
  document,
  layer,
  onCommand,
}: {
  readonly document: ProjectDocument | null;
  readonly layer: Layer;
  readonly onCommand: EffectsPanelProps['onCommand'];
}) {
  const layerId = layer.id as string;
  const candidates = document ? matteCandidates(document, layerId) : [];
  const matte = layer.matte;
  const missing = matte !== undefined && !candidates.some((l) => l.id === matte.layerId);
  return (
    <div className={styles['stackSection']} data-testid="track-matte-section">
      <div className={styles['stackHeader']}>
        <span className={styles['stackTitle']}>Track matte</span>
      </div>
      {candidates.length === 0 ? (
        <p className={styles['stackEmpty']} data-testid="track-matte-empty">
          A track matte is another layer of this composition. Add a second layer to use one.
        </p>
      ) : (
        <>
          <select
            className={styles['select']}
            value={matte ? (matte.layerId as string) : ''}
            aria-label="Track matte layer"
            data-testid="track-matte-layer"
            onChange={(e) => {
              const source = e.currentTarget.value;
              onCommand(source ? 'Set track matte' : 'Remove track matte', (doc) =>
                setLayerMatte(doc, layerId, source ? { layerId: source, mode: matte?.mode ?? 'alpha' } : null),
              );
            }}
          >
            <option value="">None</option>
            {candidates.map((l) => (
              <option key={l.id} value={l.id}>{l.name}</option>
            ))}
          </select>
          <select
            className={styles['select']}
            value={matte?.mode ?? 'alpha'}
            aria-label="Track matte mode"
            data-testid="track-matte-mode"
            disabled={!matte}
            onChange={(e) => {
              const mode = e.currentTarget.value;
              if (!matte) return;
              onCommand('Set track matte mode', (doc) => setLayerMatte(doc, layerId, { layerId: matte.layerId as string, mode }));
            }}
          >
            {TRACK_MATTE_MODES.map((m) => (
              <option key={m.mode} value={m.mode}>{m.label}</option>
            ))}
          </select>
          <p className={missing ? styles['warnLine'] : styles['hintLine']}>
            {missing
              ? 'The matte layer no longer exists, so nothing of this layer is shown. Pick another matte or None.'
              : matte
                ? `${TRACK_MATTE_MODES.find((m) => m.mode === matte.mode)?.description ?? ''} The matte layer is hidden; it is used only as a stencil.`
                : 'Show this layer only where another layer is opaque or bright. Choosing a matte hides that layer.'}
          </p>
        </>
      )}
    </div>
  );
}

export function EffectsPanel({ document, layer, onCommand, onGesture, frame, onCreateShapeLayer }: EffectsPanelProps) {
  if (!layer) {
    return (
      <div className={styles['stackSection']} data-testid="effects-panel">
        <div className={styles['stackHeader']}>
          <span className={styles['stackTitle']}>Add a shape layer</span>
        </div>
        {onCreateShapeLayer ? (
          <>
            <ShapeKindButtons
              kinds={['rect', 'ellipse', 'polygon', 'line', 'path']}
              labelPrefix="Add a shape layer:"
              testIdPrefix="create-shape-"
              onPick={onCreateShapeLayer}
            />
            <p className={styles['hintLine']}>
              Creates a new layer with a visible fill, then selects it so its blend,
              effects and masks can be edited here.
            </p>
          </>
        ) : null}
        <p className={styles['rowMeta']}>
          Select a layer to edit its blend mode, effects and masks.
        </p>
      </div>
    );
  }

  const layerId = layer.id;
  // Composites and groups take blend modes too, but a mask or effect on a group
  // applies to its flattened children — that is documented behaviour, not a
  // restriction, so the controls stay enabled.
  const isShape = layer.kind === 'shape';
  const effects = layer.effects ?? [];
  const masks = layer.masks ?? [];
  const blend = layer.blend ?? 'normal';

  return (
    <div className={styles['effectsRoot']} data-testid="effects-panel" data-layer-id={layerId}>
      {/* ---- blend ---------------------------------------------------- */}
      <div className={styles['stackSection']}>
        <div className={styles['stackHeader']}>
          <span className={styles['stackTitle']}>Blend</span>
        </div>
        <select
          className={styles['select']}
          value={blend}
          aria-label="Layer blend mode"
          data-testid="blend-select"
          onChange={(e) => {
            const mode = e.currentTarget.value as BlendMode;
            onCommand(`Set blend to ${mode}`, (doc) => effectCommands.setLayerBlend(doc, layerId, mode));
          }}
        >
          {BLEND_MODE_LABELS.map((b) => (
            <option key={b.mode} value={b.mode}>{b.label}</option>
          ))}
        </select>
        <p className={styles['hintLine']}>
          Blend happens in linear light against everything already below the layer.
          {blend !== 'normal' && ' A non-normal blend isolates this layer onto its own surface.'}
        </p>
      </div>

      {/* ---- track matte (R5.3) --------------------------------------- */}
      <TrackMatteSection document={document} layer={layer} onCommand={onCommand} />

      {/* ---- shape geometry ------------------------------------------- */}
      <div className={styles['stackSection']}>
        <div className={styles['stackHeader']}>
          <span className={styles['stackTitle']}>Shape</span>
        </div>
        {isShape ? (
          <>
            <div className={styles['paramRow']}>
              <span className={styles['paramLabel']}>Kind</span>
              <span className={styles['paramValue']}>{layer.shape?.kind ?? '—'}</span>
            </div>
            <p className={styles['hintLine']}>
              Use the viewport transform handles for position, scale and rotation.
              Geometry is edited here.
            </p>
            <ShapeKindButtons
              kinds={['rect', 'ellipse', 'polygon', 'line', 'path']}
              labelPrefix="Change this layer to a"
              testIdPrefix="shape-kind-"
              onPick={(kind) => {
                onCommand(`Change shape to ${kind}`, (doc) =>
                  effectCommands.setLayerGeometry(doc, layerId, defaultGeometry(kind)),
                );
              }}
            />
            {/*
              Adding a *new* shape layer stays available while a shape layer is
              selected. Showing the creator only when nothing was selected made the
              first shape the last one: after it was created and auto-selected, the
              control disappeared.
            */}
            {onCreateShapeLayer ? (
              <>
                <p className={styles['hintLine']}>Add another shape layer:</p>
                <ShapeKindButtons
                  kinds={['rect', 'ellipse', 'polygon', 'line', 'path']}
                  labelPrefix="Add a shape layer:"
                  testIdPrefix="create-shape-"
                  onPick={onCreateShapeLayer}
                />
              </>
            ) : null}
            <div className={styles['paramRow']}>
              <span className={styles['paramLabel']}>Fill opacity</span>
              <span className={styles['paramValue']}>{fmt((layer.fill?.a ?? 0) * 100)}%</span>
            </div>
            <div className={styles['sliderLine']}>
              <input
                className={styles['slider']}
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={layer.fill?.a ?? 0}
                aria-label="Fill opacity"
                onPointerDown={() => { onGesture?.begin('Set fill opacity'); }}
                onPointerUp={() => { onGesture?.end(); }}
                onPointerCancel={() => { onGesture?.end(); }}
                onChange={(e) => {
                  const a = Number(e.currentTarget.value);
                  const base = layer.fill ?? { r: 1, g: 1, b: 1, a: 1 };
                  onCommand('Set fill opacity', (doc) =>
                    effectCommands.setLayerFill(doc, layerId, { ...base, a }),
                  );
                }}
              />
            </div>
            <NumberField
              label="Stroke"
              ariaLabel="Stroke width"
              value={layer.stroke?.width ?? 0}
              min={0}
              step={0.5}
              precision={2}
              unit="px"
              testId="stroke-width"
              onCommit={(width) => {
                if (width === 0) {
                  onCommand('Remove stroke', (doc) => effectCommands.setLayerStroke(doc, layerId, null));
                  return;
                }
                const color = layer.stroke?.color ?? { r: 0, g: 0, b: 0, a: 1 };
                onCommand('Set stroke width', (doc) => effectCommands.setLayerStroke(doc, layerId, { color, width }));
              }}
            />
          </>
        ) : (
          <>
            <p className={styles['hintLine']}>
              This layer is a {layer.kind}. Shape geometry applies only to shape layers.
            </p>
            {onCreateShapeLayer ? (
              <>
                <p className={styles['hintLine']}>Add a shape layer:</p>
                <ShapeKindButtons
                  kinds={['rect', 'ellipse', 'polygon', 'line', 'path']}
                  labelPrefix="Add a shape layer:"
                  testIdPrefix="create-shape-"
                  onPick={onCreateShapeLayer}
                />
              </>
            ) : null}
          </>
        )}
      </div>

      {/* ---- effects -------------------------------------------------- */}
      <div className={styles['stackSection']}>
        <div className={styles['stackHeader']}>
          <span className={styles['stackTitle']}>Effects</span>
          <span className={styles['rowTag']}>{effects.length}</span>
        </div>
        {effects.length === 0 ? (
          <p className={styles['stackEmpty']} data-testid="effects-empty">
            No effects. Effects apply from top to bottom after the layer is drawn.
          </p>
        ) : (
          effects.map((effect, index) => (
            <EffectRow
              key={effect.id}
              effect={effect}
              index={index}
              count={effects.length}
              disabled={false}
              onCommand={onCommand}
              onGesture={onGesture}
              layerId={layerId}
            />
          ))
        )}
        <div className={styles['addRow']}>
          {EFFECT_CATALOGUE.map((spec) => (
            <button
              key={spec.type}
              type="button"
              className={styles['addButton']}
              data-testid={`add-effect-${spec.type}`}
              title={spec.description}
              aria-label={`Add ${spec.label} effect`}
              onClick={() => {
                const id = nextSubId('fx', effects);
                onCommand(`Add ${spec.label}`, (doc) => effectCommands.addEffect(doc, layerId, spec.type, id));
              }}
            >
              + {spec.label}
            </button>
          ))}
        </div>
        <p className={styles['hintLine']}>Presets add a ready-made stack you can then edit:</p>
        <div className={styles['addRow']} role="group" aria-label="Effect presets">
          {EFFECT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={styles['addButton']}
              data-testid={`add-preset-${preset.id}`}
              title={preset.description}
              aria-label={`Add the ${preset.label} preset`}
              onClick={() => {
                onCommand(`Add ${preset.label} preset`, (doc) => effectCommands.applyEffectPreset(doc, layerId, preset.id));
              }}
            >
              ✦ {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* ---- masks ---------------------------------------------------- */}
      <div className={styles['stackSection']}>
        <div className={styles['stackHeader']}>
          <span className={styles['stackTitle']}>Masks</span>
          <span className={styles['rowTag']}>{masks.length}</span>
        </div>
        {masks.length === 0 ? (
          <p className={styles['stackEmpty']} data-testid="masks-empty">
            No masks. Coverage starts at 1 everywhere, so the layer is fully visible.
          </p>
        ) : (
          masks.map((mask, index) => (
            <MaskRow
              key={mask.id}
              mask={mask}
              index={index}
              count={masks.length}
              disabled={false}
              onCommand={onCommand}
              layerId={layerId}
            />
          ))
        )}
        <div className={styles['addRow']}>
          {(['rect', 'ellipse', 'polygon', 'path'] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className={styles['addButton']}
              data-testid={`add-mask-${kind}`}
              aria-label={`Add a ${kind} mask`}
              onClick={() => {
                const id = nextSubId('mask', masks);
                const mask: Mask = {
                  id,
                  name: `Mask ${String(masks.length + 1)}`,
                  mode: 'intersect',
                  inverted: false,
                  feather: 0,
                  geometry: defaultGeometry(kind),
                };
                onCommand('Add mask', (doc) => effectCommands.addMask(doc, layerId, mask));
              }}
            >
              + {kind}
            </button>
          ))}
        </div>
        <p className={styles['hintLine']}>
          Masks combine in list order: add reveals, subtract hides, intersect keeps.
          Inversion flips coverage before it is combined.
        </p>
      </div>

      <p className={styles['hintLine']} data-testid="stage4-keyframe-note">
        Effect parameters are not keyframeable in this stage; the keying controls above
        cover transform properties. Frame {frame ?? 0}.
      </p>
    </div>
  );
}
