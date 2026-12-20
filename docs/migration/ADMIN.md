# Authenticated eligibility review

Implementation contract from merged PR #9 (`a8e677d`): a separate admin Worker verifies Cloudflare Access JWTs with a maintained library and an explicit human subject/email allowlist. A private server-rendered queue and case page provide a preview/confirm flow for source-bound human decisions. One-time forms, exact Origin checks, bounded requests, rate limits, optimistic revisions and atomic append-only audit events protect writes. Unknown 404s stay unknown. Decisions are recorded only; publication/search bindings, automatic removals, hold release, hosted resources and production routes are absent.

Affected surfaces: `packages/admin`, `workers/admin`, an additive migration within the private eligibility database, the build script, locked JWT dependency, unit/workerd/browser tests and this runbook. Verify forged/expired/wrong-audience/service credentials, missing authorization configuration, CSRF and replay, stale source/review/revision, concurrent writes, hostile notes, audit integrity and complete separation from public bindings. Use fictional signed identities and records only in tests; do not act as the maintainer on real cases. Obtain independent Codex review and CI on the final head.

## Implemented workflow

The admin is a separate server-rendered Worker at `/admin/eligibility`, with 25 cases per queue page, a case page, a decision preview and an explicit confirmation. It requires no client JavaScript. It displays numeric identities and minimal observations from the private review packet; it does not fetch or display newly private repository metadata. A 404 remains `unavailable`, with no inferred deletion/privacy/unstar reason.

An authorized maintainer can record `retain_hold` or `exclude_from_future_catalog` and a private 10–1,000 character reason. Every event records the authenticated issuer/subject, repository identity, review hash, current source-context hash, timestamp, revision, previous event hash, action, reason and `effect: recorded_only`. The exclusion action records the human's curation decision; it does not establish that the upstream repository was deleted or private. Corrections append another revision. The UI shows the latest 20 revisions; older events remain in the ledger.

The Worker receives only `SOURCE_DB` (the shadow capture database) and `ELIGIBILITY_DB` (the private eligibility/review ledger). D1 bindings technically permit writes; the admin source adapter exposes only the existing read query, and no route performs source mutations. It has **no publication, search, public-note, provider, queue, R2 or GitHub-write binding**. Ingest/enrichment and the public web app receive no admin binding. Existing publication builders do not consume these decisions. Recorded exclusions cannot lift a hold, remove a baseline identity, create an endorsement or publish a replacement snapshot.

## Authentication and request boundary

The implementation follows [Cloudflare's JWT verification guidance](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/), using locked `jose` 6.2.19. Configure these server-side values only after reviewing the Access application and human identities:

| Setting | Required value |
| --- | --- |
| `ADMIN_ORIGIN` | One exact HTTPS origin, without a trailing slash or path |
| `ACCESS_ISSUER` | The actual `https://<team>.cloudflareaccess.com` issuer |
| `ACCESS_AUDIENCE` | The application's 64-character lowercase hexadecimal AUD tag |
| `ADMIN_IDENTITIES` | JSON array of 1–20 verified human `{subject, email}` pairs |

No maintainer identity, application audience, hostname, signing key or token is guessed or preconfigured. Missing/invalid configuration returns 503. Requests must use the configured origin. The app verifies `Cf-Access-Jwt-Assertion` signatures against the fixed issuer's `/cdn-cgi/access/certs`, with RS256 only and required issuer, audience, subject, email, application type, issued-at, not-before and expiration claims. Tokens must have a lifetime of at most one hour and be currently valid. The verified subject **and** email must match an allowlisted pair; service-token markers and non-application tokens are rejected. Unsigned identity headers, caller-supplied actors, cookies alone and query-string tokens do not authenticate a request.

JWKS fetches have a three-second network timeout, a 64 KiB response limit, no redirects, a 30-second unknown-key cooldown and a five-minute cache. No Access JWT is forwarded to the key endpoint. Token headers are limited to 16 KiB. The app retains only a token hash to bind forms to the current authentication session; it never returns or stores the bearer token. Access owns its browser authentication cookie and login flow; this Worker sets no additional session cookie. Hosted acceptance must verify the actual Access policy, secure cookie settings, human login, MFA and revocation behavior. A valid token remains usable until expiry unless the upstream policy blocks it; this local implementation does not claim immediate global session revocation.

POSTs require an exact matching Origin, URL-encoded bodies, no query string and a same-origin Fetch Metadata value when supplied. Forms receive random 256-bit one-use tokens bound to the verified actor, token hash, case, review and revision. Preview replaces the consumed form with a new five-minute confirmation bound to its server-stored command and source context. Confirmation accepts only that opaque token, not editable actor/decision fields. Renewed authentication requires a fresh form. A duplicate confirmation returns the original recorded receipt within its lifetime and does not append a second event or move a newer head backward.

Requests are limited to 2,048-character URLs, 8 KiB bodies and a three-second body-read deadline. Unknown/duplicate input fields fail validation. A persistent counter permits 60 requests per authenticated actor per minute; an isolate-local 240-request/minute backstop limits authentication work. These bounds are not a distributed anonymous edge rate limit. Admin responses are capped at 128 KiB, `no-store, private`, noindex, unframeable and protected by a CSP without scripts, external assets or outbound connections. The `same-origin` referrer policy preserves browser form Origin checks and removes cross-origin referrers. Private reasons render as escaped plain text. Errors expose generic states, never raw SQL/provider exceptions or credentials.

## Source checks and audit transactions

Opening a case, previewing and confirming re-read the latest immutable packet and the latest complete reconciled source. Source/packet freshness must be within 24 hours and not in the future. The run identity, public/history counts and missing-case membership must still match. A new packet, changed restriction, source change, expired confirmation or stale decision revision rejects a pending save.

Within one private-D1 transaction, confirmation checks that its packet is still the newest and its expected decision revision is still current, consumes the preview, appends the event and updates the head. Concurrent conflicting decisions cannot both advance the same revision. Audit-write failure rolls back confirmation consumption. Every history read validates event hashes and the linked revisions it returns. Application routes never edit or delete audit events; hashes are integrity checks within trusted storage, not signatures or protection against a database administrator rewriting the entire ledger.

The source and review databases cannot share a D1 transaction. The source is revalidated immediately before a commit, but can change afterward; an event is a historical decision tied to that context, not a perpetual eligibility grant. Any future application/release process must revalidate the latest source, restrictions, human decision and serving overlays with an appropriate publication fence. This slice implements **recording only**, so a cross-database race cannot release data. Current hold release, applying exclusions, private notes, editorial statuses and production rollback remain separate work.

## Local commands and execution evidence

```sh
npm ci --ignore-scripts
npm run admin:prepare   # additive tables in ignored .local/eligibility-d1 only
npm run admin:status    # counts only; never prints identities, reasons or audit hashes
npm run verify         # includes the admin Worker build and actual-D1 tests
npm run test:browser    # includes signed fictional admin sessions in Chromium
```

`admin:prepare` applies `migrations/admin/0001_reviews.sql` alongside the eligibility migration. It creates no decisions. Preparation was executed against the real local ledger; its decision count remains **zero**, and real export/search reads remain withheld. No real maintainer credential was used, no real case was decided, and the upstream 404 probes were not rerun in this slice. The earlier packet's two unresolved observations remain historical evidence.

The compiled entrypoint is `dist/admin.js`. The integration and browser fixtures run that code in workerd with actual D1, freshly generated RSA keys and an intercepted fictional JWKS endpoint. The browser-only gateway injects a signed fixture assertion outside the application; no bypass or test key ships in the Worker. Browser checks cover native no-JavaScript preview/confirmation, private-text escaping, stale evidence, unauthenticated access, keyboard focus, 320/768/1440px layouts and automated light/dark accessibility. These are local simulations, not a deployed Access application or a human accessibility/security acceptance claim. See the [verification receipt](evidence/authenticated-review.json) and final-head CI/review on the PR.

## Next operational gate

See [private staging preparation](STAGING.md) for the implemented offline bundle command and the account/login handoff. It does not activate a hostname or inspect live Access policy.

No deployment configuration, resource identifiers, route, Access application or login URL ships in this slice. Next, prepare a concrete staging configuration for maintainer approval: separate private databases with migrations, one Access-protected HTTPS hostname, verified human subject/email pairs, a one-hour human-only policy with MFA, disabled request-body/identity logging and private backup/retention controls. Test the real identity-provider flow and origin restrictions before entering actual case decisions. Keep private admin routes, notes, packets and audit records out of public logs, telemetry, model inputs and public exports. Hosted resource creation and activation require the separately reviewed configuration and authorization; this code PR is not production cutover or approval of any repository removal.
