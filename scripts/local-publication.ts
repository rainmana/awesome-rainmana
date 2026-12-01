import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import type { D1Database } from '@cloudflare/workers-types';

export async function localPublication(persist: string | boolean = false) {
  const runtime = new Miniflare({ cf: false, modules: true, script: 'export default {fetch(){return new Response("Not found",{status:404})}}',
    compatibilityDate: '2026-07-30', d1Databases: { PUBLICATION_DB: 'rainmana-publication-local' }, d1Persist: persist });
  const db = await runtime.getD1Database('PUBLICATION_DB') as unknown as D1Database;
  try {
    for (const sql of (await readFile(new URL('../migrations/publication/0001_publication.sql', import.meta.url), 'utf8')).split(';').filter(s => s.trim())) await db.prepare(sql).run();
    return { runtime, db };
  } catch (error) { await runtime.dispose(); throw error; }
}
