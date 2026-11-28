/**
 * Every foreground/background token pair must clear WCAG AA for its size.
 *
 * ## The defect this prevents
 *
 * Measured on 2026-11-01: **25 text styles failed AA in dark theme** (worst 3.57:1) and **10 in
 * light** (worst 3.69:1). The offender was a single token — `--mf-text-tertiary`, used for every
 * right-dock section heading, every 10 px hint and the "Import a project file…" affordance.
 *
 * A contrast audit run by hand finds that once. A palette change reintroduces it silently, because
 * nothing in the build knows the numbers. So the numbers live here.
 *
 * ## Why this computes rather than reads a fixture
 *
 * The tokens are parsed out of `tokens.css` at test time. A hard-coded table of hex values would
 * pass forever after someone changed the CSS, which is the failure mode of every contrast test
 * that stores its own expectations.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const CSS = readFileSync(resolve('apps/motionforge/src/styles/tokens.css'), 'utf8');

/** WCAG relative luminance. */
function luminance(hex: string): number {
  const value = hex.replace('#', '');
  const channel = (offset: number): number => {
    const srgb = parseInt(value.slice(offset, offset + 2), 16) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/** WCAG contrast ratio, always >= 1. */
function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Pull the custom properties out of one theme block.
 *
 * The file declares `:root` (dark) and then a light override. Splitting on the light selector is
 * enough for a two-theme file and avoids adding a CSS parser for four tokens.
 */
function tokensFor(theme: 'dark' | 'light'): Map<string, string> {
  const lightStart = CSS.indexOf(`[data-theme='light']`);
  const block = theme === 'dark' ? CSS.slice(0, lightStart) : CSS.slice(lightStart);
  const found = new Map<string, string>();
  const pattern = /--mf-([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block)) !== null) {
    found.set(`--mf-${match[1]!}`, match[2]!);
  }
  return found;
}

/**
 * Every surface a foreground token can legitimately land on.
 *
 * `--mf-viewport-surround` is in this list because of a real miss: the light-theme
 * `--mf-warning-text` was checked against the six panel surfaces, passed, and then failed in the
 * rendered interface at **4.28:1** because the "layers not drawn" notice sits beside the canvas, on
 * the surround. A token-pair test that only knows about panels cannot see that, so the surround is
 * now a surface like any other.
 */
const SURFACES = [
  '--mf-surface-0',
  '--mf-surface-1',
  '--mf-surface-2',
  '--mf-surface-3',
  '--mf-surface-4',
  '--mf-surface-sunken',
  '--mf-viewport-surround',
];

/** Text tokens and the AA floor that applies to them. */
const FOREOROUNDS: { token: string; floor: number; why: string }[] = [
  { token: '--mf-text-primary', floor: 4.5, why: 'body and heading text' },
  { token: '--mf-text-secondary', floor: 4.5, why: 'labels and secondary copy' },
  {
    token: '--mf-text-tertiary',
    floor: 4.5,
    why: 'hints, section headings and timestamps — the text that failed the 2026-11-01 audit',
  },
];

describe.each(['dark', 'light'] as const)('%s theme token contrast', (theme) => {
  const tokens = tokensFor(theme);

  it('declares every token this test needs', () => {
    /**
     * A missing token means the parser stopped finding things, not that contrast is fine. Without
     * this check a rename would turn the whole suite into a no-op that reports success.
     */
    expect(tokens.size, `${theme} theme: parsed ${String(tokens.size)} tokens`).toBeGreaterThan(5);
    for (const surface of SURFACES) {
      expect(tokens.has(surface), `${theme}: missing ${surface}`).toBe(true);
    }
    for (const { token } of FOREOROUNDS) {
      expect(tokens.has(token), `${theme}: missing ${token}`).toBe(true);
    }
  });

  it.each(FOREOROUNDS)('$token clears AA against every surface ($why)', ({ token, floor }) => {
    const foreground = tokens.get(token)!;
    const failures: string[] = [];
    for (const surface of SURFACES) {
      const background = tokens.get(surface)!;
      const value = ratio(foreground, background);
      if (value < floor) {
        failures.push(`${token} (${foreground}) on ${surface} (${background}) = ${value.toFixed(2)}:1, need ${String(floor)}:1`);
      }
    }
    expect(failures, failures.join('\n')).toEqual([]);
  });

  it('reports the worst pair, so a regression has a number attached', () => {
    /**
     * Not an assertion about a specific value — a *measurement* that appears in the failure output
     * when a sibling test breaks. The measured worst pairs on 2026-11-02 are dark 5.46:1 and
     * light 4.91:1, both on `--mf-surface-4`.
     */
    const worst = FOREOROUNDS.flatMap(({ token }) =>
      SURFACES.map((surface) => ({
        pair: `${token} on ${surface}`,
        value: ratio(tokens.get(token)!, tokens.get(surface)!),
      })),
    ).sort((a, b) => a.value - b.value)[0]!;
    expect(worst.value).toBeGreaterThanOrEqual(4.5);
    expect(worst.pair.length).toBeGreaterThan(0);
  });
});

describe('the tokens this suite depends on have not moved', () => {
  it('finds a light-theme override block', () => {
    expect(CSS).toContain(`[data-theme='light']`);
  });

  it('the dark and light tertiary values differ', () => {
    /**
     * A copy-paste that left both themes on one value would pass every ratio test above and be
     * wrong in the theme nobody re-checked. This catches that specific mistake.
     */
    expect(tokensFor('dark').get('--mf-text-tertiary')).not.toBe(tokensFor('light').get('--mf-text-tertiary'));
  });
});
