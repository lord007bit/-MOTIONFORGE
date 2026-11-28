/** Capability probe only. No authored 2D layer or compositor integration is claimed. */
import { Scene, Mesh, MeshStandardMaterial, PlaneGeometry, BufferGeometry, Float32BufferAttribute, OrthographicCamera, ClippingGroup, Plane, Vector3, Color, NoToneMapping, LinearSRGBColorSpace, type WebGPURenderer } from 'three/webgpu';
import { createGpuDevice, liveDevices } from '@mf/gpu';
import { createThreeBridge } from '../src/features/viewport3d/threeRenderer.js';
const size = 64;
function counts(pixels: Uint8ClampedArray) {
  const histogram: Record<string, number> = {};
  for (let i = 0; i < pixels.length; i += 4) {
    const key = Array.from(pixels.subarray(i, i + 4)).join(',');
    histogram[key] = (histogram[key] ?? 0) + 1;
  }
  return histogram;
}
async function run(straddling = false, cameraOffset = 0) {
  const before = liveDevices().length;
  const owner = createGpuDevice({ role: 'viewport3d' });
  await owner.initialise();
  if (!owner.native) throw new Error('No WebGPU device');
  const device = owner.native;
  const bridge = await createThreeBridge(device);
  const renderer = bridge.renderer as unknown as WebGPURenderer;
  renderer.toneMapping = NoToneMapping;
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.setClearColor(0, 0);
  const texture = device.createTexture({ size: [size, size], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING });
  const scene = new Scene();
  const camera = new OrthographicCamera(-4, 4, 4, -4, 0.1, 20);
  camera.position.z = cameraOffset; camera.updateMatrixWorld(true);
  const group = new ClippingGroup();
  group.clipShadows = false;
  scene.add(group);
  const red = new MeshStandardMaterial({ color: 0, emissive: new Color(1, 0, 0), roughness: 1 });
  const blue = new MeshStandardMaterial({ color: 0, emissive: new Color(0, 0, 1), roughness: 1 });
  const geometries: BufferGeometry[] = [];
  if (straddling) {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-4,-4,-2, 4,-4,-8, 4,4,-8, -4,4,-2], 3));
    g.setIndex([0,1,2,0,2,3]); g.computeVertexNormals(); geometries.push(g);
    const mesh = new Mesh(g, red); mesh.position.z = cameraOffset; group.add(mesh);
  } else {
    // Near first, far second, with identical renderOrder: depth rather than draw order must decide.
    const nearG = new PlaneGeometry(4, 4), farG = new PlaneGeometry(8, 8);
    geometries.push(nearG, farG);
    const near = new Mesh(nearG, red); near.position.z = cameraOffset - 2;
    const far = new Mesh(farG, blue); far.position.z = cameraOffset - 8;
    near.renderOrder = 0; far.renderOrder = 1; // Force far to be submitted AFTER near.
    group.add(near, far);
  }
  const errors: string[] = [];
  try {
    device.pushErrorScope('validation');
    const target = bridge.attachTarget(texture, size, size, true);
    const snapshots: Record<string, Record<string, number>> = {};
    for (const mode of ['full', 'far', 'near', 'restored'] as const) {
      group.enabled = mode === 'far' || mode === 'near';
      const sign = mode === 'far' ? -1 : 1;
      group.clippingPlanes = [new Plane(new Vector3(0, 0, sign), sign * 5).applyMatrix4(camera.matrixWorld)];
      renderer.setRenderTarget(target as Parameters<WebGPURenderer['setRenderTarget']>[0]);
      renderer.render(scene, camera);
      const error = await device.popErrorScope();
      if (error) { errors.push(error.message); break; }
      snapshots[mode] = counts(await bridge.readTarget(target, size, size));
      device.pushErrorScope('validation');
    }
    if (errors.length === 0) {
      const error = await device.popErrorScope(); if (error) errors.push(error.message);
    }
    return { snapshots, errors, devicesAdded: liveDevices().length - before };
  } finally {
    bridge.dispose(); texture.destroy(); geometries.forEach(g => g.dispose()); red.dispose(); blue.dispose(); owner.destroy();
  }
}
declare global { interface Window { __depthPartition: { run: typeof run } } }
window.__depthPartition = { run };
