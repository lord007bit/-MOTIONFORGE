from pathlib import Path
import subprocess,json,re
root=Path(__file__).resolve().parents[1];out=root/'docs/evidence/stage12/continuation'
cases=[('numeric-key-edit','apps/motionforge/src/features/graph/KeyframeControls.tsx',"onCommit={value => onCommand('Edit key value', doc => animCommands.editKeyValue(doc, current.track.layerId, current.track.property, current.key.frame, value))}","onCommit={() => undefined}",['playwright','test','--config','playwright.config.ts','stage12-key-properties.spec.ts']),('tangent-translation','apps/motionforge/src/commands/animCommands.ts','frame: k.inHandle.frame + delta','frame: k.inHandle.frame',['vitest','run','tests/unit/anim-commands.test.ts'])]
cases.append(('curve-contrast','apps/motionforge/src/styles/tokens.css','#176f7a','#5fc9d6',['playwright','test','--config','playwright.config.ts','stage12-nontext-contrast.spec.ts']))
cases.append(('port-contrast','apps/motionforge/src/styles/tokens.css','#32638e','#6fa8dc',['playwright','test','--config','playwright.config.ts','stage12-nontext-contrast.spec.ts','-g','connection ports']))
cases.append(('short-window','apps/motionforge/src/features/workspace/Workspace.module.css','@media (max-height: 600px)','@media (max-height: 1px)',['playwright','test','--config','playwright.config.ts','stage12-reflow.spec.ts']))
cases.append(('wire-contrast','apps/motionforge/src/features/graph/NodeGraph.module.css','stroke: var(--mf-port-image);','stroke: #6fa8dc;',['playwright','test','--config','playwright.config.ts','stage12-nontext-contrast.spec.ts','-g','wires remain']))
cases.append(('seam-contrast','apps/motionforge/src/features/workspace/Splitter.module.css','background: var(--mf-resize-seam);','background: var(--mf-border-subtle);',['playwright','test','--config','playwright.config.ts','stage12-nontext-contrast.spec.ts','-g','resize seams']))
cases.append(('menu-focus','packages/authoring/ui/src/components/Menu.tsx','if (open) document.getElementById','if (false) document.getElementById',['playwright','test','--config','playwright.config.ts','stage12-menu-accessibility.spec.ts','-g','menus focus']))
cases.append(('menu-position','packages/authoring/ui/src/components/Menu.tsx','Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))','anchor.left',['playwright','test','--config','playwright.config.ts','stage12-menu-accessibility.spec.ts','-g','short-window menus']))
cases.append(('menu-shortcut-contrast','packages/authoring/ui/src/ui.css',".mf-menu-item[data-active='true'] .mf-menu-shortcut { color: var(--mf-accent-contrast); opacity: 1; }",".mf-menu-item[data-active='true'] .mf-menu-shortcut { color: var(--mf-accent-contrast); opacity: 0.85; }",['playwright','test','--config','playwright.config.ts','stage12-menu-accessibility.spec.ts','-g','open menus']))
results=[]
for name,file,old,new,args in cases:
 p=root/file;s=p.read_text();assert old in s
 try:
  p.write_text(s.replace(old,new,1))
  with (out/f'mutation-{name}.log').open('w') as log:r=subprocess.run(['corepack','pnpm','exec',*args],cwd=root,stdout=log,stderr=subprocess.STDOUT,timeout=120)
  text=re.sub(r'\x1b\[[0-9;]*m','',(out/f'mutation-{name}.log').read_text())
  killed=r.returncode!=0 and ('AssertionError' in text or 'Error: expect(' in text or (('Expected string:' in text and 'Received string:' in text) or ('Expected:' in text and 'Received:' in text)))
  results.append({'id':name,'exit_code':r.returncode,'killed':killed})
 finally:p.write_text(s)
(out/'mutation-results.json').write_text(json.dumps(results,indent=2)+'\n');print(results);assert all(r['killed'] for r in results)
