import { chromium } from '@playwright/test';
const args=['--enable-unsafe-webgpu','--enable-features=Vulkan','--use-vulkan=swiftshader','--use-angle=swiftshader','--no-sandbox'];
const b=await chromium.launch({args});
const p=await b.newPage({viewport:{width:1600,height:1000}});
await p.goto('http://127.0.0.1:4173/');
await p.getByRole('button',{name:'Create a project'}).first().click();
await p.getByTestId('create-3d-layer').click();
await p.getByTestId('toggle-3d-viewport').click();
await p.waitForFunction(()=>document.querySelector('[data-testid="viewport-3d-draw-state"]')?.getAttribute('data-state')==='drawn',null,{timeout:90000});
const h=await p.getByTestId('viewport-3d-canvas').evaluate(el=>{
  const c=el; const ctx=c.getContext('2d');
  const {data}=ctx.getImageData(0,0,c.width,c.height);
  const map=new Map();
  for(let i=0;i<data.length;i+=4){const k=`${data[i]},${data[i+1]},${data[i+2]},${data[i+3]}`;map.set(k,(map.get(k)||0)+1);}
  return {w:c.width,h:c.height,top:[...map.entries()].sort((a,b)=>b[1]-a[1]).slice(0,8)};
});
console.log(JSON.stringify(h,null,1));
await b.close();
