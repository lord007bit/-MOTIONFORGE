import { expect, it } from 'vitest';
import { createMemoryAdapter, createJournal } from '@mf/persistence';
import { createProjectWriteGuard, guardProjectStorage, type LockPort } from '../../apps/motionforge/src/platform/project-write-guard.js';
function locks() {
  const held=new Set<string>();
  return {request: async (name:string,_options:unknown,callback:(lock:object|null)=>Promise<void>)=>{
    if(held.has(name)) return callback(null);
    held.add(name); try { await callback({name}); } finally { held.delete(name); }
  }} as unknown as LockPort;
}
it('a second tab cannot replace or delete the owner project or journal', async () => {
  const port=locks(); const a=createProjectWriteGuard(port), b=createProjectWriteGuard(port);
  const raw=createMemoryAdapter(), first=guardProjectStorage(raw,a), second=guardProjectStorage(raw,b);
  await a.claim('p');
  for(const key of ['project:p','journal-head:p','journal:p:1']) {
    await first.put(key,'owner');
    await expect(second.put(key,'stale')).rejects.toThrow(/Another tab/);
    await expect(second.delete(key)).rejects.toThrow(/Another tab/);
    expect((await raw.get(key))?.value).toBe('owner');
  }
  await expect(second.clear()).rejects.toThrow(/Another tab/);
  expect((await raw.list()).length).toBe(3);
  await second.put('project:q','independent');
  expect((await second.get('project:p'))?.value).toBe('owner');
  a.dispose();b.dispose();
});
it('journal append and clear cannot corrupt another tab recovery chain', async () => {
  const port=locks(), a=createProjectWriteGuard(port), b=createProjectWriteGuard(port), raw=createMemoryAdapter();
  const owner=createJournal({adapter:guardProjectStorage(raw,a),id:'p'});
  const other=createJournal({adapter:guardProjectStorage(raw,b),id:'p'});
  await owner.append('first','2026-11-03T00:00:00Z');
  await expect(other.append('stale','2026-11-03T00:00:01Z')).rejects.toThrow();
  await expect(other.clear()).rejects.toThrow();
  expect((await owner.replay()).entries.map(e=>e.payload)).toEqual(['first']);
  a.dispose();b.dispose();
});
it('denied ownership stays blocked after owner exits until a fresh tab/reload', async () => {
  const port=locks(), a=createProjectWriteGuard(port), b=createProjectWriteGuard(port);
  expect(await a.claim('p')).toBe(true);expect(await b.claim('p')).toBe(false);
  a.dispose();await Promise.resolve();await Promise.resolve();
  expect(await b.claim('p')).toBe(false);
  const fresh=createProjectWriteGuard(port); expect(await fresh.claim('p')).toBe(true);
  b.dispose();fresh.dispose();
});
it('missing locks fails closed and publishes an actionable conflict', async () => {
  const guard=createProjectWriteGuard(undefined);let notified=0;guard.subscribe(()=>notified++);
  expect(await guard.claim('p')).toBe(false);expect(notified).toBe(1);
  expect(guard.conflictFor('p')).toMatch(/Package project/);guard.dispose();
});
it('concurrent claims in one tab share the same lease', async () => {
  const guard=createProjectWriteGuard(locks());expect(await Promise.all([guard.claim('p'),guard.claim('p')])).toEqual([true,true]);guard.dispose();
});
