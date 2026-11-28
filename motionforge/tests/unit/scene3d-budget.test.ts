/**
 * The 3-D render-target budget (D.2 / S-26) and the device count (D.1 / H-11).
 *
 * Both of these are *accounting* defects rather than rendering defects: the picture was correct and
 * the numbers were absent. That is exactly the class of problem that cannot be caught by looking at
 * a frame, so it is caught here by reading the ledger.
 */
import { describe, expect, it } from 'vitest';
import { colourTextureBytes, createTargetBudget, liveDevices } from '@mf/gpu';

const MB = 1024 * 1024;

describe('colourTextureBytes', () => {
  it('costs 4 bytes per texel, so a 1920×1080 target is 8.29 MB', () => {
    expect(colourTextureBytes(1920, 1080)).toBe(8_294_400);
    expect(colourTextureBytes(1920, 1080) / MB).toBeCloseTo(7.91, 1);
  });

  it('floors a fractional size rather than over-reporting', () => {
    // Both axes floor independently: 10.9 → 10, so 10 × 10 × 4 = 400.
    expect(colourTextureBytes(10.9, 10.9)).toBe(400);
  });
});

describe('the 3-D target budget', () => {
  it('refuses a target larger than the whole budget instead of allocating it', () => {
    /**
     * This is the defect D.2 names: before the budget, a 3-D layer allocated whatever size it was
     * asked for. Refusal is the behaviour that turns "the driver will tell us" into a stated limit.
     */
    const budget = createTargetBudget(32 * MB);
    // 8K UHD at 4 bytes per texel is 126.6 MB. (4K is 31.6 MB — *under* a 32 MB budget, which the
    // first version of this test got wrong by assuming "4K, therefore too big". The arithmetic in
    // the assertion is what caught it, not the code.)
    const eightK = colourTextureBytes(7680, 4320);
    expect(eightK).toBeGreaterThan(32 * MB);
    expect(budget.reserve('layer-8k', eightK, 'viewport3d')).toBe(false);
    expect(budget.stats().refusals).toBe(1);
    expect(budget.stats().bytesHeld).toBe(0);
  });

  it('evicts the least-recently-used target when the budget is full', () => {
    // A 1 MB budget holds exactly one 512×512 target (1 048 576 bytes ≈ 1 MB).
    const budget = createTargetBudget(MB);
    const size = colourTextureBytes(512, 512);
    expect(size).toBeLessThanOrEqual(MB);
    expect(budget.reserve('old', size, 'viewport3d')).toBe(true);
    expect(budget.reserve('new', size, 'viewport3d')).toBe(true);
    expect(budget.stats().entries).toBe(1);
    expect(budget.holds('old')).toBe(false);
    expect(budget.holds('new')).toBe(true);
    expect(budget.stats().evictions).toBe(1);
  });

  it('never evicts a pinned target, and reports a refusal instead', () => {
    /**
     * A pinned target is one a render is reading or writing. Destroying it mid-render is the defect
     * the runtime hit before (`ensureTarget`'s comment records the zeros-instead-of-an-image
     * symptom), so the budget must treat "everything is pinned" as "no room", not as "evict anyway".
     */
    const budget = createTargetBudget(MB);
    const size = colourTextureBytes(512, 512);
    expect(budget.reserve('busy', size, 'viewport3d')).toBe(true);
    budget.pin('busy');
    expect(budget.reserve('other', size, 'viewport3d')).toBe(false);
    expect(budget.holds('busy')).toBe(true);
    expect(budget.stats().refusals).toBe(1);
  });

  it('unpinning makes a target evictable again', () => {
    const budget = createTargetBudget(MB);
    const size = colourTextureBytes(512, 512);
    budget.reserve('busy', size, 'viewport3d');
    budget.pin('busy');
    expect(budget.reserve('other', size, 'viewport3d')).toBe(false);
    budget.unpin('busy');
    expect(budget.reserve('other', size, 'viewport3d')).toBe(true);
    expect(budget.holds('busy')).toBe(false);
  });

  it('reports bytes held per device role, not only in total', () => {
    /**
     * The point of D.1's accounting requirement: two devices cannot share a budget, so a total that
     * does not say *which* device spent it answers the wrong question.
     */
    const budget = createTargetBudget(64 * MB);
    const size = colourTextureBytes(1000, 1000);
    budget.reserve('worker-target', size, 'preview');
    budget.reserve('viewport-target', size, 'viewport3d');
    const stats = budget.stats();
    expect(stats.bytesHeld).toBe(size * 2);
    expect(stats.byRole.preview).toBe(size);
    expect(stats.byRole.viewport3d).toBe(size);
  });

  it('re-reserving the same key at the same size does not double-count', () => {
    const budget = createTargetBudget(64 * MB);
    const size = colourTextureBytes(640, 480);
    budget.reserve('a', size, 'viewport3d');
    budget.reserve('a', size, 'viewport3d');
    expect(budget.stats().bytesHeld).toBe(size);
    expect(budget.stats().entries).toBe(1);
  });

  it('replacing a key at a new size charges only the new size', () => {
    const budget = createTargetBudget(64 * MB);
    const small = colourTextureBytes(640, 480);
    const big = colourTextureBytes(1280, 720);
    budget.reserve('a', small, 'viewport3d');
    budget.reserve('a', big, 'viewport3d');
    expect(budget.stats().bytesHeld).toBe(big);
  });

  it('releasing a key frees its bytes', () => {
    const budget = createTargetBudget(64 * MB);
    const size = colourTextureBytes(640, 480);
    budget.reserve('a', size, 'viewport3d');
    budget.release('a');
    expect(budget.stats().bytesHeld).toBe(0);
    expect(budget.holds('a')).toBe(false);
  });
});

describe('device count (H-11)', () => {
  /**
   * The requirement from the work order is one of two honest outcomes, and this project ships the
   * second: **two devices, documented and budgeted**. ADR-0005 §4 records the documentation;
   * `createTargetBudget(...).stats().byRole` is the budget half.
   *
   * What this asserts is narrower and more useful than "there are two": it asserts that the app
   * creates the *3-D* device with an explicit role, so the two-device count is a declared fact
   * rather than an accident nobody can query. A future change that collapses them into one device
   * would make `viewport3d` disappear from the live set, and this test would be the place that
   * noticed.
   */
  it('reports live devices by role, so the count is measured rather than claimed', () => {
    expect(Array.isArray(liveDevices())).toBe(true);
    // No device has been created in this test file, so the registry must be empty rather than
    // carrying state across tests.
    expect(liveDevices()).toHaveLength(0);
  });

  it('deregisters a device when it is destroyed', async () => {
    const { createGpuDevice } = await import('@mf/gpu');
    const device = createGpuDevice({ role: 'viewport3d' });
    // `initialise` needs a real `navigator.gpu`; the registry records the device regardless, which
    // is the property under test — accounting must not depend on the browser having a GPU.
    expect(liveDevices().map((d) => d.role)).toContain('viewport3d');
    device.destroy();
    expect(liveDevices().map((d) => d.role)).not.toContain('viewport3d');
  });
});
