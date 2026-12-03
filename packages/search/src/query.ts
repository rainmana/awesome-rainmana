import { z } from 'zod';
import { hash } from '../../catalog/src/model.ts';
import { sha256 } from '../../ontology/src/ontology.ts';

export const PAGE_SIZE = 20;
export const querySchema = z.strictObject({ q: z.string().trim().max(256), language: z.string().max(100), topic: z.string().max(200),
  sort: z.enum(['relevance','newest','updated','stars']), archived: z.enum(['all','active']), cursor: z.string().max(512) });
export type SearchQuery = z.infer<typeof querySchema>;
export function parseQuery(params: URLSearchParams): SearchQuery {
  const allowed = ['q','language','topic','sort','archived','cursor'];
  if ([...params.keys()].some(k => !allowed.includes(k) || params.getAll(k).length !== 1)) throw new Error('INVALID_SEARCH_QUERY');
  const query = querySchema.parse({ q: params.get('q') ?? '', language: params.get('language') ?? '', topic: params.get('topic') ?? '',
    sort: params.get('sort') ?? 'relevance', archived: params.get('archived') ?? 'all', cursor: params.get('cursor') ?? '' });
  tokens(query.q); return query;
}
export function tokens(q: string): string[] {
  const words = q.normalize('NFKC').match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (words.length > 12 || (q.trim() && words.length === 0)) throw new Error('INVALID_SEARCH_QUERY'); return words;
}
export function matchExpression(q: string): string { return tokens(q).map(s => `"${s}"*`).join(' AND '); }
const cursorSchema = z.strictObject({ v: z.literal(1), snapshot: sha256, query: sha256, offset: z.number().int().min(0).max(9980).multipleOf(PAGE_SIZE) });
export async function queryHash(query: SearchQuery): Promise<string> { const { cursor: _, ...rest } = query; return hash(rest); }
export async function readCursor(query: SearchQuery, snapshot: string): Promise<number> {
  if (!query.cursor) return 0;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(query.cursor)) throw new Error();
    const c = cursorSchema.parse(JSON.parse(atob(query.cursor.replace(/-/g, '+').replace(/_/g, '/'))));
    if (c.snapshot !== snapshot || c.query !== await queryHash(query)) throw new Error(); return c.offset;
  } catch { throw new Error('STALE_SEARCH_CURSOR'); }
}
export async function cursorFor(query: SearchQuery, snapshot: string, offset: number): Promise<string> {
  return btoa(JSON.stringify(cursorSchema.parse({ v: 1, snapshot, query: await queryHash(query), offset }))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
