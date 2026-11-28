/**
 * Selection state. Deliberately separate from the document: selection is a
 * view concern that must never be persisted into project data.
 */
import { createEventChannel, type EventChannel } from '@mf/core';

export type SelectionKind = 'composition' | 'layer';

export interface SelectionItem {
  readonly kind: SelectionKind;
  readonly id: string;
}

export interface SelectionState {
  readonly items: readonly SelectionItem[];
}

export interface SelectionStore {
  readonly events: EventChannel<SelectionState>;
  get(): SelectionState;
  set(items: readonly SelectionItem[]): void;
  /** Replace selection with one item; `additive` toggles membership. */
  select(item: SelectionItem, additive?: boolean): void;
  clear(): void;
  has(item: SelectionItem): boolean;
}

export function createSelectionStore(initial: SelectionState = { items: [] }): SelectionStore {
  const events = createEventChannel<SelectionState>();
  let state = initial;

  const commit = (next: SelectionState): void => {
    state = next;
    events.emit(state);
  };

  return {
    events,
    get: () => state,
    set: (items) => { commit({ items: [...items] }); },
    select(item, additive = false) {
      if (!additive) { commit({ items: [item] }); return; }
      const exists = state.items.some((i) => i.kind === item.kind && i.id === item.id);
      commit({
        items: exists
          ? state.items.filter((i) => !(i.kind === item.kind && i.id === item.id))
          : [...state.items, item],
      });
    },
    clear: () => { commit({ items: [] }); },
    has: (item) => state.items.some((i) => i.kind === item.kind && i.id === item.id),
  };
}
