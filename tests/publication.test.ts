import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Miniflare } from 'miniflare';
import type { D1Database } from '@cloudflare/workers-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalJson, hash } from '../packages/catalog/src/model.ts';
import { ShadowStore } from '../packages/catalog/src/store.ts';
import { buildSnapshot, FRESHNESS_MS, snapshotSchema, validateSnapshot } from '../packages/publication/src/snapshot.ts';
import type { CaptureInput, Snapshot } from '../packages/publication/src/snapshot.ts';
import { bytesHash, EXPORT_PATHS, renderBundle } from '../packages/publication/src/exports.ts';
import { readCapture } from '../packages/publication/src/source.ts';
import { LocalReleaseStore } from '../packages/publication/src/store.ts';
import { verifyDirectory, writeDirectory } from '../packages/publication/src/files.ts';
import { ontology } from './classification-fixtures.ts';
import { record, TIME } from './fixtures.ts';

const now = () => new Date(TIME); const sections = { languages: ['Legacy language'], topics: ['old-topic'] };
async function capture(values = [1, 2]): Promise<CaptureInput> {
  return { state: 'complete', runId: 'fixture:complete', completedAt: TIME, publicCount: values.length, fingerprint: await hash(values),
    records: values.map(record), observedIds: values, restrictedIds: [], baselineIds: values, historicalIds: values };
}
async function fixture(values = [1, 2]): Promise<Snapshot> { return (await buildSnapshot(await capture(values), ontology, sections, now())).snapshot; }
async function rehash(snapshot: Snapshot) { const { snapshotId: _, ...rest } = snapshot; snapshot.snapshotId = await hash(rest); return snapshot; }

describe('public snapshot contracts and deterministic exports', () => {
  it('projects only upstream facts and Discovered status with complete baseline coverage', async () => {
    const built = await buildSnapshot(await capture(), ontology, sections, now());
    expect(built.coverage).toEqual({ baseline: 2, historical: 2, eligible: 2, restricted: 0, unexplained: 0 });
    expect(built.snapshot.repositories[0]).toMatchObject({ description: { origin: 'upstream', text: 'A useful library.' }, discovery: { status: 'Discovered' }, classification: 'pending' });
    expect(built.snapshot.sections.languages).toEqual(['Legacy language', 'TypeScript']);
    expect(built.snapshot.repositories[0]).not.toHaveProperty('nodeId');
  });
  it('rejects private/editorial fields, endorsements and generated drafts at the source and output boundaries', async () => {
    for (const extra of [{ private_notes: 'PRIVATE_CANARY' }, { generatedDescription: 'DRAFT_CANARY' }, { personalStatus: 'Personally recommended' }]) {
      const c = await capture(); Object.assign(c.records[0]!.repository, extra);
      await expect(buildSnapshot(c, ontology, sections, now())).rejects.toThrow();
      const s = await fixture(); Object.assign(s.repositories[0]!, extra); expect(snapshotSchema.safeParse(s).success).toBe(false);
    }
    const c = await capture(); Object.assign(c.records[0]!.repository, { visibility: 'private', description: 'PRIVATE_CANARY' });
    await expect(buildSnapshot(c, ontology, sections, now())).rejects.toThrow();
  });
  it('quarantines partial, empty, corrupt and unexplained-loss captures including later discoveries', async () => {
    for (const change of [{ state: 'failed' }, { publicCount: 3 }, { fingerprint: 'a'.repeat(64) }, { records: [] }, { historicalIds: [1, 2, 3] }, { baselineIds: [1, 2, 3] }]) {
      await expect(buildSnapshot({ ...await capture(), ...change }, ontology, sections, now())).rejects.toThrow();
    }
    const c = await capture(); c.records.push(record(1)); await expect(buildSnapshot(c, ontology, sections, now())).rejects.toThrow('CAPTURE_MEMBERSHIP_MISMATCH');
  });
  it('accounts for known restrictions without exporting their identities or metadata', async () => {
    const c = await capture(); c.restrictedIds = [2]; c.records = [record(1)];
    const built = await buildSnapshot(c, ontology, sections, now()); expect(built.coverage.restricted).toBe(1);
    const bundle = await renderBundle(built.snapshot, now());
    for (const text of Object.values(bundle.files)) { expect(text).not.toContain('sample/repo-2'); expect(text).not.toContain('restrictedIds'); }
  });
  it('rejects stale, future and legacy-only visibility evidence without treating absence as deletion', async () => {
    await expect(buildSnapshot(await capture(), ontology, sections, new Date(Date.parse(TIME) + FRESHNESS_MS + 1))).rejects.toThrow('INVALID_COMPLETE_CAPTURE');
    for (const change of [{ origin: 'legacy_catalog' }, { visibilityObservedAt: '2020-01-01T00:00:00Z' }, { observedAt: '2099-01-01T00:00:00Z' }]) {
      const c = await capture(); Object.assign(c.records[0]!.repository, change); await expect(buildSnapshot(c, ontology, sections, now())).rejects.toThrow();
    }
  });
  it('produces the same snapshot and raw-byte artifact hashes from reordered inputs', async () => {
    const a = await capture(); const b = structuredClone(a); b.records.reverse(); b.observedIds.reverse(); b.baselineIds.reverse();
    const one = (await buildSnapshot(a, ontology, sections, now())).snapshot; const two = (await buildSnapshot(b, ontology, sections, now())).snapshot;
    expect(two).toEqual(one); const x = await renderBundle(one, now()); const y = await renderBundle(two, now()); expect(x).toEqual(y);
    expect(Object.keys(x.files)).toEqual([...EXPORT_PATHS]);
    for (const f of x.manifest.files) { expect(f.sha256).toBe(await bytesHash(x.files[f.path])); expect(f.bytes).toBe(Buffer.byteLength(x.files[f.path])); }
  });
  it('keeps JSON, NDJSON, Markdown, statistics and bounded discovery feeds on one snapshot', async () => {
    const s = await fixture(Array.from({ length: 55 }, (_, i) => i + 1)); const bundle = await renderBundle(s, now());
    const json = JSON.parse(bundle.files['catalog.v1.json']); const ndjson = bundle.files['catalog.v1.ndjson'].trim().split('\n').map(s => JSON.parse(s));
    expect(ndjson.map(r => r.repository)).toEqual(json.repositories); expect(ndjson.every(r => r.snapshotId === s.snapshotId)).toBe(true);
    for (const file of ['README.md', 'topics.md', 'REPO_CATEGORIES.md'] as const) {
      expect(bundle.files[file]).toContain(s.snapshotId);
      for (const r of s.repositories) expect(bundle.files[file]).toContain(`](${r.url})`);
    }
    expect(JSON.parse(bundle.files['stats.json']).statistics.total).toBe(55);
    const feed = JSON.parse(bundle.files['feed.json']); expect(feed.items).toHaveLength(50);
    expect(feed.items[0].id).toBe('urn:github:repository:1'); expect(feed._rainmana.snapshot_id).toBe(s.snapshotId);
    expect(bundle.files['README.md']).toContain('Legacy language'); expect(bundle.files['topics.md']).toContain('old\\-topic');
  });
  it('escapes hostile Markdown/XML text and emits parseable feeds with matching membership', async () => {
    const c = await capture(); c.records[0]!.repository.description = '<script>alert("x")</script><a href="https://attacker.invalid">click</a><img src="https://attacker.invalid/tracker"> & [click](javascript:alert(1))\n# Forged heading\0\ud800';
    c.records[0]!.repository.topics = ['<img src=x onerror=alert(1)>'];
    const bundle = await renderBundle((await buildSnapshot(c, ontology, sections, now())).snapshot, now());
    for (const file of ['README.md', 'topics.md', 'REPO_CATEGORIES.md'] as const) {
      expect(bundle.files[file]).not.toContain('<script>'); expect(bundle.files[file]).not.toContain('[click](javascript:'); expect(bundle.files[file]).not.toContain('\n# Forged');
    }
    const parsed = JSON.parse(execFileSync('python3', ['-c', `import json,sys,xml.etree.ElementTree as E
from html.parser import HTMLParser
class Description(HTMLParser):
 def __init__(self): super().__init__(); self.tags=[]; self.text=[]
 def handle_starttag(self,tag,attrs): self.tags.append(tag)
 def handle_data(self,data): self.text.append(data)
v=json.load(sys.stdin)
r=E.fromstring(v['rss']); a=E.fromstring(v['atom'])
h=r.findtext('./channel/item/description'); p=Description(); p.feed(h)
print(json.dumps({'rss':[i.findtext('guid') for i in r.findall('./channel/item')], 'atom':[i.findtext('{http://www.w3.org/2005/Atom}id') for i in a.findall('{http://www.w3.org/2005/Atom}entry')], 'descriptionHtml':h,'descriptionTags':p.tags,'descriptionText':''.join(p.text)}))`],
      { input: JSON.stringify({ rss: bundle.files['rss.xml'], atom: bundle.files['atom.xml'] }), encoding: 'utf8' }));
    expect(parsed.rss).toEqual(JSON.parse(bundle.files['feed.json']).items.map((r: { id: string }) => r.id)); expect(parsed.atom).toEqual(parsed.rss);
    expect(parsed.descriptionHtml).not.toContain('<script>'); expect(parsed.descriptionHtml).toContain('&lt;script&gt;');
    expect(parsed.descriptionTags).toEqual([]); expect(parsed.descriptionText).toContain('<img src="https://attacker.invalid/tracker">');
  });
  it('omits unknown discovery dates from recent feeds and detects rehashed inconsistent public DTOs', async () => {
    const c = await capture(); c.records[0]!.starredAt = null; const s = (await buildSnapshot(c, ontology, sections, now())).snapshot;
    expect(JSON.parse((await renderBundle(s, now())).files['feed.json']).items).toHaveLength(1);
    for (const change of [(s: Snapshot) => { s.repositories[0]!.url = 'https://evil.invalid'; }, (s: Snapshot) => { s.statistics.total = 50; }, (s: Snapshot) => { s.repositories[1]!.fullName = s.repositories[0]!.fullName; s.repositories[1]!.url = s.repositories[0]!.url; }]) {
      const invalid = structuredClone(s); change(invalid); await expect(validateSnapshot(await rehash(invalid), now())).rejects.toThrow();
    }
  });
  it('bounds topic-export amplification rather than allocating unbounded repeated descriptions', async () => {
    const c = await capture(Array.from({ length: 25 }, (_, i) => i + 1));
    for (const r of c.records) { r.repository.description = 'x'.repeat(16384); r.repository.topics = Array.from({ length: 100 }, (_, i) => `topic-${i}`); }
    const s = (await buildSnapshot(c, ontology, sections, now())).snapshot;
    await expect(renderBundle(s, now())).rejects.toThrow('EXPORT_SIZE_LIMIT');
  });
  it('atomically writes only allowlisted files, verifies disk bytes, reuses identical output and rejects tampering', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rainmana-exports-'));
    try {
      const bundle = await renderBundle(await fixture(), now()); const path = await writeDirectory(root, bundle);
      expect(await writeDirectory(root, bundle)).toBe(path); await verifyDirectory(path, bundle.manifest);
      expect((await readdir(path)).sort()).toEqual([...EXPORT_PATHS, 'manifest.json'].sort());
      await writeFile(join(path, 'README.md'), 'PRIVATE_CANARY');
      await expect(verifyDirectory(path, bundle.manifest)).rejects.toThrow('ARTIFACT_BYTES_MISMATCH');
      await expect(writeDirectory(root, bundle)).rejects.toThrow('ARTIFACT_BYTES_MISMATCH');
      expect(await readFile(join(path, 'README.md'), 'utf8')).toBe('PRIVATE_CANARY');
      expect(await readdir(root)).toEqual([bundle.snapshot.snapshotId]);
      const invalid = structuredClone(bundle); Object.assign(invalid.files, { '.github/workflows/injected.yml': 'BAD' });
      await expect(writeDirectory(root, invalid)).rejects.toThrow('ARTIFACT_FILE_SET_MISMATCH');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('local release ledger and shadow adapter in actual D1', () => {
  let runtime: Miniflare; let db: D1Database; let shadowDb: D1Database; let store: LocalReleaseStore; let time: number;
  beforeEach(async () => {
    time = Date.parse(TIME); runtime = new Miniflare({ cf: false, modules: true, script: 'export default {fetch(){return new Response("local")}}', compatibilityDate: '2026-07-30', d1Databases: { PUBLICATION: 'pub-fixture', SHADOW: 'pub-source-fixture' } });
    db = await runtime.getD1Database('PUBLICATION') as unknown as D1Database; shadowDb = await runtime.getD1Database('SHADOW') as unknown as D1Database;
    for (const [target, path] of [[db, 'migrations/publication/0001_publication.sql'], [shadowDb, 'migrations/shadow/0001_catalog.sql']] as const) {
      for (const sql of (await readFile(path, 'utf8')).split(';').filter(s => s.trim())) await target.prepare(sql).run();
    }
    store = new LocalReleaseStore(db, () => new Date(time));
  });
  afterEach(async () => runtime.dispose());
  async function verified(s = undefined as Snapshot | undefined) {
    const key = await store.stage(s ?? await fixture()); const bundle = (await store.readBundle(key))!;
    for (const target of ['github_dry_run', 'website_dry_run']) await store.recordTarget(key, target, 'verified', await hash(bundle.manifest));
    return key;
  }
  it('stages idempotently, checks every artifact and activates only after both simulated targets verify', async () => {
    const s = await fixture(); const key = await store.stage(s); expect(await store.stage(s)).toBe(key);
    expect(await store.current()).toBeNull(); const bundle = (await store.readBundle(key))!; const manifestHash = await hash(bundle.manifest);
    await store.recordTarget(key, 'github_dry_run', 'verified', manifestHash);
    await expect(store.activate(key, 0)).rejects.toThrow('ACTIVATION_CONFLICT_OR_UNVERIFIED_TARGET');
    await store.recordTarget(key, 'website_dry_run', 'failed', manifestHash);
    await expect(store.activate(key, 0)).rejects.toThrow();
    await store.recordTarget(key, 'website_dry_run', 'verified', manifestHash); await store.activate(key, 0);
    expect((await store.current())?.snapshot).toEqual(s); expect(await store.head()).toEqual({ revision: 1, snapshot_id: key });
    expect(await db.prepare('SELECT count(*) AS n FROM public_candidate_rows').first('n')).toBe(2);
  });
  it('never activates incomplete or corrupt rows/manifest and preserves the previous release', async () => {
    const first = await verified(); await store.activate(first, 0);
    const c = await capture(); c.records[0]!.repository.description = 'Changed'; const next = (await buildSnapshot(c, ontology, sections, now())).snapshot;
    const key = await verified(next);
    await db.prepare('DELETE FROM public_candidate_rows WHERE snapshot_id=? AND repository_id=1').bind(key).run();
    expect(await store.readBundle(key)).toBeNull(); await expect(store.activate(key, 1)).rejects.toThrow(); expect((await store.current())?.snapshot.snapshotId).toBe(first);
    await db.prepare("UPDATE public_candidates SET state='building' WHERE snapshot_id=?").bind(key).run();
    expect(await store.readBundle(key)).toBeNull(); await store.stage(next);
    await db.prepare("UPDATE public_candidates SET manifest_hash=? WHERE snapshot_id=?").bind('0'.repeat(64), key).run();
    expect(await store.readBundle(key)).toBeNull(); await expect(store.activate(key, 1)).rejects.toThrow();
  });
  it('fences concurrent activations with a monotonic revision and retains a release history', async () => {
    const one = await verified(); const c = await capture(); c.records[0]!.repository.stars = 25;
    const two = await verified((await buildSnapshot(c, ontology, sections, now())).snapshot);
    const attempts = await Promise.allSettled([store.activate(one, 0), store.activate(two, 0)]);
    expect(attempts.filter(r => r.status === 'fulfilled')).toHaveLength(1); expect((await store.head()).revision).toBe(1);
    await store.activate(one, 1); await expect(store.activate(two, 0)).rejects.toThrow();
    expect(await db.prepare('SELECT count(*) AS n FROM local_release_events').first('n')).toBe(2);
  });
  it('applies new privacy revocations to current, historical, staged and rollback reads', async () => {
    const first = await verified(); await store.activate(first, 0);
    await store.revoke([2]); expect(await store.current()).toBeNull(); expect(await store.readBundle(first)).toBeNull();
    await expect(store.activate(first, 1)).rejects.toThrow();
    const c = await capture(); c.restrictedIds = [2]; c.records = [record(1)]; const clean = await verified((await buildSnapshot(c, ontology, sections, now())).snapshot);
    await store.activate(clean, 1); const current = (await store.current())!;
    for (const text of Object.values(current.files)) expect(text).not.toContain('sample/repo-2');
    await expect(store.activate(first, 2)).rejects.toThrow();
    expect((await store.head()).snapshot_id).toBe(clean);
  });
  it('blocks a loss even when a caller supplies a self-consistent smaller snapshot', async () => {
    const first = await verified(); await store.activate(first, 0); const smaller = await verified(await fixture([1]));
    await expect(store.activate(smaller, 1)).rejects.toThrow('ACTIVATION_CONFLICT_OR_UNVERIFIED_TARGET');
    expect((await store.head()).snapshot_id).toBe(first);
  });
  it('rejects index identity corruption that would bypass a revocation join', async () => {
    const key = await verified(); await store.activate(key, 0);
    await db.prepare('UPDATE public_candidate_rows SET repository_id=200 WHERE snapshot_id=? AND repository_id=2').bind(key).run();
    await store.revoke([2]); expect(await store.readBundle(key)).toBeNull(); expect(await store.current()).toBeNull();
  });
  it('withdraws stale snapshots and rejects mismatched target receipts or production targets', async () => {
    const key = await verified(); const bundle = (await store.readBundle(key))!;
    await expect(store.recordTarget(key, 'production', 'verified', await hash(bundle.manifest))).rejects.toThrow();
    await expect(store.recordTarget(key, 'github_dry_run', 'verified', '0'.repeat(64))).rejects.toThrow('TARGET_ARTIFACT_MISMATCH');
    await store.activate(key, 0); time += FRESHNESS_MS + 1; expect(await store.current()).toBeNull(); await expect(store.activate(key, 1)).rejects.toThrow();
  });
  it('reads only complete reconciled shadow data and excludes restricted metadata before projection', async () => {
    const shadow = new ShadowStore(shadowDb, now); const r = record(2); r.repository.description = 'REVOKED_CANARY';
    const h = (await shadow.start('fixture:github', 'github', 'rainmana'))!; await shadow.addEntries(h, [record(1), r]);
    await expect(readCapture(shadowDb, [1, 2])).rejects.toThrow('COMPLETE_RECONCILED_CAPTURE_REQUIRED');
    await shadow.complete(h, 2, await hash([1, 2]), { added: [1, 2], renamed: [], nameReused: [], metadataChanged: [], semanticChanged: [], unchanged: [], notSeen: [], repeatedlyNotSeen: [] });
    await shadow.restrict([{ id: 2, reason: 'not_public' }], TIME);
    const input = await readCapture(shadowDb, [1, 2]); expect(canonicalJson(input)).not.toContain('REVOKED_CANARY');
    expect(input.observedIds).toEqual([1, 2]); expect(input.records.map(r => r.repository.id)).toEqual([1]);
    expect((await buildSnapshot(input, ontology, sections, now())).coverage.restricted).toBe(1);
  });
});
