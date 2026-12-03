import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validateOntology } from '../packages/ontology/src/ontology.ts';
import { sampleSnapshot } from '../packages/search/src/sample.ts';
import { indexSnapshot, revokeIndex } from '../packages/search/src/indexer.ts';
import { CatalogReader } from '../packages/search/src/reader.ts';
import { LocalReleaseStore } from '../packages/publication/src/store.ts';
import { localSearch } from './local-search.ts';
import { localPublication } from './local-publication.ts';
import { localDatabase } from './local-d1.ts';

async function main(){
  const command=process.argv[2];if(command!=='sample'&&command!=='catalog'&&command!=='status')throw new Error('USE_SAMPLE_CATALOG_OR_STATUS');
  const mode=command==='sample'?'sample':'catalog';const local=await localSearch(mode);
  try{
    if(command==='sample'){
      const ontology=validateOntology(JSON.parse(await readFile('ontology/v0.1.0/ontology.json','utf8')));
      await indexSnapshot(local.db,await sampleSnapshot(ontology),'sample');
      console.log(JSON.stringify({mode:'fictional_sample',projects:32,hostedWrites:0}));return;
    }
    const publication=await localPublication(resolve('.local/publication-d1'));
    try{
      const source=await localDatabase(resolve('.local/shadow-d1'));
      try{
        const store=new LocalReleaseStore(publication.db);
        const restrictions=await source.db.prepare('SELECT github_id FROM visibility_restrictions').all<{github_id:number}>();
        await store.revoke(restrictions.results.map(r=>r.github_id));
        const revoked=await publication.db.prepare('SELECT repository_id FROM public_revocations').all<{repository_id:number}>();
        await revokeIndex(local.db,revoked.results.map(r=>r.repository_id));
        const bundle=await store.current();
        // A withdrawn source also withdraws the public index. Never fall back to an old disk export.
        if(!bundle){await local.db.prepare('UPDATE catalog_head SET snapshot_id=NULL,revision=revision+1 WHERE id=1 AND snapshot_id IS NOT NULL').run();
          if(command==='catalog')throw new Error('ELIGIBLE_RELEASE_REQUIRED');}
        if(command==='catalog'&&bundle){
          await indexSnapshot(local.db,bundle.snapshot,'catalog');
          const current=await store.current();
          if(!current||current.snapshot.snapshotId!==bundle.snapshot.snapshotId){
            await local.db.prepare('UPDATE catalog_head SET snapshot_id=NULL,revision=revision+1 WHERE id=1').run();throw new Error('SOURCE_CHANGED_DURING_INDEX');}
        }
        const context=await new CatalogReader(local.db).context();
        console.log(JSON.stringify({mode:'local_catalog',readable:context!==null,projects:context?.expected_count??0,hostedWrites:0}));
      }finally{await source.runtime.dispose();}
    }finally{await publication.runtime.dispose();}
  }finally{await local.runtime.dispose();}
}
try{await main();}catch(e){console.error(e instanceof Error&&/^[A-Z_]{1,70}$/.test(e.message)?e.message:'SEARCH_COMMAND_FAILED');process.exitCode=1;}
