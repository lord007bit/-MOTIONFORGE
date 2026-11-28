/**
 * Playhead state is high-frequency and must never live in the project document
 * or in a wide React context (proposal §3.1; architecture-and-design ›
 * state-and-data: "context holds only low-frequency values"). It is a
 * dedicated store read through subscription, not a re-render of the tree.
 */
import { createEventChannel, type EventChannel } from '@mf/core';

export interface PlayheadState {
  readonly frame: number;
  readonly playing: boolean;
}

export interface PlayheadStore {
  readonly events: EventChannel<PlayheadState>;
  get(): PlayheadState;
  seek(frame: number): void;
  play(): void;
  pause(): void;
  toggle(): void;
  /** Advance by whole frames; used by the transport ticker. */
  advance(deltaFrames: number): void;
}

export interface PlayheadOptions {
  /** Exclusive upper bound in frames; the playhead wraps to 0 past it. */
  readonly durationFrames: number;
}

export function createPlayheadStore(options: PlayheadOptions): PlayheadStore {
  const events = createEventChannel<PlayheadState>();
  let state: PlayheadState = { frame: 0, playing: false };

  const commit = (next: PlayheadState): void => {
    const clamped = Math.max(0, Math.min(Math.floor(next.frame), options.durationFrames - 1));
    if (clamped === state.frame && next.playing === state.playing) return;
    state = { frame: clamped, playing: next.playing };
    events.emit(state);
  };

  return {
    events,
    get: () => state,
    seek: (frame) => { commit({ ...state, frame }); },
    play: () => { commit({ ...state, playing: true }); },
    pause: () => { commit({ ...state, playing: false }); },
    toggle: () => { commit({ ...state, playing: !state.playing }); },
    advance(deltaFrames) {
      const raw = state.frame + deltaFrames;
      commit({ ...state, frame: raw >= options.durationFrames ? 0 : raw });
    },
  };
}
