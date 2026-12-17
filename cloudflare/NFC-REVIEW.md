# NFC migration review candidate (2026-12-15)

Review branch only; no production changes. Based on cloudflare/worker-1.4.0.js and the production source provided by the operator. Do not deploy the old API repository main.

## Files
- worker-nfc-review.mjs: full Worker, including QR compatibility, QR restriction from 2027-02-01 00:00 JST, gated NFC, tag admin, and pending reviews.
- migration-nfc-review.sql: four existing D1 tables.
- migration-nfc-credentials.sql: two NEW additive tables, not yet applied to production D1.
- tests/worker-nfc-review.test.mjs: Node 22 SQLite integration tests.
- ../www/admin.html: QR permissions, pending reviews, tag provisioning, stop/enable, rotate key.

## Contract
POST /checkin-v2 accepts existing nonempty qr_data with no dedicated QR secret. NFC uses checkin_method:"nfc", nfc_uid (14 hex characters), nfc_counter (6 hex characters), nfc_token (64 lowercase hex characters), nfc_source ("ios_background", "ios_reader", "android_webnfc"), existing device_id/request_id/scanned_at/scanned_date_jst, and optional review_protocol:2. All sources are untrusted client assertions: no server-side proof of physical touch is provided by NTAG215. Do not submit a URL navigation as a scan. A registered tag must be enabled; only a SHA-256 hash of its static token is stored. A counter already used by a different device goes to manual review. Counter receipt and point grant share a D1 transaction. Counters can be forged and read increments can be skipped; no claim of cryptographic anti-cloning. A static key does not replace secure dynamic messaging.

Admin GET /admin/nfc-tags lists metadata only. POST /admin/nfc-tags with action register or rotate issues a new key once and disables the tag. action update sets enabled (0/1) and optionally label. Production NFC requires both settings below, a valid active tag and the existing check-in checks. No customer login or token enrollment. Tag keys are not customer credentials.

## Production gate (not the isolated staging branch)
- No automatic launch. Leave both settings unset until approved. A release build, a registered tag or the calendar alone cannot open NFC.
- Production requires NFC_CHECKIN_ENABLED exactly "1" plus NFC_CHECKIN_START_JST as a valid YYYY-MM-DDTHH:mm:ss+09:00 string, no earlier than 2026-12-27 11:00 JST. A later opening is allowed. Invalid settings fail closed. Keep the approved start unchanged on pause/resume; changing it can exclude older offline reads.
- Both policy and new NFC submissions use server receipt time. A stated scan before the configured start cannot earn a point even after opening. The timestamp supplied by the phone is not proof of a physical visit or of when it happened.
- To pause new NFC, remove the enable flag or set it to "0"; verify propagation on the deployed version before relying on it. In-flight requests may finish under the prior configuration. This does not revoke existing points or prevent an authorized manual review decision. For a lost or compromised tag, also stop the individual tag; outstanding records are rechecked on retry.
- While paused, new valid NFC receipts get HTTP 503 / nfc_not_enabled / retryable:true. Both updated queues retain the same request and continue to the next QR; an older queue may wait for resumption. After resumption, eligible queued requests are checked normally (including the existing 90-day limit). This is a pause, not an exclusion interval. Do not deploy the old always-on staging wrapper to production.
- QR cutoff, exception list, pending reviews, device IDs, and balances are unchanged. Do not merge the production gate into the isolated staging branch; its marker-guarded Worker remains separate.

## Before production
1. Confirm schemas, then apply migration-nfc-credentials.sql once. Existing four tables stay unchanged.
2. Keep NFC_CHECKIN_ENABLED unset until NFC app integration and tag configuration pass real-device testing. Confirm exact link domain, AASA/Android links, tag authenticity, UID/counter mirror configuration and UID matching. Do not write/lock tags before these steps.
3. Test iOS Core NFC/background payload, Android TWA Web NFC, offline queue migration and review_protocol:2. Update clients and admin together. Existing app labels a 403 pending review as needing confirmation, not as a point. New clients must implement 202 without blocking subsequent items.
4. Verify active clients use /checkin-v2 (old /checkin returns 426). Confirm schedule feed is current. Unlisted/unavailable dates go to manual review, not automatic rejection. No GPS requirement.
5. Do not deploy February cutoff as complete NFC release until the clients and hardware are ready. If not ready before cutoff, coordinate an explicit change with the operator or separate pre-cutoff QR hardening release. No automatic deployment is authorized.
6. Configure production admin rate limiting separately. Verify App Store/Play update and preservation of current device IDs.

## Reproduce
Node 22: node --experimental-sqlite --test cloudflare/tests/worker-nfc-review.test.mjs
Historical pre-gate CI run: https://github.com/kimura-jane/kanatake-v2/actions/runs/49498036901 (10 tests pass, 0 fail).

## Known limitations
Any QR is accepted through January (later only allowed device IDs). QR can be read outside the store; device IDs can be spoofed; 48h and schedule limits mitigate but do not eliminate abuse. Review claims limited to one per device/day and seven per rolling seven days. Tag UID, token and counter can be copied or fabricated; counter replay checks are not cryptographic authentication. Real-device tag behavior, TWA, iOS, links, client UI, production D1/runtime, management screen browser interaction and rate limiting remain unverified. No version/build change.
