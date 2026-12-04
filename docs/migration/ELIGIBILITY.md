# Local eligibility checks and review packets

Implementation contract, based on merged PR #8 (`e22c3b8`): add a bounded official-API identity probe, a separate local evidence ledger and private review packets. Refresh protective holds from unexplained historical absences before snapshot/search operations. Verify privacy projection, redirects/errors/limits, complete-source accounting, stale/racing checks, and holds across export and search reads. Preserve all original production files and obtain independent Codex review on the final head.

This slice investigates uncertainty and prepares human review. It cannot approve a removal, release a hold, classify a 404 as private/deleted/unstarred, alter baseline history or activate production publication. A successful public probe also cannot reinsert an absent star or release a prior hold. Human disposition and an authenticated operator workflow remain separate work.

## Run the local investigation

Use Node 24 and the committed lockfile. Import the immutable baseline and complete a shadow traversal before checking eligibility:

```sh
npm ci --ignore-scripts
npm run import:legacy
npm run sync:shadow
npm run eligibility:check
npm run eligibility:status
npm run snapshots:status
npm run web:status
```

`eligibility:check` optionally uses `GITHUB_READ_TOKEN`, `GITHUB_TOKEN` or `GH_TOKEN` in that order. No token is required for public API reads. Supply only an appropriately scoped read credential; it is never stored in evidence or printed. The command writes local state only, has no hosted binding and makes no paid-provider calls. A check can succeed while publication remains blocked: success means that an investigation packet was recorded, not that the catalog is eligible.

The private ledger is `.local/eligibility-d1`. Private packets are `.local/eligibility-reviews/<content-hash>.json`; new directories use mode 0700 and new packet files use mode 0600. Existing files are accepted only when regular, owner-only and byte-identical. Both paths are ignored by Git. The packet contains numeric repository identities and a source binding; keep it private and do not paste it into public issues, model inputs or exports. Terminal summaries and committed receipts contain counts, timestamps and outcome totals, omitting identities, names, node IDs, source keys and private packet hashes. Host/database access controls and backups remain the operator's responsibility; this is not an encrypted or authenticated hosted review store.

`eligibility:status` reports only the last recorded check under `lastRecordedCheck`, with `currentEligibility: "not_rechecked"`. Its source-freshness flag describes that recorded check, not the present. Run a new shadow sync and check when evidence is stale; status does not make network requests or refresh holds. Snapshot/search status commands do refresh their local protective overlays and then check their existing read guards.

## Evidence and authority boundaries

The source reader selects the latest complete **reconciled** `rainmana` GitHub capture in one D1 batch, validates its count and numeric-ID fingerprint, and accounts for the union of discovery history and baseline catalog identities. Supporting-only legacy links do not become catalog entries. No repository names, descriptions or raw metadata are selected. Incomplete or unreconciled runs cannot supply disappearance evidence. Already confirmed source restrictions are propagated even if capture validation subsequently fails.

Independent Codex review identified a restriction arriving between the early query and the transactional source read. The helper now also propagates every restriction returned by that validated read before its final search update. The regression fails on the original PR head and verifies that both export and search reads are withheld by the corrected helper.

Every unexplained historical absence receives a sticky protective hold in the local publication ledger. The eligibility and real-search commands also propagate all publication holds into the public search overlay. The snapshot command refreshes publication holds; the web app itself still binds only the public search database. This is an explicit local CLI bridge, not a background sync or a production revocation service. Snapshot/search commands refresh before reads and again after staging/indexing. Existing guards withhold an affected whole snapshot; original files, historical discoveries, baseline identity links and old release pointers remain retained.

The investigation sends at most 20 sequential probes per invocation, to fixed official `https://api.github.com/repositories/<numeric-id>` URLs. It checks both numeric and node identity, never follows redirects, and bounds each request to 20 seconds and each response to 256 KiB. A rate limit stops remaining probes and records the retry time when valid, with no automatic retry. Checks currently select the first 20 missing IDs in numeric order; unprobed cases remain explicit `not_checked` entries. Resumable backfill is future work. Review packets are capped at 10,000 cases; exceeding that bound fails after protective holds are refreshed and before probing.

Only minimal observations persist: numeric identity, timestamp, outcome, HTTP status and optional retry time. Raw responses, private names/descriptions, provider exception text and credentials never enter the evidence ledger. A 404 records `unavailable`; redirects, malformed bodies, identity mismatches, ambiguous visibility, timeouts, transport errors and rate limits remain distinct. Even a validated public or nonpublic response remains an **unresolved observation** in this workflow, not a canonical source restriction or approved disposition.

Observation and review rows are content-addressed and append-only through the application API. Review creation requires matching recorded observations, unique membership, matching case identities and observation times no later than packet creation. A second source/hold check rejects a changed capture or overlay before completing a packet; already recorded observations remain historical evidence. The hash is an integrity check within trusted local tooling, not a human signature or authorization token. No approval, removal or hold-release method exists. Source evidence older than 24 hours or from the future is labeled stale; a targeted probe cannot refresh an entire capture.

## Executed result and next gate

On December 2, 2026 (America/Denver), a fresh official traversal completed at `2026-12-03T06:41:43.244Z`: **3,780 public repositories across 38 pages**, eight excluded rows, **3,782 historical discoveries**, one newly discovered repository and **two unexplained absences**. Both targeted numeric-ID lookups returned 404. A subsequent execution of the new command recorded two unresolved `unavailable` observations in a private packet, propagated both holds and preserved the historical release pointer while export/search reads remained unavailable. The reason for either 404 remains unknown.

See the [counts-only verification receipt](evidence/eligibility-reconciliation.json). `tests/eligibility.test.ts` covers official endpoint/identity checks, public projection validation, private/error canary redaction, request bounds, rate limits, baseline/history coverage, incomplete runs, stale/racing sources, protective propagation into actual D1 export/search guards, immutable evidence, private file permissions and fabricated approval/evidence rejection. Existing browser and preservation suites remain applicable; no hosted behavior or human quality evaluation is claimed.

Next work is an authenticated operator review workflow with durable human dispositions, current-source revalidation and explicit authorization for any hold release. The maintainer can investigate these identities privately using the local packet. Do not infer a disposition from a 404, drop baseline/history to pass a build, expose historical files directly, or treat merging this code PR as approval of a repository removal or production cutover.

The subsequent [authenticated review slice](ADMIN.md) implements a private Access-verified queue and source-bound human decision records with an audit trail. It does not apply dispositions or release holds. Real human configuration and hosted activation remain pending; merging the implementation does not decide the two historical cases.
