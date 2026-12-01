import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { canonicalJson, changeReportSchema, recordHashes, repositoryAliasSchema, starRecordSchema } from './model.ts';
import type { ChangeReport, RepositoryAlias, StarRecord } from './model.ts';
import type { PageCache, PageReceipt, Restriction } from '../../providers/src/github.ts';

export type Run = { id: string; kind: 'legacy' | 'github'; source: string; state: 'running' | 'complete' | 'failed';
  attempt_id: string; started_at: string; completed_at: string | null; heartbeat_at: string;
  page_count: number; public_count: number; excluded_count: number; fingerprint: string | null;
  error_code: string | null; retry_at: string | null };
export type RunHandle = { id: string; attempt: string };
export type LegacyLink = { baselineCommit: string; path: string; line: number; column: number; githubId: number;
  role: 'catalog_entry' | 'supporting_link'; section: string | null; url: string; lineHash: string };
const STALE_RUN_MS = 20 * 60 * 1000;

export class ShadowStore {
  readonly db: D1Database;
  readonly now: () => Date;
  constructor(db: D1Database, now: () => Date = () => new Date()) { this.db = db; this.now = now; }

  private active(handle: RunHandle): D1PreparedStatement {
    return this.db.prepare("SELECT id FROM sync_runs WHERE id=? AND attempt_id=? AND state='running'").bind(handle.id, handle.attempt);
  }
  async assertActive(handle: RunHandle): Promise<void> {
    if (!(await this.active(handle).first())) throw new Error('RUN_LEASE_LOST');
  }
  async getRun(id: string): Promise<Run | null> { return this.db.prepare('SELECT * FROM sync_runs WHERE id=?').bind(id).first<Run>(); }

  async expireAbandonedRuns(): Promise<void> {
    const cutoff = new Date(this.now().getTime() - STALE_RUN_MS).toISOString();
    const time = this.now().toISOString();
    await this.db.batch([
      this.db.prepare("INSERT INTO run_events(run_id,event,event_at) SELECT id,'expired',? FROM sync_runs WHERE state='running' AND heartbeat_at<?").bind(time, cutoff),
      this.db.prepare("UPDATE sync_runs SET state='failed',error_code='RUN_ABANDONED',completed_at=? WHERE state='running' AND heartbeat_at<?").bind(time, cutoff),
    ]);
  }

  async start(id: string, kind: 'legacy' | 'github', source: string): Promise<RunHandle | null> {
    const time = this.now().toISOString(); const attempt = crypto.randomUUID();
    const old = await this.getRun(id);
    if (old?.state === 'complete') return null;
    if (old && (old.kind !== kind || old.source !== source)) throw new Error('RUN_ID_CONFLICT');
    if (old?.state === 'running' && Date.parse(old.heartbeat_at) > this.now().getTime() - STALE_RUN_MS) throw new Error('RUN_ACTIVE');
    if (!old) {
      if (kind === 'github' && await this.db.prepare("SELECT id FROM sync_runs WHERE kind='github' AND source=? AND state='running'").bind(source).first()) throw new Error('SOURCE_RUN_ACTIVE');
      await this.db.batch([
        this.db.prepare("INSERT INTO sync_runs(id,kind,source,state,attempt_id,started_at,heartbeat_at) VALUES(?,?,?,'running',?,?,?)").bind(id, kind, source, attempt, time, time),
        this.db.prepare("INSERT INTO run_events(run_id,event,event_at) VALUES(?,'started',?)").bind(id, time),
      ]);
    } else {
      // CAS + attempt fencing: a resumed process cannot accept writes from the old worker.
      const result = await this.db.prepare("UPDATE sync_runs SET state='running',attempt_id=?,attempts=attempts+1,started_at=?,heartbeat_at=?,completed_at=NULL,error_code=NULL,retry_at=NULL,page_count=0,public_count=0,excluded_count=0 WHERE id=? AND attempt_id=? AND state!='complete'")
        .bind(attempt, time, time, id, old.attempt_id).run();
      if (result.meta.changes !== 1) throw new Error('RUN_LEASE_LOST');
      await this.db.batch([
        this.db.prepare('DELETE FROM run_entries WHERE run_id=? AND EXISTS(SELECT 1 FROM sync_runs WHERE id=? AND attempt_id=?)').bind(id, id, attempt),
        this.db.prepare('DELETE FROM run_pages WHERE run_id=? AND EXISTS(SELECT 1 FROM sync_runs WHERE id=? AND attempt_id=?)').bind(id, id, attempt),
        this.db.prepare("INSERT INTO run_events(run_id,event,event_at) SELECT ?,'restarted',? WHERE EXISTS(SELECT 1 FROM sync_runs WHERE id=? AND attempt_id=?)").bind(id, time, id, attempt),
      ]);
    }
    return { id, attempt };
  }

  async addEntries(handle: RunHandle, input: StarRecord[], receipt?: PageReceipt): Promise<void> {
    await this.assertActive(handle);
    if (input.length > 100) throw new Error('BATCH_LIMIT');
    const rows = await Promise.all(input.map(async value => {
      const record = starRecordSchema.parse(value);
      return { record, hashes: await recordHashes(record) };
    }));
    const statements = [this.db.prepare(`INSERT INTO run_entries(run_id,github_id,full_name,record_json,metadata_hash,semantic_hash)
      SELECT ?,json_extract(value,'$.record.repository.id'),json_extract(value,'$.record.repository.fullName'),
      json_extract(value,'$.record'),json_extract(value,'$.hashes.metadata'),json_extract(value,'$.hashes.semantic')
      FROM json_each(?) WHERE EXISTS(SELECT 1 FROM sync_runs WHERE id=? AND attempt_id=? AND state='running')`)
      .bind(handle.id, canonicalJson(rows), handle.id, handle.attempt)];
    if (receipt) statements.push(this.db.prepare(`INSERT INTO run_pages(run_id,page,receipt_json)
      SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM sync_runs WHERE id=? AND attempt_id=? AND state='running')`)
      .bind(handle.id, receipt.page, canonicalJson(receipt), handle.id, handle.attempt));
    statements.push(this.db.prepare(`UPDATE sync_runs SET heartbeat_at=?,page_count=page_count+?,excluded_count=excluded_count+?
      WHERE id=? AND attempt_id=? AND state='running'`).bind(this.now().toISOString(), receipt ? 1 : 0, receipt?.excludedCount ?? 0, handle.id, handle.attempt));
    await this.db.batch(statements);
    await this.assertActive(handle);
  }

  async restrict(items: Restriction[], observedAt: string): Promise<void> {
    if (!items.length) return;
    // JOIN prevents persisting a newly encountered private identity.
    await this.db.prepare(`INSERT INTO visibility_restrictions(github_id,reason,observed_at)
      SELECT i.github_id,json_extract(j.value,'$.reason'),? FROM json_each(?) j
      JOIN repository_identities i ON i.github_id=json_extract(j.value,'$.id') WHERE 1
      ON CONFLICT(github_id) DO UPDATE SET reason=excluded.reason,observed_at=excluded.observed_at
      WHERE excluded.observed_at>=visibility_restrictions.observed_at`)
      .bind(observedAt, canonicalJson(items)).run();
  }

  async knownIds(): Promise<Set<number>> {
    const rows = await this.db.prepare('SELECT github_id FROM repository_identities').all<{ github_id: number }>();
    return new Set(rows.results.map(r => r.github_id));
  }

  async addLegacyIdentities(handle: RunHandle, identities: { id: number; nodeId: string }[]): Promise<void> {
    await this.assertActive(handle);
    for (let offset = 0; offset < identities.length; offset += 100) {
      await this.db.prepare(`INSERT INTO repository_identities(github_id,node_id,first_seen_at)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.nodeId'),? FROM json_each(?)
        WHERE EXISTS(SELECT 1 FROM sync_runs WHERE id=? AND attempt_id=? AND state='running')
        ON CONFLICT(github_id) DO NOTHING`).bind(this.now().toISOString(), canonicalJson(identities.slice(offset, offset + 100)), handle.id, handle.attempt).run();
    }
    await this.assertActive(handle);
  }

  async addLegacyLinks(handle: RunHandle, links: LegacyLink[]): Promise<void> {
    await this.assertActive(handle);
    for (let offset = 0; offset < links.length; offset += 100) {
      await this.db.prepare(`INSERT INTO legacy_links(baseline_commit,path,line,col,github_id,role,section,original_url,line_hash)
        SELECT json_extract(value,'$.baselineCommit'),json_extract(value,'$.path'),json_extract(value,'$.line'),json_extract(value,'$.column'),
        json_extract(value,'$.githubId'),json_extract(value,'$.role'),json_extract(value,'$.section'),json_extract(value,'$.url'),json_extract(value,'$.lineHash')
        FROM json_each(?) WHERE EXISTS(SELECT 1 FROM sync_runs WHERE id=? AND attempt_id=? AND state='running')
        ON CONFLICT(baseline_commit,path,line,col) DO NOTHING`).bind(canonicalJson(links.slice(offset, offset + 100)), handle.id, handle.attempt).run();
    }
    await this.assertActive(handle);
  }

  async complete(handle: RunHandle, count: number, fingerprint: string, report?: ChangeReport): Promise<void> {
    await this.assertActive(handle);
    const actual = await this.db.prepare('SELECT count(*) AS n FROM run_entries WHERE run_id=?').bind(handle.id).first<number>('n');
    if (count < 1 || actual !== count) throw new Error('CANDIDATE_COUNT_MISMATCH');
    const conflicts = await this.db.prepare(`SELECT count(*) AS n FROM run_entries e JOIN repository_identities i ON i.github_id=e.github_id
      WHERE e.run_id=? AND i.node_id!=json_extract(e.record_json,'$.repository.nodeId')`).bind(handle.id).first<number>('n');
    if (conflicts) throw new Error('IDENTITY_CONFLICT');
    const time = this.now().toISOString();
    const fence = "EXISTS(SELECT 1 FROM sync_runs WHERE id=? AND attempt_id=? AND state='running')";
    const statements = [
      this.db.prepare(`INSERT INTO repository_identities(github_id,node_id,first_seen_at)
        SELECT github_id,json_extract(record_json,'$.repository.nodeId'),? FROM run_entries WHERE run_id=? AND ${fence}
        ON CONFLICT(github_id) DO NOTHING`).bind(time, handle.id, handle.id, handle.attempt),
      this.db.prepare(`INSERT INTO repository_aliases(github_id,full_name,source_run,observed_at)
        SELECT github_id,full_name,run_id,? FROM run_entries WHERE run_id=? AND ${fence}
        ON CONFLICT(github_id,full_name) DO NOTHING`).bind(time, handle.id, handle.id, handle.attempt),
      this.db.prepare(`INSERT INTO discoveries(github_id,source,starred_at,first_seen_at)
        SELECT github_id,'github_star',json_extract(record_json,'$.starredAt'),? FROM run_entries WHERE run_id=? AND ${fence}
        ON CONFLICT(github_id) DO NOTHING`).bind(time, handle.id, handle.id, handle.attempt),
      this.db.prepare(`INSERT INTO run_events(run_id,event,event_at) SELECT ?,'completed',? WHERE ${fence}`).bind(handle.id, time, handle.id, handle.attempt),
    ];
    if (report) statements.push(this.db.prepare(`INSERT INTO run_reconciliation(run_id,report_json) SELECT ?,? WHERE ${fence}`)
      .bind(handle.id, canonicalJson(changeReportSchema.parse(report)), handle.id, handle.attempt));
    statements.push(this.db.prepare("UPDATE sync_runs SET state='complete',completed_at=?,heartbeat_at=?,public_count=?,fingerprint=? WHERE id=? AND attempt_id=? AND state='running'")
      .bind(time, time, count, fingerprint, handle.id, handle.attempt));
    await this.db.batch(statements);
    const result = await this.getRun(handle.id);
    if (result?.state !== 'complete' || result.attempt_id !== handle.attempt) throw new Error('RUN_LEASE_LOST');
  }

  async fail(handle: RunHandle, code: string, retryAt: string | null = null): Promise<void> {
    // Codes, never arbitrary exception messages or upstream error bodies.
    const safeCode = /^[A-Z_]{1,50}$/.test(code) ? code : 'INTERNAL_FAILURE';
    const time = this.now().toISOString();
    await this.db.batch([
      this.db.prepare("INSERT INTO run_events(run_id,event,event_at) SELECT ?,'failed',? WHERE EXISTS(SELECT 1 FROM sync_runs WHERE id=? AND attempt_id=? AND state='running')")
        .bind(handle.id, time, handle.id, handle.attempt),
      this.db.prepare("UPDATE sync_runs SET state='failed',error_code=?,retry_at=?,completed_at=?,heartbeat_at=? WHERE id=? AND attempt_id=? AND state='running'")
        .bind(safeCode, retryAt, time, time, handle.id, handle.attempt),
    ]);
  }

  async latest(kind?: 'legacy' | 'github'): Promise<Run | null> {
    return kind ? this.db.prepare("SELECT * FROM sync_runs WHERE state='complete' AND kind=? ORDER BY completed_at DESC,id DESC LIMIT 1").bind(kind).first<Run>()
      : this.db.prepare("SELECT * FROM sync_runs WHERE state='complete' ORDER BY completed_at DESC,id DESC LIMIT 1").first<Run>();
  }
  async entries(id: string): Promise<StarRecord[]> {
    const run = await this.getRun(id);
    if (run?.state !== 'complete') throw new Error('RUN_NOT_COMPLETE');
    const rows = await this.db.prepare('SELECT record_json FROM eligible_shadow_entries WHERE run_id=? ORDER BY github_id').bind(id).all<{ record_json: string }>();
    return rows.results.map(r => starRecordSchema.parse(JSON.parse(r.record_json)));
  }

  async discoveryHistory(): Promise<StarRecord[]> {
    // Internal reconciliation history must survive restrictions; candidate reads still apply the overlay.
    const rows = await this.db.prepare(`SELECT record_json FROM (
      SELECT e.record_json,ROW_NUMBER() OVER(PARTITION BY e.github_id ORDER BY r.completed_at DESC,r.id DESC) AS rank
      FROM run_entries e JOIN sync_runs r ON r.id=e.run_id JOIN discoveries d ON d.github_id=e.github_id
      WHERE r.state='complete'
    ) WHERE rank=1`).all<{ record_json: string }>();
    return rows.results.map(r => starRecordSchema.parse(JSON.parse(r.record_json)));
  }
  async discoveryAliases(): Promise<RepositoryAlias[]> {
    const rows = await this.db.prepare(`SELECT a.github_id AS githubId,a.full_name AS fullName
      FROM repository_aliases a JOIN sync_runs r ON r.id=a.source_run JOIN discoveries d ON d.github_id=a.github_id
      WHERE r.state='complete' ORDER BY a.github_id,a.full_name`).all<RepositoryAlias>();
    return rows.results.map(r => repositoryAliasSchema.parse(r));
  }
  async reconciliation(id: string): Promise<ChangeReport | null> {
    const row = await this.db.prepare("SELECT report_json FROM run_reconciliation WHERE run_id=? AND EXISTS(SELECT 1 FROM sync_runs WHERE id=? AND state='complete')")
      .bind(id, id).first<{ report_json: string }>();
    return row ? changeReportSchema.parse(JSON.parse(row.report_json)) : null;
  }
  async summary(): Promise<Record<string, unknown>> {
    const states = await this.db.prepare('SELECT kind,state,count(*) AS count FROM sync_runs GROUP BY kind,state').all();
    const counts = await this.db.prepare(`SELECT (SELECT count(*) FROM repository_identities) AS identities,
      (SELECT count(*) FROM discoveries) AS discoveries,(SELECT count(*) FROM legacy_links) AS legacy_links,
      (SELECT count(*) FROM visibility_restrictions) AS restricted_known_identities`).first();
    return { mode: 'shadow_only', states: states.results, counts, latestComplete: await this.latest(), publication: 'not_implemented' };
  }
}

export class D1PageCache implements PageCache {
  readonly db: D1Database;
  readonly now: () => Date;
  constructor(db: D1Database, now: () => Date = () => new Date()) { this.db = db; this.now = now; }
  async get(key: string): Promise<unknown> {
    const row = await this.db.prepare('SELECT payload_json FROM page_cache WHERE cache_key=? AND saved_at>=?')
      .bind(key, new Date(this.now().getTime() - 86_400_000).toISOString()).first<{ payload_json: string }>();
    if (!row) return undefined;
    try { return JSON.parse(row.payload_json) as unknown; } catch { return { invalid: true }; }
  }
  async put(key: string, page: Parameters<PageCache['put']>[1]): Promise<void> {
    await this.db.prepare('INSERT INTO page_cache(cache_key,payload_json,saved_at) VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET payload_json=excluded.payload_json,saved_at=excluded.saved_at')
      .bind(key, canonicalJson(page), this.now().toISOString()).run();
  }
  async prune(): Promise<void> {
    await this.db.prepare('DELETE FROM page_cache WHERE saved_at<?').bind(new Date(this.now().getTime() - 86_400_000).toISOString()).run();
  }
}
