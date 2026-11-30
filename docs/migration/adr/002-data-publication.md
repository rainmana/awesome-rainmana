# ADR 002: identity, synchronization and immutable publication

Status: **ingestion direction accepted and implemented in shadow mode**; see INGESTION.md for actual scope/evidence. Publication, removal adjudication and cutover remain proposed and unimplemented.

## Canonical model

| Entity | Key and purpose |
| --- | --- |
| repository | GitHub numeric `id` and node ID; current full name, public visibility evidence, upstream metadata; never key by name alone |
| repository_alias | ID, old owner/name, first/last observation and redirect evidence; supports renames/transfers and flags name reuse |
| discovery | source/user/repository ID; first seen, API `starred_at` when present, last seen, current star state; star is discovery only |
| sync_run / page | run ID, endpoint/parameters, start/end, ETag, rate limits, page hashes, success/error/checkpoint and completeness |
| repository_revision | source timestamp, metadata hash, README evidence hash, change set and immutable version |
| ontology / category / relation | explicit version, stable IDs, dimension, parent/relationship, aliases/deprecation mappings |
| machine_classification / generated_description | ID, input hash, model, prompt/provider versions, confidence and evidence; append proposals, preserve last valid revision |
| editorial_revision | human actor, public notes/review, override sets, featured collections/toolkits, personal status and revision |
| private_note | separate database, authorized actor and revision; never in canonical export queries |
| publication_preference / revocation | human exclusions plus current visibility restrictions; evaluated at publication and serving boundaries |
| snapshot / publication_target | immutable content hash, validation report, source/ontology/editorial versions and each target's release status |
| enrichment_job / budget_reservation | idempotency key, pending/running/success/error/dead-letter, attempts, token/cost bounds and actual usage |

Public DTO schemas are explicit field allowlists, not `SELECT *` with fields removed afterward. Reject extra fields when validating outputs. Origin labels distinguish upstream facts, generated summaries, inferred classifications and human editorial text. A public DTO has no private-note field, even if null.

## GitHub ingestion contract

Use `GET /users/rainmana/starred?per_page=100&sort=created&direction=asc` and follow validated `Link: rel=next` URLs on the exact API host. Request `application/vnd.github.star+json` for timestamps; pin and test the supported API version. The audit used `2022-11-28`; current documentation also advertises `2026-03-10`, which needs contract testing before adoption. Only ingest a record into public candidates when `private === false` **and** `visibility === 'public'`; absent/contradictory visibility is quarantined. The audit observed nonpublic rows on this endpoint.

Validate numeric IDs, names, timestamps, pagination bounds and response schemas. Persist safe retrieval metadata and hashes. Cache responses by complete request identity and ETag; a 304 is usable only with the matching validated cached page. Never convert an HTTP error, malformed JSON, missing cache, duplicate/looping page, cap breach or rate-limit response into an empty result.

Proposed bounds: 100 records/page; 100 pages/run; two concurrent requests; 20-second request timeout; at most three attempts with exponential jitter. Respect `Retry-After`, primary reset and secondary limits; checkpoint and defer instead of busy retrying. Record rate-limit availability in the admin dashboard. A cap breach marks the run incomplete and asks for a reviewed bound increase.

```text
created -> fetching -> fetched_complete -> reconciled -> validated -> candidate
                  \-> incomplete / failed / cancelled (never eligible to promote)
candidate -> approved -> published per target, or quarantined
```

GitHub pagination is not transactional. Check duplicates, stable boundary pages and source drift; compare two complete ID traversals when reconciling removals. Missing in one run means `not_seen_pending`, not unstarred/deleted/private. Confirm unstarred only after complete consistent observations; retain historical discovery, with publication controlled separately. A 404 means unavailable/unknown, not proof of deletion or privacy. Confirmed private visibility or a human exclusion triggers immediate revocation independently of full-run success. On widespread uncertainty, suspend promotion and restrict affected current outputs rather than infer mass deletion.

Never merge partial observations directly into live publication. Store candidates by run ID; ordinary upstream changes become revisions. A new valid public identity can be discovered before classification is available. Unchanged semantic input does not enqueue enrichment: hash normalized metadata and selected README evidence separately from volatile star/fork counters, retrieval timestamps and ranking metrics. Key jobs by repository ID + input hash + ontology version + prompt version + pinned model/provider version; validate the job is still current before applying its result.

## Validation and promotion

1. Require completed pagination/reconciliation, schema validation, identity uniqueness, explicit public visibility, publication preferences and complete baseline disposition coverage.
2. Check ontology foreign keys, allowed dimensions, acyclic parent relationships, effective manual overrides and provenance. No provider failure may clear a prior valid value.
3. Require a minimum nonzero count relative to the prior snapshot. Initially quarantine **any unexplained loss**, and require human acceptance for explained loss; percentage thresholds alone cannot authorize deletions.
4. Build the public field projection, indexes, Markdown lists, versioned JSON, RSS/Atom/JSON Feed, statistics and sitemap from one immutable snapshot. Record checksums and inspect field-level/privacy diffs.
5. Store the candidate snapshot under its content hash in private R2, then materialize immutable version-keyed public D1 rows. Verify all row counts/index readiness before updating a single active pointer with a compare-and-swap transaction. All queries pin a snapshot ID, including pagination cursors and FTS results; incomplete versions are never visible.
6. Record per-target status. Prepare a GitHub **data-only PR** containing allowlisted generated files and hashes, independent of code changes. The workflow/job must never edit source code, policy, credentials, lockfiles or workflows. CI enforcement must come from trusted protected configuration, not the candidate's own modified scripts. No auto-merge until separately approved.
7. After the data PR is reviewed and merged, verify its exact snapshot/hash and advance the website to the same snapshot. This is not a cross-platform transaction: if either target fails, report divergence, retain the previous working website and reconcile explicitly. Never claim global atomicity across GitHub and Cloudflare. Publish a target ledger so consistency is observable.

The currently running legacy exporter is the sole production writer until cutover approval. Replacement PR generation/publication stays disabled during shadow synchronization. Approved cutover coordinates the final legacy run, candidate refresh, data PR, website promotion and subsequent replacement schedule, avoiding concurrent writers.

## Visibility after publication

Private/excluded data must disappear from current search, details, related results, feeds, embeddings and downloads. Serving checks a current revocation overlay independent of the old snapshot; public R2 bucket URLs must not bypass it. Cached pages must be purged or keyed by eligibility epoch, and old bulk downloads withdrawn/regenerated. Static detail pages must pass through the same eligibility guard. Rollback applies today's revocations before serving any prior snapshot.

The system cannot detect a private transition instantaneously without a trustworthy event; define and measure a visibility-freshness interval and refresh targeted records on suspicious responses. Stale/unknown eligibility must not authorize a new publication. Already-public Git history/downloads cannot be recalled; document this limit.

## Parallel acceptance

Run replacement ingestion read-only for at least seven days and 14 complete 12-hour cycles after implementation. Compare IDs, names/aliases, visible records, timestamps and all legacy outputs; explain every difference. Inject 403/404/429/500, truncated/empty JSON, missing pages, duplicated pages, timeouts, restarts, credential expiry, name transfers, changed visibility and model failure. Demonstrate that none can replace live data with an empty/invalid snapshot. Rehearse forward promotion and rollback in staging before requesting production authorization.
