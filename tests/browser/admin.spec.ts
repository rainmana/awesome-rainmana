import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { adminConfig, adminFixture } from '../admin-fixtures.ts';

let fixture:Awaited<ReturnType<typeof adminFixture>>;
test.beforeEach(async()=>{fixture=await adminFixture();});
test.afterEach(async()=>{await fixture.runtime.dispose();});
async function gateway(page:Page,credential:string|null=fixture.token){
  // A test-only Access gateway: real signatures are verified by the unmodified built Worker.
  // No fixture identity, signing key or gateway exists in the production bundle.
  await page.route(adminConfig.origin+'/**',async route=>{
    const request=route.request();const headers=await request.allHeaders();if(credential)headers['Cf-Access-Jwt-Assertion']=credential;
    const response=await fixture.runtime.dispatchFetch(request.url(),{method:request.method(),headers,...(request.postData()?{body:request.postData()!}:{})});
    await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
}
test('maintainer completes the native preview/confirm flow without JavaScript and sees the audit history',async({browser})=>{
  const context=await browser.newContext({javaScriptEnabled:false});const page=await context.newPage();
  try{await gateway(page);await page.goto(adminConfig.origin+'/admin/eligibility');await page.getByRole('link',{name:'Repository 2',exact:true}).click();
    await page.getByLabel('Decision',{exact:true}).selectOption('exclude_from_future_catalog');
    await page.getByLabel('Reason for this decision').fill('Fictional browser review: exclude this unavailable fixture from future catalogs.');
    await page.getByRole('button',{name:'Preview decision',exact:true}).click();await expect(page.getByRole('heading',{name:'Confirm your decision',exact:true})).toBeVisible();
    expect(await fixture.store.head(2)).toBeNull();await page.getByRole('button',{name:'Confirm and record decision',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Decision recorded',exact:true})).toBeVisible();await page.getByRole('link',{name:'Return to case and audit history'}).click();
    await expect(page.getByRole('heading',{name:'Revision 1: Exclude from a future catalog'})).toBeVisible();expect((await fixture.store.head(2))!.event.effect).toBe('recorded_only');
  }finally{await context.close();}
});
for(const width of [320,768,1440])for(const theme of ['light','dark'] as const)test(`private review is accessible at ${width}px in ${theme}`,async({page})=>{
  await gateway(page);await page.setViewportSize({width,height:1000});await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});await page.goto(adminConfig.origin+'/admin/eligibility/2');
  await page.keyboard.press('Tab');await expect(page.getByRole('link',{name:'Skip to content'})).toBeFocused();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze()).violations).toEqual([]);
  await page.screenshot({path:`.artifacts/admin-${width}-${theme}.png`,fullPage:true});
});
test('private reasons stay escaped and changed evidence produces an accessible refresh state',async({page})=>{
  await gateway(page);await page.goto(adminConfig.origin+'/admin/eligibility/2');await page.getByLabel('Reason for this decision').fill('<img src="https://attacker.invalid/" onerror="alert(1)"> PRIVATE_REVIEW_FIXTURE');
  await page.getByRole('button',{name:'Preview decision',exact:true}).click();expect(await page.locator('img').count()).toBe(0);
  expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze()).violations).toEqual([]);
  await fixture.run([1]);await page.getByRole('button',{name:'Confirm and record decision',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Review needs refreshing'})).toBeVisible();expect(await fixture.store.head(2)).toBeNull();
  expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze()).violations).toEqual([]);
});
test('an unsigned browser receives no private cases or audit history',async({page})=>{
  await gateway(page,null);const response=await page.goto(adminConfig.origin+'/admin/eligibility/2');expect(response?.status()).toBe(401);
  await expect(page.getByRole('heading',{name:'Sign-in required'})).toBeVisible();await expect(page.getByText('Repository 2',{exact:true})).toHaveCount(0);
  expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze()).violations).toEqual([]);
});
