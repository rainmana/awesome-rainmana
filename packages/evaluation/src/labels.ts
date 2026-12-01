import { z } from 'zod';
import { githubId, hash, timestamp } from '../../catalog/src/model.ts';
import { activeCategory, categoryId, dimensions, dimensionSchema, sha256 } from '../../ontology/src/ontology.ts';
import type { Dimension, Ontology } from '../../ontology/src/ontology.ts';
import { validatePacket } from './packet.ts';
import type { Packet } from './packet.ts';

const humanId = z.string().regex(/^[a-zA-Z0-9_-]{1,60}$/);
export const dimensionJudgmentSchema = z.strictObject({ dimension: dimensionSchema, status: z.enum(['labeled', 'unknown']), categoryIds: z.array(categoryId).max(100), evidenceIds: z.array(z.string()).max(16) });
export const annotationSchema = z.strictObject({ repositoryId: githubId, annotator: humanId, origin: z.literal('human'), humanAttested: z.literal(true), reviewedAt: timestamp,
  judgments: z.array(dimensionJudgmentSchema).length(9) });
export const adjudicationSchema = z.strictObject({ repositoryId: githubId, adjudicator: humanId, origin: z.literal('human'), humanAttested: z.literal(true), reviewedAt: timestamp,
  judgments: z.array(dimensionJudgmentSchema).length(9), reviewedAnnotationHashes: z.array(sha256).min(1).max(10), rationale: z.string().min(1).max(2000) });
export const labelsSchema = z.strictObject({ schemaVersion: z.literal(1), datasetId: sha256, ontologyHash: sha256,
  annotations: z.array(annotationSchema).max(1500), adjudications: z.array(adjudicationSchema).max(150) });
export type Judgment = z.infer<typeof dimensionJudgmentSchema>;
export type Gold = { repositoryId: number; judgments: Judgment[] };
export type LabelValidation = { gold: Gold[]; pending: number[]; disagreements: number[]; reviewedPairs: number; agreement: number | null; labelsHash: string };
const same = (a: Judgment[], b: Judgment[]) => JSON.stringify(a.map(j => [j.dimension, j.status, [...j.categoryIds].sort()]).sort()) === JSON.stringify(b.map(j => [j.dimension, j.status, [...j.categoryIds].sort()]).sort());

export async function validateLabels(value: unknown, packetValue: Packet, ontology: Ontology): Promise<LabelValidation> {
  const packet = await validatePacket(packetValue, ontology); const labels = labelsSchema.parse(value);
  if (labels.datasetId !== packet.datasetId || labels.ontologyHash !== packet.ontologyHash) throw new Error('FOREIGN_LABELS');
  const items = new Map(packet.items.map(i => [i.repositoryId, i]));
  const keys = new Set<string>(); const adjudicated = new Set<number>();
  for (const entry of [...labels.annotations, ...labels.adjudications]) {
    const item = items.get(entry.repositoryId);
    if (!item || new Set(entry.judgments.map(j => j.dimension)).size !== dimensions.length) throw new Error('INVALID_HUMAN_LABELS');
    if ('annotator' in entry) {
      const key = `${entry.repositoryId}:${entry.annotator}`; if (keys.has(key)) throw new Error('DUPLICATE_ANNOTATOR'); keys.add(key);
    } else {
      if (adjudicated.has(entry.repositoryId)) throw new Error('DUPLICATE_ADJUDICATION'); adjudicated.add(entry.repositoryId);
    }
    const evidenceIds = new Set(item.evidence.excerpts.map(e => e.id));
    for (const j of entry.judgments) {
      if (new Set(j.categoryIds).size !== j.categoryIds.length || new Set(j.evidenceIds).size !== j.evidenceIds.length
        || j.evidenceIds.some(id => !evidenceIds.has(id)) || (j.status === 'unknown' && (j.categoryIds.length || j.evidenceIds.length))
        || (j.status === 'labeled' && j.evidenceIds.length === 0)) throw new Error('INVALID_HUMAN_LABELS');
      for (const id of j.categoryIds) if (activeCategory(ontology, id).dimension !== j.dimension) throw new Error('LABEL_DIMENSION_MISMATCH');
    }
  }
  const gold: Gold[] = []; const pending: number[] = []; const disagreements: number[] = []; let reviewedPairs = 0; let agreements = 0;
  for (const item of packet.items) {
    const annotations = labels.annotations.filter(a => a.repositoryId === item.repositoryId);
    const adjudication = labels.adjudications.find(a => a.repositoryId === item.repositoryId);
    if (adjudication) {
      const hashes = await Promise.all(annotations.map(a => hash(a)));
      if (adjudication.reviewedAnnotationHashes.length !== hashes.length || new Set(adjudication.reviewedAnnotationHashes).size !== hashes.length
        || hashes.some(h => !adjudication.reviewedAnnotationHashes.includes(h))) throw new Error('STALE_ADJUDICATION');
    }
    if (annotations.length < (item.secondReviewRequired ? 2 : 1)) { pending.push(item.repositoryId); continue; }
    const first = annotations[0]!;
    let disagree = false;
    for (let i = 0; i < annotations.length; i++) for (let j = i + 1; j < annotations.length; j++) {
      reviewedPairs++; if (same(annotations[i]!.judgments, annotations[j]!.judgments)) agreements++; else disagree = true;
    }
    if (disagree) disagreements.push(item.repositoryId);
    if (disagree && !adjudication) { pending.push(item.repositoryId); continue; }
    gold.push({ repositoryId: item.repositoryId, judgments: adjudication?.judgments ?? first.judgments });
  }
  return { gold, pending, disagreements, reviewedPairs, agreement: reviewedPairs ? agreements / reviewedPairs : null, labelsHash: await hash(labels) };
}

export function blankJudgments(): { dimension: Dimension; status: null; categoryIds: string[]; evidenceIds: string[] }[] {
  return dimensions.map(dimension => ({ dimension, status: null, categoryIds: [], evidenceIds: [] }));
}
