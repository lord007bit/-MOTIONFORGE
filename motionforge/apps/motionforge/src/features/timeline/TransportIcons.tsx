/**
 * Transport icons as inline SVG (R4.5).
 *
 * The transport used Unicode media glyphs (⏮ ⏵ ⏭). Those come from whatever font the system has,
 * and on a system without one (the CI and Linux images here, and some Windows locales) three of the
 * four buttons drew nothing at all — named for assistive technology, blank for everyone else. An
 * SVG draws the same everywhere.
 */
import styles from './Timeline.module.css';

export type TransportIconName = 'start' | 'stepBack' | 'play' | 'pause' | 'step' | 'end' | 'loop' | 'marker' | 'waStart' | 'waEnd' | 'waClear';

const paths: Record<Exclude<TransportIconName, 'waClear'>, string> = {
  start: 'M1 2h2v8H1zM7 2v8L3 6zM11 2v8L7 6z',
  stepBack: 'M2 2h2v8H2zM10 2v8L4.5 6z',
  play: 'M3 1.5v9L10.5 6z',
  pause: 'M2.5 2h2.5v8H2.5zM7 2h2.5v8H7z',
  step: 'M2 2v8l5.5-4zM8 2h2v8H8z',
  end: 'M1 2v8l4-4zM5 2v8l4-4zM9 2h2v8H9z',
  loop: 'M2 6a3 3 0 0 1 3-3h4V1.5L11.5 4 9 6.5V5H5a1 1 0 0 0-1 1zM10 6a3 3 0 0 1-3 3H3v1.5L.5 8 3 5.5V7h4a1 1 0 0 0 1-1z',
  marker: 'M3 1h1.5v10H3zM4.5 1.5 10 4 4.5 6.5z',
  waStart: 'M2 1.5h2v9H2zM5 4h5v4H5z',
  waEnd: 'M8 1.5h2v9H8zM2 4h5v4H2z',
};

export function TransportIcon({ name }: { readonly name: TransportIconName }) {
  return (
    <svg className={styles.transportIcon} viewBox="0 0 12 12" aria-hidden="true" focusable="false" data-icon={name}>
      {name === 'waClear'
        ? <><path d="M2 4h8v4H2z" /><path d="M2.5 2.5l7 7" stroke="currentColor" strokeWidth="1.4" /></>
        : <path d={paths[name]} />}
    </svg>
  );
}
