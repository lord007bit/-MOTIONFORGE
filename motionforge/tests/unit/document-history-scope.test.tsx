/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createProject, type ProjectDocument } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import { useDocumentHistory } from '../../apps/motionforge/src/commands/useDocumentHistory.js';
it('switching projects clears undo and redo rather than resurrecting the prior document',()=>{
 const ids=sequentialIdSource();let current:ProjectDocument|null=createProject({ids});const first=current;
 const hook=renderHook(()=>useDocumentHistory(()=>current,doc=>{current=doc;}));
 act(()=>hook.result.current.run('Rename',{...first,name:'Edited'}));expect(hook.result.current.canUndo).toBe(true);
 const second=createProject({ids});current=second;hook.rerender();
 expect(hook.result.current.canUndo).toBe(false);act(()=>hook.result.current.undo());expect(current?.id).toBe(second.id);
 current=null;hook.rerender();current=first;hook.rerender();act(()=>hook.result.current.redo());expect(current?.name).toBe(first.name);
});
it('late gesture completion cannot replace the newly active project',()=>{
 const ids=sequentialIdSource();let current=createProject({ids});const first=current;
 const hook=renderHook(()=>useDocumentHistory(()=>current,doc=>{current=doc;}));
 act(()=>hook.result.current.beginGesture('Drag',first));current=createProject({ids});const second=current;hook.rerender();
 act(()=>hook.result.current.endGesture({...first,name:'Late drag'}));expect(current.id).toBe(second.id);expect(hook.result.current.canUndo).toBe(false);
});
it('explicit demo replacement remains one undoable command across project IDs',()=>{
 const ids=sequentialIdSource();let current=createProject({ids});const original=current, demo=createProject({ids});
 const hook=renderHook(()=>useDocumentHistory(()=>current,doc=>{current=doc;}));
 act(()=>hook.result.current.run('Load demo',demo,{replaceProject:true}));hook.rerender();expect(current.id).toBe(demo.id);
 act(()=>hook.result.current.undo());hook.rerender();expect(current.id).toBe(original.id);
 act(()=>hook.result.current.redo());hook.rerender();expect(current.id).toBe(demo.id);
 current=createProject({ids});hook.rerender();expect(hook.result.current.canUndo).toBe(false);
});
