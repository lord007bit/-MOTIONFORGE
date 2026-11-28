// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { usePreviewLoop } from '../../apps/motionforge/src/renderer/usePreviewLoop.js';
it('missing worker or canvas transfer exposes unavailable without throwing out the editor',()=>{
 const {result,unmount}=renderHook(()=>usePreviewLoop());
 expect(()=>act(()=>result.current.attach(document.createElement('canvas')))).not.toThrow();
 expect(result.current.snapshot.status).toBe('unavailable');expect(result.current.client).toBeNull();unmount();
});
