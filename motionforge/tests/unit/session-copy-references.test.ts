import { expect, it } from 'vitest';
import { sequentialIdSource } from '@mf/core';
import { createMemoryAdapter } from '@mf/persistence';
import { createProjectRepository, createProjectSession } from '@mf/project-store';
import { addLayer, createProject, validateProjectDocument } from '@mf/doc';
function setup() {
  const ids=sequentialIdSource(100);
  let doc=createProject({ids}); doc=addLayer(doc,{ids,kind:'composition-ref',name:'Nested'});
  const parent=doc.compositions[0]!;const child={...parent,id:ids.next() as typeof parent.id,name:'Child',layers:[]};
  doc={...doc,compositions:[{...parent,layers:parent.layers.map(l=>({...l,compositionId:child.id,refWidth:1920,refHeight:1080}))},child]};
  const repo=createProjectRepository(createMemoryAdapter());const session=createProjectSession({repository:repo,ids});session.createFrom(doc);
  return {session,repo,doc};
}
it('Save As remaps references to the copied composition IDs', async () => {
  const {session,doc}=setup();expect(validateProjectDocument(doc).ok).toBe(true);
  expect((await session.saveAs('Copy')).ok).toBe(true);const copy=session.current()!;
  expect(copy.compositions[0]!.layers[0]!.compositionId).toBe(copy.compositions[1]!.id);
  expect(validateProjectDocument(copy).ok).toBe(true);
  expect(doc.compositions[0]!.layers[0]!.compositionId).toBe(doc.compositions[1]!.id);
});
it('Duplicate remaps references without modifying the open document', async () => {
  const {session,repo,doc}=setup();await session.save();const duplicated=await session.duplicate(doc.id,'Copy');
  expect(duplicated.ok).toBe(true);if(!duplicated.ok) return;
  const loaded=await repo.open(duplicated.value.id);expect(loaded.ok).toBe(true);if(!loaded.ok)return;
  expect(loaded.value.compositions[0]!.layers[0]!.compositionId).toBe(loaded.value.compositions[1]!.id);
  expect(session.current()?.id).toBe(doc.id);expect(validateProjectDocument(loaded.value).ok).toBe(true);
});
