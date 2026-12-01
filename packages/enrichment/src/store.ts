import type { D1Database } from '@cloudflare/workers-types';
import { canonicalJson, hash } from '../../catalog/src/model.ts';
import { recipeSchema, validateEvidence } from '../../classification/src/contracts.ts';
import type { Evidence, Recipe } from '../../classification/src/contracts.ts';
import { sha256 } from '../../ontology/src/ontology.ts';
import { descriptionKey, DISABLED_POLICY, draftSchema, inputReservation, LEASE_MS, policySchema, usageSchema, validateDraft } from './contracts.ts';
import type { DescriptionDraft, Policy, Usage } from './contracts.ts';

export type Job = { job_key: string; repository_id: number; evidence_json: string; recipe_json: string; state: string; attempts: number;
  available_at: string; lease_id: string | null; lease_until: string | null; error_code: string | null };
export type Lease = { jobKey: string; leaseId: string; evidence: Evidence; recipe: Recipe };
export class EnrichmentStore {
  readonly db: D1Database; readonly policy: Policy; readonly now: () => Date;
  constructor(db: D1Database, policy: Policy = DISABLED_POLICY, now: () => Date = () => new Date()) {
    this.db = db; this.policy = policySchema.parse(policy); this.now = now;
  }
  async initialize(): Promise<void> {
    const policyHash = await hash(this.policy);
    await this.db.prepare('INSERT INTO enrichment_policy(id,policy_hash,policy_json) VALUES(1,?,?) ON CONFLICT(id) DO NOTHING')
      .bind(policyHash, canonicalJson(this.policy)).run();
    if (await this.db.prepare('SELECT policy_hash FROM enrichment_policy WHERE id=1').first('policy_hash') !== policyHash) throw new Error('POLICY_MIGRATION_REQUIRED');
  }
  async stage(value: unknown, recipeValue: unknown): Promise<string> {
    const evidence = await validateEvidence(value); const recipe = recipeSchema.parse(recipeValue);
    const id = evidence.repository.repository.id; const key = await descriptionKey(evidence, recipe);
    if (await this.db.prepare('SELECT repository_id FROM enrichment_restrictions WHERE repository_id=?').bind(id).first()) throw new Error('REPOSITORY_RESTRICTED');
    await this.db.batch([
      this.db.prepare(`INSERT INTO description_jobs(job_key,repository_id,evidence_json,recipe_json,state,available_at)
        VALUES(?,?,?,?,'queued',?) ON CONFLICT(job_key) DO NOTHING`).bind(key, id, canonicalJson(evidence), canonicalJson(recipe), this.now().toISOString()),
      this.db.prepare(`INSERT INTO description_targets(repository_id,job_key,source_observed_at) VALUES(?,?,?)
        ON CONFLICT(repository_id) DO UPDATE SET job_key=excluded.job_key,source_observed_at=excluded.source_observed_at
        WHERE excluded.source_observed_at>=description_targets.source_observed_at`).bind(id, key, evidence.repository.repository.observedAt),
      // Returning to a previously accepted input reuses its immutable draft without another call.
      this.db.prepare(`INSERT INTO description_current(repository_id,revision_id)
        SELECT r.repository_id,r.id FROM description_revisions r JOIN description_targets t ON t.job_key=r.job_key
        WHERE r.job_key=? AND NOT EXISTS(SELECT 1 FROM enrichment_restrictions WHERE repository_id=r.repository_id)
        ON CONFLICT(repository_id) DO UPDATE SET revision_id=excluded.revision_id`).bind(key),
    ]);
    return key;
  }
  async get(key: string): Promise<Job | null> {
    return this.db.prepare('SELECT * FROM description_jobs WHERE job_key=?').bind(sha256.parse(key)).first<Job>();
  }
  private async validateLease(lease: Lease): Promise<void> {
    const job = await this.get(lease.jobKey);
    if (!job || canonicalJson(lease.evidence) !== job.evidence_json || canonicalJson(lease.recipe) !== job.recipe_json) throw new Error('LEASE_INPUT_MISMATCH');
  }
  async expire(): Promise<void> {
    const time = this.now().toISOString();
    await this.db.batch([
      this.db.prepare("UPDATE description_jobs SET state=CASE WHEN EXISTS(SELECT 1 FROM enrichment_attempts a WHERE a.lease_id=description_jobs.lease_id AND a.state='reserved') THEN CASE WHEN attempts<? THEN 'retry_wait' ELSE 'failed' END ELSE 'blocked' END,error_code='LEASE_EXPIRED' WHERE state='leased' AND lease_until<=?").bind(this.policy.attempts, time),
      this.db.prepare("UPDATE enrichment_attempts SET charged_micros=CASE WHEN state='reserved' THEN 0 ELSE charged_micros END,state=CASE WHEN state='reserved' THEN 'released' ELSE 'uncertain' END WHERE state IN ('reserved','dispatched') AND lease_until<=?").bind(time),
    ]);
  }
  async claim(key: string): Promise<Lease | null> {
    if (this.policy.mode === 'disabled') return null;
    await this.initialize(); await this.expire();
    const job = await this.get(key); if (!job) return null;
    const evidence = await validateEvidence(JSON.parse(job.evidence_json)); const recipe = recipeSchema.parse(JSON.parse(job.recipe_json));
    if (await descriptionKey(evidence, recipe) !== key || inputReservation(evidence) > this.policy.inputTokens) return null;
    const time = this.now().toISOString(); const leaseId = crypto.randomUUID(); const until = new Date(this.now().getTime() + LEASE_MS).toISOString();
    const p = this.policy; const cost = p.inputTokens * p.inputMicrosPerToken + p.outputTokens * p.outputMicrosPerToken;
    const results = await this.db.batch([
      this.db.prepare(`UPDATE description_jobs SET state='leased',attempts=attempts+1,lease_id=?,lease_until=?,error_code=NULL
        WHERE job_key=? AND state IN ('queued','retry_wait','stale') AND available_at<=? AND attempts<?
        AND EXISTS(SELECT 1 FROM description_targets t WHERE t.repository_id=description_jobs.repository_id AND t.job_key=description_jobs.job_key)
        AND NOT EXISTS(SELECT 1 FROM enrichment_restrictions WHERE repository_id=description_jobs.repository_id)
        AND EXISTS(SELECT 1 FROM enrichment_policy WHERE id=1 AND policy_hash=? AND accounting_hold=0)
        AND (SELECT count(*) FROM enrichment_attempts WHERE state IN ('reserved','dispatched','uncertain'))<?
        AND (SELECT coalesce(sum(charged_micros),0) FROM enrichment_attempts WHERE substr(reserved_at,1,10)=? OR substr(settled_at,1,10)=? OR state IN ('reserved','dispatched','uncertain')) + ? <= ?
        AND (SELECT coalesce(sum(charged_micros),0) FROM enrichment_attempts WHERE substr(reserved_at,1,7)=? OR substr(settled_at,1,7)=? OR state IN ('reserved','dispatched','uncertain')) + ? <= ?
        AND (SELECT coalesce(sum(charged_micros),0) FROM enrichment_attempts) + ? <= ?`)
        .bind(leaseId, until, key, time, p.attempts, await hash(p), p.concurrency, time.slice(0,10), time.slice(0,10), cost, p.dailyMicros,
          time.slice(0,7), time.slice(0,7), cost, p.monthlyMicros, cost, p.bootstrapMicros),
      this.db.prepare(`INSERT INTO enrichment_attempts(lease_id,job_key,reserved_at,lease_until,reserved_micros,charged_micros,state)
        SELECT ?,?,?,?,?,?,'reserved' WHERE EXISTS(SELECT 1 FROM description_jobs WHERE job_key=? AND lease_id=? AND state='leased')`)
        .bind(leaseId, key, time, until, cost, cost, key, leaseId),
    ]);
    return results[0]?.meta.changes === 1 ? { jobKey: key, leaseId, evidence, recipe } : null;
  }
  async dispatch(lease: Lease): Promise<boolean> {
    await this.validateLease(lease);
    const result = await this.db.prepare(`UPDATE enrichment_attempts SET state='dispatched' WHERE lease_id=? AND state='reserved' AND lease_until>?
      AND EXISTS(SELECT 1 FROM description_jobs j JOIN description_targets t ON t.job_key=j.job_key
        WHERE j.job_key=? AND j.lease_id=? AND j.state='leased')
      AND NOT EXISTS(SELECT 1 FROM enrichment_restrictions WHERE repository_id=?)
      AND EXISTS(SELECT 1 FROM enrichment_policy WHERE id=1 AND accounting_hold=0)`)
      .bind(lease.leaseId, this.now().toISOString(), lease.jobKey, lease.leaseId, lease.evidence.repository.repository.id).run();
    return result.meta.changes === 1;
  }
  async uncertain(lease: Lease): Promise<void> {
    await this.db.batch([
      this.db.prepare("UPDATE enrichment_attempts SET state='uncertain' WHERE lease_id=? AND state='dispatched'").bind(lease.leaseId),
      this.db.prepare("UPDATE description_jobs SET state='blocked',error_code='ACCOUNTING_UNCERTAIN' WHERE job_key=? AND lease_id=? AND state='leased'").bind(lease.jobKey, lease.leaseId),
    ]);
  }
  async settle(lease: Lease, usageValue: Usage, draftValue: DescriptionDraft | null, retryable: boolean): Promise<boolean> {
    await this.validateLease(lease);
    const usage = usageSchema.parse(usageValue); const draft = draftValue === null ? null : await validateDraft(draftValue, lease.evidence, lease.recipe);
    const p = this.policy; const cost = usage.inputTokens * p.inputMicrosPerToken + usage.outputTokens * p.outputMicrosPerToken;
    const over = usage.inputTokens > p.inputTokens || usage.outputTokens > p.outputTokens;
    const time = this.now().toISOString(); const revision = draft ? await hash(draft) : '';
    // Usage may settle once even after expiry. Expired/stale leases can never promote drafts.
    const live = `EXISTS(SELECT 1 FROM description_jobs j JOIN description_targets t ON t.job_key=j.job_key
      JOIN enrichment_attempts a ON a.lease_id=j.lease_id WHERE j.job_key=? AND j.lease_id=? AND j.state='leased'
      AND j.lease_until>? AND a.state='dispatched' AND NOT EXISTS(SELECT 1 FROM enrichment_restrictions WHERE repository_id=j.repository_id))`;
    const args = [lease.jobKey, lease.leaseId, time];
    const results = await this.db.batch([
      this.db.prepare(`INSERT INTO description_revisions(id,repository_id,job_key,draft_json,evidence_json,usage_json,accepted_at)
        SELECT ?,?,?,?,?,?,? WHERE ?=1 AND ${live} ON CONFLICT(job_key) DO NOTHING`)
        .bind(revision, lease.evidence.repository.repository.id, lease.jobKey, canonicalJson(draft), canonicalJson(lease.evidence), canonicalJson(usage), time, draft !== null && !over ? 1 : 0, ...args),
      this.db.prepare(`INSERT INTO description_current(repository_id,revision_id) SELECT ?,? WHERE ?=1 AND ${live}
        ON CONFLICT(repository_id) DO UPDATE SET revision_id=excluded.revision_id`)
        .bind(lease.evidence.repository.repository.id, revision, draft !== null && !over ? 1 : 0, ...args),
      this.db.prepare(`UPDATE description_jobs SET state=CASE WHEN ?=1 THEN 'blocked'
        WHEN lease_until<=? THEN 'blocked'
        WHEN NOT EXISTS(SELECT 1 FROM description_targets t WHERE t.job_key=description_jobs.job_key) THEN 'stale'
        WHEN EXISTS(SELECT 1 FROM enrichment_restrictions WHERE repository_id=description_jobs.repository_id) THEN 'blocked'
        WHEN ?=1 THEN 'complete' WHEN ?=1 AND attempts<? THEN 'retry_wait' ELSE 'failed' END,
        available_at=?,error_code=CASE WHEN ?=1 THEN 'ACCOUNTING_OVER_LIMIT' WHEN ?=1 THEN NULL ELSE 'PROVIDER_RESULT_REJECTED' END
        WHERE job_key=? AND lease_id=? AND state='leased'
        AND EXISTS(SELECT 1 FROM enrichment_attempts WHERE lease_id=? AND state='dispatched')`)
        .bind(over ? 1 : 0, time, draft !== null ? 1 : 0, retryable ? 1 : 0, p.attempts, new Date(this.now().getTime() + 1000).toISOString(), over ? 1 : 0, draft !== null ? 1 : 0, lease.jobKey, lease.leaseId, lease.leaseId),
      this.db.prepare(`UPDATE enrichment_policy SET accounting_hold=1 WHERE id=1 AND ?=1
        AND EXISTS(SELECT 1 FROM enrichment_attempts WHERE lease_id=? AND state IN ('dispatched','uncertain'))`).bind(over ? 1 : 0, lease.leaseId),
      this.db.prepare(`UPDATE enrichment_attempts SET state='settled',charged_micros=?,input_tokens=?,output_tokens=?,settled_at=?
        WHERE lease_id=? AND state IN ('dispatched','uncertain')`).bind(cost, usage.inputTokens, usage.outputTokens, time, lease.leaseId),
    ]);
    return results[1]?.meta.changes === 1;
  }
  async restrict(repositoryId: number): Promise<void> {
    await this.db.batch([
      this.db.prepare('INSERT INTO enrichment_restrictions(repository_id) VALUES(?) ON CONFLICT DO NOTHING').bind(repositoryId),
      this.db.prepare("UPDATE description_jobs SET state='blocked',error_code='REPOSITORY_RESTRICTED' WHERE repository_id=?").bind(repositoryId),
    ]);
  }
  async current(repositoryId: number): Promise<{ draft: DescriptionDraft; matchesTarget: boolean } | null> {
    const row = await this.db.prepare(`SELECT r.draft_json,r.job_key,t.job_key AS target FROM description_current c
      JOIN description_revisions r ON r.id=c.revision_id JOIN description_targets t ON t.repository_id=c.repository_id
      WHERE c.repository_id=? AND NOT EXISTS(SELECT 1 FROM enrichment_restrictions WHERE repository_id=c.repository_id)`)
      .bind(repositoryId).first<{ draft_json: string; job_key: string; target: string }>();
    return row ? { draft: draftSchema.parse(JSON.parse(row.draft_json)), matchesTarget: row.job_key === row.target } : null;
  }
  async summary() {
    const jobs = await this.db.prepare('SELECT state,count(*) AS count FROM description_jobs GROUP BY state ORDER BY state').all<{ state: string; count: number }>();
    const spending = await this.db.prepare(`SELECT coalesce(sum(charged_micros),0) AS chargedOrReservedMicros,
      coalesce(sum(CASE WHEN state IN ('reserved','dispatched','uncertain') THEN charged_micros ELSE 0 END),0) AS outstandingMicros,
      count(*) AS attempts FROM enrichment_attempts`).first();
    return { mode: this.policy.mode, jobs: jobs.results, spending, accountingHold: !!(await this.db.prepare('SELECT accounting_hold FROM enrichment_policy WHERE id=1').first('accounting_hold')) };
  }
}
