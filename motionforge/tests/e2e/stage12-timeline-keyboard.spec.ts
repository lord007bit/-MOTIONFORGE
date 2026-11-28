import { test, expect } from '@playwright/test';
test.use({launchOptions:{args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox']},viewport:{width:1600,height:1000}});
test('timeline keys support keyboard selection and deletion',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'Create a project'}).first().click();
 await page.getByRole('button',{name:'Layers panel',exact:true}).click();await page.getByRole('button',{name:'Add layer'}).click();await page.getByRole('menuitem',{name:'Solid',exact:true}).click();
 await page.getByRole('grid',{name:'Composition layers'}).getByRole('row').first().click();
 await page.getByRole('button',{name:'Set Position X keyframe at frame 0',exact:true}).click();
 const key=page.getByTestId('timeline').getByTestId('keyframe').first();await key.focus();await page.keyboard.press('Enter');
 await expect(key).toHaveAttribute('data-selected','true');
 await page.keyboard.press('Delete');await expect(page.getByTestId('timeline').getByTestId('keyframe')).toHaveCount(0);
});
