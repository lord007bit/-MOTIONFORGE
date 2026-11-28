import { test, expect } from '@playwright/test';
test('MSAA distinguishes real geometric edges from fragment-frequency discard', async ({ page }) => {
  await page.goto('/gpu-fixtures/gpu-fixture.html');
  const report=await page.evaluate(async()=>{
    const adapter=await navigator.gpu.requestAdapter();const device=await adapter!.requestDevice();device.pushErrorScope('validation');
    const results:Record<string,number[]>={};
    for(const mode of ['geometry','discard','sample-discard']) {
      const shader=device.createShaderModule({code:`
      @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
        var p=array<vec2f,3>(vec2f(-1.,-1.),vec2f(3.,-1.),vec2f(-1.,3.));
        ${mode==='geometry'?'p=array<vec2f,3>(vec2f(-0.83,-0.72),vec2f(0.91,-0.51),vec2f(-0.62,0.87));':''}
        return vec4f(p[i],0.,1.);
      }
      @fragment fn fs(@builtin(position) p:vec4f ${mode==='sample-discard'?', @builtin(sample_index) sample:u32':''})->@location(0) vec4f {
        ${mode==='geometry'?'':mode==='sample-discard'?'let offsets=array<vec2f,4>(vec2f(.375,.125),vec2f(.875,.375),vec2f(.125,.625),vec2f(.625,.875)); if(floor(p.x)+offsets[sample].x+floor(p.y)+offsets[sample].y<16.2){discard;}':'if(p.x+p.y<16.2){discard;}'}
        return vec4f(1.,0.,0.,1.);
      }`});
      const pipeline=device.createRenderPipeline({layout:'auto',vertex:{module:shader,entryPoint:'vs'},fragment:{module:shader,entryPoint:'fs',targets:[{format:'rgba8unorm'}]},multisample:{count:4}});
      const ms=device.createTexture({size:[16,16],format:'rgba8unorm',sampleCount:4,usage:GPUTextureUsage.RENDER_ATTACHMENT});
      const out=device.createTexture({size:[16,16],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
      const buf=device.createBuffer({size:256*16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      const enc=device.createCommandEncoder();const pass=enc.beginRenderPass({colorAttachments:[{view:ms.createView(),resolveTarget:out.createView(),clearValue:{r:0,g:0,b:1,a:1},loadOp:'clear',storeOp:'discard'}]});pass.setPipeline(pipeline);pass.draw(3);pass.end();enc.copyTextureToBuffer({texture:out},{buffer:buf,bytesPerRow:256},[16,16]);device.queue.submit([enc.finish()]);await buf.mapAsync(GPUMapMode.READ);const b=new Uint8Array(buf.getMappedRange());const reds=new Set<number>();for(let y=0;y<16;y++)for(let x=0;x<16;x++)reds.add(b[y*256+x*4]!);results[mode]=[...reds].sort((a,b)=>a-b);buf.unmap();buf.destroy();out.destroy();ms.destroy();
    }
    const error=await device.popErrorScope();device.destroy();return {results,error:error?.message??null};
  });console.log('MSAA_PROBE',JSON.stringify(report));expect(report.error).toBeNull();expect(report.results['discard']).toHaveLength(2);expect(report.results['geometry']!.length).toBeGreaterThan(2);expect(report.results['sample-discard']!.length).toBeGreaterThan(2);
});
