import { expect, test } from '@playwright/test';
test('H-10 capability: depth partitions recover hidden far geometry', async ({ page }) => {
  await page.goto('/gpu-fixtures/depth-partition.html');
  await page.waitForFunction(() => !!window.__depthPartition);
  const result = await page.evaluate(() => window.__depthPartition.run());
  console.log('DEPTH_PARTITIONS', JSON.stringify(result));
  expect(result.errors).toEqual([]);
  expect(result.devicesAdded).toBe(1);
  expect(result.snapshots.full).toEqual({ '255,0,0,255': 1024, '0,0,255,255': 3072 });
  expect(result.snapshots.far).toEqual({ '0,0,255,255': 4096 });
  expect(result.snapshots.near).toEqual({ '255,0,0,255': 1024, '0,0,0,0': 3072 });
  expect(result.snapshots.restored).toEqual(result.snapshots.full);
});
test('H-10 capability: one mesh is split per fragment, not by object centre', async ({ page }) => {
  await page.goto('/gpu-fixtures/depth-partition.html');
  await page.waitForFunction(() => !!window.__depthPartition);
  const result = await page.evaluate(() => window.__depthPartition.run(true));
  console.log('STRADDLING', JSON.stringify(result));
  expect(result.errors).toEqual([]);
  expect(result.snapshots.full).toEqual({ '255,0,0,255': 4096 });
  expect(result.snapshots.far).toEqual({ '255,0,0,255': 2048, '0,0,0,0': 2048 });
  expect(result.snapshots.near).toEqual({ '255,0,0,255': 2048, '0,0,0,0': 2048 });
});
test('H-10 capability: plane follows camera space, not a fixed world z', async ({ page }) => {
  await page.goto('/gpu-fixtures/depth-partition.html');
  await page.waitForFunction(() => !!window.__depthPartition);
  const result = await page.evaluate(() => window.__depthPartition.run(false, 10));
  expect(result.errors).toEqual([]);
  expect(result.snapshots.far).toEqual({ '0,0,255,255': 4096 });
  expect(result.snapshots.near).toEqual({ '255,0,0,255': 1024, '0,0,0,0': 3072 });
});
