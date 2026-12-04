import { beforeEach, afterEach, describe, it, expect } from 'vitest';
import { generateKeyPair } from 'jose';
import { adminFixture, adminConfig, inputValue, previewForm } from './admin-fixtures.ts';
import { AccessVerifier } from '../packages/admin/src/auth.ts';
import { AdminReviews } from '../packages/admin/src/reviews.ts';
import { hash } from '../packages/catalog/src/model.ts';
import { FRESHNESS_MS } from '../packages/publication/src/snapshot.ts';
import adminWorker from '../workers/admin/src/index.ts';
import type { Environment } from '../workers/admin/src/index.ts';

describe('authenticated review in the built Worker and actual D1',()=>{
  let f:Awaited<ReturnType<typeof adminFixture>>;
  beforeEach(async()=>{f=await adminFixture();});afterEach(async()=>{await f.runtime.dispose();});
  it('denies absent/forged headers before reading private cases and fails closed without configuration',async()=>{
    for(const token of [null,'not-a-token']){const response=await f.request('/admin/eligibility',{token,headers:{'Cf-Access-Authenticated-User-Email':adminConfig.humans[0]!.email}});
      expect(response.status).toBe(401);expect(await response.text()).not.toContain('Repository 2');expect(response.headers.get('Cache-Control')).toContain('no-store');}
    const response=await adminWorker.fetch(new Request(adminConfig.origin+'/admin/eligibility'),{} as Environment);expect(response.status).toBe(503);
  });
  it('rejects wrong issuer/audience/identity, service identities and invalid lifetime claims',async()=>{
    const now=Math.floor(Date.now()/1000);
    for(const claims of [{iss:'https://attacker.invalid'},{aud:['b'.repeat(64)]},{sub:'unknown'},{email:'other@example.test'},
      {common_name:'service-token'},{service_token_id:'service'},{type:'org'},{exp:now-1},{nbf:now+60},{iat:now+60},{exp:now+7200},{email:undefined},{exp:undefined}]){
      expect((await f.request('/admin/eligibility',{token:await f.sign(claims)})).status,JSON.stringify(claims)).toBe(401);}
    const wrong=await generateKeyPair('RS256');expect((await f.request('/admin/eligibility',{token:await f.sign({},wrong.privateKey)})).status).toBe(401);
    expect(f.getKeyRequests()).toBe(1);
  });
  it('rejects JWKS redirects, oversized keys and non-signature algorithms without trusting headers',async()=>{
    for(const response of [new Response('',{status:302,headers:{Location:'https://attacker.invalid'}}),new Response('x'.repeat(65537)),new Response('bad json')]){
      const verifier=new AccessVerifier(adminConfig,async(_input,init)=>{expect(init?.redirect).toBe('manual');expect(new Headers(init?.headers).has('Authorization')).toBe(false);return response;});
      expect(await verifier.authenticate(new Request(adminConfig.origin,{headers:{'Cf-Access-Jwt-Assertion':f.token}}))).toBeNull();}
    const ec=await generateKeyPair('ES256');expect((await f.request('/admin/eligibility',{token:await f.sign({},ec.privateKey,'ES256')})).status).toBe(401);
  });
  it('previews and atomically records a human decision once, preserving source facts and private output',async()=>{
    const body=await previewForm(f,'PRIVATE_REASON_CANARY <script>alert(1)</script>');body.action='exclude_from_future_catalog';
    const preview=await f.request('/admin/eligibility/preview',{body});expect(preview.status).toBe(200);const html=await preview.text();
    expect(html).toContain('&lt;script&gt;');expect(html).not.toContain('<script>');expect(html).not.toContain(f.token);
    expect(await f.reviews.prepare('SELECT count(*) AS n FROM admin_decision_events').first('n')).toBe(0);
    const confirmation=inputValue(html,'confirmation');for(let i=0;i<2;i++)expect((await f.request('/admin/eligibility/commit',{body:{confirmation}})).status).toBe(200);
    const head=(await f.store.head(2))!;expect(head.event).toMatchObject({revision:1,action:'exclude_from_future_catalog',effect:'recorded_only',actor:{subject:f.actor.subject}});
    expect(await f.reviews.prepare('SELECT count(*) AS n FROM admin_decision_events').first('n')).toBe(1);
    expect(await f.source.prepare('SELECT count(*) AS n FROM visibility_restrictions').first('n')).toBe(0);
    expect(await f.source.prepare('SELECT count(*) AS n FROM discoveries').first('n')).toBe(3);
    const tables=await f.reviews.prepare("SELECT name FROM sqlite_master WHERE type='table'").all<{name:string}>();
    expect(tables.results.some(t=>/catalog_rows|public_revocations|local_publication_head/.test(t.name))).toBe(false);
    const detail=await f.request('/admin/eligibility/2');expect(await detail.text()).toContain('PRIVATE_REASON_CANARY');expect(detail.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
  });
  it('rejects cross-origin posts, unsupported methods/content types, extra actor fields and large bodies',async()=>{
    const body=await previewForm(f);
    for(const headers of [{Origin:'https://attacker.invalid'},{Origin:'null'},{'Sec-Fetch-Site':'cross-site'}])expect((await f.request('/admin/eligibility/preview',{body,headers})).status).toBe(403);
    expect((await f.request('/admin/eligibility/preview',{body:{...body,actor:'forged'}})).status).toBe(400);
    expect((await f.request('/admin/eligibility/preview',{body:{...body,reason:'x'.repeat(9000)}})).status).toBe(413);
    expect((await f.request('/admin/eligibility',{method:'DELETE'})).status).toBe(405);
    expect((await f.request('/admin/eligibility/preview',{method:'POST',headers:{Origin:adminConfig.origin,'Content-Type':'application/json'}})).status).toBe(400);
    expect((await f.request('/admin/eligibility?offset=0&offset=25')).status).toBe(400);
  });
  it('binds one-use forms and confirmation to the authenticated session, not a supplied actor',async()=>{
    const body=await previewForm(f);const other=await f.sign({sub:'fixture-second',email:'second@example.test'});
    expect((await f.request('/admin/eligibility/preview',{body,token:other})).status).toBe(409);
    const preview=await f.request('/admin/eligibility/preview',{body});const confirmation=inputValue(await preview.text(),'confirmation');
    expect((await f.request('/admin/eligibility/preview',{body})).status).toBe(409);
    expect((await f.request('/admin/eligibility/commit',{body:{confirmation},token:other})).status).toBe(409);
    const renewed=await f.sign({iat:Math.floor(Date.now()/1000)-10});expect((await f.request('/admin/eligibility/commit',{body:{confirmation},token:renewed})).status).toBe(409);
    expect((await f.request('/admin/eligibility/commit',{body:{confirmation}})).status).toBe(200);
  });
  it('rejects stale source, replaced packets and changed restrictions before confirmation',async()=>{
    const preview=await f.request('/admin/eligibility/preview',{body:await previewForm(f)});const confirmation=inputValue(await preview.text(),'confirmation');
    await f.run([1]);expect((await f.request('/admin/eligibility/commit',{body:{confirmation}})).status).toBe(409);
    await f.packet();expect((await f.request('/admin/eligibility/commit',{body:{confirmation}})).status).toBe(409);
    const next=await f.request('/admin/eligibility/preview',{body:await previewForm(f)});const current=inputValue(await next.text(),'confirmation');
    await f.shadow.restrict([{id:2,reason:'not_public'}],new Date().toISOString());expect((await f.request('/admin/eligibility/commit',{body:{confirmation:current}})).status).toBe(409);
    expect(await f.reviews.prepare('SELECT count(*) AS n FROM admin_decision_events').first('n')).toBe(0);
  });
  it('expires old evidence and forms and refuses action when no packet or case exists',async()=>{
    const store=new AdminReviews(f.reviews,f.source,()=>new Date(Date.now()+FRESHNESS_MS+1));await expect(store.form(f.actor,2)).rejects.toThrow('SOURCE_RECHECK_REQUIRED');
    const body=await previewForm(f);await f.reviews.prepare('UPDATE admin_forms SET expires_at=0').run();expect((await f.request('/admin/eligibility/preview',{body})).status).toBe(409);
    expect((await f.request('/admin/eligibility/999')).status).toBe(404);
    await f.reviews.prepare('DELETE FROM eligibility_reviews').run();expect((await f.request()).status).toBe(200);expect((await f.request('/admin/eligibility/2')).status).toBe(409);
  });
  it('serializes competing decisions and preserves every correction as a linked audit revision',async()=>{
    const previews=[];for(const reason of ['First proposed human decision.','Second conflicting human decision.']){
      const response=await f.request('/admin/eligibility/preview',{body:await previewForm(f,reason)});previews.push(inputValue(await response.text(),'confirmation'));}
    const results=await Promise.all(previews.map(confirmation=>f.request('/admin/eligibility/commit',{body:{confirmation}})));expect(results.map(r=>r.status).sort()).toEqual([200,409]);
    const first=(await f.store.head(2))!;
    const next=await f.request('/admin/eligibility/preview',{body:await previewForm(f,'Correcting the earlier decision while retaining the hold.')});const confirmation=inputValue(await next.text(),'confirmation');
    const repeated=await Promise.all([f.request('/admin/eligibility/commit',{body:{confirmation}}),f.request('/admin/eligibility/commit',{body:{confirmation}})]);expect(repeated.map(r=>r.status)).toEqual([200,200]);
    const history=await f.store.history(2);expect(history).toHaveLength(2);expect(history[0]!.event.previousEvent).toBe(first.id);expect(history[0]!.event.revision).toBe(2);
    const winner=previews[results.findIndex(r=>r.status===200)]!;
    expect((await f.request('/admin/eligibility/commit',{body:{confirmation:winner}})).status).toBe(200);expect((await f.store.head(2))!.event.revision).toBe(2);
    await f.reviews.prepare("UPDATE admin_decision_events SET event_json=json_set(event_json,'$.reason','tampered') WHERE revision=1").run();await expect(f.store.history(2)).rejects.toThrow();
  });
  it('rolls back confirmation consumption when the audit insert fails',async()=>{
    const response=await f.request('/admin/eligibility/preview',{body:await previewForm(f)});const confirmation=inputValue(await response.text(),'confirmation');
    await f.reviews.prepare("CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON admin_decision_events BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END").run();
    expect((await f.request('/admin/eligibility/commit',{body:{confirmation}})).status).toBe(503);expect(await f.store.head(2)).toBeNull();
    expect(await f.reviews.prepare('SELECT event_id FROM admin_previews').first('event_id')).toBeNull();
    await f.reviews.prepare('DROP TRIGGER fixture_audit_failure').run();expect((await f.request('/admin/eligibility/commit',{body:{confirmation}})).status).toBe(200);
  });
  it('fences a newer review packet arriving between validation and the atomic decision write',async()=>{
    const form=await f.store.form(f.actor,2);const prepared=await f.store.preview(f.actor,form.token,{repositoryId:2,reviewId:form.context.id,expectedRevision:0,action:'retain_hold',reason:'Continue investigation before making a disposition.'});
    const batch=f.reviews.batch.bind(f.reviews);const racing={prepare:f.reviews.prepare.bind(f.reviews),batch:async<T>(...args:Parameters<typeof f.reviews.batch>)=>{await f.packet();return batch<T>(...args);}} as typeof f.reviews;
    await expect(new AdminReviews(racing,f.source).commit(f.actor,prepared.token)).rejects.toThrow('REVIEW_OR_REVISION_CHANGED');expect(await f.store.head(2)).toBeNull();
  });
  it('rate limits verified actors without retaining tokens or IP addresses',async()=>{
    for(let i=0;i<60;i++)await f.store.rateLimit(f.actor);await expect(f.store.rateLimit(f.actor)).rejects.toThrow('RATE_LIMITED');
    expect((await f.request()).status).toBe(429);const row=await f.reviews.prepare('SELECT * FROM admin_rate_limits').first();expect(JSON.stringify(row)).not.toContain(f.token);
    expect(f.actor.sessionHash).toBe(await hash(f.token));
  });
});
