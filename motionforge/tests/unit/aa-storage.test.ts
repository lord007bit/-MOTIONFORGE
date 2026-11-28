import { expect, it } from 'vitest';
import { roundBinary16 } from '@mf/render-ref';
import { probeAntialiasing } from '../../packages/platform/gpu/src/antialiasing.js';
import { vi } from 'vitest';
it('binary16 storage oracle uses ties-to-even, subnormals and signed overflow, not a pixel tolerance',()=>{
 expect(roundBinary16(1+2**-11)).toBe(1);expect(roundBinary16(1+3*2**-11)).toBe(1+2**-9);
 expect(roundBinary16(2**-25)).toBe(0);expect(roundBinary16(3*2**-25)).toBe(2**-23);
 expect(roundBinary16(-65520)).toBe(-Infinity);expect(roundBinary16(.25)).toBe(.25);
});
it('capability failure is reported and every probe allocation is destroyed',async()=>{
 vi.stubGlobal('GPUTextureUsage',{RENDER_ATTACHMENT:1,TEXTURE_BINDING:2});const destroy=vi.fn();
 const device={pushErrorScope:vi.fn(),popErrorScope:vi.fn().mockResolvedValueOnce({message:'sample count unsupported'}).mockResolvedValueOnce(null),createTexture:vi.fn(()=>({destroy}))} as unknown as GPUDevice;
 expect(await probeAntialiasing(device)).toBe('sample count unsupported');expect(destroy).toHaveBeenCalledTimes(3);vi.unstubAllGlobals();
});
