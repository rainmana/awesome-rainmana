import { D1PageCache, ShadowStore } from '../../../packages/catalog/src/store.ts';
import type { RunHandle } from '../../../packages/catalog/src/store.ts';
import { reconcile } from '../../../packages/catalog/src/model.ts';
import { capturePublicStars } from '../../../packages/providers/src/github.ts';
import type { GitHubOptions } from '../../../packages/providers/src/github.ts';

export async function synchronize(store: ShadowStore, options: Omit<GitHubOptions, 'knownPublicIds' | 'onPage' | 'onRestrictions'>) {
  await store.expireAbandonedRuns();
  const previous = await store.latest();
  const runId = `github:${crypto.randomUUID()}`;
  let handle: RunHandle | null;
  try { handle = await store.start(runId, 'github', options.owner); }
  catch (error) {
    return { ok: false as const, runId, code: error instanceof Error && error.message === 'SOURCE_RUN_ACTIVE' ? 'SOURCE_RUN_ACTIVE' : 'SYNC_START_FAILED', publication: 'disabled' as const };
  }
  if (!handle) throw new Error('RUN_ID_CONFLICT');
  try {
    const result = await capturePublicStars({ ...options,
      cache: options.cache ?? new D1PageCache(store.db, store.now), knownPublicIds: await store.knownIds(),
      onPage: (receipt, records) => store.addEntries(handle, records, receipt),
      onRestrictions: (items, time) => store.restrict(items, time),
    });
    if (!result.ok) { await store.fail(handle, result.code, result.retryAt); return { runId, ...result }; }
    // Calculate the report before completion. It is informational, never permission to publish.
    const priorEntries = await store.discoveryHistory();
    const priorMissing = previous ? (await store.reconciliation(previous.id))?.notSeen ?? [] : [];
    const changes = await reconcile(priorEntries, result.capture.records, priorMissing, await store.discoveryAliases());
    const cache = options.cache;
    if (!cache) await new D1PageCache(store.db, store.now).prune();
    await store.complete(handle, result.capture.records.length, result.capture.fingerprint, changes);
    return { ok: true as const, runId, records: result.capture.records.length,
      pages: result.capture.pages.length, excludedRows: result.capture.pages.reduce((n, p) => n + p.excludedCount, 0),
      conditionalPages: result.capture.pages.filter(p => p.status === 304).length,
      fingerprint: result.capture.fingerprint,
      changes: Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, value.length])),
      publication: 'disabled' as const };
  } catch {
    await store.fail(handle, 'STORE_OR_RECONCILIATION_FAILED');
    return { ok: false as const, runId, code: 'STORE_OR_RECONCILIATION_FAILED', publication: 'disabled' as const };
  }
}
