import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localDatabase } from '../scripts/local-d1.ts';
import { hash } from '../packages/catalog/src/model.ts';
import { ShadowStore } from '../packages/catalog/src/store.ts';
import { synchronize } from '../workers/ingest/src/sync.ts';
import { github, options, pageUrl, record, response, TIME, upstream } from './fixtures.ts';

describe('real local D1 candidate isolation', () => {
  let local: Awaited<ReturnType<typeof localDatabase>>;
  let store: ShadowStore;
  beforeEach(async () => { local = await localDatabase(); store = new ShadowStore(local.db); });
  afterEach(async () => { await local.runtime.dispose(); });
  async function seed() {
    const handle = (await store.start('baseline', 'legacy', 'fixture'))!;
    await store.addEntries(handle, [record(1), record(2)]);
    await store.complete(handle, 2, await hash([1, 2]));
    return store.entries('baseline');
  }

  it('a partial failed run cannot replace or modify the previous complete catalog', async () => {
    const original = await seed();
    const result = await synchronize(store, { ...options, fetch: async input => String(input).includes('page=1')
      ? response([upstream(1)], pageUrl(2)) : new Response('untrusted error', { status: 500 }) });
    expect(result.ok).toBe(false);
    expect((await store.latest())?.id).toBe('baseline');
    expect(await store.entries('baseline')).toEqual(original);
    await expect(store.entries(result.runId)).rejects.toThrow('RUN_NOT_COMPLETE');
    expect((await store.getRun(result.runId))?.state).toBe('failed');
    expect(await local.db.prepare('SELECT count(*) AS n FROM discoveries').first('n')).toBe(2);
  });

  it('an empty sync is failed and cannot erase baseline discoveries', async () => {
    await seed(); const result = await synchronize(store, { ...options, fetch: github([[]]) });
    expect(result).toMatchObject({ ok: false, code: 'EMPTY_CATALOG' });
    expect((await store.entries('baseline')).length).toBe(2);
  });

  it('limits the source to one running traversal, including concurrent start attempts', async () => {
    const attempts = await Promise.allSettled([store.start('one', 'github', 'rainmana'), store.start('two', 'github', 'rainmana')]);
    expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(1);
    expect(await local.db.prepare("SELECT count(*) AS n FROM sync_runs WHERE state='running'").first('n')).toBe(1);
    const result = await synchronize(store, { ...options, fetch: github([[upstream(1)]]) });
    expect(result).toMatchObject({ ok: false, code: 'SOURCE_RUN_ACTIVE' });
  });

  it('atomically records complete candidates, rename aliases and only Discovered status', async () => {
    await seed();
    const result = await synchronize(store, { ...options, fetch: github([[upstream(1, { full_name: 'sample/new-name', html_url: 'https://github.com/sample/new-name', personalStatus: 'Personally recommended' }), upstream(2)]]) });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('unexpected failure');
    expect(result.changes.renamed).toBe(1);
    expect(await local.db.prepare('SELECT full_name FROM repository_aliases WHERE github_id=1 ORDER BY full_name').all()).toMatchObject({ results: [{ full_name: 'sample/new-name' }, { full_name: 'sample/repo-1' }] });
    expect(await local.db.prepare('SELECT DISTINCT personal_status FROM discoveries').all()).toMatchObject({ results: [{ personal_status: 'Discovered' }] });
    await expect(local.db.prepare("UPDATE discoveries SET personal_status='Personally recommended'").run()).rejects.toThrow();
    expect((await store.entries('baseline'))[0]?.repository.fullName).toBe('sample/repo-1');
  });

  it('retains historical discoveries when a repository is missing without asserting unstarring/deletion', async () => {
    await seed(); const result = await synchronize(store, { ...options, fetch: github([[upstream(1)]]) });
    expect(result.ok && result.changes.notSeen).toBe(1);
    expect(await local.db.prepare('SELECT count(*) AS n FROM discoveries').first('n')).toBe(2);
    expect((await store.entries('baseline')).length).toBe(2);
    expect(result).not.toHaveProperty('deleted');
    const repeated = await synchronize(store, { ...options, fetch: github([[upstream(1)]]) });
    expect(repeated.ok && repeated.changes.notSeen).toBe(1);
    expect(repeated.ok && repeated.changes.repeatedlyNotSeen).toBe(1);
    const returned = await synchronize(store, { ...options, fetch: github([[upstream(1), upstream(2)]]) });
    expect(returned.ok && returned.changes.added).toBe(0);
    expect(returned.ok && returned.changes.notSeen).toBe(0);
  });

  it('applies known visibility restrictions even when the overall run fails, without storing new private identities', async () => {
    await seed();
    const secret = 'NEVER_PERSIST_PRIVATE_CANARY';
    const result = await synchronize(store, { ...options, fetch: async input => {
      const n = Number(new URL(String(input)).searchParams.get('page'));
      if (n === 1) return response([upstream(2)], pageUrl(2));
      if (n === 2) return response([upstream(1, { private: true, visibility: 'private', description: secret }), upstream(99, { private: true, visibility: 'private', full_name: secret, description: secret })], pageUrl(3));
      return new Response(null, { status: 500 });
    } });
    expect(result.ok).toBe(false);
    expect((await store.entries('baseline')).map(r => r.repository.id)).toEqual([2]);
    expect(await local.db.prepare('SELECT count(*) AS n FROM run_entries WHERE run_id=?').bind('baseline').first('n')).toBe(2);
    expect(await local.db.prepare('SELECT github_id FROM visibility_restrictions').all()).toMatchObject({ results: [{ github_id: 1 }] });
    expect((await store.knownIds()).has(99)).toBe(false);
    const persisted = await Promise.all(['run_entries', 'run_pages', 'page_cache', 'sync_runs', 'repository_identities', 'visibility_restrictions'].map(t => local.db.prepare(`SELECT * FROM ${t}`).all()));
    expect(JSON.stringify([persisted, result, await store.summary()])).not.toContain(secret);
  });

  it('fences stale writers when restarting an incomplete run', async () => {
    let time = Date.parse(TIME); store = new ShadowStore(local.db, () => new Date(time));
    const old = (await store.start('retryable', 'legacy', 'fixture'))!;
    await store.addEntries(old, [record(1)]);
    await expect(store.start('retryable', 'legacy', 'fixture')).rejects.toThrow('RUN_ACTIVE');
    time += 21 * 60_000;
    const next = (await store.start('retryable', 'legacy', 'fixture'))!;
    await expect(store.addEntries(old, [record(3)])).rejects.toThrow('RUN_LEASE_LOST');
    await store.fail(old, 'STALE_ERROR');
    expect((await store.getRun(next.id))?.state).toBe('running');
    await store.addEntries(next, [record(2)]); await store.complete(next, 1, await hash([2]));
    expect((await store.entries(next.id)).map(r => r.repository.id)).toEqual([2]);
    expect(await store.start(next.id, 'legacy', 'fixture')).toBeNull();
  });

  it('marks abandoned runs failed without touching a completed run or accepting late writes', async () => {
    await seed();
    let time = Date.parse(TIME); store = new ShadowStore(local.db, () => new Date(time));
    const abandoned = (await store.start('abandoned', 'github', 'fixture'))!;
    await store.addEntries(abandoned, [record(3)]);
    time += 21 * 60_000; await store.expireAbandonedRuns();
    expect(await store.getRun(abandoned.id)).toMatchObject({ state: 'failed', error_code: 'RUN_ABANDONED' });
    await expect(store.addEntries(abandoned, [record(4)])).rejects.toThrow('RUN_LEASE_LOST');
    expect((await store.entries('baseline')).length).toBe(2);
  });

  it('rejects invalid public DTOs and incomplete counts without completing a candidate', async () => {
    const handle = (await store.start('invalid', 'github', 'fixture'))!;
    const bad = { ...record(1), private_notes: 'PRIVATE_CANARY' };
    await expect(store.addEntries(handle, [bad])).rejects.toThrow();
    await store.addEntries(handle, [record(1)]);
    await expect(store.complete(handle, 2, await hash([1]))).rejects.toThrow('CANDIDATE_COUNT_MISMATCH');
    expect((await store.getRun(handle.id))?.state).toBe('running');
    expect(await local.db.prepare('SELECT count(*) AS n FROM eligible_shadow_entries').first('n')).toBe(0);
  });

  it('reuses durable D1 cache across successful runs and skips unchanged semantic work', async () => {
    await seed(); const transport = github([[upstream(1), upstream(2)]]);
    const first = await synchronize(store, { ...options, fetch: transport });
    const second = await synchronize(store, { ...options, fetch: transport });
    expect(first.ok && second.ok).toBe(true);
    if (!second.ok) throw new Error('unexpected failure');
    expect(second.conditionalPages).toBe(1);
    expect(second.changes.semanticChanged).toBe(0);
    expect(second.changes.unchanged).toBe(2);
  });

  it('replaces stale cached visibility when a previously public repository becomes private', async () => {
    await seed();
    await synchronize(store, { ...options, fetch: github([[upstream(1), upstream(2)]]) });
    const result = await synchronize(store, { ...options, fetch: github([[upstream(1, { private: true, visibility: 'private', description: 'PRIVATE_CANARY' }), upstream(2)]]) });
    expect(result.ok).toBe(true);
    expect((await store.entries('baseline')).map(r => r.repository.id)).toEqual([2]);
    expect(JSON.stringify(await local.db.prepare('SELECT payload_json FROM page_cache').all())).not.toContain('PRIVATE_CANARY');
  });

  it('reconciles a restricted discovery that returns public against its history without unrestricting it', async () => {
    await seed();
    await synchronize(store, { ...options, fetch: github([[upstream(1, { private: true, visibility: 'private' }), upstream(2)]]) });
    const returnedRows = [upstream(1, { full_name: 'sample/returned', html_url: 'https://github.com/sample/returned', description: 'Changed while absent.' }), upstream(2)];
    const returned = await synchronize(store, { ...options, fetch: github([returnedRows]) });
    expect(returned.ok).toBe(true);
    if (!returned.ok) throw new Error('unexpected failure');
    expect(await store.reconciliation(returned.runId)).toMatchObject({ added: [], renamed: [1], metadataChanged: [1], semanticChanged: [1] });
    expect((await store.entries(returned.runId)).map(r => r.repository.id)).toEqual([2]);
    const repeated = await synchronize(store, { ...options, fetch: github([returnedRows]) });
    expect(repeated.ok).toBe(true);
    if (!repeated.ok) throw new Error('unexpected failure');
    expect(await store.reconciliation(repeated.runId)).toMatchObject({ added: [], renamed: [], unchanged: [1, 2] });
    expect((await store.entries(repeated.runId)).map(r => r.repository.id)).toEqual([2]);
    expect(await local.db.prepare('SELECT github_id FROM visibility_restrictions').all()).toMatchObject({ results: [{ github_id: 1 }] });
  });

  it('detects reuse of a retained alias after the original repository moved in an earlier run', async () => {
    await seed();
    const moved = upstream(1, { full_name: 'sample/moved', html_url: 'https://github.com/sample/moved' });
    const renamed = await synchronize(store, { ...options, fetch: github([[moved, upstream(2)]]) });
    expect(renamed.ok).toBe(true);
    const rows = [moved, upstream(2), upstream(3, { full_name: 'sample/repo-1', html_url: 'https://github.com/sample/repo-1' })];
    const reused = await synchronize(store, { ...options, fetch: github([rows]) });
    expect(reused.ok).toBe(true);
    if (!reused.ok) throw new Error('unexpected failure');
    expect(await store.reconciliation(reused.runId)).toMatchObject({ added: [3], nameReused: [3] });
    const repeated = await synchronize(store, { ...options, fetch: github([rows]) });
    expect(repeated.ok).toBe(true);
    if (!repeated.ok) throw new Error('unexpected failure');
    expect(await store.reconciliation(repeated.runId)).toMatchObject({ added: [], nameReused: [] });
  });
});
