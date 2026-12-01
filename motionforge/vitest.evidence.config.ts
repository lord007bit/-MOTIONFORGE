/**
 * Evidence harness config: the P9 shaping measurements.
 *
 * These are claims about the machine as much as about the code — glyph throughput, cache
 * behaviour, texture arithmetic — so they are not part of the correctness gate. Running
 * them in the same command as the unit suite would make `npm test` slower and would put
 * timing thresholds in front of every future change, which is how threshold assertions rot
 * into `skip`s.
 *
 *   npm run evidence:p9
 */
import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.js';

/**
 * `mergeConfig` concatenates arrays, so merging `include`/`exclude` into the base config
 * produced the base's unit-test globs plus the base's `tests/perf/**` exclusion — the harness
 * selected the wrong files (found and fixed in renovation R1). The globs are therefore
 * replaced after the merge instead of merged.
 */
const merged = mergeConfig(base, defineConfig({ test: { testTimeout: 120_000 } }));
merged.test = { ...merged.test, include: ['tests/evidence/**/*.test.ts'], exclude: ['node_modules/**'] };

export default merged;
