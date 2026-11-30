import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import type { D1Database } from '@cloudflare/workers-types';

export async function localDatabase(persist: string | boolean = false) {
  const runtime = new Miniflare({ cf: false, modules: true, script: 'export default { fetch() { return new Response("Not found", {status:404}); } };',
    compatibilityDate: '2026-07-30', d1Databases: { SHADOW_DB: 'rainmana-shadow-local' }, d1Persist: persist });
  const db = await runtime.getD1Database('SHADOW_DB') as unknown as D1Database;
  const sql = await readFile(new URL('../migrations/shadow/0001_catalog.sql', import.meta.url), 'utf8');
  for (const statement of sql.split(';').map(s => s.trim()).filter(Boolean)) await db.prepare(statement).run();
  return { runtime, db };
}
