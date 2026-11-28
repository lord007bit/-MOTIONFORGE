"""Opt-in fault injection: restore every file in finally; no mutations ship."""
from pathlib import Path
import subprocess,json
root=Path(__file__).resolve().parents[1];e=root/'docs/evidence/stage12/finalization';results=[]
def baseline(p):return subprocess.check_output(['git','show','stage12-progress-1:'+p],cwd=root,text=True)
def run(name,mutants,command):
 original={p:(root/p).read_bytes() for p in mutants}
 try:
  for p,s in mutants.items():(root/p).write_text(s)
  with (e/(name+'.log')).open('w') as log:r=subprocess.run(command,cwd=root,stdout=log,stderr=subprocess.STDOUT)
  results.append({'name':name,'exit_code':r.returncode,'killed':r.returncode!=0})
 finally:
  for p,s in original.items():(root/p).write_bytes(s)
f='apps/motionforge/src/platform/scene3d-runtime.ts'
run('mutation-3d-lifecycle',{f:baseline(f)},['corepack','pnpm','exec','vitest','run','tests/unit/scene3d-concurrency.test.ts','tests/unit/scene3d-init-dispose.test.ts'])
f='apps/motionforge/src/features/graph/NodeGraphEditor.tsx'
run('mutation-keyboard-trap',{f:baseline(f)},['npm','run','test:e2e','--','stage12-keyboard.spec.ts'])
files=['apps/motionforge/src/features/timeline/Timeline.module.css','apps/motionforge/src/features/workspace/Viewport.module.css','apps/motionforge/src/features/workspace/Panels.module.css','apps/motionforge/src/features/graph/NodeGraph.module.css']
changes={p:baseline(p) for p in files};p='apps/motionforge/src/features/workspace/LayersPanel.tsx';changes[p]=(root/p).read_text().replace('role="row"','role="option"')
run('mutation-accessibility',changes,['npm','run','test:e2e','--','stage12-accessibility.spec.ts'])
(e/'mutation-summary.json').write_text(json.dumps(results,indent=2)+'\n');print(results);assert all(r['killed'] for r in results)
