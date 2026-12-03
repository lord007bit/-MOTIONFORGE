/**
 * The model inspector's Animation fields (R8.8): which of the model's clips plays, how fast, from
 * which layer frame, and whether it loops. Native controls only, so every one is reachable and
 * operable from the keyboard; the clip list comes from the parsed model, which is why a model that
 * has not loaded yet says so instead of offering an empty list.
 *
 * Speed and start frame are the shared `@mf/ui` number field (R8.1): one commit per edit, on Enter
 * or blur, like every other number in the inspector. R8.8 shipped a field of its own that sent
 * every finished keystroke, so typing `0.75` was three edits.
 */
import type { ModelAnimation } from '@mf/doc';
import { NumberField } from '@mf/ui';

export interface ModelAnimationFieldsProps {
  /** The model's clips, in file order; empty when it has none (or has not loaded). */
  readonly clips: readonly { readonly name: string; readonly duration: number }[];
  /** Whether the model is parsed, so `clips` is its real list. */
  readonly loaded: boolean;
  readonly animation: ModelAnimation | null;
  readonly onChange: (animation: ModelAnimation | null) => void;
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
              <NumberField label="Speed" value={animation.speed} step={0.1} min={-10} max={10} precision={3} onCommit={(speed) => { onChange({ ...animation, speed }); }} />
              <NumberField label="Start at frame" value={animation.offsetFrames} step={1} precision={0} onCommit={(offsetFrames) => { onChange({ ...animation, offsetFrames }); }} />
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
