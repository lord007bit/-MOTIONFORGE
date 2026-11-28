"""Targeted real mutants; restore exact source even when a test fails."""
from pathlib import Path
import subprocess,json,re
root=Path(__file__).resolve().parents[1]; evidence=root/'docs/evidence/stage12/finalization'
cases=[('retention-cap','apps/motionforge/src/app/export-artifacts.ts','if (file.bytes.byteLength > limit - total)','if (false)', ['vitest','run','tests/unit/export-artifacts.test.ts']),('delivery-failure','packages/engine/export/src/render-queue.ts','catch (cause) { throw new FileDeliveryError(cause instanceof Error ? cause.message : String(cause)); }','catch (cause) { void cause; }',['vitest','run','tests/unit/export-jobs.test.ts']),('light-warning','packages/ui/src/tokens.css','#895b08','#a8720f',['playwright','test','--config','playwright.config.ts','stage12-accessibility.spec.ts'])]
results=[]
for name,relative,old,new,args in cases:
 p=root/relative
 if not p.exists() and name=='light-warning':
  candidates=list(root.glob('**/tokens.css'));p=next(x for x in candidates if 'node_modules' not in str(x) and old in x.read_text())
 original=p.read_text();assert old in original,(name,p)
 try:
  p.write_text(original.replace(old,new,1))
  with (evidence/f'mutation-{name}.log').open('w') as log:
   r=subprocess.run(['corepack','pnpm','exec',*args],cwd=root,stdout=log,stderr=subprocess.STDOUT,timeout=200)
  text=re.sub(r'\x1b\[[0-9;]*m','',(evidence/f'mutation-{name}.log').read_text());killed=r.returncode!=0 and ('AssertionError' in text or 'Error: expect(' in text)
  results.append(dict(id=name,exit_code=r.returncode,killed=killed))
 finally:p.write_text(original)
(evidence/'export-warning-mutations.json').write_text(json.dumps(results,indent=2)+'\n')
print(results);assert all(r['killed'] for r in results)
