import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localEligibility } from './local-eligibility.ts';

const command=process.argv[2];
try{
  if(command!=='prepare'&&command!=='status')throw new Error('USE_PREPARE_OR_STATUS');
  const local=await localEligibility(resolve('.local/eligibility-d1'));
  try{
    if(command==='prepare')for(const sql of (await readFile(new URL('../migrations/admin/0001_reviews.sql',import.meta.url),'utf8')).split(';').filter(s=>s.trim()))await local.db.prepare(sql).run();
    const exists=await local.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='admin_decision_events'").first<number>('n');
    const decisions=exists?await local.db.prepare('SELECT count(*) AS n FROM admin_decision_events').first<number>('n'):0;
    console.log(JSON.stringify({mode:'local_admin_review',schemaPrepared:exists===1,recordedDecisions:decisions,publication:'disabled',hostedWrites:0}));
  }finally{await local.runtime.dispose();}
}catch{console.error('ADMIN_LOCAL_COMMAND_FAILED');process.exitCode=1;}
