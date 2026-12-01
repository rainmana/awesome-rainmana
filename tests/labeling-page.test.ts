import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { expect, it } from 'vitest';
import { hash } from '../packages/catalog/src/model.ts';
import { makeEvidence } from '../packages/classification/src/contracts.ts';
import { labelingPage } from '../packages/evaluation/src/labeling-page.ts';
import { ontology, syntheticPacket } from './classification-fixtures.ts';

it('keeps hostile source text inside escaped data and pins executable content with CSP hashes', async () => {
  const packet = await syntheticPacket(); const item = packet.items[0]!;
  const record = structuredClone(item.evidence.repository);
  record.repository.description = '</script><img src=x onerror=alert(1)> & hostile evidence';
  item.evidence = await makeEvidence(record);
  const { datasetId: _oldId, ...rest } = packet; packet.datasetId = await hash(rest);
  const html = await labelingPage(packet, ontology);
  expect(html).not.toContain('</script><img'); expect(html.match(/<script>/g)).toHaveLength(1);
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  const style = /<style>([\s\S]*)<\/style>/.exec(html)![1]!;
  expect(() => new Script(script)).not.toThrow();
  for (const body of [script, style]) expect(html).toContain('sha256-' + createHash('sha256').update(body).digest('base64'));
  expect(html).toContain("default-src 'none'");
  expect(script).not.toMatch(/\b(fetch|XMLHttpRequest|localStorage)\b/);
});
