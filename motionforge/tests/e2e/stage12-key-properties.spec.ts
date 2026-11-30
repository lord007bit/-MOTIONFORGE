import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {writeFileSync} from 'node:fs';
import { evidencePath } from '../support/evidence-path.js';
test.use({launchOptions:{args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox']},viewport:{width:1600,height:1000}});
test('curve keys and tangent handles can be edited without dragging',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Create a project'}).first().click();
 await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('button',{name:'Add layer'}).click();await page.getByRole('menuitem',{name:'Solid',exact:true}).click();await page.getByRole('grid',{name:'Composition layers'}).getByRole('row').first().click();
 await page.getByRole('button',{name:'Set Position X keyframe at frame 0',exact:true}).click();
 const ruler=page.getByRole('slider',{name:'Playhead position'});await ruler.focus();for(let i=0;i<10;i++) await page.keyboard.press('ArrowRight');
 await page.getByRole('button',{name:'Set Position X keyframe at frame 10',exact:true}).click();
 await expect(page.getByTestId('timeline').getByTestId('keyframe')).toHaveCount(2);
 const key=page.getByTestId('timeline').getByTestId('keyframe').first();await key.focus();await page.keyboard.press('Enter');
 await page.getByText('Key properties',{exact:true}).click();
 const value=page.getByRole('spinbutton',{name:'Key value',exact:true});await value.fill('123');await value.press('Enter');
 await page.getByRole('combobox',{name:'Key interpolation'}).selectOption('bezier');
 const tangent=page.getByRole('spinbutton',{name:'Out handle value',exact:true});await tangent.fill('145');await tangent.press('Enter');
 const frame=page.getByRole('spinbutton',{name:'Key frame',exact:true});await frame.fill('5');await frame.press('Enter');
 await expect(page.getByTestId('timeline').getByTestId('keyframe').first()).toHaveAttribute('data-key-id',/::5$/);
 await expect(page.getByRole('spinbutton',{name:'Out handle frame',exact:true})).toHaveValue('6');
 await expect(value).toHaveValue('123');await expect(tangent).toHaveValue('145');
 await frame.fill('10');await frame.press('Enter');await expect(page.getByRole('alert').filter({hasText:'existing key'})).toBeVisible();await expect(frame).toHaveValue('5');
 await page.getByRole('button',{name:'Select track keys',exact:true}).click();
 await page.getByRole('spinbutton',{name:'Move selected keys by frames',exact:true}).fill('3');await page.getByRole('button',{name:'Move selected keys',exact:true}).click();
 await expect(page.getByTestId('timeline').getByTestId('keyframe').first()).toHaveAttribute('data-key-id',/::8$/);
 await expect(page.getByTestId('timeline').getByTestId('keyframe').nth(1)).toHaveAttribute('data-key-id',/::13$/);
 await page.keyboard.press('Control+z');
 await expect(page.getByTestId('timeline').getByTestId('keyframe').first()).toHaveAttribute('data-key-id',/::5$/);
 await expect(page.getByTestId('timeline').getByTestId('keyframe').nth(1)).toHaveAttribute('data-key-id',/::10$/);
 await page.keyboard.press('Control+Shift+z');
 await expect(page.getByTestId('timeline').getByTestId('keyframe').first()).toHaveAttribute('data-key-id',/::8$/);
 await page.getByRole('spinbutton',{name:'Move selected keys by frames',exact:true}).fill('-100');await page.getByRole('button',{name:'Move selected keys',exact:true}).click();
 await expect(page.getByRole('alert').filter({hasText:'outside'})).toBeVisible();
 await expect(page.getByTestId('timeline').getByTestId('keyframe').first()).toHaveAttribute('data-key-id',/::8$/);
 for(const theme of ['dark','light']) {
  await page.evaluate(t => {document.documentElement.dataset['theme']=t;},theme);
  const scan=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
  writeFileSync(evidencePath(`docs/evidence/stage12/continuation/key-properties-axe-${theme}.json`),JSON.stringify(scan.violations,null,2));
  // SC 2.5.8 Equivalent: do not disable target-size or suppress unrelated findings.
  // Densely timed keys keep their authored positions; the same-page selector is measured
  // and its equivalent selection behaviour is exercised for every flagged key below.
  for(const violation of scan.violations) {
   expect(violation.id).toBe('target-size');
   for(const node of violation.nodes) {
    const target=page.locator(node.target[0] as string);await expect(target).toHaveAttribute('data-testid','keyframe');
    const id=await target.getAttribute('data-key-id');expect(id).toBeTruthy();
    const alternative=page.getByRole('combobox',{name:'Animation key',exact:true});
    const rect=await alternative.boundingBox();expect(rect!.width).toBeGreaterThanOrEqual(24);expect(rect!.height).toBeGreaterThanOrEqual(24);
    await alternative.selectOption(id!);await expect(target).toHaveAttribute('data-selected','true');
   }
  }
 }
 await page.addStyleTag({content:'* {letter-spacing: .12em !important; word-spacing: .16em !important; line-height: 1.5 !important;} p {margin-bottom: 2em !important;}'});
 await expect(page.getByRole('spinbutton',{name:'Out handle value',exact:true})).toHaveValue('145');
 const controls=page.locator('details').filter({has:page.getByText('Key properties',{exact:true})});
 const dimensions=await controls.evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth}));
 expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width+1);
});
