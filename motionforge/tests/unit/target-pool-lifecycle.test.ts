import { expect, it, vi } from 'vitest';
import { ResourceTracker } from '@mf/gpu';
import { createTargetPool } from '../../packages/platform/gpu/src/target-pool.js';
it('dispose releases tracked bytes, and repeated dispose is idempotent',()=>{
 vi.stubGlobal('GPUTextureUsage',{RENDER_ATTACHMENT:1,TEXTURE_BINDING:2,COPY_SRC:4});
 const destroy=vi.fn(),device={createTexture:()=>({createView:()=>({}),destroy})} as unknown as GPUDevice;
 const tracker=new ResourceTracker();const pool=createTargetPool(device,tracker);
 pool.acquire(10,20,'rgba16float').release();expect(tracker.stats().estimatedAliveBytes).toBe(1600);
 pool.dispose();expect(tracker.stats().estimatedAliveBytes).toBe(0);expect(tracker.leaks()).toHaveLength(0);pool.dispose();expect(destroy).toHaveBeenCalledTimes(1);vi.unstubAllGlobals();
});
it('sample count is part of the pool key, allocation flags and byte accounting',()=>{
 vi.stubGlobal('GPUTextureUsage',{RENDER_ATTACHMENT:1,TEXTURE_BINDING:2,COPY_SRC:4});
 const createTexture=vi.fn((_descriptor: GPUTextureDescriptor)=>({createView:()=>({}),destroy:vi.fn()}));const tracker=new ResourceTracker();const pool=createTargetPool({createTexture} as unknown as GPUDevice,tracker);
 const one=pool.acquire(10,20,'rgba16float');one.release();const four=pool.acquire(10,20,'rgba16float',4);four.release();
 expect(createTexture).toHaveBeenCalledTimes(2);expect(pool.bytes).toBe(8000);expect(tracker.stats().estimatedAliveBytes).toBe(8000);
 expect(createTexture.mock.calls[1]?.[0]).toMatchObject({sampleCount:4,usage:3});
 pool.acquire(10,20,'rgba16float',4).release();expect(createTexture).toHaveBeenCalledTimes(2);pool.dispose();expect(tracker.stats().estimatedAliveBytes).toBe(0);vi.unstubAllGlobals();
});
