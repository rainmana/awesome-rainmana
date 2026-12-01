import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { hash } from '../packages/catalog/src/model.ts';
import { buildPacket, validatePacket } from '../packages/evaluation/src/packet.ts';
import type { Packet } from '../packages/evaluation/src/packet.ts';
import { validateLabels } from '../packages/evaluation/src/labels.ts';
import { compareReports, evaluate } from '../packages/evaluation/src/metrics.ts';
import { ontology, proposal, recipe, syntheticLabels, syntheticPacket } from './classification-fixtures.ts';
import { record, TIME } from './fixtures.ts';

let packet: Packet;
beforeAll(async () => { packet = await syntheticPacket(); });
const predicted = async (split: 'development' | 'held_out' = 'development') => ({ schemaVersion: 1, datasetId: packet.datasetId, ontologyHash: packet.ontologyHash, split, recipe,
  proposals: await Promise.all(packet.items.filter(i => i.split === split).map(i => proposal(i.evidence))) });

describe('frozen sampling and human provenance', () => {
  it('is deterministic and freezes disjoint splits and a second-review sample', async () => {
    expect(await syntheticPacket()).toEqual(packet);
    expect(packet.items.filter(i => i.split === 'development')).toHaveLength(100);
    expect(packet.items.filter(i => i.split === 'held_out')).toHaveLength(50);
    expect(packet.items.filter(i => i.secondReviewRequired)).toHaveLength(30);
    expect(new Set(packet.items.map(i => i.repositoryId)).size).toBe(150);
  });
  it('rejects private, duplicate, insufficient and altered sampling inputs', async () => {
    const records = Array.from({ length: 149 }, (_, i) => record(i + 1));
    await expect(buildPacket(records, ontology, { runId: 'fixture', completedAt: TIME, populationCount: 149, populationFingerprint: await hash(records.map(r => r.repository.id)) })).rejects.toThrow();
    const modified = structuredClone(packet); modified.items[0]!.split = 'held_out';
    await expect(validatePacket(modified, ontology)).rejects.toThrow('INVALID_EVALUATION_PACKET');
    const privateRepo = structuredClone(packet); (privateRepo.items[0]!.evidence.repository.repository as unknown as { visibility: string }).visibility = 'private';
    await expect(validatePacket(privateRepo, ontology)).rejects.toThrow();
  });
  it('keeps the real committed packet unlabeled and does not claim human evaluation', async () => {
    const actual = await validatePacket(JSON.parse(await readFile('evaluation/v0.1.0/packet.json', 'utf8')), ontology);
    const labels = JSON.parse(await readFile('evaluation/v0.1.0/labels.json', 'utf8'));
    const status = await validateLabels(labels, actual, ontology);
    expect(status.pending).toHaveLength(150); expect(status.gold).toHaveLength(0); expect(status.agreement).toBeNull();
    expect(actual.items.every(i => i.evidence.excerpts.every(e => e.kind === 'upstream_metadata'))).toBe(true);
  });
  it('rejects duplicate reviewers, machine-origin labels, missing evidence and incomplete dimensions', async () => {
    const invalid = syntheticLabels(packet); invalid.annotations.push(invalid.annotations[0]!);
    await expect(validateLabels(invalid, packet, ontology)).rejects.toThrow('DUPLICATE_ANNOTATOR');
    const machine = syntheticLabels(packet); (machine.annotations[0] as unknown as { origin: string }).origin = 'machine';
    await expect(validateLabels(machine, packet, ontology)).rejects.toThrow();
    const unsupported = syntheticLabels(packet); unsupported.annotations[0]!.judgments.find(j => j.status === 'labeled')!.evidenceIds = [];
    await expect(validateLabels(unsupported, packet, ontology)).rejects.toThrow('INVALID_HUMAN_LABELS');
    const incomplete = syntheticLabels(packet); incomplete.annotations[0]!.judgments.pop();
    await expect(validateLabels(incomplete, packet, ontology)).rejects.toThrow();
  });
  it('blocks disagreement until a human adjudication references every current annotation', async () => {
    const labels = syntheticLabels(packet); const item = packet.items.find(i => i.secondReviewRequired)!;
    const reviews = labels.annotations.filter(a => a.repositoryId === item.repositoryId);
    reviews[1]!.judgments.find(j => j.dimension === 'capability')!.categoryIds = ['capability.test-execution'];
    const pending = await validateLabels(labels, packet, ontology);
    expect(pending.pending).toEqual([item.repositoryId]); expect(pending.disagreements).toEqual([item.repositoryId]);
    const adjudication = { repositoryId: item.repositoryId, adjudicator: 'fixture-adjudicator', origin: 'human', humanAttested: true, reviewedAt: TIME,
      judgments: reviews[0]!.judgments, reviewedAnnotationHashes: await Promise.all(reviews.map(a => hash(a))), rationale: 'Synthetic adjudication for test arithmetic only.' };
    labels.adjudications.push(adjudication);
    expect((await validateLabels(labels, packet, ontology)).pending).toEqual([]);
    reviews[1]!.reviewedAt = '2026-12-01T00:00:00Z';
    await expect(validateLabels(labels, packet, ontology)).rejects.toThrow('STALE_ADJUDICATION');
  });
  it('counts every independent reviewer pair when more than two humans review an example', async () => {
    const labels = syntheticLabels(packet); const item = packet.items.find(i => i.secondReviewRequired)!;
    const reviews = labels.annotations.filter(a => a.repositoryId === item.repositoryId);
    reviews[1]!.judgments.find(j => j.dimension === 'capability')!.categoryIds = ['capability.test-execution'];
    labels.annotations.push({ ...structuredClone(reviews[1]!), annotator: 'fixture-human-c' });
    const result = await validateLabels(labels, packet, ontology);
    expect(result.reviewedPairs).toBe(32); expect(result.agreement).toBe(30 / 32);
  });
});

describe('evaluation arithmetic and release boundaries (synthetic data only)', () => {
  it('calculates known confusion counts, macro F1 and conditional Brier scores', async () => {
    const predictions = await predicted();
    for (const p of predictions.proposals.slice(50)) p.assignments[0]!.categoryId = 'capability.test-execution';
    const report = await evaluate(packet, syntheticLabels(packet), predictions, ontology);
    expect(report.metrics.exact).toMatchObject({ tp: 50, fp: 50, fn: 50, precision: .5, recall: .5, f1: .5 });
    expect(report.metrics.macroF1).toBeCloseTo(1 / 3);
    expect(report.metrics.calibration.brier).toBeCloseTo(.34);
    expect(report.metrics.perDimension.capability.knownExamples).toBe(100);
    expect(report.metrics.perDimension.platform.knownExamples).toBe(0);
    expect(report.confidenceIntervals.macroF1!.low).toBeLessThanOrEqual(report.metrics.macroF1!);
    expect(report.confidenceIntervals.macroF1!.high).toBeGreaterThanOrEqual(report.metrics.macroF1!);
    expect(report.releaseApproved).toBe(false);
  });
  it('counts missing predictions as false negatives and abstention rather than excluding them', async () => {
    const predictions = await predicted(); predictions.proposals = [];
    const report = await evaluate(packet, syntheticLabels(packet), predictions, ontology);
    expect(report.metrics.exact).toMatchObject({ tp: 0, fp: 0, fn: 100, precision: null, recall: 0, f1: 0 });
    expect(report.missingPredictions).toBe(100); expect(report.metrics.abstentionRate).toBe(1);
    expect(report.metrics.calibration.brier).toBeNull();
  });
  it('distinguishes an explicit none-applicable answer from provider abstention', async () => {
    const predictions = await predicted();
    for (const p of predictions.proposals) { p.negativeDimensions = ['artifact']; p.abstainedDimensions = p.abstainedDimensions.filter(d => d !== 'artifact'); }
    const report = await evaluate(packet, syntheticLabels(packet), predictions, ontology);
    expect(report.metrics.abstentionRate).toBe(0);
    expect(report.metrics.perDimension.artifact.answeredExamples).toBe(100);
    expect(report.metrics.exact).toMatchObject({ tp: 100, fp: 0, fn: 0 });
    predictions.proposals[0]!.negativeDimensions.push('capability');
    await expect(evaluate(packet, syntheticLabels(packet), predictions, ontology)).rejects.toThrow('INCOMPLETE_CLASSIFICATION');
  });
  it('does not count unknown judgments as negatives or assign a score to unassessed dimensions', async () => {
    const predictions = await predicted();
    for (const p of predictions.proposals) { p.assignments.push({ categoryId: 'platform.linux', score: .9, scoreKind: 'provider_probability', evidenceIds: ['metadata'] }); p.abstainedDimensions = p.abstainedDimensions.filter(d => d !== 'platform'); }
    const report = await evaluate(packet, syntheticLabels(packet), predictions, ontology);
    expect(report.metrics.exact.fp).toBe(0); expect(report.metrics.unassessedPredictions).toBe(100);
    expect(report.metrics.perDimension.platform.precision).toBeNull();
  });
  it('refuses scoring without human labels and blocks accidental held-out use or split leakage', async () => {
    await expect(evaluate(packet, { schemaVersion: 1, datasetId: packet.datasetId, ontologyHash: packet.ontologyHash, annotations: [], adjudications: [] }, await predicted(), ontology)).rejects.toThrow('HUMAN_LABELS_INCOMPLETE');
    await expect(evaluate(packet, syntheticLabels(packet), await predicted('held_out'), ontology)).rejects.toThrow('HELD_OUT_EVALUATION_REQUIRES_EXPLICIT_OPT_IN');
    const wrongSplit = await predicted(); wrongSplit.proposals[0] = (await predicted('held_out')).proposals[0]!;
    await expect(evaluate(packet, syntheticLabels(packet), wrongSplit, ontology)).rejects.toThrow('PREDICTION_SPLIT_OR_ID_MISMATCH');
  });
  it('compares only the same frozen judgments and detects a measured regression', async () => {
    const predictions = await predicted(); const before = await evaluate(packet, syntheticLabels(packet), predictions, ontology);
    predictions.proposals = []; const after = await evaluate(packet, syntheticLabels(packet), predictions, ontology);
    expect(compareReports(before, after)).toEqual({ macroF1Delta: -1, regressionBeyondProposedTolerance: true, releaseApproved: false });
    expect(() => compareReports(before, { ...after, datasetId: '0'.repeat(64) })).toThrow('INCOMPARABLE_EVALUATIONS');
  });
});
