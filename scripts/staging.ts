import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { prepareStagingBundle, readPrivateInput } from './staging-bundle.ts';

try {
  if (process.argv.length !== 2) throw new Error('UNEXPECTED_ARGUMENTS');
  const root = resolve(import.meta.dirname, '..');
  const input = await readPrivateInput(resolve(root, '.local/staging-input.json'));
  if (execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: root, encoding: 'utf8' }).trim()) {
    console.error('STAGING_REQUIRES_CLEAN_COMMIT: commit reviewed source before preparing a release bundle.');
    process.exitCode = 1;
  } else {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    console.log(JSON.stringify(await prepareStagingBundle(root, input, commit)));
  }
} catch {
  console.error('STAGING_PREPARATION_FAILED: see docs/migration/STAGING.md; check private input, permissions and unused output directory. No hosted operation was attempted.');
  process.exitCode = 1;
}
