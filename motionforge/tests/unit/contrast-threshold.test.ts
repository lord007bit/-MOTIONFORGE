import { expect, it } from 'vitest';
import { minimumTextContrast } from '../contrast-threshold.js';
it('normal text below 24 CSS px is not large text',()=>{expect(minimumTextContrast(20,400)).toBe(4.5);expect(minimumTextContrast(24,400)).toBe(3);});
it('bold text below 14 points is not large text',()=>{expect(minimumTextContrast(16,700)).toBe(4.5);expect(minimumTextContrast(14*96/72,700)).toBe(3);});
import { readFileSync } from 'node:fs';
it('browser audit uses the same CSS-pixel threshold expression',()=>{
 const audit=readFileSync('tests/e2e/contrast.spec.ts','utf8');
 expect(audit).toContain('fontSize >= 24 || (fontSize >= 14 * 96 / 72 &&');
});
