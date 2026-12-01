import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { canonicalJson } from '../packages/catalog/src/model.ts';
import { ontologySchema, validateOntology } from '../packages/ontology/src/ontology.ts';
import { packetSchema, validatePacket } from '../packages/evaluation/src/packet.ts';
import { labelsSchema } from '../packages/evaluation/src/labels.ts';
import { predictionsSchema } from '../packages/evaluation/src/metrics.ts';

const schemas = {
  'ontology/ontology.schema.json': ontologySchema,
  'evaluation/packet.schema.json': packetSchema,
  'evaluation/labels.schema.json': labelsSchema,
  'evaluation/predictions.schema.json': predictionsSchema,
};
const command = process.argv[2];
if (!['check', 'schemas'].includes(command ?? '')) throw new Error('USE_CHECK_OR_SCHEMAS');
const ontology = validateOntology(JSON.parse(await readFile('ontology/v0.1.0/ontology.json', 'utf8')));
for (const [path, schema] of Object.entries(schemas)) {
  const generated = z.toJSONSchema(schema);
  if (command === 'schemas') await writeFile(path, JSON.stringify(generated, null, 2) + '\n');
  else if (canonicalJson(JSON.parse(await readFile(path, 'utf8'))) !== canonicalJson(generated)) throw new Error('GENERATED_SCHEMA_OUT_OF_DATE');
}
if (command === 'check') await validatePacket(JSON.parse(await readFile('evaluation/v0.1.0/packet.json', 'utf8')), ontology);
console.log(JSON.stringify({ command, ontologyVersion: ontology.version, categories: ontology.categories.length, schemas: Object.keys(schemas).length, status: 'valid', humanEvaluation: 'pending' }));
