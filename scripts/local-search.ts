import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Miniflare } from 'miniflare';
import type { D1Database } from '@cloudflare/workers-types';

export async function localSearch(mode:'sample'|'catalog', persist=true) {
  const runtime=new Miniflare({cf:false,modules:true,script:'export default {fetch(){return new Response("Not found",{status:404})}}',compatibilityDate:'2026-07-30',
    d1Databases:{CATALOG_DB:'00000000-0000-0000-0000-000000000000'},d1Persist:persist?resolve(`.local/web-${mode}/v3/d1`):false});
  try {
    const db=await runtime.getD1Database('CATALOG_DB') as unknown as D1Database;
    for(const sql of (await readFile(new URL('../migrations/search/0001_search.sql',import.meta.url),'utf8')).split(';').filter(s=>s.trim()))await db.prepare(sql).run();
    return {runtime,db};
  }catch(error){await runtime.dispose();throw error;}
}
