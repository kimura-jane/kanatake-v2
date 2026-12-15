-- Additive migration. Apply only after operator review. Existing four tables remain unchanged.
CREATE TABLE IF NOT EXISTS nfc_tag_credentials (
 uid TEXT PRIMARY KEY NOT NULL REFERENCES nfc_tags(uid),
 token_hash TEXT NOT NULL CHECK(length(token_hash)=64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
 created_at TEXT NOT NULL DEFAULT(datetime('now')),
 updated_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE TABLE IF NOT EXISTS nfc_tag_reads (
 uid TEXT NOT NULL REFERENCES nfc_tags(uid),
 counter TEXT NOT NULL CHECK(length(counter)=6 AND counter NOT GLOB '*[^0-9a-f]*'),
 device_id TEXT NOT NULL,
 request_id TEXT NOT NULL UNIQUE REFERENCES checkin_claims_v2(request_id),
 created_at TEXT NOT NULL DEFAULT(datetime('now')),
 PRIMARY KEY(uid,counter)
);
