# Local public snapshots and exports

Implementation contract, starting from merged master `230e95f` (PR #6):

- Add an explicit upstream-only public DTO and versioned snapshot schema in `packages/publication/`. Build only from a complete, recent GitHub capture with all baseline and previous discoveries accounted for. Unexplained absence quarantines a candidate; known revocations are an internal disposition, never a public identity list.
- Generate deterministic JSON/NDJSON, language/topic Markdown, an honest unclassified category list, statistics, RSS, Atom and JSON Feed from the same content-addressed snapshot. Keep upstream descriptions and Discovered status; no generated drafts, private notes, raw READMEs or invented endorsements enter the export API. Preserve attribution and original production files.
- Add a separate local D1 release store with staged rows, validation, immutable artifact hashes, compare-and-swap activation and per-target simulation receipts. Current revocations and freshness checks apply to current and historical bundle reads, including rollback. Incomplete candidates and failed simulated targets cannot move the active pointer.
- Add local commands that write only ignored `.local` candidate artifacts and count/hash receipts. No data PR, public upload, deployed service, scheduled writer, domain route or paid provider is activated.

Meaningful verification: real local D1 staging and pointer races, incomplete/corrupt candidates, current revocation after staging/activation/rollback, stale source evidence, unknown losses, strict DTO and private-note canaries across every export, hostile Markdown/XML text, deterministic hashes, bounded exports, feed membership/dates, and a full-catalog local rehearsal. Re-run preservation checks and obtain CI plus independent GitHub Codex review on the final head.

## Implemented boundaries

`readCapture` takes one D1 read transaction across the latest complete reconciled GitHub run, eligible records, observed IDs, restrictions and discovery history. Restricted metadata is excluded in the query. The builder verifies the run's ID fingerprint and exact eligible membership, then accounts for the union of baseline and historical discoveries. Absence without a known restriction raises `UNEXPLAINED_DISCOVERY_LOSS`. Supporting-only links remain accounted for by the immutable baseline import and do not become discoveries.

Source completion, metadata observation and public visibility evidence must be no older than 24 hours and not in the future. This is a local simulation bound, not instantaneous privacy detection or an accepted production freshness SLA. Legacy-only observations cannot authorize an export. Current revocations remain sticky; no automatic unrestriction or operator authentication endpoint ships here.

The public DTO is an explicit allowlist with upstream descriptions, source facts, Discovered status and pending classification. It has no raw README, private note, generated draft, alias history, exclusion identity or human endorsement field. Unknown input/output fields fail validation. Schema files are checked in CI, but runtime validation also checks hashes, canonical repository URLs, uniqueness, statistics, coverage and freshness.

The fixed bundle contains nine artifacts plus a manifest: versioned JSON, NDJSON, language Markdown, topic Markdown, unclassified-category Markdown, statistics, JSON Feed, RSS and Atom. All share the snapshot ID. Artifact hashes cover raw UTF-8 bytes; snapshot and manifest IDs use canonical JSON hashing. Limits are 10,000 public records, 20 MiB snapshot JSON, 32 MiB per artifact and 64 MiB total artifacts. Repeated topic descriptions are bounded while rendering. Feeds include the latest 50 known discovery dates with stable repository IDs and a numeric tie-break; dates are never synthesized for undated discoveries.

Markdown escapes upstream markup, links and control characters. XML escapes markup and removes forbidden code points. RSS descriptions additionally HTML-escape source text before XML serialization, because readers interpret that field as HTML; Atom summaries use explicit `type="text"`. Independent review identified the RSS distinction, and regression tests now inspect the decoded description with an HTML parser to ensure source links/images/scripts remain text. The renderer never executes text or follows source URLs. Original language/topic section labels are retained, including currently empty sections, with explicit hash-derived, collision-checked anchors. These are replacement previews in a separate directory: existing GitHub fragment behavior, the README redesign and production compatibility acceptance still require their later review. Upstream descriptions remain attributed; catalog CC0 does not change upstream licenses.

## Local release simulation

`migrations/publication` is a separate private working database. It stores immutable headers, individually bounded repository rows, export manifests and candidate state. Partial stages remain `building` and can resume idempotently. Readback validates all rows and regenerates every export hash before marking a candidate ready. Artifact directories are written to a temporary sibling, verified, and renamed into place; existing mismatched output is rejected rather than overwritten.

The release ledger accepts only `github_dry_run` and `website_dry_run` receipts. Both must match the candidate manifest before a compare-and-swap can move the **local** pointer. The monotonic revision prevents stale/ABA activation; a release history records prior pointers. Unexplained loss against the current release is independently blocked at activation, even if a caller supplies a smaller self-consistent snapshot. A rollback that would remove newer eligible discoveries must build a reconciled candidate instead.

Reads also require the current renderer to reproduce the stored manifest. A renderer change that changes artifact bytes therefore rejects older incompatible bundles; it does not overwrite their manifest under the same data snapshot ID. Hosted release management still needs explicit renderer/schema compatibility and a freshly validated candidate before changing active code. Cross-renderer rollback is not implemented here.

Current and historical bundle reads apply current revocations and freshness, including rollback. A new revocation withholds the entire affected bundle until a clean replacement exists; the immutable snapshot ID is never reused for filtered bytes. An eligibility epoch fences revocations arriving during readback or activation. These are guards in a local library, not deployed serving or cache-purge evidence. Saved files, prior Git history and copies already downloaded cannot be recalled by a database flag.

The CLI refreshes known shadow restrictions and unexplained historical-absence holds on status and rehearsal commands, rechecks eligibility and the source after staging, verifies disk artifacts for the GitHub simulation, and verifies regenerated artifacts for the website simulation. The subsequent [discovery slice](DISCOVERY.md) adds a local public search index and read-only server. There is no background bridge, R2 upload, GitHub data-PR writer, target credential, scheduled publisher or production pointer. These integrations and trusted hosted permissions remain later work. The generated directory must not be exposed as a static public bucket or server bypassing eligibility checks.

## Commands

```sh
npm run import:legacy
npm run sync:shadow
npm run snapshots:rehearse
npm run snapshots:status
npm run snapshots:check
npm run verify
```

Local state is under ignored `.local/publication-d1` and `.local/public-snapshots/<snapshot-id>`. A count/hash receipt is written to `.artifacts/public-snapshot-rehearsal.json`. No live publication is attempted. An unresolved-loss failure is expected to leave the pointer unchanged; do not bypass it by dropping the baseline, clearing history or relabeling a 404 as deletion. Investigate the identity and obtain the appropriate reviewed disposition before any production candidate is accepted.

## Executed evidence and unresolved source change

On November 30, 2026 (America/Denver), the [rehearsal receipt](evidence/public-snapshots-2026-11-30.json) recorded:

- A successful full-catalog rehearsal from the prior complete, still-fresh capture: **3,781 repositories**, all baseline discoveries accounted for, nine artifacts totaling **12,241,561 bytes**, 96 retained/current language sections, 8,358 retained/current topic sections and 50 matching items in all three feeds. JSON/NDJSON membership, every Markdown member, actual XML parsing and all disk byte hashes were checked. Both targets were local simulations only.
- A subsequent complete read-only traversal returned **3,780 repositories across 38 pages**, excluded eight nonpublic/unverified rows and reported one previously discovered ID missing. A targeted official API lookup for that known ID returned **404**. The reason remains unresolved; it is not classified as deleted, private or unstarred, and its identity is omitted from public receipts.
- After independent review corrected RSS HTML escaping, an offline render of the retained historical input produced **12,241,590 bytes** and all 50 RSS descriptions parsed without renderable HTML tags. Its updated artifact hashes are separately recorded. This did not write a replacement directory, activate a release, or lift the eligibility hold; the initial on-disk rehearsal remains historical pre-correction evidence.
- The newer candidate failed with `UNEXPLAINED_DISCOVERY_LOSS`, preserving the prior pointer. A conservative **local eligibility hold** on the unavailable identity also made the prior bundle unreadable through the release guard. Historical data remains retained. No public catalog or workflow changed, and no data PR/upload occurred. Revalidation/disposition remains pending; there is no automatic release of the hold.
- **136 TypeScript tests in 12 files**, nine Python preservation tests, both worker builds, ontology/export schema checks, baseline byte reproduction and zero dependency vulnerabilities passed locally. Final CI and independent Codex review are recorded on the PR.

The live missing-entry event is an executed failure-path check, not evidence that the newest source is publishable. This PR implements the snapshot/export boundary while keeping that unresolved source change quarantined. Human classification labels, description factuality, rendered GitHub anchor compatibility, deployed storage/serving and coordinated real target publication are not claimed.

The subsequent [eligibility check](ELIGIBILITY.md) on December 2, 2026 (America/Denver) found 3,780 public repositories and 3,782 historical discoveries: one new discovery and two unavailable identities. Both numeric-ID lookups returned 404. The new local workflow propagates protective holds automatically and records private unresolved review packets. The historical receipt above is unchanged; neither the new capture nor its probe results authorize publication or removal.
