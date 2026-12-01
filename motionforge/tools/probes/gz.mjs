import { chromium } from '@playwright/test';
const b = await chromium.launch({ args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const p = await b.newPage({ viewport:{width:1600,height:1100} });
p.on('pageerror', e=>console.log('[err]', e.message.slice(0,220)));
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
// select the layer
await p.mouse.click(at(130,130).x, at(130,130).y); await p.waitForTimeout(400);
console.log('selected:', await p.locator('[data-testid="selection-overlay"]').count());
console.log('gizmo handles (select tool):', await p.locator('[data-testid="gizmo-overlay"] [data-handle]').count());
// switch to move tool
await p.getByRole('button', { name:'Move tool' }).click();
await p.waitForTimeout(300);
console.log('tool pressed:', await p.getByRole('button',{name:'Move tool'}).getAttribute('aria-pressed'));
const before = await p.getByRole('spinbutton',{name:'X',exact:true}).inputValue();
console.log('X before:', before);
// drag the centre move handle (at bounds centre = 130,130)
const c = at(130,130);
await p.mouse.move(c.x, c.y); await p.mouse.down();
await p.mouse.move(c.x + 80, c.y + 40, {steps: 10});
await p.mouse.up();
await p.waitForTimeout(600);
const after = await p.getByRole('spinbutton',{name:'X',exact:true}).inputValue();
const afterY = await p.getByRole('spinbutton',{name:'Y',exact:true}).inputValue();
console.log('X after:', after, 'Y after:', afterY, '-> changed:', before !== after);
// undo must revert in ONE step
await p.keyboard.press('Control+z'); await p.waitForTimeout(500);
console.log('X after one undo:', await p.getByRole('spinbutton',{name:'X',exact:true}).inputValue());
await p.screenshot({ path:'tmp/probes/gizmo-proof.png' });
await b.close();
