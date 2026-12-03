import { test, expect, type Page } from '@playwright/test';
test.setTimeout(90000);
async function records(page: Page) {
  return page.evaluate(async () => {
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const req=indexedDB.open('motionforge',1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
    const rows=await new Promise<{key:string,value:string}[]>((resolve,reject)=>{const req=db.transaction('records').objectStore('records').getAll();req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});db.close();
    return rows.filter(row=>/^(project:|journal:|journal-head:)/.test(row.key)).map(({key,value})=>({key,value})).sort((a,b)=>a.key.localeCompare(b.key));
  });
}
test('second tab visibly blocks save and autosave; owner survives; reload allows safe takeover', async ({ page, context }) => {
  await page.goto('/'); await page.getByRole('button',{name:'Create a project'}).first().click();
  await page.getByRole('button',{name:'Save project'}).click();await expect(page.getByText('Project saved.')).toBeVisible();
  const second=await context.newPage(); await second.goto('/');
  await second.getByRole('option',{name:/Untitled Project/}).click();
  await expect(second.getByTestId('project-conflict-warning')).toContainText('Another tab owns');
  const before=await records(page);
  await second.getByRole('button',{name:'Layers panel',exact:true}).click();
  await second.getByRole('button',{name:'Add layer'}).click();await second.getByRole('menuitem',{name:'Rectangle',exact:true}).click();
  await second.getByRole('button',{name:'Save project'}).click();
  await expect(second.getByText(/could not be written: Another tab/)).toBeVisible();
  // The edit's autosave fires after its 1200 ms debounce and is refused visibly (R8.5: the refusal
  // is the condition, not a timer); then compare exact records, not just the notification.
  await expect(second.getByText(/Autosave failed \(Another tab owns/).first()).toBeVisible({timeout:15000});
  expect(await records(second)).toEqual(before);
  await page.getByRole('button',{name:'Layers panel',exact:true}).click();
  await page.getByRole('button',{name:'Add layer'}).click();await page.getByRole('menuitem',{name:'Rectangle',exact:true}).click();
  await expect.poll(async()=> (await records(page)).filter(row=>row.key.startsWith('journal:')).length).toBeGreaterThan(0);
  const ownerRecords=await records(page);
  await page.close();
  // No stale takeover: still blocked after the owner exits, until explicit reload/reopen.
  const refusals=second.getByText(/could not be written: Another tab/);const shown=await refusals.count();
  await second.getByRole('button',{name:'Save project'}).click();await expect(refusals).toHaveCount(shown+1);
  expect(await records(second)).toEqual(ownerRecords);
  await second.reload();await second.getByRole('option',{name:/Untitled Project/}).click();
  await expect(second.getByTestId('project-conflict-warning')).toHaveCount(0);
  await second.getByRole('button',{name:'Save project'}).click();await expect(second.getByText('Project saved.')).toBeVisible();
});
