# Private admin staging preparation

Status: **offline preparation implemented; no hosted resource or login URL activated**. The admin implementation from merged PR #10 remains unchanged. The live Cloudflare account and authentication setup must be verified before deployment.

## Implemented contract

`npm run staging:prepare` validates `.local/staging-input.json` and produces a self-contained bundle at `.local/admin-staging/`. It requires a clean Git checkout, records its commit, bundles the admin Worker and copies ordered migrations with checksums. It makes no Cloudflare API call, creates no hosted resource, copies no local database and records no human decision. Existing output is never overwritten.

The generated Wrangler configuration fixes these properties:

- Worker `rainmana-admin-staging`, `workers_dev: false`, `preview_urls: false`, no routes. Uploading this configuration does not enable a login URL.
- Exactly two D1 bindings: `SOURCE_DB` named `rainmana-staging-source` and `ELIGIBILITY_DB` named `rainmana-staging-eligibility`, with different non-nil UUIDs. No publication, search, provider, assets, service, queue or scheduled-trigger bindings.
- Source migrations contain `shadow/0001_catalog.sql`. Eligibility migrations contain `eligibility/0001_eligibility.sql` followed by `admin/0001_reviews.sql`, copied as `0002_reviews.sql` to avoid the filename collision. These are for **new empty databases**, not an upgrade procedure for existing hosted databases.
- Workers observability, Logpush and source-map uploads are disabled. Account-wide Access audit logging, external destinations and database retention need separate inspection.
- Compatibility date `2026-07-30`, matching the existing admin runtime tests and the generated-bundle integration test. A date newer than the locked runtime supports is deliberately not selected.

Validation checks structure and authentication settings. It cannot prove resource ownership, actual names, separation from production or Access policy correctness: a caller could supply a production UUID. Inspect the live account before any remote command. The manifest explicitly records `liveConfigurationVerified: false`.

## Private input and output

After verifying the account, staging resources and Access identities, save this shape in `.local/staging-input.json`, owned by the executing user with mode `0600`. Replace every placeholder; this example is intentionally invalid. No token belongs in the file. Keep real identity/configuration values out of public PRs and model inputs.

```json
{
  "schemaVersion": 1,
  "accountId": "<32-character account ID>",
  "workersSubdomain": "<account subdomain label, without .workers.dev>",
  "sourceDatabaseId": "<isolated source D1 UUID>",
  "eligibilityDatabaseId": "<isolated eligibility D1 UUID>",
  "access": {
    "issuer": "https://<actual-team>.cloudflareaccess.com",
    "audience": "<64-character application AUD tag>",
    "humans": [{ "subject": "<verified Access user ID>", "email": "<verified human email>" }]
  }
}
```

The subject must come from authenticated Access identity records, not an unverified decoded JWT or request header. Cloudflare documents `sub` as the user's ID, unique to their email per account; deleting/recreating the Access user changes it. Complete human Access login and second-factor enrollment before configuring the allowlist; reverify the subject after enrollment. Never insert a fixture identity or relax the Worker verifier to bypass enrollment.

```sh
npm run staging:prepare
cd .local/admin-staging
sha256sum -c SHA256SUMS
```

The command prints only status, a fixed output path and counts. Input is bounded to 16 KiB and rejects symlinks, hard links and group/world permissions. Output directories use `0700` and files use `0600`; the `.local` parent cannot be a symlink or writable by another user. **Run this command on a Linux/POSIX filesystem, not directly on Windows or a WSL `/mnt/c` mount:** Windows does not provide these Unix permission guarantees. A clean checkout on WSL's Linux filesystem is suitable; keep the private input and generated bundle there. Output is ignored by Git. Wrangler can print binding values, including identities: keep its raw output private, outside public CI/logs. Checksums detect accidental changes; they are not signatures or deployment authorization. Keep prior reviewed bundles privately and regenerate after configuration changes.

## Live setup and handoff

Read AGENTS.md, [ADMIN.md](ADMIN.md), [BUDGET.md](BUDGET.md), [ACCEPTANCE.md](ACCEPTANCE.md) and ADR 001 first. Discover and use the connected Cloudflare plugin. Credentials and ignored files do not automatically transfer between contexts. Do not use Wrangler's temporary anonymous account.

1. Inspect the account, plan/usage, Workers subdomain, Zero Trust team and identity provider. Establish jurisdiction requirements, a private backup destination and retention. Review the concrete account/resource/cost proposal with the maintainer under BUDGET.md before provisioning; do not upgrade plans or change account-wide protections for unrelated applications.
2. Prepare a dedicated hostname-based Access application for the entire staging hostname `rainmana-admin-staging.<account-subdomain>.workers.dev`, with no path restriction. This can be created before the Worker and supplies the actual AUD tag required by the bundle. Require only explicit maintainer emails and the existing one-time PIN login method **plus Access independent MFA** with a WebAuthn biometric or security-key authenticator. The maintainer chose this Access-managed second factor after reviewing the existing email-PIN setup; an iCloud-synced passkey is preferred but must be enrolled and proven in a real Access challenge. Enable the needed independent MFA methods at the organization level with the global-by-default MFA requirement off, then require MFA on this application/policy with application, policy and MFA sessions of at most one hour. Inspect all attached/reusable policies; exclude bypass, everyone, service-auth and alternate permissive rules. Disable Cloudflare One Client authentication for this app if it could grant a longer alternate session. Configure secure HttpOnly cookies and review SameSite behavior. Inspect private Access audit retention separately from disabled Worker telemetry. [Cloudflare's independent MFA documentation](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/independent-mfa/) explains the organization prerequisite and application/policy overrides.
3. Resolve verified human subject/email pairs and application issuer/audience. Once the concrete setup is authorized, create the two isolated empty D1 databases with the approved jurisdiction. Verify exact account, names, UUIDs and jurisdiction. Inspect any pre-existing Worker for routes/bindings. Generate the bundle from a reviewed clean commit and verify its hashes.
4. Once authorized, apply the generated source and eligibility migrations with `wrangler d1 migrations apply SOURCE_DB --remote` and `ELIGIBILITY_DB`, then upload using `wrangler deploy`, each with `--config .local/admin-staging/wrangler.json`. These are remote mutations; preparation and deploy `--dry-run` are not. Inspect live migrations, bindings, disabled ingress/previews and logging. Do not upload existing `.local` source/review data yet.
5. After verifying live Access protection, make the separately reviewed ingress change to enable that single `workers.dev` hostname. Keep previews and production/custom routes disabled. The initial bundle disables ingress again on redeploy; retain the exact activated configuration and hash separately. Test logged-out/unauthorized access, service credentials, forged assertions, wrong origin, and real maintainer MFA login. An authorized login should reach an empty queue. Do not capture cookies, assertions or identities in public evidence.
6. Record counts-only hosted evidence, version/hash and recovery results. Rehearse withdrawing ingress and restoring prior code/configuration while preserving the audit database. Only then plan a reviewed private data transfer and a fresh eligibility check. The two historical unavailable cases remain held. Decisions remain `recorded_only`; successful login does not release holds, apply exclusions or publish a catalog.

The public discovery app, real publication, seven-day parallel sync, quality evaluation and production cutover remain separate milestones. A new context may not have local databases or private review packets; do not invent them. No merges, production writer changes, DNS/cutover or paid-provider activation are implied by staging preparation.

## Verification and references

`tests/staging.test.ts` covers invalid/overprivileged input, private file permissions/symlinks, migration ordering, checksum integrity, refusal to overwrite, generated Worker execution with actual local D1 and signed fictional identities, and installed Wrangler `deploy --dry-run`. These tests run under `npm run verify`. No live MFA, deployed CPU measurement or hosted recovery is claimed.

Local verification on this slice: `npm run verify` passed all 187 tests in 16 files, TypeScript checks, Worker builds, ontology/snapshot validation and Astro check/build. The six new staging tests passed, including the dry-run. Nine Python preservation tests and reproduction of all four pinned baseline artifacts passed; the seven production files match this branch's newer master base. `npm audit --audit-level=high` reported zero vulnerabilities. Running `staging:prepare` without the private account input correctly refused to prepare an actual bundle. Exact-head CI and independent Codex review are recorded on the PR; consult their live status before deploying.

Official references checked December 6, 2026: [Workers Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/), [workers.dev routing](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/), [independent MFA](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/independent-mfa/), [application tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/), [Access users API](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/users/methods/list/).
