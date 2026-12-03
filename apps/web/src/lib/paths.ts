export const base = import.meta.env.BASE_URL.replace(/\/?$/, '/');
export const path = (part='') => `${base}${part.replace(/^\//,'')}`;
export function href(params:URLSearchParams, changes:Record<string,string|null>={}) {
  const next=new URLSearchParams(params); for(const [k,v] of Object.entries(changes)) { if(v===null||v==='')next.delete(k);else next.set(k,v); }
  return path()+(next.size?`?${next}`:'');
}
export const number = (n:number|null) => n===null?'—':new Intl.NumberFormat('en',{notation:n>=1000?'compact':'standard',maximumFractionDigits:1}).format(n);
export const date = (value:string|number|null) => value===null?'Unknown':new Intl.DateTimeFormat('en',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(value));
