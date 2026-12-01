import { z } from 'zod';
import { canonicalJson, githubId, hash, recordHashes, starRecordSchema, timestamp } from '../../catalog/src/model.ts';
import type { StarRecord } from '../../catalog/src/model.ts';
import { activeCategory, ancestors, categoryId, dimensions, dimensionSchema, ontologyHash, sha256, versionSchema } from '../../ontology/src/ontology.ts';
import type { Ontology } from '../../ontology/src/ontology.ts';

export const evidenceExcerptSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/), kind: z.enum(['upstream_metadata', 'readme']),
  url: z.url(), text: z.string().min(1).max(32768), contentHash: sha256,
  blobSha: z.string().regex(/^[a-f0-9]{40}$/).nullable(),
});
export const evidenceSchema = z.strictObject({
  repository: starRecordSchema, inputHash: sha256, excerpts: z.array(evidenceExcerptSchema).min(1).max(16),
});
export type Evidence = z.infer<typeof evidenceSchema>;
export const recipeSchema = z.strictObject({ provider: z.string().min(1).max(100), model: z.string().min(1).max(100), promptVersion: z.string().min(1).max(100) });
export type Recipe = z.infer<typeof recipeSchema>;
export const proposalSchema = recipeSchema.extend({
  repositoryId: githubId, inputHash: sha256, ontologyVersion: versionSchema, ontologyHash: sha256, generatedAt: timestamp,
  assignments: z.array(z.strictObject({ categoryId, score: z.number().min(0).max(1),
    scoreKind: z.enum(['provider_probability', 'uncalibrated_score']), evidenceIds: z.array(z.string()).min(1).max(16) })).max(200),
  abstainedDimensions: z.array(dimensionSchema).max(9),
  negativeDimensions: z.array(dimensionSchema).max(9),
});
export type Proposal = z.infer<typeof proposalSchema>;
const distinct = <T>(values: T[]) => new Set(values).size === values.length;

async function inputHash(repository: StarRecord, excerpts: Evidence['excerpts']): Promise<string> {
  return hash({ semanticHash: (await recordHashes(repository)).semantic, excerpts });
}
export async function makeEvidence(value: unknown): Promise<Evidence> {
  const repository = starRecordSchema.parse(value);
  const r = repository.repository;
  const text = canonicalJson({ name: r.fullName, upstreamDescription: r.description, sourceLanguage: r.language, sourceTopics: r.topics });
  const excerpts: Evidence['excerpts'] = [{ id: 'metadata', kind: 'upstream_metadata', url: r.url, text, contentHash: await hash(text), blobSha: null }];
  return validateEvidence({ repository, excerpts, inputHash: await inputHash(repository, excerpts) });
}
export async function validateEvidence(value: unknown): Promise<Evidence> {
  const evidence = evidenceSchema.parse(value); const base = evidence.repository.repository.url.toLowerCase();
  if (!distinct(evidence.excerpts.map(e => e.id))) throw new Error('DUPLICATE_EVIDENCE');
  let bytes = 0;
  for (const e of evidence.excerpts) {
    const url = new URL(e.url);
    if (url.origin !== 'https://github.com' || url.username || url.password || url.hash || url.search
      || !(e.url.toLowerCase() === base || e.url.toLowerCase().startsWith(base + '/'))
      || (e.kind === 'readme' && e.blobSha === null) || await hash(e.text) !== e.contentHash) throw new Error('INVALID_EVIDENCE');
    bytes += new TextEncoder().encode(e.text).byteLength;
  }
  if (bytes > 32768 || await inputHash(evidence.repository, evidence.excerpts) !== evidence.inputHash) throw new Error('INVALID_EVIDENCE');
  return evidence;
}
export async function validateProposal(value: unknown, evidenceValue: Evidence, ontology: Ontology, recipe: Recipe): Promise<Proposal> {
  const evidence = await validateEvidence(evidenceValue); const proposal = proposalSchema.parse(value);
  recipeSchema.parse(recipe);
  if (proposal.repositoryId !== evidence.repository.repository.id || proposal.inputHash !== evidence.inputHash
    || proposal.ontologyVersion !== ontology.version || proposal.ontologyHash !== await ontologyHash(ontology)
    || (['provider', 'model', 'promptVersion'] as const).some(k => recipe[k] !== proposal[k])) throw new Error('STALE_OR_FOREIGN_PROPOSAL');
  if (!distinct(proposal.assignments.map(a => a.categoryId)) || !distinct(proposal.abstainedDimensions) || !distinct(proposal.negativeDimensions)) throw new Error('DUPLICATE_CLASSIFICATION');
  const assignedDimensions = new Set(proposal.assignments.map(a => activeCategory(ontology, a.categoryId).dimension));
  if (dimensions.some(d => +assignedDimensions.has(d) + +proposal.abstainedDimensions.includes(d) + +proposal.negativeDimensions.includes(d) !== 1)) throw new Error('INCOMPLETE_CLASSIFICATION');
  const refs = new Set(evidence.excerpts.map(e => e.id));
  for (const a of proposal.assignments) if (!distinct(a.evidenceIds) || a.evidenceIds.some(id => !refs.has(id))) throw new Error('UNKNOWN_EVIDENCE');
  return proposal;
}

export const overrideCommandSchema = z.strictObject({
  repositoryId: githubId, ontologyVersion: versionSchema, ontologyHash: sha256,
  expectedRevision: z.number().int().nonnegative(), includes: z.array(categoryId).max(200), excludes: z.array(categoryId).max(200),
});
export type OverrideCommand = z.infer<typeof overrideCommandSchema>;
export type Overrides = Pick<OverrideCommand, 'includes' | 'excludes'>;
export function validateOverrides(value: unknown, ontology: Ontology): Overrides {
  const result = z.strictObject({ includes: z.array(categoryId).max(200), excludes: z.array(categoryId).max(200) }).parse(value);
  if (!distinct(result.includes) || !distinct(result.excludes)) throw new Error('DUPLICATE_OVERRIDE');
  for (const id of [...result.includes, ...result.excludes]) activeCategory(ontology, id);
  return result;
}
export function effectiveLabels(ontology: Ontology, machineIds: string[], overridesValue: Overrides): string[] {
  const overrides = validateOverrides(overridesValue, ontology);
  const excluded = new Set(overrides.excludes); const result = new Set<string>();
  for (const id of [...machineIds, ...overrides.includes]) {
    activeCategory(ontology, id);
    const lineage = ancestors(ontology, id);
    // Excluding a parent also suppresses descendants, including contradictory manual includes.
    if ([...lineage].some(parent => excluded.has(parent))) continue;
    for (const parent of lineage) result.add(parent);
  }
  return [...result].sort();
}

export interface Classifier { classify(evidence: Evidence, ontology: Ontology, recipe: Recipe): Promise<Proposal> }
/** No credential, transport or enable switch exists until the paid pilot is separately authorized. */
export class DisabledClassifier implements Classifier {
  async classify(_evidence: Evidence, _ontology: Ontology, _recipe: Recipe): Promise<Proposal> { throw new Error('CLASSIFICATION_PROVIDER_DISABLED'); }
}
