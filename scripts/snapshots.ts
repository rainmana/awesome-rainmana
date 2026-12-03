import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { canonicalJson, hash } from '../packages/catalog/src/model.ts';
import { loadLegacyImport } from '../packages/catalog/src/legacy.ts';
import { snapshotSchema, buildSnapshot } from '../packages/publication/src/snapshot.ts';
import { readCapture } from '../packages/publication/src/source.ts';
import { LocalReleaseStore } from '../packages/publication/src/store.ts';
import { manifestSchema } from '../packages/publication/src/exports.ts';
import { verifyDirectory, writeDirectory } from '../packages/publication/src/files.ts';
import { validateOntology } from '../packages/ontology/src/ontology.ts';
import { localDatabase } from './local-d1.ts';
import { localPublication } from './local-publication.ts';

async function main() {
  const command = process.argv[2];
  if (command === 'schemas' || command === 'check') {
    for (const [path, schema] of [['exports/snapshot.v1.schema.json', snapshotSchema], ['exports/manifest.v1.schema.json', manifestSchema]] as const) {
      const generated = z.toJSONSchema(schema);
      if (command === 'schemas') await writeFile(path, JSON.stringify(generated, null, 2) + '\n');
      else if (canonicalJson(generated) !== canonicalJson(JSON.parse(await readFile(path, 'utf8')))) throw new Error('EXPORT_SCHEMA_OUT_OF_DATE');
    }
    console.log(JSON.stringify({ schemas: 2, status: 'valid' })); return;
  }
  if (command !== 'rehearse' && command !== 'status') throw new Error('USE_REHEARSE_STATUS_CHECK_OR_SCHEMAS');
  const local = await localPublication(resolve('.local/publication-d1'));
  try {
    const store = new LocalReleaseStore(local.db);
    const source = await localDatabase(resolve('.local/shadow-d1'));
    try {
      // Refresh current known restrictions on every CLI read, not just on a successful new capture.
      const restrictions = await source.db.prepare('SELECT github_id FROM visibility_restrictions').all<{ github_id: number }>();
      await store.revoke(restrictions.results.map(r => r.github_id));
      if (command === 'status') { console.log(JSON.stringify(await store.summary(), null, 2)); return; }
      const legacy = await loadLegacyImport(process.cwd()); const baselineIds = legacy.records.map(r => r.repository.id);
      const capture = await readCapture(source.db, baselineIds);
      const ontology = validateOntology(JSON.parse(await readFile('ontology/v0.1.0/ontology.json', 'utf8')));
      const anchors = z.object({ headings: z.array(z.object({ path: z.string(), level: z.number(), text: z.string() })) })
        .parse(JSON.parse(await readFile('docs/migration/baseline/f384250/anchors.json', 'utf8')));
      const sectionLabels = (path: string) => anchors.headings.filter(h => h.path === path && h.level === 2 && h.text !== 'Contents').map(h => h.text);
      const { snapshot, coverage } = await buildSnapshot(capture, ontology, { languages: sectionLabels('README.md'), topics: sectionLabels('topics.md') });
      const before = await store.head(); await store.stage(snapshot);
      const latest = await readCapture(source.db, baselineIds); await store.revoke(latest.restrictedIds);
      if (latest.runId !== capture.runId) throw new Error('SOURCE_CHANGED_DURING_BUILD');
      const bundle = await store.readBundle(snapshot.snapshotId); if (!bundle) throw new Error('CANDIDATE_WITHDRAWN');
      const directory = await writeDirectory(resolve('.local/public-snapshots'), bundle); await verifyDirectory(directory, bundle.manifest);
      const manifestHash = await hash(bundle.manifest);
      await store.recordTarget(snapshot.snapshotId, 'github_dry_run', 'verified', manifestHash);
      const simulatedWebsite = await store.readBundle(snapshot.snapshotId);
      if (!simulatedWebsite || await hash(simulatedWebsite.manifest) !== manifestHash) throw new Error('TARGET_ARTIFACT_MISMATCH');
      await store.recordTarget(snapshot.snapshotId, 'website_dry_run', 'verified', manifestHash);
      // Only the isolated local pointer moves. No upload, data PR, deployment or production write occurs.
      await store.activate(snapshot.snapshotId, before.revision);
      const receipt = { executedAt: new Date().toISOString(), mode: 'local_simulation', source: snapshot.source, snapshotId: snapshot.snapshotId,
        manifestHash, coverage, artifacts: bundle.manifest.files.map(f => ({ ...f })),
        totalBytes: bundle.manifest.files.reduce((sum, f) => sum + f.bytes, 0), localDirectory: directory,
        status: await store.summary(), providerCalls: 0, publicUploads: 0, dataPullRequests: 0, deployed: false };
      await mkdir('.artifacts', { recursive: true });
      await writeFile('.artifacts/public-snapshot-rehearsal.json', JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
      console.log(JSON.stringify(receipt, null, 2));
    } finally { await source.runtime.dispose(); }
  } finally { await local.runtime.dispose(); }
}
try { await main(); }
catch (error) { console.error(error instanceof Error && /^[A-Z_]{1,70}$/.test(error.message) ? error.message : 'SNAPSHOT_COMMAND_FAILED'); process.exitCode = 1; }
