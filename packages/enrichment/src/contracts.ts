import { z } from 'zod';
import { githubId, hash, timestamp } from '../../catalog/src/model.ts';
import { recipeSchema, validateEvidence } from '../../classification/src/contracts.ts';
import type { Evidence, Recipe } from '../../classification/src/contracts.ts';
import { sha256 } from '../../ontology/src/ontology.ts';

export const draftSchema = recipeSchema.extend({
  repositoryId: githubId, inputHash: sha256, generatedAt: timestamp,
  origin: z.literal('generated'), reviewStatus: z.literal('needs_review'),
  text: z.string().trim().min(1).max(1000), evidenceIds: z.array(z.string()).min(1).max(16),
});
export type DescriptionDraft = z.infer<typeof draftSchema>;
export const usageSchema = z.strictObject({ inputTokens: z.number().int().nonnegative().max(1000000), outputTokens: z.number().int().nonnegative().max(1000000) });
export type Usage = z.infer<typeof usageSchema>;
export const outcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('success'), draft: z.unknown(), usage: usageSchema }),
  z.strictObject({ kind: z.literal('retryable'), usage: usageSchema }),
  z.strictObject({ kind: z.literal('permanent'), usage: usageSchema }),
]);
export interface Describer {
  readonly mode: 'disabled' | 'simulation';
  describe(evidence: Evidence, recipe: Recipe, limits: { inputTokens: number; outputTokens: number; signal: AbortSignal }): Promise<unknown>;
}
/** No transport, credential or paid mode is shipped. Simulation adapters are injected by tests. */
export class DisabledDescriber implements Describer {
  readonly mode = 'disabled';
  async describe(): Promise<never> { throw new Error('DESCRIPTION_PROVIDER_DISABLED'); }
}
const micros = z.number().int().nonnegative().max(1000000000);
export const policySchema = z.strictObject({
  mode: z.enum(['disabled', 'simulation']), dailyMicros: micros, monthlyMicros: micros, bootstrapMicros: micros,
  inputMicrosPerToken: z.number().int().min(1).max(1000), outputMicrosPerToken: z.number().int().min(1).max(1000),
  inputTokens: z.number().int().min(1).max(16000), outputTokens: z.number().int().min(1).max(160),
  concurrency: z.number().int().min(1).max(2), attempts: z.number().int().min(1).max(3),
});
export type Policy = z.infer<typeof policySchema>;
export const DISABLED_POLICY: Policy = { mode: 'disabled', dailyMicros: 0, monthlyMicros: 0, bootstrapMicros: 0,
  inputMicrosPerToken: 1, outputMicrosPerToken: 1, inputTokens: 16000, outputTokens: 160, concurrency: 2, attempts: 3 };
export const LEASE_MS = 60000;
export async function descriptionKey(evidence: Evidence, recipe: Recipe): Promise<string> {
  return hash({ kind: 'description', repositoryId: evidence.repository.repository.id, inputHash: evidence.inputHash, recipe });
}
export function inputReservation(evidence: Evidence): number {
  // Conservative simulation envelope: one token per serialized UTF-8 byte + 1024 prompt tokens.
  // A live adapter must prove its tokenizer, framing and all billed processing fit this envelope.
  return new TextEncoder().encode(JSON.stringify(evidence)).byteLength + 1024;
}
export async function validateDraft(value: unknown, evidence: Evidence, recipe: Recipe): Promise<DescriptionDraft> {
  await validateEvidence(evidence); recipeSchema.parse(recipe); const draft = draftSchema.parse(value);
  if (draft.repositoryId !== evidence.repository.repository.id || draft.inputHash !== evidence.inputHash
    || (['provider', 'model', 'promptVersion'] as const).some(k => recipe[k] !== draft[k])) throw new Error('DRAFT_PROVENANCE_MISMATCH');
  const refs = new Set(evidence.excerpts.map(e => e.id));
  if (new Set(draft.evidenceIds).size !== draft.evidenceIds.length || draft.evidenceIds.some(id => !refs.has(id))) throw new Error('DRAFT_EVIDENCE_MISMATCH');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(draft.text)) throw new Error('INVALID_DRAFT_TEXT');
  return draft;
}
