# Public export schema v1

These are schemas, not a published catalog. Generate a local candidate with `npm run snapshots:rehearse`; inspect its ignored `.local/public-snapshots/<snapshot-id>/` directory.

- `snapshot.v1.schema.json`: explicit upstream facts, provenance, statistics and Discovered status. No private notes, README bodies, generated descriptions or human endorsement fields.
- `manifest.v1.schema.json`: the fixed nine-file bundle, raw UTF-8 byte lengths and SHA-256 checksums. The separate `manifest.json` is not recursively included in its own file list.

The snapshot ID is SHA-256 of canonical JSON without `snapshotId`: object keys sort lexically, arrays retain their validated order. `manifestHash` in local receipts hashes canonical manifest JSON; each artifact's `sha256` hashes the exact file bytes, including its final newline. All nine formats embed the same snapshot ID. JSON Schema checks structure; the runtime additionally verifies hashes, identities, statistics, complete discovery coverage and current eligibility.

`README.md`, `topics.md` and `REPO_CATEGORIES.md` inside a candidate directory are replacement **previews**, not writes to the repository root. Language/topic sections retain baseline labels and use explicit collision-checked anchors. They do not claim complete GitHub fragment compatibility or a reviewed README redesign. Category output honestly lists unclassified discoveries while human ontology evaluation remains pending.

RSS, Atom and JSON Feed contain at most 50 recently starred repositories with known discovery timestamps; ties sort by numeric repository ID. Item IDs are stable `urn:github:repository:<id>` values, URLs point to upstream GitHub repositories, and dates describe discovery entries. Unknown dates are omitted from recent feeds rather than invented. Feeds identify the existing GitHub catalog and do not advertise an undeployed website or feed URL.

Local candidate directories and historical D1 rows are restricted working data, not publicly addressable storage. Do not upload them or expose the directory through a static server: current revocations and freshness must be checked through the release boundary. Production publication, cache invalidation, R2, target credentials and data-only PR generation remain unimplemented.
