import { z } from 'zod';

export const githubId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const timestamp = z.iso.datetime({ offset: true });
export const fullName = z.string().max(140).regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/);

export const repositorySchema = z.strictObject({
  id: githubId,
  nodeId: z.string().min(1).max(200),
  fullName,
  url: z.url(),
  visibility: z.literal('public'),
  description: z.string().max(16_384).nullable(),
  language: z.string().max(100).nullable(),
  topics: z.array(z.string().max(200)).max(100),
  stars: z.number().int().nonnegative().nullable(),
  forks: z.number().int().nonnegative().nullable(),
  archived: z.boolean().nullable(),
  updatedAt: timestamp.nullable(),
  pushedAt: timestamp.nullable(),
  defaultBranch: z.string().max(255).nullable(),
  licenseSpdx: z.string().max(100).nullable(),
  origin: z.enum(['legacy_catalog', 'github_api']),
  observedAt: timestamp,
  visibilityObservedAt: timestamp,
}).refine(r => r.url.toLowerCase() === `https://github.com/${r.fullName}`.toLowerCase(), 'Noncanonical repository URL');

export type Repository = z.infer<typeof repositorySchema>;
export const starRecordSchema = z.strictObject({ repository: repositorySchema, starredAt: timestamp.nullable() });
export type StarRecord = z.infer<typeof starRecordSchema>;

const upstreamSchema = z.object({
  id: githubId, node_id: z.string().min(1).max(200), full_name: fullName, html_url: z.url(),
  private: z.literal(false), visibility: z.literal('public'),
  description: z.string().max(16_384).nullable().optional(),
  language: z.string().max(100).nullable().optional(),
  topics: z.array(z.string().max(200)).max(100).optional(),
  stargazers_count: z.number().int().nonnegative().optional(),
  forks_count: z.number().int().nonnegative().optional(), archived: z.boolean().optional(),
  updated_at: timestamp.optional(), pushed_at: timestamp.nullable().optional(),
  default_branch: z.string().max(255).optional(),
  license: z.object({ spdx_id: z.string().max(100) }).nullable().optional(),
});

/** Explicit projection: upstream editorial-looking fields and arbitrary extra keys never pass through. */
export function fromGitHub(value: unknown, observedAt: string): Repository {
  const r = upstreamSchema.parse(value);
  return repositorySchema.parse({
    id: r.id, nodeId: r.node_id, fullName: r.full_name, url: r.html_url, visibility: 'public',
    description: r.description ?? null, language: r.language ?? null,
    topics: [...new Set(r.topics ?? [])].sort(), stars: r.stargazers_count ?? null,
    forks: r.forks_count ?? null, archived: r.archived ?? null, updatedAt: r.updated_at ?? null,
    pushedAt: r.pushed_at ?? null, defaultBranch: r.default_branch ?? null,
    licenseSpdx: r.license?.spdx_id ?? null, origin: 'github_api', observedAt, visibilityObservedAt: observedAt,
  });
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, canonical(v)]));
  }
  return value;
}

export function canonicalJson(value: unknown): string { return JSON.stringify(canonical(value)); }
export async function hash(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function recordHashes(record: StarRecord): Promise<{ metadata: string; semantic: string }> {
  const r = repositorySchema.parse(record.repository);
  const { observedAt: _observedAt, visibilityObservedAt: _visibilityObservedAt, origin: _origin, ...metadata } = r;
  return {
    metadata: await hash({ repository: metadata, starredAt: record.starredAt }),
    semantic: await hash({ id: r.id, fullName: r.fullName, description: r.description, language: r.language,
      topics: [...new Set(r.topics)].sort(), defaultBranch: r.defaultBranch, licenseSpdx: r.licenseSpdx }),
  };
}

export const changeReportSchema = z.strictObject({
  added: z.array(githubId), renamed: z.array(githubId), nameReused: z.array(githubId), metadataChanged: z.array(githubId),
  semanticChanged: z.array(githubId), unchanged: z.array(githubId), notSeen: z.array(githubId), repeatedlyNotSeen: z.array(githubId),
});
export type ChangeReport = z.infer<typeof changeReportSchema>;
export const repositoryAliasSchema = z.strictObject({ githubId, fullName });
export type RepositoryAlias = z.infer<typeof repositoryAliasSchema>;

/** Reports historical observations only. No deletion, publication or endorsement authority. */
export async function reconcile(previous: StarRecord[], current: StarRecord[], priorMissing: number[] = [], aliases: RepositoryAlias[] = []): Promise<ChangeReport> {
  const before = new Map(previous.map(r => [r.repository.id, r]));
  const after = new Map(current.map(r => [r.repository.id, r]));
  const previousNames = new Map<string, Set<number>>();
  for (const value of [...aliases, ...previous.map(r => ({ githubId: r.repository.id, fullName: r.repository.fullName }))]) {
    const alias = repositoryAliasSchema.parse(value);
    const name = alias.fullName.toLowerCase();
    const owners = previousNames.get(name) ?? new Set<number>();
    owners.add(alias.githubId); previousNames.set(name, owners);
  }
  if (before.size !== previous.length || after.size !== current.length || current.length === 0) throw new Error('INVALID_RECONCILIATION_INPUT');
  const report: ChangeReport = { added: [], renamed: [], nameReused: [], metadataChanged: [], semanticChanged: [], unchanged: [], notSeen: [], repeatedlyNotSeen: [] };
  for (const [id, record] of after) {
    const old = before.get(id);
    const name = record.repository.fullName.toLowerCase();
    const renamed = old !== undefined && old.repository.fullName.toLowerCase() !== name;
    // Report a new assignment, not the same historical collision on every subsequent run.
    if ((!old || renamed) && [...(previousNames.get(name) ?? [])].some(owner => owner !== id)) report.nameReused.push(id);
    if (!old) {
      report.added.push(id);
      continue;
    }
    if (renamed) report.renamed.push(id);
    const [a, b] = await Promise.all([recordHashes(old), recordHashes(record)]);
    if (a.metadata !== b.metadata) report.metadataChanged.push(id); else report.unchanged.push(id);
    if (a.semantic !== b.semantic) report.semanticChanged.push(id);
  }
  for (const id of before.keys()) if (!after.has(id)) {
    report.notSeen.push(id);
    if (priorMissing.includes(id)) report.repeatedlyNotSeen.push(id);
  }
  return report;
}
