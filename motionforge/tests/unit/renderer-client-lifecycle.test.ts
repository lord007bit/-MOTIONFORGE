import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRendererClient } from '../../apps/motionforge/src/renderer/RendererClient.js';
import type { MainToWorker, WorkerToMain } from '@mf/runtime';
import type { RenderPlan } from '@mf/render';
const plan={} as RenderPlan;
function setup() { const worker={onmessage:null,onerror:null,onmessageerror:null,postMessage:vi.fn(),terminate:vi.fn()} as unknown as Worker;const onError=vi.fn();const client=createRendererClient(()=>worker,{onError});const receive=(data:WorkerToMain)=>worker.onmessage?.({data} as MessageEvent<WorkerToMain>);return {worker,client,onError,receive}; }
beforeEach(()=>vi.useFakeTimers());afterEach(()=>vi.useRealTimers());
it('worker crash rejects init and export immediately and clears their timers',async()=>{
 const {client,worker}=setup();const seen:string[]=[];
 void client.init({} as OffscreenCanvas).catch(e=>seen.push(String(e.message)));
 void client.rasterise(plan,64,64).catch(e=>seen.push(String(e.message)));
 worker.onerror?.({message:'crashed during export'} as ErrorEvent);await vi.advanceTimersByTimeAsync(0);
 expect(seen).toEqual(['crashed during export','crashed during export']);expect(vi.getTimerCount()).toBe(0);expect(client.terminated).toBe(true);
});
it('worker error response settles the matching raster request, not just init',async()=>{
 const {client,worker,receive}=setup();const rejected=vi.fn();void client.rasterise(plan,64,64).catch(rejected);
 const request=(vi.mocked(worker.postMessage).mock.calls[0]![0] as MainToWorker).requestId;
 receive({type:'error',requestId:request,code:'GPU_UNAVAILABLE',message:'adapter failed',recoverable:false});await vi.advanceTimersByTimeAsync(0);
 expect(rejected).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(0);
});
it('success removes export abort listeners and clears timeouts',async()=>{
 const {client,worker,receive}=setup();const abort=new AbortController();const remove=vi.spyOn(abort.signal,'removeEventListener');const pending=client.rasterise(plan,1,1,abort.signal);
 const request=(vi.mocked(worker.postMessage).mock.calls[0]![0] as MainToWorker).requestId;
 receive({type:'rasterised',requestId:request,width:1,height:1,pixels:new ArrayBuffer(4),error:null,stats:{draws:1,passes:1,cpuMs:0}});
 expect((await pending).ok).toBe(true);expect(remove).toHaveBeenCalledWith('abort',expect.any(Function));expect(vi.getTimerCount()).toBe(0);
});
it('dispose settles outstanding work immediately, before awaiting worker acknowledgement',async()=>{
 const {client,worker,receive}=setup();const rejected=vi.fn();void client.rasterise(plan,64,64).catch(rejected);const disposal=client.dispose();await vi.advanceTimersByTimeAsync(0);
 expect(rejected).toHaveBeenCalledTimes(1);const request=(vi.mocked(worker.postMessage).mock.calls.at(-1)![0] as MainToWorker).requestId;
 receive({type:'disposed',requestId:request});await disposal;expect(worker.terminate).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(0);
});
it('a synchronous post failure leaves no pending timeout',async()=>{
 const {client,worker}=setup();vi.mocked(worker.postMessage).mockImplementation(()=>{throw new Error('post failed');});await expect(client.rasterise(plan,1,1)).rejects.toThrow('post failed');expect(vi.getTimerCount()).toBe(0);
});
