import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalJson } from '../../catalog/src/model.ts';
import { sha256 } from '../../ontology/src/ontology.ts';
import { bytesHash, EXPORT_PATHS, manifestSchema } from './exports.ts';
import type { Bundle, ExportManifest } from './exports.ts';

/** Node-only local artifact verification; never a GitHub writer or publication permission. */
export async function verifyDirectory(directory: string, expected: ExportManifest): Promise<void> {
  const actual = manifestSchema.parse(JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')));
  if (canonicalJson(actual) !== canonicalJson(expected)
    || canonicalJson((await readdir(directory)).sort()) !== canonicalJson([...EXPORT_PATHS, 'manifest.json'].sort())) throw new Error('ARTIFACT_FILE_SET_MISMATCH');
  for (const file of actual.files) {
    const bytes = await readFile(join(directory, file.path));
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (bytes.byteLength !== file.bytes || await bytesHash(text) !== file.sha256) throw new Error('ARTIFACT_BYTES_MISMATCH');
  }
}
export async function writeDirectory(root: string, bundle: Bundle): Promise<string> {
  const key = sha256.parse(bundle.snapshot.snapshotId); const manifest = manifestSchema.parse(bundle.manifest);
  if (manifest.snapshotId !== key || canonicalJson(Object.keys(bundle.files).sort()) !== canonicalJson([...EXPORT_PATHS].sort())
    || canonicalJson(manifest.files.map(f => f.path)) !== canonicalJson([...EXPORT_PATHS])) throw new Error('ARTIFACT_FILE_SET_MISMATCH');
  await mkdir(root, { recursive: true, mode: 0o700 }); const destination = join(root, key);
  let exists = false;
  try { await lstat(destination); exists = true; }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
  if (exists) { await verifyDirectory(destination, manifest); return destination; }
  const temporary = await mkdtemp(join(root, '.candidate-'));
  try {
    for (const path of EXPORT_PATHS) await writeFile(join(temporary, path), bundle.files[path], { flag: 'wx', mode: 0o600 });
    await writeFile(join(temporary, 'manifest.json'), canonicalJson(manifest) + '\n', { flag: 'wx', mode: 0o600 });
    await verifyDirectory(temporary, manifest); await rename(temporary, destination);
    return destination;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
