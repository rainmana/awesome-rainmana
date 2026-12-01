import { outcomeSchema, validateDraft } from './contracts.ts';
import type { Describer } from './contracts.ts';
import type { EnrichmentStore } from './store.ts';

export type ProcessResult = 'disabled' | 'deferred' | 'complete' | 'rejected' | 'uncertain';
export async function processDescription(store: EnrichmentStore, key: string, provider: Describer, timeoutMs = 30000): Promise<ProcessResult> {
  if (store.policy.mode !== 'simulation' || provider.mode !== 'simulation') return 'disabled';
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw new Error('INVALID_TIMEOUT');
  const lease = await store.claim(key); if (!lease) return 'deferred';
  if (!(await store.dispatch(lease))) return 'deferred';
  const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = outcomeSchema.safeParse(await Promise.race([
      provider.describe(structuredClone(lease.evidence), structuredClone(lease.recipe), { inputTokens: store.policy.inputTokens, outputTokens: store.policy.outputTokens, signal: controller.signal }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('TIMEOUT')); }, timeoutMs); }),
    ]));
    if (!result.success) { await store.uncertain(lease); return 'uncertain'; }
    const outcome = result.data;
    if (outcome.kind !== 'success') { await store.settle(lease, outcome.usage, null, outcome.kind === 'retryable'); return 'rejected'; }
    let draft;
    try { draft = await validateDraft(outcome.draft, lease.evidence, lease.recipe); }
    catch { await store.settle(lease, outcome.usage, null, true); return 'rejected'; }
    return await store.settle(lease, outcome.usage, draft, false) ? 'complete' : 'rejected';
  } catch {
    // A timeout/transport exception can still be billed. Never release or automatically retry it.
    await store.uncertain(lease); return 'uncertain';
  } finally { if (timer) clearTimeout(timer); }
}
