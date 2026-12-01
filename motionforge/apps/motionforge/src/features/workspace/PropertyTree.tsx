/**
 * The property tree (R4.2): every animatable property of the selected layer, from the registry.
 *
 * Rows come from `propertyGroups` (which reads `propertiesOf`), never from a hand-written list, so
 * a property added to the registry appears here with its stopwatch, key navigation and editor
 * without touching this file. `tests/unit/property-coverage.test.tsx` fails if any registry entry
 * of any layer kind cannot be reached and keyed here.
 *
 * Each row: stopwatch (animate / stop animating), label, previous key, key toggle at the playhead,
 * next key, and the value at the playhead as an editor. Groups (Transform, Solid, Mask 1, Gaussian
 * Blur…) are twirl-downs. "Animated only" hides every property without keys, which is what you want
 * when reviewing an animation (After Effects' U).
 *
 * Every control is a real button or field with an accessible name that states what it will do,
 * so the tree is fully keyboard-operable: Tab moves between controls, Enter/Space activates.
 */
import { useState } from 'react';
import { ColorField, NumberField, Vec2Field } from '@mf/ui';
import type { ColorSpaceName } from '@mf/doc';
import type { PropertyValue } from '@mf/anim';
import type { PropertyGroup, PropertyRow } from '../../commands/propertyCommands.js';
import { documentColourToHex, hexToDocumentColour } from '../../app/colour-hex.js';
import styles from './Panels.module.css';

export interface PropertyTreeProps {
  readonly groups: readonly PropertyGroup[];
  readonly frame: number;
  readonly inputSpace: ColorSpaceName;
  /** Why the layer cannot be edited (locked), or null. */
  readonly disabledReason?: string | null;
  readonly onToggleKey: (path: string) => void;
  readonly onSetAnimated: (path: string, animated: boolean) => void;
  readonly onSetValue: (path: string, value: PropertyValue) => void;
  readonly onSeek: (frame: number) => void;
}

export function PropertyTree({ groups, frame, inputSpace, disabledReason = null, onToggleKey, onSetAnimated, onSetValue, onSeek }: PropertyTreeProps) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [animatedOnly, setAnimatedOnly] = useState(false);
  const isOpen = (g: PropertyGroup) => open[g.id] ?? (g.id === 'transform' || g.animated);
  const shown = animatedOnly ? groups.filter((g) => g.animated) : groups;
  const disabled = disabledReason !== null;

  return (
    <div className={styles['propertyTree']} data-testid="property-tree">
      <label className={styles['propertyTreeFilter']}>
        <input type="checkbox" checked={animatedOnly} onChange={(e) => { setAnimatedOnly(e.currentTarget.checked); }} />
        Animated only
      </label>
      {disabledReason ? <p className={styles['rowMeta']}>{disabledReason}</p> : null}
      {shown.length === 0 ? (
        <p className={styles['rowMeta']} data-testid="property-tree-empty">Nothing is animated. Turn on a stopwatch to animate a property.</p>
      ) : null}
      {shown.map((g) => {
        const rows = animatedOnly ? g.rows.filter((r) => r.animated) : g.rows;
        const expanded = isOpen(g);
        const panelId = `property-group-${g.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
        return (
          <section key={g.id} className={styles['propertyGroup']} data-testid={panelId} data-group={g.id}>
            <button
              type="button"
              className={styles['propertyGroupToggle']}
              aria-expanded={expanded}
              aria-controls={panelId + '-rows'}
              onClick={() => { setOpen((o) => ({ ...o, [g.id]: !expanded })); }}
            >
              <span aria-hidden="true">{expanded ? '▾' : '▸'}</span> {g.label}
              {g.animated ? <span className={styles['propertyGroupMeta']}> · {g.rows.filter((r) => r.animated).length} animated</span> : null}
            </button>
            <div id={panelId + '-rows'} hidden={!expanded}>
              {expanded ? rows.map((row) => (
                <PropertyTreeRow
                  key={row.spec.path}
                  group={g.label}
                  row={row}
                  frame={frame}
                  inputSpace={inputSpace}
                  disabled={disabled}
                  onToggleKey={onToggleKey}
                  onSetAnimated={onSetAnimated}
                  onSetValue={onSetValue}
                  onSeek={onSeek}
                />
              )) : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function PropertyTreeRow({ group, row, frame, inputSpace, disabled, onToggleKey, onSetAnimated, onSetValue, onSeek }: {
  readonly group: string;
  readonly row: PropertyRow;
  readonly frame: number;
  readonly inputSpace: ColorSpaceName;
  readonly disabled: boolean;
  readonly onToggleKey: (path: string) => void;
  readonly onSetAnimated: (path: string, animated: boolean) => void;
  readonly onSetValue: (path: string, value: PropertyValue) => void;
  readonly onSeek: (frame: number) => void;
}) {
  const { spec } = row;
  const name = `${group} ${spec.label}`;
  return (
    <div className={styles['propertyRow']} data-testid={`property-row-${spec.path}`} data-path={spec.path} data-animated={row.animated} data-keyed={row.keyedHere}>
      <button
        type="button"
        className={styles['stopwatch']}
        aria-pressed={row.animated}
        aria-label={row.animated ? `Stop animating ${name}` : `Animate ${name}`}
        title={row.animated ? 'Stop animating: removes every key and keeps the value shown now' : 'Animate: adds a key at the playhead'}
        disabled={disabled}
        onClick={() => { onSetAnimated(spec.path, !row.animated); }}
      >
        <span aria-hidden="true">{row.animated ? '◉' : '○'}</span>
      </button>
      <span className={styles['propertyNav']}>
        <button
          type="button"
          className={styles['keyNav']}
          aria-label={`Previous ${name} key${row.previousKey === null ? '' : ` (frame ${String(row.previousKey)})`}`}
          disabled={row.previousKey === null}
          onClick={() => { if (row.previousKey !== null) onSeek(row.previousKey); }}
        >
          <span aria-hidden="true">◀</span>
        </button>
        <button
          type="button"
          className={styles['keyNav']}
          aria-pressed={row.keyedHere}
          aria-label={`${row.keyedHere ? 'Remove' : 'Add'} ${name} key at frame ${String(frame)}`}
          disabled={disabled}
          onClick={() => { onToggleKey(spec.path); }}
        >
          <span aria-hidden="true">{row.keyedHere ? '◆' : '◇'}</span>
        </button>
        <button
          type="button"
          className={styles['keyNav']}
          aria-label={`Next ${name} key${row.nextKey === null ? '' : ` (frame ${String(row.nextKey)})`}`}
          disabled={row.nextKey === null}
          onClick={() => { if (row.nextKey !== null) onSeek(row.nextKey); }}
        >
          <span aria-hidden="true">▶</span>
        </button>
      </span>
      <div className={styles['propertyEditor']}>
        <PropertyEditor name={name} row={row} inputSpace={inputSpace} disabled={disabled} onSetValue={onSetValue} />
      </div>
    </div>
  );
}

function PropertyEditor({ name, row, inputSpace, disabled, onSetValue }: {
  readonly name: string;
  readonly row: PropertyRow;
  readonly inputSpace: ColorSpaceName;
  readonly disabled: boolean;
  readonly onSetValue: (path: string, value: PropertyValue) => void;
}) {
  const { spec, value } = row;
  if (spec.type === 'scalar' && typeof value === 'number') {
    return (
      <NumberField
        // The row sits under its group heading, so the visible label drops the group ("Position X"
        // under "Transform") and fits the Inspector's width; the input keeps the full name.
        label={spec.label}
        ariaLabel={name}
        value={value}
        disabled={disabled}
        testId={`property-value-${spec.path}`}
        {...(spec.min === undefined ? {} : { min: spec.min })}
        {...(spec.max === undefined ? {} : { max: spec.max })}
        {...(spec.step === undefined ? {} : { step: spec.step })}
        precision={spec.step !== undefined && spec.step < 1 ? 2 : 1}
        {...(spec.unit ? { unit: spec.unit } : {})}
        onCommit={(v) => { onSetValue(spec.path, v); }}
      />
    );
  }
  if (spec.type === 'vec2' && Array.isArray(value)) {
    return (
      <Vec2Field
        label={spec.label}
        ariaLabel={name}
        x={value[0] ?? 0}
        y={value[1] ?? 0}
        disabled={disabled}
        testId={`property-value-${spec.path}`}
        {...(spec.min === undefined ? {} : { min: spec.min })}
        step={spec.step ?? 1}
        onCommit={(x, y) => { onSetValue(spec.path, [x, y]); }}
      />
    );
  }
  if (spec.type === 'color' && Array.isArray(value)) {
    const [r = 0, g = 0, b = 0, a = 1] = value;
    return (
      <ColorField
        label={name}
        value={documentColourToHex({ r, g, b, a }, inputSpace)}
        disabled={disabled}
        testId={`property-value-${spec.path}`}
        onCommit={(hex) => {
          const c = hexToDocumentColour(hex, inputSpace, a);
          onSetValue(spec.path, [c.r, c.g, c.b, c.a]);
        }}
      />
    );
  }
  return null;
}
