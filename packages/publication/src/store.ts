import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { canonicalJson, githubId, hash } from '../../catalog/src/model.ts';
import { sha256 } from '../../ontology/src/ontology.ts';
import { FRESHNESS_MS, ids, validateSnapshot } from './snapshot.ts';
import { manifestSchema, renderBundle } from './exports.ts';
import type { Bundle } from './exports.ts';

type Candidate = { snapshot_id: string; header_json: string; manifest_json: string; manifest_hash: string; expected_count: number; expires_at: number; state: string };
export type Head = { revision: number; snapshot_id: string | null };
const targetSchema = z.enum(['github_dry_run', 'website_dry_run']);
/** Local simulation only. No HTTP, network transport, credential or production binding is present. */
export class LocalReleaseStore {
  readonly db: D1Database; readonly now: () => Date;
  constructor(db: D1Database, now: () => Date = () => new Date()) { this.db = db; this.now = now; }
  async stage(value: unknown): Promise<string> {
    const snapshot = await validateSnapshot(value, this.now()); const bundle = await renderBundle(snapshot, this.now());
    const { repositories, ...header } = snapshot; const key = snapshot.snapshotId;
    const expires = Math.min(Date.parse(snapshot.source.completedAt), ...repositories.flatMap(r => [Date.parse(r.observedAt), Date.parse(r.visibilityObservedAt)])) + FRESHNESS_MS;
    await this.db.prepare(`INSERT INTO public_candidates(snapshot_id,header_json,manifest_json,manifest_hash,expected_count,expires_at,state)
      VALUES(?,?,?,?,?,?,'building') ON CONFLICT(snapshot_id) DO NOTHING`)
      .bind(key, canonicalJson(header), canonicalJson(bundle.manifest), await hash(bundle.manifest), repositories.length, expires).run();
    for (let i = 0; i < repositories.length; i += 10) {
      await this.db.prepare(`INSERT INTO public_candidate_rows(snapshot_id,repository_id,record_json)
        SELECT ?,json_extract(value,'$.id'),value FROM json_each(?)
        WHERE EXISTS(SELECT 1 FROM public_candidates WHERE snapshot_id=? AND state='building')
        ON CONFLICT(snapshot_id,repository_id) DO NOTHING`).bind(key, canonicalJson(repositories.slice(i, i + 10)), key).run();
    }
    const loaded = await this.load(key, true); if (!loaded) throw new Error('CANDIDATE_INVALID_OR_RESTRICTED');
    await this.db.prepare("UPDATE public_candidates SET state='ready' WHERE snapshot_id=? AND expected_count=(SELECT count(*) FROM public_candidate_rows WHERE snapshot_id=?)")
      .bind(key, key).run();
    return key;
  }
  private async load(keyValue: string, building = false): Promise<Bundle | null> {
    const key = sha256.parse(keyValue);
    const startEpoch = await this.db.prepare('SELECT revision FROM eligibility_epoch WHERE id=1').first<number>('revision');
    const [candidate, records, revoked] = await this.db.batch<Record<string, unknown>>([
      this.db.prepare('SELECT * FROM public_candidates WHERE snapshot_id=?').bind(key),
      this.db.prepare('SELECT repository_id,record_json FROM public_candidate_rows WHERE snapshot_id=? ORDER BY repository_id').bind(key),
      this.db.prepare('SELECT count(*) AS count FROM public_candidate_rows r JOIN public_revocations v ON v.repository_id=r.repository_id WHERE r.snapshot_id=?').bind(key),
    ]);
    const c = candidate?.results[0] as Candidate | undefined;
    if (!c || (!building && c.state !== 'ready') || c.expires_at < this.now().getTime() || revoked?.results[0]?.count !== 0 || records?.results.length !== c.expected_count) return null;
    try {
      const repositories = records.results.map(row => {
        const record = JSON.parse(row.record_json as string) as { id?: unknown };
        if (record.id !== row.repository_id) throw new Error('STORED_IDENTITY_MISMATCH'); return record;
      });
      const snapshot = await validateSnapshot({ ...JSON.parse(c.header_json), repositories }, this.now());
      if (snapshot.snapshotId !== key) return null;
      const bundle = await renderBundle(snapshot, this.now()); const manifest = manifestSchema.parse(JSON.parse(c.manifest_json));
      if (await hash(manifest) !== c.manifest_hash || canonicalJson(bundle.manifest) !== canonicalJson(manifest)) return null;
      const endEpoch = await this.db.prepare('SELECT revision FROM eligibility_epoch WHERE id=1').first<number>('revision');
      if (startEpoch !== endEpoch || c.expires_at < this.now().getTime()) return null;
      return bundle;
    } catch { return null; }
  }
  async readBundle(key: string): Promise<Bundle | null> { return this.load(key); }
  async revoke(values: number[]): Promise<void> {
    const revoked = ids(z.array(githubId).max(50000).parse(values)); if (!revoked.length) return;
    await this.db.batch([
      this.db.prepare('INSERT INTO public_revocations(repository_id) SELECT value FROM json_each(?) WHERE 1 ON CONFLICT DO NOTHING').bind(canonicalJson(revoked)),
      this.db.prepare('UPDATE eligibility_epoch SET revision=revision+1 WHERE id=1 AND changes()>0'),
    ]);
  }
  async recordTarget(keyValue: string, targetValue: string, state: 'verified' | 'failed', manifestHash: string): Promise<void> {
    const key = sha256.parse(keyValue); const target = targetSchema.parse(targetValue); z.enum(['verified','failed']).parse(state); sha256.parse(manifestHash);
    const bundle = await this.readBundle(key); if (!bundle || await hash(bundle.manifest) !== manifestHash) throw new Error('TARGET_ARTIFACT_MISMATCH');
    await this.db.prepare(`INSERT INTO simulated_targets(snapshot_id,target,state,manifest_hash) VALUES(?,?,?,?)
      ON CONFLICT(snapshot_id,target) DO UPDATE SET state=excluded.state,manifest_hash=excluded.manifest_hash`).bind(key, target, state, manifestHash).run();
  }
  async head(): Promise<Head> { return (await this.db.prepare('SELECT revision,snapshot_id FROM local_publication_head WHERE id=1').first<Head>())!; }
  async current(): Promise<Bundle | null> { const head = await this.head(); return head.snapshot_id ? this.readBundle(head.snapshot_id) : null; }
  async activate(keyValue: string, expectedRevision: number): Promise<Head> {
    const key = sha256.parse(keyValue); z.number().int().nonnegative().parse(expectedRevision);
    const epoch = await this.db.prepare('SELECT revision FROM eligibility_epoch WHERE id=1').first<number>('revision');
    const bundle = await this.readBundle(key); if (!bundle) throw new Error('CANDIDATE_INVALID_OR_RESTRICTED');
    const time = this.now(); const manifestHash = await hash(bundle.manifest);
    const result = await this.db.batch([
      this.db.prepare(`INSERT INTO local_release_events(revision,snapshot_id,previous_snapshot_id,event_at)
        SELECT revision+1,?,snapshot_id,? FROM local_publication_head WHERE id=1 AND revision=?
        AND EXISTS(SELECT 1 FROM public_candidates WHERE snapshot_id=? AND state='ready' AND manifest_hash=? AND expires_at>=?)
        AND (SELECT revision FROM eligibility_epoch WHERE id=1)=?
        AND NOT EXISTS(SELECT 1 FROM public_candidate_rows r JOIN public_revocations v ON v.repository_id=r.repository_id WHERE r.snapshot_id=?)
        AND NOT EXISTS(SELECT 1 FROM public_candidate_rows old WHERE old.snapshot_id=local_publication_head.snapshot_id
          AND NOT EXISTS(SELECT 1 FROM public_candidate_rows next WHERE next.snapshot_id=? AND next.repository_id=old.repository_id)
          AND NOT EXISTS(SELECT 1 FROM public_revocations v WHERE v.repository_id=old.repository_id))
        AND (SELECT count(*) FROM simulated_targets WHERE snapshot_id=? AND state='verified' AND manifest_hash=?)=2`)
        .bind(key, time.toISOString(), expectedRevision, key, manifestHash, time.getTime(), epoch, key, key, key, manifestHash),
      this.db.prepare(`UPDATE local_publication_head SET revision=revision+1,snapshot_id=? WHERE id=1 AND revision=?
        AND EXISTS(SELECT 1 FROM local_release_events WHERE revision=? AND snapshot_id=?)`).bind(key, expectedRevision, expectedRevision + 1, key),
    ]);
    if (result[0]?.meta.changes !== 1 || result[1]?.meta.changes !== 1) throw new Error('ACTIVATION_CONFLICT_OR_UNVERIFIED_TARGET');
    return this.head();
  }
  async summary() {
    const head = await this.head(); const serving = await this.current();
    return { mode: 'local_simulation', head, readable: serving !== null,
      candidates: (await this.db.prepare('SELECT state,count(*) AS count FROM public_candidates GROUP BY state ORDER BY state').all()).results,
      targets: (await this.db.prepare('SELECT target,state,count(*) AS count FROM simulated_targets GROUP BY target,state ORDER BY target,state').all()).results };
  }
}
