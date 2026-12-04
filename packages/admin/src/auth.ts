import { createRemoteJWKSet, jwtVerify, customFetch } from 'jose';
import { z } from 'zod';
import { hash } from '../../catalog/src/model.ts';

const subject=z.string().regex(/^[A-Za-z0-9:_-]{1,100}$/);
export const configSchema=z.strictObject({
  origin:z.url().refine(s=>new URL(s).origin===s&&new URL(s).protocol==='https:'),
  issuer:z.string().regex(/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/),
  audience:z.string().regex(/^[a-f0-9]{64}$/),
  humans:z.array(z.strictObject({subject,email:z.email().max(254)})).min(1).max(20),
});
export type Config=z.infer<typeof configSchema>;
export type Actor={subject:string;issuer:string;sessionHash:string};

export class AccessVerifier{
  readonly config:Config; private readonly keys:ReturnType<typeof createRemoteJWKSet>;
  constructor(value:unknown,transport:typeof fetch=fetch){
    this.config=configSchema.parse(value);const url=new URL(this.config.issuer+'/cdn-cgi/access/certs');
    this.keys=createRemoteJWKSet(url,{timeoutDuration:3000,cooldownDuration:30000,cacheMaxAge:300000,
      [customFetch]:async(input,init)=>{
        if(String(input)!==url.href)throw new Error('INVALID_KEY_ENDPOINT');
        const response=await transport(input,{...init,redirect:'manual'});
        if(response.status!==200){await response.body?.cancel();throw new Error('KEYS_UNAVAILABLE');}
        const reader=response.body?.getReader();if(!reader)throw new Error('KEYS_UNAVAILABLE');
        let size=0;const chunks:Uint8Array[]=[];
        try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536)throw new Error('KEYS_TOO_LARGE');chunks.push(part.value);}}
        finally{await reader.cancel().catch(()=>{});}
        const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
        return new Response(bytes,{headers:{'Content-Type':'application/json'}});
      }});
  }
  async authenticate(request:Request,now=new Date()):Promise<Actor|null>{
    const token=request.headers.get('Cf-Access-Jwt-Assertion');if(!token||token.length>16384)return null;
    try{
      const {payload}=await jwtVerify(token,this.keys,{issuer:this.config.issuer,audience:this.config.audience,algorithms:['RS256'],
        requiredClaims:['iss','aud','sub','email','type','iat','nbf','exp'],currentDate:now,maxTokenAge:3600,clockTolerance:0});
      if(payload.type!=='app'||'common_name' in payload||'service_token_id' in payload||'service_token_status' in payload)return null;
      if(typeof payload.iat!=='number'||typeof payload.exp!=='number'||payload.exp<=payload.iat||payload.exp-payload.iat>3600)return null;
      if(!this.config.humans.some(h=>h.subject===payload.sub&&h.email===payload.email))return null;
      return {subject:subject.parse(payload.sub),issuer:this.config.issuer,sessionHash:await hash(token)};
    }catch{return null;}
  }
}
