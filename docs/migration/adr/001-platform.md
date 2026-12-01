# ADR 001: Cloudflare platform and privilege boundaries

Status: **accepted direction for isolated implementation** after the maintainer's continuation instruction. No hosted resources provisioned. See INGESTION.md for the implemented subset; production cutover remains unapproved.

## Decision

Use TypeScript in strict mode with runtime schemas at every external boundary. Evaluate Astro through a small staging implementation: static assets and substantial crawlable pages, with the Cloudflare adapter for dynamic catalog detail/search rendering. Prefer Workers Static Assets over starting a new Pages deployment; [Astro's current deployment guidance](https://docs.astro.build/en/guides/deploy/cloudflare/) recommends Workers. Test the selected Astro/adapter versions in the actual Workers runtime and commit the lockfile and compatibility date.

Use D1 for normalized canonical catalog data and a separate public projection with FTS5. D1 [documents FTS5 support](https://developers.cloudflare.com/d1/sql-api/sql-statements/); verify migrations, tokenization, query limits and relevance under local workerd and deployed staging. Store immutable versioned snapshots and backups in private R2 buckets. Use a Cron-triggered coordinator plus **Queues**, one bounded enrichment job per repository and input version, with a dead-letter queue. D1 records run progress and idempotency. Do not deploy Workflows as a second orchestration system initially; evaluate it only if resumable multi-step runs justify its added cost/state.

Workers AI and Vectorize remain optional and disabled. Initial discovery uses deterministic full-text search and filters. No visitor request calls a paid model. No external hosted search, auth database or additional scheduler is required.

## Proposed layout

```text
apps/web/                 Astro public discovery
apps/admin/               Access-protected editorial UI
workers/ingest/           GitHub read-only transport, staging runs
workers/enrich/           Queue consumers, provider adapters, budgets
workers/publish/          validates and materializes public candidates
packages/catalog/        runtime schemas, identity, ontology, public DTOs
packages/providers/      GitHub, classification, description interfaces
packages/export/         Markdown + JSON + feeds from one snapshot
data/ontology/           controlled versioned category definitions
tests/                   failure injection, fixtures, relevance, privacy
docs/                    ADRs, governance, compatibility and operations
```

This is a design, not permission to create an unfinished scaffold. Build and verify vertical slices in milestone order.

## Trust and data boundaries

```mermaid
flowchart LR
  GH[GitHub official API] --> I[Read-only ingestion Worker]
  I --> C[(Canonical D1: candidate runs)]
  C --> Q[Bounded Queue]
  Q --> E[Enrichment Worker]
  E --> C
  H[Authorized maintainer] --> A[Access + admin Worker]
  A --> N[(Private notes D1)]
  A --> C
  C --> V[Validation + publication Worker]
  V --> R[(Private R2: public snapshots)]
  V --> P[(Public D1 projection + FTS5)]
  P --> W[Astro public Worker]
  R --> W
  V --> G[Data-only GitHub PR publisher]
```

| Component | Allowed capability | Must not possess |
| --- | --- | --- |
| Ingest | Read public GitHub metadata; write candidates/run state | GitHub write token, AI keys, private notes or production publication authority |
| Enrich | Read bounded public evidence; write machine proposals; reserve budget | Editorial/endorsement mutation, private notes, GitHub write or live snapshot pointer |
| Admin | Verified human identity; manage editorial revisions, exclusions and private notes; request bounded jobs | Unrestricted publishing from browser input; secrets in client bundles |
| Publisher | Read validated canonical/public-editorial fields; write public projection and snapshot artifacts | Private notes database or arbitrary code/workflow writes |
| Public web | Public projection and gated public snapshot access | GitHub/AI tokens, private-note database, admin bindings or enrichment APIs |
| GitHub data publisher | Dedicated narrowly scoped app; create data branches/PRs | Security/workflow/source changes, default-branch pushes, auto-merge |

D1 bindings do not provide a magic table-level read-only permission. The public Worker is bound only to a database containing publishable data, and code exposes bounded SELECT paths. Stronger read-only mediation can be added through a service binding if required. Do not rely on SQL naming conventions to keep private notes safe: the notes database has no binding to publication, enrichment or search.

GitHub `contents:write` is also not path-scoped. The publication design must combine a restricted GitHub App, branch/ruleset policy, an independent diff allowlist check and human-reviewed PRs. If those protections cannot be enforced, produce artifacts for a maintainer to commit; do not hand a broad write token to a data job.

## Environment isolation and controls

Separate staging and production Workers, D1 databases, R2 buckets, queues, secrets, Access applications, deployment identities and allowed hostnames. Never inherit a missing staging binding from production. Staging initially uses `workers.dev` behind Access; no production route or DNS change. Production environments require maintainer approval; branch previews cannot receive production secrets. Log environment and release IDs, not credentials, private notes or full untrusted README contents.

The browser admin route uses Access plus server-side JWT issuer, audience, signature and expiry validation against a maintained library; headers alone are not authentication. Require an explicit maintainer allowlist, CSRF protection/Origin checks, secure cookies, request size limits, rate limits and an immutable actor audit log. No shared tokens in URLs. Administrative responses use `no-store` and are excluded from service-worker caches, public asset builds and analytics payloads.

Treat metadata and READMEs as data only. Fetch through fixed GitHub API hosts using validated IDs; do not forward credentials across redirects or follow arbitrary README URLs. Limit bytes, redirects, timeouts and image fetches. Default to escaped plain text for descriptions; any Markdown rendering has raw HTML disabled, sanitized links/protocols and a restrictive CSP. Prompt content has no tools, secrets, instructions authority, publication credentials or executable template access.

## Alternatives and tradeoffs

- Pure static Astro plus a downloaded search index minimizes runtime but makes large faceting/pagination and prompt privacy revocation harder. Keep static editorial pages and use bounded D1-backed dynamic search/detail pages.
- A large React SPA weakens the default crawlable experience and adds hydration cost. Astro islands provide only interactive filters, keyboard search and theme controls.
- One database for everything is simpler but leaves private notes accessible to too many services. Separate storage is worth the small operational overhead.
- Dedicated search services or embeddings may improve some queries; defer until measured lexical-search gaps justify additional cost.

Release prerequisites: hosted staging runtime tests; threat-boundary tests; measured query/CPU budgets; independently reviewed policy and deployment configuration; verified backup destination; maintainer budget and cutover decisions.
