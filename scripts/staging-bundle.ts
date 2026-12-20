import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { adminStagingConfig } from '../packages/staging/src/config.ts';

export const migrationFiles = [
  ['migrations/shadow/0001_catalog.sql', 'migrations/source/0001_catalog.sql'],
  ['migrations/eligibility/0001_eligibility.sql', 'migrations/eligibility/0001_eligibility.sql'],
  ['migrations/admin/0001_reviews.sql', 'migrations/eligibility/0002_reviews.sql'],
] as const;

export async function readPrivateInput(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077) !== 0 || info.size > 16384 ||
        info.uid !== process.getuid?.()) throw new Error('INVALID_PRIVATE_INPUT');
    // Bound the read even if the file grows after stat().
    const bytes = Buffer.alloc(16385);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 16384) throw new Error('INVALID_PRIVATE_INPUT');
    return JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')) as unknown;
  } finally { await file.close(); }
}

/** Refuse symlinks and existing output; write nothing outside the repository's ignored .local directory. */
export async function prepareStagingBundle(root: string, value: unknown, commit: string) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('INVALID_COMMIT');
  const config = adminStagingConfig(value);
  const local = join(root, '.local');
  await mkdir(local, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const localInfo = await lstat(local);
  if (!localInfo.isDirectory() || localInfo.isSymbolicLink() || localInfo.uid !== process.getuid?.() ||
      (localInfo.mode & 0o022) !== 0) throw new Error('INVALID_LOCAL_DIRECTORY');

  const result = await build({ absWorkingDir: root, entryPoints: ['workers/admin/src/index.ts'], bundle: true,
    format: 'esm', platform: 'browser', target: 'es2022', write: false, sourcemap: false, logLevel: 'silent' });
  const files: Record<string, string> = {
    'admin.js': result.outputFiles[0]!.text,
    'wrangler.json': JSON.stringify(config, null, 2) + '\n',
  };
  for (const [source, destination] of migrationFiles) files[destination] = await readFile(join(root, source), 'utf8');
  const checksums = Object.fromEntries(Object.entries(files).map(([path, contents]) =>
    [path, createHash('sha256').update(contents).digest('hex')]));
  files['manifest.json'] = JSON.stringify({ schemaVersion: 1, codeCommit: commit, files: checksums,
    ingress: 'disabled', liveConfigurationVerified: false, dataIncluded: false }, null, 2) + '\n';
  files['SHA256SUMS'] = Object.entries(files).map(([path, contents]) =>
    `${createHash('sha256').update(contents).digest('hex')}  ${path}\n`).join('');

  const output = join(local, 'admin-staging');
  await mkdir(output, { mode: 0o700 }); // Exclusive: never overwrite a previous bundle or follow its symlink.
  try {
    await mkdir(join(output, 'migrations'), { mode: 0o700 });
    for (const directory of ['source', 'eligibility']) await mkdir(join(output, 'migrations', directory), { mode: 0o700 });
    for (const [path, contents] of Object.entries(files)) await writeFile(join(output, path), contents, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
  return { mode: 'offline_admin_staging', output: '.local/admin-staging', databases: 2,
    migrations: migrationFiles.length, ingress: 'disabled', liveConfigurationVerified: false, hostedWrites: 0 };
}
