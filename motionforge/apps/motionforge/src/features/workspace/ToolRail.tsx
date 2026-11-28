import { IconButton } from '@mf/ui';
import { Icon } from '../../lib/icons.js';
import styles from './ToolRail.module.css';

export type RailPanel = 'project' | 'media' | 'layers' | 'appearance' | 'export';

export interface ToolRailProps {
  readonly active: RailPanel;
  readonly onSelect: (panel: RailPanel) => void;
  /**
   * Extra controls rendered at the bottom of the rail, separated from the panel switches.
   *
   * At narrow widths the inspector becomes a drawer, and the drawer needs an opener that is on
   * screen. Putting it at the rail's foot rather than among the panel buttons keeps the rail's
   * meaning intact — the group above switches *which* left panel, this one opens a different dock.
   */
  readonly footer?: React.ReactNode;
}

/**
 * Vertical rail. Each control switches which panel the left dock shows — it
 * does not pretend to be a drawing tool. Tools themselves arrive with the
 * editing stages; presenting them now would be a fake control.
 */
export function ToolRail({ active, onSelect, footer }: ToolRailProps) {
  const buttons: readonly { id: RailPanel; label: string; icon: JSX.Element }[] = [
    { id: 'project', label: 'Project', icon: <Icon.Project /> },
    { id: 'media', label: 'Media', icon: <Icon.Image /> },
    /**
     * "Layers panel", not "Layers".
     *
     * The panel it opens contains a heading also called Layers, and the layers
     * surface itself uses the word throughout. Two controls with the same accessible
     * name in one document is an ambiguity for screen-reader users, not just for
     * tests: "activate Layers" stops being a single instruction.
     */
    { id: 'layers', label: 'Layers panel', icon: <Icon.Layers /> },
    { id: 'appearance', label: 'Appearance', icon: <Icon.Palette /> },
    /**
     * Its own panel rather than a section in the inspector.
     *
     * Rendering is not an edit — it reads the document and writes media — so it does not belong in
     * the stack of panels that edit the selected layer, and a running export must stay visible while
     * the user selects a different layer or none at all.
     *
     * **"Export media", not "Export".** The two operations that both used to be called "export"
     * are genuinely different: the Projects panel writes a portable `.mfproj` document, this one
     * encodes pixels. Naming them after what they produce — "Package project…" and "Export
     * media" — removes the ambiguity at its cause instead of hiding it behind the word "panel".
     */
    { id: 'export', label: 'Export media', icon: <Icon.Export /> },
  ];

  return (
    <nav className={styles['rail']} aria-label="Panel navigation">
      <div className={styles['group']}>
        {buttons.map((b) => (
          <IconButton key={b.id} label={b.label} pressed={active === b.id} onClick={() => { onSelect(b.id); }}>
            {b.icon}
          </IconButton>
        ))}
      </div>
      {footer ? <div className={styles['footer']}>{footer}</div> : null}
    </nav>
  );
}
