# Preservation, compatibility and rollback

## Invariants

Keep GitHub repository ID `752133291`, owner/name, visibility, `master` as the default branch, and all existing history. Never force-push, rewrite history, transfer, recreate or rename this repository. Never push directly to `master`. Do not disable or dispatch the existing production workflows as part of migration testing. No auto-merge policy is authorized.

All seven existing paths have exact blob and SHA-256 checksums in the [manifest](baseline/f384250/manifest.json). The audit branch adds files under `docs/migration/` only. At implementation time, start from a freshly fetched baseline and carry forward intervening scheduled updates; this audit is a fixed historical checkpoint, not permission to replace newer data.

## Complete accounting

Every one of the 3,781 catalog entries must have exactly one disposition in each candidate import: resolved public repository ID; retained historical discovery with documented exclusion/unavailability; or unresolved quarantine requiring review. Alias/transfer evidence may collapse multiple old names onto one ID, but may never discard their legacy references. Supporting links have a separate role. Unknown is not deleted, private or unstarred.

The [identity crosswalk](baseline/f384250/identity-crosswalk.jsonl) joins every historical reference to current public evidence where available. The original inventory remains immutable. Do not use a name hash as the canonical repository identity. Preserve original descriptions, source sections and discovery dates where available; missing dates remain null, with audit `first_seen_at` stored separately.

When visibility changes, retention of historical discoveries does not require continued public display. Keep any needed restricted tombstone separately, suppress current public views and downloads, invalidate affected caches/embeddings, and record a nonidentifying exclusion reason in aggregate reports. Never copy private API content into public audit files, snapshots, fixtures or embeddings.

## Legacy compatibility contract

- `README.md` remains a useful standalone language-organized catalog; add the new introduction without removing its legacy catalog sections in the initial release.
- `topics.md` remains a topic-organized catalog with existing topic headings retained where feasible; publish new specialized lists at additive paths such as `lists/security.md`.
- Keep `REPO_CATEGORIES.md` at its existing path and restore useful generated categories only through the approved replacement publication process.
- Preserve `LICENSE`, generator and workflow paths during parallel operation. Later retirement of a generator should retain a documented compatibility wrapper or clear instructions at the old path, through review.
- Retain original maintainer/contributor and `starred` attribution. Upstream project licenses remain their own; CC0 on this list grants no rights to redistribute upstream README text or logos wholesale.
- Compare raw fragment targets and headings with `anchors.json`; use a GitHub-compatible slugger and rendered-page checks before changing any heading. Existing `#c#`, `#c++` and `#f#` targets are suspicious: preserve legacy sections, fix navigation additively and document unavoidable fragment behavior. A redirect from a web site cannot fix a GitHub README fragment.
- Version public export schemas and include `snapshot_id`, ontology version, source capture and generated-field provenance. Do not rename existing files to make room for the website.

## Backups already created and checked

| Local artifact | SHA-256 |
| --- | --- |
| `/workspace/rainmana-backups/awesome-rainmana-baseline.bundle` | `78096e5d23d7eaa437c4b2696b1c85724d66c94380f1b8d1b6d5b9f6ec4da47a` |
| `/workspace/rainmana-backups/legacy-tree-f384250.tar` | `8b1481d874c75cbfa34dded7bafeaf34b71e4fa86cde9c01354aecbccf721411` |

The bundle contains all 2,506 commits reachable from the captured remote branch. There were no remote tags or additional heads. `git bundle verify` succeeded. An isolated restore fetched the bundle's explicit remote ref, checked out the pinned commit, passed `git fsck --full`, and reproduced the original file inventory. A plain clone did not select the remote-tracking ref; use the explicit fetch below. This finding is recorded rather than claiming the first restore attempt succeeded.

To repeat in a new empty directory (never the production checkout):

```sh
git init /tmp/rainmana-restore-check
git -C /tmp/rainmana-restore-check fetch \
  /workspace/rainmana-backups/awesome-rainmana-baseline.bundle \
  refs/remotes/origin/master:refs/heads/baseline
git -C /tmp/rainmana-restore-check checkout --detach \
  f38425036651bb04fabdf39d94c243032552cab1
git -C /tmp/rainmana-restore-check fsck --full
```

Recompute every manifest hash after restore. Keep an additional verified copy outside this transient workspace before any migration; do not commit the bundle into the repository. The bundle is a disaster-recovery source, never a reason to recreate the public repository. GitHub-hosted social metadata is outside Git and cannot be restored from a bundle.

## Future operational recovery runbook — proposed, not executed

Before cutover, maintain a release ledger linking website deployment ID, schema compatibility range, public snapshot ID/hash, GitHub data commit, ontology version and prior release. Keep at least the current and two previous compatible snapshots and deployment artifacts. Store public candidates/backups in a private R2 bucket; private notes require separate restricted backups, never a public downloadable snapshot.

1. On validation failure, serve the last validated snapshot and stop **replacement** promotion. Existing production sync continues throughout shadow testing. Provider failures stop enrichment only; retain prior valid fields.
2. Before any rollback, apply current visibility/exclusion revocations to the selected snapshot. Do not resurrect data that is now private or excluded. Old downloadable datasets must be withdrawn or regenerated where necessary.
3. For the website, restore the prior compatible Worker deployment and publication pointer; verify detail pages, search, feeds, exclusions, canonical URLs and snapshot hashes. Refresh affected caches. Favor forward-compatible expand/contract D1 migrations; do not run a destructive database downgrade against current editorial data.
4. For GitHub, prepare a **new rollback branch and PR** from current `master`, restoring only approved generated paths from the prior validated release. Reconcile discoveries that arrived after that release. Do not reset the branch or use a force push. Require CI, review and maintainer merge.
5. For a database loss, restore a restricted D1 backup into a new isolated database, replay verified editorial events since the backup, validate it, and switch bindings only after approval. D1 recovery and R2 backup restores must be rehearsed in staging.
6. Record the incident, selected release, revocations reapplied, validation, actual recovery time and data-loss interval. Proposed targets: website recovery within 30 minutes, metadata RPO at most 12 hours, separately measured editorial backup RPO at most one hour. These are acceptance targets, not demonstrated guarantees.

Already-public Git history, third-party caches and previously downloaded datasets cannot be recalled reliably. Respect removals in current publication and avoid adding sensitive data in the first place; do not claim history erasure as a privacy mechanism.
