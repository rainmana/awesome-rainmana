import { afterEach, describe, expect, it } from 'vitest';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Miniflare } from 'miniflare';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { adminStagingConfig } from '../packages/staging/src/config.ts';
import { prepareStagingBundle, readPrivateInput } from '../scripts/staging-bundle.ts';

const run = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const input = {
  schemaVersion: 1, accountId: 'a'.repeat(32), workersSubdomain: 'fixture',
  sourceDatabaseId: '11111111-1111-4111-8111-111111111111',
  eligibilityDatabaseId: '22222222-2222-4222-8222-222222222222',
  access: { issuer: 'https://fixture.cloudflareaccess.com', audience: 'b'.repeat(64),
    humans: [{ subject: 'fixture-maintainer', email: 'maintainer@example.test' }] },
};
const temporary: string[] = [];
async function workspace() {
  const path = await mkdtemp(join(tmpdir(), 'rainmana-staging-test-'));
  temporary.push(path);
  for (const item of ['workers', 'packages', 'migrations', 'node_modules']) await symlink(join(root, item), join(path, item));
  return path;
}
afterEach(async () => { for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true }); });

describe('private admin staging preparation', () => {
  it('rejects missing identity, origin injection, shared databases and unexpected deployment capabilities', () => {
    const invalid = [
      {}, { ...input, routes: ['production.example/*'] }, { ...input, workers_dev: true },
      { ...input, workersSubdomain: 'fixture.workers.dev/admin' },
      { ...input, accountId: '0'.repeat(32) },
      { ...input, sourceDatabaseId: '00000000-0000-0000-0000-000000000000' },
      { ...input, eligibilityDatabaseId: input.sourceDatabaseId.toUpperCase() },
      { ...input, access: { ...input.access, humans: [] } },
      { ...input, access: { ...input.access, humans: [input.access.humans[0], input.access.humans[0]] } },
      { ...input, access: { ...input.access, issuer: 'https://fixture.cloudflareaccess.com.attacker.test' } },
      { ...input, access: { ...input.access, origin: 'https://production.example' } },
    ];
    for (const value of invalid) expect(() => adminStagingConfig(value)).toThrow();
  });

  it('accepts only bounded owner-private regular input, without following a symlink', async () => {
    const path = join(await workspace(), 'input.json');
    await writeFile(path, JSON.stringify(input), { mode: 0o600 });
    expect(await readPrivateInput(path)).toEqual(input);
    const link = path + '.link'; await symlink(path, link);
    await expect(readPrivateInput(link)).rejects.toThrow();
    await chmod(path, 0o644); await expect(readPrivateInput(path)).rejects.toThrow();
    await chmod(path, 0o600); await writeFile(path, ' '.repeat(16385));
    await expect(readPrivateInput(path)).rejects.toThrow();
    await expect(readPrivateInput(path + '.missing')).rejects.toThrow();
  });

  it('writes a private immutable bundle with ordered migrations, hashes and closed ingress', async () => {
    const path = await workspace();
    const report = await prepareStagingBundle(path, input, 'c'.repeat(40));
    expect(JSON.stringify(report)).not.toContain(input.access.humans[0]!.email);
    expect(report).toMatchObject({ hostedWrites: 0, liveConfigurationVerified: false, ingress: 'disabled' });
    const output = join(path, report.output);
    expect((await lstat(output)).mode & 0o777).toBe(0o700);
    const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
    for (const [name, digest] of Object.entries(manifest.files)) {
      expect((await lstat(join(output, name))).mode & 0o777).toBe(0o600);
      expect(createHash('sha256').update(await readFile(join(output, name))).digest('hex')).toBe(digest);
    }
    const config = JSON.parse(await readFile(join(output, 'wrangler.json'), 'utf8'));
    expect(config).toMatchObject({ workers_dev: false, preview_urls: false, routes: [], logpush: false,
      observability: { enabled: false }, no_bundle: true, find_additional_modules: false });
    expect(config.d1_databases.map((db: { binding: string }) => db.binding)).toEqual(['SOURCE_DB', 'ELIGIBILITY_DB']);
    expect(config).not.toHaveProperty('services'); expect(config).not.toHaveProperty('assets');
    expect(config).not.toHaveProperty('triggers'); expect(config).not.toHaveProperty('queues');
    expect(await readdir(join(output, 'migrations/eligibility'))).toEqual(['0001_eligibility.sql', '0002_reviews.sql']);
    expect(await readFile(join(output, 'migrations/eligibility/0002_reviews.sql'), 'utf8'))
      .toBe(await readFile(join(root, 'migrations/admin/0001_reviews.sql'), 'utf8'));
    await run('sha256sum', ['-c', 'SHA256SUMS'], { cwd: output });
    await expect(prepareStagingBundle(path, input, 'd'.repeat(40))).rejects.toThrow();
    expect(JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8')).codeCommit).toBe('c'.repeat(40));
  });

  it('refuses redirected or writable output parents and existing output symlinks', async () => {
    const path = await workspace(); const outside = await workspace();
    await symlink(outside, join(path, '.local'));
    await expect(prepareStagingBundle(path, input, 'c'.repeat(40))).rejects.toThrow('INVALID_LOCAL_DIRECTORY');
    await rm(join(path, '.local')); await mkdir(join(path, '.local'));
    await chmod(join(path, '.local'), 0o777);
    await expect(prepareStagingBundle(path, input, 'c'.repeat(40))).rejects.toThrow('INVALID_LOCAL_DIRECTORY');
    await chmod(join(path, '.local'), 0o700); await symlink(outside, join(path, '.local/admin-staging'));
    await expect(prepareStagingBundle(path, input, 'c'.repeat(40))).rejects.toThrow();
    expect(await readdir(outside)).not.toContain('wrangler.json');
  });

  it('starts the generated Worker and migrated isolated databases with signed fictional Access credentials', async () => {
    const path = await workspace(); await prepareStagingBundle(path, input, 'c'.repeat(40));
    const output = join(path, '.local/admin-staging'); const config = adminStagingConfig(input);
    const keys = await generateKeyPair('RS256', { extractable: true });
    const jwk = { ...await exportJWK(keys.publicKey), kid: 'staging-fixture', alg: 'RS256', use: 'sig' };
    const runtime = new Miniflare({ cf: false, modules: true, script: await readFile(join(output, config.main), 'utf8'),
      compatibilityDate: config.compatibility_date, bindings: config.vars,
      d1Databases: Object.fromEntries(config.d1_databases.map(db => [db.binding, db.database_id])),
      outboundService: async (request: { url: string }) => {
        if (request.url !== input.access.issuer + '/cdn-cgi/access/certs') throw new Error('UNEXPECTED_NETWORK');
        return Response.json({ keys: [jwk] });
      },
    });
    try {
      const origin = config.vars.ADMIN_ORIGIN;
      expect((await runtime.dispatchFetch(origin + '/admin/eligibility')).status).toBe(401);
      for (const binding of config.d1_databases) {
        const db = await runtime.getD1Database(binding.binding);
        for (const file of (await readdir(join(output, binding.migrations_dir))).sort()) {
          for (const sql of (await readFile(join(output, binding.migrations_dir, file), 'utf8')).split(';').filter(s => s.trim())) {
            await db.prepare(sql).run();
          }
        }
      }
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({ type: 'app', email: input.access.humans[0]!.email,
        sub: input.access.humans[0]!.subject, iss: input.access.issuer, aud: [input.access.audience],
        iat: now - 1, nbf: now - 1, exp: now + 600 }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).sign(keys.privateKey);
      const headers = { 'Cf-Access-Jwt-Assertion': token };
      const response = await runtime.dispatchFetch(origin + '/admin/eligibility', { headers });
      expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toContain('no-store');
      expect((await runtime.dispatchFetch('https://wrong.example.test/admin/eligibility', { headers })).status).toBe(403);
      const source = await runtime.getD1Database('SOURCE_DB'); const eligibility = await runtime.getD1Database('ELIGIBILITY_DB');
      expect(await source.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='admin_decision_events'").first('n')).toBe(0);
      expect(await eligibility.prepare('SELECT count(*) AS n FROM admin_decision_events').first('n')).toBe(0);
      expect(await eligibility.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='run_entries'").first('n')).toBe(0);
    } finally { await runtime.dispose(); }
  });

  it('passes the installed Wrangler deploy dry-run without credentials or hosted mutations', async () => {
    const path = await workspace(); await prepareStagingBundle(path, input, 'c'.repeat(40));
    const { stdout, stderr } = await run(process.execPath, [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'deploy',
      '--config', join(path, '.local/admin-staging/wrangler.json'), '--dry-run', '--outdir', join(path, 'dry-run')],
    { cwd: path, env: { ...process.env, XDG_CONFIG_HOME: join(path, 'config'), WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(path, 'wrangler.log') }, timeout: 20000 });
    expect(stdout).toContain('--dry-run: exiting now.');
    expect(stderr).not.toContain('[ERROR]');
    expect(await readFile(join(path, 'dry-run/admin.js'), 'utf8')).toContain('Cf-Access-Jwt-Assertion');
  });
});
