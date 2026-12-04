import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import type { D1Database } from '@cloudflare/workers-types';
export async function localEligibility(persist:string|boolean=false){
  const runtime=new Miniflare({cf:false,modules:true,script:'export default {fetch(){return new Response("Not found",{status:404})}}',compatibilityDate:'2026-07-30',d1Databases:{ELIGIBILITY_DB:'rainmana-eligibility-local'},d1Persist:persist});
  try{const db=await runtime.getD1Database('ELIGIBILITY_DB') as unknown as D1Database;
    for(const sql of (await readFile(new URL('../migrations/eligibility/0001_eligibility.sql',import.meta.url),'utf8')).split(';').filter(s=>s.trim()))await db.prepare(sql).run();
    return {runtime,db};
  }catch(e){await runtime.dispose();throw e;}
}
