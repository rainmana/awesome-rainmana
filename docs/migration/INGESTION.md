# Isolated ingestion and legacy import

This slice implements milestone 2 on a branch stacked above the additive verification PR. The maintainer authorized continuation after reviewing the audit. Production catalog files, schedules, credentials and infrastructure remain unchanged. No paid provider is called.

## Implementation contract

Implement a strict public-record schema and provider interface in `packages/catalog/` and `packages/providers/`, a normalized shadow D1 migration in `migrations/`, a scheduled-only Worker in `workers/ingest/`, and local import/synchronization commands in `scripts/`. The Worker has no HTTP ingestion/admin endpoint and no publisher, AI credential, GitHub write capability or production binding. There is no deploy configuration or production Cron Trigger in this slice.

Import all 3,781 catalog entries, six supporting references, original descriptions, language/topic associations and 12,683 link occurrences from the pinned baseline. Stable GitHub IDs are canonical; supporting links are not discoveries. Preserve the original Git blobs and resolve every inventory row. Imported public visibility is historical audit evidence, not a claim of current eligibility for publication.

GitHub synchronization follows bounded pagination, validates public visibility before persisting metadata, supports conditional requests scoped to source/credential/cache context, respects rate limits, retries transient failures, records complete/failed runs and retains historical identity. Each candidate run is separate from baseline/canonical data. Private or unverifiable observations of already-known IDs can record restricted revocations; new private repository identities are discarded. Raw upstream errors/content must not enter logs or public reports.

Reconciliation reports additions, metadata changes, semantic changes, aliases/renames and missing observations. Missing from a complete run does not prove deletion, privacy or unstarring. Even repeated absence remains a historical observation requiring later resolution; this slice never deletes or promotes a live publication. Content hashes exclude retrieval time; semantic hashes additionally exclude popularity/activity counters so metric-only changes do not request AI work.

Verification must cover complete real-baseline import into local D1, idempotency, partial import recovery, failed/empty/truncated/rate-limited/duplicate-page syncs, strict pagination origin/path checks, private-data canaries, 304/cache integrity, stale visibility, renames, input hashing and unchanged prior snapshots. Use real local workerd/D1 through Miniflare for persistence tests and build the production-shaped Worker bundle. Run a real **read-only** GitHub traversal separately; it is audit evidence, not a deployment or a seven-day parallel-sync qualification.

## Run locally

Use Node 24 and the committed lockfile:

```sh
npm ci --ignore-scripts
npm run verify
npm run import:legacy
npm run sync:shadow
npm run shadow:status
```

`import:legacy` verifies every audit checksum and original Git blob before importing. A complete import is idempotent. A failed import can be retried; a fresh active attempt cannot be taken over. Attempts older than 20 minutes can be restarted with a new fencing token, so late writes from the prior process are rejected.

Local D1 state lives in ignored `.local/shadow-d1/`. Count-only command reports go in ignored `.artifacts/`. Treat the database as restricted working data: it contains historical public metadata and restrictions on previously known identities, and is not a public export. Nothing in these commands writes to GitHub, Cloudflare accounts, DNS or production storage.

For authenticated reading, supply `GITHUB_READ_TOKEN` through the process environment. The local CLI also recognizes an already-provided `GITHUB_TOKEN` or `GH_TOKEN`; it never prints or writes the token. Use a least-privilege read credential when configuring staging. The Worker only accepts its separately named `GITHUB_READ_TOKEN` binding. Public unauthenticated reading is supported subject to GitHub's lower rate limits. `sync:shadow` uses Node's `--use-env-proxy` so managed-workspace proxy settings are honored. Do not put credentials in command arguments or committed files.

The Worker refuses scheduled work without `MODE=shadow` and a completed legacy import, and returns 404 for all HTTP paths. There is no deployed Cron Trigger or public/manual ingestion endpoint. One active traversal per source is enforced by a D1 unique index. The source is fixed to rainmana / user ID 66031080 in the application; adding discovery sources remains separately authorized work.

## Bounds and state

- At most 100 pages of 100 rows, three attempts/request, 20 seconds/request, ten minutes for the GitHub traversal, 2 MiB decoded response/page, and two seconds of inline rate-limit waiting. Requests are sequential. Longer rate limits record a retry time and fail the candidate for later retry.
- A request includes a pinned API version and the star-timestamp media type. Pagination must remain on the exact GitHub API host and the expected username/numeric-user path, with an exact next-page increment and unchanged sort parameters. Redirects are not followed.
- Conditional cache entries are integrity checked, expire after 24 hours, and are scoped to source, API version, request URL, credential fingerprint and known-identity set. Only validated public projections and restrictions on already-public identities are cached; raw private payloads are discarded.
- Complete runs retain immutable candidate records, page receipts, hashes and reconciliation reports. Completion, alias/discovery registration and the report are committed together. There is no publication pointer to move. Failed/abandoned runs remain inspectable and are excluded from candidate reads.
- Confirmed or unverified nonpublic visibility restricts known identities independently of overall run success. Restrictions are conservative and sticky; automatic unrestriction is intentionally absent. A later reviewed administration/publication process must explicitly revalidate eligibility before restoring a project.
- Reconciliation compares against the latest completed historical observation of every discovered ID, including restricted discoveries, not just the previous run's membership. This internal history is separate from candidate eligibility: a public return never clears a sticky restriction. Name reuse checks every retained alias and its stable IDs, including names vacated in earlier runs; an unchanged assignment is not reported again. It retains repeated missing observations and never labels absence as confirmed deletion/unstarring. Private restrictions are reported separately in aggregate status.
- Semantic hashes omit popularity, activity counters and retrieval timestamps. This provides stable future enrichment keys; no enrichment jobs or providers exist in this slice, so zero regeneration cost is not being claimed as a tested paid-provider integration.

## Executed evidence

See [the evidence receipt](evidence/shadow-ingestion-2026-11-29.json) for command results, code hashes and live count-only reports.

- Imported all **3,781 discoveries**, **3,787 referenced identities** and **12,683 source occurrences** into local D1, preserving descriptions, star timestamps, sections and links. A second import returned the existing complete run without duplicating rows.
- **53 TypeScript tests** pass, including real workerd/D1 tests, complete-baseline import, interrupted-import recovery, fencing, source concurrency, privacy canaries, stale visibility/cache transitions, historical reconciliation and transport failures. Review regressions cover restricted discoveries returning publicly without unrestriction, delayed reuse of a vacated alias, and rename/reclaim distinctions. The existing nine Python preservation tests remain in CI.
- The Worker bundle builds and strict TypeScript checking passes. The scheduled handler executed inside workerd with mocked GitHub responses; this is local runtime evidence, not a hosted deployment.
- Three real read-only GitHub traversals each returned **3,781 public records across 38 pages**, with the same ID fingerprint and no missing baseline discoveries. Each excluded eight rows that failed the public-visibility test. The second pass reused four conditional pages and saw 101 metadata changes but **zero semantic changes**. The third pass reused one conditional page and saw 203 metadata changes but **zero semantic changes**.
- An initial live attempt failed because the workspace proxy was not enabled for Node; it remained a failed run and preserved the baseline. The proxy setting was corrected before the successful traversals.
- Dependency audit reports **zero vulnerabilities**. Stable Miniflare 4.20260730.0 pins older transitive versions, so the lockfile has scoped overrides to patched `sharp` 0.35.6 and `undici` 7.30.2. Runtime tests pass with these overrides; revisit them when upgrading Miniflare. These packages are development tooling, not dependencies in the public Worker bundle.

The governance PR's new verification workflow has executed successfully on GitHub and its independent Codex review completed without findings. Implementation CI/review status belongs to the implementation PR and must be checked on its final head; do not infer completion from this document.

## Remaining gates and limits

The historical import does not prove current publication eligibility. GitHub pagination is not a transaction; first/last membership checks, repeated observations and retained history reduce ambiguity but do not establish instantaneous visibility or atomic upstream state. Candidate completeness is not publication approval. Hosted D1/Worker resource limits, Access, production credentials, live rollback, the seven-day/14-cycle parallel run, human ontology/search evaluation and spending controls for actual providers have not been validated here.

Human evaluation, enrichment, public exports, website/admin, staging deployment and production cutover remain subsequent milestones. No provider budget, production merge, route, Cron Trigger or publishing authority has been activated.
