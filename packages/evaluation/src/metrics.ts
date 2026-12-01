import { z } from 'zod';
import { hash } from '../../catalog/src/model.ts';
import { proposalSchema, recipeSchema, validateProposal } from '../../classification/src/contracts.ts';
import type { Proposal } from '../../classification/src/contracts.ts';
import { ancestors, dimensions, sha256 } from '../../ontology/src/ontology.ts';
import type { Dimension, Ontology } from '../../ontology/src/ontology.ts';
import { validateLabels } from './labels.ts';
import type { Gold } from './labels.ts';
import { splitSchema, validatePacket } from './packet.ts';
import type { Packet } from './packet.ts';

export const predictionsSchema = z.strictObject({ schemaVersion: z.literal(1), datasetId: sha256, ontologyHash: sha256,
  split: splitSchema, recipe: recipeSchema, proposals: z.array(proposalSchema).max(150) });
type Counts = { tp: number; fp: number; fn: number };
type Observation = { exact: Counts; hierarchical: Counts; labels: Map<string, Counts>; perDimension: Map<Dimension, Counts>;
  knownDimensions: number; answeredDimensions: Set<Dimension>; scored: { score: number; truth: number }[]; unassessedPredictions: number };
const counts = (): Counts => ({ tp: 0, fp: 0, fn: 0 });
const add = (to: Counts, from: Counts) => { to.tp += from.tp; to.fp += from.fp; to.fn += from.fn; };
const measure = (c: Counts) => ({ ...c, precision: c.tp + c.fp ? c.tp / (c.tp + c.fp) : null,
  recall: c.tp + c.fn ? c.tp / (c.tp + c.fn) : null, f1: 2 * c.tp + c.fp + c.fn ? 2 * c.tp / (2 * c.tp + c.fp + c.fn) : null });
function confusion(gold: Set<string>, predicted: Set<string>): Counts {
  return { tp: [...gold].filter(id => predicted.has(id)).length, fp: [...predicted].filter(id => !gold.has(id)).length, fn: [...gold].filter(id => !predicted.has(id)).length };
}
function observe(gold: Gold, prediction: Proposal | undefined, ontology: Ontology): Observation {
  const result: Observation = { exact: counts(), hierarchical: counts(), labels: new Map(), perDimension: new Map(), knownDimensions: 0, answeredDimensions: new Set(), scored: [], unassessedPredictions: 0 };
  const known = new Set(gold.judgments.filter(j => j.status === 'labeled').map(j => j.dimension));
  const dimensionById = new Map(ontology.categories.map(c => [c.id, c.dimension]));
  const expectedAll = new Set<string>(); const predictedAll = new Set<string>();
  for (const j of gold.judgments) {
    const assignments = prediction?.assignments.filter(a => dimensionById.get(a.categoryId) === j.dimension) ?? [];
    if (!known.has(j.dimension)) { result.unassessedPredictions += assignments.length; continue; }
    result.knownDimensions++;
    if (assignments.length || prediction?.negativeDimensions.includes(j.dimension)) result.answeredDimensions.add(j.dimension);
    const expected = new Set(j.categoryIds); const predicted = new Set(assignments.map(a => a.categoryId));
    const c = confusion(expected, predicted); add(result.exact, c); result.perDimension.set(j.dimension, c);
    for (const id of new Set([...expected, ...predicted])) {
      result.labels.set(id, { tp: +(expected.has(id) && predicted.has(id)), fp: +(!expected.has(id) && predicted.has(id)), fn: +(expected.has(id) && !predicted.has(id)) });
    }
    for (const id of expected) for (const ancestor of ancestors(ontology, id)) if (known.has(dimensionById.get(ancestor)!)) expectedAll.add(ancestor);
    for (const id of predicted) for (const ancestor of ancestors(ontology, id)) if (known.has(dimensionById.get(ancestor)!)) predictedAll.add(ancestor);
    for (const a of assignments) if (a.scoreKind === 'provider_probability') result.scored.push({ score: a.score, truth: +expected.has(a.categoryId) });
  }
  result.hierarchical = confusion(expectedAll, predictedAll); return result;
}
function summarize(rows: Observation[]) {
  const exact = counts(); const hierarchical = counts(); const labels = new Map<string, Counts>();
  const perDimension = Object.fromEntries(dimensions.map(d => [d, { ...counts(), knownExamples: 0, answeredExamples: 0 }])) as Record<Dimension, Counts & { knownExamples: number; answeredExamples: number }>;
  let knownDimensions = 0; let answeredDimensions = 0; let unassessedPredictions = 0;
  const scores: Observation['scored'] = [];
  for (const row of rows) {
    add(exact, row.exact); add(hierarchical, row.hierarchical);
    knownDimensions += row.knownDimensions; answeredDimensions += row.answeredDimensions.size; unassessedPredictions += row.unassessedPredictions; scores.push(...row.scored);
    for (const [id, c] of row.labels) { const sum = labels.get(id) ?? counts(); add(sum, c); labels.set(id, sum); }
    for (const [d, c] of row.perDimension) { add(perDimension[d], c); perDimension[d].knownExamples++; if (row.answeredDimensions.has(d)) perDimension[d].answeredExamples++; }
  }
  const labelF1 = [...labels.values()].map(c => measure(c).f1).filter((x): x is number => x !== null);
  return { exact: measure(exact), hierarchical: measure(hierarchical), macroF1: labelF1.length ? labelF1.reduce((a, b) => a + b, 0) / labelF1.length : null,
    macroLabelCount: labelF1.length, perDimension: Object.fromEntries(dimensions.map(d => [d, { ...perDimension[d], ...measure(perDimension[d]) }])) as Record<Dimension, ReturnType<typeof measure> & { knownExamples: number; answeredExamples: number }>,
    knownDimensions, answeredDimensions, abstentionRate: knownDimensions ? 1 - answeredDimensions / knownDimensions : null, unassessedPredictions,
    calibration: { scope: 'reported-positive-provider-probabilities-only' as const, scoredPropositions: scores.length,
      brier: scores.length ? scores.reduce((sum, s) => sum + (s.score - s.truth) ** 2, 0) / scores.length : null,
      bins: Array.from({ length: 10 }, (_, index) => {
        const bin = scores.filter(s => Math.min(9, Math.floor(s.score * 10)) === index);
        return { from: index / 10, to: (index + 1) / 10, count: bin.length,
          meanScore: bin.length ? bin.reduce((n, s) => n + s.score, 0) / bin.length : null,
          empiricalPrecision: bin.length ? bin.reduce((n, s) => n + s.truth, 0) / bin.length : null };
      }) } };
}

export async function evaluate(packetValue: Packet, labelsValue: unknown, predictionsValue: unknown, ontology: Ontology, allowHeldOut = false) {
  const packet = await validatePacket(packetValue, ontology); const labels = await validateLabels(labelsValue, packet, ontology);
  const predictions = predictionsSchema.parse(predictionsValue);
  if (predictions.split === 'held_out' && !allowHeldOut) throw new Error('HELD_OUT_EVALUATION_REQUIRES_EXPLICIT_OPT_IN');
  if (predictions.datasetId !== packet.datasetId || predictions.ontologyHash !== packet.ontologyHash) throw new Error('FOREIGN_PREDICTIONS');
  const items = packet.items.filter(i => i.split === predictions.split); const ids = new Set(items.map(i => i.repositoryId));
  if (labels.pending.some(id => predictions.split === 'held_out' || ids.has(id))) throw new Error('HUMAN_LABELS_INCOMPLETE');
  const byId = new Map<number, Proposal>();
  for (const proposal of predictions.proposals) {
    const item = items.find(i => i.repositoryId === proposal.repositoryId);
    if (!item || byId.has(proposal.repositoryId)) throw new Error('PREDICTION_SPLIT_OR_ID_MISMATCH');
    byId.set(proposal.repositoryId, await validateProposal(proposal, item.evidence, ontology, predictions.recipe));
  }
  const gold = new Map(labels.gold.map(g => [g.repositoryId, g]));
  const observations = items.map(i => observe(gold.get(i.repositoryId)!, byId.get(i.repositoryId), ontology));
  const metrics = summarize(observations);
  // Resample whole repositories, preserving correlated labels within each example.
  let randomState = parseInt(packet.datasetId.slice(0, 8), 16) || 1;
  const random = () => { randomState ^= randomState << 13; randomState ^= randomState >>> 17; randomState ^= randomState << 5; return (randomState >>> 0) / 4294967296; };
  const bootstraps = Array.from({ length: 200 }, () => summarize(observations.map(() => observations[Math.floor(random() * observations.length)]!)));
  const interval = (values: (number | null)[]) => {
    const finite = values.filter((n): n is number => n !== null).sort((a, b) => a - b);
    return finite.length >= 180 ? { low: finite[Math.floor((finite.length - 1) * .025)]!, high: finite[Math.ceil((finite.length - 1) * .975)]!, validReplicates: finite.length } : null;
  };
  return { schemaVersion: 1, metricsVersion: 'classification-metrics-v1', status: metrics.knownDimensions ? 'evaluated' : 'no_assessable_labels',
    datasetId: packet.datasetId, ontologyHash: packet.ontologyHash, labelsHash: labels.labelsHash, predictionsHash: await hash(predictions), split: predictions.split, recipe: predictions.recipe,
    examples: items.length, predictionsReceived: byId.size, missingPredictions: items.length - byId.size,
    humanReview: { attestationVerifiedCryptographically: false, reviewedPairs: labels.reviewedPairs, agreement: labels.agreement, disagreementsAdjudicated: labels.disagreements.length },
    metrics, confidenceIntervals: { method: 'repository-bootstrap-percentile-95' as const, replicates: 200,
      macroF1: interval(bootstraps.map(b => b.macroF1)), precision: interval(bootstraps.map(b => b.exact.precision)) },
    releaseApproved: false, limitations: ['Human provenance is an attestation requiring maintainer verification, not proof of identity.',
      'Unknown dimensions are excluded, not treated as negative labels; missing predictions count as abstentions and false negatives where gold is positive.',
      'Macro F1 covers labels with gold support or assessed predictions; unused ontology labels do not receive a perfect score.',
      'Brier/calibration use reported positive probabilities only; they do not measure full-label calibration or uncalibrated scores.',
      'Quality thresholds and provider activation require separate human acceptance. Small strata may have wide or unavailable intervals.'] };
}

export type EvaluationReport = Awaited<ReturnType<typeof evaluate>>;
export function compareReports(before: EvaluationReport, after: EvaluationReport) {
  if (['datasetId', 'ontologyHash', 'labelsHash', 'split', 'metricsVersion'].some(key => before[key as keyof EvaluationReport] !== after[key as keyof EvaluationReport])) throw new Error('INCOMPARABLE_EVALUATIONS');
  const oldScore = before.metrics.macroF1; const newScore = after.metrics.macroF1;
  return { macroF1Delta: oldScore !== null && newScore !== null ? newScore - oldScore : null,
    regressionBeyondProposedTolerance: oldScore !== null && newScore !== null ? oldScore - newScore > 0.02 : null, releaseApproved: false };
}
