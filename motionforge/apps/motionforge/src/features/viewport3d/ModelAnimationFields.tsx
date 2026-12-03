/**
 * The model inspector's Animation fields (R8.8): which of the model's clips plays, how fast, from
 * which layer frame, and whether it loops. Native controls only, so every one is reachable and
 * operable from the keyboard; the clip list comes from the parsed model, which is why a model that
 * has not loaded yet says so instead of offering an empty list.
 */
import { useEffect, useState } from 'react';
import type { ModelAnimation } from '@mf/doc';

export interface ModelAnimationFieldsProps {
  /** The model's clips, in file order; empty when it has none (or has not loaded). */
  readonly clips: readonly { readonly name: string; readonly duration: number }[];
  /** Whether the model is parsed, so `clips` is its real list. */
  readonly loaded: boolean;
  readonly animation: ModelAnimation | null;
  readonly onChange: (animation: ModelAnimation | null) => void;
}

/** A finished number, or `null` while the field holds something that is not one yet. */
const numberOf = (text: string): number | null => {
  if (text.trim() === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

/**
 * A number field that keeps what is typed ("0.", "-") while it is not a number yet, sends each
 * finished number, and follows the document when the value changes elsewhere (undo) — without
 * remounting, so typing never loses focus.
 */
function NumberField({ label, value, step, min, max, onValue }: { readonly label: string; readonly value: number; readonly step: number; readonly min?: number; readonly max?: number; readonly onValue: (value: number) => void }): React.ReactElement {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((current) => (numberOf(current) === value ? current : String(value)));
  }, [value]);
  return (
    <label className="vp3d__field">
      <span>{label}</span>
      <input
        type="number"
        step={step}
        {...(min !== undefined ? { min } : {})}
        {...(max !== undefined ? { max } : {})}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const parsed = numberOf(event.target.value);
          if (parsed !== null) onValue(parsed);
        }}
      />
    </label>
  );
}

export function ModelAnimationFields({ clips, loaded, animation, onChange }: ModelAnimationFieldsProps): React.ReactElement {
  const note = !loaded
    ? `The model’s clips are listed once it has loaded${animation ? `; clip ${String(animation.clip + 1)} is chosen` : ''}.`
    : clips.length === 0
      ? 'This model has no animation.'
      : null;
  const missing = animation !== null && loaded && animation.clip >= clips.length;
  return (
    <fieldset className="vp3d__textures" data-testid="model-animation">
      <legend>Animation</legend>
      {note !== null ? (
        <p className="vp3d__empty" data-testid="model-animation-note">{note}</p>
      ) : (
        <>
          <label className="vp3d__field">
            <span>Clip</span>
            <select
              aria-label="Animation clip"
              value={animation ? String(animation.clip) : ''}
              onChange={(event) => {
                const value = event.target.value;
                if (value === '') onChange(null);
                else onChange({ clip: Number(value), speed: animation?.speed ?? 1, offsetFrames: animation?.offsetFrames ?? 0, loop: animation?.loop ?? true });
              }}
            >
              <option value="">None (at rest)</option>
              {clips.map((clip, index) => (
                <option key={index} value={String(index)}>{`${clip.name} (${clip.duration.toFixed(2)} s)`}</option>
              ))}
              {missing && <option value={String(animation.clip)}>{`Clip ${String(animation.clip + 1)} (not in this model)`}</option>}
            </select>
          </label>
          {animation && (
            <>
              <NumberField label="Speed" value={animation.speed} step={0.1} min={-10} max={10} onValue={(speed) => onChange({ ...animation, speed })} />
              <NumberField label="Start at frame" value={animation.offsetFrames} step={1} onValue={(offsetFrames) => onChange({ ...animation, offsetFrames })} />
              <label className="vp3d__field vp3d__field--check">
                <input type="checkbox" checked={animation.loop} onChange={(event) => onChange({ ...animation, loop: event.target.checked })} />
                <span>Loop</span>
              </label>
            </>
          )}
        </>
      )}
    </fieldset>
  );
}
