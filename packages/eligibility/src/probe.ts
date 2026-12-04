import { z } from 'zod';
import { fromGitHub, githubId, timestamp } from '../../catalog/src/model.ts';
import { API_VERSION } from '../../providers/src/github.ts';

export const outcomeSchema=z.enum(['public','not_public','visibility_unverified','unavailable','rate_limited','http_error','invalid_response','identity_mismatch','timeout','transport_error']);
export const observationSchema=z.strictObject({repositoryId:githubId,checkedAt:timestamp,outcome:outcomeSchema,httpStatus:z.number().int().min(100).max(599).nullable(),retryAt:timestamp.nullable()}).superRefine((o,ctx)=>{
  if((['public','not_public','visibility_unverified','invalid_response','identity_mismatch'].includes(o.outcome)&&o.httpStatus!==200)
    ||(o.outcome==='unavailable'&&o.httpStatus!==404)||(o.outcome==='rate_limited'&&o.httpStatus!==403&&o.httpStatus!==429)
    ||(o.retryAt!==null&&o.outcome!=='rate_limited'))ctx.addIssue({code:'custom',message:'INVALID_PROBE_EVIDENCE'});
});
export type Observation=z.infer<typeof observationSchema>;
export type ProbeOptions={fetch?:typeof fetch;token?:string;now?:()=>Date;timeoutMs?:number;maxBytes?:number};

/** One bounded request to the numeric identity endpoint. No raw response, name or error body escapes. */
export async function probeIdentity(idValue:number,nodeId:string,options:ProbeOptions={}):Promise<Observation>{
  const id=githubId.parse(idValue);z.string().min(1).max(200).parse(nodeId);
  const timeout=z.number().int().min(1).max(20000).parse(options.timeoutMs??20000);
  const maxBytes=z.number().int().min(1).max(262144).parse(options.maxBytes??262144);
  const now=options.now??(()=>new Date());const controller=new AbortController();let status:number|null=null;
  const result=(outcome:Observation['outcome'],retryAt:string|null=null)=>observationSchema.parse({repositoryId:id,checkedAt:now().toISOString(),outcome,httpStatus:status,retryAt});
  const operation=async()=>{
    const response=await (options.fetch??fetch)(`https://api.github.com/repositories/${id}`,{redirect:'manual',signal:controller.signal,
      headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':API_VERSION,'User-Agent':'Awesome-Rainmana-eligibility-check',...(options.token?{Authorization:`Bearer ${options.token}`}:{})}});
    status=response.status;
    if(status!==200){await response.body?.cancel();
      if(status===404)return result('unavailable');
      if(status===429||(status===403&&(response.headers.get('x-ratelimit-remaining')==='0'||response.headers.has('retry-after')))){
        const retry=response.headers.get('retry-after');const reset=response.headers.get('x-ratelimit-reset');
        const at=retry?(/^\d+$/.test(retry)?now().getTime()+Number(retry)*1000:Date.parse(retry)):reset&&/^\d+$/.test(reset)?Number(reset)*1000:NaN;
        return result('rate_limited',Number.isFinite(at)&&at>=0&&at<=253402300799000?new Date(at).toISOString():null);
      }return result('http_error');
    }
    const length=response.headers.get('content-length');if(length&&/^\d+$/.test(length)&&Number(length)>maxBytes){await response.body?.cancel();return result('invalid_response');}
    const reader=response.body?.getReader();if(!reader)return result('invalid_response');const chunks:Uint8Array[]=[];let size=0;
    try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>maxBytes)return result('invalid_response');chunks.push(part.value);}}
    finally{await reader.cancel().catch(()=>{});}
    let raw:unknown;try{const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return result('invalid_response');}
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return result('invalid_response');const repo=raw as Record<string,unknown>;
    if(repo.id!==id||repo.node_id!==nodeId)return result('identity_mismatch');
    if(repo.private===true||repo.visibility==='private'||repo.visibility==='internal')return result('not_public');
    if(repo.private!==false||repo.visibility!=='public')return result('visibility_unverified');
    try{fromGitHub(repo,now().toISOString());}catch{return result('invalid_response');}
    return result('public');
  };
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([operation(),new Promise<Observation>(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(result('timeout'));},timeout);})]);}
  catch{return result(controller.signal.aborted?'timeout':'transport_error');}
  finally{if(timer)clearTimeout(timer);}
}
