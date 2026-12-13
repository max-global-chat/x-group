-- X Group — security-audit track B migration (13 Dec 2026).
--
-- Import in phpMyAdmin (select the API database > Import > choose
-- this file). Safe to run twice: IF NOT EXISTS. Deploy order is
-- flexible: api.php feature-detects the table, so before the
-- import delete-for-everyone behaves exactly as before; after
-- it, a deleted message can never be resurrected by replaying
-- its public signed envelope (the publish answers 410).
--
-- message_tombstones: one row per admin-deleted (or legacy
-- view-once consumed) message id. Only the room + message id +
-- deletion time are stored — no content, no sender. The cron
-- prunes rows older than 40 days (past the 35-day publish
-- freshness window, a replay is refused anyway).
CREATE TABLE IF NOT EXISTS message_tombstones (
    room VARCHAR(128) NOT NULL,
    message_id VARCHAR(128) NOT NULL,
    deleted_at BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (room, message_id),
    KEY idx_deleted_at (deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
