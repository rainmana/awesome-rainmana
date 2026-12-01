# Bounded evidence and description enrichment

Implementation contract for the next isolated slice, based on merged master `2b70044`:

- Add `packages/providers/src/readme.ts` to capture public README evidence through fixed GitHub API endpoints. Validate stable identity and public visibility before and after reading; pin a commit and verify the Git blob SHA; bound requests, time, bytes and excerpts. Return sanitized failure codes and keep failed/private payloads out of persistence and reports.
- Extend classification evidence validation with commit/path/byte provenance while preserving the existing frozen metadata-only evaluation packet. Content-identical README evidence must not trigger another job just because an unrelated commit or retrieval timestamp changed.
- Add `packages/enrichment/` and an isolated `migrations/enrichment/` D1 store for description targets, jobs, attempts, spending reservations and immutable draft revisions. Use idempotent semantic keys, conditional leases, at most three attempts and two concurrent dispatched calls. Preserve last valid results on stale, failed or invalid completion.
- Separate description generation from classification. The shipped provider is disabled; injected simulation providers are for tests only. Description drafts retain upstream text, model/prompt/input provenance and evidence references, and remain marked as needing human factuality review. No model can set endorsements, editorial overrides or publication permissions.
- Add a production-shaped `workers/enrich/` Queue consumer with no HTTP administration route, no paid-provider transport, no deployed queue/bindings and no publishing authority. Actual deployment and approved provider integration remain later gates.
- Add local evidence/status commands. A bounded read-only GitHub pilot may write evidence into ignored local storage; commit count/hash receipts, not third-party README copies or private payloads. No positive real provider budget is configured.

Meaningful verification: real local D1/workerd integration, privacy/redirect/size/timeout/blob-integrity failures, unchanged evidence hashing, duplicate delivery, concurrent reservation caps, lease expiry, uncertain billing retention, bounded retries, stale completion, last-valid-result preservation, strict proposal provenance and disabled-provider execution. Re-run preservation checks, CI and independent GitHub Codex review on the final head.

The first human evaluation packet remains frozen and unlabeled. No live classification quality, description factuality, paid activation, hosted deployment or production cutover is implied by this slice.

## Implemented behavior

The capture adapter reads the numeric repository ID, resolves the default branch to one commit, requests the README at that commit, and reads repository visibility again. Every request uses the fixed `api.github.com` origin with redirects disabled. A changed identity, name/branch during capture, private or unverified visibility, bad encoding/path, Git blob mismatch, binary text or excessive size produces a fixed error code. Response bodies and exception messages never enter receipts. The local pilot propagates visibility restrictions into both stores and removes its local evidence file; restrictions do not automatically clear when a repository later appears public.

Bounds are three attempts per request, 15 seconds per attempt, 60 seconds per repository, 2 MiB per API response, 256 KiB decoded README and an 8 KiB UTF-8 introduction excerpt within the existing 32 KiB total evidence envelope. Rate limits return a bounded retry time without sleeping through it. README absence produces metadata-only evidence; inaccessible/empty repositories and other API failures remain failures. The initial introduction selector can miss useful material below badges or installation instructions; broader passage selection needs evaluation.

Evidence stores the commit, file path, Git blob SHA, selected byte range and content hash. Git blob SHA-1 verifies bytes against the API's content identifier, not authorship or truth. The semantic job hash includes selected text and relevant metadata, excluding popularity, retrieval time and README location/commit changes that leave selected content identical. The stored job/revision retains the original evidence provenance even when an unchanged later capture has a newer commit. The frozen packet's existing hashes remain valid.

`Describer` is separate from `Classifier`. A description draft is limited to text, evidence references, repository/input/model/prompt provenance, `origin: generated` and `reviewStatus: needs_review`. Unknown fields, endorsements, invented evidence references and foreign input/provider identities fail validation. Upstream description remains independently available in evidence. A structurally accepted draft is **not** factuality approval: no publication or human approval transition is implemented, and callers must continue using upstream descriptions for public display.

The isolated enrichment database holds targets, idempotent jobs, attempt reservations, immutable draft/evidence/usage revisions, current pointers and sticky revocations. It has no editorial/private-notes tables. Duplicate delivery cannot claim the same job twice. A changed input or recipe creates a new target; late or expired results cannot move the current pointer. Failed replacements retain the last structurally valid draft. Returning to a previously accepted input reuses its revision without another provider call. Older source observations cannot replace a newer target.

## Spending and retries

The only shipped modes are `disabled` and injected `simulation`. Production worker and local CLI always use `disabled`, zero budgets and `DisabledDescriber`. No paid adapter, token input, enable flag, deployment configuration or queue producer is supplied. Positive test policies do not authorize spending.

The first simulation policy is persisted by hash. A different policy on that database requires an explicit migration rather than silently increasing limits. Atomic D1 batches claim a lease and reserve the maximum input/output cost together. Simulation limits are at most two concurrent reservations, three attempts, 16,000 input tokens per attempt and 160 output tokens. One serialized UTF-8 byte per token plus 1,024 prompt tokens is a conservative **simulation envelope**, not a validated live tokenizer estimate. Integer micro-dollar rates are fixture configuration; a live adapter must validate all billed processing, actual rates, framing, max-output enforcement and usage semantics before activation.

- The budget checks include daily, monthly and total bootstrap ceilings. Outstanding reservations carry into subsequent UTC periods. Settled costs count in both their reservation and settlement periods if those differ, conservatively avoiding a midnight refund; the total ledger counts each attempt once.
- A reserved lease expires after 60 seconds. An undispatched expiration releases its spending reservation but still consumes an attempt. A dispatched expiration becomes uncertain and blocks automatic retry.
- Explicit, schema-valid provider usage settles once and releases unused funds. Known-accounted transient failures and rejected drafts can retry after one second, up to three attempts. Permanent failures stop immediately.
- Exceptions, malformed accounting and 30-second provider timeouts retain the full reservation and a concurrency slot. They require later operator reconciliation; no reconciliation/admin endpoint ships here. A late usage settlement can update accounting without accepting an expired draft.
- Reported usage beyond the envelope rejects the draft and latches an accounting hold. This detects adapter/accounting violations; it cannot undo a provider charge. These local controls are not an account-wide Cloudflare or vendor-enforced spending guarantee.

`workers/enrich` is a disabled Queue consumer tested in actual workerd. It acknowledges malformed/disabled messages without provider calls; durable staged jobs remain available for a future reviewed integration. It exposes only HTTP 404s. It does not implement active queue scheduling, dead-letter handling, live privacy revalidation at model dispatch, provider billing reconciliation or a hosted admin console. Those are explicit activation prerequisites, alongside credentials isolation and the already-required budget/provider approval.

## Local commands and measured pilot

After `npm ci --ignore-scripts` and a complete local shadow sync:

```sh
npm run evidence:pilot -- 10
npm run enrichment:status
npm run evaluation:status
npm run verify
```

The pilot accepts 1–100 records and selects only development examples from the frozen packet that remain eligible in the latest complete shadow run. It rechecks each selected repository's identity/visibility against GitHub. It uses an optional `GITHUB_TOKEN`/`GH_TOKEN` only on the official API. Local README copies and receipts live under ignored `.local/readme-evidence`; the separate disabled job database lives under `.local/enrichment-d1`. Neither directory is a public artifact or durable backup. The command stages disabled jobs and does not alter the packet or assign human labels.

On November 30, 2026 (America/Denver), the [measured receipt](evidence/readme-enrichment-2026-11-30.json) recorded **10 captured READMEs, 40 API requests, 47,196 excerpt bytes, zero failures, zero model calls and zero reserved/spent micro-dollars**. Ten disabled jobs remain queued. Raw README text is not committed. The existing evaluation packet still has zero human annotations and all 150 examples pending; no quality score is claimed.

Local verification: 117 TypeScript tests in 11 files, nine Python preservation tests, strict type checking, both worker builds, ontology/schema consistency, frozen packet validation, baseline byte reproduction, original seven-file preservation and zero dependency vulnerabilities. Independent review identified UTF-8 BOM removal invalidating recorded excerpt byte ranges; the decoder now preserves those bytes, with full/truncated BOM regression fixtures. The PR's checks and final Codex review identify the reviewed head; this runbook does not substitute for them.

Relevant protocol references: [GitHub README contents](https://docs.github.com/en/rest/repos/contents#get-a-repository-readme), [commit APIs](https://docs.github.com/en/rest/commits/commits) and [Cloudflare Queue acknowledgements/retries](https://developers.cloudflare.com/queues/configuration/batching-retries/). Live GitHub capture was exercised; paid provider and hosted Queue behavior were not.
