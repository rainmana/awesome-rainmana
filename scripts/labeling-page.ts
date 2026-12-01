import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { labelingPage } from '../packages/evaluation/src/labeling-page.ts';
const packet = JSON.parse(await readFile('evaluation/v0.1.0/packet.json', 'utf8'));
const ontology = JSON.parse(await readFile('ontology/v0.1.0/ontology.json', 'utf8'));
await mkdir('.artifacts', { recursive: true });
await writeFile('.artifacts/rainmana-labeling-v0.1.0.html', await labelingPage(packet, ontology));
console.log('Created .artifacts/rainmana-labeling-v0.1.0.html. No browser was opened and no labels were assigned.');
