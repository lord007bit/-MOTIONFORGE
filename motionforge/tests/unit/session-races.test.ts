import { expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { createMemoryAdapter, createJournal } from '@mf/persistence';
import { createProjectRepository, createProjectSession } from '@mf/project-store';
function setup() {
  const adapter=createMemoryAdapter(); const real=createProjectRepository(adapter);
  let release: (() => void) | undefined;
  const pending = new Promise<void>(resolve => { release=resolve; });
  const repo={...real,save: async (doc: Parameters<typeof real.save>[0]) => { await pending; return real.save(doc); }};
  const session=createProjectSession({repository:repo,ids:sequentialIdSource(),journalFor:id=>createJournal({adapter,id:id}),autosaveDebounceMs:60000});
  return {session,release:()=>release!(),real};
}
it('a completed save must not discard an edit made while writing', async () => {
  const {session,release,real}=setup(); const doc=session.createNew('Before');
  const saving=session.save(); session.rename('Newer edit'); release(); await saving;
  expect(session.current()?.name).toBe('Newer edit'); expect(session.isDirty()).toBe(true);
  const stored=await real.open(doc.id); expect(stored.ok && stored.value.name).toBe('Before');
  session.close();
});
it('a completed save must not reopen a project after Close', async () => {
  const {session,release}=setup();session.createNew('Closing');const saving=session.save();session.close();release();await saving;
  expect(session.current()).toBeNull(); expect(session.snapshot().state.status).toBe('empty');
});
it('a completed save must not replace a newly opened project', async () => {
  const {session,release}=setup();session.createNew('Old');const saving=session.save();const next=session.createNew('New');release();await saving;
  expect(session.current()?.id).toBe(next.id);expect(session.isDirty()).toBe(true);session.close();
});
it('Save As finishing during an edit preserves the live source and stores the requested copy', async () => {
  const {session,release,real}=setup();const source=session.createNew('Source');
  const pending=session.saveAs('Copy');session.rename('Newer source');release();const result=await pending;
  expect(result.ok).toBe(true);expect(session.current()?.id).toBe(source.id);
  expect(session.current()?.name).toBe('Newer source');expect(session.isDirty()).toBe(true);
  if(result.ok) { const copy=await real.open(result.value.summary.id);expect(copy.ok && copy.value.name).toBe('Copy'); }
  session.close();
});
it('an edit during journal clearing stays dirty and is subsequently journaled', async () => {
  const adapter=createMemoryAdapter(), repo=createProjectRepository(adapter);
  let clearStarted!:()=>void, finishClear!:()=>void;
  const started=new Promise<void>(r=>{clearStarted=r;});const cleared=new Promise<void>(r=>{finishClear=r;});
  const journals=new Map<string,ReturnType<typeof createJournal>>();
  const journalFor=(id:string)=>{let j=journals.get(id);if(!j){const real=createJournal({adapter,id});j={...real,clear:async()=>{clearStarted();await cleared;await real.clear();}};journals.set(id,j);}return j;};
  const session=createProjectSession({repository:repo,ids:sequentialIdSource(),journalFor,autosaveDebounceMs:60000});
  const doc=session.createNew('Before');const pending=session.save();await started;session.rename('During clear');finishClear();await pending;
  expect(session.current()?.name).toBe('During clear');expect(session.isDirty()).toBe(true);
  await session.autosaveNow();const replay=await journalFor(doc.id).replay();expect(JSON.parse(replay.entries[0]!.payload).name).toBe('During clear');session.close();
});
it('save waits for an in-flight journal append before clearing its head', async () => {
  const adapter=createMemoryAdapter(), repo=createProjectRepository(adapter);
  let appendStarted!:()=>void, finishAppend!:()=>void;
  const started=new Promise<void>(r=>{appendStarted=r;});const done=new Promise<void>(r=>{finishAppend=r;});
  let cleared=false;const real=createJournal({adapter,id:'journal'});
  const journal={...real,append:async(text:string,at:string)=>{appendStarted();await done;return real.append(text,at);},clear:async()=>{cleared=true;await real.clear();}};
  const session=createProjectSession({repository:repo,ids:sequentialIdSource(),journalFor:()=>journal,autosaveDebounceMs:60000});
  session.createNew('Before');const append=session.autosaveNow();await started;
  const save=session.save();await Promise.resolve();await Promise.resolve();expect(cleared).toBe(false);
  finishAppend();await append;await save;expect(cleared).toBe(true);expect((await real.replay()).entries).toHaveLength(0);session.close();
});
