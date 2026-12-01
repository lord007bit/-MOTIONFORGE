import { Menu, IconButton, type MenuItem } from '@mf/ui';
import { APP_COMMANDS, formatChord, type AppCommandId } from '../../commands/registry.js';
import { Icon } from '../../lib/icons.js';
import styles from './TopBar.module.css';

export interface TopBarProps {
  readonly projectName: string | null;
  readonly dirty: boolean;
  readonly hasProject: boolean;
  readonly saveState: string;
  readonly compositionMeta: string;
  readonly theme: 'dark' | 'light';
  readonly onCommand: (id: AppCommandId) => void;
  /** What Undo / Redo would do ("Rename “A” to “B”"), shown in the Edit menu. */
  readonly undoLabel?: string | null;
  readonly redoLabel?: string | null;
}

const itemsFor = (
  group: 'Project' | 'Edit' | 'View' | 'Help',
  hasProject: boolean,
  run: (id: AppCommandId) => void,
  labels: Partial<Record<AppCommandId, string | null | undefined>> = {},
): MenuItem[] =>
  APP_COMMANDS.filter((c) => c.group === group && c.hidden !== true).map((c) => ({
    id: c.id,
    label: labels[c.id] ? `${c.label} ${labels[c.id]!}` : c.label,
    ...(c.chord !== undefined ? { shortcut: formatChord(c.chord) } : {}),
    disabled: c.enabled ? !c.enabled({ hasProject, dirty: false }) : false,
    onSelect: () => { run(c.id); },
  }));

/** Application menu bar plus project identity and the primary actions. */
export function TopBar({ projectName, dirty, hasProject, saveState, compositionMeta, theme, onCommand, undoLabel, redoLabel }: TopBarProps) {
  return (
    <header className={styles['topBar']} role="banner">
      <div className={styles['brand']}>
        <Icon.Logo />
        <span className={styles['wordmark']}>MotionForge</span>
      </div>

      <nav className={styles['menus']} aria-label="Application menu">
        <Menu label="File" items={itemsFor('Project', hasProject, onCommand)} />
        <Menu label="Edit" items={itemsFor('Edit', hasProject, onCommand, { 'edit.undo': undoLabel, 'edit.redo': redoLabel })} />
        <Menu label="View" items={itemsFor('View', hasProject, onCommand)} />
        <Menu label="Help" items={itemsFor('Help', hasProject, onCommand)} />
      </nav>

      <div className={styles['projectBlock']}>
        {projectName ? (
          <>
            <span className={styles['projectName']} title={projectName}>{projectName}</span>
            {dirty && <span className={styles['dirtyMark']} title="Unsaved changes" aria-label="Unsaved changes">•</span>}
            <span className={styles['compMeta']}>{compositionMeta}</span>
          </>
        ) : (
          <span className={styles['compMeta']}>No project open</span>
        )}
      </div>

      <div className={styles['actions']}>
        <span className={styles['saveState']} data-dirty={dirty} aria-live="polite">{saveState}</span>
        <IconButton label="New project" onClick={() => { onCommand('project.new'); }}><Icon.New /></IconButton>
        <IconButton label="Open project" onClick={() => { onCommand('project.open'); }}><Icon.Open /></IconButton>
        <IconButton label="Save project" onClick={() => { onCommand('project.save'); }} disabled={!hasProject}><Icon.Save /></IconButton>
        <IconButton
          label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={() => { onCommand('theme.toggle'); }}
        >
          {theme === 'dark' ? <Icon.Sun /> : <Icon.Moon />}
        </IconButton>
      </div>
    </header>
  );
}
