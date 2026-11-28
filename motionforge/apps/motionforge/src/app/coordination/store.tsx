/**
 * Coordination store and hooks.
 *
 * A small external store rather than a context value holding a large object:
 * components subscribe with **selectors**, so a pointer move that changes only
 * `hoverLayerId` re-renders the hover outline and not the timeline, graph or
 * Inspector. That subscription granularity is a requirement of the design, not
 * an optimisation added later.
 *
 * React is presentation only (architecture boundary): this file holds no
 * document data and issues no commands. It stores interaction state and hands
 * components the intents they may dispatch.
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { INITIAL_STATE, type CoordinationState } from './state.js';
import { reduce, type Intent } from './reducer.js';

type Listener = () => void;

/**
 * Structural equality for derived values.
 *
 * Reference equality is not enough here: `setPlayhead` produces a new state
 * object while reusing the same `selection`, so a selector that builds
 * `{selected, hovered}` returns a fresh object that is nonetheless *equal*. Sets
 * and arrays are compared by content for the same reason — `selectedKeyIds`
 * constructs a new `Set` on every call, and waking a subscriber because two
 * identical sets are different objects would defeat the isolation entirely.
 */
function equalDerived(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;

  if (a instanceof Set && b instanceof Set) {
    if (a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!equalDerived(a[i], b[i])) return false;
    return true;
  }

  if (typeof a === 'object') {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!equalDerived((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
    }
    return true;
  }

  return false;
}

export interface CoordinationStore {
  getState(): CoordinationState;
  dispatch(intent: Intent): void;
  subscribe(listener: Listener): () => void;
  /** Subscribe to a derived slice without re-rendering on unrelated changes. */
  subscribeSelector<T>(selector: (s: CoordinationState) => T, listener: () => void): () => void;
}

export function createCoordinationStore(initial: CoordinationState = INITIAL_STATE): CoordinationStore {
  let state = initial;
  const listeners = new Set<Listener>();
  // Selector subscribers are tracked individually so a change only wakes the
  // slices whose derived value actually moved.
  const selectorEntries = new Set<{ selector: (s: CoordinationState) => unknown; last: unknown; listener: Listener }>();

  const getState = (): CoordinationState => state;

  const dispatch = (intent: Intent): void => {
    const next = reduce(state, intent);
    // The reducer preserves identity on no-ops, so this check also prevents a
    // cascade of pointless re-renders on redundant intents.
    if (next === state) return;
    const previous = state;
    state = next;
    for (const listener of listeners) listener();
    for (const entry of selectorEntries) {
      const value = entry.selector(state);
      // Structural, not reference, comparison — see `equalDerived`.
      if (!equalDerived(value, entry.last)) {
        entry.last = value;
        entry.listener();
      }
    }
    void previous;
  };

  const subscribe = (listener: Listener): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  const subscribeSelector = <T,>(selector: (s: CoordinationState) => T, listener: Listener): (() => void) => {
    const entry = { selector: selector as (s: CoordinationState) => unknown, last: selector(state), listener };
    selectorEntries.add(entry);
    return () => {
      selectorEntries.delete(entry);
    };
  };

  return { getState, dispatch, subscribe, subscribeSelector };
}

const StoreContext = createContext<CoordinationStore | null>(null);

export function CoordinationProvider({ children, store }: { children: ReactNode; store?: CoordinationStore }) {
  const ref = useRef<CoordinationStore | null>(null);
  if (!ref.current) ref.current = store ?? createCoordinationStore();
  const value = store ?? ref.current;
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useCoordinationStore(): CoordinationStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useCoordinationStore must be used inside a CoordinationProvider');
  return store;
}

/** Dispatch function, stable across renders. */
export function useDispatch(): (intent: Intent) => void {
  const store = useCoordinationStore();
  return useCallback((intent: Intent) => store.dispatch(intent), [store]);
}

/**
 * Subscribe to a derived slice.
 *
 * The selector must be referentially stable for the same logical value; the
 * selectors in `selectors.ts` return stable shapes, and inline lambdas that
 * build new objects on every call will re-render — which is why the module
 * exports ready-made selectors rather than encouraging ad-hoc ones.
 */
export function useCoordination<T>(selector: (s: CoordinationState) => T): T {
  const store = useCoordinationStore();
  const latest = useRef(selector);
  latest.current = selector;
  const subscribe = useCallback(
    (onStoreChange: () => void) => store.subscribeSelector((s) => latest.current(s), onStoreChange),
    [store],
  );
  // The selector is read through a ref so that an inline arrow function does not
  // change the snapshot function between renders. Passing a fresh function to
  // `useSyncExternalStore` makes React re-read the snapshot on every render, and
  // combined with a fresh derived object that produces an infinite update loop.
  // Structural snapshot caching.
  //
  // React requires `getSnapshot` to return a value that is `Object.is`-stable
  // while nothing has changed. A selector that builds an object or a Set would
  // violate that on every call and loop forever. Caching the last structurally
  // equal result makes every selector safe, including ad-hoc lambdas, so a
  // future component cannot reintroduce the bug by writing an object selector.
  const snapshot = useRef<{ value: T } | null>(null);
  const getSnapshot = useCallback(() => {
    const next = latest.current(store.getState());
    if (snapshot.current && equalDerived(next, snapshot.current.value)) {
      return snapshot.current.value;
    }
    snapshot.current = { value: next };
    return next;
  }, [store]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** The whole state. Use sparingly: it re-renders on every interaction change. */
export const useCoordinationState = (): CoordinationState => {
  const store = useCoordinationStore();
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
};

export { useMemo };
