import {mkdir,writeFile,readFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {canonicalJson,hash} from '../../catalog/src/model.ts';
import {sha256} from '../../ontology/src/ontology.ts';
import {reviewSchema} from './review.ts';

export async function writePrivateReview(root:string,idValue:string,value:unknown):Promise<string>{
  const id=sha256.parse(idValue);const review=reviewSchema.parse(value);if(await hash(review)!==id)throw new Error('REVIEW_HASH_MISMATCH');
  const content=canonicalJson(review)+'\n';await mkdir(root,{recursive:true,mode:0o700});const path=join(root,`${id}.json`);
  try{await writeFile(path,content,{mode:0o600,flag:'wx'});}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
    const stat=await lstat(path);if(!stat.isFile()||(stat.mode&0o077)!==0)throw new Error('REVIEW_FILE_NOT_PRIVATE');
    if(await readFile(path,'utf8')!==content)throw new Error('REVIEW_FILE_CONFLICT');}
  return path;
}
