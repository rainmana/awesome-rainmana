import { expect, it } from 'vitest';
import { fromGitHub, reconcile, recordHashes, repositorySchema } from '../packages/catalog/src/model.ts';
import { record, TIME, upstream } from './fixtures.ts';

it('metric-only changes and retrieval times do not change semantic input hashes', async () => {
  const first = record(1); const second = structuredClone(first);
  second.repository.stars = 1000; second.repository.forks = 50; second.repository.updatedAt = TIME;
  second.repository.observedAt = '2026-11-30T00:00:00Z';
  const a = await recordHashes(first); const b = await recordHashes(second);
  expect(a.semantic).toBe(b.semantic); expect(a.metadata).not.toBe(b.metadata);
  const retrieved = structuredClone(first); retrieved.repository.observedAt = second.repository.observedAt;
  expect(await recordHashes(retrieved)).toEqual(a);
});

it('changed factual input changes the semantic hash; provider-looking endorsements do not enter the record', async () => {
  const row = upstream(1, { personalStatus: 'Personally recommended', private_notes: 'CANARY', editorial: { recommendation: true } });
  const projected = fromGitHub(row.repo, TIME);
  expect(projected).not.toHaveProperty('personalStatus'); expect(JSON.stringify(projected)).not.toContain('CANARY');
  expect(repositorySchema.safeParse({ ...projected, private_notes: 'CANARY' }).success).toBe(false);
  const a = record(1); const b = structuredClone(a); b.repository.description = 'A different capability.';
  expect((await recordHashes(a)).semantic).not.toBe((await recordHashes(b)).semantic);
});

it('normalizes topic order for hashes and preserves stable IDs through renames', async () => {
  const old = record(1); const current = structuredClone(old);
  current.repository.fullName = 'new-owner/renamed'; current.repository.url = 'https://github.com/new-owner/renamed';
  const report = await reconcile([old, record(2)], [current], [2]);
  expect(report.renamed).toEqual([1]); expect(report.added).toEqual([]);
  expect(report.notSeen).toEqual([2]); expect(report.repeatedlyNotSeen).toEqual([2]);
  expect(report).not.toHaveProperty('deleted'); expect(report).not.toHaveProperty('unstarred');
  old.repository.topics = ['z', 'a']; current.repository = { ...old.repository, topics: ['a', 'z'] };
  expect((await recordHashes(old)).semantic).toBe((await recordHashes(current)).semantic);
});

it('refuses to reconcile an empty or duplicate candidate', async () => {
  await expect(reconcile([record(1)], [])).rejects.toThrow('INVALID_RECONCILIATION_INPUT');
  await expect(reconcile([record(1)], [record(2), record(2)])).rejects.toThrow('INVALID_RECONCILIATION_INPUT');
});

it('flags reused names as distinct identities instead of overwriting their history', async () => {
  const previous = record(1); const replacement = record(2);
  replacement.repository.fullName = previous.repository.fullName; replacement.repository.url = previous.repository.url;
  const report = await reconcile([previous], [replacement]);
  expect(report.nameReused).toEqual([2]); expect(report.added).toEqual([2]); expect(report.notSeen).toEqual([1]);
});

it('checks all historical owners on rename, but does not treat an identity reclaiming only its own name as reuse', async () => {
  const previous = record(2); const renamed = structuredClone(previous);
  renamed.repository.fullName = 'sample/OLD'; renamed.repository.url = 'https://github.com/sample/OLD';
  const ownAlias = { githubId: 2, fullName: 'sample/old' };
  const reclaimed = await reconcile([previous], [renamed], [], [ownAlias]);
  expect(reclaimed.renamed).toEqual([2]); expect(reclaimed.nameReused).toEqual([]);
  const reused = await reconcile([previous], [renamed], [], [{ githubId: 1, fullName: 'sample/old' }, ownAlias]);
  expect(reused.renamed).toEqual([2]); expect(reused.nameReused).toEqual([2]); expect(reused.added).toEqual([]);
});
