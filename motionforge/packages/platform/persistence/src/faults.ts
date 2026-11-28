/**
 * Fault injection for storage.
 *
 * ## Why this is production code and not a test helper
 *
 * Crash recovery, quota handling and corruption reporting are only worth having
 * if they have been *exercised*. Exercising them needs a store that can be made
 * to fail on purpose: a write that lands half-finished, a quota that is exactly
 * one byte too small, a record that comes back with a flipped bit.
 *
 * Those behaviours cannot be produced reliably against a real browser:
 * `QuotaExceededError` needs a full disk, a torn write needs a process kill at the
 * wrong microsecond. So the fault layer lives here, next to the adapters, with the
 * same contract, and the tests wrap the *real* adapters with it. The alternative —
 * a mocking framework inside the test file — would test a mock of the store rather
 * than the store's own failure path, which is the part that breaks.
 *
 * It is never active in production: `createFaultyAdapter` is only called from
 * tests and from the dev-only probe behind `?faults=` in the app.
 */
import type {
  ByteStore,
  RecordKey,
  RecordSummary,
  StorageAdapter,
  StoredRecord,
} from './types.js';
import { StorageError } from './types.js';

export type FaultAction =
  /** Let the write land, then throw. The record exists but the caller was told it failed. */
  | 'fail-after-write'
  /** Throw before writing anything. */
  | 'fail-before-write'
  /** Write a truncated value. Models a torn write. */
  | 'truncate'
  /** Write the value with one byte flipped. Models bit rot / a bad block. */
  | 'corrupt'
  /** Throw a quota error regardless of the wrapped store. */
  | 'quota';

export interface FaultRule {
  /** Only records whose key matches are affected. */
  readonly key: RegExp;
  readonly action: FaultAction;
  /** How many matching operations to affect before the rule goes quiet. */
  readonly times: number;
}

export interface FaultPlan {
  readonly rules: readonly FaultRule[];
}

const quotaError = (): StorageError =>
  new StorageError({ code: 'quota-exceeded', needed: 1024, available: 0 });

/** Flip one byte, deterministically, so a test can reason about the damage. */
const flipByte = (text: string): string => {
  if (text.length === 0) return '!';
  const at = Math.floor(text.length / 2);
  const code = text.charCodeAt(at) ^ 0x01;
  return text.slice(0, at) + String.fromCharCode(code) + text.slice(at + 1);
};

const truncate = (text: string): string => text.slice(0, Math.max(1, Math.floor(text.length * 0.4)));

interface RuleState {
  readonly rule: FaultRule;
  remaining: number;
}

/**
 * Wrap an adapter so specific operations fail in specific ways.
 *
 * `consumed` reports which rules fired, so a test can assert the fault was
 * actually injected instead of passing because the rule never matched.
 */
export function createFaultyAdapter(inner: StorageAdapter, plan: FaultPlan): StorageAdapter & { readonly consumed: () => readonly FaultAction[] } {
  const states: RuleState[] = plan.rules.map((rule) => ({ rule, remaining: rule.times }));
  const fired: FaultAction[] = [];

  const take = (key: RecordKey, phase: 'write' | 'read'): FaultAction | null => {
    for (const state of states) {
      if (state.remaining <= 0) continue;
      if (!state.rule.key.test(key)) continue;
      // Reads only observe 'corrupt'/'truncate' effects; they never themselves
      // throw a write fault, or a test could not read back the damage it caused.
      if (phase === 'read' && state.rule.action !== 'corrupt' && state.rule.action !== 'truncate') continue;
      state.remaining -= 1;
      fired.push(state.rule.action);
      return state.rule.action;
    }
    return null;
  };

  return {
    kind: inner.kind,
    available: inner.available,
    consumed: () => fired,
    async get(key) {
      if (take(key, 'read') === 'quota') throw quotaError();
      return inner.get(key);
    },
    async put(key, value) {
      const action = take(key, 'write');
      if (action === 'fail-before-write') {
        throw new StorageError({ code: 'failure', message: 'Injected failure before write.' });
      }
      if (action === 'quota') throw quotaError();
      if (action === 'truncate') {
        const record = await inner.put(key, truncate(value));
        fired.push('truncate');
        return record;
      }
      if (action === 'corrupt') {
        const record = await inner.put(key, flipByte(value));
        fired.push('corrupt');
        return record;
      }
      const record: StoredRecord = await inner.put(key, value);
      if (action === 'fail-after-write') {
        // The record is on disk; the caller is told the write failed. This is the
        // hardest crash case: a save that "failed" but partially succeeded.
        throw new StorageError({ code: 'failure', message: 'Injected failure after write.' });
      }
      return record;
    },
    delete(key) { return inner.delete(key); },
    list() { return inner.list(); },
    clear() { return inner.clear(); },
    estimate() { return inner.estimate(); },
  };
}

/** The same fault plan for a byte store, used by the asset import tests. */
export function createFaultyByteStore(inner: ByteStore, plan: FaultPlan): ByteStore & { readonly consumed: () => readonly FaultAction[] } {
  const states: RuleState[] = plan.rules.map((rule) => ({ rule, remaining: rule.times }));
  const fired: FaultAction[] = [];

  const take = (key: RecordKey): FaultAction | null => {
    for (const state of states) {
      if (state.remaining <= 0) continue;
      if (!state.rule.key.test(key)) continue;
      state.remaining -= 1;
      fired.push(state.rule.action);
      return state.rule.action;
    }
    return null;
  };

  return {
    kind: inner.kind,
    available: inner.available,
    consumed: () => fired,
    async put(key, bytes) {
      const action = take(key);
      if (action === 'fail-before-write') {
        throw new StorageError({ code: 'failure', message: 'Injected byte failure before write.' });
      }
      if (action === 'quota') throw quotaError();
      const result = await inner.put(key, bytes);
      if (action === 'fail-after-write') {
        throw new StorageError({ code: 'failure', message: 'Injected byte failure after write.' });
      }
      return result;
    },
    get(key) { return inner.get(key); },
    delete(key) { return inner.delete(key); },
    list(): Promise<readonly RecordSummary[]> { return inner.list(); },
    clear() { return inner.clear(); },
    estimate() { return inner.estimate(); },
  };
}
