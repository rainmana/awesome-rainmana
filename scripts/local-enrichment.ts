import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import type { D1Database } from '@cloudflare/workers-types';

export async function localEnrichment(persist: string | boolean = false) {
  const runtime = new Miniflare({ cf: false, modules: true, script: 'export default { fetch() { return new Response("Not found", {status:404}); } };',
    compatibilityDate: '2026-07-30', d1Databases: { ENRICHMENT_DB: 'rainmana-enrichment-local' }, d1Persist: persist });
  const db = await runtime.getD1Database('ENRICHMENT_DB') as unknown as D1Database;
  try {
    for (const sql of (await readFile(new URL('../migrations/enrichment/0001_enrichment.sql', import.meta.url), 'utf8')).split(';').filter(s => s.trim())) await db.prepare(sql).run();
    return { runtime, db };
  } catch (error) { await runtime.dispose(); throw error; }
}
