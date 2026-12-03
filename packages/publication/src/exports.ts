import { z } from 'zod';
import { canonicalJson } from '../../catalog/src/model.ts';
import { sha256 } from '../../ontology/src/ontology.ts';
import { CATALOG_URL, validateSnapshot } from './snapshot.ts';
import type { PublicRepository, Snapshot } from './snapshot.ts';

export const EXPORT_PATHS = ['catalog.v1.json', 'catalog.v1.ndjson', 'README.md', 'topics.md', 'REPO_CATEGORIES.md', 'stats.json', 'feed.json', 'rss.xml', 'atom.xml'] as const;
export type ExportPath = typeof EXPORT_PATHS[number];
export const artifactSchema = z.strictObject({ path: z.enum(EXPORT_PATHS), bytes: z.number().int().nonnegative().max(32 * 1024 * 1024), sha256 });
export const manifestSchema = z.strictObject({ schemaVersion: z.literal(1), snapshotId: sha256, files: z.array(artifactSchema).length(EXPORT_PATHS.length) });
export type ExportManifest = z.infer<typeof manifestSchema>;
export type Bundle = { snapshot: Snapshot; files: Record<ExportPath, string>; manifest: ExportManifest };
export async function bytesHash(text: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
// Remove XML-forbidden controls and lone surrogates; source text is never markup or instructions.
const plain = (value: string) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(value)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffe\uffff]/g, '');
export const xml = (value: string) => plain(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
// RSS description is an HTML payload inside XML, unlike Atom's explicit type="text".
const rssText = (value: string) => xml(plain(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'));
export const markdown = (value: string) => plain(value).replace(/[\r\n\t]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\\`*_{}\[\]()#+.!|~-]/g, '\\$&');
function writer() {
  let size = 0; const pieces: string[] = [];
  return { add(text: string) { size += new TextEncoder().encode(text).byteLength; if (size > 32 * 1024 * 1024) throw new Error('EXPORT_SIZE_LIMIT'); pieces.push(text); }, text: () => pieces.join('') };
}
const entry = (r: PublicRepository) => `- [${markdown(r.fullName)}](${r.url})${r.description.text ? ` — ${markdown(r.description.text)}` : ''}\n`;
function introduction(snapshot: Snapshot, title: string): string {
  return `# ${title}\n\nSnapshot: \`${snapshot.snapshotId}\`. Public capture: ${snapshot.source.completedAt}.\n\n${snapshot.statistics.total} discovered repositories. Descriptions are upstream text; a star is discovery, not a personal recommendation.\n\nCatalog by [rainmana](${CATALOG_URL}); discovery tooling: [starred](https://github.com/maguowei/starred). Catalog: CC0-1.0; upstream licenses remain separate.\n\n`;
}
async function groupedMarkdown(snapshot: Snapshot, kind: 'languages' | 'topics') {
  const out = writer(); out.add(introduction(snapshot, kind === 'languages' ? 'Awesome Rainmana — languages' : 'Awesome Rainmana — source topics'));
  const group = new Map<string, PublicRepository[]>();
  for (const r of snapshot.repositories) for (const label of kind === 'languages' ? [r.language ?? 'Others'] : r.topics.length ? r.topics : ['Others']) {
    const members = group.get(label) ?? []; members.push(r); group.set(label, members);
  }
  const anchors = new Set<string>(); const sections = await Promise.all(snapshot.sections[kind].map(async label => {
    const anchor = `${kind}-${(await bytesHash(label)).slice(0, 16)}`;
    if (anchors.has(anchor)) throw new Error('SECTION_ANCHOR_COLLISION'); anchors.add(anchor); return { label, anchor };
  }));
  out.add('## Contents\n\n'); for (const s of sections) out.add(`- [${markdown(s.label)}](#${s.anchor})\n`);
  for (const s of sections) {
    out.add(`\n<a id="${s.anchor}"></a>\n\n## ${markdown(s.label)}\n\n`);
    const members = group.get(s.label) ?? []; for (const r of members) out.add(entry(r));
    if (!members.length) out.add('No currently eligible repositories in this retained section.\n');
  }
  return out.text();
}
export async function renderBundle(value: unknown, now = new Date()): Promise<Bundle> {
  const snapshot = await validateSnapshot(value, now); const files = {} as Record<ExportPath, string>;
  files['catalog.v1.json'] = canonicalJson(snapshot) + '\n';
  const lines = writer(); for (const repository of snapshot.repositories) lines.add(canonicalJson({ schemaVersion: 1, snapshotId: snapshot.snapshotId, repository }) + '\n');
  files['catalog.v1.ndjson'] = lines.text();
  files['README.md'] = await groupedMarkdown(snapshot, 'languages'); files['topics.md'] = await groupedMarkdown(snapshot, 'topics');
  const categories = writer(); categories.add(introduction(snapshot, 'Repository Categories'));
  categories.add(`Ontology ${snapshot.ontology.version} is a draft. No evaluated machine assignments or human classifications are published in this snapshot.\n\n## Unclassified discoveries\n\n`);
  for (const r of snapshot.repositories) categories.add(entry(r)); files['REPO_CATEGORIES.md'] = categories.text();
  files['stats.json'] = canonicalJson({ schemaVersion: 1, snapshotId: snapshot.snapshotId, source: snapshot.source, statistics: snapshot.statistics }) + '\n';
  const recent = snapshot.repositories.filter(r => r.discovery.starredAt !== null).sort((a, b) => Date.parse(b.discovery.starredAt!) - Date.parse(a.discovery.starredAt!) || a.id - b.id).slice(0, 50);
  const title = 'Awesome Rainmana — recent discoveries'; const description = 'GitHub stars are discoveries, not personal recommendations. Descriptions are upstream text.';
  files['feed.json'] = canonicalJson({ version: 'https://jsonfeed.org/version/1.1', title, home_page_url: CATALOG_URL, description,
    _rainmana: { snapshot_id: snapshot.snapshotId, source_completed_at: snapshot.source.completedAt },
    items: recent.map(r => ({ id: `urn:github:repository:${r.id}`, url: r.url, title: r.fullName, content_text: r.description.text ?? '', date_published: r.discovery.starredAt })) }) + '\n';
  const rss = writer(); rss.add(`<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>${xml(title)}</title><link>${CATALOG_URL}</link><description>${xml(description)} Snapshot: ${snapshot.snapshotId}</description><lastBuildDate>${new Date(snapshot.source.completedAt).toUTCString()}</lastBuildDate>`);
  const atom = writer(); atom.add(`<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom"><id>urn:rainmana:snapshot:${snapshot.snapshotId}</id><title>${xml(title)}</title><updated>${snapshot.source.completedAt}</updated><author><name>rainmana</name><uri>${CATALOG_URL}</uri></author><link href="${CATALOG_URL}"/>`);
  for (const r of recent) {
    const id = `urn:github:repository:${r.id}`; const published = new Date(r.discovery.starredAt!).toISOString();
    rss.add(`<item><guid isPermaLink="false">${id}</guid><title>${xml(r.fullName)}</title><link>${xml(r.url)}</link><description>${rssText(r.description.text ?? '')}</description><pubDate>${new Date(published).toUTCString()}</pubDate></item>`);
    atom.add(`<entry><id>${id}</id><title>${xml(r.fullName)}</title><link href="${xml(r.url)}"/><published>${published}</published><updated>${published}</updated><summary type="text">${xml(r.description.text ?? '')}</summary></entry>`);
  }
  rss.add('</channel></rss>\n'); atom.add('</feed>\n'); files['rss.xml'] = rss.text(); files['atom.xml'] = atom.text();
  let bytes = 0; const entries = [];
  for (const path of EXPORT_PATHS) {
    const size = new TextEncoder().encode(files[path]).byteLength; bytes += size;
    if (size > 32 * 1024 * 1024 || bytes > 64 * 1024 * 1024) throw new Error('EXPORT_SIZE_LIMIT');
    entries.push({ path, bytes: size, sha256: await bytesHash(files[path]) });
  }
  return { snapshot, files, manifest: manifestSchema.parse({ schemaVersion: 1, snapshotId: snapshot.snapshotId, files: entries }) };
}
