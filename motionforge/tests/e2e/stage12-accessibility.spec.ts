import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { writeFileSync } from 'node:fs';
import { evidencePath } from '../support/evidence-path.js';
const OUT='docs/evidence/stage12/finalization';
test.use({launchOptions:{args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox']},viewport:{width:1600,height:1000}});
test.setTimeout(120000);
for(const theme of ['dark','light']) test(`WCAG automated scan: first run, workspace and export (${theme})`,async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Create a project'}).first().waitFor();
 await page.evaluate(t=>document.documentElement.dataset['theme']=t,theme);
 const records=[];
 for(const state of ['first-run','workspace','text-inspector','export','node-graph','populated-graph','add-node-dialog']) {
  if(state==='workspace') {await page.getByRole('button',{name:'Open the sample project'}).click();await expect(page.locator('canvas[data-render-status]')).toHaveAttribute('data-render-status','ready',{timeout:20000});}
  if(state==='text-inspector') {await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('grid',{name:'Composition layers'}).getByText('Title',{exact:true}).click();}
  if(state==='node-graph') {await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('button',{name:'Add layer'}).click();await page.getByRole('menuitem',{name:'Solid',exact:true}).click();await page.getByRole('button',{name:'Add node graph'}).click();}
  if(state==='populated-graph') {for(const kind of ['source.solid','output.result']) {await page.getByRole('button',{name:'Add node',exact:true}).click();await page.locator(`[data-node-type="${kind}"]`).click();}}
  if(state==='add-node-dialog') {const canvas=page.getByRole('application',{name:/Node graph canvas/});await canvas.dblclick({position:{x:80,y:80}});await page.getByRole('dialog',{name:'Add a node'}).waitFor();}
  if(state==='export') await page.getByRole('button',{name:'Export media',exact:true}).click();
  const result=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
  records.push({state,violations:result.violations,incomplete:result.incomplete,passes:result.passes.map(p=>p.id)});
 }
 writeFileSync(evidencePath(`${OUT}/axe-${theme}.json`),JSON.stringify(records,null,2));
 expect(records.flatMap(r=>r.violations.map(v=>({state:r.state,id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})))).toEqual([]);
});
