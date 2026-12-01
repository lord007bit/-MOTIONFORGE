/**
 * Composition tabs, breadcrumb and actions (R3.5, R3.6), and the composition settings dialog.
 *
 * Every action is a button with a name, so it is reachable by Tab and by a screen reader; the tabs
 * follow the WAI-ARIA tabs pattern (one tab stop, arrow keys move between tabs, the selection
 * follows focus). Renaming is inline (double-click or F2), like a layer.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button, ColorField, Dialog, TextField, normaliseHex } from '@mf/ui';
import type { CompositionSettings } from '@mf/doc';
import styles from './CompositionBar.module.css';

export interface CompositionTab {
  readonly id: string;
  readonly name: string;
}

export interface PlaceOption extends CompositionTab {
  /** Why it cannot be placed in the active composition (the cycle guard), or null. */
  readonly blocked: string | null;
}

export interface CompositionBarProps {
  readonly compositions: readonly CompositionTab[];
  readonly activeId: string;
  /** Outermost first; shown only when more than one deep. */
  readonly trail: readonly CompositionTab[];
  readonly placeOptions: readonly PlaceOption[];
  readonly onOpen: (id: string) => void;
  readonly onExitTo: (id: string) => void;
  readonly onCreate: () => void;
  readonly onRename: (id: string, name: string) => void;
  readonly onDuplicate: (id: string) => void;
  readonly onDelete: (id: string) => void;
  readonly onSettings: () => void;
  readonly onPlace: (id: string) => void;
}

export function CompositionBar(props: CompositionBarProps) {
  const { compositions, activeId, trail, placeOptions } = props;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [placeId, setPlaceId] = useState('');
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const active = compositions.find((c) => c.id === activeId);

  // Keep the place choice valid as compositions come and go.
  useEffect(() => {
    if (placeId && !placeOptions.some((o) => o.id === placeId && o.blocked === null)) setPlaceId('');
  }, [placeOptions, placeId]);

  const focusTab = (id: string): void => {
    props.onOpen(id);
    // After the re-render the tab exists with tabIndex 0; focus it so arrow keys keep working.
    requestAnimationFrame(() => tabRefs.current.get(id)?.focus());
  };

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const last = compositions.length - 1;
    // Handled keys stop here: the document-level shortcut handlers would otherwise also act on
    // them (F2 is "Rename project…", whose dialog took focus and closed the inline editor; the
    // arrows nudge a selected layer).
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    const go = (i: number) => { handled(); focusTab(compositions[i]!.id); };
    if (e.key === 'ArrowRight') go(index === last ? 0 : index + 1);
    else if (e.key === 'ArrowLeft') go(index === 0 ? last : index - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(last);
    else if (e.key === 'F2') { handled(); setRenaming(compositions[index]!.id); }
  };

  const chosen = placeOptions.find((o) => o.id === placeId);

  return (
    <div className={styles['bar']} data-testid="composition-bar">
      {trail.length > 1 ? (
        <nav aria-label="Composition path" className={styles['crumbs']}>
          <ol>
            {trail.map((c, i) => (
              <li key={`${c.id}-${String(i)}`}>
                {i < trail.length - 1 ? (
                  <button type="button" className={styles['crumb']} onClick={() => { props.onExitTo(c.id); }}>{c.name}</button>
                ) : (
                  <span aria-current="page" className={styles['crumbCurrent']}>{c.name}</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      ) : null}

      <div role="tablist" aria-label="Compositions" className={styles['tabs']}>
        {compositions.map((c, i) =>
          renaming === c.id ? (
            <RenameInput
              key={c.id}
              initial={c.name}
              onDone={(name) => {
                setRenaming(null);
                if (name !== null) props.onRename(c.id, name);
                requestAnimationFrame(() => tabRefs.current.get(c.id)?.focus());
              }}
            />
          ) : (
            <button
              key={c.id}
              ref={(el) => { if (el) tabRefs.current.set(c.id, el); else tabRefs.current.delete(c.id); }}
              type="button"
              role="tab"
              aria-selected={c.id === activeId}
              tabIndex={c.id === activeId ? 0 : -1}
              className={styles['tab']}
              title="Double-click or F2 to rename"
              onClick={() => { props.onOpen(c.id); }}
              onDoubleClick={() => { setRenaming(c.id); }}
              onKeyDown={(e) => { onTabKey(e, i); }}
            >
              {c.name}
            </button>
          ),
        )}
      </div>

      <div className={styles['actions']} role="group" aria-label="Composition actions">
        <button type="button" className={styles['action']} onClick={props.onCreate} title="New composition with this composition’s settings">
          <span aria-hidden="true">+</span> New composition
        </button>
        <button type="button" className={styles['action']} onClick={props.onSettings} title="Size, frame rate, duration and background (Ctrl/⌘+K)">
          Composition settings
        </button>
        <button type="button" className={styles['action']} onClick={() => { props.onDuplicate(activeId); }} aria-label={`Duplicate composition ${active?.name ?? ''}`.trim()}>
          Duplicate
        </button>
        <button
          type="button"
          className={styles['action']}
          onClick={() => { props.onDelete(activeId); }}
          aria-label={`Delete composition ${active?.name ?? ''}`.trim()}
        >
          Delete
        </button>
        {placeOptions.length > 0 ? (
          <span className={styles['place']}>
            <label htmlFor="composition-place" className="mf-visually-hidden">Composition to place in {active?.name ?? 'this composition'}</label>
            <select
              id="composition-place"
              className={styles['select']}
              value={placeId}
              onChange={(e) => { setPlaceId(e.currentTarget.value); }}
            >
              <option value="">Place a composition…</option>
              {placeOptions.map((o) => (
                <option key={o.id} value={o.id} disabled={o.blocked !== null} title={o.blocked ?? undefined}>
                  {o.blocked ? `${o.name} (contains this one)` : o.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={styles['action']}
              disabled={!chosen || chosen.blocked !== null}
              onClick={() => { if (chosen) { props.onPlace(chosen.id); setPlaceId(''); } }}
              aria-label={chosen ? `Place ${chosen.name} as a layer` : 'Place as a layer'}
            >
              Place as layer
            </button>
          </span>
        ) : null}
      </div>
    </div>
  );
}

function RenameInput({ initial, onDone }: { readonly initial: string; readonly onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <input
      className={styles['renameInput']}
      aria-label="Composition name"
      value={value}
      maxLength={120}
      autoFocus
      onFocus={(e) => { e.currentTarget.select(); }}
      onChange={(e) => { setValue(e.currentTarget.value); }}
      onBlur={() => { finish(value); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(value); }
        if (e.key === 'Escape') { e.preventDefault(); finish(null); }
      }}
    />
  );
}

/* ------------------------------------------------------------------ *
 * Settings dialog
 * ------------------------------------------------------------------ */

/** Common rates as exact ratios. 23.976, 29.97 and 59.94 are the NTSC 1000/1001 rates. */
export const FRAME_RATE_PRESETS: readonly { readonly label: string; readonly n: number; readonly d: number }[] = [
  { label: '23.976', n: 24000, d: 1001 },
  { label: '24', n: 24, d: 1 },
  { label: '25', n: 25, d: 1 },
  { label: '29.97', n: 30000, d: 1001 },
  { label: '30', n: 30, d: 1 },
  { label: '50', n: 50, d: 1 },
  { label: '59.94', n: 60000, d: 1001 },
  { label: '60', n: 60, d: 1 },
];

export interface CompositionSettingsDialogProps {
  readonly open: boolean;
  readonly name: string;
  readonly settings: CompositionSettings;
  /** Document colour ↔ hex, in the project's input space. */
  readonly toHex: (c: CompositionSettings['background']) => string;
  readonly fromHex: (hex: string, alpha: number) => CompositionSettings['background'];
  /** Problems with a candidate, by field, from the command's own checker. */
  readonly check: (s: CompositionSettings) => readonly { readonly field: string; readonly message: string }[];
  readonly onCancel: () => void;
  readonly onConfirm: (settings: CompositionSettings) => void;
}

export function CompositionSettingsDialog({ open, name, settings, toHex, fromHex, check, onCancel, onConfirm }: CompositionSettingsDialogProps) {
  const [width, setWidth] = useState(String(settings.width));
  const [height, setHeight] = useState(String(settings.height));
  const [fpsN, setFpsN] = useState(String(settings.fpsNumerator));
  const [fpsD, setFpsD] = useState(String(settings.fpsDenominator));
  const [duration, setDuration] = useState(String(settings.durationFrames));
  const [bg, setBg] = useState(toHex(settings.background));
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setWidth(String(settings.width));
    setHeight(String(settings.height));
    setFpsN(String(settings.fpsNumerator));
    setFpsD(String(settings.fpsDenominator));
    setDuration(String(settings.durationFrames));
    setBg(toHex(settings.background));
    setErrors({});
  }, [open, settings, toHex]);

  const n = Number(fpsN);
  const d = Number(fpsD);
  const preset = FRAME_RATE_PRESETS.find((p) => p.n * d === p.d * n);
  const fps = n > 0 && d > 0 ? n / d : NaN;
  const seconds = Number(duration) / fps;

  const submit = (): void => {
    const candidate: CompositionSettings = {
      width: Number(width),
      height: Number(height),
      fpsNumerator: n,
      fpsDenominator: d,
      durationFrames: Number(duration),
      background: fromHex(normaliseHex(bg) ?? toHex(settings.background), settings.background.a),
    };
    const problems = check(candidate);
    if (problems.length > 0) {
      setErrors(Object.fromEntries(problems.map((p) => [p.field, p.message])));
      return;
    }
    onConfirm(candidate);
  };

  const err = (field: string) => (errors[field] ? { error: errors[field] } : {});

  return (
    <Dialog
      open={open}
      title={`Composition settings — ${name}`}
      onClose={onCancel}
      footer={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="primary" onClick={submit}>Apply</Button>
        </>
      }
    >
      <form className={styles['settings']} onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate>
        <div className={styles['pair']}>
          <TextField label="Width" type="number" inputMode="numeric" min={1} max={16384} value={width} autoFocus onChange={(e) => { setWidth(e.target.value); }} {...err('width')} />
          <TextField label="Height" type="number" inputMode="numeric" min={1} max={16384} value={height} onChange={(e) => { setHeight(e.target.value); }} {...err('height')} />
        </div>
        <div className="mf-field">
          <label className="mf-field-label" htmlFor="composition-fps-preset">Frame rate</label>
          <select
            id="composition-fps-preset"
            className={styles['select']}
            value={preset ? preset.label : 'custom'}
            onChange={(e) => {
              const p = FRAME_RATE_PRESETS.find((x) => x.label === e.currentTarget.value);
              if (p) { setFpsN(String(p.n)); setFpsD(String(p.d)); }
            }}
          >
            {FRAME_RATE_PRESETS.map((p) => <option key={p.label} value={p.label}>{p.label} fps</option>)}
            <option value="custom">Custom ratio</option>
          </select>
        </div>
        <div className={styles['pair']}>
          <TextField label="Frames" type="number" inputMode="numeric" min={1} value={fpsN} onChange={(e) => { setFpsN(e.target.value); }} {...err('fps')} />
          <TextField
            label="per seconds"
            type="number"
            inputMode="numeric"
            min={1}
            value={fpsD}
            onChange={(e) => { setFpsD(e.target.value); }}
            hint={Number.isFinite(fps) ? `${fps.toFixed(3).replace(/\.?0+$/, '')} fps, stored exactly as ${fpsN}/${fpsD}` : 'A ratio of whole numbers'}
          />
        </div>
        <TextField
          label="Duration (frames)"
          type="number"
          inputMode="numeric"
          min={1}
          value={duration}
          onChange={(e) => { setDuration(e.target.value); }}
          {...(errors['durationFrames'] ? { error: errors['durationFrames'] } : { hint: Number.isFinite(seconds) ? `${seconds.toFixed(3)} s. Keyframes stay on their frame numbers if the rate changes.` : '' })}
        />
        <ColorField label="Background" value={normaliseHex(bg) ?? toHex(settings.background)} onCommit={setBg} testId="composition-background" />
        {errors['background'] ? <p className="mf-field-error" role="alert">{errors['background']}</p> : null}
      </form>
    </Dialog>
  );
}
