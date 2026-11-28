import { beforeEach, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({create:vi.fn()}));
vi.mock('@mf/gpu',async importOriginal=>({...await importOriginal<object>(),createGpuDevice:mocks.create}));
import { Scene3DRuntime, type ThreeBridge } from '../../apps/motionforge/src/platform/scene3d-runtime.js';
function setup(){const device={state:'ready',native:{},initialise:vi.fn(async()=>({available:true})),onLost:vi.fn(),destroy:vi.fn()};mocks.create.mockReturnValue(device);return device;}
beforeEach(()=>vi.clearAllMocks());
it('dispose during bridge acquisition disposes the late bridge',async()=>{
 const device=setup();let resolve!:(b:ThreeBridge)=>void;const created=new Promise<ThreeBridge>(r=>{resolve=r;});
 const runtime=new Scene3DRuntime({createBridge:()=>created});const bridge={dispose:vi.fn()} as unknown as ThreeBridge;
 const pending=runtime.initialise();await Promise.resolve();runtime.dispose();resolve(bridge);await pending;
 expect(bridge.dispose).toHaveBeenCalledTimes(1);expect(device.destroy).toHaveBeenCalledTimes(1);expect(runtime.isReady).toBe(false);
});
it('initialisation after disposal cannot acquire a new device',async()=>{
 setup();const runtime=new Scene3DRuntime({createBridge:()=>({}) as ThreeBridge});runtime.dispose();await runtime.initialise();expect(mocks.create).not.toHaveBeenCalled();
});
