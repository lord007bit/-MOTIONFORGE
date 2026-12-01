import {test,expect} from '@playwright/test';
import {writeFileSync} from 'node:fs';
import { evidencePath } from '../support/evidence-path.js';
test.use({launchOptions:{args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox']},viewport:{width:1600,height:1000}});
function ratio(a:string,b:string){const l=(s:string)=>{const c=s.match(/[\d.]+/g)!.slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return c[0]!*.2126+c[1]!*.7152+c[2]!*.0722;};const x=l(a),y=l(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
test('all transform curves have measured non-text contrast in both themes',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Create a project'}).first().click();await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('button',{name:'Add layer'}).click();await page.getByRole('menuitem',{name:'Solid',exact:true}).click();await page.getByRole('grid',{name:'Composition layers'}).getByRole('row').first().click();
 const keyButtons=page.getByRole('button',{name:/^Set .* keyframe at frame 0$/});await expect(keyButtons).toHaveCount(6);for(let i=0;i<6;i++)await keyButtons.first().click();
 const records=[];
 for(const theme of ['dark','light']) {
  await page.evaluate(t=>{document.documentElement.dataset['theme']=t;},theme);
  const data=await page.getByTestId('graph-svg').evaluate(e=>({background:getComputedStyle(e).backgroundColor,curves:[...e.querySelectorAll('polyline')].map(c=>getComputedStyle(c).stroke)}));
  expect(data.curves.length).toBe(6);records.push({theme,...data,ratios:data.curves.map(c=>ratio(c,data.background))});
 }
 writeFileSync(evidencePath('docs/evidence/stage12/continuation/nontext-contrast.json'),JSON.stringify(records,null,2));
 for(const r of records)for(const value of r.ratios)expect(value,`${r.theme} graphical curve contrast`).toBeGreaterThanOrEqual(3);
});
test('image and number connection ports have measured non-text contrast',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Open the sample project'}).click();await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('grid',{name:'Composition layers'}).getByRole('row').first().click();await page.getByRole('button',{name:'Add node graph'}).click();
 for(const type of ['source.solid','value.constant']){await page.getByRole('button',{name:'Add node',exact:true}).click();await page.locator(`[data-node-type="${type}"]`).click();}
 const records=[];
 for(const theme of ['dark','light']){
  await page.evaluate(t=>{document.documentElement.dataset['theme']=t;},theme);
  const ports=await page.locator('[data-port][data-direction="out"]').evaluateAll(es=>es.map(e=>{
   let p=e.parentElement;while(p && ['rgba(0, 0, 0, 0)','transparent'].includes(getComputedStyle(p).backgroundColor))p=p.parentElement;
   return {name:e.getAttribute('aria-label'),foreground:getComputedStyle(e).backgroundColor,background:getComputedStyle(p!).backgroundColor};
  }));
  expect(ports.length).toBe(2);records.push({theme,ports:ports.map(p=>({...p,ratio:ratio(p.foreground,p.background)}))});
 }
 writeFileSync(evidencePath('docs/evidence/stage12/continuation/port-contrast.json'),JSON.stringify(records,null,2));
 for(const r of records)for(const p of r.ports)expect(p.ratio,`${r.theme} ${p.name}`).toBeGreaterThanOrEqual(3);
});
test('image and number wires remain distinguishable from the graph background',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Open the sample project'}).click();await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('grid',{name:'Composition layers'}).getByRole('row').first().click();await page.getByRole('button',{name:'Add node graph'}).click();
 for(const type of ['source.solid','value.constant','output.result','value.math']){await page.getByRole('button',{name:'Add node',exact:true}).click();await page.locator(`[data-node-type="${type}"]`).click();}
 for(const [from,to] of [['Solid Colour Image out port','Graph Output Image in port'],['Number Value out port','Math A in port']]){await page.getByRole('button',{name:from!,exact:true}).focus();await page.keyboard.press('Enter');await page.getByRole('button',{name:to!,exact:true}).focus();await page.keyboard.press('Enter');}
 const records=[];
 for(const theme of ['dark','light']){
  await page.evaluate(t=>{document.documentElement.dataset['theme']=t;},theme);
  const canvas=page.getByRole('application',{name:/Node graph canvas/});
  const data=await canvas.evaluate(e=>({background:getComputedStyle(e).backgroundColor,strokes:[...e.querySelectorAll('svg path')].filter(p=>getComputedStyle(p).strokeWidth==='2px').map(p=>getComputedStyle(p).stroke)}));
  expect(data.strokes.length).toBe(2);records.push({theme,...data,ratios:data.strokes.map(c=>ratio(c,data.background))});
 }
 writeFileSync(evidencePath('docs/evidence/stage12/continuation/wire-contrast.json'),JSON.stringify(records,null,2));
 for(const r of records)for(const value of r.ratios)expect(value,`${r.theme} connection contrast`).toBeGreaterThanOrEqual(3);
});
test('resize seams remain visible against both adjacent workspace themes',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Open the sample project'}).click();await page.mouse.move(0,0);
 const records=[];
 for(const theme of ['dark','light']){
  await page.evaluate(t=>{document.documentElement.dataset['theme']=t;},theme);
  const data=await page.locator('[role="separator"][aria-valuenow]').evaluateAll(es=>es.map(e=>{
   const style=getComputedStyle(e);const probe=document.createElement('span');document.body.append(probe);
   const backgrounds=['0','1','2','3','4'].map(n=>{probe.style.backgroundColor=`var(--mf-surface-${n})`;return getComputedStyle(probe).backgroundColor;});probe.remove();
   return {name:e.getAttribute('aria-label'),foreground:style.backgroundColor,backgrounds};
  }));
  expect(data.length).toBe(4);records.push({theme,seams:data.map(d=>({...d,ratios:d.backgrounds.map(b=>ratio(d.foreground,b))}))});
 }
 writeFileSync(evidencePath('docs/evidence/stage12/continuation/seam-contrast.json'),JSON.stringify(records,null,2));
 for(const r of records)for(const seam of r.seams)for(const value of seam.ratios)expect(value,`${r.theme} ${seam.name}`).toBeGreaterThanOrEqual(3);
});
