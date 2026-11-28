/**
 * jsdom ships no IndexedDB. The adapter under test is real code talking to a
 * real IndexedDB API surface, so the environment needs a conforming provider
 * rather than a hand-written stub that would pass regardless of correctness.
 */
import { IDBFactory } from 'fake-indexeddb';

Object.defineProperty(globalThis, 'indexedDB', {
  value: new IDBFactory(),
  configurable: true,
  writable: true,
});

// The adapter reads byte sizes with TextEncoder; jsdom provides it, Node 20 does too.
if (typeof globalThis.TextEncoder === 'undefined') {
  const { TextEncoder } = await import('node:util');
  Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder });
}
