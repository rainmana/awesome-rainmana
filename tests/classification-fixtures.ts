import { readFile } from 'node:fs/promises';
import { hash } from '../packages/catalog/src/model.ts';
import { makeEvidence } from '../packages/classification/src/contracts.ts';
import type { Evidence, Proposal } from '../packages/classification/src/contracts.ts';
import { activeCategory, dimensions, ontologyHash, validateOntology } from '../packages/ontology/src/ontology.ts';
import { buildPacket } from '../packages/evaluation/src/packet.ts';
import type { Packet } from '../packages/evaluation/src/packet.ts';
import type { Judgment } from '../packages/evaluation/src/labels.ts';
import { record, TIME } from './fixtures.ts';

export const ontology = validateOntology(JSON.parse(await readFile(new URL('../ontology/v0.1.0/ontology.json', import.meta.url), 'utf8')));
export const recipe = { provider: 'synthetic-fixture', model: 'fixture-1', promptVersion: 'fixture-v1' };
export async function proposal(evidence: Evidence, labels = ['capability.static-analysis']): Promise<Proposal> {
  const assigned = new Set(labels.map(id => activeCategory(ontology, id).dimension));
  return { ...recipe, repositoryId: evidence.repository.repository.id, inputHash: evidence.inputHash, ontologyVersion: ontology.version, ontologyHash: await ontologyHash(ontology), generatedAt: TIME,
    assignments: labels.map(categoryId => ({ categoryId, score: .8, scoreKind: 'provider_probability', evidenceIds: ['metadata'] })), abstainedDimensions: dimensions.filter(d => !assigned.has(d)), negativeDimensions: [] };
}
export async function syntheticPacket(): Promise<Packet> {
  const records = Array.from({ length: 160 }, (_, i) => {
    const r = record(i + 1); r.repository.language = ['Python', 'Rust', 'TypeScript'][i % 3]!;
    r.repository.stars = i * 100; if (i % 10 === 0) r.repository.description = null; return r;
  });
  return buildPacket(records, ontology, { runId: 'synthetic-tests-only', completedAt: TIME, populationCount: 160, populationFingerprint: await hash(records.map(r => r.repository.id)) }, 'synthetic-tests-only');
}
/** Artificial judgments for arithmetic/security tests only, never the real human evaluation corpus. */
export function syntheticLabels(packet: Packet) {
  const judgments: Judgment[] = dimensions.map(dimension => ({ dimension, status: dimension === 'capability' || dimension === 'artifact' ? 'labeled' : 'unknown',
    categoryIds: dimension === 'capability' ? ['capability.static-analysis'] : [], evidenceIds: dimension === 'capability' || dimension === 'artifact' ? ['metadata'] : [] }));
  return { schemaVersion: 1 as const, datasetId: packet.datasetId, ontologyHash: packet.ontologyHash,
    annotations: packet.items.flatMap(item => (item.secondReviewRequired ? ['fixture-human-a', 'fixture-human-b'] : ['fixture-human-a']).map(annotator => ({
      repositoryId: item.repositoryId, annotator, origin: 'human' as const, humanAttested: true as const, reviewedAt: TIME, judgments: structuredClone(judgments) }))), adjudications: [] as unknown[] };
}
export const evidence = () => makeEvidence(record(1));
