-- X Group — server API schema (tools/server-api/schema.sql).
--
-- Import in phpMyAdmin (select the API database > Import > choose
-- this file). Safe to run twice: every statement is IF NOT EXISTS.
-- MySQL 8 / MariaDB 10.5+. All text is utf8mb4.
--
-- What is stored, and what is NOT:
--  - Messages are stored as the Nostr envelope JSON the app
--    publishes — the server never decrypts. A v2 envelope stays
--    ciphertext here exactly as on a relay.
--  - Passwords are stored ONLY as password_hash() (bcrypt)
--    hashes. Tokens are stored ONLY as SHA-256 hashes.
--  - No envelope content is ever logged.

CREATE TABLE IF NOT EXISTS accounts (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    username VARCHAR(32) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS account_tokens (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    account_id INT UNSIGNED NOT NULL,
    token_hash CHAR(64) NOT NULL,
    device_id VARCHAR(128) NULL,
    pubkey CHAR(64) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_token_hash (token_hash),
    KEY idx_account (account_id),
    KEY idx_expires (expires_at),
    CONSTRAINT fk_tokens_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The server's own admin list per room. Seeded by the room's
-- first publisher (creator-admin) and managed by admins via
-- POST /api/rooms/admins. Separate from the app's in-meta admin
-- list; the server enforces its own list, for server-routed
-- messages only.
CREATE TABLE IF NOT EXISTS room_admins (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    room VARCHAR(128) NOT NULL,
    account_id INT UNSIGNED NOT NULL,
    added_by INT UNSIGNED NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_room_account (room, account_id),
    KEY idx_room (room),
    CONSTRAINT fk_room_admins_account FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS messages (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    room VARCHAR(128) NOT NULL,
    message_id VARCHAR(128) NOT NULL,
    event JSON NOT NULL,
    sender_pubkey CHAR(64) NOT NULL,
    event_created_at INT NOT NULL DEFAULT 0,
    expires_at DATETIME NULL,
    view_once TINYINT(1) NOT NULL DEFAULT 0,
    preview VARCHAR(120) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_room_message (room, message_id),
    KEY idx_room_id (room, id),
    KEY idx_room_sender (room, sender_pubkey),
    KEY idx_expires (expires_at),
    KEY idx_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    endpoint TEXT NOT NULL,
    endpoint_hash CHAR(64) NOT NULL,
    p256dh VARCHAR(255) NOT NULL,
    auth VARCHAR(255) NOT NULL,
    room VARCHAR(128) NOT NULL,
    device_id VARCHAR(128) NULL,
    account_id INT UNSIGNED NULL,
    pubkey CHAR(64) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at DATETIME NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_endpoint_room (endpoint_hash, room),
    KEY idx_room (room),
    KEY idx_device (device_id),
    KEY idx_pubkey (pubkey)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS push_jobs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    message_id VARCHAR(128) NOT NULL,
    room VARCHAR(128) NOT NULL,
    sender_pubkey CHAR(64) NOT NULL,
    sender_name VARCHAR(128) NOT NULL DEFAULT '',
    preview VARCHAR(120) NULL,
    sender_device_id VARCHAR(128) NULL,
    attempts INT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    processed_at DATETIME NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_room_message (room, message_id),
    KEY idx_pending (processed_at, created_at),
    KEY idx_room (room)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Per-recipient view-once deliveries (audit #6): one row per
-- (message, recipient pubkey) handed the envelope; the message
-- survives for other recipients until expiry.
CREATE TABLE IF NOT EXISTS view_once_deliveries (
    message_row_id BIGINT UNSIGNED NOT NULL,
    recipient_pubkey CHAR(64) NOT NULL,
    delivered_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (message_row_id, recipient_pubkey),
    KEY idx_recipient (recipient_pubkey, delivered_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Per-key rate-limit windows (publish + auth attempts). Pruned
-- by the API itself on every insert.
CREATE TABLE IF NOT EXISTS rate_limits (
    k VARCHAR(128) NOT NULL,
    window_start INT UNSIGNED NOT NULL,
    cnt INT UNSIGNED NOT NULL DEFAULT 1,
    PRIMARY KEY (k, window_start)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
