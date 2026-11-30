import { z } from 'zod';
import { fromGitHub, githubId, hash, starRecordSchema, timestamp } from '../../catalog/src/model.ts';
import type { StarRecord } from '../../catalog/src/model.ts';

export const API_VERSION = '2022-11-28';
const ACCEPT = 'application/vnd.github.star+json';
export type FailureCode = 'INVALID_RESPONSE' | 'INVALID_RECORD' | 'INVALID_PAGINATION' | 'DUPLICATE_ID'
  | 'PAGE_LIMIT' | 'BODY_LIMIT' | 'EMPTY_CATALOG' | 'HTTP_ERROR' | 'RATE_LIMITED' | 'TRANSPORT_ERROR'
  | 'TIMEOUT' | 'CACHE_INVALID' | 'SOURCE_DRIFT' | 'INTERNAL_FAILURE';
export class IngestionFault extends Error {
  readonly code: FailureCode;
  readonly retryAt: string | null;
  constructor(code: FailureCode, retryAt: string | null = null) { super(code); this.code = code; this.retryAt = retryAt; }
}

const restrictionSchema = z.strictObject({ id: githubId, reason: z.enum(['not_public', 'visibility_unverified']) });
export type Restriction = z.infer<typeof restrictionSchema>;
const pageDataSchema = z.strictObject({
  records: z.array(starRecordSchema).max(100), restrictions: z.array(restrictionSchema).max(100),
  rawCount: z.number().int().min(0).max(100), excludedCount: z.number().int().min(0).max(100),
  next: z.string().nullable(),
});
type PageData = z.infer<typeof pageDataSchema>;
const cacheSchema = z.strictObject({ key: z.string(), etag: z.string().min(1).max(300), data: pageDataSchema, checksum: z.string().regex(/^[a-f0-9]{64}$/) });
type CachedPage = z.infer<typeof cacheSchema>;
export interface PageCache { get(key: string): Promise<unknown>; put(key: string, page: CachedPage): Promise<void> }
export class MemoryPageCache implements PageCache {
  readonly pages = new Map<string, unknown>();
  async get(key: string): Promise<unknown> { return this.pages.get(key); }
  async put(key: string, page: CachedPage): Promise<void> { this.pages.set(key, structuredClone(page)); }
}
export type PageReceipt = { page: number; endpoint: string; status: 200 | 304; etag: string | null;
  retrievedAt: string; publicCount: number; excludedCount: number; contentHash: string;
  remaining: number | null; resetAt: string | null };
export type Capture = { source: string; startedAt: string; completedAt: string; records: StarRecord[]; pages: PageReceipt[]; fingerprint: string };
export type CaptureOutcome = { ok: true; capture: Capture } | { ok: false; code: FailureCode; retryAt: string | null; pagesCompleted: number };
export interface GitHubOptions {
  owner: string; userId: number; token?: string; knownPublicIds: ReadonlySet<number>;
  fetch?: typeof fetch; cache?: PageCache; maxPages?: number; maxAttempts?: number;
  timeoutMs?: number; maxBytes?: number; maxInlineDelayMs?: number;
  maxRunMs?: number;
  now?: () => Date; sleep?: (ms: number) => Promise<void>; random?: () => number;
  onPage?: (receipt: PageReceipt, records: StarRecord[]) => Promise<void>;
  onRestrictions?: (items: Restriction[], observedAt: string) => Promise<void>;
}
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function nextPage(link: string | null, current: string, owner: string, userId: number, page: number): string | null {
  if (!link) return null;
  // Parse every relation; an unparseable header must not masquerade as end-of-pagination.
  const relations = link.split(',').map(part => /^\s*<([^>]+)>\s*;\s*rel="([a-z ]+)"\s*$/.exec(part));
  if (relations.some(r => !r)) throw new IngestionFault('INVALID_PAGINATION');
  const next = relations.filter(r => r?.[2]?.split(' ').includes('next'));
  if (next.length > 1) throw new IngestionFault('INVALID_PAGINATION');
  if (!next.length) return null;
  const target = next[0]?.[1];
  if (!target) throw new IngestionFault('INVALID_PAGINATION');
  let url: URL;
  try { url = new URL(target); } catch { throw new IngestionFault('INVALID_PAGINATION'); }
  const allowedPaths = [`/users/${owner}/starred`, `/user/${userId}/starred`];
  if (url.origin !== 'https://api.github.com' || url.username || url.password || url.hash
    || !allowedPaths.includes(url.pathname) || url.href === current
    || [...url.searchParams.keys()].some(k => !['per_page', 'page', 'sort', 'direction'].includes(k))
    || [...url.searchParams.keys()].some(k => url.searchParams.getAll(k).length !== 1)
    || url.searchParams.get('page') !== String(page + 1) || url.searchParams.get('per_page') !== '100'
    || url.searchParams.get('sort') !== 'created' || url.searchParams.get('direction') !== 'asc') {
    throw new IngestionFault('INVALID_PAGINATION');
  }
  return url.href;
}

function integerHeader(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const n = Number(value); return Number.isSafeInteger(n) ? n : null;
}
function resetTime(headers: Headers): string | null {
  const seconds = integerHeader(headers.get('x-ratelimit-reset'));
  return seconds !== null && seconds <= 253402300799 ? new Date(seconds * 1000).toISOString() : null;
}

export async function capturePublicStars(options: GitHubOptions): Promise<CaptureOutcome> {
  const receipts: PageReceipt[] = [];
  const now = options.now ?? (() => new Date());
  const startedAt = now().toISOString();
  try {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(options.owner) || !githubId.safeParse(options.userId).success) throw new IngestionFault('INVALID_PAGINATION');
    const maxPages = options.maxPages ?? 100;
    const maxAttempts = options.maxAttempts ?? 3;
    const timeoutMs = options.timeoutMs ?? 20_000;
    const maxBytes = options.maxBytes ?? 2_097_152;
    const maxRunMs = options.maxRunMs ?? 600_000;
    const maxInlineDelayMs = options.maxInlineDelayMs ?? 2_000;
    const deadline = performance.now() + maxRunMs;
    if (![maxPages, maxAttempts, timeoutMs, maxBytes].every(n => Number.isSafeInteger(n) && n > 0)
      || maxPages > 100 || maxAttempts > 3 || timeoutMs > 20_000 || maxBytes > 2_097_152
      || !Number.isSafeInteger(maxRunMs) || maxRunMs < 1 || maxRunMs > 600_000
      || !Number.isSafeInteger(maxInlineDelayMs) || maxInlineDelayMs < 0 || maxInlineDelayMs > 2_000) throw new IngestionFault('INVALID_RESPONSE');
    const transport = options.fetch ?? fetch;
    const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const random = options.random ?? Math.random;
    const cache = options.cache ?? new MemoryPageCache();
    const seenPublicIds = new Set<number>();
    const restrictedThisRun = new Set<number>();
    // Credential changes and known-identity changes cannot reuse a differently scoped 304 projection.
    const scope = await hash({ credential: options.token ?? 'anonymous', knownIds: [...options.knownPublicIds].sort((a, b) => a - b), source: options.owner, version: API_VERSION });

    async function request(url: string, etag: string | null): Promise<{ response: Response; body: unknown }> {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const remainingMs = Math.floor(deadline - performance.now());
        if (remainingMs < 1) throw new IngestionFault('TIMEOUT');
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const operation = async () => {
          const headers: Record<string, string> = { Accept: ACCEPT, 'X-GitHub-Api-Version': API_VERSION, 'User-Agent': 'Awesome-Rainmana-shadow-ingestion' };
          if (options.token) headers.Authorization = `Bearer ${options.token}`;
          if (etag) headers['If-None-Match'] = etag;
          const response = await transport(url, { headers, redirect: 'manual', signal: controller.signal });
          if (response.status !== 200) { await response.body?.cancel(); return { response, body: null }; }
          const declared = integerHeader(response.headers.get('content-length'));
          if (declared !== null && declared > maxBytes) { await response.body?.cancel(); throw new IngestionFault('BODY_LIMIT'); }
          const reader = response.body?.getReader();
          if (!reader) throw new IngestionFault('INVALID_RESPONSE');
          let size = 0;
          const chunks: Uint8Array[] = [];
          try {
            while (true) {
              const chunk = await reader.read(); if (chunk.done) break;
              size += chunk.value.byteLength;
              if (size > maxBytes) throw new IngestionFault('BODY_LIMIT');
              chunks.push(chunk.value);
            }
          } finally { await reader.cancel().catch(() => {}); }
          const bytes = new Uint8Array(size); let offset = 0;
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
          try { return { response, body: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown }; }
          catch { throw new IngestionFault('INVALID_RESPONSE'); }
        };
        try {
          const result = await Promise.race([operation(), new Promise<never>((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new IngestionFault('TIMEOUT')); }, Math.min(timeoutMs, remainingMs));
          })]);
          if (timer) clearTimeout(timer);
          const status = result.response.status;
          if (status === 200 || status === 304) return result;
          const h = result.response.headers;
          const rateLimited = status === 429 || (status === 403 && (h.get('x-ratelimit-remaining') === '0' || h.has('retry-after')));
          if (rateLimited) {
            const retry = h.get('retry-after');
            const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - now().getTime() : Date.parse(resetTime(h) ?? '') - now().getTime();
            const boundedDelay = Number.isFinite(delay) ? Math.max(0, delay) : 60_000;
            const retryAt = new Date(Math.min(now().getTime() + boundedDelay, 8.64e15)).toISOString();
            if (attempt + 1 >= maxAttempts || boundedDelay > maxInlineDelayMs || boundedDelay >= deadline - performance.now()) throw new IngestionFault('RATE_LIMITED', retryAt);
            await sleep(boundedDelay); continue;
          }
          if (status >= 500 && status <= 599 && attempt + 1 < maxAttempts) { await sleep(250 * 2 ** attempt + Math.floor(random() * 100)); continue; }
          throw new IngestionFault('HTTP_ERROR');
        } catch (error) {
          if (timer) clearTimeout(timer);
          const fault = error instanceof IngestionFault ? error : new IngestionFault('TRANSPORT_ERROR');
          if (['TRANSPORT_ERROR', 'TIMEOUT'].includes(fault.code) && attempt + 1 < maxAttempts) { await sleep(250 * 2 ** attempt + Math.floor(random() * 100)); continue; }
          throw fault;
        }
      }
      throw new IngestionFault('TRANSPORT_ERROR');
    }

    async function page(url: string, pageNumber: number): Promise<{ data: PageData; receipt: PageReceipt }> {
      const key = await hash({ scope, url, accept: ACCEPT });
      const rawCache = await cache.get(key);
      let cached: CachedPage | null = null;
      if (rawCache !== undefined && rawCache !== null) {
        const parsed = cacheSchema.safeParse(rawCache);
        if (!parsed.success || parsed.data.key !== key || await hash(parsed.data.data) !== parsed.data.checksum) throw new IngestionFault('CACHE_INVALID');
        cached = parsed.data;
      }
      const { response, body } = await request(url, cached?.etag ?? null);
      const observedAt = now().toISOString();
      let data: PageData;
      if (response.status === 304) {
        if (!cached) throw new IngestionFault('CACHE_INVALID');
        data = structuredClone(cached.data);
        data.records = data.records.map(r => ({ ...r, repository: { ...r.repository, observedAt, visibilityObservedAt: observedAt } }));
        await options.onRestrictions?.(data.restrictions, observedAt);
      } else {
        if (!Array.isArray(body) || body.length > 100) throw new IngestionFault('INVALID_RESPONSE');
        const restrictions: Restriction[] = [];
        // Detect restrictions before parsing any other row; even a later malformed row cannot suppress revocation.
        for (const row of body) {
          if (object(row) && object(row.repo) && !(row.repo.private === false && row.repo.visibility === 'public')) {
            if (githubId.safeParse(row.repo.id).success && (options.knownPublicIds.has(row.repo.id as number) || seenPublicIds.has(row.repo.id as number))) {
              restrictions.push({ id: row.repo.id as number, reason: row.repo.private === true || ['private', 'internal'].includes(String(row.repo.visibility)) ? 'not_public' : 'visibility_unverified' });
            }
          }
        }
        await options.onRestrictions?.(restrictions, observedAt);
        const records: StarRecord[] = []; let excludedCount = 0;
        for (const row of body) {
          if (!object(row) || !object(row.repo)) throw new IngestionFault('INVALID_RECORD');
          if (!(row.repo.private === false && row.repo.visibility === 'public')) { excludedCount++; continue; }
          try { records.push(starRecordSchema.parse({ repository: fromGitHub(row.repo, observedAt), starredAt: timestamp.parse(row.starred_at) })); }
          catch { throw new IngestionFault('INVALID_RECORD'); }
        }
        data = { records, restrictions, rawCount: body.length, excludedCount,
          next: nextPage(response.headers.get('link'), url, options.owner, options.userId, pageNumber) };
        if (data.next && data.rawCount === 0) throw new IngestionFault('INVALID_PAGINATION');
        const etag = response.headers.get('etag');
        if (etag && etag.length <= 300) await cache.put(key, { key, etag, data, checksum: await hash(data) });
      }
      for (const item of data.restrictions) {
        restrictedThisRun.add(item.id);
        if (seenPublicIds.has(item.id)) throw new IngestionFault('SOURCE_DRIFT');
      }
      if (data.records.some(r => restrictedThisRun.has(r.repository.id))) throw new IngestionFault('SOURCE_DRIFT');
      // Validate a cached next link too; the cache is a transport optimization, not authority.
      if (data.next) nextPage(`<${data.next}>; rel="next"`, url, options.owner, options.userId, pageNumber);
      const stableProjection = { ...data, records: data.records.map(r => {
        const { observedAt: _observed, visibilityObservedAt: _visibilityObserved, ...repository } = r.repository;
        return { ...r, repository };
      }) };
      return { data, receipt: { page: pageNumber, endpoint: url, status: response.status as 200 | 304,
        etag: response.headers.get('etag') ?? cached?.etag ?? null, retrievedAt: observedAt,
        publicCount: data.records.length, excludedCount: data.excludedCount, contentHash: await hash(stableProjection),
        remaining: integerHeader(response.headers.get('x-ratelimit-remaining')), resetAt: resetTime(response.headers) } };
    }

    const membership = (data: PageData) => hash({ ids: data.records.map(r => [r.repository.id, r.repository.fullName, r.starredAt]), restrictions: data.restrictions, excludedCount: data.excludedCount, next: data.next });
    let url: string | null = `https://api.github.com/users/${options.owner}/starred?per_page=100&sort=created&direction=asc&page=1`;
    const records: StarRecord[] = []; const ids = seenPublicIds; const names = new Set<string>();
    const boundaries: { url: string; number: number; fingerprint: string }[] = [];
    for (let index = 1; url; index++) {
      if (index > maxPages) throw new IngestionFault('PAGE_LIMIT');
      const current = url;
      const result = await page(current, index);
      for (const record of result.data.records) {
        if (ids.has(record.repository.id) || names.has(record.repository.fullName.toLowerCase())) throw new IngestionFault('DUPLICATE_ID');
        ids.add(record.repository.id); names.add(record.repository.fullName.toLowerCase()); records.push(record);
      }
      receipts.push(result.receipt);
      await options.onPage?.(result.receipt, result.data.records);
      boundaries.push({ url: current, number: index, fingerprint: await membership(result.data) });
      url = result.data.next;
    }
    if (records.length === 0) throw new IngestionFault('EMPTY_CATALOG');
    for (const boundary of boundaries.filter((_, i) => i === 0 || i === boundaries.length - 1)) {
      const repeated = await page(boundary.url, boundary.number);
      if (await membership(repeated.data) !== boundary.fingerprint) throw new IngestionFault('SOURCE_DRIFT');
    }
    return { ok: true, capture: { source: options.owner, startedAt, completedAt: now().toISOString(), records, pages: receipts,
      fingerprint: await hash([...ids].sort((a, b) => a - b)) } };
  } catch (error) {
    const fault = error instanceof IngestionFault ? error : new IngestionFault('INTERNAL_FAILURE');
    return { ok: false, code: fault.code, retryAt: fault.retryAt, pagesCompleted: receipts.length };
  }
}
