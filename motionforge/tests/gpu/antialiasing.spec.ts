import {test,expect} from '@playwright/test';
for(const kind of ['solid','ellipse','polygon','path'] as const) test(`production ${kind} has intermediate coverage and matches independent reference exactly`,async({page})=>{
 await page.goto('/gpu-fixtures/antialiasing.html');await page.waitForFunction(()=>!!window.__antialiasing);
 const result=await page.evaluate(k=>window.__antialiasing.run(k),kind);console.log('AA_PRODUCTION',kind,JSON.stringify(result));
 expect(Object.keys(result.counts).length).toBeGreaterThan(2);expect(result.maxDelta).toBe(0);expect(result.differingPixels).toBe(0);
});
