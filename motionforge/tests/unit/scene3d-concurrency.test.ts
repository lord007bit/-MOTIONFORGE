import { afterEach, expect, it, vi } from 'vitest';
import { evaluateFrame } from '@mf/eval';
import { createSceneCache } from '@mf/scene3d';
import { depthProject } from '../../apps/motionforge/gpu-fixtures/depth-project.js';
import { Scene3DRuntime } from '../../apps/motionforge/src/platform/scene3d-runtime.js';
import type { Scene3DNode } from '@mf/ir';
afterEach(()=>vi.unstubAllGlobals());
it('simultaneous readbacks are serialised before either caller crosses the await',async()=>{
 vi.stubGlobal('GPUTextureUsage',{RENDER_ATTACHMENT:1,TEXTURE_BINDING:2,COPY_SRC:4});
 const runtime=new Scene3DRuntime({createBridge:()=>{throw Error('unused');}});
 const internals=runtime as unknown as {device:unknown;bridge:unknown;cache:unknown};
 internals.device={state:'ready',native:{createTexture:()=>({destroy(){}})},destroy(){}};
 internals.cache=createSceneCache();let active=0,peak=0;
 internals.bridge={renderer:{backend:{isWebGPUBackend:true},setSize(){},setRenderTarget(){},render(){}},attachTarget:()=>({}),dispose(){},
 readTarget:async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,5));active--;return new Uint8ClampedArray(64*64*4);}};
 const frame=evaluateFrame(depthProject(),0);if(!frame.ok)throw Error(frame.detail);
 const node={...(frame.frame.nodes[0] as Scene3DNode),depthPlane:undefined} as unknown as Scene3DNode;
 const results=await Promise.all([runtime.renderLayers([node]),runtime.renderLayers([node]),runtime.renderLayers([node])]);
 expect(results.map(r=>r.renderCount)).toEqual([1,1,1]);expect(peak).toBe(1);runtime.dispose();
});
