import { vi } from 'vitest';
import { createHash } from 'node:crypto';
import { fromGitHub } from '../packages/catalog/src/model.ts';
import type { StarRecord } from '../packages/catalog/src/model.ts';

export const TIME = '2026-11-29T20:00:00.000Z';
export function upstream(id: number, changes: Record<string, unknown> = {}) {
  return { starred_at: '2025-01-01T00:00:00Z', repo: { id, node_id: `R_fixture_${id}`, full_name: `sample/repo-${id}`,
    html_url: `https://github.com/sample/repo-${id}`, private: false, visibility: 'public', description: 'A useful library.',
    language: 'TypeScript', topics: ['library'], stargazers_count: 12, forks_count: 2, archived: false,
    updated_at: '2026-11-29T12:00:00Z', pushed_at: '2026-11-28T12:00:00Z', default_branch: 'main',
    license: { spdx_id: 'MIT' }, ...changes } };
}
export function record(id: number): StarRecord {
  const row = upstream(id); return { repository: fromGitHub(row.repo, TIME), starredAt: row.starred_at };
}
export const options = { owner: 'rainmana', userId: 66031080, knownPublicIds: new Set<number>(), now: () => new Date(TIME), sleep: async (_ms: number) => {}, random: () => 0 };
export const pageUrl = (n: number) => `https://api.github.com/user/66031080/starred?per_page=100&sort=created&direction=asc&page=${n}`;
export function response(rows: unknown[], next?: string): Response {
  return new Response(JSON.stringify(rows), { headers: { 'content-type': 'application/json', etag: '"fixture-v1"', ...(next ? { link: `<${next}>; rel="next"` } : {}) } });
}
export function github(pages: unknown[][]) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const n = Number(new URL(String(input)).searchParams.get('page'));
    const headers = new Headers(init?.headers);
    const rows = pages[n - 1]; if (!rows) throw new Error('Unexpected page');
    const next = n < pages.length ? pageUrl(n + 1) : undefined;
    const etag = `"fixture-${createHash('sha256').update(JSON.stringify({ rows, next })).digest('hex')}"`;
    if (headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers: { etag } });
    const result = response(rows, next); result.headers.set('etag', etag); return result;
  });
}
