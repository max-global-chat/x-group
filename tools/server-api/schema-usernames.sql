-- X Group — unique usernames (tools/server-api/schema-usernames.sql).
--
-- Import in phpMyAdmin (select the API database > Import > choose
-- this file). Safe to run twice: IF NOT EXISTS.
--
-- Why this table exists: a member can claim ONE unique username
-- (@name, 3-20 chars of lowercase a-z 0-9 . _) bound to their
-- device pubkey, so people can be found and mentioned by a name
-- they chose instead of only by their 4-char code. Claims,
-- changes and releases require a fresh signed proof from the
-- pubkey itself (see README "Usernames contract"); availability
-- checks and lookups are public and return only the fields in
-- that contract.
--
-- Row states (one row per username, PRIMARY KEY):
--   active  pubkey = owner, held_until IS NULL.
--   held    pubkey IS NULL, prev_pubkey = previous owner,
--           held_until = unix seconds when the 7-day hold ends.
--           A released / changed-away name stays held for
--           everyone EXCEPT its previous owner (who may reclaim
--           it) until held_until; after that anyone may claim it
--           and the row is reused in place. No cron cleanup is
--           needed: an expired hold is simply claimable, and a
--           row that is never reclaimed is one small row.
-- claimed_at is unix seconds of when the current (or, while
-- held, the last) ownership began; it is refreshed on claim /
-- reclaim / claim-over-an-expired-hold, not on release.
--
-- One ACTIVE username per pubkey is enforced by the database,
-- not just by the code: UNIQUE KEY on pubkey. Held rows carry
-- pubkey NULL (MySQL allows many NULLs in a unique key), so a
-- member who changed names can hold their old name in reserve
-- while owning the new one, and two racing claims for one
-- pubkey cannot both win. prev_pubkey is indexed only for
-- housekeeping/debugging; reclaim checks read the username row.
--
-- COLLATE utf8mb4_bin: usernames are exact lowercase ASCII
-- (the API normalises to lowercase and rejects anything outside
-- [a-z0-9._]), so comparisons must be byte-exact — a _ci
-- collation would also fold accented lookalikes together.
--
-- Deploy order is flexible: api.php feature-detects this table,
-- so before the import every /usernames/* endpoint answers
-- 503 usernames_unavailable (never a false "available") and
-- /health reports usernames:false. Importing it later turns
-- the endpoints on with no code change.
CREATE TABLE IF NOT EXISTS usernames (
    username VARCHAR(20) NOT NULL,
    pubkey CHAR(64) NULL DEFAULT NULL,
    prev_pubkey CHAR(64) NULL DEFAULT NULL,
    claimed_at BIGINT NOT NULL DEFAULT 0,
    held_until BIGINT NULL DEFAULT NULL,
    PRIMARY KEY (username),
    UNIQUE KEY uq_usernames_pubkey (pubkey),
    KEY idx_usernames_prev_pubkey (prev_pubkey)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
