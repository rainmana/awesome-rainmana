# Read-only discovery interface

Implementation contract, based on merged master `5591539`:

- Add `apps/web` as an Astro/Cloudflare SSR interface at `/open-source/`, with a configurable base path, server-rendered search/filter/pagination and repository detail pages. Keep source text escaped, Discovered status explicit, and unavailable/empty/error states useful without JavaScript.
- Add `packages/search` and a separate public-only D1 index with bounded FTS5 queries, deterministic sorting, snapshot-bound cursors and consistent facets. Stage and validate an index before activation. Apply current freshness/revocation guards to results, details and responses; no private notes, provider secrets or raw historical exports bind to the web app.
- Preserve the unresolved-404 eligibility hold. The default catalog stays unavailable until an eligible release exists. Use an explicit, isolated fictional sample catalog for design and browser verification; never relabel fixtures as the real catalog or weaken the baseline gate.
- Add original vector identity assets, responsive light/dark styles, keyboard search/focus behavior, accessible forms and a methodology page. No authored recommendations, evaluated classifications or human search-relevance scores are invented.
- Provide local build/preview commands without hosted provisioning, production routes, publishing authority or paid providers. Verify the Astro adapter in local workerd, D1 search/privacy failures, non-JavaScript navigation, desktop/mobile layouts and automated accessibility. Record limits including pending human screen-reader/search evaluation and hosted performance evidence. Request independent Codex review on the final PR head.

## Local commands and isolation

Use Node 24 and the committed npm lock. From the repository root:

```sh
npm ci --ignore-scripts
npm run verify
npx playwright install chromium
npm run test:browser

# Explicit fictional design preview, isolated from the real catalog:
npm run web:sample:build
npm run web:sample:preview
```

Browse `/open-source/` on port 3000. The preview command stays in the foreground; stop it with Ctrl-C before the browser suite, which owns that port. System Chromium at `/usr/bin/chromium` is reused locally when available; CI uses Playwright's installed Chromium. CI installs required system libraries with `playwright install --with-deps chromium`. In restricted Cloud workspaces, set `XDG_CONFIG_HOME=/tmp/rainmana-config` and use a writable npm cache. Astro telemetry and Wrangler metrics are disabled by the package scripts.

The build is SSR and contains no catalog dataset in client assets. `RAINMANA_BASE_PATH` defaults to `/open-source`; set the same value for build and preview to change it. `RAINMANA_PREVIEW_HOST` optionally allows one exact owner-preview hostname. Do not use a wildcard host. No canonical URL, sitemap, feed route, hosted binding or domain is asserted. All HTML responses are noindex and no-store, including errors. Production SEO and feed integration wait for an eligible publication and approved host.

Default builds/previews use `.local/web-catalog/v3/d1`. Explicit sample builds/previews use `.local/web-sample/v3/d1`; `RAINMANA_DATA_MODE=sample` selects it. These databases share only a deliberately invalid hosted UUID in the local-only Wrangler configuration. The writer rejects mixing sample and catalog versions in either database. The sample banner and project-detail labels derive from the stored index kind, not a browser flag; fictional projects never link to purported upstream repositories. Refresh a sample after 24 hours by rerunning its build command.

```sh
npm run web:status  # refresh restrictions and unknown-absence holds, report readability
npm run web:index   # import only LocalReleaseStore.current(); fails if withdrawn
npm run web:build
npm run web:preview
```

Real import reads the guarded release ledger, refreshes shadow restrictions and unexplained historical-absence holds into the search database, validates the snapshot, and rechecks eligibility and the release after indexing. A withdrawn source clears the search head. It never reads raw historical export files. Current real import returns `ELIGIBLE_RELEASE_REQUIRED`: two unresolved 404 holds remain; the historical release also exceeds the freshness window. See [eligibility checks](ELIGIBILITY.md) for the newer source investigation. There is no hosted publisher or live cross-database revocation service. This CLI is a local bridge, **not production revocation propagation**; hosted activation must wire ongoing restrictions into the public index before deployment is accepted.

## Read boundary and search contract

`apps/web` binds only `CATALOG_DB`, a public projection. It has no ingestion, editorial/private notes, provider or publication-ledger binding. Routes accept GET/HEAD; mutations return 405. There are no admin endpoints. Sessions are disabled and images pass through, avoiding automatically provisioned KV or image services.

The trusted offline writer validates the snapshot's schema, hash, visibility freshness and public membership. It stages rows and FTS5 entries before setting a ready version. Activation compares the head revision and eligibility epoch, forbids rollback to older source observations, and refuses unexplained losses. Only an explicit sticky revocation permits a previously indexed ID to be excluded. A failed activation preserves the prior head. Sample and real databases stay separate.

Readers use one version for rows, counts, facets and BM25 corpus statistics. Each snapshot owns an FTS5 virtual table named only from its validated SHA-256 ID; candidate writes cannot alter the active snapshot's rankings. Ready FTS tables are immutable. The local rehearsal retains historical tables; hosted retention/garbage collection must account for table and storage growth before deployment. A current revocation matching any indexed repository withdraws the entire version. The minimum source/visibility observation expires after 24 hours. Each DTO is strictly parsed, identity-checked and hash-checked before rendering. Search/detail reads recheck the head/epoch, and middleware buffers the rendered HTML and checks it again before returning it. Source text is escaped by Astro; no raw README HTML, generated descriptions, private notes or endorsement fields enter this slice.

Search permits at most 256 characters and 12 Unicode word tokens, transformed into quoted prefix terms joined by AND. Raw FTS operators and SQL identifiers are not accepted. Filters and terms bind as SQL parameters. Sort is a fixed allowlist: exact-name/weighted FTS relevance, discovery date, update date or GitHub stars, with stable numeric-ID ties. Without query terms, relevance uses discovery date. This is lexical search, with no model calls or embeddings.

Pages contain 20 results, offsets are bounded to 9,980, and cursors bind the query plus snapshot hash. They are validated navigation tokens, not authorization credentials. A changed query or snapshot returns a restartable 409. Malformed filters/queries return 400, absent projects return 404, no matches return 200, and unavailable catalog/runtime failure returns 503. Facets respect query/activity and the other facet, so users can switch the selected dimension; language options are capped at 200 and topics at 50. The selected option is retained even outside those caps.

Middleware caps URLs at 2,048 characters and rendered bodies at 256 KiB, bounds each asynchronous read/render phase to two seconds, and applies an isolate-local 240-request/minute backstop without storing client IPs. This is not a distributed rate limit; request concurrency/load, edge throttling and production D1 costs still need staging validation. CSP restricts scripts/styles/assets to self and forbids embedding; the small theme/keyboard script is external. No service worker or catalog cache is installed.

## Interface, assets and verification

The interface has native GET forms, link pagination, explicit descriptions/provenance, Discovered status, no authored endorsements, light/dark themes, visible focus, a skip link, `/` search focus and Escape focus restoration. Topic links are upstream labels; categories, capabilities, personal recommendations, hidden gems, editorial collections, feeds, administration and generated summaries are subsequent slices requiring their actual data/authority.

`rainmana-mark.svg`, `field-lines.svg` and the arrow SVG component are original vector artwork authored for this change under the repository's CC0 license. They use no third-party logos, copied project artwork, generated screenshots, web fonts or external asset hosts. The brand remains real; all sample project identities/statistics are fictional. Screenshots in ignored `.artifacts` are actual Chromium captures, not illustrations of an unbuilt site.

`tests/search.test.ts` exercises actual Miniflare D1 FTS5, query bounds, ranking, combined/disjunctive filters, pagination, stale cursors, revocations, freshness, schema/identity corruption, loss protection and a revocation racing a read. `tests/browser/discovery.spec.ts` runs the built Astro Cloudflare worker, not a mocked page: native/no-JS flows, keyboard/theme persistence, 320/768/1440px overflow checks, axe WCAG 2/2.1/2.2 A/AA tags, useful error states, HTTP protections, stale/revoked data, hostile upstream markup and private-field failure. Browser fault injection is hardwired to the fictional database and restores its rows afterward.

See [the executed verification receipt](evidence/discovery-interface.json). Automated axe results are not a declaration of WCAG compliance. Human screen-reader review, human relevance judgments (including synonyms), full-corpus p95/load tests, mobile Lighthouse measurements and hosted rollback/revocation/SEO checks remain pending. The 150-example classification corpus remains unlabeled; no classifier or real search-quality scores are claimed. The verification workflow changes and local binding configuration require maintainer review before merge under AGENTS.md.
