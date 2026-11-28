import { expect, it } from 'vitest';
import { depthProject } from '../../apps/motionforge/gpu-fixtures/depth-project.js';
import { setDepthPlacement } from '../../apps/motionforge/src/commands/depthCommands.js';
it('detaches to ordinary stack, preserves no-op identity and refuses invalid targets', () => {
  const doc=depthProject(); const plane=doc.compositions[0]!.layers[1]!;
  expect(setDepthPlacement(doc,plane.id,plane.depthPlacement!)).toBe(doc);
  expect(setDepthPlacement(doc,plane.id,{targetSceneLayerId:'missing',cameraDistance:5})).toBe(doc);
  const detached=setDepthPlacement(doc,plane.id,null);
  expect(detached.compositions[0]!.layers[1]!.depthPlacement).toBeUndefined();
  expect(setDepthPlacement(detached,plane.id,null)).toBe(detached);
});
