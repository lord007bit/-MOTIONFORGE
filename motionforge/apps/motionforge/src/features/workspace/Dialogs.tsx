import { useEffect, useId, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Button, Dialog, TextField } from '@mf/ui';
import { APP_COMMANDS, PANEL_SHORTCUTS, formatChord, type AppCommandId } from '../../commands/registry.js';
import styles from './Dialogs.module.css';

export interface RenameDialogProps {
  readonly open: boolean;
  readonly initialName: string;
  readonly onCancel: () => void;
  readonly onConfirm: (name: string) => void;
}

export function RenameDialog({ open, initialName, onCancel, onConfirm }: RenameDialogProps) {
  const [value, setValue] = useState(initialName);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { if (open) { setValue(initialName); setError(null); } }, [open, initialName]);

  const submit = (): void => {
    const trimmed = value.trim();
    if (trimmed.length === 0) { setError('A project needs a name.'); return; }
    if (trimmed.length > 80) { setError('Names are limited to 80 characters.'); return; }
    onConfirm(trimmed);
  };

  return (
    <Dialog
      open={open}
      title="Rename Project"
      onClose={onCancel}
      footer={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="primary" onClick={submit}>Rename</Button>
        </>
      }
    >
      <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <TextField
          label="Project name"
          value={value}
          autoFocus
          onChange={(e) => { setValue(e.target.value); setError(null); }}
          {...(error !== null ? { error } : { hint: 'Shown in the library and the title bar.' })}
        />
      </form>
    </Dialog>
  );
}

export function ShortcutsDialog({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
  const groups = ['Project', 'Edit', 'View', 'Help'] as const;
  return (
    <Dialog
      open={open}
      title="Keyboard shortcuts"
      onClose={onClose}
      footer={<Button variant="primary" onClick={onClose}>Close</Button>}
    >
      {groups.map((group) => (
        <section key={group} className={styles['group']}>
          <h3 className={styles['groupTitle']}>{group}</h3>
          <dl className={styles['chords']}>
            {APP_COMMANDS.filter((c) => c.group === group && c.chord).map((c) => (
              <div key={c.id} className={styles['chordRow']}>
                <dt>{c.label}</dt>
                <dd><kbd className={styles['kbd']}>{formatChord(c.chord!)}</kbd></dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {PANEL_SHORTCUTS.map(({ panel, shortcuts }) => (
        <section key={panel} className={styles['group']}>
          <h3 className={styles['groupTitle']}>{panel}</h3>
          <dl className={styles['chords']}>
            {shortcuts.map((s) => (
              <div key={s.label} className={styles['chordRow']}>
                <dt>{s.label}</dt>
                <dd>{s.chords.map((c, i) => <span key={c}>{i > 0 ? ' ' : ''}<kbd className={styles['kbd']}>{formatChord(c)}</kbd></span>)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <p className={styles['footnote']}>
        Ctrl and Cmd are interchangeable. Shortcuts are ignored while typing in a field.
      </p>
    </Dialog>
  );
}

/**
 * R4 UX track: the command palette (F1). Type to filter; ↑ / ↓ and Enter run a command. Below the
 * commands, the same filter runs over every panel's keyboard map, so "how do I nudge keys" is one
 * search away. Commands come from `APP_COMMANDS` (menus and the keyboard layer read the same list).
 */
export function CommandPalette({
  open,
  onClose,
  onRun,
  context,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onRun: (id: AppCommandId) => void;
  readonly context: { readonly hasProject: boolean; readonly dirty: boolean };
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  useEffect(() => { if (open) { setQuery(''); setActive(0); } }, [open]);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string): boolean => words.every((w) => text.toLowerCase().includes(w));
  const commands = useMemo(
    () => APP_COMMANDS.filter((c) => !c.hidden && c.id !== 'help.commandPalette' && (c.enabled?.(context) ?? true)),
    [context],
  );
  const shown = commands.filter((c) => matches(`${c.group} ${c.label} ${c.description ?? ''} ${c.chord ?? ''}`));
  const keyMap = PANEL_SHORTCUTS
    .map(({ panel, shortcuts }) => ({ panel, shortcuts: shortcuts.filter((s) => matches(`${panel} ${s.label} ${s.chords.join(' ')}`)) }))
    .filter((g) => g.shortcuts.length > 0);
  const current = Math.min(active, Math.max(0, shown.length - 1));

  const run = (id: AppCommandId): void => { onClose(); onRun(id); };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive((current + 1) % Math.max(1, shown.length)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((current - 1 + shown.length) % Math.max(1, shown.length)); }
    else if (event.key === 'Enter') {
      event.preventDefault();
      const c = shown[current];
      if (c) run(c.id);
    }
  };

  return (
    <Dialog open={open} title="Command palette" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <input
        className={styles['paletteInput']}
        type="search"
        role="combobox"
        aria-label="Search commands and shortcuts"
        data-autofocus
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={shown[current] ? `${listId}-${shown[current].id}` : undefined}
        placeholder="Type a command or a shortcut…"
        value={query}
        onChange={(e) => { setQuery(e.currentTarget.value); setActive(0); }}
        onKeyDown={onKeyDown}
      />
      <ul id={listId} role="listbox" aria-label="Commands" className={styles['paletteList']}>
        {shown.map((c, i) => (
          <li
            key={c.id}
            id={`${listId}-${c.id}`}
            role="option"
            aria-selected={i === current}
            className={styles['paletteItem']}
            onMouseDown={(e) => { e.preventDefault(); }}
            onClick={() => { run(c.id); }}
            onMouseEnter={() => { setActive(i); }}
          >
            <span className={styles['paletteGroup']}>{c.group}</span>
            <span className={styles['paletteLabel']}>{c.label}</span>
            {c.chord && <kbd className={styles['kbd']}>{formatChord(c.chord)}</kbd>}
          </li>
        ))}
        {shown.length === 0 && <li className={styles['paletteEmpty']}>No command matches.</li>}
      </ul>
      {keyMap.length > 0 && (
        <section className={styles['group']} aria-label="Keyboard map">
          <h3 className={styles['groupTitle']}>Keyboard map</h3>
          {keyMap.map(({ panel, shortcuts }) => (
            <dl key={panel} className={styles['chords']} aria-label={panel}>
              {shortcuts.map((s) => (
                <div key={s.label} className={styles['chordRow']}>
                  <dt><span className={styles['paletteGroup']}>{panel}</span> {s.label}</dt>
                  <dd>{s.chords.map((c, i) => <span key={c}>{i > 0 ? ' ' : ''}<kbd className={styles['kbd']}>{formatChord(c)}</kbd></span>)}</dd>
                </div>
              ))}
            </dl>
          ))}
        </section>
      )}
    </Dialog>
  );
}

export function AboutDialog({ open, onClose, version }: { readonly open: boolean; readonly onClose: () => void; readonly version: string }) {
  return (
    <Dialog
      open={open}
      title="About MOTIONFORGE"
      onClose={onClose}
      footer={<Button variant="primary" onClick={onClose}>Close</Button>}
    >
      {/* BUG-73 (R8): this dialog said "Stage 1 — application foundation" and that animation,
          effects, text, audio and 3D were "not present yet", eight stages after they shipped. */}
      <p className={styles['aboutLead']}>Motion graphics, compositing and 3D in the browser, rendered with WebGPU.</p>
      <dl className={styles['chords']}>
        <div className={styles['chordRow']}><dt>Version</dt><dd className="mf-mono">{version}</dd></div>
        <div className={styles['chordRow']}><dt>Renderer</dt><dd>WebGPU, desktop Chrome or Edge</dd></div>
        <div className={styles['chordRow']}><dt>Storage</dt><dd>In this browser. Nothing is uploaded.</dd></div>
      </dl>
      <p className={styles['footnote']}>
        MOTIONFORGE includes open-source software and fonts: React, three.js, the Draco and
        meshoptimizer decoders, HarfBuzz and the Noto fonts.{' '}
        <a href="licenses/THIRD_PARTY_NOTICES.txt" target="_blank" rel="noopener noreferrer">Third-party licences</a>
      </p>
    </Dialog>
  );
}
