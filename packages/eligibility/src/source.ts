import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { githubId, hash, timestamp } from '../../catalog/src/model.ts';
import { sha256 } from '../../ontology/src/ontology.ts';
import { FRESHNESS_MS } from '../../publication/src/snapshot.ts';
import { LocalReleaseStore } from '../../publication/src/store.ts';
import { revokeIndex } from '../../search/src/indexer.ts';

const idList=z.array(githubId).max(50000);
export const sourceSchema=z.strictObject({runId:z.string().min(1).max(200),completedAt:timestamp,fingerprint:sha256,
  observedIds:idList,knownIds:idList,restrictedIds:idList,
  missing:z.array(z.strictObject({id:githubId,nodeId:z.string().min(1).max(200)})).max(50000)});
export type EligibilitySource=z.infer<typeof sourceSchema>;
export const freshSource=(s:EligibilitySource,now:Date)=>{const age=now.getTime()-Date.parse(s.completedAt);return age>=0&&age<=FRESHNESS_MS;};

/** A single read transaction; no repository names, descriptions or newly private metadata are selected. */
export async function readEligibilitySource(db:D1Database):Promise<EligibilitySource|null>{
  const selected="SELECT r.id FROM sync_runs r JOIN run_reconciliation c ON c.run_id=r.id WHERE r.kind='github' AND r.source='rainmana' AND r.state='complete' ORDER BY r.completed_at DESC,r.id DESC LIMIT 1";
  const result=await db.batch<Record<string,unknown>>([
    db.prepare(`SELECT id,completed_at,public_count,fingerprint FROM sync_runs WHERE id=(${selected})`),
    db.prepare(`SELECT github_id FROM run_entries WHERE run_id=(${selected}) ORDER BY github_id`),
    db.prepare("SELECT i.github_id,i.node_id FROM repository_identities i WHERE i.github_id IN (SELECT github_id FROM discoveries UNION SELECT github_id FROM legacy_links WHERE role='catalog_entry') ORDER BY i.github_id"),
    db.prepare('SELECT github_id FROM visibility_restrictions ORDER BY github_id'),
  ]);
  const run=result[0]!.results[0];if(!run)return null;
  const observed=result[1]!.results.map(r=>githubId.parse(r.github_id));const known=result[2]!.results;const restricted=result[3]!.results.map(r=>githubId.parse(r.github_id));
  if(observed.length!==run.public_count||await hash(observed)!==run.fingerprint)throw new Error('ELIGIBILITY_SOURCE_MISMATCH');
  const present=new Set([...observed,...restricted]);
  return sourceSchema.parse({runId:run.id,completedAt:run.completed_at,fingerprint:run.fingerprint,observedIds:observed,
    knownIds:known.map(r=>r.github_id),restrictedIds:restricted,missing:known.filter(r=>!present.has(r.github_id as number)).map(r=>({id:r.github_id,nodeId:r.node_id}))});
}

/** Local protective overlay only. A hold is never a removal disposition or permission to publish. */
export async function refreshEligibilityHolds(sourceDb:D1Database,publicationDb:D1Database,searchDb?:D1Database){
  // Propagate known restrictions even if source validation subsequently fails.
  const restrictions=await sourceDb.prepare('SELECT github_id FROM visibility_restrictions ORDER BY github_id').all<{github_id:number}>();
  const publication=new LocalReleaseStore(publicationDb);await publication.revoke(restrictions.results.map(r=>r.github_id));
  const propagate=async()=>{const revoked=await publicationDb.prepare('SELECT repository_id FROM public_revocations ORDER BY repository_id').all<{repository_id:number}>();
    const holds=revoked.results.map(r=>r.repository_id);if(searchDb)await revokeIndex(searchDb,holds);return holds;};
  await propagate();const source=await readEligibilitySource(sourceDb);
  // Include restrictions learned by the transactional read after the early query.
  await publication.revoke(source?[...source.restrictedIds,...source.missing.map(r=>r.id)]:[]);const holds=await propagate();
  return {source,holds};
}
