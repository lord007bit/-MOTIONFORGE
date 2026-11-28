/**
 * Minimal typed event channel. Deliberately not a global bus: each subsystem
 * owns its own emitter, matching the proposal's rejection of an all-systems
 * event bus (§3.2) while still giving the shell a change-notification seam.
 */
export type Listener<T> = (payload: T) => void;

export interface EventChannel<T> {
  subscribe(listener: Listener<T>): () => void;
  emit(payload: T): void;
  readonly listenerCount: number;
}

export function createEventChannel<T>(): EventChannel<T> {
  const listeners = new Set<Listener<T>>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(payload) {
      // Snapshot so a listener that unsubscribes during dispatch cannot skip peers.
      for (const listener of [...listeners]) listener(payload);
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}
