import { useEffect, useRef } from 'react';
import { IconButton } from '@mf/ui';
import type { Composition } from '@mf/doc';
import type { PlayheadStore } from '@mf/editor-core';
import { Icon } from '../../lib/icons.js';
import styles from './Panels.module.css';

export interface TimelinePanelProps {
  readonly composition: Composition | null;
  readonly playhead: PlayheadStore;
  readonly frame: number;
  readonly playing: boolean;
  readonly onSeek: (frame: number) => void;
  readonly onTogglePlay: () => void;
}

const pad = (n: number): string => String(Math.floor(n)).padStart(2, '0');

export function formatTimecode(frame: number, fps: number): string {
  const totalSeconds = frame / fps;
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = Math.floor(totalSeconds % 60);
  const f = Math.floor(frame % fps);
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
}

/**
 * Transport and ruler. The ruler is a real, seekable control bound to the
 * playhead store; the layer track shows the real layers in the document.
 * Keyframe, curve and sequence editing are deliberately absent — Stage 3+.
 */
export function TimelinePanel({ composition, playhead, frame, playing, onSeek, onTogglePlay }: TimelinePanelProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const fps = composition ? composition.settings.fpsNumerator / composition.settings.fpsDenominator : 30;
  const duration = composition?.settings.durationFrames ?? 0;

  const seekFromEvent = (clientX: number): void => {
    const el = trackRef.current;
    if (!el || duration === 0) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    onSeek(Math.round(ratio * (duration - 1)));
  };

  useEffect(() => () => { playhead.pause(); }, [playhead]);

  const ticks: number[] = [];
  if (duration > 0) {
    const step = Math.max(1, Math.round(duration / 10));
    for (let f = 0; f < duration; f += step) ticks.push(f);
  }
  const playheadPct = duration > 1 ? (frame / (duration - 1)) * 100 : 0;

  return (
    <section className={styles['timeline']} aria-label="Timeline">
      <div className={styles['transport']}>
        <IconButton label="Go to start" onClick={() => { onSeek(0); }} disabled={!composition}><Icon.SkipStart /></IconButton>
        <IconButton
          label={playing ? 'Pause' : 'Play'}
          pressed={playing}
          onClick={onTogglePlay}
          disabled={!composition}
        >
          {playing ? <Icon.Pause /> : <Icon.Play />}
        </IconButton>
        <IconButton label="Go to end" onClick={() => { onSeek(Math.max(0, duration - 1)); }} disabled={!composition}><Icon.SkipEnd /></IconButton>

        <span className={styles['timecode']}>{composition ? formatTimecode(frame, fps) : '00:00:00:00'}</span>
        <span className={styles['timecodeMeta']}>
          {composition ? `frame ${String(frame)} / ${String(duration)} · ${fps.toFixed(2)} fps` : 'no composition'}
        </span>
      </div>

      {composition ? (
      <div
        className={styles['rulerTrack']}
        ref={trackRef}
        role="slider"
        aria-label="Playhead position"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, duration - 1)}
        aria-valuenow={frame}
        aria-valuetext={`Frame ${String(frame)}`}
        tabIndex={0}
        onClick={(e) => { seekFromEvent(e.clientX); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') { e.preventDefault(); onSeek(Math.min(duration - 1, frame + 1)); }
          if (e.key === 'ArrowLeft') { e.preventDefault(); onSeek(Math.max(0, frame - 1)); }
          if (e.key === 'Home') { e.preventDefault(); onSeek(0); }
          if (e.key === 'End') { e.preventDefault(); onSeek(Math.max(0, duration - 1)); }
        }}
      >
        {ticks.map((t) => (
          <span key={t} className={styles['rulerTick']} style={{ left: `${duration > 1 ? (t / (duration - 1)) * 100 : 0}%` }}>
            <span className={styles['rulerLabel']}>{t}</span>
          </span>
        ))}
        <span className={styles['playhead']} style={{ left: `${playheadPct}%` }} aria-hidden="true">
          <span className={styles['playheadCap']} />
        </span>
      </div>
      ) : null}

      <div role="region" aria-label="Layer track" style={{ overflow: 'auto' }}>
        {composition?.layers.length ? (
          composition.layers.map((layer) => (
            <div key={layer.id} className={styles['layerRow']}>
              <span className={styles['layerToggle']} aria-hidden="true">{layer.visible ? '◉' : '○'}</span>
              <span className={styles['layerName']}>{layer.name}</span>
              <span className={styles['layerKind']}>{layer.kind}</span>
              <span className={styles['rowTag']}>0–{Math.max(0, duration - 1)}</span>
            </div>
          ))
        ) : (
          <p className={styles['rowMeta']} style={{ padding: 'var(--mf-space-3)' }}>
            {composition ? 'No layers. Keyframe tracks appear here once animation is implemented (Stage 3).' : 'Open a project to see its layers.'}
          </p>
        )}
      </div>
    </section>
  );
}
