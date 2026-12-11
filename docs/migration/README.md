# Awesome Rainmana 2.0: migration review packet

**Status: audit complete; the maintainer authorized isolated implementation after review. Production cutover and paid-provider activation remain unapproved.**

The [governance bootstrap](GOVERNANCE.md), [isolated ingestion/import runbook](INGESTION.md), [ontology/evaluation runbook](ONTOLOGY.md), [README/enrichment runbook](ENRICHMENT.md), [local snapshot/export runbook](SNAPSHOTS.md), [discovery interface runbook](DISCOVERY.md), [eligibility investigation](ELIGIBILITY.md) and [authenticated review runbook](ADMIN.md) describe subsequent implementation and evidence. The baseline below remains an immutable audit checkpoint. The maintainer merged PRs #1–#9; PR #4 integrated the reviewed foundation after the earlier stack merge order left it outside master. Authenticated eligibility review continues from merged master on a separate branch.

PR #10 is now merged. The next [private staging preparation and handoff](STAGING.md) packages the admin for account-specific setup; hosted resources and real login remain pending. Scheduled catalog updates on master are preserved when starting new implementation branches.

Audit date: November 29, 2026 (America/Boise). Machine evidence uses UTC on November 30.
Baseline: [`f38425036651bb04fabdf39d94c243032552cab1`](https://github.com/rainmana/awesome-rainmana/commit/f38425036651bb04fabdf39d94c243032552cab1).

The public repository remains `rainmana/awesome-rainmana`, on `master`, with its original seven files unchanged. The original audit packet added documentation, evidence and an offline inventory utility. Subsequent isolated implementation adds a shadow reader/importer and a new PR verification workflow; it does not replace production synchronization, provision hosted infrastructure, purchase services, alter repository settings or publish a website.

## Review order

1. [Read-only audit](AUDIT.md): measured state, existing defects and access limitations.
2. [Preservation and recovery](PRESERVATION.md): baseline accounting, compatibility and the tested local recovery procedure.
3. [ADR 001: platform and trust boundaries](adr/001-platform.md).
4. [ADR 002: identity, ingestion and publication](adr/002-data-publication.md).
5. [ADR 003: ontology, Jev and descriptions](adr/003-enrichment.md).
6. [ADR 004: discovery and editorial experience](adr/004-experience.md).
7. [Costs and approval boundaries](BUDGET.md).
8. [Milestones, governance and acceptance evidence](ACCEPTANCE.md).

## Evidence

The [baseline directory](baseline/f384250/) contains:

- `manifest.json`: all seven original paths, Git blob IDs, byte lengths and SHA-256 hashes, tree/commit identity and counts.
- `repositories.jsonl`: 3,787 unique repository references, including 3,781 catalog entries and six supporting-only links. A legacy ID is an inventory key, not a GitHub repository ID.
- `occurrences.jsonl`: every reference with source file, line, column, section, original URL and line hash; duplicate topic appearances remain traceable.
- `anchors.json`: original headings and exact fragment-link targets, including existing malformed targets.
- `github-evidence.json`: repository metadata, branches, workflows and recent runs, including unsuccessful settings reads.
- `public-stars.jsonl` and `public-stars-evidence.json`: an official API traversal, public-only projection, stable IDs, star timestamps and page provenance. Nonpublic records are excluded before serialization.
- `identity-crosswalk.jsonl`: every baseline reference mapped to current public identity or an explicit unresolved state.
- `verification.json` and `SHA256SUMS`: actual checks and artifact integrity.

The full-history Git bundle and original-tree tar are local recovery artifacts, deliberately outside the source tree. Their hashes and restoration instructions are in [PRESERVATION.md](PRESERVATION.md). Before relying on them operationally, retain verified copies in maintainer-controlled backup storage; this workspace is not durable off-site storage.

## Reproduce the offline inventory

From a full clone containing the baseline commit:

```sh
python docs/migration/tools/baseline.py \
  --commit f38425036651bb04fabdf39d94c243032552cab1 \
  --output docs/migration/baseline/f384250 --verify
python -m unittest discover -s docs/migration/tools -v
```

Without `--verify`, use a new output directory. The utility refuses to overwrite an existing directory and only reads immutable Git blobs, never the changing working tree. It does not execute the legacy generator. Inventory fixtures cover duplicate references, supporting links, URL host checks, suffix handling and legacy fragment preservation. They are not ingestion or privacy tests for a future platform.

## Authorization boundaries

The maintainer's instructions to continue authorize isolated ingestion and ontology/evaluation implementation, labeling preparation and additive verification. They do not authorize agent merges, production cutover, paid-provider activation or domain routing. Policy changes remain independently reviewable before maintainer merge. Human labels and measured classifier quality must come from actual review/evaluation, not generated fixtures.
