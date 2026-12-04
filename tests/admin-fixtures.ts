import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import type { D1Database } from '@cloudflare/workers-types';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { hash, reconcile } from '../packages/catalog/src/model.ts';
import { ShadowStore } from '../packages/catalog/src/store.ts';
import { readEligibilitySource } from '../packages/eligibility/src/source.ts';
import { EligibilityReviews } from '../packages/eligibility/src/review.ts';
import { AdminReviews } from '../packages/admin/src/reviews.ts';
import { record } from './fixtures.ts';

export const adminConfig={origin:'https://admin.example.test',issuer:'https://fixture.cloudflareaccess.com',audience:'a'.repeat(64),
  humans:[{subject:'fixture-maintainer',email:'maintainer@example.test'},{subject:'fixture-second',email:'second@example.test'}]};
let bundle:Promise<string>|undefined;
export async function adminFixture(){
  const keys=await generateKeyPair('RS256',{extractable:true});const publicKey={...await exportJWK(keys.publicKey),kid:'fixture-key',alg:'RS256',use:'sig'};
  bundle??=build({entryPoints:['workers/admin/src/index.ts'],bundle:true,format:'esm',platform:'browser',target:'es2022',write:false}).then(r=>r.outputFiles[0]!.text);
  let time=Date.now()-2000;let keyRequests=0;
  const runtime=new Miniflare({cf:false,modules:true,script:await bundle,compatibilityDate:'2026-07-30',d1Databases:['SOURCE_DB','ELIGIBILITY_DB'],
    bindings:{ADMIN_ORIGIN:adminConfig.origin,ACCESS_ISSUER:adminConfig.issuer,ACCESS_AUDIENCE:adminConfig.audience,ADMIN_IDENTITIES:JSON.stringify(adminConfig.humans)},
    outboundService:async(request:{url:string})=>{keyRequests++;if(request.url!==adminConfig.issuer+'/cdn-cgi/access/certs')return new Response('Blocked',{status:403});return Response.json({keys:[publicKey]});}});
  const source=await runtime.getD1Database('SOURCE_DB') as unknown as D1Database;const reviews=await runtime.getD1Database('ELIGIBILITY_DB') as unknown as D1Database;
  for(const [db,path] of [[source,'shadow/0001_catalog.sql'],[reviews,'eligibility/0001_eligibility.sql'],[reviews,'admin/0001_reviews.sql']] as const)
    for(const sql of (await readFile('migrations/'+path,'utf8')).split(';').filter(s=>s.trim()))await db.prepare(sql).run();
  const clock=()=>new Date(time);const shadow=new ShadowStore(source,clock);
  async function run(ids:number[]){time+=100;const handle=(await shadow.start('admin-fixture:'+time,'github','rainmana'))!;const records=ids.map(record);
    await shadow.addEntries(handle,records);await shadow.complete(handle,ids.length,await hash(ids),await reconcile(await shadow.discoveryHistory(),records));return handle.id;}
  async function packet(){
    const sourceState=(await readEligibilitySource(source))!;const store=new EligibilityReviews(reviews);const sourceKey=await hash({source:sourceState,holds:sourceState.missing.map(r=>r.id)});
    const cases=[];for(const missing of sourceState.missing){const observation={repositoryId:missing.id,checkedAt:clock().toISOString(),outcome:'unavailable' as const,httpStatus:404,retryAt:null};
      await store.observe(sourceKey,observation);cases.push({repositoryId:missing.id,disposition:'unresolved' as const,observation});}
    time+=100;return store.save({schemaVersion:1,createdAt:clock().toISOString(),sourceRun:sourceState.runId,sourceKey,sourceFresh:true,
      publicCount:sourceState.observedIds.length,historicalCount:sourceState.knownIds.length,heldObservedCount:0,decisions:'not_recorded',cases});
  }
  await run([1,2,3]);await run([1,3]);await packet();
  async function sign(claims:Record<string,unknown>={},key=keys.privateKey,algorithm='RS256'){
    const seconds=Math.floor(Date.now()/1000);return new SignJWT({type:'app',email:adminConfig.humans[0]!.email,iss:adminConfig.issuer,aud:[adminConfig.audience],
      sub:adminConfig.humans[0]!.subject,iat:seconds-5,nbf:seconds-5,exp:seconds+600,...claims}).setProtectedHeader({alg:algorithm,kid:'fixture-key'}).sign(key);
  }
  const token=await sign();const actor={subject:adminConfig.humans[0]!.subject,issuer:adminConfig.issuer,sessionHash:await hash(token)};
  async function request(path='/admin/eligibility',options:{token?:string|null;method?:string;body?:Record<string,string>;headers?:Record<string,string>}={}){
    const headers=new Headers(options.headers);const credential=options.token===undefined?token:options.token;if(credential)headers.set('Cf-Access-Jwt-Assertion',credential);
    const method=options.method??(options.body?'POST':'GET');if(options.body){headers.set('Content-Type','application/x-www-form-urlencoded');if(!headers.has('Origin'))headers.set('Origin',adminConfig.origin);}
    return runtime.dispatchFetch(adminConfig.origin+path,{method,headers:Object.fromEntries(headers),...(options.body?{body:new URLSearchParams(options.body).toString()}:{})});
  }
  return {runtime,source,reviews,shadow,sign,token,actor,request,run,packet,clock,setTime:(t:number)=>{time=t;},getKeyRequests:()=>keyRequests,
    store:new AdminReviews(reviews,source),jwks:{keys:[publicKey]}};
}
export const inputValue=(html:string,name:string)=>{const match=new RegExp(`name="${name}" value="([^"]+)"`).exec(html);if(!match)throw new Error('Missing fixture input: '+name);return match[1]!;};
export async function previewForm(fixture:Awaited<ReturnType<typeof adminFixture>>,reason='I will investigate this unavailable identity before deciding.'){
  const detail=await fixture.request('/admin/eligibility/2');const html=await detail.text();
  return {formToken:inputValue(html,'formToken'),repositoryId:'2',reviewId:inputValue(html,'reviewId'),expectedRevision:inputValue(html,'expectedRevision'),action:'retain_hold',reason};
}
