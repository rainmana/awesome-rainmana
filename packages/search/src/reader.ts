import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { hash } from '../../catalog/src/model.ts';
import { publicRepositorySchema } from '../../publication/src/snapshot.ts';
import type { PublicRepository } from '../../publication/src/snapshot.ts';
import { cursorFor, matchExpression, PAGE_SIZE, querySchema, readCursor } from './query.ts';
import type { SearchQuery } from './query.ts';
import { ftsTable } from './fts.ts';

export type CatalogContext = { snapshot_id:string; revision:number; epoch:number; kind:'catalog'|'sample'; expected_count:number; source_at:number; expires_at:number };
export type Facet = { label:string; count:number };
export type Results = { context:CatalogContext; repositories:PublicRepository[]; total:number; offset:number; next:string|null; previous:string|null; languages:Facet[]; topics:Facet[] };
const same = (a:CatalogContext|null,b:CatalogContext|null) => a !== null && b !== null && a.snapshot_id===b.snapshot_id && a.revision===b.revision && a.epoch===b.epoch;
export class CatalogReader {
  readonly db:D1Database; readonly now:()=>Date;
  constructor(db:D1Database,now:()=>Date=()=>new Date()) { this.db=db; this.now=now; }
  async context():Promise<CatalogContext|null> {
    return this.db.prepare(`SELECT h.snapshot_id,h.revision,h.epoch,v.kind,v.expected_count,v.source_at,v.expires_at FROM catalog_head h JOIN catalog_versions v ON v.snapshot_id=h.snapshot_id
      WHERE h.id=1 AND v.state='ready' AND v.expires_at>=? AND v.source_at<=?
      AND NOT EXISTS(SELECT 1 FROM catalog_rows r JOIN catalog_revocations x ON x.repository_id=r.repository_id WHERE r.snapshot_id=h.snapshot_id)`)
      .bind(this.now().getTime(),this.now().getTime()).first<CatalogContext>();
  }
  async isCurrent(context:CatalogContext):Promise<boolean> { return same(context,await this.context()); }
  private async project(rows:Record<string,unknown>[]):Promise<PublicRepository[]> {
    return Promise.all(rows.map(async row => {
      const r=publicRepositorySchema.parse(JSON.parse(row.record_json as string));
      if (r.id!==row.repository_id || await hash(r)!==row.record_hash || r.url.toLowerCase()!==`https://github.com/${r.fullName}`.toLowerCase()) throw new Error('INVALID_SEARCH_RECORD'); return r;
    }));
  }
  async detail(id:number):Promise<{context:CatalogContext;repository:PublicRepository}|null> {
    if (!Number.isSafeInteger(id)||id<=0) return null; const context=await this.context(); if (!context) return null;
    const row=await this.db.prepare('SELECT repository_id,record_json,record_hash FROM catalog_rows WHERE snapshot_id=? AND repository_id=?').bind(context.snapshot_id,id).first<Record<string,unknown>>();
    if (!row) return null; const repository=(await this.project([row]))[0]!;
    return await this.isCurrent(context) ? {context,repository} : null;
  }
  async search(value:SearchQuery):Promise<Results|null> {
    const query=querySchema.parse(value); const context=await this.context(); if (!context) return null;
    const offset=await readCursor(query,context.snapshot_id); const match=matchExpression(query.q);
    const fts=ftsTable(context.snapshot_id);
    const from=`catalog_rows r${match?` JOIN ${fts} ON ${fts}.rowid=r.row_id`:''}`;
    const filter=(omit?:'language'|'topic') => {
      const clauses=['r.snapshot_id=?']; const params: (string|number)[]=[context.snapshot_id];
      if (match) { clauses.push(`${fts} MATCH ?`); params.push(match); }
      if (query.language && omit!=='language') { clauses.push("coalesce(r.language,'Unknown')=?"); params.push(query.language); }
      if (query.topic && omit!=='topic') { clauses.push('EXISTS(SELECT 1 FROM json_each(r.topics_json) WHERE value=?)'); params.push(query.topic); }
      if (query.archived==='active') clauses.push('coalesce(r.archived,0)=0');
      return {sql:clauses.join(' AND '),params};
    };
    const all=filter(); const language=filter('language'); const topic=filter('topic');
    const sort={ relevance:`CASE WHEN r.name=? OR r.short_name=? THEN 0 ELSE 1 END,${match?`bm25(${fts},8.0,1.0,3.0),`:''}coalesce(r.discovered_at,0) DESC,r.repository_id`,
      newest:'coalesce(r.discovered_at,0) DESC,r.repository_id', updated:'coalesce(r.updated_at,0) DESC,r.repository_id',stars:'coalesce(r.stars,-1) DESC,r.repository_id' }[query.sort];
    const rows=this.db.prepare(`SELECT r.repository_id,r.record_json,r.record_hash FROM ${from} WHERE ${all.sql} ORDER BY ${sort} LIMIT ? OFFSET ?`)
      .bind(...all.params,...(query.sort==='relevance'?[query.q.toLowerCase(),query.q.toLowerCase()]:[]),PAGE_SIZE,offset);
    const statements:D1PreparedStatement[]=[rows,
      this.db.prepare(`SELECT count(*) AS count FROM ${from} WHERE ${all.sql}`).bind(...all.params),
      this.db.prepare(`SELECT coalesce(r.language,'Unknown') AS label,count(*) AS count FROM ${from} WHERE ${language.sql} GROUP BY label ORDER BY count DESC,label LIMIT 200`).bind(...language.params),
      this.db.prepare(`SELECT j.value AS label,count(*) AS count FROM ${from} JOIN json_each(r.topics_json) j WHERE ${topic.sql} GROUP BY label ORDER BY count DESC,label LIMIT 50`).bind(...topic.params)];
    const result=await this.db.batch<Record<string,unknown>>(statements); const repositories=await this.project(result[0]!.results); const total=Number(result[1]!.results[0]!.count);
    if (!(await this.isCurrent(context))) return null;
    return {context,repositories,total,offset,next:offset+PAGE_SIZE<total&&offset+PAGE_SIZE<=9980?await cursorFor(query,context.snapshot_id,offset+PAGE_SIZE):null,
      previous:offset>0?await cursorFor(query,context.snapshot_id,offset-PAGE_SIZE):null,languages:result[2]!.results as Facet[],topics:result[3]!.results as Facet[]};
  }
}
