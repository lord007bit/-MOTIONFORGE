import { Fragment } from 'react';
import { ColorField, NumberField, Panel, Vec2Field } from '@mf/ui';
import type { Composition, ProjectDocument } from '@mf/doc';
import { ANIMATABLE_PROPERTIES, TRANSFORM_PROPERTY_SPECS, resolveTransform, type AnimatableProperty } from '@mf/anim';
import type { DocumentKeyframe } from '@mf/doc';
import styles from './Panels.module.css';

export interface InspectorPanelProps {
  readonly project: ProjectDocument | null;
  readonly composition: Composition | null;
  /** Shared selection. The inspector is the third surface that must agree. */
  readonly selectedLayerId?: string | null;
  /** Shared playhead: keying writes at this frame, and resolved values are read at it. */
  readonly frame?: number;
  /** Create or remove a keyframe for a property at the current frame. */
  readonly onToggleKey?: (property: AnimatableProperty, exists: boolean) => void;
  /** Write a transform property. Routed to a command by the caller. */
  readonly onSetProperty?: (property: AnimatableProperty, value: number) => void;
  /**
   * Live preview during a scrub, and the gesture boundaries around it.
   *
   * `NumberField` separates "the value is moving" from "the value is final" for exactly this reason:
   * a drag must move the artwork on every pointer move but leave **one** undo entry behind. Without
   * `onBeginScrub`/`onEndScrub` the commit path would record a history entry per intermediate value.
   */
  readonly onScrubProperty?: ((property: AnimatableProperty, value: number) => void) | undefined;
  readonly onBeginScrub?: (() => void) | undefined;
  readonly onEndScrub?: (() => void) | undefined;
  /** The graph attached to the selected layer, if any. */
  readonly layerGraph?: { readonly id: string; readonly name: string; readonly nodes: number } | null;
  /** Why the selected layer is not drawn in the current preview frame, when it is not. */
  readonly skipReason?: string | null;
  /** Create and attach a graph to the selected layer. */
  readonly onCreateGraph?: () => void;
  /** Remove the graph from the selected layer (the graph itself survives). */
  readonly onDetachGraph?: () => void;
  /**
   * `bare` drops this panel's own `Panel` frame and title.
   *
   * The inspector shell owns the section heading, so the panel's "Inspector" title became a second
   * heading for the same region. The frames are also nested bordered boxes, which is the
   * "border around every group" pattern — the shell's section boundary already expresses the edge.
   */
  readonly chrome?: 'bare' | 'framed';
  /**
   * The Parent control (R3.4): the groups the selected layer may be put in (its own descendants
   * are left out, so a cycle cannot be chosen), and why it cannot be reparented when it cannot.
   */
  readonly parent?: {
    readonly value: string | null;
    readonly options: readonly { readonly id: string; readonly name: string; readonly depth: number }[];
    readonly blockedReason: string | null;
    readonly onChange: (parentId: string | null) => void;
  } | undefined;
  /**
   * Per-layer fields beyond the transform (R3 UX track): the anchor for every layer, size and
   * colour for a solid, and a way into a precomp. Each callback is one command, one undo entry.
   */
  readonly layerExtras?: {
    readonly anchor: { readonly x: number; readonly y: number; readonly onChange: (x: number, y: number) => void };
    readonly solid?: {
      readonly width: number;
      readonly height: number;
      readonly hex: string;
      readonly onSize: (width: number, height: number) => void;
      readonly onColour: (hex: string) => void;
    };
    readonly compositionRef?: { readonly name: string; readonly onOpen: () => void };
  } | undefined;
  /** Open the active composition's settings dialog. */
  readonly onCompositionSettings?: (() => void) | undefined;
}

/** Labels come from the property registry (R4.1), the one place every surface reads them from. */
const PROPERTY_LABEL = Object.fromEntries(TRANSFORM_PROPERTY_SPECS.map((p) => [p.path, p.label])) as Record<AnimatableProperty, string>;

/**
 * Read-only inspector for Stage 1. It reports the real values held in the
 * canonical document rather than accepting edits: numeric property editing is
 * a Stage 3 concern, and an editable control that does not yet write through
 * the command/undo path would be exactly the fake control the brief forbids.
 */

export function InspectorPanel({
  project,
  composition,
  selectedLayerId = null,
  frame = 0,
  onToggleKey,
  onSetProperty,
  onScrubProperty,
  onBeginScrub,
  onEndScrub,
  layerGraph = null,
  skipReason = null,
  onCreateGraph,
  onDetachGraph,
  chrome = 'framed',
  parent,
  layerExtras,
  onCompositionSettings,
}: InspectorPanelProps) {
  if (!project || !composition) {
    return (
      chrome === 'bare'
        ? <p className={styles['rowMeta']}>No project open.</p>
        : (
          <Panel title="Inspector" labelledBy="inspector-panel-embedded-title">
            <p className={styles['rowMeta']}>No project open.</p>
          </Panel>
        )
    );
  }

  const s = composition.settings;
  const fps = s.fpsNumerator / s.fpsDenominator;
  const playhead = frame;
  const seconds = s.durationFrames / fps;
  const layer = selectedLayerId
    ? composition.layers.find((l) => l.id === selectedLayerId) ?? null
    : null;

  // Transform values shown are the *resolved* values at the shared playhead —
  // animated where keyed, static where not. Reading the authored transform here
  // would make the panel disagree with the canvas the moment anything is
  // animated, which is the exact inconsistency the coordination layer exists to
  // prevent.
  const tracksByLayer = new Map<string, import('@mf/anim').Track>();
  if (layer) {
    for (const t of composition.tracks) {
      if (t.layerId !== layer.id) continue;
      if (!(ANIMATABLE_PROPERTIES as readonly string[]).includes(t.property)) continue;
      tracksByLayer.set(`${t.layerId}::${t.property}`, {
        layerId: t.layerId,
        property: t.property as AnimatableProperty,
        keys: t.keys,
      });
    }
  }
  const resolved = layer
    ? resolveTransform(layer.id, layer.transform, tracksByLayer, playhead)
    : null;

  /** Is this property keyed at the current frame? Drives the keying button state. */
  const keyedAt = (property: AnimatableProperty): boolean => {
    if (!layer) return false;
    const track = composition.tracks.find((t) => t.layerId === layer.id && t.property === property);
    return track ? track.keys.some((k: DocumentKeyframe) => k.frame === playhead) : false;
  };

  /** The panel body, shared by both chrome modes so the two cannot drift. */
  const body = (
    <>
  {/*
    The selection section comes first: it is the thing the user just acted
    on in another surface, so it belongs above project metadata rather than
    below it. Values are read-only because property editing goes through
    Stage 3's timeline and command path; an editable field that did not
    write through commands would be a fake control.
  */}
  {layer ? (
    <>
      <dl className={styles['kv']} data-testid="inspector-selection">
        <dt>Name</dt><dd>{layer.name}</dd>
        <dt>Kind</dt><dd>{layer.kind}</dd>
        <dt>Visible</dt><dd>{layer.visible ? 'Yes' : 'Hidden'}</dd>
        <dt>Locked</dt><dd>{layer.locked ? 'Yes' : 'No'}</dd>
        {parent ? (
          <>
            <dt><label htmlFor="inspector-parent">Parent</label></dt>
            <dd>
              <select
                id="inspector-parent"
                className={styles['select']}
                value={parent.value ?? ''}
                disabled={parent.blockedReason !== null}
                aria-describedby={parent.blockedReason ? 'inspector-parent-why' : undefined}
                title={parent.blockedReason ?? 'The group this layer belongs to. It stays where it is on screen.'}
                onChange={(e) => { parent.onChange(e.currentTarget.value === '' ? null : e.currentTarget.value); }}
              >
                <option value="">None</option>
                {parent.options.map((o) => (
                  <option key={o.id} value={o.id}>{`${'\u2003'.repeat(o.depth)}${o.name}`}</option>
                ))}
              </select>
            </dd>
          </>
        ) : null}
      </dl>
      {parent?.blockedReason ? <p id="inspector-parent-why" className={styles['rowMeta']}>{parent.blockedReason}</p> : null}
      {/* Same wording the viewport caption and export queue use (skip-presentation.ts, `skipNoticeFor`). */}
      {skipReason ? (
        <p className={styles['skipNotice']} role="status" data-testid="inspector-skip-reason">
          {skipReason}
        </p>
      ) : null}
      {/*
        A graph is attached to the layer's **effect position**: the layer renders
        through the graph instead of through its effect stack, and validation
        refuses a layer that claims both. Stated in the UI because a user who has
        effects and adds a graph needs to know where they went — the answer is that
        they cannot have both, before they click.
      */}
      {layerGraph ? (
        <>
          <dl className={styles['kv']} data-testid="inspector-graph">
            <dt>Graph</dt><dd>{layerGraph.name}</dd>
            <dt>Nodes</dt><dd>{layerGraph.nodes}</dd>
          </dl>
          {layer.kind === 'group' ? (
            <p className={styles['rowMeta']}>A group layer has no pixels of its own, so its graph will not render.</p>
          ) : null}
          {onDetachGraph ? (
            <button type="button" className={styles['smallButton'] ?? ''} onClick={onDetachGraph}>
              Remove graph from layer
            </button>
          ) : null}
        </>
      ) : layer.kind === 'group' ? (
        <p className={styles['rowMeta']}>Group layers cannot host a graph.</p>
      ) : (
        <>
          <p className={styles['rowMeta']}>
            Filter this layer through a node graph. A layer renders through either its graph or its effect
            stack, not both.
          </p>
          {onCreateGraph ? (
            <button type="button" className={styles['smallButton'] ?? ''} onClick={onCreateGraph}>
              Add node graph
            </button>
          ) : null}
        </>
      )}
      {/*
        No heading here.
        
        The disclosure this panel lives in is *already* titled `Transform`, so the `<h3>`
        that used to sit at this point printed the word twice in a row — the section
        header, then a second heading immediately below it, with the first one reading as
        an empty section because its own body came after the duplicate. A disclosure owns
        exactly one heading; the panel's own sub-headings (`Selection`, `Node Graph`) are
        gone in the same pass for the same reason.
      */}
      {/*
        Editable transform values.

        Editing writes through a command, and what that command does depends
        on the property's state — stated here once because it is the rule the
        whole panel follows:

          - not animated          → the edit sets the authored (static) value;
          - animated, keyed here  → the edit updates that key and leaves the
                                    static alone (deleting the key restores it);
          - animated, not keyed   → the edit writes a key at this frame.

        The third case is a key rather than a static write specifically because
        a static write would be **invisible**: the track overrides the static
        on every frame it covers, so the field would accept the number and then
        display the old value again. A control that appears to do nothing is
        worse than one that reports why it cannot act.
      */}
      {/*
        The transform fields are the shared `NumberField`, not a local input.

        Each one now scrubs on its label drag, steps by 1 (×10 with Shift, ×0.1 with Alt) from the
        keyboard, shows its unit inside the field, and commits a *single* undo entry per completed
        drag — none of which a bare `<input type="number">` can do. The accessible role is unchanged
        (`spinbutton` with the same name), so existing keyboard and test contracts still hold.
      */}
      <dl className={styles['kv']} data-testid="inspector-transform">
        {(
          [
            ['transform.x', 'X', resolved?.x ?? 0, 1, '', 1, undefined, undefined],
            ['transform.y', 'Y', resolved?.y ?? 0, 1, '', 1, undefined, undefined],
            ['transform.scaleX', 'Scale X', resolved?.scaleX ?? 1, 3, '', 0.01, 0.01, undefined],
            ['transform.scaleY', 'Scale Y', resolved?.scaleY ?? 1, 3, '', 0.01, 0.01, undefined],
            ['transform.rotationDeg', 'Rotation', resolved?.rotationDeg ?? 0, 1, '°', 1, undefined, undefined],
            ['transform.opacity', 'Opacity', resolved?.opacity ?? 1, 2, '', 0.01, 0, 1],
          ] as const
        ).map(([property, label, value, digits, unit, step, min, max]) => (
          <Fragment key={property}>
            {/**
             * The label lives **inside** the field, and nowhere else.
             *
             * It used to be printed twice — once by this `<dt>` and once by `NumberField`'s
             * own label — in a two-column grid that gave each copy half the dock. The
             * result was a full name on the left and a clipped one on the right:
             * `Scale X` … `Sc…`, `Rotation` … `Ro…`, `Opacity` … `O…`. Deleting the
             * duplicate gives the single label the whole row, and moves the scrub handle
             * under the name the user is actually aiming at.
             *
             * `<dt>` stays as the grid cell so the two rows keep their alignment; it is
             * empty of text, and the field's own `<label for>` keeps the pairing for
             * assistive technology.
             */}
            <dt className={styles['kvHidden']} aria-hidden="true" />
            <dd className={styles['kvFull']}>
              <NumberField
                label={label}
                value={Number(value.toFixed(digits))}
                precision={digits}
                step={step}
                {...(unit === '' ? {} : { unit })}
                {...(min === undefined ? {} : { min })}
                {...(max === undefined ? {} : { max })}
                testId={`inspector-${property}`}
                disabled={!layer}
                title={layer ? `Drag ${label} to scrub; ↑/↓ to step` : 'Select a layer to edit its transform'}
                {...(onScrubProperty ? { onScrub: (next: number) => { onScrubProperty(property, next); } } : {})}
                onCommit={(next) => { onSetProperty?.(property, next); }}
                onScrubStart={onBeginScrub}
                onScrubEnd={onEndScrub}
              />
            </dd>
          </Fragment>
        ))}
      </dl>
      {layerExtras ? (
        <div className={styles['extras']} data-testid="inspector-layer-extras">
          {layerExtras.compositionRef ? (
            <button
              type="button"
              className={styles['smallButton'] ?? ''}
              onClick={layerExtras.compositionRef.onOpen}
              title="Edit the composition this layer shows (or double-click it in the viewport)"
            >
              Open “{layerExtras.compositionRef.name}”
            </button>
          ) : null}
          {layerExtras.solid ? (
            <>
              <Vec2Field
                label="Size"
                x={layerExtras.solid.width}
                y={layerExtras.solid.height}
                min={1}
                precision={0}
                testId="inspector-solid-size"
                title="The solid’s own size in pixels, before scale"
                onCommit={(w, h) => { layerExtras.solid?.onSize(Math.round(w), Math.round(h)); }}
              />
              <ColorField label="Colour" value={layerExtras.solid.hex} testId="inspector-solid-colour" onCommit={layerExtras.solid.onColour} />
            </>
          ) : null}
          <Vec2Field
            label="Anchor"
            x={layerExtras.anchor.x}
            y={layerExtras.anchor.y}
            testId="inspector-anchor"
            title="The point of the layer that its position places, and that it scales and rotates about"
            onCommit={layerExtras.anchor.onChange}
          />
        </div>
      ) : null}
      {/*
        Keying. Each row is a real command that writes a keyframe at the
        shared playhead. The button reports its own state (keyed here vs not)
        so it is not a decorative control, and it is disabled with a stated
        reason when no layer is selected.
      */}
      <div className={styles['keyRow']} data-testid="inspector-keying">
        {ANIMATABLE_PROPERTIES.map((property) => {
          const label = PROPERTY_LABEL[property];
          const keyedHere = keyedAt(property);
          return (
            <button
              key={property}
              type="button"
              className={styles['keyButton']}
              data-property={property}
              data-keyed={keyedHere}
              aria-pressed={keyedHere}
              aria-label={`${keyedHere ? 'Remove' : 'Set'} ${label} keyframe at frame ${String(playhead)}`}
              onClick={() => { onToggleKey?.(property, keyedHere); }}
              disabled={!layer}
              title={layer ? undefined : 'Select a layer to key its transform'}
            >
              <span className={styles['keyGlyph']} aria-hidden="true">{keyedHere ? '◆' : '◇'}</span>
              {label}
            </button>
          );
        })}
      </div>
    </>
  ) : (
    <p className={styles['rowMeta']} data-testid="inspector-selection-empty">
      No layer selected. Click a layer in the viewport or the Layers panel.
    </p>
  )}

  <h3 className={styles['sectionTitle']}>Project</h3>
  <dl className={styles['kv']}>
    <dt>Name</dt><dd>{project.name}</dd>
    <dt>Schema</dt><dd>v{project.schemaVersion}</dd>
    <dt>Compositions</dt><dd>{project.compositions.length}</dd>
    <dt>Modified</dt><dd>{new Date(project.updatedAt).toLocaleString()}</dd>
  </dl>

  <h3 className={styles['sectionTitle']}>
    Composition
    {onCompositionSettings ? (
      <button type="button" className={styles['smallButton'] ?? ''} onClick={onCompositionSettings} aria-label="Composition settings" title="Composition settings (Ctrl/⌘+K)">
        Settings…
      </button>
    ) : null}
  </h3>
  <dl className={styles['kv']}>
    <dt>Name</dt><dd>{composition.name}</dd>
    <dt>Size</dt><dd>{s.width} × {s.height}</dd>
    <dt>Frame rate</dt><dd>{fps.toFixed(3).replace(/\.?0+$/, '')} fps{s.fpsDenominator !== 1 ? ` (${String(s.fpsNumerator)}/${String(s.fpsDenominator)})` : ''}</dd>
    <dt>Duration</dt><dd>{s.durationFrames} f · {seconds.toFixed(2)} s</dd>
    <dt>Layers</dt><dd>{composition.layers.length}</dd>
    <dt>Aspect</dt><dd>{(s.width / s.height).toFixed(3)}</dd>
  </dl>

  <h3 className={styles['sectionTitle']}>Background</h3>
  <dl className={styles['kv']}>
    <dt>Colour</dt>
    <dd className="mf-mono">
      {[s.background.r, s.background.g, s.background.b]
        .map((c) => Math.round(c * 255).toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()}
    </dd>
    <dt>Alpha</dt><dd>{s.background.a.toFixed(2)}</dd>
  </dl>
    </>
  );

  if (chrome === 'bare') return body;

  return (
    <Panel title="Inspector" labelledBy="inspector-panel-embedded-title">
      {body}
    </Panel>
  );
}

export interface DiagnosticsPanelProps {
  readonly rows: readonly { readonly label: string; readonly value: string; readonly ok?: boolean }[];
  /** Per-browser preferences shown under the environment rows (BUG-69, R8). */
  readonly keepNotices?: boolean;
  readonly onKeepNoticesChange?: (keep: boolean) => void;
}

/** Honest reporting of the runtime environment: the "no fake claims" surface. */
export function DiagnosticsPanel({ rows, keepNotices, onKeepNoticesChange }: DiagnosticsPanelProps) {
  return (
    <Panel title="Environment" labelledBy="diagnostics-panel-title">
      <div className={styles['devGrid']}>
        {rows.map((r) => (
          <div key={r.label} className={styles['devCell']}>
            <span className={styles['devCellLabel']}>{r.label}</span>
            <span className={styles['devCellValue']} data-ok={r.ok ?? true}>{r.value}</span>
          </div>
        ))}
      </div>
      {onKeepNoticesChange && (
        <>
          <h3 className={styles['sectionTitle']}>Preferences</h3>
          {/*
            BUG-69 (R8): an informational notice fades after a few seconds, which is a time limit
            (SC 2.2.1). This turns it off: every notice then stays until it is dismissed.
          */}
          <label className={styles['prefRow']}>
            <input
              type="checkbox"
              checked={keepNotices ?? false}
              onChange={(event) => { onKeepNoticesChange(event.target.checked); }}
              data-testid="pref-keep-notices"
            />
            <span>Keep notifications until I dismiss them</span>
          </label>
        </>
      )}
    </Panel>
  );
}
