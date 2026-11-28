import { chromium } from '@playwright/test';
const b = await chromium.launch({ args: ['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1600, height: 1240 } });
const logs = [];
p.on('console', m => logs.push(m.type()+': '+m.text().slice(0,200)));
await p.goto('http://127.0.0.1:5199/');
await p.evaluate(() => { indexedDB.deleteDatabase('motionforge'); indexedDB.deleteDatabase('motionforge-blobs'); });
await p.reload();
await p.getByRole('button', { name: 'Create a project' }).first().click();
await p.waitForFunction(() => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready', null, { timeout: 30000 });
await p.getByRole('button', { name: 'Layers panel', exact: true }).click();
await p.getByTestId('create-particle-layer').click();
await p.waitForTimeout(1500);
// evaluate + compile in-page using the real modules
const res = await p.evaluate(async () => {
  const doc = window.__mfDocument;
  if (!doc) return { err: 'no doc' };
  const evalMod = await import('/@fs/home/user/motionforge/packages/engine/eval/src/index.ts');
  const renderMod = await import('/@fs/home/user/motionforge/packages/engine/render/src/index.ts');
  const out = evalMod.evaluateFrame(doc, 0, {});
  if (!out.ok) return { evalErr: out };
  const node = out.frame.nodes.find(n => n.kind === 'particle');
  const plan = renderMod.compileFrame(out.frame);
  const draws = plan.ok ? plan.plan.passes.flatMap(ps => ps.kind==='raster'?ps.draws:[]) : [];
  return {
    nodeCount: node ? node.count : 0,
    budget: node ? node.budget : 0,
    firstSize: node ? node.size[0] : 0,
    drawCount: draws.length,
    diagnostics: plan.ok ? plan.diagnostics.map(d=>d.code+':'+d.message.slice(0,60)) : plan.diagnostics,
    passes: plan.ok ? plan.plan.passes.map(ps=>ps.kind) : [],
    imageW: node ? (out.frame.width) : 0,
  };
});
console.log(JSON.stringify(res, null, 1));
await b.close();
