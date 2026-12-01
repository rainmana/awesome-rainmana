import type { D1Database, ExecutionContext, ScheduledController } from '@cloudflare/workers-types';
import { ShadowStore } from '../../../packages/catalog/src/store.ts';
import { synchronize } from './sync.ts';

export interface Environment { MODE: string; SHADOW_DB: D1Database; GITHUB_READ_TOKEN?: string }

async function scheduledSync(env: Environment): Promise<void> {
  const store = new ShadowStore(env.SHADOW_DB);
  if (!(await store.latest('legacy'))) throw new Error('BASELINE_IMPORT_REQUIRED');
  const result = await synchronize(store, {
    owner: 'rainmana', userId: 66031080, ...(env.GITHUB_READ_TOKEN ? { token: env.GITHUB_READ_TOKEN } : {}),
  });
  if (!result.ok) throw new Error('SHADOW_SYNC_FAILED');
}

export default {
  fetch(): Response { return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } }); },
  scheduled(_controller: ScheduledController, env: Environment, context: ExecutionContext): void {
    if (env.MODE !== 'shadow') throw new Error('SHADOW_MODE_REQUIRED');
    // A future reviewed staging Cron may call this. No trigger, resource ID, route or deploy config ships here.
    context.waitUntil(scheduledSync(env));
  },
};
