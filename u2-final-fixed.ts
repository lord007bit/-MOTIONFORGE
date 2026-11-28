/**
 * Undo/redo for the canonical document.
 *
 * `@mf/editor-core` already provides a command bus whose contract is exactly
 * right: typed commands, transactions for coalesced gestures, and before/after
 * state rather than document snapshots invented here. This hook binds that bus
 * to the project session so document edits are undoable.
 *
 * Deliberately *not* a second store: the document still lives in the session,
 * and undo simply calls `apply()` with a previous revision.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectDocument } from '@mf/doc';
import {
  createCommandBus,
  type CommandBus,
  type CommandDefinition,
  type HistorySnapshot,
} from '@mf/editor-core';

export interface DocumentHistory {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  /** Apply a document change as exactly one undoable entry. */
  readonly run: (label: string, next: ProjectDocument, options?: { readonly replaceProject?: boolean }) => void;
  /** Coalesce every change from one gesture into a single entry. */
  readonly beginGesture: (label: string, start: ProjectDocument) => void;
  readonly endGesture: (final: ProjectDocument) => void;
  /** Record a change made inside an open gesture without closing it. */
  readonly duringGesture: (next: ProjectDocument) => void;
  readonly undo: () => void;
  readonly redo: () => void;
}

const EMPTY: HistorySnapshot = {
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
  undoDepth: 0,
  redoDepth: 0,
};

export function useDocumentHistory(
  getCurrent: () => ProjectDocument | null,
  apply: (doc: ProjectDocument) => void,
): DocumentHistory {
  const [snapshot, setSnapshot] = useState<HistorySnapshot>(EMPTY);

  const busRef = useRef<CommandBus<ProjectDocument> | null>(null);
  if (!busRef.current) {
    const bus = createCommandBus<ProjectDocument>({ historyLimit: 200 });

    // One re-registered command whose `run` is supplied per invocation. The bus
    // records before/after, so an edit touching many layers is still one entry,
    // and the label travels with it for the undo tooltip.
    bus.register({ id: 'doc.apply', label: 'Edit', run: (state) => state });
    busRef.current = bus;
  }

  const bus = busRef.current;

  useEffect(() => bus.events.subscribe(setSnapshot), [bus]);

  const scope = getCurrent()?.id ?? null;
  const scopeRef = useRef(scope);
  const gesture = useRef<ReturnType<CommandBus<ProjectDocument>['beginTransaction']> | null>(null);
  const gestureStart = useRef<ProjectDocument | null>(null);
  // Check again inside callbacks: a project switch can precede React's next effect.
  const syncScope = useCallback(() => {
    const id = getCurrent()?.id ?? null;
    if (scopeRef.current !== id) {
      scopeRef.current = id;
      if (gesture.current && gestureStart.current) bus.endTransaction(gesture.current, gestureStart.current);
      gesture.current = null;
      gestureStart.current = null;
      bus.clear();
    }
    return id;
  }, [bus, getCurrent]);
  useEffect(() => { syncScope(); }, [scope, syncScope]);

  /** Push `next` through the bus as one entry labelled `label`. */
  const execute = useCallback(
    (label: string, next: ProjectDocument, record: boolean, replaceProject = false): void => {
      syncScope();
      const current = getCurrent();
      if (!current || (!replaceProject && current.id !== next.id) || Object.is(current, next)) return;

      const definition: CommandDefinition<ProjectDocument> = {
        id: 'doc.apply',
        label,
        run: () => next,
      };
      (bus as unknown as { register: (c: CommandDefinition<ProjectDocument>) => void }).register(definition);

      const result = record ? bus.execute('doc.apply', current) : bus.executeTransient('doc.apply', current);
      if (result.ok) { scopeRef.current = result.value.id; apply(result.value); }
    },
    [apply, bus, getCurrent, syncScope],
  );

  const beginGesture = useCallback(
    (label: string, start: ProjectDocument) => {
      if (syncScope() !== start.id) return;
      // Close any stray gesture first: a lost pointerup must not swallow every
      // later edit into one undo entry.
      if (gesture.current) {
        bus.endTransaction(gesture.current, start);
        gesture.current = null;
      }
      gestureStart.current = start;
      gesture.current = bus.beginTransaction(label, start);
    },
    [bus, syncScope],
  );

  const duringGesture = useCallback(
    (next: ProjectDocument) => { execute('Gesture', next, true); },
    [execute],
  );

  const endGesture = useCallback(
    (final: ProjectDocument) => {
      if (syncScope() !== final.id) return;
      const open = gesture.current;
      gesture.current = null;
      const start = gestureStart.current;
      gestureStart.current = null;
      if (!open || !start) return;
      bus.endTransaction(open, final);
      apply(final);
    },
    [apply, bus, syncScope],
  );

  const run = useCallback(
    (label: string, next: ProjectDocument, options?: { readonly replaceProject?: boolean }) => { execute(label, next, true, options?.replaceProject); },
    [execute],
  );

  const undo = useCallback(() => {
    syncScope();
    const current = getCurrent();
    if (!current) return;
    const next = bus.undo(current);
    if (!Object.is(next, current)) { scopeRef.current = next.id; apply(next); }
  }, [apply, bus, getCurrent, syncScope]);

  const redo = useCallback(() => {
    syncScope();
    const current = getCurrent();
    if (!current) return;
    const next = bus.redo(current);
    if (!Object.is(next, current)) { scopeRef.current = next.id; apply(next); }
  }, [apply, bus, getCurrent, syncScope]);

  return useMemo(
    () => ({
      canUndo: scope === scopeRef.current && snapshot.canUndo,
      canRedo: scope === scopeRef.current && snapshot.canRedo,
      undoLabel: snapshot.undoLabel,
      redoLabel: snapshot.redoLabel,
      run,
      beginGesture,
      duringGesture,
      endGesture,
      undo,
      redo,
    }),
    [snapshot, scope, run, beginGesture, duringGesture, endGesture, undo, redo],
  );
}
