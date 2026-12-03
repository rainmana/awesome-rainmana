import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { localSearch } from '../../scripts/local-search.ts';
import { revokeIndex } from '../../packages/search/src/indexer.ts';
import { hash } from '../../packages/catalog/src/model.ts';
const base='/open-source/';

test('search, combined filters, pagination and detail navigation use shareable URLs',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  const response=await page.goto(base);expect(response?.status()).toBe(200);
  await expect(page.getByText('These projects and statistics are fictional.',{exact:false})).toBeVisible();
  await expect(page.locator('.project-row')).toHaveCount(20);
  await page.getByRole('link',{name:'Next page'}).click();await expect(page.locator('.project-row')).toHaveCount(12);
  await page.getByRole('link',{name:'Previous',exact:false}).click();await expect(page.locator('.project-row')).toHaveCount(20);
  await page.getByLabel('Search projects',{exact:true}).fill('vector coll');await page.getByRole('button',{name:'Search',exact:false}).click();
  await expect(page.locator('.project-row')).toHaveCount(3);expect(page.url()).toContain('q=vector');
  await page.getByLabel('Activity',{exact:true}).selectOption('active');await page.getByRole('button',{name:'Apply filters'}).click();
  await expect(page.locator('.project-row')).toHaveCount(2);
  await page.locator('.project-title a').first().click();await expect(page.getByRole('heading',{name:'sample-projects / tessera',exact:true})).toBeVisible();
  await expect(page.getByRole('link',{name:'Explore on GitHub'})).toHaveCount(0);await expect(page.getByText('Classification pending')).toBeVisible();
  await page.getByRole('link',{name:'More in Python'}).click();await expect(page.getByLabel('Language',{exact:true})).toHaveValue('Python');
  expect(errors).toEqual([]);
});

test('keyboard shortcuts restore focus and theme preference persists',async({page})=>{
  await page.goto(base);await page.keyboard.press('Tab');await expect(page.getByRole('link',{name:'Skip to content'})).toBeFocused();
  await page.keyboard.press('Enter');await expect(page.locator('#main')).toBeFocused();
  await page.locator('.brand').focus();await page.keyboard.press('/');await expect(page.getByLabel('Search projects',{exact:true})).toBeFocused();
  await page.keyboard.press('Escape');await expect(page.locator('.brand')).toBeFocused();
  await page.getByLabel('Search projects',{exact:true}).fill('a');await page.keyboard.press('/');await expect(page.getByLabel('Search projects',{exact:true})).toHaveValue('a/');
  await page.getByRole('button',{name:'Use dark theme'}).click();await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.reload();await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
});

test('browsing and filtering work with JavaScript disabled',async({browser})=>{
  const context=await browser.newContext({javaScriptEnabled:false});const page=await context.newPage();
  try{await page.goto('http://127.0.0.1:3000'+base);await expect(page.locator('.project-row')).toHaveCount(20);
    await page.getByLabel('Language',{exact:true}).selectOption('Rust');await page.getByLabel('Topic',{exact:true}).selectOption('security');
    await page.getByRole('button',{name:'Apply filters'}).click();await expect(page.locator('.project-row')).toHaveCount(3);
    await page.locator('.project-title a').first().click();await expect(page.locator('h1')).toContainText('cairn');
  }finally{await context.close();}
});

for(const width of [320,768,1440])for(const theme of ['light','dark'] as const)test(`accessible ${theme} layout at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:1000});await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});await page.goto(base);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  const result=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();expect(result.violations).toEqual([]);
  await page.screenshot({path:`.artifacts/discovery-${width}-${theme}.png`,fullPage:true});
});

test('details, methodology, empty and invalid searches have accessible useful states',async({page})=>{
  for(const route of ['repositories/1/','about/','?q=noexistentproject','?cursor=bad','?q=***','repositories/99999/']){
    const response=await page.goto(base+route);const expected=route==='?cursor=bad'?409:route==='?q=***'?400:route==='repositories/99999/'?404:200;
    expect(response?.status()).toBe(expected);
    expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze()).violations).toEqual([]);
  }
});

test('HTTP boundary is read-only, bounded, uncached and escapes untrusted input',async({request,page})=>{
  const response=await request.get(base);expect(response.headers()['cache-control']).toBe('no-store');expect(response.headers()['content-security-policy']).toContain("script-src 'self'");
  expect(response.headers()['x-robots-tag']).toBe('noindex, nofollow');expect((await request.post(base)).status()).toBe(405);
  expect((await request.get(base+'?q='+'a'.repeat(2200))).status()).toBe(400);
  expect((await request.get(base+'admin/')).status()).toBe(404);
  const input='<img src=x onerror=alert(1)>';await page.goto(base+'?q='+encodeURIComponent(input));
  expect(await page.locator('img[src="x"]').count()).toBe(0);await expect(page.getByLabel('Search projects',{exact:true})).toHaveValue(input);
  expect((await request.head(base)).status()).toBe(200);
});

test('revocation and stale evidence withdraw both results and details in the built worker',async({page,request})=>{
  const local=await localSearch('sample');
  const head=await local.db.prepare('SELECT snapshot_id FROM catalog_head WHERE id=1').first<string>('snapshot_id');
  const expiry=await local.db.prepare('SELECT expires_at FROM catalog_versions WHERE snapshot_id=?').bind(head).first<number>('expires_at');
  try{
    await revokeIndex(local.db,[1]);
    for(const route of ['', '?q=moss','repositories/2/']){const response=await request.get(base+route);expect(response.status()).toBe(503);expect(await response.text()).not.toContain('sample-projects');}
    await page.goto(base);expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze()).violations).toEqual([]);
    await local.db.prepare('DELETE FROM catalog_revocations').run();await local.db.prepare('UPDATE catalog_versions SET expires_at=0 WHERE snapshot_id=?').bind(head).run();
    expect((await request.get(base)).status()).toBe(503);expect((await request.get(base+'repositories/1/')).status()).toBe(503);
  }finally{
    // This test is hardwired to the fictional database and cannot touch the real publication hold.
    await local.db.batch([local.db.prepare('DELETE FROM catalog_revocations'),local.db.prepare('UPDATE catalog_versions SET expires_at=? WHERE snapshot_id=?').bind(expiry,head),local.db.prepare('UPDATE catalog_head SET epoch=epoch+1 WHERE id=1')]);await local.runtime.dispose();
  }
  expect((await request.get(base)).status()).toBe(200);
});

test('upstream markup stays text and forbidden stored fields fail closed',async({page,request})=>{
  const local=await localSearch('sample');
  const row=(await local.db.prepare('SELECT row_id,record_json,record_hash FROM catalog_rows WHERE snapshot_id=(SELECT snapshot_id FROM catalog_head WHERE id=1) AND repository_id=1').first<{row_id:number;record_json:string;record_hash:string}>())!;
  try{
    const dto=JSON.parse(row.record_json);dto.description.text='<img src="https://attacker.invalid/tracker" onerror="alert(1)">UPSTREAM_CANARY';
    await local.db.prepare('UPDATE catalog_rows SET record_json=?,record_hash=? WHERE row_id=?').bind(JSON.stringify(dto),await hash(dto),row.row_id).run();
    const external:string[]=[];page.on('request',r=>{if(r.url().startsWith('https://attacker.invalid'))external.push(r.url());});
    expect((await page.goto(base+'repositories/1/'))?.status()).toBe(200);await expect(page.locator('.detail-description')).toContainText('<img');
    expect(await page.locator('img[src*="attacker.invalid"]').count()).toBe(0);expect(external).toEqual([]);
    dto.private_notes='PRIVATE_CANARY';await local.db.prepare('UPDATE catalog_rows SET record_json=?,record_hash=? WHERE row_id=?').bind(JSON.stringify(dto),await hash(dto),row.row_id).run();
    const response=await request.get(base+'repositories/1/');expect(response.status()).toBe(503);expect(await response.text()).not.toContain('PRIVATE_CANARY');
  }finally{await local.db.prepare('UPDATE catalog_rows SET record_json=?,record_hash=? WHERE row_id=?').bind(row.record_json,row.record_hash,row.row_id).run();await local.runtime.dispose();}
});
