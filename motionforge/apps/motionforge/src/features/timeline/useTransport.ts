/**
 * Transport: play / pause / stop / step.
 *
 * Owns the one `requestAnimationFrame` loop and converts elapsed wall-clock time
 * into an absolute frame via `frameForElapsed`. It requests frames; it never
 * computes animation values. Evaluation stays a pure function of the integer
 * frame, so playback cadence cannot influence content.
 *
 * There is no second playhead: this hook dispatches `setPlayhead` into the
 * coordination store, which the timeline, the graph editor and the viewport all
 * read.
 */
import { useCallback, useEffect, useRef } from 'react';
import { rational } from '@mf/anim';
import { useCoordination, useCoordinationStore } from '../../app/coordination/store.js';
import { frameForElapsed } from '../../app/coordination/playback.js';
import type { Composition } from '@mf/doc';

export interface Transport {
  readonly playing: boolean;
  toggle(): void;
  play(): void;
  pause(): void;
  /** Halt and return to the start of the playback range. */
  stop(): void;
  stepBy(delta: number, durationFrames: number): void;
}

export function useTransport(composition?: Composition | null): Transport {
  const store = useCoordinationStore();
  const playing = useCoordination((s) => s.playback.playing);
  const rafRef = useRef<number | null>(null);

  const play = useCallback(() => {
    store.dispatch({ type: 'setPlayback', patch: { playing: true } });
  }, [store]);

  const pause = useCallback(() => {
    store.dispatch({ type: 'setPlayback', patch: { playing: false } });
  }, [store]);

  const toggle = useCallback(() => {
    store.dispatch({ type: 'setPlayback', patch: { playing: !store.getState().playback.playing } });
  }, [store]);

  const stop = useCallback(() => {
    const state = store.getState();
    store.dispatch({ type: 'setPlayback', patch: { playing: false } });
    store.dispatch({ type: 'setPlayhead', frame: state.playback.rangeStart, max: Number.MAX_SAFE_INTEGER });
  }, [store]);

  const stepBy = useCallback(
    (delta: number, durationFrames: number) => {
      const state = store.getState();
      const max = Math.max(0, durationFrames - 1);
      store.dispatch({ type: 'setPlayhead', frame: state.playhead + delta, max });
    },
    [store],
  );

  useEffect(() => {
    if (!playing) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }

    const settings = composition?.settings;
    const fps = settings
      ? rational(settings.fpsNumerator, settings.fpsDenominator)
      : rational(30, 1);
    const start = store.getState();
    const startTime = performance.now();
    const startFrame = start.playhead;
    const rangeEnd = settings ? Math.max(0, settings.durationFrames - 1) : 0;

    const tick = (now: number): void => {
      const state = store.getState();
      const { frame, ended } = frameForElapsed(
        startTime,
        now,
        startFrame,
        fps,
        state.playback.rangeStart,
        rangeEnd,
        state.playback.loop,
      );
      store.dispatch({ type: 'setPlayhead', frame, max: rangeEnd });
      if (ended) {
        store.dispatch({ type: 'setPlayback', patch: { playing: false } });
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [playing, store, composition]);

  // Stop playback when the project closes.
  useEffect(() => () => { store.dispatch({ type: 'setPlayback', patch: { playing: false } }); }, [store]);

  return { playing, toggle, play, pause, stop, stepBy };
}
