import { buildSnapshot } from '../../publication/src/snapshot.ts';
import { hash } from '../../catalog/src/model.ts';
import type { StarRecord } from '../../catalog/src/model.ts';
import type { Ontology } from '../../ontology/src/ontology.ts';

/** Fictional fixtures, never imported into ingestion or presented as actual catalog discoveries. */
export async function sampleSnapshot(ontology:Ontology, now=new Date()) {
  const examples = [
    ['fieldnotes','TypeScript','A quiet place for connected notes. Local-first writing with plain-text files and a searchable graph.',['local-first','notes'],284],
    ['switchyard','Rust','A small toolkit for dependable background jobs, with typed queues and inspectable retries.',['developer-tools','queues'],1240],
    ['tessera','Python','Explore vector collections with transparent filters, useful diagnostics, and a lightweight command line.',['search','data'],396],
    ['paperplane','TypeScript','Turn a folder of Markdown into an accessible documentation site with fast, focused navigation.',['documentation','web'],856],
    ['moss','Go','A compact dashboard for a home server. See service health and storage at a glance.',['self-hosted','monitoring'],172],
    ['quietwave','Python','Transcribe audio on your own machine with a simple batch workflow and readable timestamps.',['audio','local-first'],432],
    ['cairn','Rust','Inspect software dependencies and produce portable inventories for build pipelines.',['security','developer-tools'],2150],
    ['fern','JavaScript','Small, composable primitives for responsive interfaces and keyboard-friendly interactions.',['accessibility','web'],920],
    ['wayfinder','Go','Search documentation across projects from one terminal, with predictable ranking and plain-text output.',['search','documentation'],340],
    ['lumen','Python','Compare experiment runs and turn messy measurements into reproducible charts.',['research','data'],153],
    ['threadbare','Rust','A terminal workspace for reading logs and following events across local processes.',['terminal','developer-tools'],720],
    ['shelf','TypeScript','Organize a personal reading collection with local metadata and simple import and export.',['local-first','self-hosted'],88],
  ] as const;
  const records:StarRecord[]=Array.from({length:32},(_,i)=>{
    const e=examples[i%examples.length]!; const name=i<examples.length?e[0]:`${e[0]}-${Math.floor(i/examples.length)+1}`;
    return {starredAt:new Date(now.getTime()-(i+1)*86400000).toISOString(),repository:{id:i+1,nodeId:`SAMPLE_${i+1}`,fullName:`sample-projects/${name}`,url:`https://github.com/sample-projects/${name}`,
      visibility:'public',description:e[2],language:e[1],topics:[...e[3]],stars:e[4]+i,forks:Math.floor(e[4]/12),archived:i===14,
      updatedAt:new Date(now.getTime()-(i+2)*86400000).toISOString(),pushedAt:null,defaultBranch:'main',licenseSpdx:i%5===0?null:'MIT',
      origin:'github_api',observedAt:now.toISOString(),visibilityObservedAt:now.toISOString()}};
  });
  const ids=records.map(r=>r.repository.id);
  return (await buildSnapshot({state:'complete',runId:'fixture:fictional-design-sample',completedAt:now.toISOString(),publicCount:records.length,fingerprint:await hash(ids),
    records,observedIds:ids,restrictedIds:[],baselineIds:ids,historicalIds:ids},ontology,{languages:[],topics:[]},now)).snapshot;
}
