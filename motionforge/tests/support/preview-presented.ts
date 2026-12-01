/**
 * Wait until the preview canvas *shows* the frame its `data-rendered-frame` attribute names.
 *
 * The render worker posts `rendered` (which sets the attribute) right after it submits the frame's
 * GPU work, before the compositor presents the worker's canvas to the page. A read in that gap
 * returns the previous presented frame — seen in R4 as J2's colour check reading frame 8's colour
 * at frame 10, about one run in three once BUG-31 made each step cheaper and the test faster.
 *
 * Call it **after** waiting for the attribute: that proves the target frame was drawn, so this
 * cannot compare a stale frame with itself (the trap `audio-layer.spec.ts` describes). It then
 * waits two animation frames and reads until two consecutive reads agree.
 */
import type { Page } from '@playwright/test';

export async function waitForPresented(page: Page, read: () => Promise<string>): Promise<void> {
  const twoFrames = () => page.evaluate(() => new Promise<void>((r) => { requestAnimationFrame(() => { requestAnimationFrame(() => { r(); }); }); }));
  await twoFrames();
  let last = await read();
  for (let i = 0; i < 20; i += 1) {
    await twoFrames();
    const now = await read();
    if (now === last) return;
    last = now;
  }
}
