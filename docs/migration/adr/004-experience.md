# ADR 004: discovery, editorial integrity and publication experience

Status: **proposed**; no website, logo, generated descriptions or personal recommendations have been published.

## Public experience

Design an editorial software field guide: clear typography, dense but readable repository entries, visible provenance and meaningful human notes. Avoid stock SaaS hero cards and fictitious testimonials. Commission an original logo and banner during the UI milestone, with accessible text alternatives and asset provenance; do not substitute a fabricated screenshot for a staging site.

Evaluate an additive `/open-source/` base path or `awesome.alecakin.com` subdomain after confirming the actual domain configuration. Keep base path and origin configurable for asset URLs, API routes, canonical metadata, feeds and sitemap. Domain ownership is not inferred solely from the GitHub profile link. No unrelated personal-site redesign is required.

Core views: full-text discovery with shareable URL filters; category/capability pages with useful editorial explanation; repository details with upstream facts, generated summary labels, discovery date and evidence-backed related projects; recent discoveries; hidden gems; research collections; featured collections and task toolkits. Empty personal-recommendation sections should say no recommendations have been authored rather than populate themselves from stars.

Use server-rendered or static meaningful content with progressively enhanced interactions. Filters, pagination and ordinary discovery work without an account. Index selected substantial category/editorial pages; noindex arbitrary query combinations to avoid thin SEO pages. Canonical URLs and sitemaps describe actual eligible published content. Publish RSS, Atom and JSON Feed from the same snapshot as the website and GitHub exports.

Desktop and mobile layouts, dark/light themes, visible focus, accessible contrast, reduced-motion behavior, semantic landmarks and labeled controls are required. Keyboard search opens with `/` or a discoverable modifier shortcut, Escape closes it, and focus returns predictably. Do not intercept shortcuts inside inputs. Validate at 320px, tablet and desktop widths, with keyboard-only navigation, automated axe checks and a human screen-reader pass. Target WCAG 2.2 AA; measure instead of declaring compliance from a component library.

Proposed performance gates: accessible static shell, no model calls on discovery, staged load-test search p95 below 300ms at the documented workload, and mobile Lighthouse performance/accessibility measurements with the test environment recorded. Scores are evidence, not universal latency guarantees.

## Search and ranking

Use D1 FTS5 over public names, descriptions, human public notes, capabilities and topic labels, joined to deterministic filters. Parameterize queries and parse bounded tokens into an allowed FTS grammar; do not concatenate arbitrary user syntax or SQL identifiers. Limit queries to 256 characters/12 terms, results to 50/page and bounded cursor pagination; apply rate limits and time budgets. Facet counts must use the same snapshot and visibility rules as results.

Default ranking: exact repository/name matches first, then weighted lexical relevance (name/capability above description), followed by a modest freshness tie-break and stable repository-ID tie-break. Popularity is an explicit sort option, not a quality score. Offer discovery date, upstream update date and stars; explain that updates are activity, stars are attention and neither proves fitness or safety. Manual recommendation status is a filter with human provenance, not a model-derived relevance signal.

A proposed hidden-gem view selects eligible repositories below 500 stars with useful source metadata and matching capabilities, then uses relevance and discovery freshness. It is a discovery heuristic, sensitive to age/domain bias and metadata quality, not a statement about software quality or personal endorsement. Publish the formula/threshold and revise only with documented evaluation. Emerging scores and graph exploration are deferred until historical data and use cases justify them.

Initial search evaluation: at least 30 human-judged technical queries across domains and artifact types (for example, local vector search, Rust terminal UI, SBOM generation, reproducible Python environments and offline speech recognition). Propose nDCG@10 and precision@5 at least 0.80; include exact-name, synonyms, ambiguous queries, unsupported filters, empty results and malicious input. Report dataset/judgment provenance and failures. Optional hybrid retrieval must improve these results without degrading deterministic filters; use precomputed public embeddings, never per-query paid enrichment.

## Editorial authority and admin

Store these exact statuses: **Discovered; Evaluating; Personally tested; Actively using; Personally recommended; Previously used; No longer recommended.** Importing a star may create only Discovered. Every transition to another status requires an authenticated authorized human action, actor identity, timestamp and audit event. Models and ingest/enrichment service principals cannot assign them, even when README text claims an endorsement. An author saying "recommended" upstream is not the maintainer's recommendation.

Admin supports public notes/reviews, clearly separate private notes, featured collections, toolkits, exclusions, manual taxonomy overrides, previewed diffs and conflict-aware saves. Status and editorial edits are revisioned; undo creates an audit revision. Private notes stay in the separate notes database and never enter export/search/embedding/publication paths, telemetry payloads or build fixtures. Test secret canaries across every public serialization path.

The dashboard must expose last successful sync; current public count; added/changed/not-seen/revoked counts; classification coverage and low confidence; pending/failed enrichment and dead letters; GitHub rate limits; reserved/actual AI tokens and cost; current snapshot and hashes; separate website/GitHub publication states; validation and relevance regressions. Retry/backfill actions are bounded, authenticated and idempotent. Rollback requires a preview of the target release and current revocations plus maintainer authorization.

## GitHub and attribution

The initial README redesign adds an original banner/logo, project purpose, website navigation, actual snapshot statistics, relevant build/data freshness badges, methodology and attribution while retaining legacy sections. Never add a passing badge before a check runs, invented usage statistics or an unverified personal claim. Generate specialized Awesome Lists, public schemas and versioned machine-readable exports from the same validated snapshot.

Maintain attribution to upstream repositories, `starred`, the maintainer and contributors; preserve CC0 on the catalog and each upstream license fact independently. Add `CITATION.cff` only after verifying maintainer name, release metadata and chosen citation details. ORCID is optional and omitted until verified. Prefer a provenance-documented star-history source; the official API now documents repository star-history endpoints, whose access/behavior needs validation before use. A chart must not invent historical counts from today's total.

Future read-only API/MCP, relationship graph, alternative finder and trend views consume the same versioned public DTOs. Additional discovery sources require explicit authorization and source attribution; architecture compatibility is not authorization to ingest them now.
