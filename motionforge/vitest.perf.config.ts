/**
 * Separate config for the performance harness.
 *
 * Kept apart from `vitest.config.ts` because the correctness suite must stay
 * fast enough to run on every change. These measurements take minutes and
 * measure the machine as much as the code, so they run on demand.
 */
import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.js';

/**
 * `mergeConfig` concatenates arrays, so merging `include`/`exclude` into the base config
 * produced the base's unit-test globs plus the base's `tests/perf/**` exclusion — the harness
 * selected the wrong files (found and fixed in renovation R1). The globs are therefore
 * replaced after the merge instead of merged.
 */
const merged = mergeConfig(base, defineConfig({ test: { testTimeout: 600_000 } }));
merged.test = { ...merged.test, include: ['tests/perf/**/*.test.ts'], exclude: ['node_modules/**'] };

export default merged;
