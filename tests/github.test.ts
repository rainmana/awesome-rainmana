import { describe, expect, it, vi } from 'vitest';
import { capturePublicStars, MemoryPageCache } from '../packages/providers/src/github.ts';
import type { GitHubOptions } from '../packages/providers/src/github.ts';
import { github, options, pageUrl, response, TIME, upstream } from './fixtures.ts';

describe('bounded official GitHub reader', () => {
  it('follows the numeric-user Link form, preserves IDs/star times, and rechecks boundaries conditionally', async () => {
    const transport = github([[upstream(1)], [upstream(2)]]);
    const result = await capturePublicStars({ ...options, fetch: transport });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('unexpected failure');
    expect(result.capture.records.map(r => r.repository.id)).toEqual([1, 2]);
    expect(result.capture.records[0]?.starredAt).toBe('2025-01-01T00:00:00Z');
    expect(transport).toHaveBeenCalledTimes(4);
    expect(new Headers(transport.mock.calls[2]?.[1]?.headers).get('If-None-Match')).toMatch(/^"fixture-/);
    expect(transport.mock.calls.every(c => c[1]?.redirect === 'manual')).toBe(true);
  });

  it('drops nonpublic data before records, caches, callbacks and errors; restricts only already-known identities', async () => {
    const secret = 'PRIVATE_CANARY_DO_NOT_PERSIST';
    const privateRow = upstream(20, { private: true, visibility: 'private', full_name: secret, description: secret });
    const unknownRow = upstream(21, { visibility: undefined, description: secret });
    const cache = new MemoryPageCache(); const restrictions = vi.fn(async () => {}); const page = vi.fn(async () => {});
    const result = await capturePublicStars({ ...options, knownPublicIds: new Set([20]), cache,
      fetch: github([[upstream(1), privateRow, unknownRow]]), onRestrictions: restrictions, onPage: page });
    expect(result.ok).toBe(true);
    expect(JSON.stringify([result, [...cache.pages], page.mock.calls, restrictions.mock.calls])).not.toContain(secret);
    expect(restrictions.mock.calls[0]).toEqual([[{ id: 20, reason: 'not_public' }], TIME]);
    expect(JSON.stringify([...cache.pages])).not.toContain('"id":21');
    if (result.ok) expect(result.capture.pages[0]?.excludedCount).toBe(2);
  });

  it('records a known visibility restriction even when a later public row is malformed', async () => {
    const restriction = vi.fn<NonNullable<GitHubOptions['onRestrictions']>>(async () => {});
    const result = await capturePublicStars({ ...options, knownPublicIds: new Set([1]), onRestrictions: restriction,
      fetch: github([[upstream(1, { private: true, visibility: 'private' }), upstream(2, { id: 'invalid' })]]) });
    expect(result).toMatchObject({ ok: false, code: 'INVALID_RECORD' });
    expect(restriction.mock.calls[0]?.[0]).toEqual([{ id: 1, reason: 'not_public' }]);
  });

  it.each([
    'https://attacker.invalid/steal?page=2',
    'https://api.github.com@attacker.invalid/user/66031080/starred?page=2',
    'https://api.github.com/repos/private/repo',
    pageUrl(3), pageUrl(2) + '&page=4', pageUrl(2).replace('66031080', '123'), pageUrl(2).replace('asc', 'desc'),
  ])('rejects unsafe or skipped pagination: %s', async next => {
    const fetcher = vi.fn<typeof fetch>(async () => response([upstream(1)], next));
    const result = await capturePublicStars({ ...options, token: 'TEST_TOKEN', fetch: fetcher });
    expect(result).toMatchObject({ ok: false, code: 'INVALID_PAGINATION' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('fails closed on malformed Link headers instead of claiming a complete single page', async () => {
    const result = await capturePublicStars({ ...options, fetch: async () => new Response(JSON.stringify([upstream(1)]), { headers: { link: 'broken next page' } }) });
    expect(result).toMatchObject({ ok: false, code: 'INVALID_PAGINATION' });
  });

  it.each([401, 403, 404, 500])('a failed later page (%s) cannot return a complete or empty catalog', async status => {
    const transport = vi.fn<typeof fetch>(async input => new URL(String(input)).searchParams.get('page') === '1'
      ? response([upstream(1)], pageUrl(2)) : new Response('PRIVATE_ERROR_CANARY', { status }));
    const result = await capturePublicStars({ ...options, fetch: transport });
    expect(result).toMatchObject({ ok: false, code: 'HTTP_ERROR', pagesCompleted: 1 });
    expect(result).not.toHaveProperty('capture');
    expect(JSON.stringify(result)).not.toContain('PRIVATE_ERROR_CANARY');
    expect(transport.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('retries a transient response and settles on valid data within three attempts', async () => {
    const normal = github([[upstream(1)]]); let calls = 0;
    const result = await capturePublicStars({ ...options, fetch: async (...args) => ++calls === 1 ? new Response(null, { status: 503 }) : normal(...args) });
    expect(result.ok).toBe(true); expect(calls).toBe(3);
  });

  it.each([429, 403])('defers long rate limits (%s) without inline waiting or losing prior state', async status => {
    const sleep = vi.fn(async () => {});
    const result = await capturePublicStars({ ...options, sleep, fetch: async () => new Response(null, { status, headers: { 'retry-after': '120', 'x-ratelimit-remaining': '0' } }) });
    expect(result).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryAt: '2026-11-29T20:02:00.000Z' });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('times out a hung body/transport with bounded attempts', async () => {
    const transport = vi.fn<typeof fetch>(() => new Promise(() => {}));
    const result = await capturePublicStars({ ...options, timeoutMs: 5, fetch: transport });
    expect(result).toMatchObject({ ok: false, code: 'TIMEOUT' }); expect(transport).toHaveBeenCalledTimes(3);
  });

  it.each(['{"truncated":', '{"not":"an array"}'])('rejects malformed response bodies', async body => {
    const result = await capturePublicStars({ ...options, fetch: async () => new Response(body) });
    expect(result).toMatchObject({ ok: false, code: 'INVALID_RESPONSE' });
  });

  it('enforces body size, page caps, duplicate IDs and nonempty results', async () => {
    expect(await capturePublicStars({ ...options, maxBytes: 10, fetch: github([[upstream(1)]]) })).toMatchObject({ ok: false, code: 'BODY_LIMIT' });
    expect(await capturePublicStars({ ...options, maxPages: 1, fetch: github([[upstream(1)], [upstream(2)]]) })).toMatchObject({ ok: false, code: 'PAGE_LIMIT' });
    expect(await capturePublicStars({ ...options, fetch: github([[upstream(1)], [upstream(1)]]) })).toMatchObject({ ok: false, code: 'DUPLICATE_ID' });
    expect(await capturePublicStars({ ...options, fetch: github([[]]) })).toMatchObject({ ok: false, code: 'EMPTY_CATALOG' });
  });

  it('rejects a 304 without valid scoped cached data', async () => {
    expect(await capturePublicStars({ ...options, fetch: async () => new Response(null, { status: 304 }) })).toMatchObject({ ok: false, code: 'CACHE_INVALID' });
    const cache = new MemoryPageCache();
    await capturePublicStars({ ...options, cache, fetch: github([[upstream(1)]]) });
    const key = [...cache.pages.keys()][0]!;
    cache.pages.set(key, { private_notes: 'SECRET' });
    const transport = github([[upstream(1)]]);
    expect(await capturePublicStars({ ...options, cache, fetch: transport })).toMatchObject({ ok: false, code: 'CACHE_INVALID' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('reuses scoped conditional requests across runs, but never across credential changes', async () => {
    const cache = new MemoryPageCache(); const transport = github([[upstream(1)]]);
    await capturePublicStars({ ...options, cache, token: 'token-one', fetch: transport });
    const result = await capturePublicStars({ ...options, cache, token: 'token-one', fetch: transport });
    expect(result.ok && result.capture.pages[0]?.status).toBe(304);
    await capturePublicStars({ ...options, cache, token: 'token-two', fetch: transport });
    expect(new Headers(transport.mock.calls[4]?.[1]?.headers).has('If-None-Match')).toBe(false);
    expect(JSON.stringify([...cache.pages])).not.toContain('token-one');
  });

  it('detects source membership drift during the boundary recheck', async () => {
    let calls = 0;
    const result = await capturePublicStars({ ...options, fetch: async () => response([upstream(++calls === 1 ? 1 : 2)]) });
    expect(result).toMatchObject({ ok: false, code: 'SOURCE_DRIFT' });
  });

  it('quarantines contradictory public/private observations within a traversal', async () => {
    const result = await capturePublicStars({ ...options, fetch: github([
      [upstream(1)], [upstream(1, { private: true, visibility: 'private' }), upstream(2)],
    ]) });
    expect(result).toMatchObject({ ok: false, code: 'SOURCE_DRIFT' });
  });

  it('keeps content hashes stable across 304 retrieval timestamps', async () => {
    const cache = new MemoryPageCache(); const transport = github([[upstream(1)]]);
    const first = await capturePublicStars({ ...options, cache, fetch: transport });
    const second = await capturePublicStars({ ...options, cache, fetch: transport, now: () => new Date('2026-11-30T00:00:00Z') });
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.capture.pages[0]?.contentHash).toBe(second.capture.pages[0]?.contentHash);
      expect(first.capture.records[0]?.repository.observedAt).not.toBe(second.capture.records[0]?.repository.observedAt);
    }
  });

  it('bounds the whole traversal and rejects configurations that remove limits', async () => {
    expect(await capturePublicStars({ ...options, maxInlineDelayMs: Infinity, fetch: github([[upstream(1)]]) })).toMatchObject({ ok: false, code: 'INVALID_RESPONSE' });
    const hung = vi.fn<typeof fetch>(() => new Promise(() => {}));
    expect(await capturePublicStars({ ...options, maxRunMs: 10, fetch: hung })).toMatchObject({ ok: false, code: 'TIMEOUT' });
    expect(hung.mock.calls.length).toBeLessThanOrEqual(3);
  });
});
