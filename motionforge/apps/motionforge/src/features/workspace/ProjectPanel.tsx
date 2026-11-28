/**
 * The project library.
 *
 * ## What Stage 5 changed here
 *
 * Stage 1 shipped a list of names that could be opened. The list is now a library:
 * every row reports its composition and layer counts, its size on disk and when it
 * was last written, and offers duplicate and delete. Portable files join it through
 * Import and Export.
 *
 * ## Why the row is a `div[role=option]` holding a button
 *
 * The row used to *be* the button. It cannot be any more: duplicate and delete are
 * buttons, and a button cannot be nested inside a button. The accessible shape is
 * still a listbox of options — the options are just containers now, with the name
 * as a nested button. Keyboard order is row, then its actions, which is the order a
 * screen reader announces them in.
 *
 * ## Delete is confirmed, duplicate is not
 *
 * The asymmetry is deliberate and is the whole of the argument: a duplicate made by
 * mistake is one extra row, and a delete made by mistake is gone.
 */
import { useState } from 'react';
import { Button, Dialog, EmptyState, Panel } from '@mf/ui';
import type { ProjectSummary } from '@mf/project-store';
import styles from './Panels.module.css';

export interface ProjectPanelProps {
  readonly projects: readonly ProjectSummary[];
  readonly loading: boolean;
  readonly currentId: string | null;
  readonly onOpen: (id: string) => void;
  readonly onNew: () => void;
  /**
   * Open the built-in sample project.
   *
   * An ordinary document built by `buildSampleProject` — editable, undoable, packageable and
   * exportable. It is offered on the empty screen because the fastest way to understand a motion
   * tool is to move something that is already moving, and because a product that opens on "No saved
   * projects" asks the user to author content before it has shown them what content looks like.
   */
  readonly onOpenSample?: (() => void) | undefined;
  readonly onDuplicate: (id: string, name: string) => void;
  readonly onDelete: (id: string) => void;
  readonly onExport: () => void;
  readonly onImport: (file: File) => void;
}

const formatWhen = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown date';
  const diffMin = Math.round((Date.now() - d.getTime()) / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${String(diffMin)}m ago`;
  if (diffMin < 1440) return `${String(Math.round(diffMin / 60))}h ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

/** One glyph-button. Kept local: the library is the only place with row actions. */
function RowAction({ label, title, onClick, children }: { label: string; title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" className="mf-icon-button" aria-label={label} title={title} onClick={onClick}>
      {children}
    </button>
  );
}

export function ProjectPanel(props: ProjectPanelProps) {
  const [confirmDelete, setConfirmDelete] = useState<ProjectSummary | null>(null);

  return (
    <Panel
      title="Projects"
      labelledBy="project-panel-title"
      flush
      actions={
        <span style={{ display: 'flex', gap: 'var(--mf-space-2)' }}>
          <Button size="sm" variant="ghost" onClick={props.onNew}>New</Button>
          <Button size="sm" variant="ghost" onClick={props.onExport} disabled={props.currentId === null} title="Write a portable .mfproj file you can reopen here or on another machine">Package project…</Button>
        </span>
      }
    >
      {props.loading ? (
        <div className={styles['list']} aria-busy="true">
          <div className={styles['row']} style={{ cursor: 'default' }}>
            <div className={styles['rowMain']}>
              <span className={styles['rowTitle']}>Loading projects…</span>
            </div>
          </div>
        </div>
      ) : props.projects.length === 0 ? (
        <EmptyState
          title="No saved projects"
          action={
            <span style={{ display: 'flex', flexDirection: 'column', gap: 'var(--mf-space-2)' }}>
              <Button size="sm" variant="primary" onClick={props.onNew}>Create a project</Button>
              {props.onOpenSample ? (
                <Button size="sm" variant="ghost" onClick={props.onOpenSample}>
                  Open the sample project
                </Button>
              ) : null}
            </span>
          }
        >
          Projects you save are stored locally in this browser. Package one to move it to another
          machine. The sample is a real project — animated, editable and exportable.
        </EmptyState>
      ) : (
        <ul className={styles['list']} role="listbox" aria-label="Saved projects">
          {props.projects.map((p) => {
            const unreadable = p.schemaVersion === -1;
            return (
              <li key={p.id}>
                <div
                  className={styles['row']}
                  role="option"
                  aria-selected={p.id === props.currentId}
                  data-testid={`project-row-${p.id}`}
                >
                  <button
                    type="button"
                    className={styles['rowMain']}
                    onClick={() => { props.onOpen(p.id); }}
                    style={{ background: 'none', border: 0, padding: 0, textAlign: 'left', cursor: 'pointer', minWidth: 0, font: 'inherit' }}
                  >
                    <span className={styles['rowTitle']}>{p.name}</span>
                    <span className={styles['rowMeta']}>
                      {unreadable
                        ? 'Unreadable — the stored data is damaged'
                        : `${String(p.compositionCount)} comp${p.compositionCount === 1 ? '' : 's'} · ${String(p.layerCount)} layer${p.layerCount === 1 ? '' : 's'} · ${formatWhen(p.updatedAt)}`}
                    </span>
                  </button>
                  <span className={styles['rowTag']}>{formatBytes(p.sizeBytes)}</span>
                  <span className={styles['rowActions']}>
                    <RowAction label={`Duplicate ${p.name}`} title="Duplicate" onClick={() => { props.onDuplicate(p.id, `${p.name} copy`); }}>
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="1" fill="none" stroke="currentColor" strokeWidth="1.1" /><path d="M8.5 3.5V2a1 1 0 00-1-1H2a1 1 0 00-1 1v5.5a1 1 0 001 1h1.5" fill="none" stroke="currentColor" strokeWidth="1.1" /></svg>
                    </RowAction>
                    <RowAction label={`Delete ${p.name}`} title="Delete" onClick={() => { setConfirmDelete(p); }}>
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 3.5h8M4.5 3.5V2h3v1.5M3.5 3.5l.5 7h4l.5-7" fill="none" stroke="currentColor" strokeWidth="1.1" /></svg>
                    </RowAction>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className={styles['historySection']} style={{ borderTop: '1px solid var(--mf-border-subtle)' }}>
        <label
          className={styles['rowMeta']}
          style={{ display: 'block', cursor: 'pointer', padding: 'var(--mf-space-2) var(--mf-space-3)' }}
        >
          Import a project file…
          <input
            type="file"
            accept=".mfproj,application/zip"
            /*
             * A hidden input is still an interactive control: the accessibility
             * scan looks at every `input` regardless of visibility, and "no
             * accessible name" is a real defect the moment the input is reachable
             * by keyboard or by an assertive technology's form navigation.
             */
            aria-label="Import a project file"
            data-testid="import-package-input"
            style={{ display: 'none' }}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) props.onImport(file);
              event.target.value = '';
            }}
          />
        </label>
      </div>

      <Dialog
        open={confirmDelete !== null}
        title="Delete project"
        onClose={() => { setConfirmDelete(null); }}
        footer={
          <>
            <Button onClick={() => { setConfirmDelete(null); }}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                if (confirmDelete) props.onDelete(confirmDelete.id);
                setConfirmDelete(null);
              }}
            >
              Delete permanently
            </Button>
          </>
        }
      >
        <p>
          Delete <strong>{confirmDelete?.name}</strong>? This removes the project and its autosaves from this browser.
          It cannot be undone, and it cannot be recovered afterwards.
        </p>
        <p className={styles['rowMeta']}>Package the project first if you might want it back.</p>
      </Dialog>
    </Panel>
  );
}
