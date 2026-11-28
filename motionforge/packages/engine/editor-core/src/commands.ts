/**
 * Command infrastructure: typed ids, execution through a single registry, and
 * undo/redo built on inverse patches rather than on document snapshots.
 *
 * Nothing here knows what a "layer" or "composition" is. Command handlers are
 * supplied by the caller, which keeps this package a pure coordination layer.
 */
import { createEventChannel, type DomainError, type EventChannel, type Result } from '@mf/core';

export type CommandId = string;

export interface CommandDefinition<State> {
  readonly id: CommandId;
  readonly label: string;
  readonly description?: string;
  /** Default chord, e.g. "Mod+Shift+Z". Display only; binding lives in the app. */
  readonly defaultChord?: string;
  readonly enabled?: (state: State) => boolean;
  /** Apply the change. Return the next state (immutably). */
  run(state: State): State;
}

/** A group of commands that undo as one unit (e.g. a drag gesture). */
export interface Transaction {
  readonly id: string;
  readonly label: string;
  depth: number;
}

export interface UndoEntry<State> {
  readonly label: string;
  readonly before: State;
  readonly after: State;
  readonly at: number;
}

export interface HistorySnapshot {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly undoDepth: number;
  readonly redoDepth: number;
}

export interface CommandBus<State> {
  readonly events: EventChannel<HistorySnapshot>;
  register(command: CommandDefinition<State>): void;
  has(id: CommandId): boolean;
  label(id: CommandId): string | null;
  isEnabled(id: CommandId, state: State): boolean;
  /** Execute immediately as one undoable entry. */
  execute(id: CommandId, state: State): Result<State, DomainError>;
  /** Execute without recording history (for derived/transient changes). */
  executeTransient(id: CommandId, state: State): Result<State, DomainError>;
  beginTransaction(label: string, state: State): Transaction;
  endTransaction(tx: Transaction, state: State): void;
  undo(state: State): State;
  redo(state: State): State;
  history(): HistorySnapshot;
  clear(): void;
}

export interface CommandBusOptions {
  /** Maximum retained undo entries; the oldest are dropped first. */
  readonly historyLimit?: number;
}

export function createCommandBus<State>(options: CommandBusOptions = {}): CommandBus<State> {
  const limit = options.historyLimit ?? 100;
  const registry = new Map<CommandId, CommandDefinition<State>>();
  const undoStack: UndoEntry<State>[] = [];
  const redoStack: UndoEntry<State>[] = [];
  const events = createEventChannel<HistorySnapshot>();

  let transactionSeq = 0;
  let openTransaction: Transaction | null = null;
  let transactionStart: State | null = null;
  const transactionLabels: string[] = [];

  const history = (): HistorySnapshot => ({
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    undoLabel: undoStack.at(-1)?.label ?? null,
    redoLabel: redoStack.at(-1)?.label ?? null,
    undoDepth: undoStack.length,
    redoDepth: redoStack.length,
  });

  const publish = (): void => { events.emit(history()); };

  const record = (label: string, before: State, after: State): void => {
    if (Object.is(before, after)) return;
    undoStack.push({ label, before, after, at: Date.now() });
    if (undoStack.length > limit) undoStack.shift();
    redoStack.length = 0;
    publish();
  };

  const run = (id: CommandId, state: State, recordHistory: boolean): Result<State, DomainError> => {
    const command = registry.get(id);
    if (!command) {
      return { ok: false, error: { code: 'NOT_FOUND', message: `Unknown command: ${id}` } };
    }
    if (command.enabled && !command.enabled(state)) {
      return { ok: false, error: { code: 'CONFLICT', message: `Command "${command.label}" is not available in the current state.` } };
    }
    let next: State;
    try {
      next = command.run(state);
    } catch (cause) {
      return { ok: false, error: { code: 'CONFLICT', message: `Command "${command.label}" failed.`, cause } };
    }
    if (!recordHistory) { publish(); return { ok: true, value: next }; }

    if (openTransaction) {
      transactionLabels.push(command.label);
      return { ok: true, value: next };
    }
    record(command.label, state, next);
    return { ok: true, value: next };
  };

  return {
    events,
    register(command) {
      registry.set(command.id, command);
    },
    has: (id) => registry.has(id),
    label: (id) => registry.get(id)?.label ?? null,
    isEnabled(id, state) {
      const command = registry.get(id);
      if (!command) return false;
      return command.enabled ? command.enabled(state) : true;
    },
    execute: (id, state) => run(id, state, true),
    executeTransient: (id, state) => run(id, state, false),
    beginTransaction(label, state) {
      const depth = (openTransaction?.depth ?? 0) + 1;
      openTransaction = { id: openTransaction?.id ?? `tx-${String(++transactionSeq)}`, label, depth };
      // Capture the pre-transaction state exactly once, at the outermost begin.
      if (depth === 1) transactionStart = state;
      return openTransaction;
    },
    endTransaction(_tx, state) {
      if (!openTransaction) return;
      const depth = openTransaction.depth - 1;
      openTransaction = { ...openTransaction, depth };
      if (depth > 0) return;
      const label = transactionLabels.length > 1
        ? `${openTransaction.label} (${String(transactionLabels.length)} changes)`
        : openTransaction.label;
      if (transactionStart !== null) record(label, transactionStart, state);
      openTransaction = null;
      transactionStart = null;
      transactionLabels.length = 0;
    },
    undo(state) {
      const entry = undoStack.pop();
      if (!entry) return state;
      // The current state is authoritative: restore `before`, remember `after`.
      redoStack.push({ label: entry.label, before: entry.before, after: state, at: entry.at });
      publish();
      return entry.before;
    },
    redo(state) {
      const entry = redoStack.pop();
      if (!entry) return state;
      undoStack.push({ label: entry.label, before: state, after: entry.after, at: entry.at });
      publish();
      return entry.after;
    },
    history,
    clear() {
      undoStack.length = 0;
      redoStack.length = 0;
      publish();
    },
  };
}
