import type { D1Database } from '@cloudflare/workers-types';
import { beforeEach, afterEach, describe, it, expect } from 'vitest';
import { localSearch } from '../scripts/local-search.ts';
import { sampleSnapshot } from '../packages/search/src/sample.ts';
import { indexSnapshot, revokeIndex } from '../packages/search/src/indexer.ts';
import { CatalogReader } from '../packages/search/src/reader.ts';
import { parseQuery, matchExpression, cursorFor } from '../packages/search/src/query.ts';
import { buildSnapshot, FRESHNESS_MS } from '../packages/publication/src/snapshot.ts';
import { hash } from '../packages/catalog/src/model.ts';
import { ontology } from './classification-fixtures.ts';
import { TIME, record } from './fixtures.ts';
import { ftsTable } from '../packages/search/src/fts.ts';

const q=(s='')=>parseQuery(new URLSearchParams(s));
describe('bounded search inputs',()=>{
  it('quotes all input as Unicode word prefixes, never FTS operators or SQL',()=>{
    expect(matchExpression('café "OR" -foo*')).toBe('"café"* AND "OR"* AND "foo"*');
    expect(matchExpression('ＣＡＴ')).toBe('"CAT"*');expect(matchExpression('')).toBe('');
    expect(()=>ftsTable('a; DROP TABLE catalog_rows')).toThrow();
    for(const s of ['q=***','q='+('a '.repeat(13)),'q='+'a'.repeat(257),'q=a&q=b','sort=DROP','extra=secret','language='+'a'.repeat(101)])expect(()=>q(s)).toThrow();
  });
});
describe('public search in actual D1 FTS5',()=>{
  let local:Awaited<ReturnType<typeof localSearch>>;let db:D1Database;let reader:CatalogReader;let time:number;
  beforeEach(async()=>{time=Date.parse(TIME);local=await localSearch('sample',false);db=local.db;reader=new CatalogReader(db,()=>new Date(time));});
  afterEach(async()=>local.runtime.dispose());
  const seed=async()=>{const s=await sampleSnapshot(ontology,new Date(time));await indexSnapshot(db,s,'sample',new Date(time));return s;};
  it('starts unavailable and activates a complete explicitly fictional catalog',async()=>{
    expect(await reader.search(q())).toBeNull();const s=await seed();const r=(await reader.search(q()))!;
    expect(r.context).toMatchObject({kind:'sample',expected_count:32,revision:1,snapshot_id:s.snapshotId});expect(r.total).toBe(32);expect(r.repositories).toHaveLength(20);
    await expect(indexSnapshot(db,s,'catalog',new Date(time))).rejects.toThrow('INDEX_KIND_MISMATCH');
  });
  it('finds word prefixes in names, descriptions and topics and prioritizes exact names',async()=>{
    await seed();expect((await reader.search(q('q=fieldnotes')))!.repositories[0]!.fullName).toBe('sample-projects/fieldnotes');
    expect((await reader.search(q('q=vector%20coll')))!.repositories.map(r=>r.id)).toEqual([3,15,27]);
    expect((await reader.search(q('q=accessibility')))!.repositories.every(r=>r.topics.includes('accessibility'))).toBe(true);
    expect((await reader.search(q('q=NOT%20OR%20SELECT')))!.total).toBe(0);
  });
  it('combines filters and computes disjunctive facets against the same query',async()=>{
    await seed();const r=(await reader.search(q('topic=local-first&language=Python&archived=active')))!;
    expect(r.total).toBe(3);expect(r.repositories.every(r=>r.language==='Python'&&r.topics.includes('local-first'))).toBe(true);
    expect(r.languages).toEqual([{label:'TypeScript',count:5},{label:'Python',count:3}]);
    expect(r.topics.find(t=>t.label==='data')?.count).toBe(4);
    expect((await reader.search(q('archived=active')))!.total).toBe(31);
  });
  it('paginates deterministically without duplicates and rejects query/snapshot cursor reuse',async()=>{
    const s=await seed();const first=(await reader.search(q()))!;const second=(await reader.search(q('cursor='+first.next)))!;
    expect(second.repositories).toHaveLength(12);expect(new Set([...first.repositories,...second.repositories].map(r=>r.id)).size).toBe(32);
    expect((await reader.search(q('cursor='+second.previous)))!.repositories).toEqual(first.repositories);
    await expect(reader.search(q('q=moss&cursor='+first.next))).rejects.toThrow('STALE_SEARCH_CURSOR');
    await expect(reader.search(q('cursor=BAD'))).rejects.toThrow('STALE_SEARCH_CURSOR');
    const forged=await cursorFor(q(), '0'.repeat(64),20);await expect(reader.search(q('cursor='+forged))).rejects.toThrow('STALE_SEARCH_CURSOR');
    expect(s.snapshotId).not.toBe('0'.repeat(64));
  });
  it('isolates active BM25 rankings from candidate corpus changes, even when activation fails',async()=>{
    const active=Array.from({length:22},(_,i)=>{const r=record(i+1);r.repository.description=i<11?'alpha '.repeat(20)+'beta':'alpha '+'beta '.repeat(20);return r;});
    const make=async(records:ReturnType<typeof record>[])=>{const ids=records.map(r=>r.repository.id);return (await buildSnapshot({state:'complete',runId:'fixture:ranking',completedAt:TIME,publicCount:ids.length,fingerprint:await hash(ids),records,observedIds:ids,restrictedIds:[],baselineIds:ids,historicalIds:ids},ontology,{languages:[],topics:[]},new Date(time))).snapshot;};
    const snapshot=await make(active);await indexSnapshot(db,snapshot,'sample',new Date(time));await revokeIndex(db,[23]);
    const first=(await reader.search(q('q=alpha+beta')))!;
    const secondBefore=(await reader.search(q('q=alpha+beta&cursor='+first.next)))!;
    const candidate=await make([...active,...Array.from({length:100},(_,i)=>{const r=record(i+23);r.repository.description='alpha';return r;})]);
    await expect(indexSnapshot(db,candidate,'sample',new Date(time))).rejects.toThrow('SEARCH_INDEX_RESTRICTED');
    const firstAfter=(await reader.search(q('q=alpha+beta')))!;
    const secondAfter=(await reader.search(q('q=alpha+beta&cursor='+first.next)))!;
    expect(firstAfter.context).toEqual(first.context);expect(firstAfter.repositories).toEqual(first.repositories);expect(secondAfter.repositories).toEqual(secondBefore.repositories);
    expect(new Set([...first.repositories,...secondAfter.repositories].map(r=>r.id)).size).toBe(22);
    expect(await db.prepare(`SELECT count(*) AS n FROM ${ftsTable(snapshot.snapshotId)}`).first('n')).toBe(22);
    expect(await db.prepare(`SELECT count(*) AS n FROM ${ftsTable(candidate.snapshotId)}`).first('n')).toBe(122);
  });
  it('sorts stars, discovery and updates with stable numeric ID tie breakers',async()=>{
    await seed();const stars=(await reader.search(q('sort=stars')))!;expect(stars.repositories[0]!.id).toBe(31);
    expect((await reader.search(q('sort=newest')))!.repositories[0]!.id).toBe(1);
    expect((await reader.search(q('sort=updated')))!.repositories[0]!.id).toBe(1);
  });
  it('withdraws the whole index on revocation, including details, facets and previously issued guards',async()=>{
    await seed();const before=(await reader.search(q()))!;await revokeIndex(db,[32]);
    expect(await reader.context()).toBeNull();expect(await reader.search(q())).toBeNull();expect(await reader.detail(1)).toBeNull();expect(await reader.isCurrent(before.context)).toBe(false);
    await expect(indexSnapshot(db,await sampleSnapshot(ontology,new Date(time)),'sample',new Date(time))).rejects.toThrow('SEARCH_INDEX_RESTRICTED');
  });
  it('withdraws data at freshness expiry and rejects future or malformed snapshots',async()=>{
    const s=await seed();time+=FRESHNESS_MS+1;expect(await reader.context()).toBeNull();expect(await reader.detail(1)).toBeNull();
    await expect(indexSnapshot(db,s,'sample',new Date(time))).rejects.toThrow();
    await expect(indexSnapshot(db,{...s,private_notes:'PRIVATE_CANARY'},'sample',new Date(TIME))).rejects.toThrow();
    time=Date.parse(TIME)-1;expect(await reader.context()).toBeNull();
  });
  it('rejects corrupted DTOs, mismatched identities and poisoned URLs',async()=>{
    await seed();await db.prepare("UPDATE catalog_rows SET record_json=json_set(record_json,'$.private_notes','PRIVATE_CANARY') WHERE repository_id=1").run();
    await expect(reader.detail(1)).rejects.toThrow();await expect(reader.search(q())).rejects.toThrow();
    await db.prepare('UPDATE catalog_rows SET repository_id=200 WHERE repository_id=2').run();await expect(reader.detail(200)).rejects.toThrow('INVALID_SEARCH_RECORD');
  });
  it('preserves the prior head on unexplained losses and admits only explicitly revoked exclusions',async()=>{
    const first=await seed();const values=[1];const smaller=(await buildSnapshot({state:'complete',runId:'fixture:small',completedAt:TIME,publicCount:1,fingerprint:await hash(values),records:[record(1)],observedIds:values,restrictedIds:[],baselineIds:values,historicalIds:values},ontology,{languages:[],topics:[]},new Date(time))).snapshot;
    await expect(indexSnapshot(db,smaller,'sample',new Date(time))).rejects.toThrow('SEARCH_INDEX_RESTRICTED');
    expect((await reader.context())?.snapshot_id).toBe(first.snapshotId);
    await revokeIndex(db,Array.from({length:31},(_,i)=>i+2));await indexSnapshot(db,smaller,'sample',new Date(time));expect((await reader.search(q()))!.total).toBe(1);
  });
  it('does not leak data if eligibility changes between query execution and response validation',async()=>{
    await seed();const batch=db.batch.bind(db);let revoked=false;
    const racing=new CatalogReader({prepare:db.prepare.bind(db),batch:async<T>(...args:Parameters<D1Database['batch']>)=>{const r=await batch<T>(...args);if(!revoked){revoked=true;await revokeIndex(db,[1]);}return r;}} as D1Database,()=>new Date(time));
    expect(await racing.search(q())).toBeNull();expect(revoked).toBe(true);
  });
});
