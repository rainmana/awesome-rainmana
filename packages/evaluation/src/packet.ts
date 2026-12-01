import { z } from 'zod';
import { githubId, hash, starRecordSchema, timestamp } from '../../catalog/src/model.ts';
import type { StarRecord } from '../../catalog/src/model.ts';
import { evidenceSchema, makeEvidence, validateEvidence } from '../../classification/src/contracts.ts';
import { ontologyHash, sha256, versionSchema } from '../../ontology/src/ontology.ts';
import type { Ontology } from '../../ontology/src/ontology.ts';

export const splitSchema = z.enum(['development', 'held_out']);
export const packetItemSchema = z.strictObject({ repositoryId: githubId, split: splitSchema, secondReviewRequired: z.boolean(), evidence: evidenceSchema });
export const packetSchema = z.strictObject({
  schemaVersion: z.literal(1), datasetId: sha256, ontologyVersion: versionSchema, ontologyHash: sha256,
  source: z.strictObject({ runId: z.string().min(1), completedAt: timestamp, populationCount: z.number().int().min(150), populationFingerprint: sha256 }),
  sampling: z.strictObject({ seed: z.string(), method: z.literal('balanced-source-facets-v1'), limitations: z.array(z.string()), populationFacets: z.record(z.string(), z.number().int().nonnegative()) }),
  items: z.array(packetItemSchema).length(150),
});
export type Packet = z.infer<typeof packetSchema>;
export type PacketItem = Packet['items'][number];

const popularity = (stars: number | null) => stars === null ? 'unknown' : stars < 100 ? 'under-100' : stars < 1000 ? '100-999' : stars < 10000 ? '1000-9999' : '10000-plus';
function facets(record: StarRecord, at: string, frequentTopics: Set<string>): string[] {
  const r = record.repository;
  const ageDays = record.starredAt === null ? null : (Date.parse(at) - Date.parse(record.starredAt)) / 86400000;
  return [`language:${r.language ?? 'unknown'}`, `popularity:${popularity(r.stars)}`,
    `discovery-age:${ageDays === null ? 'unknown' : ageDays < 30 ? 'under-30-days' : ageDays < 365 ? '30-364-days' : '365-plus-days'}`,
    `description:${!r.description ? 'missing' : r.description.length < 80 ? 'short' : 'long'}`,
    ...(r.topics.length ? r.topics.filter(t => frequentTopics.has(t)).map(t => `source-topic:${t}`) : ['source-topic:none'])];
}

/** Source facets are sampling proxies, never inferred ontology labels or human ground truth. */
export async function buildPacket(values: unknown[], ontology: Ontology, source: Packet['source'], seed = 'rainmana-ontology-0.1.0'): Promise<Packet> {
  const records = values.map(v => starRecordSchema.parse(v));
  if (records.length < 150 || source.populationCount !== records.length || new Set(records.map(r => r.repository.id)).size !== records.length
    || await hash(records.map(r => r.repository.id).sort((a, b) => a - b)) !== source.populationFingerprint) throw new Error('INVALID_SAMPLE_POPULATION');
  const topics = new Map<string, number>();
  for (const r of records) for (const topic of new Set(r.repository.topics)) topics.set(topic, (topics.get(topic) ?? 0) + 1);
  const frequentTopics = new Set([...topics].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 16).map(([topic]) => topic));
  const ranked = await Promise.all(records.map(async r => ({ record: r, priority: await hash({ seed, id: r.repository.id }) })));
  ranked.sort((a, b) => a.priority.localeCompare(b.priority));
  const buckets = new Map<string, StarRecord[]>();
  for (const { record } of ranked) for (const key of facets(record, source.completedAt, frequentTopics)) {
    const bucket = buckets.get(key) ?? []; bucket.push(record); buckets.set(key, bucket);
  }
  const families = ['language:', 'popularity:', 'discovery-age:', 'description:', 'source-topic:'];
  const queues = families.map(family => [...buckets.keys()].filter(k => k.startsWith(family)).sort());
  const selected = new Map<number, StarRecord>(); let round = 0;
  while (selected.size < 150) {
    let changed = false;
    for (const keys of queues) {
      if (!keys.length || selected.size >= 150) continue;
      const key = keys[round % keys.length]!;
      const candidate = buckets.get(key)!.find(r => !selected.has(r.repository.id));
      if (candidate) { selected.set(candidate.repository.id, candidate); changed = true; }
    }
    round++;
    if (!changed && round > Math.max(...queues.map(q => q.length)) * 150) throw new Error('SAMPLING_EXHAUSTED');
  }
  const splitRank = await Promise.all([...selected.values()].map(async record => ({ record, key: await hash({ seed, split: record.repository.id }) })));
  splitRank.sort((a, b) => a.key.localeCompare(b.key));
  const items = await Promise.all(splitRank.map(async ({ record }, index): Promise<PacketItem> => ({
    repositoryId: record.repository.id, split: index < 100 ? 'development' : 'held_out',
    secondReviewRequired: index < 20 || (index >= 100 && index < 110), evidence: await makeEvidence(record),
  })));
  const rest = { schemaVersion: 1 as const, ontologyVersion: ontology.version, ontologyHash: await ontologyHash(ontology), source,
    sampling: { seed, method: 'balanced-source-facets-v1' as const,
      limitations: ['Source topics and language are sampling proxies, not ontology judgments.',
        'Age is time since discovery, not repository creation time.',
        'Evidence initially contains public metadata only. README completeness, artifact type and domain coverage need human triage; unsupported dimensions must remain unknown.',
        'Visibility was observed at the source capture; this packet is an evaluation artifact, not publication eligibility.',
        'Held-out examples must not be used to tune prompts, thresholds or taxonomy after labels are collected.'],
      populationFacets: Object.fromEntries([...buckets].map(([key, rows]) => [key, rows.length])) }, items };
  return validatePacket({ ...rest, datasetId: await hash(rest) }, ontology);
}

export async function validatePacket(value: unknown, ontology: Ontology): Promise<Packet> {
  const packet = packetSchema.parse(value); const { datasetId, ...rest } = packet;
  if (datasetId !== await hash(rest) || packet.ontologyHash !== await ontologyHash(ontology) || packet.ontologyVersion !== ontology.version
    || new Set(packet.items.map(i => i.repositoryId)).size !== 150
    || packet.items.filter(i => i.split === 'development').length !== 100
    || packet.items.filter(i => i.secondReviewRequired && i.split === 'development').length !== 20
    || packet.items.filter(i => i.secondReviewRequired && i.split === 'held_out').length !== 10) throw new Error('INVALID_EVALUATION_PACKET');
  for (const item of packet.items) {
    await validateEvidence(item.evidence);
    if (item.repositoryId !== item.evidence.repository.repository.id) throw new Error('EVALUATION_IDENTITY_MISMATCH');
  }
  return packet;
}
