# Ontology and classification evaluation

This is the milestone 3 implementation foundation: a **draft** ontology, separate machine and human classification stores, provider-neutral validation, a frozen public-metadata sample, and an evaluation harness. Human labeling, ontology acceptance, live Jev contract testing and measured classifier quality remain pending. No paid provider or production publisher is enabled.

## Implementation and trust boundaries

- `ontology/v0.1.0/ontology.json` defines 117 categories in all nine planned dimensions. Definitions are explicit; source languages and topics do not become ontology labels automatically. The seed is a proposal for human review.
- `packages/ontology/` validates identifiers, dimensions, relationships, parent existence, graph cycles and deprecations. `validateEvolution` rejects removal or changed meaning of an existing ID, even across a major release. Label changes preserve IDs. Structural changes require at least a minor release. Retain deprecated tombstones; ambiguous or absent replacement mappings block automatic migration of manual labels.
- `packages/classification/` validates public evidence, its hashes, proposal identity, pinned provider/model/prompt, ontology hash, all nine dimension dispositions, confidence types and evidence references. A referenced passage establishes provenance, not proof that a claim is true. Publication and semantic factuality review are separate gates.
- The machine store receives only its classification D1 binding. The editorial service receives a different D1 binding and a **trusted server-supplied human authorizer**. Caller JSON cannot assert an actor, role, endorsement or private-note field. Revisions use compare-and-swap and preserve an audit history. This is a tested local service boundary, not a deployed Access integration or database credential policy.
- Machine proposals cannot write manual overrides. Failed or stale proposals leave the last accepted revision intact. Changed desired input is visible as `matchesTarget: false`; consumers must not mistake a retained result for a fresh classification. Identical accepted semantic input and recipe do not request another classification. Actual provider expenditure/deduplication leases are milestone 4 work.
- Effective labels include valid machine labels and human includes, then apply exclusions. Excluding a parent suppresses its descendants even when manually included. Overrides remain stored unchanged. Reading overrides under a different ontology fails until an authorized human writes a reviewed migration; the pure migration helper refuses ambiguous mappings.
- The only shipped classifier implementation is `DisabledClassifier`. It has no credential, HTTP transport or enable switch. The Jev wire adapter, budget reservations and approved tenant contract test are still required before live classification. Jev remains the preferred classification engine; it is not a description generator.

No changes are made to the legacy catalog, original scheduled workflows, ingestion schema or production deployment. New SQL migrations describe **two separate** local databases; do not apply the editorial migration to the machine database. Deployment must enforce the same binding separation and configure real human authorization.

## Frozen evaluation packet

`evaluation/v0.1.0/packet.json` contains 150 distinct public repository identities sampled from a completed official GitHub capture: 100 development examples and 50 held out. Twenty development and ten held-out examples require a second independent reviewer. Every item includes its source record, retrieval/visibility timestamps, metadata excerpt and hashes. The packet hash binds membership, split, ontology, evidence and source provenance.

The source capture completed on December 1, 2026 UTC (November 30 in America/Boise): 3,781 public repositories, 38 pages, eight nonpublic/unverified rows excluded. It retained the baseline ID fingerprint and reported one rename and six semantic changes since the previous capture. Private rows and identities are not present in the packet.

Sampling is deterministic, balancing source language, popularity buckets, discovery age, description length/missingness and sixteen frequent source topics. These are **sampling proxies**, not domain/artifact labels. Discovery age is not repository age. The packet contains metadata only: README completeness, difficult cross-domain coverage and artifact-type balance need human triage. If evidence is insufficient, mark the dimension unknown. Before classifier acceptance, revise the corpus with pinned, bounded README evidence and address coverage gaps; do not claim that this preparation already satisfies the full human-evaluation exit gate.

The packet is an internal evaluation artifact derived from public observations, not a publishable catalog snapshot. Historical visibility is not current publication eligibility. If a sampled project becomes restricted, suspend its evaluation use and create a reviewed successor packet; never silently rewrite the old packet or mix reports from different hashes.

## Reviewer workflow

```sh
npm ci --ignore-scripts
npm run verify
npm run evaluation:status
npm run evaluation:labeler
```

The last command builds `.artifacts/rainmana-labeling-v0.1.0.html`. Open that standalone file locally. It has no network requests, account system, persistent browser storage or provider integration. Upstream evidence is rendered as text. A restrictive content security policy pins the inline script/style by hash. The build and source-injection checks run automatically; interactive browser usability validation is not claimed here.

1. Review the seed definitions and proposed metrics before labeling. Start with development examples. Freeze the ontology, prompts, selection thresholds and evaluation recipe before inspecting held-out judgments.
2. Enter a pseudonymous reviewer ID. Choose a repository and review the pinned metadata evidence. Select supported categories per dimension, or explicitly choose unknown. Choose reviewed with no categories only for an evidence-supported negative judgment; a missing claim is not a negative. Classifications do not convey personal endorsement.
3. If an upstream page reveals useful missing evidence, flag it for a new corpus revision. Do not label a claim from a changing upstream page while citing only the packet's metadata. External links are for evidence-gap triage.
4. Confirm the human attestation and save each annotation. **Download before closing**; judgments are held in memory. The downloaded file can be imported to resume. Reviewers should work independently and use distinct IDs. Do not include private notes, names, email addresses or credentials.
5. Merge reviewer files only when dataset and ontology hashes agree; each repository/reviewer pair must be unique. Validate the combined file with `npm run evaluation:status -- /path/to/labels.json`. The strict label schema rejects unsupported evidence and categories. The blank template deliberately fails validation until completed by a human.
6. Every disagreement requires an explicit human adjudication referencing hashes of **all** current source annotations. An amended annotation invalidates the prior adjudication. The labeler does not author adjudications; use the reviewed JSON schema and maintainer process. Human-origin fields are attestations, not cryptographic identity proof. The maintainer must verify provenance before accepting the corpus.

The committed `labels.json` intentionally has zero annotations and zero adjudications. Test-generated judgments exist only in synthetic fixtures and are never copied into the real corpus.

## Scoring and interpretation

```sh
npm run evaluation:score -- /path/to/labels.json /path/to/development-predictions.json
# Only after the recipe is frozen and all human labels/adjudications are ready:
npm run evaluation:score -- /path/to/labels.json /path/to/held-out-predictions.json --allow-held-out
```

Predictions must use the same dataset, split, evidence/input hashes, ontology and pinned recipe. Each dimension has exactly one disposition: positive assignments, an explicit none-applicable answer (`negativeDimensions`), or abstention. Explicit negative answers count as answered, not abstained. Duplicates and cross-split proposals fail. Missing proposals count as abstention and false negatives where human gold is positive. Unknown human dimensions are excluded from scores and their predictions counted separately; they are never treated as negative truth.

Reports include exact micro precision/recall/F1, macro F1 over supported or assessed-predicted labels, hierarchical precision/recall/F1, per-dimension counts, coverage/abstention, inter-reviewer agreement and disagreements. Parent closure is used only for hierarchical metrics. Unused labels do not earn perfect scores. Brier scores and ten calibration bins cover only reported positive provider probabilities; absent probabilities and uncalibrated scores are not silently interpreted as zero. This is not full-label calibration.

Deterministic 200-replicate repository-level bootstrap intervals preserve correlated labels within an example. Sparse results can have unavailable intervals. Report comparisons require identical dataset, ontology, label hash, split and metric version. A macro-F1 drop greater than the proposed 0.02 tolerance is flagged, not waived. Quality gates from ADR 003 remain proposals; no tool result grants release approval.

Tests establish metric arithmetic and failure handling using **synthetic** examples. No real classifier accuracy, precision, calibration, human agreement or release pass is claimed yet.

## Versioning and remaining gates

Generated JSON Schemas live beside the ontology/evaluation artifacts. `npm run ontology:schemas` regenerates them; `ontology:check` verifies them and the full graph/packet invariants. JSON Schema alone cannot enforce graph, cross-file hashes or human provenance. Do not mutate the frozen `v0.1.0` packet: `evaluation:prepare` refuses to overwrite it. Prepare a new reviewed version for changes and call `validateEvolution` when changing a taxonomy.

Next human work: review the proposed categories, triage the development sample, provide real labels and a second reviewer, and adjudicate disagreements. Next provider work: recheck current Jev documentation/tenant access, approve a concrete capped pilot, implement the pinned wire contract and budget reservations, then run development evaluation. Full staging, publication, admin authentication and production cutover remain later milestones.
