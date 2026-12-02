import { expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
const walk=(dir:string):string[]=>readdirSync(dir).flatMap(name=>{
 if(['node_modules','dist','gpu-fixtures'].includes(name)) return [];
 const path=join(dir,name);return statSync(path).isDirectory()?walk(path):/\.tsx?$/.test(path)?[path]:[];
});
it('all production source, including the app, respects GPU ownership and test-only renderer boundaries',()=>{
 const failures:string[]=[];
 for(const path of [...walk('apps/motionforge/src'),...walk('packages')]) {
  const file=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true);
  const inspect=(node:ts.Node):void=>{
   if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&['requestDevice','requestAdapter'].includes(node.expression.name.text)&&!path.startsWith('packages/platform/gpu/')) failures.push(`${path}: direct GPU acquisition`);
   if(path.startsWith('apps/motionforge/src/')&&ts.isStringLiteral(node)&&/^@mf\/render-(ref|soft)(\/|$)/.test(node.text)) failures.push(`${path}: test renderer import`);
   // One narrow exception (F4, ADR-0024): `?url` imports of the Draco decoder's files in `platform/draco.ts`
   // yield URL strings for a fetch; no three module is loaded or run, so GPU ownership is unaffected.
   const assetUrl=path.endsWith('/platform/draco.ts')&&/^three\/examples\/jsm\/libs\/draco\/gltf\/[\w.]+\?url$/.test(ts.isStringLiteral(node)?node.text:'');
   if(path.startsWith('apps/motionforge/src/')&&ts.isStringLiteral(node)&&/^three(\/|$)/.test(node.text)&&!path.endsWith('/threeRenderer.ts')&&!assetUrl) failures.push(`${path}: three import outside bridge`);
   ts.forEachChild(node,inspect);
  };inspect(file);
 }
 expect(failures).toEqual([]);
});
