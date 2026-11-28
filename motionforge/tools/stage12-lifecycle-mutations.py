from pathlib import Path
import subprocess,json
root=Path(__file__).resolve().parents[1];ev=root/'docs/evidence/stage12';results=[]
def run(name,changes,command):
 originals={f:(root/f).read_bytes() for f in changes}
 try:
  for f,text in changes.items():(root/f).write_text(text)
  with (ev/(name+'.log')).open('w') as log:r=subprocess.run(command,cwd=root,stdout=log,stderr=subprocess.STDOUT)
  results.append({'mutation':name,'exit_code':r.returncode,'killed':r.returncode!=0})
 finally:
  for f,data in originals.items():(root/f).write_bytes(data)
files=['packages/platform/gpu/src/device.ts','apps/motionforge/src/renderer/RendererClient.ts','apps/motionforge/src/platform/capabilities.ts','apps/motionforge/src/renderer/usePreviewLoop.ts']
run('mutation-unit-baseline-reversion',{f:subprocess.check_output(['git','show','stage12-entry-correction3:'+f],cwd=root,text=True) for f in files},['corepack','pnpm','exec','vitest','run','tests/unit/gpu-device-lifecycle.test.ts','tests/unit/renderer-client-lifecycle.test.ts','tests/unit/webgpu-release-policy.test.ts','tests/unit/preview-capability-gate.test.ts'])
f='apps/motionforge/src/features/workspace/Viewport.tsx'
run('mutation-publish-unavailable-client',{f:(root/f).read_text().replace('reportRenderer.current?.(rendererReady ? client : null);','reportRenderer.current?.(client);')},['npm','run','test:e2e','--','gpu-unavailable.spec.ts'])
f='apps/motionforge/src/features/workspace/ExportPanel.tsx'
run('mutation-enable-export-without-renderer',{f:(root/f).read_text().replace('disabled={!props.rendererReady}','disabled={false}')},['npm','run','test:e2e','--','gpu-unavailable.spec.ts'])
(ev/'mutation-summary.json').write_text(json.dumps(results,indent=2)+'\n');print(json.dumps(results,indent=2))
assert all(r['killed'] for r in results)
