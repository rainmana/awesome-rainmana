import { z } from 'zod';
import { canonicalJson, fullName, githubId, hash, starRecordSchema, timestamp } from '../../catalog/src/model.ts';
import { ontologyHash, sha256, validateOntology, versionSchema } from '../../ontology/src/ontology.ts';
import type { Ontology } from '../../ontology/src/ontology.ts';

export const FRESHNESS_MS = 24 * 60 * 60 * 1000;
export const CATALOG_URL = 'https://github.com/rainmana/awesome-rainmana';
export const publicRepositorySchema = z.strictObject({
  id: githubId, fullName, url: z.url(), description: z.strictObject({ text: z.string().max(16384).nullable(), origin: z.literal('upstream') }),
  language: z.string().max(100).nullable(), topics: z.array(z.string().max(200)).max(100), stars: z.number().int().nonnegative().nullable(),
  forks: z.number().int().nonnegative().nullable(), archived: z.boolean().nullable(), licenseSpdx: z.string().max(100).nullable(),
  updatedAt: timestamp.nullable(), pushedAt: timestamp.nullable(), observedAt: timestamp, visibilityObservedAt: timestamp,
  discovery: z.strictObject({ status: z.literal('Discovered'), starredAt: timestamp.nullable() }), classification: z.literal('pending'),
});
export type PublicRepository = z.infer<typeof publicRepositorySchema>;
const sectionsSchema = z.strictObject({ languages: z.array(z.string().min(1).max(100)).max(1000), topics: z.array(z.string().min(1).max(200)).max(10000) });
const counts = z.array(z.strictObject({ label: z.string(), count: z.number().int().nonnegative() }));
export const statsSchema = z.strictObject({ total: z.number().int().positive(), withDescription: z.number().int().nonnegative(),
  archived: z.number().int().nonnegative(), languages: counts, topics: counts });
export const snapshotSchema = z.strictObject({
  schemaVersion: z.literal(1), snapshotId: sha256,
  source: z.strictObject({ kind: z.literal('github_public_stars'), runId: z.string().min(1).max(200), completedAt: timestamp }),
  ontology: z.strictObject({ version: versionSchema, hash: sha256, assignments: z.literal('unavailable') }),
  attribution: z.strictObject({ catalogUrl: z.literal(CATALOG_URL), catalogLicense: z.literal('CC0-1.0'), discoveryTool: z.literal('https://github.com/maguowei/starred') }),
  sections: sectionsSchema, statistics: statsSchema, repositories: z.array(publicRepositorySchema).min(1).max(10000),
});
export type Snapshot = z.infer<typeof snapshotSchema>;
export const captureSchema = z.strictObject({
  state: z.literal('complete'), runId: z.string().min(1).max(200), completedAt: timestamp, publicCount: z.number().int().positive().max(10000), fingerprint: sha256,
  records: z.array(starRecordSchema).max(10000), observedIds: z.array(githubId).max(10000),
  restrictedIds: z.array(githubId).max(50000), baselineIds: z.array(githubId).min(1).max(50000), historicalIds: z.array(githubId).max(50000),
});
export type CaptureInput = z.infer<typeof captureSchema>;
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const labels = (values: string[]) => [...new Set(values)].sort(compare);
export const ids = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
export function fresh(value: string, now: Date): boolean { const age = now.getTime() - Date.parse(value); return age >= 0 && age <= FRESHNESS_MS; }
function statistics(records: PublicRepository[]) {
  const grouped = (values: string[]) => { const map = new Map<string, number>(); for (const v of values) map.set(v, (map.get(v) ?? 0) + 1);
    return [...map].sort(([a], [b]) => compare(a, b)).map(([label, count]) => ({ label, count })); };
  return { total: records.length, withDescription: records.filter(r => !!r.description.text?.trim()).length,
    archived: records.filter(r => r.archived === true).length, languages: grouped(records.map(r => r.language ?? 'Others')),
    topics: grouped(records.flatMap(r => r.topics.length ? r.topics : ['Others'])) };
}
/** Internal capture/dispositions are validated before the explicit public projection. */
export async function buildSnapshot(input: unknown, ontologyValue: Ontology, legacySections: unknown, now = new Date()) {
  const capture = captureSchema.parse(input); const ontology = validateOntology(ontologyValue); const prior = sectionsSchema.parse(legacySections);
  for (const list of [capture.observedIds, capture.restrictedIds, capture.baselineIds, capture.historicalIds]) if (new Set(list).size !== list.length) throw new Error('DUPLICATE_CAPTURE_ID');
  if (!fresh(capture.completedAt, now) || capture.publicCount !== capture.observedIds.length
    || capture.fingerprint !== await hash(ids(capture.observedIds))) throw new Error('INVALID_COMPLETE_CAPTURE');
  const restricted = new Set(capture.restrictedIds); const eligible = ids(capture.observedIds.filter(id => !restricted.has(id)));
  const actual = ids(capture.records.map(r => r.repository.id)); const required = ids([...capture.baselineIds, ...capture.historicalIds]);
  if (actual.length !== capture.records.length || canonicalJson(actual) !== canonicalJson(eligible)) throw new Error('CAPTURE_MEMBERSHIP_MISMATCH');
  const included = new Set(actual);
  if (required.some(id => !included.has(id) && !restricted.has(id))) throw new Error('UNEXPLAINED_DISCOVERY_LOSS');
  const repositories = capture.records.map(({ repository: r, starredAt }): PublicRepository => {
    if (r.origin !== 'github_api' || !fresh(r.visibilityObservedAt, now) || !fresh(r.observedAt, now)
      || Date.parse(r.visibilityObservedAt) > Date.parse(capture.completedAt) || Date.parse(r.observedAt) > Date.parse(capture.completedAt)
      || (starredAt !== null && Date.parse(starredAt) > Date.parse(capture.completedAt))) throw new Error('STALE_OR_INVALID_PUBLIC_EVIDENCE');
    return publicRepositorySchema.parse({ id: r.id, fullName: r.fullName, url: r.url, description: { text: r.description, origin: 'upstream' },
      language: r.language, topics: labels(r.topics), stars: r.stars, forks: r.forks, archived: r.archived, licenseSpdx: r.licenseSpdx,
      updatedAt: r.updatedAt, pushedAt: r.pushedAt, observedAt: r.observedAt, visibilityObservedAt: r.visibilityObservedAt,
      discovery: { status: 'Discovered', starredAt }, classification: 'pending' });
  }).sort((a, b) => a.id - b.id);
  const sections = { languages: labels([...prior.languages, ...repositories.map(r => r.language ?? 'Others')]),
    topics: labels([...prior.topics, ...repositories.flatMap(r => r.topics.length ? r.topics : ['Others'])]) };
  const rest = { schemaVersion: 1 as const, source: { kind: 'github_public_stars' as const, runId: capture.runId, completedAt: capture.completedAt },
    ontology: { version: ontology.version, hash: await ontologyHash(ontology), assignments: 'unavailable' as const },
    attribution: { catalogUrl: CATALOG_URL, catalogLicense: 'CC0-1.0' as const, discoveryTool: 'https://github.com/maguowei/starred' as const },
    sections, statistics: statistics(repositories), repositories };
  const snapshot = await validateSnapshot({ ...rest, snapshotId: await hash(rest) }, now);
  return { snapshot, coverage: { baseline: capture.baselineIds.length, historical: required.length, eligible: repositories.length,
    restricted: required.filter(id => restricted.has(id)).length, unexplained: 0 } };
}
export async function validateSnapshot(value: unknown, now = new Date()): Promise<Snapshot> {
  const snapshot = snapshotSchema.parse(value); const { snapshotId, ...rest } = snapshot;
  if (new TextEncoder().encode(canonicalJson(snapshot)).byteLength > 20 * 1024 * 1024) throw new Error('SNAPSHOT_SIZE_LIMIT');
  if (snapshotId !== await hash(rest) || !fresh(snapshot.source.completedAt, now)
    || canonicalJson(statistics(snapshot.repositories)) !== canonicalJson(snapshot.statistics)) throw new Error('INVALID_SNAPSHOT');
  if (new Set(snapshot.repositories.map(r => r.fullName.toLowerCase())).size !== snapshot.repositories.length) throw new Error('DUPLICATE_PUBLIC_NAME');
  let previous = 0;
  for (const r of snapshot.repositories) {
    if (r.id <= previous || r.url.toLowerCase() !== `https://github.com/${r.fullName}`.toLowerCase()
      || !fresh(r.visibilityObservedAt, now) || !fresh(r.observedAt, now)
      || Date.parse(r.visibilityObservedAt) > Date.parse(snapshot.source.completedAt) || Date.parse(r.observedAt) > Date.parse(snapshot.source.completedAt)
      || (r.discovery.starredAt !== null && Date.parse(r.discovery.starredAt) > Date.parse(snapshot.source.completedAt))
      || canonicalJson(labels(r.topics)) !== canonicalJson(r.topics)) throw new Error('INVALID_PUBLIC_REPOSITORY');
    previous = r.id;
  }
  if (canonicalJson(labels(snapshot.sections.languages)) !== canonicalJson(snapshot.sections.languages)
    || canonicalJson(labels(snapshot.sections.topics)) !== canonicalJson(snapshot.sections.topics)
    || snapshot.repositories.some(r => !snapshot.sections.languages.includes(r.language ?? 'Others') || (r.topics.length ? r.topics : ['Others']).some(t => !snapshot.sections.topics.includes(t)))) throw new Error('INVALID_SECTIONS');
  return snapshot;
}
