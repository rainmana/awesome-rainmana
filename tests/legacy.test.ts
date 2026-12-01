import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localDatabase } from '../scripts/local-d1.ts';
import { importLegacy, loadLegacyImport } from '../packages/catalog/src/legacy.ts';
import { ShadowStore } from '../packages/catalog/src/store.ts';

let local: Awaited<ReturnType<typeof localDatabase>> | undefined;
afterEach(async () => { await local?.runtime.dispose(); local = undefined; });

it('imports every real baseline catalog entry, supporting identity, description and source reference into D1 idempotently', async () => {
  const data = await loadLegacyImport(process.cwd());
  local = await localDatabase(); const store = new ShadowStore(local.db);
  const result = await importLegacy(store, data);
  expect(result).toMatchObject({ records: 3781, references: 12683, reused: false });
  expect(await local.db.prepare('SELECT count(*) AS n FROM repository_identities').first('n')).toBe(3787);
  expect(await local.db.prepare('SELECT count(*) AS n FROM discoveries').first('n')).toBe(3781);
  expect(await local.db.prepare('SELECT count(*) AS n FROM legacy_links').first('n')).toBe(12683);
  const restored = await store.entries(result.runId);
  expect(new Set(restored.map(r => r.repository.id))).toEqual(new Set(data.records.map(r => r.repository.id)));
  const originals = new Map(data.records.map(r => [r.repository.id, r]));
  expect(restored.every(r => r.repository.description === originals.get(r.repository.id)?.repository.description && r.starredAt === originals.get(r.repository.id)?.starredAt)).toBe(true);
  expect(await importLegacy(store, data)).toMatchObject({ reused: true, records: 3781 });
  expect(await local.db.prepare('SELECT count(*) AS n FROM legacy_links').first('n')).toBe(12683);
  expect(restored.every(r => r.repository.origin === 'legacy_catalog')).toBe(true);
});

it('a partial legacy import is invisible as a candidate and can be safely retried', async () => {
  const data = await loadLegacyImport(process.cwd());
  local = await localDatabase(); const store = new ShadowStore(local.db);
  const original = store.addEntries.bind(store);
  const failure = vi.spyOn(store, 'addEntries').mockImplementationOnce(async (...args) => { await original(...args); throw new Error('simulated interruption'); });
  await expect(importLegacy(store, data)).rejects.toThrow('BASELINE_IMPORT_FAILED');
  expect(await local.db.prepare('SELECT count(*) AS n FROM eligible_shadow_entries').first('n')).toBe(0);
  expect(await local.db.prepare('SELECT count(*) AS n FROM discoveries').first('n')).toBe(0);
  failure.mockRestore();
  const result = await importLegacy(store, data);
  expect((await store.entries(result.runId)).length).toBe(3781);
  expect(await local.db.prepare('SELECT count(*) AS n FROM legacy_links').first('n')).toBe(12683);
});

it('rejects tampered audit artifacts before trusting the crosswalk or reading Git blobs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rainmana-baseline-'));
  try {
    const dir = join(root, 'docs/migration/baseline/f384250'); await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'SHA256SUMS'), '0'.repeat(64) + '  manifest.json\n');
    await writeFile(join(dir, 'manifest.json'), '{"private_notes":"CANARY"}');
    await expect(loadLegacyImport(root)).rejects.toThrow('BASELINE_CHECKSUM_MISMATCH');
  } finally { await rm(root, { recursive: true, force: true }); }
});
