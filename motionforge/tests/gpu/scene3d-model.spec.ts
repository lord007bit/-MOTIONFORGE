/**
 * R6.5 goldens: an imported glTF model and a material texture, on a real WebGPU device.
 *
 * The fixture (`gpu-fixtures/scene3d-model.ts`) parses `textured-crate.glb` in the browser with the
 * app's own parser, evaluates a document that shows it, and renders it with `Scene3DRuntime`, the
 * renderer the composition preview and export share. The assertions are structural, for the reason
 * `scene3d-golden.spec.ts` gives (SwiftShader): which colour families are present and in what
 * share, how much of the frame the object covers, and that a model which is not loaded draws
 * nothing and says so.
 *
 * Measured on SwiftShader (2026-11-30), for scale: the crate covers 13.0% of a 320×240 frame;
 * of its pixels 38% are the texture's orange, 40% its blue and 14% the roof's red. Half scale
 * covers 3.0%. The textured box is 48% green and 48% magenta; untextured, 0% of either.
 *
 * R6.7 adds the HDRI gate measurement and the environment-lighting cases (studio map, orientation,
 * background, not-loaded); see the notes on each test.
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { ModelSceneResult } from '../../apps/motionforge/gpu-fixtures/scene3d-model';

async function run(page: import('@playwright/test').Page, withStudio = false, withExr = false, withCompressed = false): Promise<Map<string, ModelSceneResult>> {
  await page.goto('/gpu-fixtures/scene3d-model.html');
  await page.waitForFunction(() => Boolean(window.__scene3dModel));
  const crate = readFileSync('tests/fixtures/models/textured-crate.glb').toString('base64');
  // R6.7: the single CC0 environment fixture (tools/make-hdri-fixture.mjs); F2: its OpenEXR copy.
  const studio = withStudio ? readFileSync('tests/fixtures/environments/studio-small-03-256.hdr').toString('base64') : undefined;
  const exr = withExr ? readFileSync('tests/fixtures/environments/studio-small-03-256.exr').toString('base64') : undefined;
  // F4: the same crate, Draco- and meshopt-compressed (tests/fixtures/models/README.md).
  const compressed = withCompressed
    ? { draco: readFileSync('tests/fixtures/models/textured-crate-draco.glb').toString('base64'), meshopt: readFileSync('tests/fixtures/models/textured-crate-meshopt.glb').toString('base64') }
    : undefined;
  const results = await page.evaluate(([b64, hdr, x, c]) => window.__scene3dModel!.run(b64!, hdr, x, c), [crate, studio, exr, compressed] as const);
  expect(results.filter((r) => !r.ok).map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
  return new Map(results.map((r) => [r.name, r]));
}

const share = (r: ModelSceneResult, key: keyof ModelSceneResult['counts']) => r.counts[key] / Math.max(1, r.counts.covered);

test.describe('R6.5: imported model and texture goldens', () => {
  test('the crate renders with its embedded texture and its second mesh, through the shipping renderer', async ({ page }) => {
    const results = await run(page);
    const crate = results.get('model-crate')!;
    // Parsed in the browser exactly as on import: two meshes, eighteen triangles, no warnings.
    expect({ meshes: crate.meshes, triangles: crate.triangles, warnings: crate.warnings }).toEqual({ meshes: 2, triangles: 18, warnings: [] });
    expect(crate.skipped).toEqual([]);
    expect(crate.drawCalls).toBe(1);
    expect(crate.coverage).toBeGreaterThan(0.06);
    expect(crate.coverage).toBeLessThan(0.3);
    /**
     * Both checker colours, each in a large share: a missing texture would show the material's
     * flat colour (neither band), and a texture decoded twice would push the orange into the red
     * band. The roof is the second mesh, placed by the child node's matrix; without it, or without
     * depth testing, the red share collapses (measured: 1% with the depth buffer off).
     */
    expect(share(crate, 'orange')).toBeGreaterThan(0.2);
    expect(share(crate, 'blue')).toBeGreaterThan(0.2);
    expect(share(crate, 'red')).toBeGreaterThan(0.05);
  });

  test('the object transform applies on top of the model: half scale covers about a quarter of the area', async ({ page }) => {
    const results = await run(page);
    const full = results.get('model-crate')!;
    const half = results.get('model-crate-half')!;
    const ratio = half.coverage / full.coverage;
    expect(ratio).toBeGreaterThan(0.15);
    expect(ratio).toBeLessThan(0.4);
    expect(share(half, 'orange')).toBeGreaterThan(0.2);
    expect(share(half, 'blue')).toBeGreaterThan(0.2);
  });

  test('a model that is not loaded yet draws nothing, and the evaluator says which object and why', async ({ page }) => {
    const results = await run(page);
    const missing = results.get('model-not-loaded')!;
    expect(missing.coverage).toBe(0);
    expect(missing.skipped).toEqual(['the model for “crate” is not loaded, so that object draws nothing']);
  });

  test('BUG-45: a 3D layer shows its authored colours — linear values are encoded once, not displayed raw', async ({ page }) => {
    const results = await run(page);
    const exact = results.get('emissive-exact')!;
    const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 2);
    expect(near(exact.centre, [255, 124, 0, 255]), `centre ${String(exact.centre)}`).toBe(true);
    expect(near(exact.corner, [124, 124, 124, 255]), `background ${String(exact.corner)}`).toBe(true);
  });

  /**
   * The HDRI gate (plan §4.2), measured on the scene the app itself builds when a model is placed:
   * `create3dLayerWithModel` with its default directional light and camera (ADR-0023). A material
   * lit near its albedo would have `orangeLit` near 1; the threshold set before measuring was 0.5.
   * Measured on SwiftShader: dielectric 0.37, the same crate made metallic 0.09 (centre 70,31,3).
   * Both below — the gate is met, which is why R6.7 exists. If a change to the default lighting
   * lifts these, the gate's premise changed and ADR-0023 must be revisited, so this fails loudly.
   */
  test('HDRI gate: placed with the default light, imported materials are under-lit (plan §4.2, ADR-0023)', async ({ page }) => {
    const results = await run(page);
    const placed = results.get('model-placed')!;
    const metal = results.get('model-placed-metal')!;
    const detail = JSON.stringify({ placed: { orangeLit: placed.orangeLit, centre: placed.centre }, metal: { orangeLit: metal.orangeLit, centre: metal.centre } });
    console.log('HDRI-GATE', detail);
    expect(placed.counts.orange, detail).toBeGreaterThan(500);
    expect(placed.orangeLit[1], detail).toBeLessThan(0.5);
    expect(metal.orangeLit[1], detail).toBeLessThan(0.2);
  });

  test('R6.7: the studio environment lights the metallic crate the default light leaves nearly black', async ({ page }) => {
    const results = await run(page, true);
    const metal = results.get('model-placed-metal')!;
    const lit = results.get('model-placed-metal-env')!;
    const detail = JSON.stringify({ metal: metal.centre, lit: lit.centre, counts: lit.counts });
    console.log('HDRI-LIT', detail);
    expect(lit.skipped, detail).toEqual([]);
    // The orange quadrant at the centre: 70,31,3 unlit; with the map it reflects the studio.
    expect(metal.centre[0]!, detail).toBeLessThan(100);
    expect(lit.centre[0]!, detail).toBeGreaterThan(200);
    expect(lit.centre[1]!, detail).toBeGreaterThan(metal.centre[1]! * 2);
    // Still a checker: the blue squares stay blue rather than washing out.
    expect(lit.counts.blue, detail).toBeGreaterThan(1000);
  });

  test('R6.7: the environment is upright — sky above lights the top of a matte sphere, not its underside', async ({ page }) => {
    const results = await run(page, true);
    const sphere = results.get('env-orientation')!;
    const detail = JSON.stringify({ halves: sphere.halves, centre: sphere.centre, coverage: sphere.coverage });
    // No lights and no ambient: everything visible is the map. Measured 0.79 above, 0.40 below.
    expect(sphere.coverage, detail).toBeGreaterThan(0.05);
    expect(sphere.halves[0], detail).toBeGreaterThan(0.3);
    expect(sphere.halves[0], detail).toBeGreaterThan(sphere.halves[1] * 1.5);
  });

  test('R6.7: "show as background" draws the map behind the scene; otherwise the clear colour stays transparent', async ({ page }) => {
    const results = await run(page, true);
    const behind = results.get('env-background')!;
    const plain = results.get('env-orientation')!;
    const detail = JSON.stringify({ behind: behind.corner, plain: plain.corner });
    expect(behind.corner[3], detail).toBe(255);
    expect(behind.corner[0]! + behind.corner[1]! + behind.corner[2]!, detail).toBeGreaterThan(30);
    expect(plain.corner[3], detail).toBe(0);
  });

  test('R6.7: a scene whose map is not decoded still draws, and says it is lit by its lights only', async ({ page }) => {
    const results = await run(page, true);
    const missing = results.get('env-not-loaded')!;
    expect(missing.coverage).toBeGreaterThan(0.05);
    expect(missing.skipped).toEqual(['the environment map is not loaded, so the scene is lit by its lights only']);
  });

  test('a base-colour texture on a primitive shows both halves of the image; without it, neither', async ({ page }) => {
    const results = await run(page);
    const textured = results.get('texture-box')!;
    const plain = results.get('texture-box-untextured')!;
    expect(textured.coverage).toBeGreaterThan(0.08);
    expect(plain.coverage).toBeCloseTo(textured.coverage, 3);
    expect(share(textured, 'green')).toBeGreaterThan(0.3);
    expect(share(textured, 'magenta')).toBeGreaterThan(0.3);
    expect(share(plain, 'green') + share(plain, 'magenta')).toBe(0);
  });

  /**
   * F3 tone mapping (R6's "bright maps clip" limit). Measured on SwiftShader; see the console line.
   * Without a curve the studio map clips most of a white sphere to flat white; every curve keeps
   * almost all of it below white, and two stops of exposure darken it.
   */
  test('F3: a tone-mapping curve rolls off the studio map instead of clipping a white sphere to flat white', async ({ page }) => {
    const results = await run(page, true);
    const none = results.get('tm-none')!;
    const curves = (['aces', 'agx', 'neutral', 'reinhard'] as const).map((o) => results.get(`tm-${o}`)!);
    const darker = results.get('tm-aces-minus2')!;
    const detail = JSON.stringify(Object.fromEntries([none, ...curves, darker].map((r) => [r.name, { clipped: +r.clipped.toFixed(3), meanLum: +r.meanLum.toFixed(3), centre: r.centre }])));
    console.log('TONE-MAPPING', detail);
    expect(none.coverage, detail).toBeGreaterThan(0.05);
    expect(none.clipped, detail).toBeGreaterThan(0.5);
    for (const curve of curves) {
      expect(curve.skipped, detail).toEqual([]);
      expect(curve.coverage, detail).toBeCloseTo(none.coverage, 3);
      expect(curve.clipped, `${curve.name} ${detail}`).toBeLessThan(0.1);
      expect(curve.meanLum, `${curve.name} ${detail}`).toBeGreaterThan(0.2);
    }
    expect(darker.meanLum, detail).toBeLessThan(results.get('tm-aces')!.meanLum * 0.8);
  });

  test('F3: the solid background colour is not tone mapped; the environment backdrop is', async ({ page }) => {
    const results = await run(page, true);
    const exact = results.get('emissive-exact')!;
    const mapped = results.get('tm-background-exact')!;
    const envNone = results.get('tm-env-background-none')!;
    const envAces = results.get('tm-env-background-aces')!;
    const detail = JSON.stringify({ exact: [exact.centre, exact.corner], mapped: [mapped.centre, mapped.corner], envNone: envNone.corner, envAces: envAces.corner });
    const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 2);
    expect(near(mapped.corner, [124, 124, 124, 255]), detail).toBe(true);
    expect(near(mapped.centre, exact.centre), `the box is tone mapped: ${detail}`).toBe(false);
    // Through Reinhard, exactly: c / (1 + c), encoded to sRGB once (not twice).
    const reinhard = results.get('tm-reinhard-exact')!;
    expect(near(reinhard.centre, [188, 113, 0, 255]), `Reinhard ${String(reinhard.centre)}`).toBe(true);
    expect(envAces.corner[3], detail).toBe(255);
    expect(near(envAces.corner, envNone.corner), `the backdrop is tone mapped: ${detail}`).toBe(false);
  });

  test('F2: the OpenEXR copy of the studio map lights the metallic crate like the .hdr', async ({ page }) => {
    const results = await run(page, true, true);
    const hdr = results.get('model-placed-metal-env')!;
    const exr = results.get('model-placed-metal-env-exr')!;
    const detail = JSON.stringify({ hdr: hdr.centre, exr: exr.centre, hdrBlue: hdr.counts.blue, exrBlue: exr.counts.blue });
    expect(exr.skipped, detail).toEqual([]);
    expect(exr.centre.every((v, i) => Math.abs(v - hdr.centre[i]!) <= 3), detail).toBe(true);
    expect(Math.abs(exr.counts.blue - hdr.counts.blue), detail).toBeLessThan(hdr.counts.blue * 0.02 + 5);
  });

  test('F4: the Draco and meshopt crates draw like the uncompressed one, through the app’s parser', async ({ page }) => {
    const results = await run(page, false, false, true);
    const plain = results.get('model-crate')!;
    for (const name of ['model-crate-draco', 'model-crate-meshopt']) {
      const r = results.get(name)!;
      const detail = JSON.stringify({ name, coverage: [plain.coverage, r.coverage], orange: [share(plain, 'orange'), share(r, 'orange')], blue: [share(plain, 'blue'), share(r, 'blue')], red: [share(plain, 'red'), share(r, 'red')] });
      expect(r.skipped, detail).toEqual([]);
      expect(Math.abs(r.coverage - plain.coverage), detail).toBeLessThan(plain.coverage * 0.03);
      // A texture at the wrong scale (BUG-51) turns the checker into a blur of one colour.
      for (const key of ['orange', 'blue', 'red'] as const) expect(Math.abs(share(r, key) - share(plain, key)), `${key} ${detail}`).toBeLessThan(0.03);
    }
  });
});

/**
 * R8.8 goldens: `animated-rig.glb` playing clip "Bend" on a real WebGPU device, through the
 * shipping runtime. Recorded on SwiftShader (the values below). The tolerance is 0.005 of the
 * frame: adjacent recorded frames differ by at least 0.014 (arm x) and 0.029 (flag y), so a pose
 * from the wrong frame cannot pass. Frame 0 → 30 swings the arm's top half left and lifts the flag.
 */
test.describe('R8.8: glTF animation goldens', () => {
  test('the arm bends and the flag rises at frames 0, 15 and 30; poses are independent of render order; no clip draws the rest pose', async ({ page }) => {
    await page.goto('/gpu-fixtures/scene3d-model.html');
    await page.waitForFunction(() => Boolean(window.__scene3dModel));
    const rig = readFileSync('tests/fixtures/models/animated-rig.glb').toString('base64');
    const list = await page.evaluate((b64) => window.__scene3dModel!.runAnimated(b64), rig);
    expect(list.filter((r) => !r.ok).map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
    const r = new Map(list.map((x) => [x.name, x]));
    const detail = JSON.stringify(list.map(({ name, armX, flagY, arm, flag, hash }) => ({ name, armX: armX.toFixed(4), flagY: flagY.toFixed(4), arm: arm.toFixed(4), flag: flag.toFixed(4), hash })));
    for (const x of list) expect(x.skipped, `${x.name} ${detail}`).toEqual([]);
    // Golden centroids (SwiftShader, 2026-12-03).
    const golden = { 'bend-0': [0.4672, 0.5975], 'bend-15': [0.4394, 0.5667], 'bend-30': [0.4253, 0.5375] } as const;
    for (const [name, [armX, flagY]] of Object.entries(golden)) {
      expect(Math.abs(r.get(name)!.armX - armX), `${name} arm ${detail}`).toBeLessThan(0.005);
      expect(Math.abs(r.get(name)!.flagY - flagY), `${name} flag ${detail}`).toBeLessThan(0.005);
    }
    // Pure function of the frame: the same frame from either side is the same picture, and the
    // loop's frame 60 (2 s) is frame 0.
    expect(r.get('bend-30-again')!.hash, detail).toBe(r.get('bend-30')!.hash);
    expect(r.get('bend-60')!.hash, detail).toBe(r.get('bend-0')!.hash);
    // A pre-R8.8 object (no clip) is the stored shape, which is Bend's first key.
    expect(r.get('no-clip')!.hash, detail).toBe(r.get('bend-0')!.hash);
    expect(r.get('bend-15')!.hash, detail).not.toBe(r.get('bend-0')!.hash);
  });
});
