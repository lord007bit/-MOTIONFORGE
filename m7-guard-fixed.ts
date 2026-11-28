import type { StorageAdapter } from '@mf/persistence';

/** One writer per project for the lifetime of a browser tab. Denial is sticky until reload:
 * silently taking over later could save a stale in-memory revision over the previous writer.
 * The browser releases native locks on tab/process exit, including crashes. */
export interface ProjectWriteGuard {
  claim(projectId: string): Promise<boolean>;
  conflictFor(projectId: string): string | null;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}
export type LockPort = Pick<LockManager, 'request'>;
export function createProjectWriteGuard(locks: LockPort | undefined): ProjectWriteGuard {
  const claims = new Map<string, Promise<boolean>>();
  const conflicts = new Map<string, string>();
  const releases = new Set<() => void>();
  const listeners = new Set<() => void>();
  let disposed = false;
  const denied = (id: string, reason: string) => { conflicts.set(id, reason); for (const notify of listeners) notify(); return false; };
  return {
    claim(id) {
      if (disposed) return Promise.resolve(false);
      const previous = claims.get(id); if (previous) return previous;
      const pending = new Promise<boolean>(resolve => {
        if (!locks) {
          resolve(denied(id, 'Safe multi-tab locking is unavailable. Local saves and autosave are blocked; Package project to keep your work.')); return;
        }
        void locks.request(`motionforge:project-writer:${id}`, { mode: 'exclusive', ifAvailable: true }, async lock => {
          if (!lock || disposed) {
            resolve(denied(id, 'Another tab owns this project. Save, autosave, replacement and deletion are blocked here. Close the owning tab, then reload this tab before editing; Package project first to keep any local edits.'));
            return;
          }
          await new Promise<void>(release => { releases.add(release); resolve(true); });
        }).catch(() => resolve(denied(id, 'Project locking failed. Local writes are blocked; Package project to keep your work.')));
      });
      claims.set(id, pending); return pending;
    },
    conflictFor(id) { return conflicts.get(id) ?? null; },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() { disposed = true; for (const release of releases) release(); releases.clear(); listeners.clear(); },
  };
}
/** These are existing record key contracts, not guessed document payloads. */
export function projectForStorageKey(key: string): string | null {
  if (key.startsWith('project:')) return key.slice('project:'.length);
  if (key.startsWith('journal-head:')) return key.slice('journal-head:'.length);
  if (key.startsWith('journal:')) return key.slice('journal:'.length, key.lastIndexOf(':'));
  return null;
}
export function guardProjectStorage(adapter: StorageAdapter, guard: ProjectWriteGuard): StorageAdapter {
  const check = async (key: string) => {
    const id = projectForStorageKey(key);
    if (id !== null && !(await guard.claim(id))) throw new Error(guard.conflictFor(id) ?? 'Project writes are blocked in this tab.');
  };
  return {
    kind: adapter.kind, available: adapter.available,
    get: key => adapter.get(key), list: () => adapter.list(), estimate: () => adapter.estimate(),
    async put(key, value) { await check(key); return adapter.put(key, value); },
    async delete(key) { await check(key); return adapter.delete(key); },
    async clear() {
      // Do not clear any record until ALL affected project locks have been acquired.
      const rows = await adapter.list(); for (const row of rows) await check(row.key);
      // Delete only inspected rows; adapter.clear could erase a concurrently created project.
      for (const row of rows) await adapter.delete(row.key);
    },
  };
}
