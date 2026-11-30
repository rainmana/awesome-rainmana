# Read-only repository audit

Observed November 29, 2026 (America/Boise); UTC timestamps are retained in the evidence. All Git measurements are pinned to `f38425036651bb04fabdf39d94c243032552cab1`.

## Repository baseline

| Property | Observed value |
| --- | --- |
| Repository / stable ID | `rainmana/awesome-rainmana` / `752133291` |
| Visibility / default branch | public / `master` |
| Stars / forks / watchers | 47 / 4 / 1 |
| Reachable commits | 2,506 |
| Remote branches / tags at capture | `master` / none |
| Tracked files | 7 |
| License | CC0-1.0; preserve `LICENSE` verbatim |
| Pages / homepage | Pages disabled; repository homepage empty |
| Open PRs / releases at capture | none / none |
| Contributors reported by GitHub | `rainmana` (6 commits), `github-actions[bot]` (2,500) |

Source: [GitHub evidence](baseline/f384250/github-evidence.json), [Git manifest](baseline/f384250/manifest.json). Counts are observations, not promises that social metrics remain constant. Retaining repository identity/history protects continuity; Git backups do not contain GitHub stars, forks, permissions or settings.

## Catalog coverage

| File | Catalog appearances | Unique catalog entries | All unique repository references | Headings | Fragment links |
| --- | ---: | ---: | ---: | ---: | ---: |
| `README.md` | 3,781 | 3,781 | 3,787 | 96 | 93 |
| `topics.md` | 8,868 | 3,781 | 3,787 | 347 | 344 |
| `REPO_CATEGORIES.md` | 0 | 0 | 0 | 1 | 0 |

Both legacy lists contain the same 3,781 catalog identities. The union is not the sum of the tables. Descriptions and attribution add six supporting-only repository references; those are preserved separately rather than silently turning them into discoveries. Every reference has an occurrence ledger. Original text remains reconstructible from the pinned Git blobs and tar.

The official stars API was traversed through all 38 pages with the star timestamp media type. **All 3,781 baseline catalog names match 3,781 distinct public GitHub repository IDs; no baseline catalog entry is missing.** Eight nonpublic records returned by the authenticated endpoint were excluded in memory; none of their identifiers, names, descriptions or timestamps were serialized. This is a concrete reason to require explicit visibility checks even for `/users/{username}/starred`.

The traversal is complete at the HTTP pagination level, not an atomic server snapshot. No duplicate public IDs occurred. The exact agreement with both pinned legacy lists is strong audit evidence, but a production reconciler still needs drift detection and repeat observations before changing star/removal state. A URL-to-ID match today does not resolve every possible historical rename or name reuse.

## Existing synchronization and defects

| Finding | Evidence and implication |
| --- | --- |
| Main sync active twice daily | `schedules.yml` uses `0 */12 * * *`; installs unpinned `starred`; writes language and topic lists in separate operations. Latest inspected run [46328073125](https://github.com/rainmana/awesome-rainmana/actions/runs/46328073125) succeeded. Scheduled time is not a guarantee of exact execution time. |
| Weekly categorization active | `categorize-repos.yml` runs Mondays at 00:00 UTC. Latest [46328567041](https://github.com/rainmana/awesome-rainmana/actions/runs/46328567041) reported success despite the empty category output. |
| Link parser is broken | `scripts/generate_repo_categories.py:26` double-escapes a raw regex; extracting and evaluating the literal against a normal GitHub URL returns no match. No provider call is needed to reproduce it. |
| Suffix removal corrupts names | Line 41 uses `rstrip('.git')`, which strips a character set: `digit` becomes `d`, `widget` becomes `widge`, and `git` becomes empty. |
| Destructive publication can appear successful | Lines 88–95 overwrite `REPO_CATEGORIES.md` even with zero parsed repositories and print success. No minimum-count, identity or last-known-good checks exist. |
| Existing workflow allows force-with-lease | `categorize-repos.yml:41` specifies `--force-with-lease`. This predates the migration and conflicts with the requested future policy. It was neither exercised nor changed by this audit. |
| Provider failures are hidden | Legacy `openai.ChatCompletion.create` plus unpinned `openai` is compatibility-sensitive. All exceptions become `other`; there is no cache or prior-classification retention. Actual installed SDK/version and provider execution were not validated here. |
| Network and dependency limits absent | Metadata requests have no explicit timeout/retry policy; packages are unpinned; action references are mutable version tags; no explicit workflow permissions or concurrency controls are declared. |
| No repository-owned PR verification workflow | Both workflows only support schedules/manual dispatch. No lint, test, build, privacy or preservation checks run on PRs. |
| Governance absent locally | No `AGENTS.md`, `CODEOWNERS`, security policy, dependency lockfile, deploy configuration, schemas or tests existed among the seven tracked files. |

These are audit findings, not authorization to modify the active jobs. Remediation belongs in separately reviewed PRs after architecture authorization. Adding a new workflow is also a reviewable policy change, not an implicit part of this packet.

## Settings and unknowns

The branches endpoint reports `master.protected=false`; the rulesets endpoint returns an empty list. The integration receives 403 for branch-protection details and both Actions permission endpoints. Therefore detailed protection settings, inherited policy and effective token defaults are **not verified**. No access escalation or settings mutation was attempted.

Cloudflare account, existing DNS/routes, account-wide usage, Access identity configuration and backup destinations have not been inspected. The public GitHub profile links to `https://alecakin.com/about/`, identifying a candidate personal domain, not permission to change its DNS or pages. ORCID is unverified and will not be invented.

## Governance precedent consulted

[Sweep agent rules](https://github.com/rainmana/sweepio/blob/df43c894886d10c23ebc89dcb15bd4a95e3317b3/docs/AGENT_RULES.md) and [VetMesh operating rules](https://github.com/rainmana/VetMesh/blob/abe4b7d63209a4705cda00ce0124b2d5c7787ab4/AGENTS.md) establish small complete slices, documented trust boundaries, evidence, provider interfaces, durable decisions and human authority. These are precedents; their product-specific rules are not transplanted into this repository. The explicit branch/PR/CI/independent GitHub Codex review requirements come from the migration brief.
