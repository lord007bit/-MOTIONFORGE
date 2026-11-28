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

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ['tests/evidence/**/*.test.ts'],
      exclude: ['node_modules/**'],
      testTimeout: 120_000,
    },
  }),
);
