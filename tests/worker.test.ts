import { afterEach, expect, it } from 'vitest';
import { createFetchMock, Miniflare } from 'miniflare';
import { readFile } from 'node:fs/promises';
import type { D1Database } from '@cloudflare/workers-types';
import { ShadowStore } from '../packages/catalog/src/store.ts';
import { hash } from '../packages/catalog/src/model.ts';
import { record, upstream } from './fixtures.ts';

let runtime: Miniflare | undefined;
afterEach(async () => { await runtime?.dispose(); runtime = undefined; });

async function worker(mode: string) {
  const mock = createFetchMock(); mock.disableNetConnect();
  mock.get('https://api.github.com').intercept({ path: '/users/rainmana/starred?per_page=100&sort=created&direction=asc&page=1' })
    .reply(200, JSON.stringify([upstream(1)]), { headers: { 'content-type': 'application/json' } }).persist();
  runtime = new Miniflare({ cf: false, modules: true, scriptPath: 'dist/ingest.js', compatibilityDate: '2026-07-30',
    bindings: { MODE: mode }, d1Databases: { SHADOW_DB: 'worker-test' }, fetchMock: mock });
  const db = await runtime.getD1Database('SHADOW_DB');
  const sql = await readFile('migrations/shadow/0001_catalog.sql', 'utf8');
  for (const statement of sql.split(';').map(s => s.trim()).filter(Boolean)) await db.prepare(statement).run();
  return { db, target: await runtime.getWorker(), mock };
}

it('executes a scheduled-only shadow sync inside the actual workerd runtime', async () => {
  const { target, db } = await worker('shadow');
  const store = new ShadowStore(db as unknown as D1Database);
  const baseline = (await store.start('baseline-fixture', 'legacy', 'fixture'))!;
  await store.addEntries(baseline, [record(1)]); await store.complete(baseline, 1, await hash([1]));
  const result = await target.scheduled();
  expect(result.outcome).toBe('ok');
  expect(await db.prepare("SELECT count(*) AS n FROM sync_runs WHERE state='complete' AND kind='github'").first('n')).toBe(1);
  expect(await db.prepare('SELECT count(*) AS n FROM eligible_shadow_entries').first('n')).toBe(2);
  for (const path of ['/', '/sync', '/admin', '/__scheduled']) {
    const response = await target.fetch(`https://shadow.invalid${path}`, { method: 'POST' });
    expect(response.status).toBe(404); expect(response.headers.get('cache-control')).toBe('no-store');
  }
});

it('requires the preserved baseline before a scheduled traversal can start', async () => {
  const { target, db } = await worker('shadow');
  expect((await target.scheduled()).outcome).not.toBe('ok');
  expect(await db.prepare('SELECT count(*) AS n FROM sync_runs').first('n')).toBe(0);
});

it('refuses a scheduled run unless the explicit mode is shadow', async () => {
  const { target, db } = await worker('production');
  const result = await target.scheduled();
  expect(result.outcome).not.toBe('ok');
  expect(await db.prepare('SELECT count(*) AS n FROM sync_runs').first('n')).toBe(0);
});
