/**
 * Where a test may write evidence (screenshots, measured JSON).
 *
 * Renovation R1.3 / TEST-01: tests never write into tracked paths by default. Specs that
 * historically wrote straight into `docs/evidence/**` now ask this helper for the path:
 *
 *  - by default the file goes to `test-results/evidence/<same relative path>` (ignored by git),
 *    so a full run leaves `git status` clean;
 *  - with `MF_CAPTURE_EVIDENCE=1` the original `docs/evidence/**` path is returned, which is how a
 *    stage deliberately refreshes its recorded evidence.
 *
 * The parent directory is created either way, because `writeFileSync` does not create it.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const EVIDENCE_ROOT = 'docs/evidence/';

export const CAPTURE_EVIDENCE = process.env['MF_CAPTURE_EVIDENCE'] === '1';

export function evidencePath(trackedPath: string): string {
  if (!trackedPath.startsWith(EVIDENCE_ROOT)) {
    throw new Error(`evidencePath: expected a path under ${EVIDENCE_ROOT}, got ${trackedPath}`);
  }
  const target = CAPTURE_EVIDENCE
    ? trackedPath
    : join('test-results', 'evidence', trackedPath.slice(EVIDENCE_ROOT.length));
  mkdirSync(dirname(target), { recursive: true });
  return target;
}
