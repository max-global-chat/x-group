-- X Group — single-server-VAPID push migration (tools/server-api/schema-push.sql).
-- Push rework 13 Dec 2026: one browser subscription per device for
-- ALL rooms, registered with its room interest + device pubkey.
--
-- Import in phpMyAdmin (select the API database > Import) before or
-- after uploading the new PHP — api.php feature-detects the column
-- and keeps room-interest push working until it exists; only
-- first-contact DM push needs it. RUN ONCE (a second import errors
-- on the duplicate column/index; that error is harmless).
-- Nothing here deletes subscriptions: legacy rows keep working,
-- clients re-register their full room list on next open, and dead
-- endpoints are deleted by the cron on 404/410.

ALTER TABLE push_subscriptions ADD COLUMN pubkey CHAR(64) NULL;
ALTER TABLE push_subscriptions ADD INDEX idx_pubkey (pubkey);
