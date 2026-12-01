import type { D1Database, MessageBatch } from '@cloudflare/workers-types';
import { z } from 'zod';
import { sha256 } from '../../../packages/ontology/src/ontology.ts';
import { DisabledDescriber } from '../../../packages/enrichment/src/contracts.ts';
import { processDescription } from '../../../packages/enrichment/src/process.ts';
import { EnrichmentStore } from '../../../packages/enrichment/src/store.ts';

const messageSchema = z.strictObject({ jobKey: sha256 });
export interface Environment { ENRICHMENT_DB: D1Database }
export default {
  fetch(): Response { return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } }); },
  async queue(batch: MessageBatch<unknown>, env: Environment): Promise<void> {
    // No enable switch, credentials, producer, resource IDs or deployment configuration ship in this slice.
    // Durable staged jobs remain queued; disabled messages are acknowledged without invoking a provider.
    const store = new EnrichmentStore(env.ENRICHMENT_DB); const provider = new DisabledDescriber();
    for (const message of batch.messages) {
      const parsed = messageSchema.safeParse(message.body);
      if (!parsed.success) { message.ack(); continue; }
      await processDescription(store, parsed.data.jobKey, provider);
      message.ack();
    }
  },
};
