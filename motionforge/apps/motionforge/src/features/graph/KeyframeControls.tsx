import { useState } from 'react';
import { NumberField } from '@mf/ui';
import type { Composition, DocumentKeyframe, ProjectDocument } from '@mf/doc';
import { useCoordination, useDispatch } from '../../app/coordination/store.js';
import { animCommands } from '../../commands/animCommands.js';
import styles from './Graph.module.css';

/** Numeric alternatives to spatial key/handle dragging; all writes use the existing command bus. */
export function KeyframeControls({ composition, onCommand }: {
  readonly composition: Composition;
  readonly onCommand: (label: string, edit: (doc: ProjectDocument) => ProjectDocument) => void;
}) {
  const selection = useCoordination(s => s.selection.keys);
  const dispatch = useDispatch();
  const [delta, setDelta] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const choices = composition.tracks.flatMap(track => track.keys.map(key => ({ track, key,
    id: `${track.layerId}::${track.property}::${key.frame}` })));
  const selectedIds = new Set(selection.map(s => `${s.layerId}::${s.property}::${s.frame}`));
  const selected = choices.filter(c => selectedIds.has(c.id));
  const current = selected[0];
  const choose = (id: string) => {
    const c = choices.find(c => c.id === id);
    if (c) dispatch({ type: 'selectKey', layerId: c.track.layerId, property: c.track.property, frame: c.key.frame });
    setError(null);
  };
  const update = (patch: Partial<DocumentKeyframe>) => {
    if (!current) return;
    const { track, key } = current;
    onCommand('Edit key properties', doc => animCommands.setKey(doc, track.layerId, track.property, { ...key, ...patch }));
  };
  const move = (amount: number, moving = selected) => {
    if (!Number.isFinite(amount) || !Number.isInteger(amount) || moving.length === 0) return;
    // Validate the whole selection before issuing one history command: never partially move tracks.
    for (const c of moving) {
      const target = c.key.frame + amount;
      if (target < 0 || target >= composition.settings.durationFrames) {
        setError('Cannot move keys outside the composition.'); return;
      }
      if (choices.some(other => other.track === c.track && other.key.frame === target && !moving.includes(other))) {
        setError('Cannot move keys onto an existing key.'); return;
      }
    }
    setError(null);
    if (amount === 0) return;
    onCommand('Move selected keys', doc => {
      let next = doc;
      for (const track of composition.tracks) {
        const frames = moving.filter(c => c.track === track).map(c => c.key.frame);
        if (frames.length) next = animCommands.moveKeys(next, track.layerId, track.property, frames, amount);
      }
      return next;
    });
    dispatch({ type: 'selectKeys', keys: moving.map(c => ({ layerId: c.track.layerId, property: c.track.property, frame: c.key.frame + amount })) });
  };
  const layerNames = new Map<string, string>(composition.layers.map(l => [l.id as string, l.name]));
  return <details className={styles.keyProperties} data-testid="key-properties">
    <summary>Key properties</summary>
    <div className={styles.keyFields}>
      <label>Animation key<select aria-label="Animation key" value={current?.id ?? ''} onChange={e => choose(e.target.value)}>
        <option value="" disabled>Select a key</option>
        {choices.map(c => <option key={c.id} value={c.id}>{layerNames.get(c.track.layerId) ?? c.track.layerId} · {c.track.property} · {c.key.frame}</option>)}
      </select></label>
      {current && <>
        <NumberField label="Key frame" precision={0} value={current.key.frame} onCommit={value => move(value - current.key.frame, [current])} />
        <NumberField label="Key value" value={current.key.value} onCommit={value => onCommand('Edit key value', doc => animCommands.editKeyValue(doc, current.track.layerId, current.track.property, current.key.frame, value))} />
        <label>Interpolation<select aria-label="Key interpolation" value={current.key.interpolation} onChange={e => {
          const interpolation = e.target.value as DocumentKeyframe['interpolation'];
          update(interpolation === 'bezier' ? { interpolation,
            inHandle: current.key.inHandle ?? { frame: current.key.frame - 1, value: current.key.value },
            outHandle: current.key.outHandle ?? { frame: current.key.frame + 1, value: current.key.value },
          } : { interpolation });
        }}>{['linear', 'hold', 'bezier', 'stepped'].map(v => <option key={v} value={v}>{v}</option>)}</select></label>
        {(['in', 'out'] as const).map(which => {
          const handle = which === 'in' ? current.key.inHandle : current.key.outHandle;
          if (!handle || current.key.interpolation !== 'bezier') return null;
          const label = which === 'in' ? 'In' : 'Out';
          return <div key={which}>
            <NumberField label={`${label} handle frame`} value={handle.frame} onCommit={frame => update(which === 'in' ? { inHandle: { ...handle, frame } } : { outHandle: { ...handle, frame } })} />
            <NumberField label={`${label} handle value`} value={handle.value} onCommit={value => update(which === 'in' ? { inHandle: { ...handle, value } } : { outHandle: { ...handle, value } })} />
          </div>;
        })}
        <button type="button" onClick={() => dispatch({ type: 'selectKeys', keys: current.track.keys.map(k => ({ layerId: current.track.layerId, property: current.track.property, frame: k.frame })) })}>Select track keys</button>
        <NumberField label="Move selected keys by frames" precision={0} value={delta} onCommit={setDelta} />
        <button type="button" onClick={() => move(delta)}>Move selected keys</button>
        <span>{selected.length} selected</span>
      </>}
    </div>
    {error && <p role="alert">{error}</p>}
  </details>;
}
