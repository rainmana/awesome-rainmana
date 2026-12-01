import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localDatabase } from './local-d1.ts';
import { ShadowStore } from '../packages/catalog/src/store.ts';
import { importLegacy, loadLegacyImport } from '../packages/catalog/src/legacy.ts';
import { synchronize } from '../workers/ingest/src/sync.ts';

const command = process.argv[2];
if (!['import', 'sync', 'status'].includes(command ?? '')) {
  console.error('Use import, sync or status. These commands write only the local shadow database.');
  process.exitCode = 1;
} else {
  const { runtime, db } = await localDatabase(resolve('.local/shadow-d1'));
  try {
    const store = new ShadowStore(db);
    const token = process.env.GITHUB_READ_TOKEN ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
    let result: unknown;
    if (command === 'import') result = await importLegacy(store, await loadLegacyImport(process.cwd()));
    else if (command === 'sync') {
      if (!(await store.latest('legacy'))) throw new Error('IMPORT_BASELINE_FIRST');
      result = await synchronize(store, { owner: 'rainmana', userId: 66031080, ...(token ? { token } : {}) });
      if (typeof result === 'object' && result !== null && 'ok' in result && !result.ok) process.exitCode = 1;
    } else result = await store.summary();
    const output = { executedAt: new Date().toISOString(), command, mode: 'local_shadow', result };
    await mkdir('.artifacts', { recursive: true });
    await writeFile(`.artifacts/${command}-latest.json`, JSON.stringify(output, null, 2) + '\n');
    console.log(JSON.stringify(output, null, 2));
  } catch {
    console.error('SHADOW_COMMAND_FAILED: no publication was attempted; inspect the local run status.');
    process.exitCode = 1;
  } finally { await runtime.dispose(); }
}
