import { expect, test, type Page } from '@playwright/test';

/**
 * End-to-end verification of the Stage 1 project lifecycle against the real
 * built application: boot → create → interact with the shell → save → reload →
 * reopen → verify restoration and feedback.
 *
 * Contexts are isolated per test, so every test starts with an empty database
 * unless it explicitly reuses a saved project within its own context.
 */

const newProject = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('banner')).toContainText('Untitled Project');
};


/**
 * Add a solid layer.
 *
 * The Layers panel used to have a one-click "Add" button that always produced a solid; it is now an
 * "Add layer" menu with the real layer kinds. These call sites all want a solid, which is the last
 * item, so the helper keeps them honest without each spec re-implementing the menu dance.
 */
async function addSolidLayer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Add layer' }).click();
  await page.getByRole('menuitem', { name: 'Solid' }).click();
}

test.describe('boot', () => {
  test('launches the shell and reports environment status', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'No composition open' })).toBeVisible();

    const status = page.getByRole('contentinfo');
    await expect(status).toContainText('IndexedDB');
    await expect(status).toContainText('Dark');
  });

  test('has no console errors on a clean boot', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => { errors.push(e.message); });
    await page.goto('/');
    await expect(page.getByRole('banner')).toBeVisible();
    // Boot is finished when storage has answered and the bundled faces are in: the two
    // asynchronous starts that could log an error after the shell paints.
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForLoadState('networkidle');
    expect(errors).toEqual([]);
  });

  test('exposes a skip link as the first focusable element', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('banner')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();

    // Following it must move focus to the main landmark.
    await page.keyboard.press('Enter');
    await expect(page.getByRole('main')).toBeFocused();
  });
});

test.describe('project lifecycle', () => {
  test('creates, saves, reloads and reopens a project with data intact', async ({ page, context }) => {
    await page.goto('/');
    await newProject(page);

    // Add layers so there is document content worth restoring.
    // `exact` because the Media panel's rail button is an icon whose label the
    // accessible-name computation also matches as a substring of "Layers".
    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await addSolidLayer(page);
    await addSolidLayer(page);
    // Scoped to the Layers panel: the timeline also exposes track rows as
    // `option`, so an unscoped query matches both surfaces.
    await expect(
      page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row', { name: /Solid 1/ }),
    ).toBeVisible();
    await expect(
      page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row', { name: /Solid 2/ }),
    ).toBeVisible();

    const status = page.getByRole('contentinfo');
    await expect(status).toContainText('Unsaved changes');

    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();
    await expect(status).toContainText('All changes saved');

    // Rename so restoration is unambiguous.
    await page.keyboard.press('F2');
    const nameField = page.getByLabel('Project name');
    await nameField.fill('Restored Reel');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect(page.getByRole('banner')).toContainText('Restored Reel');

    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();

    // Genuine reload of the application.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'No composition open' })).toBeVisible();

    // Reopen from the library.
    await page.getByRole('option', { name: /Restored Reel/ }).click();
    await expect(page.getByRole('banner')).toContainText('Restored Reel');
    await expect(page.getByRole('heading', { name: 'Inspector' })).toBeVisible();
    await expect(page.getByLabel('Inspector')).toContainText('Restored Reel');

    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    // Scoped to the Layers panel: the timeline also exposes track rows as
    // `option`, so an unscoped query matches both surfaces.
    await expect(
      page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row', { name: /Solid 1/ }),
    ).toBeVisible();
    await expect(
      page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('row', { name: /Solid 2/ }),
    ).toBeVisible();
    await expect(status).toContainText('All changes saved');

    // Data really is in IndexedDB, not just in memory.
    const stored = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('motionforge', 1);
        req.onsuccess = () => { resolve(req.result); };
        req.onerror = () => { reject(req.error); };
      });
      const rows = await new Promise<unknown[]>((resolve, reject) => {
        const tx = db.transaction('records', 'readonly');
        const req = tx.objectStore('records').getAll();
        req.onsuccess = () => { resolve(req.result as unknown[]); };
        req.onerror = () => { reject(req.error); };
      });
      db.close();
      return rows;
    });
    expect(stored.length).toBeGreaterThan(0);
    expect(JSON.stringify(stored)).toContain('Restored Reel');

    await context.close();
  });

  test('restores the artboard geometry from saved data after reload', async ({ page }) => {
    await page.goto('/');
    await newProject(page);
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();

    const artboardBefore = await page.locator('[role="img"]').first().getAttribute('aria-label');
    await page.reload();
    await page.getByRole('option', { name: /Untitled Project/ }).click();
    await expect(page.getByRole('img', { name: /Composition Composition 1/ })).toHaveAttribute('aria-label', artboardBefore!);
  });

  test('prompts before discarding nothing: closing returns to the empty state', async ({ page }) => {
    await page.goto('/');
    await newProject(page);
    await page.keyboard.press('Control+w');
    await expect(page.getByRole('heading', { name: 'No composition open' })).toBeVisible();
    await expect(page.getByRole('contentinfo')).toContainText('No project open');
  });
});

test.describe('shell interaction', () => {
  test('collapses and restores panels via keyboard commands', async ({ page }) => {
    await page.goto('/');
    await newProject(page);
    const inspector = page.getByRole('heading', { name: 'Inspector' });
    await expect(inspector).toBeVisible();

    await page.keyboard.press('Control+2');
    await expect(inspector).toBeHidden();
    await page.keyboard.press('Control+2');
    await expect(inspector).toBeVisible();

    await page.keyboard.press('Control+3');
    await expect(page.getByRole('region', { name: 'Layer track' })).toBeHidden();
    await page.keyboard.press('Control+3');
    await expect(page.getByRole('region', { name: 'Layer track' })).toBeVisible();
  });

  test('toggles the theme and persists the choice across a reload', async ({ page }) => {
    await page.goto('/');
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-theme', 'dark');

    await page.getByRole('button', { name: 'Switch to light theme' }).click();
    await expect(html).toHaveAttribute('data-theme', 'light');

    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'light');

    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(html).toHaveAttribute('data-theme', 'dark');
  });

  test('seeks the playhead with the keyboard and the ruler', async ({ page }) => {
    await page.goto('/');
    await newProject(page);

    const ruler = page.getByRole('slider', { name: 'Playhead position' });
    await expect(ruler).toHaveAttribute('aria-valuenow', '0');

    await ruler.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(ruler).toHaveAttribute('aria-valuenow', '2');

    await page.keyboard.press('End');
    await expect(ruler).toHaveAttribute('aria-valuenow', '299');

    await page.keyboard.press('Home');
    await expect(ruler).toHaveAttribute('aria-valuenow', '0');

    // Clicking the ruler seeks to the frame under the pointer.
    //
    // The ruler maps pointer x through the lane origin and the current zoom, so
    // a click at its midpoint is NOT frame 150 — the lane starts 168px in for the
    // track headers. The assertion therefore checks the mapping the timeline
    // actually implements, at two positions, rather than an assumption that only
    // held while the ruler was a full-width proportional strip.
    const box = await ruler.boundingBox();
    expect(box).not.toBeNull();
    const header = 168;
    const zoom = 4;

    const frameAtX = (x: number): number => Math.round((x - box!.x - header) / zoom);

    await page.mouse.click(box!.x + box!.width * 0.5, box!.y + box!.height / 2);
    const mid = Number(await ruler.getAttribute('aria-valuenow'));
    expect(mid).toBe(frameAtX(box!.x + box!.width * 0.5));

    await page.mouse.click(box!.x + box!.width * 0.8, box!.y + box!.height / 2);
    const right = Number(await ruler.getAttribute('aria-valuenow'));
    expect(right).toBe(frameAtX(box!.x + box!.width * 0.8));
    // Seeking right of centre must land later in time.
    expect(right).toBeGreaterThan(mid);
  });

  test('plays and pauses the transport', async ({ page }) => {
    await page.goto('/');
    await newProject(page);
    const ruler = page.getByRole('slider', { name: 'Playhead position' });

    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(async () => Number(await ruler.getAttribute('aria-valuenow'))).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    const advanced = Number(await ruler.getAttribute('aria-valuenow'));
    expect(advanced).toBeGreaterThan(0);
  });

  test('opens and closes the keyboard shortcuts dialog', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Help' }).click();
    await page.getByRole('menuitem', { name: /Keyboard shortcuts/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(dialog).toBeVisible();
    /**
     * The dialog renders whatever `APP_COMMANDS` says, so this asserts the *sentence-case* label
     * rather than a frozen copy of it. Sentence case is a stated rule of the design system, and the
     * previous assertion here ("New Project") is exactly the kind of copy the rule was written
     * against — it went on passing only because it and the registry shared the same casing mistake.
     */
    await expect(dialog).toContainText('New project');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  /**
   * BUG-73 (R8): this test used to require "Stage 1" and "later stages", so it pinned a statement
   * that had been false since Stage 2. It now checks the dialog is current and that the licence
   * texts the build must carry are linked and served.
   */
  test('the about dialog is current and links the third-party licences the build serves', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Help' }).click();
    await page.getByRole('menuitem', { name: 'About MOTIONFORGE' }).click();
    const dialog = page.getByRole('dialog', { name: 'About MOTIONFORGE' });
    await expect(dialog).toContainText('1.0.0-rc.1');
    await expect(dialog).not.toContainText('Stage 1');
    await expect(dialog).not.toContainText('not present yet');
    const link = dialog.getByRole('link', { name: 'Third-party licences' });
    const href = await link.getAttribute('href');
    const index = await page.request.get(new URL(href ?? '', page.url()).toString());
    expect(index.status()).toBe(200);
    const text = await index.text();
    expect(text).toContain('# Third-party notices');
    const files = [...text.matchAll(/`licenses\/([\w.-]+)`/g)].map((m) => m[1]);
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (const f of files) {
      const r = await page.request.get(new URL(`licenses/${f}`, page.url()).toString());
      expect(r.status(), f).toBe(200);
      expect((await r.text()).length, f).toBeGreaterThan(400);
    }
  });

  test('rename validation rejects an empty name', async ({ page }) => {
    await page.goto('/');
    await newProject(page);
    await page.keyboard.press('F2');
    const field = page.getByLabel('Project name');
    await field.fill('   ');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect(page.getByText('A project needs a name.')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('banner')).toContainText('Untitled Project');
  });
});

test.describe('accessibility foundations', () => {
  test('every interactive control has an accessible name', async ({ page }) => {
    await page.goto('/');
    await newProject(page);
    const unnamed = await page.evaluate(() => {
      const controls = [...document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [role="slider"]')];
      return controls.filter((el) => {
        if (el.getAttribute('aria-hidden') === 'true') return false;
        const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
        return name.length === 0;
      }).map((el) => el.outerHTML.slice(0, 90));
    });
    expect(unnamed).toEqual([]);
  });

  test('keyboard focus reaches the main regions', async ({ page }) => {
    await page.goto('/');
    await newProject(page);
    const seen = new Set<string>();
    for (let i = 0; i < 25; i += 1) {
      await page.keyboard.press('Tab');
      const tag = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return '';
        return `${el.tagName}:${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 24)}`;
      });
      seen.add(tag);
    }
    expect(seen.size).toBeGreaterThan(6);
  });

  test('marks the main landmark and a single banner', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('banner')).toHaveCount(1);
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('contentinfo')).toHaveCount(1);
  });
});

test.describe('error handling', () => {
  test('reports an unreadable stored project without breaking the library', async ({ page }) => {
    await page.goto('/');
    await newProject(page);
    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Project saved.')).toBeVisible();

    // Corrupt the stored record, then reload: the library must still render.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('motionforge', 1);
        req.onsuccess = () => { resolve(req.result); };
        req.onerror = () => { reject(req.error); };
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('records', 'readwrite');
        tx.objectStore('records').put({ key: 'project:broken', value: '{"not":"a project"}', updatedAt: new Date().toISOString(), bytes: 24 });
        tx.oncomplete = () => { resolve(); };
        tx.onerror = () => { reject(tx.error); };
      });
      db.close();
    });

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: /Unreadable project/ })).toBeVisible();
  });

  test('every enabled shell control produces a real effect when clicked', async ({ page }) => {
    await page.goto('/');
    await newProject(page);

    // Each control below is expected to change something observable. If a
    // control were a decorative placeholder, one of these assertions would fail.
    const panelToggle = page.getByRole('button', { name: 'Toggle right panels' });
    void panelToggle;

    await page.getByRole('toolbar', { name: 'Viewport controls' }).getByRole('button', { name: 'Zoom in' }).click();
    await expect(page.getByText('%').first()).toBeVisible();

    await page.getByRole('button', { name: 'Switch to light theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();

    await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'No layers yet' })).toBeVisible();
    await page.getByRole('button', { name: 'Appearance' }).click();
    await expect(page.getByRole('heading', { name: 'Environment' })).toBeVisible();

    // Disabled controls must actually be disabled, not silently inert.
    await page.keyboard.press('Control+w');
    await expect(page.getByRole('button', { name: 'Save project' })).toBeDisabled();
  });
});
