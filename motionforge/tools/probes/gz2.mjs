import { chromium } from '@playwright/test';
const b = await chromium.launch({ args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const p = await b.newPage({ viewport:{width:1600,height:1100} });
await p.goto('http://127.0.0.1:5199/');
await p.getByRole('button', { name:'Create a project' }).first().click();
await p.waitForTimeout(700);
await p.getByRole('button', { name:'Layers', exact:true }).click();
await p.getByRole('button', { name:'Add', exact:true }).click();
await p.waitForSelector('[data-render-status="ready"]', {timeout:30000}).catch(()=>{});
await p.waitForTimeout(900);
const art = await p.locator('div[role="img"]').first().boundingBox();
const z = art.width/1920;
const at=(cx,cy)=>({x:art.x+cx*z, y:art.y+cy*z});
await p.mouse.click(at(130,130).x, at(130,130).y); await p.waitForTimeout(400);
const sx = async () => p.getByRole('spinbutton',{name:'Scale X',exact:true}).inputValue();
const rot = async () => p.getByRole('spinbutton',{name:'Rotation',exact:true}).inputValue();

// SCALE: drag the SE handle (at 180,180) outward
await p.getByRole('button', { name:'Scale tool' }).click(); await p.waitForTimeout(300);
console.log('scale handles:', await p.locator('[data-testid="gizmo-overlay"] [data-handle]').count());
console.log('scaleX before:', await sx());
const se = at(180,180);
await p.mouse.move(se.x, se.y); await p.mouse.down();
await p.mouse.move(se.x + 40, se.y + 40, {steps: 10}); await p.mouse.up();
await p.waitForTimeout(600);
console.log('scaleX after:', await sx());
await p.keyboard.press('Control+z'); await p.waitForTimeout(400);
console.log('scaleX after undo:', await sx());

// ROTATE: drag the rotate handle
await p.getByRole('button', { name:'Rotate tool' }).click(); await p.waitForTimeout(300);
console.log('rotation before:', await rot());
const rh = await p.locator('[data-testid="gizmo-overlay"] [data-handle="rotate"]').boundingBox();
await p.mouse.move(rh.x+rh.width/2, rh.y+rh.height/2); await p.mouse.down();
await p.mouse.move(rh.x + 60, rh.y + 60, {steps: 12}); await p.mouse.up();
await p.waitForTimeout(600);
console.log('rotation after:', await rot());
await p.keyboard.press('Control+z'); await p.waitForTimeout(400);
console.log('rotation after undo:', await rot());
await b.close();
