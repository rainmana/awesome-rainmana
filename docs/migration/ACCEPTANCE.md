# Milestones, governance and evidence gates

Status language: **executed** means actual evidence exists; **proposed** means a design; **pending** means not yet validated. This packet is not a production release.

## Milestone sequence

| Milestone | Scope and exit gate | Status |
| --- | --- | --- |
| 1. Audit/preservation/ADRs | Pinned complete file/link manifest, public-ID crosswalk, local restore, defects/settings limitations, architecture and cost proposals, reviewable PR | Executed; independent review passed; maintainer authorized continuation |
| 2. Isolated ingestion/import | TypeScript/runtime schemas, complete legacy import, stable IDs, visibility gate, paginated candidate runs; failure-injection tests; no live publisher | Implemented; 53 tests and independent review passed on PR #3; maintainer merged PR #4 to integrate the stack into master |
| 3. Ontology/evaluation | Controlled seed/schema, manual overrides, human-labeled corpus, held-out metrics and taxonomy regression | Foundation implemented; 117-category draft, separate stores, 150-item unlabeled packet and synthetic metric tests. Human labels, corpus enrichment and real quality evaluation pending; see ONTOLOGY.md |
| 4. Descriptions/enrichment | Separate providers, provenance, semantic hashes, retries/reservations, approved paid pilot and factuality review | README capture and disabled job foundation implemented; 10-repository read-only pilot and local simulation tests executed. Paid provider contract, budget activation and factuality review pending; see ENRICHMENT.md |
| 5. Public snapshots/exports | Allowlisted public projection; compatible Markdown, machine schemas, feeds and atomic candidate validation | Local upstream-only snapshots, nine deterministic exports and release simulation implemented. Full-catalog rehearsal passed; latest capture quarantined for two unresolved 404s. Bounded eligibility checks, private review packets and automatic local holds implemented; human disposition, hosted publication and complete GitHub anchor compatibility pending; see SNAPSHOTS.md and ELIGIBILITY.md |
| 6. Working staging website | Astro/Workers deployment; relevant search, shareable filters, crawlable pages, accessibility and performance evidence | Local Astro/Cloudflare SSR interface, D1 FTS5, shareable filters and details implemented with fictional browser fixtures. Real catalog remains withheld. Hosted deployment, human accessibility/relevance and load evidence pending; see DISCOVERY.md |
| 7. Secure admin | Human-only editorial transitions, private notes, overrides, metrics, bounded retry/backfill and audited rollback controls | Access JWT verification, private eligibility queue, source-bound decision preview/confirmation and atomic audit revisions implemented and tested locally. Real identity-provider setup, hosted operation, applying dispositions, hold release and other editorial controls pending; see ADMIN.md |
| 8. Parallel sync | At least seven days/14 complete cycles; identity and publication diffs explained; no changes to current production writer | Pending |
| 9. Review/acceptance | Passing CI on the exact release head; independent GitHub Codex review; security findings resolved/rebutted; maintainer acceptance | Pending |
| 10. Cutover | Explicit maintainer approval for the named release and domain route; coordinated writer handover and publication checks | Not authorized |
| 11. Monitor/recover | Real post-cutover checks and rehearsed staging rollback/restore; retained legacy recovery evidence | Pending |

Milestones can share code-review infrastructure after its approval. Do not collapse the seven-day parallel test into a synthetic test and claim equivalent evidence.

## Proposed governance

Use isolated branches, small PRs and passing CI for substantive code. Request **independent GitHub Codex review** (not the implementing assistant's self-review and not a substitute Copilot review). Address every substantive finding or provide a reproducible, evidence-based rebuttal, then request re-review of the changed head. The maintainer decides residual risk and merge. Draft status is not review completion. An unavailable review integration remains a blocker, not a reason to invent a review.

After authorization, introduce `AGENTS.md`, contribution/review rules, CODEOWNERS/protected paths and CI in a dedicated policy PR. Protect `.github/**`, policy/schema/ontology migration controls, deployment files, public DTO rules and credentials configuration. A data bot cannot approve or modify its own enforcement. GitHub tokens are not path-scoped, so verify enforceable branch/ruleset restrictions or use an artifact-only handoff. Confirm protection details with maintainer-level access; this audit could not read all settings.

CI should execute type checking, runtime schema/failure tests, import accounting, snapshot/privacy canaries, export compatibility, ontology/search regressions, production build, Markdown/link checks, dependency vulnerability review and secret scanning. Pin action commit SHAs, use minimal per-job permissions, commit dependency locks, isolate untrusted PRs from secrets, and handle dependency updates in separate reviewed PRs. Never use a privileged `pull_request_target` path to execute untrusted candidate code.

Use semantic code releases, independently versioned ontology/export schemas and content-addressed snapshot versions. Record dependencies, build provenance and deployed artifact hash in the release ledger. Require approved production environments and separated staging credentials. Automated data-only merge remains disabled unless a narrow policy is explicitly approved later.

## Acceptance evidence matrix

| Requirement | Evidence needed | Current result |
| --- | --- | --- |
| Every baseline repository accounted for | Reproducible original blobs/occurrences + ID/disposition crosswalk | Executed for 3,781 catalog entries; six supporting references separately tracked |
| Failed sync cannot erase/corrupt live data | Fault injection across pagination, transport, restart and promotion; unchanged live snapshot/hash | Shadow failures preserve prior complete data. Local candidate/target/CAS tests and a real unexplained-loss rejection preserve prior release history; live promotion remains unimplemented |
| No private repo/editorial leak | Explicit visibility rejection; secret-canary scans of exports, search, feeds, caches, embeddings, logs and client assets | Strict DTO and canary tests cover local exports, D1 search and built SSR responses; revocations/freshness withdraw search and details. Hosted revocation propagation, caches, embeddings and infrastructure controls remain pending |
| AI cannot invent endorsements | Forged service credentials and hostile README attempts rejected; human actor audit required | Ingestion drops endorsement fields; discovery storage permits only Discovered. AI/admin authorization tests remain pending |
| Unchanged input costs no AI | Repeat identical input and metric-only changes; spy provider sees zero calls | Semantic hashing and D1 duplicate-delivery/reuse tests pass with a simulation spy; README commit-only changes do not regenerate. Live paid provider remains disabled |
| Stable category IDs | Taxonomy migration fixtures, deprecated IDs, foreign keys and compatibility diffs | Graph/evolution validation and migration regressions implemented; seed acceptance and real taxonomy releases pending |
| Manual assignments survive machines | Concurrent/stale jobs, explicit includes/excludes and taxonomy migration tests | Separate local D1 stores, human-authorizer boundary, optimistic revisions and machine-update regressions implemented; hosted privileges/admin pending |
| Search relevance | Human judgments, representative technical queries and published metrics | No results claimed; evaluation not run |
| Legacy consumers remain usable | Original seven-file hash check now; future Markdown paths, rendered anchors, full catalog and attribution checks | Original files unchanged; future redesign pending |
| Website/GitHub snapshot consistency | Same content ID/hash; publication ledger; target-failure/recovery tests | Local target simulations require matching manifests; target failure blocks activation. No actual website deployment or GitHub data publication |
| Environment isolation | Inspect deployed bindings/secrets/hosts; staging token cannot deploy/publish production | No environments deployed |
| Restore prior publication | Git bundle restore now; future D1/R2/website rollback with current revocations | Local Git restore executed; deployed rollback pending |
| Automated tests actually execute | Saved commands/results tied to commit/head | Offline audit tests and byte reproduction executed; see verification evidence |
| Passing CI | Exact PR-head checks, logs and branch policy | Additive read-only verification workflow executed on governance PR; implementation check status is on its PR |
| Independent review | GitHub Codex review on PR, resolved findings, current head | Audit and governance reviews passed; verify implementation review on its final GitHub head |
| Deployment validation | Real staging URL, runtime checks, measured accessibility/search/performance | Not deployed; no deployment evidence claimed |

## Audit validation scope

The offline inventory test suite checks actual preservation failure modes. Verification reproduces all four inventory artifacts from the pinned blobs, compares every original path/hash in the local restore, checks all catalog names against unique public GitHub IDs, validates page-projection hashes and counts, checks all public star records have an allowlisted schema and public visibility, verifies artifact checksums and confirms no original file was changed.

The existing scheduled Actions runs are observations, not CI evidence for new code. The separately reviewed verification bootstrap provides unprivileged PR CI; it does not dispatch or alter the legacy categorizer. Keep the PR stack unmerged until maintainer review and acceptance. Local implementation evidence is recorded in INGESTION.md and its linked receipt; deployment gates remain pending.
