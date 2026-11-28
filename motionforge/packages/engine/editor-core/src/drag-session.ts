/**
 * Interaction coordination. A drag session groups a gesture into one undo
 * entry and gives overlays a single place to read gesture state. Pointer
 * handling stays in the UI layer; this is the coordination contract only.
 */
export type DragPhase = 'idle' | 'dragging' | 'cancelled' | 'committed';

export interface DragUpdate {
  readonly dx: number;
  readonly dy: number;
  readonly phase: DragPhase;
}

export interface DragSession {
  begin(origin: { x: number; y: number }, label: string): void;
  update(point: { x: number; y: number }): DragUpdate;
  commit(): DragUpdate;
  cancel(): DragUpdate;
  readonly active: boolean;
  readonly phase: DragPhase;
  onUpdate(listener: (u: DragUpdate) => void): () => void;
}

export function createDragSession(): DragSession {
  let phase: DragPhase = 'idle';
  let origin = { x: 0, y: 0 };
  let current = { x: 0, y: 0 };
  const listeners = new Set<(u: DragUpdate) => void>();

  const emit = (): DragUpdate => {
    const u: DragUpdate = { dx: current.x - origin.x, dy: current.y - origin.y, phase };
    for (const l of [...listeners]) l(u);
    return u;
  };

  return {
    begin(point) {
      origin = { ...point };
      current = { ...point };
      phase = 'dragging';
      emit();
    },
    update(point) {
      if (phase !== 'dragging') return { dx: 0, dy: 0, phase };
      current = { ...point };
      return emit();
    },
    commit() {
      if (phase === 'dragging') phase = 'committed';
      const u = emit();
      phase = 'idle';
      return u;
    },
    cancel() {
      current = { ...origin };
      phase = 'cancelled';
      const u = emit();
      phase = 'idle';
      return u;
    },
    get active() { return phase === 'dragging'; },
    get phase() { return phase; },
    onUpdate(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
