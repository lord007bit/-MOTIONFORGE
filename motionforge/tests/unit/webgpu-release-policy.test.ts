import { afterEach, expect, it, vi } from 'vitest';
import { describeCapabilities, isFullyCapable, probeCapabilities, type CapabilityReport } from '../../apps/motionforge/src/platform/capabilities.js';
const ready={indexedDb:true,webWorkers:true,offscreenCanvas:true,webgpu:true,structuredClone:true,storageEstimate:true,userAgent:'test',platform:'browser'} satisfies CapabilityReport;
afterEach(()=>vi.unstubAllGlobals());
it('WebGL2 is not a required capability; WebGPU is',()=>{
 expect(describeCapabilities(ready)).not.toContain('WebGL2');expect(describeCapabilities({...ready,webgpu:false})).toContain('WebGPU');expect(isFullyCapable({...ready,webgpu:false})).toBe(false);expect(isFullyCapable({...ready,offscreenCanvas:false})).toBe(false);
});
it('boot probing does not allocate an unused WebGL2 context',()=>{
 const createElement=vi.fn(()=>({getContext:vi.fn(()=>({}))}));vi.stubGlobal('document',{createElement});probeCapabilities({userAgent:'test',gpu:{}} as Navigator);expect(createElement).not.toHaveBeenCalled();
});
