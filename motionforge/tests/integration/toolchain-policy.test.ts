import {expect,it} from 'vitest';
import {readFileSync,readdirSync} from 'node:fs';
it('maintained gate tools cannot silently download an unpinned npx toolchain',()=>{
 const files=readdirSync('tools').filter(f=>/\.(mjs|py)$/.test(f));expect(files.length).toBeGreaterThan(10);
 const offenders=files.filter(f=>{
  const s=readFileSync(`tools/${f}`,'utf8');
  return /,\s*['"]npx['"]\s*,\s*\[/.test(s)||/\[\s*['"]npx['"]\s*,/.test(s);
 });
 expect(offenders).toEqual([]);
 const pkg=JSON.parse(readFileSync('package.json','utf8')) as {packageManager:string;scripts:Record<string,string>};
 expect(pkg.packageManager).toBe('pnpm@9.15.9');
 for(const command of Object.values(pkg.scripts))expect(command).not.toMatch(/\bnpx\b|\bnpm run\b/);
 for(const f of ['playwright.config.ts','playwright.gpu.config.ts'])expect(readFileSync(f,'utf8')).toContain('corepack pnpm exec vite');
});
