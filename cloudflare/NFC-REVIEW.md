# NFC migration: QR security review candidate

This branch is a review environment, not production. The current Worker candidate was based on cloudflare/worker-1.4.0.js and the production code provided by the operator. Do not deploy the old API repository main.

## Files
- worker-nfc-review.mjs: complete Worker; QR phase only; NFC requests explicitly unsupported.
- migration-nfc-review.sql: four tables already added to production D1; no token columns required.
- tests/worker-nfc-review.test.mjs: reproducible SQLite integration tests.
- ../www/admin.html: QR permissions and pending review UI.

## Before deploying any Worker
1. Confirm exact QR text currently used at the shop. Configure CHECKIN_QR_VALUES as a Cloudflare secret containing a JSON array of the exact accepted strings (do not commit live values). Missing or malformed configuration returns 503 to preserve the old client's retry queue. Invalid QR returns 403. The transition is not a reason to grant arbitrary QR.
2. Confirm the D1 binding, four new table schemas and admin password. The old /checkin route returns 426 immediately; verify active clients use /checkin-v2.
3. Confirm production schedule feed https://kimura-jane.github.io/kanatae-app/spots-feed.json is reachable and current. Missing/mismatched dates are review-only. No GPS condition.
4. Update admin UI concurrently. Verify old clients retain review records (403), new clients must support 202 via review_protocol:2 and poll without blocking other pending entries.
5. Do not deploy the February cutoff candidate as a complete NFC release: NFC and link/app implementation are not yet present. If NFC is not ready, use a separate immediate hardening release without activating the cutoff, or obtain operator approval to revise the date. No production deploy has been performed.

## Reproduce
Node 22: node --experimental-sqlite --test cloudflare/tests/worker-nfc-review.test.mjs

## Known limitations
Static QR values can be copied, and a caller-provided device ID does not prove device identity. A 48-hour window and one previous-day auto award per 48h limit per-device abuse but do not prove presence; review claims limited to one per device/day and seven per rolling seven days. Review records retained server-side; old client labels them as requiring confirmation. Admin auth still uses the existing bearer password; production rate limiting is a separate Cloudflare setting. NFC tag authenticity, cryptographic vs static proof, TWA/Universal Links, app UI, and real-device offline behavior require subsequent work. No app version or build change.
