import type { D1Database } from '@cloudflare/workers-types';
import { captureSchema } from './snapshot.ts';
import type { CaptureInput } from './snapshot.ts';

/** One D1 read transaction; restricted metadata is never loaded into the export builder. */
export async function readCapture(db: D1Database, baselineIds: number[]): Promise<CaptureInput> {
  const selected = "SELECT r.id FROM sync_runs r JOIN run_reconciliation c ON c.run_id=r.id WHERE r.kind='github' AND r.state='complete' AND r.source='rainmana' ORDER BY r.completed_at DESC,r.id DESC LIMIT 1";
  const [run, entries, observed, restrictions, history] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT id,state,completed_at,public_count,fingerprint FROM sync_runs WHERE id=(${selected})`),
    db.prepare(`SELECT record_json FROM eligible_shadow_entries WHERE run_id=(${selected}) ORDER BY github_id`),
    db.prepare(`SELECT github_id FROM run_entries WHERE run_id=(${selected}) ORDER BY github_id`),
    db.prepare('SELECT github_id FROM visibility_restrictions ORDER BY github_id'),
    db.prepare('SELECT github_id FROM discoveries ORDER BY github_id'),
  ]);
  const row = run?.results[0]; if (!row) throw new Error('COMPLETE_RECONCILED_CAPTURE_REQUIRED');
  return captureSchema.parse({ state: row.state, runId: row.id, completedAt: row.completed_at, publicCount: row.public_count, fingerprint: row.fingerprint,
    records: entries!.results.map(r => JSON.parse(r.record_json as string)), observedIds: observed!.results.map(r => r.github_id),
    restrictedIds: restrictions!.results.map(r => r.github_id), baselineIds, historicalIds: history!.results.map(r => r.github_id) });
}
