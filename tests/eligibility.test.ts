import {readFile,mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Miniflare} from 'miniflare';
import type {D1Database} from '@cloudflare/workers-types';
import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {probeIdentity} from '../packages/eligibility/src/probe.ts';
import {writePrivateReview} from '../packages/eligibility/src/files.ts';
import {readEligibilitySource,refreshEligibilityHolds} from '../packages/eligibility/src/source.ts';
import {checkEligibility,EligibilityReviews,publicSummary,reviewSchema} from '../packages/eligibility/src/review.ts';
import {ShadowStore} from '../packages/catalog/src/store.ts';
import {hash,reconcile} from '../packages/catalog/src/model.ts';
import {buildSnapshot,FRESHNESS_MS} from '../packages/publication/src/snapshot.ts';
import {readCapture} from '../packages/publication/src/source.ts';
import {LocalReleaseStore} from '../packages/publication/src/store.ts';
import {indexSnapshot} from '../packages/search/src/indexer.ts';
import {CatalogReader} from '../packages/search/src/reader.ts';
import {parseQuery} from '../packages/search/src/query.ts';
import {ontology} from './classification-fixtures.ts';
import {TIME,record,upstream} from './fixtures.ts';
const now=()=>new Date(TIME);
const json=(data:unknown)=>new Response(JSON.stringify(data));

describe('bounded numeric identity probes',()=>{
  it('uses only the fixed official endpoint, checks numeric and node identities, and projects evidence',async()=>{
    const transport=vi.fn<typeof fetch>(async()=>json(upstream(2).repo));const o=await probeIdentity(2,'R_fixture_2',{fetch:transport,now,token:'TEST_TOKEN'});
    expect(o).toEqual({repositoryId:2,checkedAt:TIME,outcome:'public',httpStatus:200,retryAt:null});
    expect(transport.mock.calls[0]![0]).toBe('https://api.github.com/repositories/2');expect(transport.mock.calls[0]![1]?.redirect).toBe('manual');
    expect(JSON.stringify(o)).not.toContain('TEST_TOKEN');expect(JSON.stringify(o)).not.toContain('sample/repo-2');
    for(const changes of [{id:99},{node_id:'different'}])expect((await probeIdentity(2,'R_fixture_2',{now,fetch:async()=>json(upstream(2,changes).repo)})).outcome).toBe('identity_mismatch');
  });
  it('discards nonpublic names, notes, raw response bodies and transport errors',async()=>{
    const secret='PRIVATE_CANARY_NEVER_STORE';
    for(const [changes,expected] of [[{private:true,visibility:'private'},'not_public'],[{visibility:null},'visibility_unverified']] as const){
      const o=await probeIdentity(2,'R_fixture_2',{now,fetch:async()=>json(upstream(2,{...changes,full_name:secret,description:secret,private_notes:secret}).repo)});
      expect(o.outcome).toBe(expected);expect(JSON.stringify(o)).not.toContain(secret);
    }
    const error=await probeIdentity(2,'R_fixture_2',{now,fetch:async()=>{throw new Error(secret);}});expect(error.outcome).toBe('transport_error');expect(JSON.stringify(error)).not.toContain(secret);
  });
  it.each([301,302,401,403,404,500])('does not follow redirects or reinterpret HTTP %i as a removal',async status=>{
    const fetcher=vi.fn<typeof fetch>(async()=>new Response('PRIVATE_ERROR_CANARY',{status,headers:{location:'https://attacker.invalid/steal'}}));
    const result=await probeIdentity(2,'R_fixture_2',{now,fetch:fetcher});expect(result.outcome).toBe(status===404?'unavailable':'http_error');expect(result.httpStatus).toBe(status);
    expect(fetcher).toHaveBeenCalledTimes(1);expect(JSON.stringify(result)).not.toContain('PRIVATE_ERROR_CANARY');
  });
  it('reports rate limits without retrying, including malformed or far-future reset headers',async()=>{
    for(const status of [403,429]){const r=await probeIdentity(2,'R_fixture_2',{now,fetch:async()=>new Response('',{status,headers:{'retry-after':'120'}})});
      expect(r).toMatchObject({outcome:'rate_limited',retryAt:new Date(Date.parse(TIME)+120000).toISOString()});}
    expect((await probeIdentity(2,'R_fixture_2',{now,fetch:async()=>new Response('',{status:429,headers:{'x-ratelimit-reset':'9999999999999999'}})})).retryAt).toBeNull();
  });
  it('bounds declared and streamed bytes, validates JSON/public metadata, and enforces a wall-clock timeout',async()=>{
    for(const response of [new Response('x'.repeat(100),{headers:{'content-length':'100'}}),new Response('x'.repeat(100)),new Response('not json')]){
      expect((await probeIdentity(2,'R_fixture_2',{now,maxBytes:32,fetch:async()=>response})).outcome).toBe('invalid_response');}
    expect((await probeIdentity(2,'R_fixture_2',{now,fetch:async()=>json(upstream(2,{description:7}).repo)})).outcome).toBe('invalid_response');
    expect((await probeIdentity(2,'R_fixture_2',{now,timeoutMs:5,fetch:()=>new Promise(()=>{})})).outcome).toBe('timeout');
    await expect(probeIdentity(2,'R_fixture_2',{timeoutMs:20001})).rejects.toThrow();
  });
});

describe('eligibility review and protective propagation in actual D1',()=>{
  let runtime:Miniflare;let source:D1Database;let publication:D1Database;let search:D1Database;let reviews:D1Database;let shadow:ShadowStore;let release:LocalReleaseStore;let time:number;
  const clock=()=>new Date(time);
  beforeEach(async()=>{
    time=Date.parse(TIME);runtime=new Miniflare({cf:false,modules:true,script:'export default {fetch(){return new Response("fixture")}}',compatibilityDate:'2026-07-30',d1Databases:['SOURCE','PUBLICATION','SEARCH','REVIEWS']});
    [source,publication,search,reviews]=await Promise.all(['SOURCE','PUBLICATION','SEARCH','REVIEWS'].map(async name=>await runtime.getD1Database(name) as unknown as D1Database)) as [D1Database,D1Database,D1Database,D1Database];
    for(const [db,path] of [[source,'shadow/0001_catalog.sql'],[publication,'publication/0001_publication.sql'],[search,'search/0001_search.sql'],[reviews,'eligibility/0001_eligibility.sql']] as const){
      for(const sql of (await readFile('migrations/'+path,'utf8')).split(';').filter(s=>s.trim()))await db.prepare(sql).run();}
    shadow=new ShadowStore(source,clock);release=new LocalReleaseStore(publication,clock);
  });
  afterEach(async()=>runtime.dispose());
  const databases=()=>({source,publication,search,reviews});
  async function run(ids:number[],reconciled=true){time+=1000;const h=(await shadow.start('fixture:'+time,'github','rainmana'))!;const records=ids.map(record);
    await shadow.addEntries(h,records);await shadow.complete(h,ids.length,await hash(ids),reconciled?await reconcile(await shadow.discoveryHistory(),records):undefined);return h.id;}
  async function serving(){await run([1,2,3]);const snapshot=(await buildSnapshot(await readCapture(source,[1,2,3]),ontology,{languages:[],topics:[]},clock())).snapshot;
    const id=await release.stage(snapshot);const bundle=(await release.readBundle(id))!;for(const target of ['github_dry_run','website_dry_run'])await release.recordTarget(id,target,'verified',await hash(bundle.manifest));await release.activate(id,0);await indexSnapshot(search,snapshot,'catalog',clock());return snapshot;}
  it('accounts for all historical discoveries and baseline-only identities, excluding supporting-only links',async()=>{
    await run([1,2,3]);await run([1,3,4]);const h=(await shadow.start('legacy','legacy','fixture'))!;
    await shadow.addLegacyIdentities(h,[{id:5,nodeId:'R_fixture_5'},{id:6,nodeId:'R_fixture_6'}]);
    await shadow.addLegacyLinks(h,[5,6].map((id)=>({baselineCommit:'fixture',path:'README.md',line:id,column:1,githubId:id,role:id===5?'catalog_entry':'supporting_link',section:null,url:`https://github.com/sample/repo-${id}`,lineHash:'a'.repeat(64)})));
    const s=(await readEligibilitySource(source))!;expect(s.knownIds).toEqual([1,2,3,4,5]);expect(s.missing.map(r=>r.id)).toEqual([2,5]);
    expect(JSON.stringify(s)).not.toContain('sample/repo');
  });
  it('propagates unknown-absence holds before probes and leaves source facts and history unchanged',async()=>{
    await serving();await run([1,3,4]);const reader=new CatalogReader(search,clock);
    const result=await checkEligibility(databases(),{now:clock,fetch:async()=>{expect(await release.current()).toBeNull();expect(await reader.search(parseQuery(new URLSearchParams()))).toBeNull();return new Response('PRIVATE_ERROR_CANARY',{status:404});}});
    expect(result.review.cases[0]).toMatchObject({repositoryId:2,disposition:'unresolved',observation:{outcome:'unavailable'}});
    expect(result.summary).toMatchObject({publicCount:3,historicalCount:4,unresolved:1,requiresHumanDisposition:true,publication:'disabled'});
    expect(await source.prepare('SELECT count(*) AS n FROM visibility_restrictions').first('n')).toBe(0);
    expect(await source.prepare('SELECT count(*) AS n FROM discoveries').first('n')).toBe(4);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_ERROR_CANARY');expect(JSON.stringify(result.summary)).not.toContain('repositoryId');
    await expect(buildSnapshot(await readCapture(source,[1,2,3]),ontology,{languages:[],topics:[]},clock())).rejects.toThrow('UNEXPLAINED_DISCOVERY_LOSS');
  });
  it('does not turn public or private probes into dispositions or silently release holds',async()=>{
    await serving();await run([1,3]);
    for(const privateValue of [false,true]){const r=await checkEligibility(databases(),{now:clock,fetch:async()=>json(upstream(2,{private:privateValue,visibility:privateValue?'private':'public'}).repo)});
      expect(r.review.cases[0]!.disposition).toBe('unresolved');expect(r.review.decisions).toBe('not_recorded');expect(await release.current()).toBeNull();}
    await run([1,2,3]);const r=await checkEligibility(databases(),{now:clock,fetch:async()=>{throw new Error('Should not probe present records');}});
    expect(r.summary).toMatchObject({unresolved:0,heldObserved:1,requiresHumanDisposition:true});expect(await release.current()).toBeNull();
  });
  it('applies confirmed restrictions even without a complete source, and before rejecting a corrupt source',async()=>{
    await serving();await shadow.restrict([{id:2,reason:'not_public'}],clock().toISOString());
    const latest=(await shadow.latest('github'))!;await source.prepare('UPDATE sync_runs SET fingerprint=? WHERE id=?').bind('0'.repeat(64),latest.id).run();
    await expect(refreshEligibilityHolds(source,publication,search)).rejects.toThrow('ELIGIBILITY_SOURCE_MISMATCH');
    expect(await release.current()).toBeNull();expect(await new CatalogReader(search,clock).context()).toBeNull();
    await source.prepare('DELETE FROM run_reconciliation').run();expect((await refreshEligibilityHolds(source,publication,search)).source).toBeNull();
  });
  it('propagates a restriction arriving between the early query and the validated source read',async()=>{
    await serving();await run([1,3]);const batch=source.batch.bind(source);
    const racing={prepare:source.prepare.bind(source),batch:async<T>(...args:Parameters<D1Database['batch']>)=>{
      await shadow.restrict([{id:2,reason:'not_public'}],clock().toISOString());return batch<T>(...args);
    }} as D1Database;
    const result=await refreshEligibilityHolds(racing,publication,search);
    expect(result.source!.restrictedIds).toEqual([2]);expect(result.source!.missing).toEqual([]);expect(result.holds).toEqual([2]);
    expect(await release.current()).toBeNull();expect(await new CatalogReader(search,clock).context()).toBeNull();
  });
  it('ignores incomplete and unreconciled runs instead of inferring removals',async()=>{
    await run([1,2,3]);const expected=await readEligibilitySource(source);await run([1],false);
    const h=(await shadow.start('running','github','rainmana'))!;await shadow.addEntries(h,[record(1)]);
    expect(await readEligibilitySource(source)).toEqual(expected);
  });
  it('bounds probes and stops at rate limits while holding every unresolved identity',async()=>{
    await run([1,2,3,4]);await run([1]);const fetcher=vi.fn<typeof fetch>(async()=>new Response('',{status:429,headers:{'retry-after':'120'}}));
    const limited=await checkEligibility(databases(),{now:clock,fetch:fetcher,maxProbes:2});expect(fetcher).toHaveBeenCalledTimes(1);
    expect(limited.summary.outcomes).toEqual({rate_limited:1,not_checked:2});expect(limited.review.cases).toHaveLength(3);
    expect(await publication.prepare('SELECT count(*) AS n FROM public_revocations').first('n')).toBe(3);
    await expect(checkEligibility(databases(),{maxProbes:21})).rejects.toThrow();
  });
  it('rejects a changed source mid-check and retains historical observations without a misleading completed packet',async()=>{
    await run([1,2,3]);await run([1,3]);
    await expect(checkEligibility(databases(),{now:clock,fetch:async()=>{await run([1]);return new Response('',{status:404});}})).rejects.toThrow('ELIGIBILITY_CHANGED_DURING_CHECK');
    expect(await new EligibilityReviews(reviews).latest()).toBeNull();expect(await reviews.prepare('SELECT count(*) AS n FROM eligibility_observations').first('n')).toBe(1);
    expect(await publication.prepare('SELECT count(*) AS n FROM public_revocations').first('n')).toBe(2);
  });
  it('labels stale source evidence without manufacturing freshness or decisions',async()=>{
    await run([1,2,3]);await run([1,3]);time+=FRESHNESS_MS+1;const r=await checkEligibility(databases(),{now:clock,fetch:async()=>new Response('',{status:404})});
    expect(r.review.sourceFresh).toBe(false);expect(r.review.decisions).toBe('not_recorded');
  });
  it('validates immutable evidence, rejects extra fields, and detects stored tampering',async()=>{
    await run([1,2]);await run([1]);const r=await checkEligibility(databases(),{now:clock,fetch:async()=>new Response('',{status:404})});const store=new EligibilityReviews(reviews);
    expect(await store.save(r.review)).toBe(r.reviewId);expect(await store.latest()).toEqual(r.review);
    expect(()=>reviewSchema.parse({...r.review,approvedBy:'model',private_notes:'PRIVATE_CANARY'})).toThrow();
    const wrong=structuredClone(r.review);wrong.cases[0]!.observation!.repositoryId=9;await expect(store.save(wrong)).rejects.toThrow('INVALID_REVIEW_MEMBERSHIP');
    const invented=structuredClone(r.review);invented.cases[0]!.observation!.outcome='public';invented.cases[0]!.observation!.httpStatus=200;await expect(store.save(invented)).rejects.toThrow('OBSERVATION_NOT_RECORDED');
    expect(JSON.stringify(publicSummary(r.review))).not.toContain(r.review.sourceKey);
    await reviews.prepare("UPDATE eligibility_reviews SET review_json=json_set(review_json,'$.publicCount',999)").run();await expect(store.latest()).rejects.toThrow('INVALID_STORED_REVIEW');
  });
  it('writes an immutable owner-only private packet and rejects hash/path or content substitution',async()=>{
    await run([1,2]);await run([1]);const r=await checkEligibility(databases(),{now:clock,fetch:async()=>new Response('',{status:404})});
    const directory=await mkdtemp(join(tmpdir(),'rainmana-eligibility-'));
    try{const path=await writePrivateReview(directory,r.reviewId,r.review);expect((await stat(path)).mode&0o777).toBe(0o600);
      expect(await writePrivateReview(directory,r.reviewId,r.review)).toBe(path);
      await expect(writePrivateReview(directory,'../wrong',r.review)).rejects.toThrow();await expect(writePrivateReview(directory,'0'.repeat(64),r.review)).rejects.toThrow('REVIEW_HASH_MISMATCH');
      await writeFile(path,'unrelated content');await expect(writePrivateReview(directory,r.reviewId,r.review)).rejects.toThrow('REVIEW_FILE_CONFLICT');expect(await readFile(path,'utf8')).toBe('unrelated content');
    }finally{await rm(directory,{recursive:true,force:true});}
  });
});
