import { chromium } from '@playwright/test';
const b = await chromium.launch({ args:['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const p = await b.newPage({ viewport:{width:1600,height:1000} });
p.on('pageerror', e=>console.log('[err]', e.message.slice(0,200)));
await p.goto('http://127.0.0.1:5199/');
await p.getByRole('button', { name:'Create a project' }).first().click();
await p.waitForTimeout(600);
await p.getByRole('button', { name:'Layers', exact:true }).click();
await p.getByRole('button', { name:'Add', exact:true }).click();
await p.waitForSelector('[data-render-status="ready"]', {timeout:30000}).catch(()=>{});
await p.waitForTimeout(900);
await p.locator('[data-testid="timeline"] [role="option"]').first().click();
await p.waitForTimeout(300);
const xVal = async () => p.getByRole('spinbutton', { name:'X', exact:true }).inputValue();
const ruler = await p.locator('[data-testid="timeline-ruler"]').boundingBox();
const seek = async (f) => { await p.mouse.click(ruler.x + 168 + f*4, ruler.y + 12); await p.waitForTimeout(350); };

// frame 0: key X at its current value (80)
await p.getByRole('button', { name:/Set Position X keyframe at frame 0/ }).click();
await p.waitForTimeout(400);
console.log('X@0:', await xVal(), 'keys:', await p.locator('[data-testid="keyframe"]').count());

// frame 60: key, then change the value to 600 (updates the key at this frame)
await seek(60);
await p.getByRole('button', { name:/Set Position X keyframe at frame 60/ }).click();
await p.waitForTimeout(400);
const input = p.getByRole('spinbutton', { name:'X', exact:true });
await input.fill('600'); await p.waitForTimeout(500);
console.log('X@60:', await xVal());

// scrub to the midpoint: must be interpolated between 80 and 600
await seek(30);
const mid = await xVal();
console.log('X@30:', mid, '-> interpolating:', Number(mid) > 80 && Number(mid) < 600);
await p.screenshot({ path:'tmp/probes/timeline-anim.png' });
await b.close();
