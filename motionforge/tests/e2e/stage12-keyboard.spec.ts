import { test, expect } from '@playwright/test';
test.use({launchOptions:{args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox']},viewport:{width:1600,height:1000}});
test('empty graph canvas does not trap Tab or Shift+Tab',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Create a project'}).first().click();
 await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('button',{name:'Add layer'}).click();await page.getByRole('menuitem',{name:'Solid',exact:true}).click();await page.getByRole('grid',{name:'Composition layers'}).getByRole('row').first().click();await page.getByRole('button',{name:'Add node graph'}).click();
 const canvas=page.getByRole('application',{name:/Node graph canvas/});
 await canvas.focus();await page.keyboard.press('Tab');await expect(canvas).not.toBeFocused();
 await canvas.focus();await page.keyboard.press('Shift+Tab');await expect(canvas).not.toBeFocused();
});
test('populated graph has bounded keyboard traversal and focus remains visible',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Open the sample project'}).click();
 await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('grid',{name:'Composition layers'}).getByRole('row').first().click();await page.getByRole('button',{name:'Add node graph'}).click();
 await page.getByRole('button',{name:'Add node',exact:true}).click();await page.getByRole('textbox',{name:'Search nodes'}).fill('Solid');await page.keyboard.press('Enter');
 const canvas=page.getByRole('application',{name:/Node graph canvas/});await canvas.focus();
 await page.keyboard.press('Tab');await expect(canvas).not.toBeFocused();
 await canvas.focus();await page.keyboard.press('Shift+Tab');await expect(canvas).not.toBeFocused();
 const focused=await page.evaluate(()=>{const e=document.activeElement as HTMLElement;const b=e.getBoundingClientRect();const s=getComputedStyle(e);return {width:b.width,height:b.height,outline:s.outlineStyle,border:s.borderStyle};});
 expect(focused.width).toBeGreaterThan(0);expect(focused.height).toBeGreaterThan(0);
});
test('ports can connect by keyboard and by two clicks without dragging',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Open the sample project'}).click();await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('grid',{name:'Composition layers'}).getByRole('row').first().click();await page.getByRole('button',{name:'Add node graph'}).click();
 for(const kind of ['source.solid','output.result']) {await page.getByRole('button',{name:'Add node',exact:true}).click();await page.locator(`[data-node-type="${kind}"]`).click();}
 const output=page.locator('[data-port="out"][data-direction="out"]').first();const input=page.locator('[data-port="in"][data-direction="in"]').first();
 await expect(output).toHaveAttribute('tabindex','0');await expect(input).toHaveAttribute('tabindex','0');
 const count=()=>page.evaluate(()=>(window as unknown as {__mfDocument:{graphs:{connections:unknown[]}[]}}).__mfDocument.graphs[0]!.connections.length);
 await output.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await expect(output).toBeFocused();
 const focusStyle=await output.evaluate(el=>({outline:getComputedStyle(el).outlineStyle,shadow:getComputedStyle(el).boxShadow}));
 expect(focusStyle.outline !== 'none' || focusStyle.shadow !== 'none').toBe(true);
 await page.keyboard.press('Enter');await input.focus();await page.keyboard.press('Enter');await expect.poll(count).toBe(1);
 const disconnect=page.getByRole('button',{name:/Disconnect out from in/});await disconnect.focus();await page.keyboard.press('Enter');await expect.poll(count).toBe(0);
 await output.click();await input.click();await expect.poll(count).toBe(1);
});
