import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { canonicalJson, githubId, hash, timestamp } from '../../catalog/src/model.ts';
import { sha256 } from '../../ontology/src/ontology.ts';
import { observationSchema, probeIdentity } from './probe.ts';
import type { ProbeOptions, Observation } from './probe.ts';
import { freshSource, refreshEligibilityHolds } from './source.ts';

export const MAX_REVIEW_CASES=10000;
export const reviewSchema=z.strictObject({schemaVersion:z.literal(1),createdAt:timestamp,sourceRun:z.string().min(1).max(200),sourceKey:sha256,
  sourceFresh:z.boolean(),publicCount:z.number().int().nonnegative(),historicalCount:z.number().int().nonnegative(),heldObservedCount:z.number().int().nonnegative(),
  decisions:z.literal('not_recorded'),cases:z.array(z.strictObject({repositoryId:githubId,disposition:z.literal('unresolved'),observation:observationSchema.nullable()})).max(MAX_REVIEW_CASES)});
export type Review=z.infer<typeof reviewSchema>;
export function publicSummary(value:Review){const r=reviewSchema.parse(value);const outcomes:Record<string,number>={};for(const c of r.cases){const o=c.observation?.outcome??'not_checked';outcomes[o]=(outcomes[o]??0)+1;}
  return {mode:'local_eligibility_review',createdAt:r.createdAt,sourceFresh:r.sourceFresh,publicCount:r.publicCount,historicalCount:r.historicalCount,
    unresolved:r.cases.length,heldObserved:r.heldObservedCount,outcomes,decisions:r.decisions,publication:'disabled',requiresHumanDisposition:r.cases.length>0||r.heldObservedCount>0};}

export class EligibilityReviews{
  readonly db:D1Database;
  constructor(db:D1Database){this.db=db;}
  async observe(sourceKey:string,value:Observation){sha256.parse(sourceKey);const observation=observationSchema.parse(value);const id=await hash({sourceKey,observation});
    await this.db.prepare('INSERT INTO eligibility_observations(observation_id,source_key,repository_id,checked_at,observation_json) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING')
      .bind(id,sourceKey,observation.repositoryId,observation.checkedAt,canonicalJson(observation)).run();return id;}
  async save(value:Review){const review=reviewSchema.parse(value);const id=await hash(review);
    if(new Set(review.cases.map(c=>c.repositoryId)).size!==review.cases.length||review.cases.some(c=>c.observation&&c.observation.repositoryId!==c.repositoryId))throw new Error('INVALID_REVIEW_MEMBERSHIP');
    for(const c of review.cases)if(c.observation){const key=await hash({sourceKey:review.sourceKey,observation:c.observation});
      const saved=await this.db.prepare('SELECT observation_json FROM eligibility_observations WHERE observation_id=?').bind(key).first<string>('observation_json');
      if(saved!==canonicalJson(c.observation)||Date.parse(c.observation.checkedAt)>Date.parse(review.createdAt))throw new Error('OBSERVATION_NOT_RECORDED');}
    await this.db.prepare('INSERT INTO eligibility_reviews(review_id,created_at,review_json) VALUES(?,?,?) ON CONFLICT DO NOTHING').bind(id,review.createdAt,canonicalJson(review)).run();return id;}
  async latest():Promise<Review|null>{const row=await this.db.prepare('SELECT review_id,review_json FROM eligibility_reviews ORDER BY created_at DESC,review_id DESC LIMIT 1').first<{review_id:string;review_json:string}>();
    if(!row)return null;const r=reviewSchema.parse(JSON.parse(row.review_json));if(await hash(r)!==row.review_id)throw new Error('INVALID_STORED_REVIEW');return r;}
}

/** Protective holds are propagated before any network work; probes never release them or approve loss. */
export async function checkEligibility(databases:{source:D1Database;publication:D1Database;search:D1Database;reviews:D1Database},options:ProbeOptions&{maxProbes?:number}={}){
  const limit=z.number().int().min(1).max(20).parse(options.maxProbes??20);const now=options.now??(()=>new Date());const store=new EligibilityReviews(databases.reviews);
  const before=await refreshEligibilityHolds(databases.source,databases.publication,databases.search);if(!before.source)throw new Error('COMPLETE_RECONCILED_CAPTURE_REQUIRED');
  if(before.source.missing.length>MAX_REVIEW_CASES)throw new Error('ELIGIBILITY_REVIEW_LIMIT');
  const sourceKey=await hash(before);const observations=new Map<number,Observation>();
  for(const target of before.source.missing.slice(0,limit)){
    const observation=await probeIdentity(target.id,target.nodeId,options);await store.observe(sourceKey,observation);observations.set(target.id,observation);
    if(observation.outcome==='rate_limited')break;
  }
  const after=await refreshEligibilityHolds(databases.source,databases.publication,databases.search);
  if(await hash(after)!==sourceKey)throw new Error('ELIGIBILITY_CHANGED_DURING_CHECK');
  const present=new Set(before.source.observedIds);
  const review=reviewSchema.parse({schemaVersion:1,createdAt:now().toISOString(),sourceRun:before.source.runId,sourceKey,sourceFresh:freshSource(before.source,now()),
    publicCount:before.source.observedIds.length,historicalCount:before.source.knownIds.length,heldObservedCount:before.holds.filter(id=>present.has(id)).length,
    decisions:'not_recorded',cases:before.source.missing.map(t=>({repositoryId:t.id,disposition:'unresolved',observation:observations.get(t.id)??null}))});
  const reviewId=await store.save(review);return {reviewId,review,summary:publicSummary(review)};
}
