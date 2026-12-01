import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { canonicalJson, hash } from '../../catalog/src/model.ts';
import { ontologyHash, validateOntology } from '../../ontology/src/ontology.ts';
import type { Ontology } from '../../ontology/src/ontology.ts';
import { overrideCommandSchema, proposalSchema, recipeSchema, validateEvidence, validateOverrides, validateProposal } from './contracts.ts';
import type { Evidence, Proposal, Recipe } from './contracts.ts';

export class ClassificationStore {
  readonly db: D1Database; readonly ontology: Ontology;
  constructor(db: D1Database, ontology: Ontology) { this.db = db; this.ontology = validateOntology(ontology); }
  async target(evidence: Evidence, recipe: Recipe): Promise<string> {
    return hash({ repositoryId: evidence.repository.repository.id, inputHash: evidence.inputHash, ontologyHash: await ontologyHash(this.ontology), recipe });
  }
  async stage(value: unknown, recipeValue: unknown): Promise<{ targetKey: string; needsClassification: boolean }> {
    const evidence = await validateEvidence(value); const recipe = recipeSchema.parse(recipeValue);
    const id = evidence.repository.repository.id; const targetKey = await this.target(evidence, recipe);
    await this.db.prepare(`INSERT INTO classification_targets(repository_id,target_key,input_hash,ontology_hash,recipe_json) VALUES(?,?,?,?,?)
      ON CONFLICT(repository_id) DO UPDATE SET target_key=excluded.target_key,input_hash=excluded.input_hash,ontology_hash=excluded.ontology_hash,recipe_json=excluded.recipe_json`)
      .bind(id, targetKey, evidence.inputHash, await ontologyHash(this.ontology), canonicalJson(recipe)).run();
    const current = await this.current(id);
    return { targetKey, needsClassification: current === null || !current.matchesTarget };
  }
  async accept(value: unknown, evidence: Evidence, recipe: Recipe): Promise<string> {
    const proposal = await validateProposal(value, evidence, this.ontology, recipe);
    const targetKey = await this.target(evidence, recipe); const id = await hash(proposal);
    const result = await this.db.batch([
      this.db.prepare(`INSERT INTO classification_revisions(id,repository_id,target_key,proposal_json,accepted_at)
        SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM classification_targets WHERE repository_id=? AND target_key=?)
        ON CONFLICT(id) DO NOTHING`).bind(id, proposal.repositoryId, targetKey, canonicalJson(proposal), new Date().toISOString(), proposal.repositoryId, targetKey),
      this.db.prepare(`INSERT INTO classification_current(repository_id,revision_id)
        SELECT ?,? WHERE EXISTS(SELECT 1 FROM classification_targets WHERE repository_id=? AND target_key=?)
        ON CONFLICT(repository_id) DO UPDATE SET revision_id=excluded.revision_id`).bind(proposal.repositoryId, id, proposal.repositoryId, targetKey),
    ]);
    if (result[1]?.meta.changes !== 1) throw new Error('STALE_CLASSIFICATION_TARGET');
    return id;
  }
  async current(repositoryId: number): Promise<{ proposal: Proposal; matchesTarget: boolean } | null> {
    const row = await this.db.prepare(`SELECT r.proposal_json,r.target_key,t.target_key AS expected_key FROM classification_current c
      JOIN classification_revisions r ON r.id=c.revision_id JOIN classification_targets t ON t.repository_id=c.repository_id WHERE c.repository_id=?`)
      .bind(repositoryId).first<{ proposal_json: string; target_key: string; expected_key: string }>();
    return row ? { proposal: proposalSchema.parse(JSON.parse(row.proposal_json)), matchesTarget: row.target_key === row.expected_key } : null;
  }
}

const principalSchema = z.strictObject({ subject: z.string().regex(/^[A-Za-z0-9:_-]{1,100}$/), kind: z.literal('human') });
export type HumanPrincipal = z.infer<typeof principalSchema>;
export type HumanAuthorizer = (credential: string) => Promise<HumanPrincipal | null>;
/** The embedding trusted server supplies authorization; caller JSON cannot supply an actor or role.
 * This service gets only the separate editorial database. No HTTP/admin deployment is provided here. */
export class EditorialOverrides {
  readonly db: D1Database; readonly ontology: Ontology; private readonly authorize: HumanAuthorizer;
  constructor(db: D1Database, ontology: Ontology, authorize: HumanAuthorizer) {
    this.db = db; this.ontology = validateOntology(ontology); this.authorize = authorize;
  }
  async set(credential: string, value: unknown): Promise<number> {
    const principal = principalSchema.safeParse(await this.authorize(credential));
    if (!principal.success) throw new Error('HUMAN_AUTHORIZATION_REQUIRED');
    const command = overrideCommandSchema.parse(value);
    validateOverrides({ includes: command.includes, excludes: command.excludes }, this.ontology);
    if (command.ontologyVersion !== this.ontology.version || command.ontologyHash !== await ontologyHash(this.ontology)) throw new Error('OVERRIDE_ONTOLOGY_MISMATCH');
    const id = command.repositoryId; const revision = command.expectedRevision + 1; const writeId = crypto.randomUUID();
    const values = [revision, writeId, command.ontologyVersion, command.ontologyHash, canonicalJson(command.includes), canonicalJson(command.excludes), principal.data.subject, new Date().toISOString()];
    const write = command.expectedRevision === 0
      ? this.db.prepare(`INSERT INTO override_heads(repository_id,revision,write_id,ontology_version,ontology_hash,includes_json,excludes_json,actor,changed_at)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(repository_id) DO NOTHING`).bind(id, ...values)
      : this.db.prepare(`UPDATE override_heads SET revision=?,write_id=?,ontology_version=?,ontology_hash=?,includes_json=?,excludes_json=?,actor=?,changed_at=?
        WHERE repository_id=? AND revision=?`).bind(...values, id, command.expectedRevision);
    const results = await this.db.batch([write,
      this.db.prepare(`INSERT INTO override_history SELECT write_id,repository_id,revision,ontology_version,ontology_hash,includes_json,excludes_json,actor,changed_at
        FROM override_heads WHERE repository_id=? AND write_id=?`).bind(id, writeId)]);
    if (results[0]?.meta.changes !== 1) throw new Error('OVERRIDE_REVISION_CONFLICT');
    return revision;
  }
  async get(repositoryId: number) {
    const row = await this.db.prepare('SELECT revision,ontology_version,ontology_hash,includes_json,excludes_json,actor,changed_at FROM override_heads WHERE repository_id=?')
      .bind(repositoryId).first<{ revision: number; ontology_version: string; ontology_hash: string; includes_json: string; excludes_json: string; actor: string; changed_at: string }>();
    if (!row) return null;
    if (row.ontology_hash !== await ontologyHash(this.ontology)) throw new Error('OVERRIDE_MIGRATION_REQUIRED');
    return { ...validateOverrides({ includes: JSON.parse(row.includes_json), excludes: JSON.parse(row.excludes_json) }, this.ontology),
      revision: row.revision, ontologyVersion: row.ontology_version, actor: row.actor, changedAt: row.changed_at };
  }
}
