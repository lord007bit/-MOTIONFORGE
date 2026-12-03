/**
 * The app's project records in IndexedDB, read from the page (R8.5, TEST-02).
 *
 * Crash-recovery tests used to wait a fixed two seconds for the 1 200 ms autosave debounce and
 * hope the journal had been written. The condition they mean is "the journal holds this edit",
 * and it can be read: `journal:<project>:<seq>` rows appear as autosave commits. These helpers
 * wait for that condition instead.
 */
import { expect, type Page } from '@playwright/test';

export interface ProjectRecord { readonly key: string; readonly value: string }

/** Every `project:`, `journal:` and `journal-head:` row, sorted by key. */
export function projectRecords(page: Page): Promise<ProjectRecord[]> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('motionforge', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const rows = await new Promise<{ key: string; value: string }[]>((resolve, reject) => {
      const req = db.transaction('records').objectStore('records').getAll();
      req.onsuccess = () => resolve(req.result as { key: string; value: string }[]);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows
      .filter((row) => /^(project:|journal:|journal-head:)/.test(row.key))
      .map(({ key, value }) => ({ key, value }))
      .sort((a, b) => a.key.localeCompare(b.key));
  });
}

/** How many autosave journal entries exist. */
export async function journalEntries(page: Page): Promise<number> {
  return (await projectRecords(page)).filter((row) => row.key.startsWith('journal:')).length;
}

/**
 * Wait until autosave has committed an entry whose document has `layers` layers in its first
 * composition — the edit under test, not merely *an* entry.
 */
export async function waitForAutosavedLayers(page: Page, layers: number, timeout = 15_000): Promise<void> {
  await expect.poll(async () => {
    const rows = (await projectRecords(page)).filter((row) => row.key.startsWith('journal:'));
    return rows.some((row) => {
      try {
        // A journal row is `{ seq, at, hash, payload }`; the payload is the serialized document.
        const entry = JSON.parse(row.value) as { payload?: string };
        const doc = JSON.parse(entry.payload ?? '') as { compositions?: { layers?: unknown[] }[] };
        return doc.compositions?.[0]?.layers?.length === layers;
      } catch {
        return false;
      }
    });
  }, { timeout, message: `an autosave journal entry with ${String(layers)} layer(s)` }).toBe(true);
}
