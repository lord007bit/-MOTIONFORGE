import { createGpuDevice, createPlanExecutor } from '@mf/gpu';
import { evaluateFrame } from '@mf/eval';
import { compileFrame } from '@mf/render';
import { addLayer, createProject } from '@mf/doc';
import { sequentialIdSource } from '@mf/core';
import { renderComposition, renderReference, diffImages } from '@mf/render-ref';
async function run(kind: 'solid'|'ellipse'|'polygon'|'path') {
 const ids=sequentialIdSource();let doc=createProject({ids,width:64,height:64});doc=addLayer(doc,{ids,kind:kind==='solid'?'solid':'shape'});
 doc={...doc,compositions:doc.compositions.map(c=>({...c,background:{r:0,g:0,b:0,a:1},layers:c.layers.map(l=>({...l,fill:{r:1,g:1,b:1,a:1},color:{r:1,g:1,b:1,a:1},transform:{...l.transform,x:32,y:32,rotationDeg:kind==='solid'?45:17.75,scaleX:0.2,scaleY:0.2},...(kind==='ellipse'?{shape:{kind:'ellipse' as const,x:-80,y:-60,width:160,height:120}}:kind==='polygon'?{shape:{kind:'polygon' as const,sides:5,radius:80,rotationDeg:0}}:kind==='path'?{shape:{kind:'path' as const,closed:true,points:[{x:-70,y:-60},{x:80,y:-45},{x:60,y:75},{x:-50,y:60}]}}:{})}))}))};
 const evaluated=evaluateFrame(doc,0);if(!evaluated.ok) throw new Error(evaluated.detail);
 const frame=kind==='solid' ? {...evaluated.frame,background:{r:0,g:0,b:0,a:1},nodes:evaluated.frame.nodes.map(n=>n.kind==='solid-rect'?{...n,paint:{kind:'solid' as const,color:{r:1,g:1,b:1,a:1}}}:n)} : evaluated.frame;
 if (kind==='solid') Object.assign(frame,{tree:frame.nodes});
 const compiled=compileFrame(frame,{format:'rgba8unorm'});if(!compiled.ok)throw new Error(JSON.stringify(compiled.diagnostics));
 const gpu=createGpuDevice();await gpu.initialise();const device=gpu.native!;if(!device)throw new Error('no GPU');
 const executor=createPlanExecutor(device,gpu.tracker);const texture=device.createTexture({size:[64,64],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});const buffer=device.createBuffer({size:16384,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
 try {
 device.pushErrorScope('validation');executor.ensurePipeline('rgba8unorm');const result=executor.execute(compiled.plan,{texture,view:texture.createView(),width:64,height:64});if(!result.ok)throw new Error(result.message);
 const e=device.createCommandEncoder();e.copyTextureToBuffer({texture},{buffer,bytesPerRow:256},[64,64]);device.queue.submit([e.finish()]);const error=await device.popErrorScope();if(error)throw new Error(error.message);await buffer.mapAsync(GPUMapMode.READ);const data=new Uint8ClampedArray(buffer.getMappedRange().slice(0));buffer.unmap();
 const ref=kind==='solid'?renderReference(frame):renderComposition(frame, { intermediateStorage: 'float16' });const actual={...renderReference({...frame,nodes:[]}),data};const expected={...actual,data:ref.data};const delta=diffImages(actual,expected,0);
 const counts:Record<string,number>={};for(let i=0;i<data.length;i+=4){const key=[...data.slice(i,i+4)].join(',');counts[key]=(counts[key]??0)+1;}
 return {samples:delta.samples,transform:evaluated.frame.nodes[0]?.transform.m,counts,differingPixels:delta.differingPixels,maxDelta:delta.maxChannelDelta,poolBytes:executor.poolBytes};
 }finally{executor.dispose();texture.destroy();buffer.destroy();gpu.destroy();}
}
declare global{interface Window{__antialiasing:{run:typeof run}}}window.__antialiasing={run};
