import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { AccessVerifier } from '../../../packages/admin/src/auth.ts';
import { AdminReviews } from '../../../packages/admin/src/reviews.ts';
import { detail, errorPage, preview, queue, receipt } from '../../../packages/admin/src/pages.ts';

export interface Environment{ADMIN_ORIGIN:string;ACCESS_ISSUER:string;ACCESS_AUDIENCE:string;ADMIN_IDENTITIES:string;ELIGIBILITY_DB:D1Database;SOURCE_DB:D1Database}
let cached:{key:string;verifier:AccessVerifier}|undefined;let window=0;let requests=0;
async function fields(request:Request){
  if(request.headers.get('Content-Type')?.split(';')[0]?.trim()!=='application/x-www-form-urlencoded')throw new Error('BAD_FORM');
  if(Number(request.headers.get('Content-Length'))>8192)throw new Error('BODY_LIMIT');
  const reader=request.body?.getReader();if(!reader)throw new Error('BAD_FORM');let timer:ReturnType<typeof setTimeout>|undefined;
  const read=async()=>{let size=0;const chunks:Uint8Array[]=[];try{while(true){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>8192)throw new Error('BODY_LIMIT');chunks.push(p.value);}}
    finally{void reader.cancel().catch(()=>{});}const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}
    const values=new URLSearchParams(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(new Set(values.keys()).size!==[...values.keys()].length)throw new Error('BAD_FORM');return Object.fromEntries(values);};
  try{return await Promise.race([read(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{void reader.cancel().catch(()=>{});reject(new Error('BAD_FORM'));},3000);})]);}
  finally{if(timer)clearTimeout(timer);}
}
export default {
  async fetch(request:Request,env:Environment):Promise<Response>{
    try{
      const currentWindow=Math.floor(Date.now()/60000);if(currentWindow!==window){window=currentWindow;requests=0;}if(++requests>240)return errorPage(429);
      if(request.url.length>2048)return errorPage(400);
      const key=JSON.stringify([env.ADMIN_ORIGIN,env.ACCESS_ISSUER,env.ACCESS_AUDIENCE,env.ADMIN_IDENTITIES]);
      try{if(!cached||cached.key!==key)cached={key,verifier:new AccessVerifier({origin:env.ADMIN_ORIGIN,issuer:env.ACCESS_ISSUER,audience:env.ACCESS_AUDIENCE,humans:JSON.parse(env.ADMIN_IDENTITIES)})};}
      catch{return errorPage(503);}
      const url=new URL(request.url);if(url.origin!==cached.verifier.config.origin)return errorPage(403);
      const actor=await cached.verifier.authenticate(request);if(!actor)return errorPage(401);
      const reviews=new AdminReviews(env.ELIGIBILITY_DB,env.SOURCE_DB);await reviews.rateLimit(actor);
      if(request.method==='POST'){
        if(url.search||request.headers.get('Origin')!==url.origin||['cross-site','same-site','none'].includes(request.headers.get('Sec-Fetch-Site')??''))return errorPage(403);
        const body=await fields(request);
        if(url.pathname==='/admin/eligibility/preview'){
          const input=z.strictObject({formToken:z.string(),repositoryId:z.string().regex(/^[1-9]\d*$/),reviewId:z.string(),expectedRevision:z.string().regex(/^\d+$/),action:z.string(),reason:z.string()}).parse(body);
          const {formToken,...command}=input;return preview(await reviews.preview(actor,formToken,{...command,repositoryId:Number(command.repositoryId),expectedRevision:Number(command.expectedRevision)}));
        }
        if(url.pathname==='/admin/eligibility/commit')return receipt(await reviews.commit(actor,z.strictObject({confirmation:z.string()}).parse(body).confirmation));
        return errorPage(404);
      }
      if(request.method!=='GET')return errorPage(405);
      if(url.pathname==='/admin/eligibility'){
        if([...url.searchParams.keys()].some(k=>k!=='offset')||url.searchParams.getAll('offset').length>1)return errorPage(400);
        const raw=url.searchParams.get('offset')??'0';if(!/^\d{1,4}$/.test(raw)||Number(raw)%25!==0)return errorPage(400);
        return queue(await reviews.latest(),Number(raw));
      }
      const match=/^\/admin\/eligibility\/([1-9]\d{0,15})$/.exec(url.pathname);
      if(match&&!url.search){const id=Number(match[1]);const form=await reviews.form(actor,id);return detail(form,await reviews.history(id));}
      return errorPage(404);
    }catch(error){
      if(error instanceof z.ZodError)return errorPage(400);
      const code=error instanceof Error?error.message:'';
      if(code==='RATE_LIMITED')return errorPage(429);if(code==='BODY_LIMIT')return errorPage(413);if(code==='BAD_FORM')return errorPage(400);
      if(code==='CASE_NOT_FOUND')return errorPage(404);
      if(['REVIEW_REQUIRED','REVIEW_CHANGED','SOURCE_RECHECK_REQUIRED','REVISION_CONFLICT','FORM_EXPIRED_OR_USED','PREVIEW_EXPIRED','REVIEW_OR_REVISION_CHANGED'].includes(code))return errorPage(409);
      return errorPage(503);
    }
  },
};
