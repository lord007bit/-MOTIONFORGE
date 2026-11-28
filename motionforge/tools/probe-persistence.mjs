/**
 * Evidence for the persistence defect fixed in Stage 8.
 *
 * A project containing a particle layer used to reload as *"Unreadable — the stored data is
 * damaged"*, because the loader's layer-kind whitelist never learned the `particle` kind.
 * Everything that only *wrote* documents passed; the fault was on the load path.
 *
 * This probe takes the real authoring route — create, add a particle layer, save, reload,
 * reopen — and reports what the library shows. It writes `docs/evidence/stage8/persistence.txt`
 * and screenshots the reopened project.
 */
import { chromium } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';

const BASE = process.env.MF_URL ?? 'http://127.0.0.1:4173';
const OUT = 'docs/evidence/stage8';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(BASE);
await page.getByRole('button', { name: 'Create a project' }).first().click();
await page.locator('canvas[data-render-status]').waitFor();
await page.waitForFunction(() => document.querySelector('canvas[data-render-status]')?.getAttribute('data-render-status') === 'ready');
await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
await page.getByTestId('create-particle-layer').click();

const emitterBefore = await page.evaluate(() =>
  JSON.stringify(window.__mfDocument?.compositions?.[0]?.layers?.[0]?.particle ?? null),
);

await page.getByRole('button', { name: 'Save project' }).click();
await page.getByText('Project saved.').waitFor();
await page.keyboard.press('F2');
await page.getByLabel('Project name').fill('Particle Durable');
await page.getByRole('button', { name: 'Rename', exact: true }).click();
await page.getByRole('button', { name: 'Save project' }).click();
await page.getByText('Project saved.').waitFor();

await page.reload();
await page.getByRole('heading', { name: 'No composition open' }).waitFor();
/**
 * Wait for the library to populate before reading it. Reading immediately after the "No
 * composition open" heading appears caught an empty list on the second run of this probe and
 * reported "library after reload: []" for a project that was there a moment later.
 */
await page.getByRole('option', { name: /Particle Durable/ }).first().waitFor({ timeout: 10_000 });
const options = await page.getByRole('option').allInnerTexts();
await page.screenshot({ path: `${OUT}/persistence-library.png` });
await page.getByRole('option', { name: /Particle Durable/ }).first().click();
await page.getByRole('button', { name: 'Layers panel', exact: true }).click();
await page.locator('section[aria-labelledby="layers-panel-title"]').getByRole('option').first().click();
await page.waitForTimeout(800);
const emitterAfter = await page.evaluate(() =>
  JSON.stringify(window.__mfDocument?.compositions?.[0]?.layers?.[0]?.particle ?? null),
);
await page.screenshot({ path: `${OUT}/persistence-reopened.png` });

/**
 * Compared structurally, not as text: the loader rebuilds objects and property *order* differs
 * between the authored value and the reloaded one. Order is not part of the value, and
 * comparing strings here would report a defect that does not exist — which is exactly what the
 * first version of this probe did.
 */
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};
const identical = emitterBefore !== 'null' && canonical(JSON.parse(emitterBefore)) === canonical(JSON.parse(emitterAfter));
const lines = [
  'Stage 8 — particle project persistence',
  `URL: ${BASE}`,
  '',
  `library after reload: ${JSON.stringify(options)}`,
  `emitter identical after save -> reload -> reopen: ${String(identical)}`,
  `unreadable banner present: ${String(options.some((o) => /Unreadable/i.test(o)))}`,
  `console errors: ${String(errors.length)}`,
  ...errors.map((e) => `  ${e}`),
  '',
  'emitter (before):',
  emitterBefore ?? '',
  'emitter (after):',
  emitterAfter ?? '',
];
writeFileSync(`${OUT}/persistence.txt`, lines.join('\n') + '\n');
console.log(lines.join('\n'));
await browser.close();
