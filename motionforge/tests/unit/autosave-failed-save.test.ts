import { expect, it, vi } from 'vitest';
import { domainError, sequentialIdSource } from '@mf/core';
import { createMemoryAdapter, createJournal } from '@mf/persistence';
import { createProjectRepository, createProjectSession } from '@mf/project-store';
for(const operation of ['save','saveAs'] as const) it(`${operation} failure restarts autosave for a newly active dirty project`,async()=>{
 vi.useFakeTimers();try {
 const adapter=createMemoryAdapter();const base=createProjectRepository(adapter);let fail!:()=>void;
 const wait=new Promise<void>(r=>{fail=r;});
 const repo={...base,save:async()=>{await wait;return {ok:false as const,error:domainError('STORAGE_FAILURE','injected failure')};}};
 const session=createProjectSession({repository:repo,ids:sequentialIdSource(),journalFor:id=>createJournal({adapter,id}),autosaveDebounceMs:100});
 session.createNew('Old');const pending=operation==='save'?session.save():session.saveAs('Copy');const next=session.createNew('New');
 await vi.advanceTimersByTimeAsync(150);expect((await createJournal({adapter,id:next.id}).replay()).entries).toHaveLength(0);
 fail();await pending;await vi.advanceTimersByTimeAsync(150);
 await vi.waitFor(async()=>expect((await createJournal({adapter,id:next.id}).replay()).entries).toHaveLength(1));expect(session.current()?.id).toBe(next.id);session.close();
 } finally{vi.useRealTimers();}
});
