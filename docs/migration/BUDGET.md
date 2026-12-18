# Cost proposal and authorization boundaries

Status: **estimates only; no paid integration or infrastructure activated**. Prices checked November 29, 2026 (America/Boise), before tax. Recheck them and existing account usage before configuring anything.

## Initial workload assumptions

3,781 catalog repositories; two syncs/day; roughly 38 stars pages/sync; incremental metadata/evidence refresh; one bounded bootstrap enrichment; at most 1 million dynamic public requests/month averaging 10ms CPU; static assets served directly; less than 1GB public D1 and less than 10GB Standard R2 backups. This is a planning envelope, not traffic measured on a deployed site. Multiple environments and existing personal-site services may share account allowances.

| Service | Documented rates/allowance | Initial estimate |
| --- | --- | --- |
| [Workers](https://developers.cloudflare.com/workers/platform/pricing/) | Paid plan minimum $5/month; 10M requests and 30M CPU ms/month included; excess $0.30/M requests and $0.02/M CPU ms | About $5/month before shared-account overages |
| [D1](https://developers.cloudflare.com/d1/platform/pricing/) | Paid includes 25B rows read, 50M written/month, 5GB storage; excess $0.001/M reads, $1/M writes, $0.75/GB-month | $0 incremental within allowances; indexes/FTS writes count |
| [R2 Standard](https://developers.cloudflare.com/r2/pricing/) | Includes 10GB-month, 1M Class A and 10M Class B operations/month; excess $0.015/GB-month, $4.50/M A and $0.36/M B; egress free | $0 incremental under limits; gated downloads/cache misses still count operations |
| [Queues](https://developers.cloudflare.com/workers/platform/pricing/#queues) | Paid includes 1M operations/month, then $0.40/M; normal message delivery typically write+read+delete | Bootstrap roughly 11,343 operations before retries; comfortably within allowance if not already used |
| [Workflows](https://developers.cloudflare.com/workflows/reference/pricing/) | Requests/CPU share Workers; paid includes 500k steps and 1GB-month state; step/storage overages apply | Not selected initially; do not assume always free |
| [Jev 1.14](https://docs.typesafe.ai/models) | $0.042/M **input** tokens; output tokens free | At 8,000 total billed input tokens/repository: `3,781 × 8,000 / 1,000,000 × $0.042 = $1.270416` for one full pass |
| Description provider | Not yet chosen; separate from Jev | No validated estimate; use an explicit pilot cap and price the full run before activation |
| Access, DNS and domain | Existing account/identity configuration unknown | Validate plan eligibility and existing subscription; no new domain purchase proposed |
| Workers AI / Vectorize | Optional | Disabled; no budget assumed |

Jev's average-token assumption must include all billed question/state processing and retries; use actual `usage.input_tokens`, not the number of characters in a README. At the proposed 16,000-token maximum per repository, a single full pass is about $2.54 before retry exposure. A $3 bootstrap cap can stop before every record completes if retries exceed the allowance. Incomplete enrichment must remain usable with upstream descriptions and prior valid labels.

## Proposed budget to approve separately

- Monthly target ceiling: **$15 total incremental project spending**: Cloudflare $10, Jev $2, descriptions $3.
- One-time enrichment pilot/bootstrap: **$6 additional**, split $3 Jev and $3 descriptions. The description portion is a cap, not an assertion that an unspecified model can complete the catalog for $3.
- No semantic services, extra vendors or account upgrades beyond this proposal without a revised estimate and approval. Initial code defaults keep all AI providers disabled and budgets at zero.

Application job budgets enforce daily/monthly reservations atomically and stop new calls at their caps. A failed/timed-out provider request may still be billable; count conservative reservations until reconciled. Bound requests, attempts, input/output tokens, concurrency and manually approved backfill size in addition to dollars.

Cloudflare's project estimate is **not** a provider-enforced aggregate hard cap. Monitor D1/R2/Queues and Workers usage separately, alert before the target, and shed optional traffic/work when necessary. Current Workers documentation describes an account-wide invocation spending limit that excludes the subscription and other products and can interrupt unrelated Workers. Do not set it on the maintainer's account without reviewing that impact. A multi-product $15 guarantee cannot be claimed from a Workers setting alone.

## Separate decisions

### Private admin staging estimate (December 5, 2026)

The proposed first hosted check uses one private Worker and two empty D1 databases, with no queues, R2 upload, provider calls or scheduled jobs. [Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) includes 100,000 requests/day with a 10ms CPU limit; [D1 Free](https://developers.cloudflare.com/d1/platform/pricing/) includes 10 databases, 5M rows read/day, 100,000 rows written/day and 5GB total; [Zero Trust Free](https://www.cloudflare.com/plans/zero-trust-services/) supports up to 50 users. Existing account usage shares these allowances. Subject to actual plan eligibility and usage, this small staging check may cost $0 incremental. Verify JWT/query CPU behavior on the selected plan; local tests do not establish that it fits the free CPU limit. No upgrade is authorized if it does not. Paid-account usage can incur overages under the rates above. Account usage, MFA provider configuration, jurisdiction and backup/retention requirements remain unverified; see [STAGING.md](STAGING.md).

### Approval gates

| Gate | Concrete decision |
| --- | --- |
| Architecture | Review ADRs and authorize the next isolated implementation slice; no production mutation implied |
| Governance/CI | Review protected paths, branch rules, PR checks and deployment identities before any policy/workflow change |
| Staging provisioning | Confirm Cloudflare account, resource isolation, region/data constraints and expected Cloudflare cost |
| Provider activation | Approve actual vendor/model, configured budget, limited pilot, retention and data handling |
| Publication cutover | Approve exact release/snapshot, domain/base path, rollback evidence and handover from legacy sync |

No approval is inferred from a timeout, a draft PR, a successful test or an AI-generated review. The maintainer's brief explicitly requires architecture review/authorization before changing existing workflows or production, budget approval before billable third-party integration, and explicit production cutover acceptance.
