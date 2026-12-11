import { z } from 'zod';
import { configSchema } from '../../admin/src/auth.ts';

const databaseId = z.uuid().refine(value => value !== '00000000-0000-0000-0000-000000000000');
const inputSchema = z.strictObject({
  schemaVersion: z.literal(1),
  accountId: z.string().regex(/^[a-f0-9]{32}$/).refine(value => !/^0+$/.test(value)),
  workersSubdomain: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/),
  sourceDatabaseId: databaseId,
  eligibilityDatabaseId: databaseId,
  access: configSchema.omit({ origin: true }),
}).superRefine((input, context) => {
  if (input.sourceDatabaseId.toLowerCase() === input.eligibilityDatabaseId.toLowerCase()) {
    context.addIssue({ code: 'custom', message: 'Databases must be separate' });
  }
  const humans = input.access.humans;
  if (new Set(humans.map(human => human.subject)).size !== humans.length ||
      new Set(humans.map(human => human.email.toLowerCase())).size !== humans.length) {
    context.addIssue({ code: 'custom', message: 'Human identities must be unique' });
  }
});

/** Offline structural validation only: resource ownership and Access policy need live inspection. */
export function adminStagingConfig(value: unknown) {
  const input = inputSchema.parse(value);
  const name = 'rainmana-admin-staging';
  return {
    name,
    account_id: input.accountId,
    main: './admin.js',
    compatibility_date: '2026-07-30',
    no_bundle: true,
    find_additional_modules: false,
    workers_dev: false,
    preview_urls: false,
    routes: [],
    logpush: false,
    upload_source_maps: false,
    observability: { enabled: false },
    vars: {
      ADMIN_ORIGIN: `https://${name}.${input.workersSubdomain}.workers.dev`,
      ACCESS_ISSUER: input.access.issuer,
      ACCESS_AUDIENCE: input.access.audience,
      ADMIN_IDENTITIES: JSON.stringify(input.access.humans),
    },
    d1_databases: [
      { binding: 'SOURCE_DB', database_name: 'rainmana-staging-source', database_id: input.sourceDatabaseId,
        migrations_dir: './migrations/source' },
      { binding: 'ELIGIBILITY_DB', database_name: 'rainmana-staging-eligibility', database_id: input.eligibilityDatabaseId,
        migrations_dir: './migrations/eligibility' },
    ],
  };
}
