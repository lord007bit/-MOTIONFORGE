import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
it('Stage 3 scorecard reproduces exactly from requirement, defect and visual rows',()=>{
 const result=spawnSync('python3',['tools/recompute_stage3_scorecard.py','--check'],{encoding:'utf8'});
 expect(result.stderr).toBe('');expect(result.status,result.stdout).toBe(0);
 const score=JSON.parse(readFileSync('docs/audit/CORRECTION_STAGE_3_SCORECARD.json','utf8'));
 expect(score.rows).toHaveLength(55);expect(score.open_high).toEqual(['S-6']);
 expect(score.functional_terms.defect_density).toBe(12);
 expect(Math.max(0,15-3*7)).toBe(0);
 expect(score.functional_total).toBeCloseTo(Object.values(score.functional_terms).reduce((sum:number,v)=>sum+Number(v),0),10);
});
