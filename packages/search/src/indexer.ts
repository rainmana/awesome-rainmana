import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { canonicalJson, githubId, hash } from '../../catalog/src/model.ts';
import { FRESHNESS_MS, validateSnapshot } from '../../publication/src/snapshot.ts';
import { ftsTable } from './fts.ts';

/** Trusted local writer; never imported into web routes. Input must come through the release guard. */
export async function indexSnapshot(db: D1Database, value: unknown, kind: 'catalog' | 'sample', now = new Date()): Promise<string> {
  z.enum(['catalog','sample']).parse(kind); const snapshot = await validateSnapshot(value, now); const id = snapshot.snapshotId;
  const before = await db.prepare('SELECT revision,epoch FROM catalog_head WHERE id=1').first<{revision:number;epoch:number}>();
  if (!before) throw new Error('SEARCH_SCHEMA_REQUIRED');
  if (await db.prepare('SELECT count(*) AS n FROM catalog_versions WHERE kind<>?').bind(kind).first<number>('n')) throw new Error('INDEX_KIND_MISMATCH');
  const expires = Math.min(Date.parse(snapshot.source.completedAt), ...snapshot.repositories.flatMap(r => [Date.parse(r.observedAt),Date.parse(r.visibilityObservedAt)])) + FRESHNESS_MS;
  await db.prepare("INSERT INTO catalog_versions(snapshot_id,kind,state,source_at,expires_at,expected_count) VALUES(?,?,'building',?,?,?) ON CONFLICT DO NOTHING")
    .bind(id, kind, Date.parse(snapshot.source.completedAt), expires, snapshot.repositories.length).run();
  if (await db.prepare('SELECT kind FROM catalog_versions WHERE snapshot_id=?').bind(id).first('kind') !== kind) throw new Error('INDEX_KIND_MISMATCH');
  // FTS5 BM25 statistics cover the entire virtual table. Each immutable version needs its own corpus.
  const fts=ftsTable(id);
  await db.prepare(`CREATE VIRTUAL TABLE IF NOT EXISTS ${fts} USING fts5(name,description,topics,tokenize='unicode61 remove_diacritics 2')`).run();
  for (const r of snapshot.repositories) {
    await db.batch([
      db.prepare(`INSERT INTO catalog_rows(snapshot_id,repository_id,name,short_name,description,language,topics_json,stars,discovered_at,updated_at,archived,record_json,record_hash)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM catalog_versions WHERE snapshot_id=? AND state='building')
        ON CONFLICT(snapshot_id,repository_id) DO NOTHING`).bind(id,r.id,r.fullName.toLowerCase(),r.fullName.split('/')[1]!.toLowerCase(),r.description.text ?? '',r.language,canonicalJson(r.topics),r.stars,
        r.discovery.starredAt ? Date.parse(r.discovery.starredAt) : null,r.updatedAt ? Date.parse(r.updatedAt) : null,r.archived === null ? null : Number(r.archived),canonicalJson(r),await hash(r),id),
      db.prepare(`INSERT INTO ${fts}(rowid,name,description,topics) SELECT row_id,name,description,topics_json FROM catalog_rows
        WHERE snapshot_id=? AND repository_id=? AND row_id NOT IN (SELECT rowid FROM ${fts})
        AND EXISTS(SELECT 1 FROM catalog_versions WHERE snapshot_id=? AND state='building')`).bind(id,r.id,id),
    ]);
  }
  const rows = await db.prepare('SELECT repository_id,record_json,record_hash FROM catalog_rows WHERE snapshot_id=? ORDER BY repository_id').bind(id).all<{ repository_id:number;record_json:string;record_hash:string }>();
  if (canonicalJson(rows.results.map(r => JSON.parse(r.record_json))) !== canonicalJson(snapshot.repositories)
    || rows.results.some((r,i) => r.repository_id !== snapshot.repositories[i]?.id)
    || (await db.prepare(`SELECT count(*) AS n FROM ${fts} f JOIN catalog_rows r ON r.row_id=f.rowid WHERE r.snapshot_id=?`).bind(id).first('n')) !== rows.results.length) throw new Error('INCOMPLETE_SEARCH_INDEX');
  await db.prepare("UPDATE catalog_versions SET state='ready' WHERE snapshot_id=?").bind(id).run();
  const result = await db.prepare(`UPDATE catalog_head SET snapshot_id=?,revision=revision+1 WHERE id=1 AND revision=? AND epoch=?
    AND EXISTS(SELECT 1 FROM catalog_versions WHERE snapshot_id=? AND state='ready' AND expires_at>=?)
    AND NOT EXISTS(SELECT 1 FROM catalog_rows r JOIN catalog_revocations v ON v.repository_id=r.repository_id WHERE r.snapshot_id=?)
    AND NOT EXISTS(SELECT 1 FROM catalog_rows old WHERE old.snapshot_id=catalog_head.snapshot_id
      AND NOT EXISTS(SELECT 1 FROM catalog_rows next WHERE next.snapshot_id=? AND next.repository_id=old.repository_id)
      AND NOT EXISTS(SELECT 1 FROM catalog_revocations v WHERE v.repository_id=old.repository_id))
    AND NOT EXISTS(SELECT 1 FROM catalog_versions prior WHERE prior.snapshot_id=catalog_head.snapshot_id AND prior.source_at>?)`)
    .bind(id,before.revision,before.epoch,id,now.getTime(),id,id,Date.parse(snapshot.source.completedAt)).run();
  if (result.meta.changes !== 1) throw new Error('SEARCH_INDEX_RESTRICTED'); return id;
}
export async function revokeIndex(db: D1Database, values: number[]): Promise<void> {
  const ids = [...new Set(z.array(githubId).max(50000).parse(values))]; if (!ids.length) return;
  await db.batch([db.prepare('INSERT INTO catalog_revocations SELECT value FROM json_each(?) WHERE 1 ON CONFLICT DO NOTHING').bind(canonicalJson(ids)),
    db.prepare('UPDATE catalog_head SET epoch=epoch+1 WHERE id=1 AND changes()>0')]);
}
