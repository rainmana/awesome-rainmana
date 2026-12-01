import { readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localDatabase } from './local-d1.ts';
import { ShadowStore } from '../packages/catalog/src/store.ts';
import { hash } from '../packages/catalog/src/model.ts';
import { validateOntology } from '../packages/ontology/src/ontology.ts';
import { buildPacket, validatePacket } from '../packages/evaluation/src/packet.ts';
import { blankJudgments, validateLabels } from '../packages/evaluation/src/labels.ts';
import { evaluate } from '../packages/evaluation/src/metrics.ts';

async function json(path: string): Promise<unknown> {
  if ((await stat(path)).size > 10 * 1024 * 1024) throw new Error('INPUT_FILE_TOO_LARGE');
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}
const command = process.argv[2];
try {
  const ontology = validateOntology(await json('ontology/v0.1.0/ontology.json'));
  if (command === 'prepare') {
    try { await stat('evaluation/v0.1.0/packet.json'); throw new Error('FROZEN_PACKET_EXISTS'); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    const { runtime, db } = await localDatabase(resolve('.local/shadow-d1'));
    try {
      const store = new ShadowStore(db); const run = await store.latest('github');
      if (!run?.completed_at) throw new Error('COMPLETE_PUBLIC_SYNC_REQUIRED');
      const records = await store.entries(run.id);
      const packet = await buildPacket(records, ontology, { runId: run.id, completedAt: run.completed_at, populationCount: records.length,
        populationFingerprint: await hash(records.map(r => r.repository.id).sort((a, b) => a - b)) });
      const { items, ...manifest } = packet;
      const text = JSON.stringify(manifest, null, 2).slice(0, -2) + ',\n  "items": [\n' + items.map(item => '    ' + JSON.stringify(item)).join(',\n') + '\n  ]\n}\n';
      await writeFile('evaluation/v0.1.0/packet.json', text, { flag: 'wx' });
      await writeFile('evaluation/v0.1.0/labels.json', JSON.stringify({ schemaVersion: 1, datasetId: packet.datasetId, ontologyHash: packet.ontologyHash, annotations: [], adjudications: [] }, null, 2) + '\n', { flag: 'wx' });
      await writeFile('evaluation/v0.1.0/annotation-template.json', JSON.stringify({ repositoryId: items[0]!.repositoryId, annotator: null, origin: 'human', humanAttested: false, reviewedAt: null, judgments: blankJudgments() }, null, 2) + '\n', { flag: 'wx' });
      console.log(JSON.stringify({ status: 'prepared_unlabeled', datasetId: packet.datasetId, examples: 150, development: 100, heldOut: 50, secondReview: 30, providerCalls: 0 }));
    } finally { await runtime.dispose(); }
  } else {
    const packet = await validatePacket(await json('evaluation/v0.1.0/packet.json'), ontology);
    const labels = await json(process.argv[3] ?? 'evaluation/v0.1.0/labels.json');
    if (command === 'status') {
      const result = await validateLabels(labels, packet, ontology);
      console.log(JSON.stringify({ datasetId: packet.datasetId, ready: result.gold.length, pending: result.pending.length,
        disagreements: result.disagreements.length, reviewedPairs: result.reviewedPairs, humanEvaluation: result.pending.length ? 'pending' : 'labels_ready', providerCalls: 0 }, null, 2));
    } else if (command === 'score' && process.argv[4]) {
      const predictions = await json(process.argv[4]);
      console.log(JSON.stringify(await evaluate(packet, labels, predictions, ontology, process.argv.includes('--allow-held-out')), null, 2));
    } else throw new Error('USE_PREPARE_STATUS_OR_SCORE');
  }
} catch (error) {
  const code = error instanceof Error && /^[A-Z_]{1,70}$/.test(error.message) ? error.message : 'INVALID_EVALUATION_INPUT';
  console.error(code); process.exitCode = 1;
}
