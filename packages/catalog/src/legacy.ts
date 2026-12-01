import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { z } from 'zod';
import { fullName, githubId, hash, repositorySchema, timestamp } from './model.ts';
import type { StarRecord } from './model.ts';
import { ShadowStore } from './store.ts';
import type { LegacyLink } from './store.ts';

export const BASELINE_COMMIT = 'f38425036651bb04fabdf39d94c243032552cab1';
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const identitySchema = z.strictObject({ id: githubId, node_id: z.string().min(1), full_name: fullName, html_url: z.url(), visibility: z.literal('public') });
const publicStarSchema = identitySchema.extend({ starred_at: timestamp });
const occurrenceSchema = z.strictObject({ path: z.enum(['README.md', 'topics.md', 'REPO_CATEGORIES.md']), line: z.number().int().positive(),
  column: z.number().int().positive(), url: z.url(), name: fullName, section: z.string().nullable(),
  role: z.enum(['catalog_entry', 'supporting_link']), line_sha256: sha });
const inventorySchema = z.strictObject({ legacy_id: z.string(), name: fullName, github_id: z.null(),
  identity_status: z.literal('unresolved_at_git_baseline'), is_catalog_entry: z.boolean(), occurrence_indexes: z.array(z.number().int().nonnegative()) });
const crosswalkSchema = z.strictObject({ legacy_id: z.string(), legacy_name: fullName, role: z.enum(['catalog_entry', 'supporting_link']),
  status: z.literal('resolved_public'), github_id: githubId, current_public_name: fullName,
  source: z.enum(['public_stars', 'public_repository_lookup']) });
const files = ['.github/workflows/categorize-repos.yml', '.github/workflows/schedules.yml', 'LICENSE', 'README.md',
  'REPO_CATEGORIES.md', 'scripts/generate_repo_categories.py', 'topics.md'];
const digest = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');

export type LegacyImport = { records: StarRecord[]; identities: { id: number; nodeId: string }[]; links: LegacyLink[];
  fingerprint: string; sourceCommit: string; observedAt: string; supportingReferences: number };

/** Node-only: read immutable Git blobs and the reviewed audit, never the working README or arbitrary API data. */
export async function loadLegacyImport(repoRoot: string): Promise<LegacyImport> {
  const root = join(repoRoot, 'docs/migration/baseline/f384250');
  const checksums = (await readFile(join(root, 'SHA256SUMS'), 'utf8')).trim().split('\n');
  const artifacts = new Map<string, string>();
  for (const line of checksums) {
    const match = /^([a-f0-9]{64})  ([a-zA-Z0-9_-]+\.(?:json|jsonl))$/.exec(line);
    if (!match?.[1] || !match[2] || artifacts.has(match[2])) throw new Error('INVALID_BASELINE_CHECKSUMS');
    const bytes = await readFile(join(root, match[2]));
    if (digest(bytes) !== match[1]) throw new Error('BASELINE_CHECKSUM_MISMATCH');
    artifacts.set(match[2], bytes.toString('utf8'));
  }
  const artifact = (name: string): string => { const v = artifacts.get(name); if (!v) throw new Error('BASELINE_ARTIFACT_MISSING'); return v; };
  const jsonLines = <T>(name: string, schema: z.ZodType<T>): T[] => artifact(name).trim().split('\n').map(line => schema.parse(JSON.parse(line)));
  const manifest = z.object({ source_commit: z.literal(BASELINE_COMMIT), unique_catalog_entries: z.literal(3781), unique_repository_links: z.literal(3787),
    files: z.array(z.object({ path: z.string(), sha256: sha, bytes: z.number().int().nonnegative() })) }).parse(JSON.parse(artifact('manifest.json')));
  if (manifest.files.length !== files.length || new Set(manifest.files.map(f => f.path)).size !== files.length || manifest.files.some(f => !files.includes(f.path))) throw new Error('BASELINE_FILE_SET_CHANGED');
  const sourceLines = new Map<string, string[]>();
  for (const file of manifest.files) {
    const bytes = execFileSync('git', ['-C', repoRoot, 'show', `${BASELINE_COMMIT}:${file.path}`], { maxBuffer: 16 * 1024 * 1024 });
    if (digest(bytes) !== file.sha256 || bytes.byteLength !== file.bytes) throw new Error('BASELINE_BLOB_MISMATCH');
    sourceLines.set(file.path, bytes.toString('utf8').split('\n'));
  }
  const inventory = jsonLines('repositories.jsonl', inventorySchema);
  const occurrences = jsonLines('occurrences.jsonl', occurrenceSchema);
  const crosswalk = jsonLines('identity-crosswalk.jsonl', crosswalkSchema);
  const stars = jsonLines('public-stars.jsonl', publicStarSchema);
  const evidence = z.object({ completed_at: timestamp, complete_api_traversal: z.literal(true), public_record_count: z.literal(3781) }).parse(JSON.parse(artifact('public-stars-evidence.json')));
  const support = z.array(z.object({ legacy_name: fullName, status: z.literal('public'), public_identity: identitySchema })).parse(JSON.parse(artifact('supporting-link-evidence.json')));
  if (inventory.length !== 3787 || crosswalk.length !== inventory.length || occurrences.length !== 12683 || stars.length !== 3781 || support.length !== 6) throw new Error('BASELINE_COUNTS_CHANGED');
  const byName = new Map(crosswalk.map(r => [r.legacy_name, r]));
  const publicByName = new Map(stars.map(r => [r.full_name.toLowerCase(), r]));
  const evidenceById = new Map([...stars, ...support.map(s => s.public_identity)].map(r => [r.id, r]));
  if (byName.size !== inventory.length || publicByName.size !== stars.length || new Set(stars.map(s => s.id)).size !== stars.length) throw new Error('BASELINE_DUPLICATE_IDENTITY');
  const referenced = new Set<number>();
  for (const row of inventory) {
    const match = byName.get(row.name);
    const publicEvidence = match ? evidenceById.get(match.github_id) : undefined;
    if (!match || row.legacy_id !== `legacy:${digest(row.name)}` || match.legacy_id !== row.legacy_id
      || match.role !== (row.is_catalog_entry ? 'catalog_entry' : 'supporting_link')
      || !publicEvidence || publicEvidence.full_name !== match.current_public_name) throw new Error('BASELINE_CROSSWALK_MISMATCH');
    for (const index of row.occurrence_indexes) {
      if (referenced.has(index) || occurrences[index]?.name !== row.name) throw new Error('BASELINE_OCCURRENCE_MISMATCH');
      referenced.add(index);
    }
  }
  if (referenced.size !== occurrences.length) throw new Error('BASELINE_OCCURRENCE_MISSING');
  const descriptions = new Map<string, { description: string | null; language: string | null }>();
  const topics = new Map<string, Set<string>>();
  const links: LegacyLink[] = [];
  for (const occurrence of occurrences) {
    const line = sourceLines.get(occurrence.path)?.[occurrence.line - 1];
    const identity = byName.get(occurrence.name);
    if (line === undefined || !identity || digest(line) !== occurrence.line_sha256
      || !line.slice(occurrence.column - 1).startsWith(occurrence.url)) throw new Error('BASELINE_SOURCE_REFERENCE_MISMATCH');
    links.push({ baselineCommit: BASELINE_COMMIT, path: occurrence.path, line: occurrence.line, column: occurrence.column,
      githubId: identity.github_id, role: occurrence.role, section: occurrence.section, url: occurrence.url, lineHash: occurrence.line_sha256 });
    if (occurrence.role !== 'catalog_entry') continue;
    if (occurrence.path === 'README.md') {
      const entry = /^- \[[^\]]+\]\([^)]+\)(?: - (.*))?$/.exec(line);
      if (!entry || descriptions.has(occurrence.name)) throw new Error('BASELINE_CATALOG_ENTRY_INVALID');
      descriptions.set(occurrence.name, { description: entry[1] ?? null,
        language: occurrence.section?.toLowerCase() === 'others' ? null : occurrence.section });
    }
    if (occurrence.path === 'topics.md' && occurrence.section && occurrence.section.toLowerCase() !== 'others') {
      const set = topics.get(occurrence.name) ?? new Set<string>(); set.add(occurrence.section); topics.set(occurrence.name, set);
    }
  }
  const records: StarRecord[] = [];
  for (const row of inventory.filter(r => r.is_catalog_entry)) {
    const s = publicByName.get(row.name); const description = descriptions.get(row.name);
    if (!s || !description) throw new Error('BASELINE_DISCOVERY_MISSING');
    records.push({ starredAt: s.starred_at, repository: repositorySchema.parse({
      id: s.id, nodeId: s.node_id, fullName: s.full_name, url: s.html_url, visibility: 'public', ...description,
      topics: [...(topics.get(row.name) ?? [])].sort(), stars: null, forks: null, archived: null,
      updatedAt: null, pushedAt: null, defaultBranch: null, licenseSpdx: null, origin: 'legacy_catalog',
      observedAt: evidence.completed_at, visibilityObservedAt: evidence.completed_at,
    }) });
  }
  if (records.length !== manifest.unique_catalog_entries || descriptions.size !== records.length) throw new Error('BASELINE_CATALOG_MISMATCH');
  return { records, identities: [...evidenceById.values()].map(r => ({ id: r.id, nodeId: r.node_id })), links,
    fingerprint: await hash(records.map(r => r.repository.id).sort((a, b) => a - b)), sourceCommit: BASELINE_COMMIT,
    observedAt: evidence.completed_at, supportingReferences: support.length };
}

export async function importLegacy(store: ShadowStore, data: LegacyImport): Promise<{ runId: string; reused: boolean; records: number; references: number }> {
  const runId = `legacy:${data.sourceCommit}`;
  const handle = await store.start(runId, 'legacy', `git:${data.sourceCommit}`);
  if (!handle) {
    const old = await store.getRun(runId);
    if (old?.public_count !== data.records.length || old.fingerprint !== data.fingerprint) throw new Error('BASELINE_IMPORT_CONFLICT');
    return { runId, reused: true, records: data.records.length, references: data.links.length };
  }
  try {
    await store.addLegacyIdentities(handle, data.identities);
    await store.addLegacyLinks(handle, data.links);
    for (let offset = 0; offset < data.records.length; offset += 100) await store.addEntries(handle, data.records.slice(offset, offset + 100));
    const links = await store.db.prepare('SELECT count(*) AS n FROM legacy_links WHERE baseline_commit=?').bind(data.sourceCommit).first<number>('n');
    if (links !== data.links.length) throw new Error('BASELINE_LINK_COUNT_MISMATCH');
    await store.complete(handle, data.records.length, data.fingerprint);
    return { runId, reused: false, records: data.records.length, references: data.links.length };
  } catch {
    await store.fail(handle, 'BASELINE_IMPORT_FAILED');
    throw new Error('BASELINE_IMPORT_FAILED');
  }
}
