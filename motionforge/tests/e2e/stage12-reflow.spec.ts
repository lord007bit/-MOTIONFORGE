import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { evidencePath } from '../support/evidence-path.js';
test.use({launchOptions:{args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox']}});
test('desktop zoom-equivalent narrow viewport keeps inspector controls reachable',async({page})=>{
 await page.setViewportSize({width:320,height:256});await page.goto('/');
 await page.getByRole('button',{name:'Project',exact:true}).click();
 await page.getByRole('button',{name:'Open the sample project'}).click();
 await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'Show inspector',exact:true}).click();
 const metrics=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,buttons:[...document.querySelectorAll('button')].filter(e=>e.getBoundingClientRect().width>0).map(e=>({name:e.getAttribute('aria-label')||e.textContent,rect:e.getBoundingClientRect().toJSON()}))}));
 writeFileSync(evidencePath('docs/evidence/stage12/finalization/reflow-320.json'),JSON.stringify(metrics,null,2));
 expect(metrics.scroll).toBeLessThanOrEqual(320);
 await expect(page.getByRole('group',{name:'Editing target'})).toBeVisible();
 const file=page.getByRole('button',{name:'File',exact:true});
 const box=await file.boundingBox();expect(box!.y,'focused drawers must not scroll the fixed menu offscreen').toBeGreaterThanOrEqual(0);
 await page.keyboard.press('Escape');await file.click();
 await expect(page.getByRole('menu').first()).toBeVisible();
});
