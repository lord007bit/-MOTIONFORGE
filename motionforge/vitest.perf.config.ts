/**
 * Separate config for the performance harness.
 *
 * Kept apart from `vitest.config.ts` because the correctness suite must stay
 * fast enough to run on every change. These measurements take minutes and
 * measure the machine as much as the code, so they run on demand.
 */
import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.js';

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ['tests/perf/**/*.test.ts'],
      exclude: ['node_modules/**'],
      testTimeout: 600_000,
    },
  }),
);
