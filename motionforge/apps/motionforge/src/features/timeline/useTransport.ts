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
 *
 * R4.5 (GAP-04): playback honours the composition's **work area** (`playbackRange`): it plays
 * from the work area's start when the playhead is outside it or at its last frame, stops (or loops,
 * with `loop` on) at its last frame, and Stop returns to its start. Before R4 the range end was
 * ignored and every play ran to the end of the composition.
 */
import { useCallback, useEffect, useRef } from 'react';
import { rational } from '@mf/anim';
import { useCoordination, useCoordinationStore } from '../../app/coordination/store.js';
import { frameForElapsed } from '../../app/coordination/playback.js';
import type { Composition } from '@mf/doc';
import { playbackRange } from '../../commands/transportCommands.js';

export interface Transport {
  readonly playing: boolean;
  readonly loop: boolean;
  /** The inclusive frames playback covers: the work area, else the composition. */
  readonly range: { readonly start: number; readonly end: number };
  toggle(): void;
  toggleLoop(): void;
  play(): void;
  pause(): void;
  /** Halt and return to the start of the playback range. */
  stop(): void;
  stepBy(delta: number, durationFrames: number): void;
}

export function useTransport(composition?: Composition | null): Transport {
  const store = useCoordinationStore();
  const playing = useCoordination((s) => s.playback.playing);
  const loop = useCoordination((s) => s.playback.loop);
  const rafRef = useRef<number | null>(null);
  const range = composition ? playbackRange(composition) : { start: 0, end: 0 };
  const rangeRef = useRef(range);
  rangeRef.current = range;

  const play = useCallback(() => {
    store.dispatch({ type: 'setPlayback', patch: { playing: true } });
  }, [store]);

  const pause = useCallback(() => {
    store.dispatch({ type: 'setPlayback', patch: { playing: false } });
  }, [store]);

  const toggle = useCallback(() => {
    store.dispatch({ type: 'setPlayback', patch: { playing: !store.getState().playback.playing } });
  }, [store]);

  const toggleLoop = useCallback(() => {
    store.dispatch({ type: 'setPlayback', patch: { loop: !store.getState().playback.loop } });
  }, [store]);

  const stop = useCallback(() => {
    store.dispatch({ type: 'setPlayback', patch: { playing: false } });
    store.dispatch({ type: 'setPlayhead', frame: rangeRef.current.start, max: Number.MAX_SAFE_INTEGER });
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
    const { start: rangeStart, end: rangeEnd } = rangeRef.current;
    const lastFrame = settings ? Math.max(0, settings.durationFrames - 1) : 0;
    const at = store.getState().playhead;
    // Outside the range, or on its last frame (where a non-looping play would end at once): play
    // the range from its start.
    const startFrame = at < rangeStart || at >= rangeEnd ? rangeStart : at;
    if (startFrame !== at) store.dispatch({ type: 'setPlayhead', frame: startFrame, max: lastFrame });
    const startTime = performance.now();

    const tick = (now: number): void => {
      const state = store.getState();
      const { frame, ended } = frameForElapsed(
        startTime,
        now,
        startFrame,
        fps,
        rangeStart,
        rangeEnd,
        state.playback.loop,
      );
      store.dispatch({ type: 'setPlayhead', frame, max: lastFrame });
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
    // The range is read when play starts; a work-area edit during playback restarts the loop.
  }, [playing, store, composition, range.start, range.end]);

  // Stop playback when the project closes.
  useEffect(() => () => { store.dispatch({ type: 'setPlayback', patch: { playing: false } }); }, [store]);

  return { playing, loop, range, toggle, toggleLoop, play, pause, stop, stepBy };
}
