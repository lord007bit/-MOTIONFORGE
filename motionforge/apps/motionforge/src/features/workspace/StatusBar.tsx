import { StatusItem } from '@mf/ui';
import styles from './StatusBar.module.css';

export interface StatusBarProps {
  readonly message: string;
  readonly dirty: boolean;
  readonly storageKind: string;
  readonly frame: number;
  readonly duration: number;
  readonly zoom: number;
  readonly theme: 'dark' | 'light';
}

export function StatusBar({ message, dirty, storageKind, frame, duration, zoom, theme }: StatusBarProps) {
  return (
    <footer className={styles['bar']} role="contentinfo" aria-label="Status bar">
      <div className={styles['left']}>
        <StatusItem
          label="Status"
          tone={dirty ? 'warn' : 'ok'}
          value={<span aria-live="polite">{message}</span>}
        />
      </div>
      <div className={styles['right']}>
        <StatusItem label="Storage" value={storageKind} tone={storageKind === 'IndexedDB' ? 'ok' : 'warn'} />
        {/*
          Last *frame*, not frame count.

          The timeline reads `0 / 299` for a 300-frame composition because frame 299 is the last one
          that exists. This bar read `0 / 300`, which is a count wearing a position's clothes — the
          same composition described two ways, six inches apart. Both now report the last frame, so
          the number a user checks in one place is the number they see in the other.
        */}
        <StatusItem
          label="Frame"
          value={duration > 0 ? `${String(frame)} / ${String(Math.max(0, duration - 1))}` : '—'}
        />
        <StatusItem label="Zoom" value={`${String(Math.round(zoom * 100))}%`} />
        <StatusItem label="Theme" value={theme === 'dark' ? 'Dark' : 'Light'} />
      </div>
    </footer>
  );
}
