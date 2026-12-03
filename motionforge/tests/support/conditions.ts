/**
 * Condition waits for end-to-end tests (R8.5, plan §10.3: "condition waits instead of timers").
 *
 * A fixed sleep is either too short on a loaded CI runner (a flake) or longer than it needs to be
 * everywhere else. Each helper here waits for the thing the test actually depends on.
 *
 * `observeFor` is the one timed wait, and it is for the cases where elapsed time **is** the
 * measurement: "nothing renders while idle for three seconds", "no more downloads arrive", or
 * pacing a screen recording a person will watch. It takes a reason, so every timed wait in the
 * suite says why it is one. `tools/check-test-timers.mjs` fails the build on a bare
 * `waitForTimeout` anywhere under `tests/` except this file.
 */
import { expect, type Page } from '@playwright/test';

/**
 * Wait until every finite CSS transition and animation on the page has finished, then two frames.
 * The theme switch, the hover fades and panel reveals are transitions, so a screenshot or a
 * contrast scan taken after this sees final colours, never a frame of a fade. Infinite animations
 * (a spinner) are excluded: they never finish and are not what a measurement waits for.
 */
export async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (let round = 0; round < 5; round += 1) {
      const running = document.getAnimations().filter((a) => {
        const iterations = a.effect?.getTiming().iterations ?? 1;
        return a.playState === 'running' && Number.isFinite(iterations);
      });
      if (running.length === 0) break;
      await Promise.all(running.map((a) => a.finished.catch(() => undefined)));
    }
    await new Promise<void>((r) => { requestAnimationFrame(() => { requestAnimationFrame(() => { r(); }); }); });
  });
}

/**
 * Run `action` and wait until the editor holds a different document. `window.__mfDocument` is
 * republished on every render with the current document object, and documents are immutable, so a
 * new identity is exactly "the edit landed". Use it for gestures whose only visible result is the
 * document (a wire drawn between ports, an undo).
 */
export async function editsDocument(page: Page, action: () => Promise<void>, what = 'the action'): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __mfDocument?: unknown; __mfBeforeEdit?: unknown };
    w.__mfBeforeEdit = w.__mfDocument;
  });
  await action();
  await expect
    .poll(() => page.evaluate(() => {
      const w = window as unknown as { __mfDocument?: unknown; __mfBeforeEdit?: unknown };
      return w.__mfDocument !== w.__mfBeforeEdit;
    }), { message: `${what} changed the document` })
    .toBe(true);
}

/** Press a history chord on the document body and wait until the undo (or redo) is applied. */
export async function historyKey(page: Page, chord: 'Control+z' | 'Control+Shift+z'): Promise<void> {
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await editsDocument(page, () => page.keyboard.press(chord), chord);
}

/**
 * A deliberate timed observation. Use only when the elapsed time is what is being tested (an idle
 * period, an absence) or when pacing a recording for people; never to wait for something to happen.
 */
export async function observeFor(page: Page, ms: number, reason: string): Promise<void> {
  if (reason.trim().length < 8) throw new Error('observeFor needs a reason');
  await page.waitForTimeout(ms);
}
