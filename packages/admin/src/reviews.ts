import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { canonicalJson, githubId, hash, timestamp } from '../../catalog/src/model.ts';
import { sha256 } from '../../ontology/src/ontology.ts';
import { EligibilityReviews } from '../../eligibility/src/review.ts';
import { freshSource, readEligibilitySource } from '../../eligibility/src/source.ts';
import { FRESHNESS_MS } from '../../publication/src/snapshot.ts';
import type { Actor } from './auth.ts';

export const actionSchema=z.enum(['retain_hold','exclude_from_future_catalog']);
export const commandSchema=z.strictObject({repositoryId:githubId,reviewId:sha256,expectedRevision:z.number().int().min(0).max(1000000),
  action:actionSchema,reason:z.string().trim().min(10).max(1000)});
export type Command=z.infer<typeof commandSchema>;
const eventSchema=commandSchema.omit({expectedRevision:true}).extend({revision:z.number().int().positive(),
  actor:z.strictObject({subject:z.string().min(1).max(100),issuer:z.url()}),recordedAt:timestamp,contextKey:sha256,previousEvent:sha256.nullable(),effect:z.literal('recorded_only')});
export type Decision=z.infer<typeof eventSchema>;
const randomToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
const actorKey=(actor:Actor)=>canonicalJson({issuer:actor.issuer,subject:actor.subject});
const latestReview="SELECT review_id FROM eligibility_reviews ORDER BY created_at DESC,review_id DESC LIMIT 1";

/** Private review capability only; this class never receives publication or search databases. */
export class AdminReviews{
  readonly db:D1Database;readonly source:D1Database;readonly now:()=>Date;
  constructor(db:D1Database,source:D1Database,now=()=>new Date()){this.db=db;this.source=source;this.now=now;}
  async rateLimit(actor:Actor){
    const window=Math.floor(this.now().getTime()/60000);
    const row=await this.db.prepare(`INSERT INTO admin_rate_limits(actor,window,hits) VALUES(?,?,1)
      ON CONFLICT(actor) DO UPDATE SET window=excluded.window,hits=CASE WHEN window=excluded.window THEN hits+1 ELSE 1 END RETURNING hits`)
      .bind(actorKey(actor),window).first<{hits:number}>();
    if(!row||row.hits>60)throw new Error('RATE_LIMITED');
  }
  async latest(){const review=await new EligibilityReviews(this.db).latest();return review?{id:await hash(review),review}:null;}
  async context(repositoryId:number,reviewId?:string){
    githubId.parse(repositoryId);const latest=await this.latest();if(!latest)throw new Error('REVIEW_REQUIRED');
    if(reviewId&&latest.id!==reviewId)throw new Error('REVIEW_CHANGED');
    const source=await readEligibilitySource(this.source);const time=this.now();const age=time.getTime()-Date.parse(latest.review.createdAt);
    if(!source||!freshSource(source,time)||age<0||age>FRESHNESS_MS||!latest.review.sourceFresh||source.runId!==latest.review.sourceRun
      ||latest.review.publicCount!==source.observedIds.length||latest.review.historicalCount!==source.knownIds.length
      ||canonicalJson(latest.review.cases.map(c=>c.repositoryId).sort((a,b)=>a-b))!==canonicalJson(source.missing.map(c=>c.id)))throw new Error('SOURCE_RECHECK_REQUIRED');
    const item=latest.review.cases.find(c=>c.repositoryId===repositoryId);if(!item)throw new Error('CASE_NOT_FOUND');
    return {...latest,item,key:await hash({reviewId:latest.id,source})};
  }
  async head(repositoryId:number):Promise<{id:string;event:Decision}|null>{
    const row=await this.db.prepare(`SELECT h.event_id,h.revision,e.event_json FROM admin_decision_heads h
      JOIN admin_decision_events e ON e.event_id=h.event_id WHERE h.repository_id=?`).bind(repositoryId).first<{event_id:string;revision:number;event_json:string}>();
    if(!row)return null;const event=eventSchema.parse(JSON.parse(row.event_json));
    if(await hash(event)!==row.event_id||event.repositoryId!==repositoryId||event.revision!==row.revision)throw new Error('INVALID_AUDIT_EVENT');
    return {id:row.event_id,event};
  }
  async history(repositoryId:number){
    const rows=await this.db.prepare('SELECT event_id,event_json FROM admin_decision_events WHERE repository_id=? ORDER BY revision DESC LIMIT 20')
      .bind(repositoryId).all<{event_id:string;event_json:string}>();
    const history=[];for(const row of rows.results){const event=eventSchema.parse(JSON.parse(row.event_json));
      if(await hash(event)!==row.event_id||event.repositoryId!==repositoryId)throw new Error('INVALID_AUDIT_EVENT');history.push({id:row.event_id,event});}
    for(let i=0;i<history.length-1;i++)if(history[i]!.event.previousEvent!==history[i+1]!.id||history[i]!.event.revision!==history[i+1]!.event.revision+1)throw new Error('INVALID_AUDIT_CHAIN');
    return history;
  }
  async form(actor:Actor,repositoryId:number){
    const context=await this.context(repositoryId);const head=await this.head(repositoryId);const token=randomToken();const time=this.now().getTime();
    await this.db.batch([
      this.db.prepare('DELETE FROM admin_forms WHERE token_hash IN (SELECT token_hash FROM admin_forms WHERE expires_at<=? LIMIT 1000)').bind(time),
      this.db.prepare('DELETE FROM admin_previews WHERE preview_id IN (SELECT preview_id FROM admin_previews WHERE expires_at<=? LIMIT 1000)').bind(time),
      this.db.prepare('INSERT INTO admin_forms(token_hash,actor,session_hash,repository_id,review_id,expected_revision,expires_at) VALUES(?,?,?,?,?,?,?)')
        .bind(await hash(token),actorKey(actor),actor.sessionHash,repositoryId,context.id,head?.event.revision??0,time+300000),
    ]);return {context,head,token};
  }
  async preview(actor:Actor,token:string,value:unknown){
    sha256.parse(token);const command=commandSchema.parse(value);const context=await this.context(command.repositoryId,command.reviewId);
    const head=await this.head(command.repositoryId);if((head?.event.revision??0)!==command.expectedRevision)throw new Error('REVISION_CONFLICT');
    const preview=randomToken();const time=this.now().getTime();
    const results=await this.db.batch([
      this.db.prepare(`UPDATE admin_forms SET used=1 WHERE token_hash=? AND actor=? AND session_hash=? AND used=0 AND expires_at>?
        AND repository_id=? AND review_id=? AND expected_revision=? AND review_id=(${latestReview})`)
        .bind(await hash(token),actorKey(actor),actor.sessionHash,time,command.repositoryId,command.reviewId,command.expectedRevision),
      this.db.prepare(`INSERT INTO admin_previews(preview_id,actor,session_hash,repository_id,review_id,expected_revision,command_json,context_key,expires_at)
        SELECT ?,?,?,?,?,?,?,?,? WHERE changes()=1`).bind(await hash(preview),actorKey(actor),actor.sessionHash,command.repositoryId,command.reviewId,
        command.expectedRevision,canonicalJson(command),context.key,time+300000),
    ]);
    if(results[0]?.meta.changes!==1)throw new Error('FORM_EXPIRED_OR_USED');
    return {token:preview,command,previous:head?.event??null};
  }
  async commit(actor:Actor,token:string){
    sha256.parse(token);const key=await hash(token);const identity=actorKey(actor);
    const preview=await this.db.prepare('SELECT command_json,context_key,event_id,expires_at FROM admin_previews WHERE preview_id=? AND actor=? AND session_hash=?')
      .bind(key,identity,actor.sessionHash).first<{command_json:string;context_key:string;event_id:string|null;expires_at:number}>();
    if(!preview||preview.expires_at<=this.now().getTime())throw new Error('PREVIEW_EXPIRED');
    if(preview.event_id)return this.receipt(preview.event_id);
    const command=commandSchema.parse(JSON.parse(preview.command_json));const context=await this.context(command.repositoryId,command.reviewId);
    if(context.key!==preview.context_key)throw new Error('SOURCE_RECHECK_REQUIRED');
    const head=await this.head(command.repositoryId);if((head?.event.revision??0)!==command.expectedRevision)throw new Error('REVISION_CONFLICT');
    const {expectedRevision,...fields}=command;const event=eventSchema.parse({...fields,revision:expectedRevision+1,actor:{subject:actor.subject,issuer:actor.issuer},
      recordedAt:this.now().toISOString(),contextKey:context.key,previousEvent:head?.id??null,effect:'recorded_only'});const id=await hash(event);
    const result=await this.db.batch([
      this.db.prepare(`UPDATE admin_previews SET event_id=? WHERE preview_id=? AND actor=? AND session_hash=? AND event_id IS NULL AND expires_at>?
        AND review_id=(${latestReview}) AND COALESCE((SELECT revision FROM admin_decision_heads WHERE repository_id=?),0)=?`)
        .bind(id,key,identity,actor.sessionHash,this.now().getTime(),command.repositoryId,expectedRevision),
      this.db.prepare(`INSERT INTO admin_decision_events(event_id,repository_id,revision,event_json)
        SELECT ?,?,?,? WHERE changes()=1 AND EXISTS(SELECT 1 FROM admin_previews WHERE preview_id=? AND event_id=?) ON CONFLICT DO NOTHING`)
        .bind(id,command.repositoryId,event.revision,canonicalJson(event),key,id),
      this.db.prepare(`INSERT INTO admin_decision_heads(repository_id,revision,event_id)
        SELECT ?,?,? WHERE changes()=1 AND EXISTS(SELECT 1 FROM admin_previews WHERE preview_id=? AND event_id=?)
        ON CONFLICT(repository_id) DO UPDATE SET revision=excluded.revision,event_id=excluded.event_id`)
        .bind(command.repositoryId,event.revision,id,key,id),
    ]);
    if(result[0]?.meta.changes!==1){const committed=await this.db.prepare('SELECT event_id FROM admin_previews WHERE preview_id=?').bind(key).first<string>('event_id');
      if(committed)return this.receipt(committed);throw new Error('REVIEW_OR_REVISION_CHANGED');}
    return {id,event};
  }
  private async receipt(id:string){const row=await this.db.prepare('SELECT event_json FROM admin_decision_events WHERE event_id=?').bind(id).first<string>('event_json');
    if(!row)throw new Error('INVALID_AUDIT_EVENT');const event=eventSchema.parse(JSON.parse(row));if(await hash(event)!==id)throw new Error('INVALID_AUDIT_EVENT');return {id,event};}
}
