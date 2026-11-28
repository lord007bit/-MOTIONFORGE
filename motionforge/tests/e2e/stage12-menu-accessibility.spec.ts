import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
test('menus focus enabled items and support arrow navigation and Escape',async({page})=>{
 await page.goto('/');const trigger=page.getByRole('button',{name:'File',exact:true});await trigger.focus();await page.keyboard.press('Enter');
 const menu=page.getByRole('menu',{name:'File',exact:true});
 const items=menu.locator('[role="menuitem"]:enabled');await expect(items.first()).toBeFocused();await page.keyboard.press('ArrowDown');await expect(items.nth(1)).toBeFocused();await page.keyboard.press('End');await expect(items.last()).toBeFocused();await page.keyboard.press('Home');await expect(items.first()).toBeFocused();
 await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);await expect(trigger).toBeFocused();
 await page.keyboard.press('Enter');await expect(items.first()).toBeFocused();await page.keyboard.press('Tab');await expect(menu).toHaveCount(0);await expect(page.getByRole('button',{name:'Edit',exact:true})).toBeFocused();
 await trigger.focus();await page.keyboard.press('Enter');await page.keyboard.press('Enter');await expect(page.getByRole('banner')).toContainText('Untitled Project');
});
test('short-window menus are not clipped and real pointer activation works',async({page})=>{
 await page.setViewportSize({width:320,height:256});await page.goto('/');await page.getByRole('button',{name:'Help',exact:true}).click();
 const menu=page.getByRole('menu',{name:'Help',exact:true});const item=menu.locator('[role="menuitem"]:enabled').first();
 const box=await menu.boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(320);expect(box!.y+box!.height).toBeLessThanOrEqual(256);
 await item.click();await expect(menu).toHaveCount(0);await expect(page.getByRole('dialog')).toBeVisible();
});

test('open menus meet automated accessibility checks in both themes',async({page})=>{
 await page.goto('/');
 for(const theme of ['dark','light']) {
  await page.evaluate(t=>{document.documentElement.dataset['theme']=t;},theme);
  await page.getByRole('button',{name:'File',exact:true}).click();
  const result=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
  expect(result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}))).toEqual([]);
  await page.keyboard.press('Escape');
 }
});
