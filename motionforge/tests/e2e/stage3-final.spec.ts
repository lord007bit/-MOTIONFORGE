import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { decodePng } from './png-decode.js';
import { startExport, waitForExportDialog } from './export-dialog.js';
test.use({launchOptions:{args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox']},viewport:{width:1600,height:1000}});
test.setTimeout(120000);
test('rotated rectangle exports intermediate edge colours through the actual UI',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Create a project'}).first().click();
 await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('button',{name:'Add layer'}).click();await page.getByRole('menuitem',{name:'Rectangle',exact:true}).click();
 const rotation=page.getByRole('spinbutton',{name:'Rotation',exact:true});await rotation.fill('17.75');await rotation.press('Enter');
 await page.getByRole('button',{name:'Export media'}).click();await startExport(page, { format: 'still' });await expect(page.getByTestId('export-queue').getByText('Done',{exact:false})).toBeVisible({timeout:90000});
 const download=page.waitForEvent('download');await page.getByTestId('export-queue').getByRole('button',{name:'Save',exact:true}).first().click();const png=decodePng(readFileSync((await (await download).path())!));
 const counts:Record<string,number>={};for(let i=0;i<png.pixels.length;i+=4){const k=Array.from(png.pixels.slice(i,i+4)).join(',');counts[k]=(counts[k]??0)+1;}
 console.log('AA_UI_PNG',JSON.stringify({width:png.width,height:png.height,counts}));
 expect(Object.keys(counts).length).toBeGreaterThan(2);
 expect(Object.values(counts).sort((a,b)=>a-b)[0]).toBeGreaterThan(0);
});
test('New project clears Undo rather than restoring the previous project',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Create a project'}).first().click();await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('button',{name:'Add layer'}).click();await page.getByRole('menuitem',{name:'Rectangle',exact:true}).click();
 const first=await page.evaluate(()=>(window as unknown as {__mfDocument:{id:string}}).__mfDocument.id);
 await page.getByRole('button',{name:'Save project'}).click();await expect(page.getByText('Project saved.')).toBeVisible();
 await page.getByRole('button',{name:'New project',exact:true}).click();const second=await page.evaluate(()=>(window as unknown as {__mfDocument:{id:string}}).__mfDocument.id);expect(second).not.toBe(first);
 await page.getByRole('button',{name:'Layers panel',exact:true}).focus();await page.keyboard.press('Control+z');
 expect(await page.evaluate(()=>(window as unknown as {__mfDocument:{id:string}}).__mfDocument.id)).toBe(second);
});
