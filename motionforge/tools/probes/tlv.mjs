import { chromium } from '@playwright/test';
const b = await chromium.launch({ args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const p = await b.newPage({ viewport:{width:1600,height:1000} });
p.on('pageerror', e => console.log('[pageerror]', e.message.slice(0,250)));
await p.goto('http://127.0.0.1:5199/');
await p.getByRole('button', { name:'Create a project' }).first().click();
await p.waitForTimeout(600);
await p.getByRole('button', { name:'Layers', exact:true }).click();
await p.getByRole('button', { name:'Add', exact:true }).click();
await p.waitForSelector('[data-render-status="ready"]', {timeout:30000}).catch(()=>{});
await p.waitForTimeout(1000);
console.log('timeline present:', await p.locator('[data-testid="timeline"]').count());
console.log('layer rows:', await p.locator('[data-testid="timeline"] [role="option"]').count());
// select the layer in the timeline
await p.locator('[data-testid="timeline"] [role="option"]').first().click();
await p.waitForTimeout(300);
console.log('inspector-selection count:', await p.locator('[data-testid="inspector-selection"]').count());
console.log('inspector transform:', (await p.locator('[data-testid="inspector-transform"]').innerText()).replace(/\n/g,' ').slice(0,60));
// key X at frame 0 via the inspector
await p.getByRole('button', { name:/Set Position X keyframe at frame 0/ }).click();
await p.waitForTimeout(400);
console.log('keyframes after keying:', await p.locator('[data-testid="keyframe"]').count());
console.log('keyed state:', await p.locator('[data-property="transform.x"]').getAttribute('data-keyed'));
// scrub to frame 40 and key again with a different value
const ruler = await p.locator('[data-testid="timeline-ruler"]').boundingBox();
await p.mouse.click(ruler.x + 168 + 40*4, ruler.y + 12);
await p.waitForTimeout(300);
console.log('timecode after scrub:', await p.locator('[data-testid="timeline-timecode"]').innerText());
console.log('playhead frame attr:', await p.locator('[data-testid="timeline-playhead"]').getAttribute('data-frame'));
await b.close();
