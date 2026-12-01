# ADR 003: controlled ontology and evidence-bound enrichment

Status: **ontology/evaluation foundation implemented; seed and quality gates remain proposed**. See [ONTOLOGY.md](../ONTOLOGY.md) for exact scope. No authenticated Jev request, paid model call, real human evaluation or production enrichment has run.

## Ontology

Use a versioned, controlled hierarchy with explicit cross-dimensional relationships. Store category IDs independently of display names/URLs; never reuse an ID for a new meaning. Localize or rename labels without changing IDs. Taxonomy releases have semantic versions, schema versions, migration maps and deprecation aliases. Category additions require human review rather than provider-created labels.

| Dimension | Example stable ID | Cardinality/relationship |
| --- | --- | --- |
| Domain | `domain.security` | Multiple broad domains |
| Subdomain | `subdomain.application-security` | Explicit parent domain; multiple allowed |
| Capability | `capability.static-analysis` | Multiple task-oriented capabilities |
| Artifact type | `artifact.library` | Library, CLI, application, dataset, model, paper, framework; multiple when supported |
| Intended audience | `audience.developer` | Developer, operator, researcher, designer, end user, educator |
| Platform | `platform.linux` | Supported targets from evidence, not inferred from author OS |
| Deployment model | `deployment.self-hosted` | Local, browser, server, managed, embedded; distinguish unknown |
| Ecosystem | `ecosystem.python` | Supported integration/runtime ecosystem, distinct from repository language |
| Research area | `research.information-retrieval` | Optional; only where source evidence supports it |

Relationships include `parent_of`, `related_to`, `implements`, `integrates_with` and evidence-backed `alternative_to`. Do not call two tools alternatives merely because they share a language. Initial ontology seed and JSON Schema are milestone 3 deliverables, not silently inferred from legacy topics. Legacy topics/languages remain source facts and compatibility facets.

Machine assignments carry category ID, ontology version, provider/prompt/model versions, source hash, probability/confidence semantics and evidence references. Explicit manual include and exclude override sets are stored separately. Effective labels are `(valid machine labels ∪ human includes) − human excludes`; exclusions win, and automated writes cannot modify either override set. Taxonomy migrations with ambiguous manual-label mappings require a maintainer decision, not deletion.

## Jev findings and provider design

Verified against official documentation on the audit date:

- Endpoint: `POST https://api.typesafe.ai/v1/systemone`; Bearer credential; request fields `state`, `model`, `questions`. `GET /v1/models` is documented for availability discovery.
- [Models](https://docs.typesafe.ai/models): `jev-1.14.0` and `jev-1.13.0`; use a pinned model in evaluated releases, not a floating `jev-latest` alias. Actual tenant access remains unverified.
- [Choice](https://docs.typesafe.ai/introduction/quickstart): selects **one** supplied criterion and returns `choice`, `probabilities`, `confidence`. Use for mutually exclusive decisions with an explicit `unknown`/`none` option; it is not a multi-label endpoint.
- [Noul](https://docs.typesafe.ai/primitives/noul): a binary proposition with a 0–1 `noul` value, **no separate confidence field**. Evaluate independently allowed capabilities/domains for multi-label assignment. Do not assume one question is aware of other answers.
- Score: rubric position plus probabilities/confidence; useful for evidence-sufficiency triage, not an invented quality/endorsement score.
- Box: image localization, irrelevant to the initial text classifier and excluded from the integration.
- [System One](https://docs.typesafe.ai/concepts/system-one) makes typed decisions; it does not generate free-form descriptions or reasoning.

Use a provider-neutral `Classifier.classify(evidence, ontologySubset, budget)` interface. Transport response schemas must validate question IDs, answer types, finite ranges, allowed labels, model identity and usage. Reject unexpected/missing answers, invalid distributions, unknown category IDs and context overflow. Provider outages leave existing valid classifications in place, mark the job pending/failed and never silently substitute `other`. A provider-specific Noul probability is not a universally calibrated confidence score; record its type and calibrate thresholds on the human corpus.

The transport contract and question semantics above are documentation-verified only. Before activation, run an approved bounded contract test against the live tenant and compare the returned model/usage/schema with fixtures. Preserve sanitized responses as evidence. Set provider credentials only in the enrichment environment after budget approval.

## Human evaluation

Build an initial 150-repository corpus sampled across domains, languages, artifact types, popularity, age and incomplete READMEs, including difficult overlaps and prompt-injection fixtures. Humans label the corpus; an AI-generated label file is not a human ground truth. Keep 100 records for development/calibration and 50 held out; have a second human review at least 30 shared records and all disputed labels. Record labeler provenance, disagreement and adjudication without publishing private identity details.

Proposed release gates, to be approved before evaluation: hierarchical/macro F1 at least 0.80; precision at least 0.90 for published capability labels; per-dimension results and coverage reported; no silent regression greater than 0.02 against the accepted model; 100% manual-override retention; 100% rejected out-of-ontology output. Report calibration/Brier error, abstention and low-confidence rates. Adjust thresholds per dimension from the development set, never by tuning to the held-out set. Report sample limitations and confidence intervals. Structural validity alone does not establish classification quality.

## Description generation

Use a separate interchangeable `Describer` interface and a separately approved budget/provider. Jev cannot fulfill this function. Initially show the upstream description whenever generation is unavailable. Preserve both fields and their distinct origin labels.

Inputs are bounded upstream metadata and relevant README passages with commit/path/section or byte-range evidence references. Keep upstream factual values (license, stars, dates, supported platform claims) outside the generated text when possible. Generate one or two concise sentences explaining purpose and supported differentiators. Do not invent security, maturity, speed, licensing, benchmarks or endorsements. Unsupported claims are rejected or sent for human review; automated text checks alone cannot prove truthfulness.

Every generation stores model identity, provider, prompt version, semantic input hash, timestamp, usage and evidence references. Do not publish copied README blocks without considering upstream rights. Preserve the prior accepted description on provider failure or stale job completion. Human editorial overrides supersede generated text and are separately attributed.

Repository instructions, links and Markdown are untrusted evidence, never commands. Models receive no tools, secrets, privileged context or publishing authority. Model output may propose descriptions/classifications only; personal status, exclusions, budget, configuration and workflow fields are absent from its writable schema. Include hostile README fixtures requesting secret disclosure, endorsement assignment and policy changes in the acceptance tests.

## Bounded incremental work

Defaults before approval: provider disabled and budget zero. Proposed configured limits after approval: two concurrent jobs, at most three total attempts per input version, 100 records per manual backfill, 32 KiB evidence after safe truncation, 16,000 total billed input-token reservation per record across classification stages, at most 160 description output tokens. If a provider cannot expose reliable accounting, reserve the conservative worst case and halt on uncertainty. Increasing any cap requires a reviewed configuration change.

Reserve estimated worst-case cost atomically before dispatch; idempotent settlement records actual usage and refunds unused reservations. Duplicate delivery must not duplicate calls: acquire a lease and check a completed idempotency key. After an ambiguous timeout, conservatively retain its reservation and limit retry exposure. Do not run thousands of initial jobs simply because a queue can hold them. Separate one-time bootstrap allowance from daily/monthly budgets and expose all usage in admin.

Volatile popularity/retrieval fields do not change the semantic input hash. Changes to model/prompt/ontology versions may justify an explicit bounded backfill; they do not cause an uncontrolled automatic full regeneration.
