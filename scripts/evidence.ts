import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localDatabase } from './local-d1.ts';
import { localEnrichment } from './local-enrichment.ts';
import { ShadowStore } from '../packages/catalog/src/store.ts';
import { hash } from '../packages/catalog/src/model.ts';
import { validatePacket } from '../packages/evaluation/src/packet.ts';
import { validateOntology } from '../packages/ontology/src/ontology.ts';
import { captureReadme } from '../packages/providers/src/readme.ts';
import { EnrichmentStore } from '../packages/enrichment/src/store.ts';

async function localWrite(path: string, value: unknown) {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 }); await rename(temporary, path);
}
async function main() {
  const command = process.argv[2];
  if (command !== 'pilot' && command !== 'status') throw new Error('USE_PILOT_OR_STATUS');
  const limit = Number(process.argv[3] ?? 10);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('BACKFILL_LIMIT');
  const local = await localEnrichment(resolve('.local/enrichment-d1'));
  try {
    const enrichment = new EnrichmentStore(local.db); await enrichment.initialize();
    if (command === 'status') { console.log(JSON.stringify(await enrichment.summary(), null, 2)); return; }
    const ontology = validateOntology(JSON.parse(await readFile('ontology/v0.1.0/ontology.json', 'utf8')));
    const packet = await validatePacket(JSON.parse(await readFile('evaluation/v0.1.0/packet.json', 'utf8')), ontology);
    const shadow = await localDatabase(resolve('.local/shadow-d1'));
    try {
      const source = new ShadowStore(shadow.db); const run = await source.latest('github');
      if (!run?.completed_at) throw new Error('COMPLETE_PUBLIC_SYNC_REQUIRED');
      const eligible = new Map((await source.entries(run.id)).map(r => [r.repository.id, r]));
      const selected = packet.items.filter(item => item.split === 'development' && eligible.has(item.repositoryId)).slice(0, limit);
      if (selected.length !== limit) throw new Error('INSUFFICIENT_ELIGIBLE_RECORDS');
      const directory = resolve('.local/readme-evidence'); await mkdir(directory, { recursive: true, mode: 0o700 });
      const failures: Record<string, number> = {}; const receipts = []; let requests = 0; let captured = 0; let missing = 0; let excerptBytes = 0;
      const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
      for (const item of selected) {
        const result = await captureReadme(eligible.get(item.repositoryId), { ...(token ? { token } : {}), onRestriction: async (id, observedAt) => {
          await enrichment.restrict(id);
          await source.restrict([{ id, reason: 'not_public' }], observedAt);
          await rm(resolve(directory, `${id}.json`), { force: true });
        } });
        requests += result.ok ? result.receipt.requests : result.requests;
        if (!result.ok) { failures[result.code] = (failures[result.code] ?? 0) + 1; continue; }
        await enrichment.stage(result.evidence, { provider: 'disabled', model: 'none', promptVersion: 'description-evidence-v1' });
        await localWrite(resolve(directory, `${item.repositoryId}.json`), { evidence: result.evidence, receipt: result.receipt });
        if (result.receipt.status === 'captured') captured++; else missing++;
        excerptBytes += result.receipt.excerptBytes;
        receipts.push({ ...result.receipt, inputHash: result.evidence.inputHash });
      }
      const receipt = { capturedAt: new Date().toISOString(), sourceRun: run.id, sourceCompletedAt: run.completed_at, datasetId: packet.datasetId,
        selected: selected.length, captured, missing, failures, requests, excerptBytes, receiptHash: await hash(receipts),
        providerCalls: 0, paidProviderEnabled: false, frozenPacketModified: false, enrichment: await enrichment.summary() };
      await localWrite(resolve(directory, 'receipt.json'), receipt); console.log(JSON.stringify(receipt, null, 2));
    } finally { await shadow.runtime.dispose(); }
  } finally { await local.runtime.dispose(); }
}
try { await main(); }
catch (error) {
  console.error(error instanceof Error && /^[A-Z_]{1,70}$/.test(error.message) ? error.message : 'EVIDENCE_COMMAND_FAILED'); process.exitCode = 1;
}
