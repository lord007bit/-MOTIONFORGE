import {expect,it} from 'vitest';
import {readFileSync,existsSync} from 'node:fs';
it('stage report content has one canonical directory and working legacy forwards',()=>{
 const index=JSON.parse(readFileSync('docs/stage-reports/REPORT_INDEX.json','utf8')) as {reports:{stage:number;path:string;legacy?:string}[]};
 expect(new Set(index.reports.map(r=>r.stage)).size).toBe(11);
 for(const r of index.reports){expect(r.path.startsWith('docs/stage-reports/')).toBe(true);expect(existsSync(r.path)).toBe(true);expect(readFileSync(r.path,'utf8').length).toBeGreaterThan(500);
  if(r.legacy){const forward=readFileSync(r.legacy,'utf8');expect(forward).toContain('Historical report moved');expect(forward).toContain(r.path.replace('docs/',''));expect(forward.split('\n').length).toBeLessThan(12);}
 }
});
it('active documentation uses Stage numbering and explicitly distinguishes legacy waves',()=>{
 const guide=readFileSync('docs/stage-reports/NUMBERING.md','utf8');expect(guide).toContain('Stage 13');expect(guide).toContain('Wave 0');expect(guide).toContain('not a one-to-one');expect(guide).toContain('unmapped');expect(guide).toContain('| 3 | Animation, timeline, curves and coordination |');expect(guide).toContain('| 5 | Projects, portability and recovery |');expect(readFileSync('README.md','utf8')).toContain('docs/stage-reports/NUMBERING.md');
});
