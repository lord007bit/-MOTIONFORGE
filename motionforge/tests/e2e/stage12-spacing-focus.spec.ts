import {test,expect} from '@playwright/test';
import {writeFileSync} from 'node:fs';
import { evidencePath } from '../support/evidence-path.js';
test.use({launchOptions:{args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox']}});
for(const theme of ['dark','light'])for(const [width,height] of [[1600,1000],[640,480],[320,256]])test(`text spacing and focus ${theme} ${width}x${height}`,async({page})=>{
 await page.setViewportSize({width:width!,height:height!});await page.goto('/');await page.evaluate(t=>{document.documentElement.dataset['theme']=t;},theme);
 if(width!<=960)await page.getByRole('button',{name:'Project',exact:true}).click();await page.getByRole('button',{name:'Open the sample project'}).click();if(width!<=960)await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('grid',{name:'Composition layers'}).getByText('Title',{exact:true}).click();
 if(width!<=960){await page.keyboard.press('Escape');await page.getByRole('button',{name:'Show inspector',exact:true}).click();}
 await page.addStyleTag({content:'* {letter-spacing: .12em !important; word-spacing: .16em !important; line-height: 1.5 !important;} p {margin-bottom: 2em !important;}'});
 const fields=page.getByRole('spinbutton');expect(await fields.count()).toBeGreaterThan(6);
 const measurements=[];
 for(const label of ['X','Y','Scale X','Scale Y','Rotation','Opacity']){
  const input=page.getByRole('spinbutton',{name:label,exact:true});await input.scrollIntoViewIfNeeded();await input.focus();
  const metric=await input.evaluate(el=>{const b=el.getBoundingClientRect();const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return {label:el.getAttribute('aria-label'),rect:b.toJSON(),hit:hit===el||el.contains(hit),focused:document.activeElement===el};});
  measurements.push(metric);expect(metric.focused).toBe(true);expect(metric.hit,`${label} focused control is unobscured`).toBe(true);
  expect(metric.rect.x).toBeGreaterThanOrEqual(0);expect(metric.rect.y).toBeGreaterThanOrEqual(0);expect(metric.rect.right).toBeLessThanOrEqual(width!);expect(metric.rect.bottom).toBeLessThanOrEqual(height!);
 }
 const labels=await page.locator('.mf-number-label').evaluateAll(es=>es.filter(e=>e.getBoundingClientRect().width>0).map(e=>{const box=e.getBoundingClientRect();const range=document.createRange();range.selectNodeContents(e);const text=range.getBoundingClientRect();return {name:e.textContent,width:box.width,textWidth:text.width,height:box.height,textHeight:text.height};}));
 for(const label of labels){expect(label.textWidth,`${label.name} fits after spacing`).toBeLessThanOrEqual(label.width+1);expect(label.textHeight).toBeLessThanOrEqual(label.height+1);}
 if(width!<=960)await page.keyboard.press('Escape');
 const trigger=page.getByRole('button',{name:'Help',exact:true});await trigger.click();const menu=page.getByRole('menu',{name:'Help',exact:true});await expect(menu.locator('[role="menuitem"]:enabled').first()).toBeFocused();
 const rect=await menu.boundingBox();expect(rect!.x).toBeGreaterThanOrEqual(0);expect(rect!.x+rect!.width).toBeLessThanOrEqual(width!);expect(rect!.y+rect!.height).toBeLessThanOrEqual(height!);
 await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width!);
 writeFileSync(evidencePath(`docs/evidence/stage12/continuation/spacing-${theme}-${width}.json`),JSON.stringify({measurements,labels,menu:rect},null,2));
});
