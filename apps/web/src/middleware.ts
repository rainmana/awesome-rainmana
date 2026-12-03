import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';
import type { D1Database } from '@cloudflare/workers-types';
import { CatalogReader } from '../../../packages/search/src/reader.ts';

let windowAt=0; let requests=0;
async function bounded<T>(work:Promise<T>):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('READ_TIMEOUT')),2000);})]);}
  finally{if(timer)clearTimeout(timer);}
}
const headers={ 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" };
const unavailable=()=>new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Catalog unavailable · Rainmana</title><body><main><h1>Catalog unavailable</h1><p>A verified catalog is not available right now. Please try again later.</p></main></body></html>',{status:503,headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
export const onRequest=defineMiddleware(async(context,next)=>{
  if(!['GET','HEAD'].includes(context.request.method))return new Response('Method not allowed',{status:405,headers:{...headers,Allow:'GET, HEAD'}});
  if(context.request.url.length>2048)return new Response('Request too long',{status:400,headers});
  const now=Date.now(); if(now-windowAt>=60000){windowAt=now;requests=0;} if(++requests>240)return new Response('Please try again shortly',{status:429,headers:{...headers,'Retry-After':'60'}});
  const bindings=env as unknown as {CATALOG_DB:D1Database}; context.locals.catalog=new CatalogReader(bindings.CATALOG_DB); context.locals.guard=null;
  try{context.locals.catalogContext=await bounded(context.locals.catalog.context());}catch{context.locals.catalogContext=null;}
  try{
    const response=await bounded(next()); const text=await bounded(response.text());
    if(new TextEncoder().encode(text).byteLength>262144)return unavailable();
    if(context.locals.guard&&!await bounded(context.locals.catalog.isCurrent(context.locals.guard)))return unavailable();
    const output=new Headers(response.headers);for(const[k,v]of Object.entries(headers))output.set(k,v);
    return new Response(context.request.method==='HEAD'?null:text,{status:response.status,headers:output});
  }catch{return unavailable();}
});
