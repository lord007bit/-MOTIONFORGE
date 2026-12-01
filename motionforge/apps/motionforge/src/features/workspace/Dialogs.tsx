import { useEffect, useState } from 'react';
import { Button, Dialog, TextField } from '@mf/ui';
import { APP_COMMANDS, LAYER_PANEL_SHORTCUTS, formatChord } from '../../commands/registry.js';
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
      <section className={styles['group']}>
        <h3 className={styles['groupTitle']}>Layers panel</h3>
        <dl className={styles['chords']}>
          {LAYER_PANEL_SHORTCUTS.map((s) => (
            <div key={s.label} className={styles['chordRow']}>
              <dt>{s.label}</dt>
              <dd>{s.chords.map((c, i) => <span key={c}>{i > 0 ? ' ' : ''}<kbd className={styles['kbd']}>{formatChord(c)}</kbd></span>)}</dd>
            </div>
          ))}
        </dl>
      </section>
      <p className={styles['footnote']}>
        Ctrl and Cmd are interchangeable. Shortcuts are ignored while typing in a field.
      </p>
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
      <p className={styles['aboutLead']}>Motion graphics and visual effects production environment.</p>
      <dl className={styles['chords']}>
        <div className={styles['chordRow']}><dt>Build</dt><dd className="mf-mono">{version}</dd></div>
        <div className={styles['chordRow']}><dt>Stage</dt><dd>Stage 1 — application foundation</dd></div>
        <div className={styles['chordRow']}><dt>Storage</dt><dd>Local only. Nothing is uploaded.</dd></div>
      </dl>
      <p className={styles['footnote']}>
        This build implements the foundation: document model, persistence, shell and design system.
        Timeline animation, compositing, effects, typography, particles, audio and 3D are later stages
        and are not present yet.
      </p>
    </Dialog>
  );
}
