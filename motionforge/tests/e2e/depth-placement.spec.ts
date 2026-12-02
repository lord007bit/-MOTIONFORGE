import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { decodePng } from './png-decode.js';
import { startExport, waitForExportDialog } from './export-dialog.js';
const authored = JSON.parse(readFileSync('tests/fixtures/h10-depth-project.json', 'utf8'));
test.use({ launchOptions: { args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] }, viewport: { width: 1600, height: 1000 } });
test.setTimeout(180000);
async function seed(page: Page) {
  await page.goto('/'); await page.getByRole('button', { name: 'Create a project' }).first().click();
  await page.getByRole('button', { name: 'Save project' }).click();
  await expect(page.getByText('Project saved.')).toBeVisible();
  await page.evaluate(async fixture => {
    const doc = (window as unknown as { __mfDocument: { id: string } }).__mfDocument;
    const db = await new Promise<IDBDatabase>((resolve,reject) => { const r=indexedDB.open('motionforge',1); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); });
    await new Promise<void>((resolve,reject) => {
      const tx=db.transaction('records','readwrite'); const store=tx.objectStore('records'); const get=store.getAll();
      get.onsuccess=()=>{ for(const row of get.result) if(row.key === `project:${doc.id}`) {
        const saved=JSON.parse(row.value); const plane=fixture.compositions[0].layers[1]; delete plane.depthPlacement;
        const value=JSON.stringify({ ...saved, compositions: fixture.compositions });
        store.put({ ...row, value, bytes: value.length, updatedAt: new Date().toISOString() });
      } };
      tx.oncomplete=()=>resolve(); tx.onerror=()=>reject(tx.error);
    }); db.close();
  }, authored);
  await page.reload(); await page.getByRole('option', { name: /Untitled Project/ }).click();
  await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
  await page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row', { name: /Inserted green/ }).click();
}
async function pixels(page: Page) {
  return page.evaluate(async () => {
    const canvas=document.querySelector('canvas[data-render-status]') as HTMLCanvasElement;
    if(!canvas) return { red: 0, green: 0, total: 0 };
    const img=new Image(); img.src=canvas.toDataURL(); await img.decode();
    const temp=document.createElement('canvas'); temp.width=img.width; temp.height=img.height;
    const ctx=temp.getContext('2d')!;ctx.drawImage(img,0,0); const d=ctx.getImageData(0,0,temp.width,temp.height).data;
    let red=0,green=0; for(let i=0;i<d.length;i+=4) { if(d[i]===255&&d[i+1]===0&&d[i+2]===0&&d[i+3]===255) red++; if(d[i]===0&&d[i+1]===255&&d[i+2]===0&&d[i+3]===255) green++; }
    return {red,green,total:d.length/4};
  });
}
async function distance(page: Page, value: string) {
  const field=page.getByRole('spinbutton', {name:'Camera distance',exact:true}); await field.fill(value); await field.press('Enter');
}
test('depth placement UI changes preview, survives undo/save, and reaches exported PNG', async ({ page }) => {
  await seed(page);
  await page.getByRole('combobox', {name:'3D scene for depth placement'}).selectOption({label:'Depth scene'});
  await expect.poll(async () => (await pixels(page)).red).toBeGreaterThan(0);
  const between=await pixels(page); expect(between.green).toBeGreaterThan(0);
  await distance(page,'1');
  await expect.poll(async () => (await pixels(page)).red).toBe(0);
  await page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row', {name:/Inserted green/}).click();
  await page.getByRole('button', {name:'Layers panel',exact:true}).focus();
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('spinbutton',{name:'Camera distance',exact:true})).toHaveValue('5');
  await expect.poll(async () => (await pixels(page)).red).toBe(between.red);
  await page.getByRole('button',{name:'Save project'}).click(); await expect(page.getByText('Project saved.')).toBeVisible();
  await page.reload(); await page.getByRole('option',{name:/Untitled Project/}).click();
  await page.getByRole('button',{name:'Layers panel',exact:true}).click(); await page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row',{name:/Inserted green/}).click();
  await expect(page.getByRole('spinbutton',{name:'Camera distance',exact:true})).toHaveValue('5');
  await page.getByRole('button',{name:'Export media'}).click();
  await startExport(page, { format: 'still' });
  await expect(page.getByTestId('export-queue').getByText('Done',{exact:false})).toBeVisible({timeout:90000});
  const download=page.waitForEvent('download'); await page.getByTestId('export-queue').getByRole('button',{name:'Save',exact:true}).first().click();
  const png=decodePng(readFileSync((await (await download).path())!));
  const counts: Record<string,number>={};for(let i=0;i<png.pixels.length;i+=4){const key=Array.from(png.pixels.slice(i,i+4)).join(',');counts[key]=(counts[key]??0)+1;}
  console.log('DEPTH_UI_PREVIEW',JSON.stringify(between),'DEPTH_EXPORT',JSON.stringify(counts));
  expect([png.width,png.height]).toEqual([64,64]); expect(counts).toEqual({'255,0,0,255':1024,'0,255,0,255':3072});
});
test('3D editing viewport keeps the whole scene, not only the far partition', async ({ page }) => {
  await seed(page);
  await page.getByRole('combobox',{name:'3D scene for depth placement'}).selectOption({label:'Depth scene'});
  await page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row',{name:/Depth scene/}).click();
  await page.getByTestId('toggle-3d-viewport').click();
  await expect(page.getByTestId('viewport-3d-draw-state')).toHaveAttribute('data-state','drawn',{timeout:90000});
  const counts = await page.getByTestId('viewport-3d-canvas').evaluate(el => {
    const c=el as HTMLCanvasElement; const d=c.getContext('2d')!.getImageData(0,0,c.width,c.height).data;
    let red=0,blue=0;for(let i=0;i<d.length;i+=4){if(d[i]===255&&d[i+1]===0&&d[i+2]===0)red++;if(d[i]===0&&d[i+1]===0&&d[i+2]===255)blue++;}
    return {red,blue};
  });
  console.log('DEPTH_3D_EDIT_VIEW',JSON.stringify(counts));
  expect(counts.red).toBeGreaterThan(0); expect(counts.blue).toBeGreaterThan(0);
});
