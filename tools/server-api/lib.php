<?php
/* X Group — server API shared library (tools/server-api/lib.php).
 *
 * Plain PHP 8.3 + PDO MySQL. No framework, no Composer, no
 * external dependency. Only lib.php, api.php and webpush.php are
 * uploaded to the server, plus config.php (created ON THE SERVER
 * from config.php.example — never committed to the repo).
 *
 * Security rules this file enforces:
 *  - Prepared statements everywhere (no interpolated SQL, ever).
 *  - Passwords only as password_hash() (bcrypt) hashes.
 *  - Account tokens are random_bytes(32), stored only as SHA-256
 *    hashes, with an expiry. The plaintext token is returned once,
 *    at register/login, and never stored or logged.
 *  - The cron secret is compared with hash_equals().
 *  - Envelope contents are NEVER logged (only metadata: room,
 *    sender pubkey, sizes, ids).
 *  - JSON in, JSON out. CORS allows the app origin only.
 *  - Security audit track B (13 Dec 2026): errors never leak
 *    internals (display_errors off + a generic exception
 *    handler), rate limits are one atomic upsert (no parallel
 *    race past the limit), tokens are header/body only (never
 *    in a URL, where they would land in logs and history).
 */

/* Never render PHP errors/warnings to a client: they leak file
   paths and SQL. Log them instead. An uncaught exception (e.g.
   a PDO failure on a path without its own try/catch) answers a
   generic 500 — for go.php (HTML) a plain line, for the API
   the usual JSON error shape. */
ini_set('display_errors', '0');
ini_set('log_errors', '1');
set_exception_handler(function ($e) {
    error_log('x-group api: uncaught ' . get_class($e) . ': ' . $e->getMessage());
    if (!headers_sent()) {
        http_response_code(500);
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-store');
        $script = isset($_SERVER['SCRIPT_FILENAME']) ? basename((string)$_SERVER['SCRIPT_FILENAME']) : '';
        if ($script === 'go.php') {
            header('Content-Type: text/plain; charset=utf-8');
            echo 'temporarily unavailable';
        } else {
            header('Content-Type: application/json; charset=utf-8');
            echo json_encode(array('ok' => false, 'error' => 'server_error', 'message' => 'internal error'));
        }
    }
});

function xg_config() {
    static $cfg = null;
    if ($cfg !== null) return $cfg;
    $file = __DIR__ . '/config.php';
    if (!is_file($file)) {
        xg_error(500, 'server_misconfigured', 'server is not configured');
    }
    $cfg = require $file;
    if (!is_array($cfg)) xg_error(500, 'server_misconfigured', 'server is not configured');
    return $cfg;
}

/* Connect, or return null (never exits). go.php uses this so a
   database outage still redirects the visitor to the app with
   default preview tags instead of a JSON 500. The handle is
   cached and shared with xg_db(). */
function xg_db_try() {
    static $pdo = null;
    static $tried = false;
    if ($tried) return $pdo;
    $tried = true;
    try {
        $file = __DIR__ . '/config.php';
        if (!is_file($file)) return null;
        $c = require $file;
        if (!is_array($c) || !isset($c['db_host'], $c['db_name'], $c['db_user'], $c['db_pass'])) return null;
        $dsn = 'mysql:host=' . $c['db_host'] . ';dbname=' . $c['db_name'] . ';charset=utf8mb4';
        $pdo = new PDO($dsn, $c['db_user'], $c['db_pass'], array(
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
            PDO::ATTR_TIMEOUT => 5,
        ));
    } catch (Throwable $e) {
        error_log('x-group api: db connect failed: ' . $e->getMessage());
        $pdo = null;
    }
    return $pdo;
}

function xg_db() {
    $pdo = xg_db_try();
    if ($pdo === null) xg_error(500, 'db_unavailable', 'database unavailable');
    return $pdo;
}

function xg_json($data, $status = 200) {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: no-referrer');
    header("Content-Security-Policy: default-src 'none'; sandbox");
    echo json_encode($data, JSON_UNESCAPED_SLASHES);
    exit;
}

function xg_error($status, $code, $msg) {
    xg_json(array('ok' => false, 'error' => $code, 'message' => $msg), $status);
}

/* CORS: the app origins only, nothing else. The API is a
   same-project backend, not a public API — a browser from any
   other origin gets no CORS headers and the preflight fails. */
function xg_cors() {
    /* ONLY the permanent app origin. The retired
       global-chat.is-a.dev registration was deleted, so that
       subdomain could one day be re-registered by someone else;
       it must not stay CORS-trusted. */
    $allowed = array('https://x-group.is-a.dev');
    header('Vary: Origin');
    $origin = isset($_SERVER['HTTP_ORIGIN']) ? $_SERVER['HTTP_ORIGIN'] : '';
    if (in_array($origin, $allowed, true)) {
        header('Access-Control-Allow-Origin: ' . $origin);
        header('Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS');
        header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Cron-Secret');
        header('Access-Control-Max-Age: 86400');
    }
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
        http_response_code(204);
        exit;
    }
}

/* Decode a JSON request body. Returns [] for an empty body.
   Enforces a 256 KB cap so a flood cannot fill memory. */
function xg_input() {
    /* Reject on the declared length BEFORE reading the body
       into memory (a chunked body is still capped below). */
    $declared = isset($_SERVER['CONTENT_LENGTH']) ? (int)$_SERVER['CONTENT_LENGTH'] : 0;
    if ($declared > 256 * 1024) xg_error(413, 'too_large', 'request body too large');
    $raw = file_get_contents('php://input');
    if ($raw === false || $raw === '') return array();
    if (strlen($raw) > 256 * 1024) xg_error(413, 'too_large', 'request body too large');
    $d = json_decode($raw, true);
    if (!is_array($d)) xg_error(400, 'bad_json', 'request body is not valid JSON');
    return $d;
}

/* Room ids are the app's own ids ONLY, exact formats (audit #5:
   the old loose pattern accepted almost anything, so junk rooms
   could be created and filled):
   - the default group 'max-global-chat-v1',
   - created groups 'gc-' + exactly 10 lowercase base-36 chars
     (what newGroupId() produces),
   - 1-to-1 rooms 'dm-<24hex>-<24hex>'.
   Anything else is rejected everywhere (publish, poll, meta,
   subscribe, go.php). */
function xg_valid_room($room) {
    if (!is_string($room)) return false;
    if ($room === 'max-global-chat-v1') return true;
    if (preg_match('/^gc-[a-z0-9]{10}$/', $room) === 1) return true;
    if (preg_match('/^dm-[0-9a-f]{24}-[0-9a-f]{24}$/', $room) === 1) return true;
    return false;
}

function xg_is_dm_room($room) {
    return is_string($room) && preg_match('/^dm-[0-9a-f]{24}-[0-9a-f]{24}$/', $room) === 1;
}

function xg_valid_pubkey($pk) {
    return is_string($pk) && preg_match('/^[0-9a-f]{64}$/', $pk) === 1;
}

function xg_valid_hex64($s) {
    return is_string($s) && preg_match('/^[0-9a-f]{64}$/', $s) === 1;
}

/* A Schnorr signature is 64 bytes = 128 hex characters. (The id and
   pubkey are 32 bytes = 64 hex.) Requiring 64 hex for the sig would
   reject every real signed event the app posts. */
function xg_valid_hex128($s) {
    return is_string($s) && preg_match('/^[0-9a-f]{128}$/', $s) === 1;
}

/* Validate a Nostr event envelope the way the app's own transports
   do: kind 1, a tags array carrying a room (g) and a channel (c),
   a string content, a 64-hex id and a 128-hex Schnorr signature.
   Shape only — the SIGNATURE and the recomputed id are verified
   separately (xg_verify_nostr_event in schnorr.php, audit #5);
   callers that store or trust the event must run that too.
   The server NEVER decrypts: it stores the envelope bytes as-is. */
function xg_validate_event($ev) {
    if (!is_array($ev)) return 'event must be an object';
    if (($ev['kind'] ?? null) !== 1) return 'event kind must be 1';
    if (!xg_valid_hex64($ev['id'] ?? '')) return 'event id must be 64 hex';
    if (!xg_valid_hex128($ev['sig'] ?? '')) return 'event sig must be 128 hex';
    if (!xg_valid_pubkey($ev['pubkey'] ?? '')) return 'event pubkey must be 64 hex';
    if (!is_string($ev['content'] ?? null)) return 'event content must be a string';
    if (strlen($ev['content']) > 100000) return 'event content exceeds the 100 KB relay cap';
    $created = $ev['created_at'] ?? null;
    if (!is_int($created)) return 'event created_at must be an integer';
    /* Freshness window: a live publish or an outbox retry is never
       weeks old, and a future-dated event would poison ordering
       and expiry. 35 days back (30-day rule + slack), 10 minutes
       of clock skew forward. */
    $now = time();
    if ($created < $now - 35 * 86400 || $created > $now + 600) return 'event created_at is outside the accepted window';
    if (!is_array($ev['tags'] ?? null)) return 'event tags must be an array';
    if (count($ev['tags']) > 32) return 'event has too many tags';
    $g = null; $c = null; $seen = array();
    foreach ($ev['tags'] as $t) {
        if (!is_array($t) || count($t) < 1 || count($t) > 8) return 'event tag is malformed';
        foreach ($t as $part) {
            if (!is_string($part) || strlen($part) > 512) return 'event tag is malformed';
        }
        if (!isset($t[0])) return 'event tag is malformed';
        /* Exactly one g / c / expiration tag: with duplicates,
           different readers (first-wins here, last-wins in a
           client) could disagree about the room, channel or
           expiry of the same signed event — a cross-room /
           expiry confusion vector. */
        if (in_array($t[0], array('g', 'c', 'expiration'), true)) {
            if (isset($seen[$t[0]])) return 'event has duplicate ' . $t[0] . ' tags';
            $seen[$t[0]] = true;
        }
        if ($t[0] === 'g' && isset($t[1])) $g = $t[1];
        if ($t[0] === 'c' && isset($t[1])) $c = $t[1];
    }
    if ($g === null || $g === '') return 'event is missing its room tag (g)';
    if ($c !== 'messages') return 'only the messages channel is stored by this API';
    $len = strlen(json_encode($ev));
    if ($len > 100000) return 'event exceeds the 100 KB relay cap';
    return null;
}

/* The room (g) tag of a validated event, or null. Publish binds
   the body's room to this tag (audit #5 cross-room replay). */
function xg_event_room_tag($ev) {
    if (!is_array($ev['tags'] ?? null)) return null;
    foreach ($ev['tags'] as $t) {
        if (is_array($t) && ($t[0] ?? '') === 'g' && isset($t[1]) && is_string($t[1])) return $t[1];
    }
    return null;
}

/* Expiry from the event's NIP-40 expiration tag (seconds) — the
   tag sits OUTSIDE the encrypted content, so it works for v1 and
   v2 alike. Returns milliseconds since epoch, or null. */
function xg_event_expires_at_ms($ev) {
    if (!is_array($ev['tags'] ?? null)) return null;
    foreach ($ev['tags'] as $t) {
        if (is_array($t) && ($t[0] ?? '') === 'expiration' && isset($t[1]) && is_numeric($t[1])) {
            $s = (int)$t[1];
            if ($s > 0) return $s * 1000;
        }
    }
    return null;
}

/* The message id inside the envelope content (v1 plaintext and v2
   both carry it). Returns null when the content is not a JSON
   object with a string id — the caller treats that as invalid. */
function xg_event_message_id($ev) {
    $d = json_decode($ev['content'] ?? '', true);
    if (!is_array($d)) return null;
    if (!isset($d['id']) || !is_string($d['id']) || $d['id'] === '') return null;
    return $d['id'];
}

/* A push preview is sender-supplied, optional, and never trusted:
   at most 120 chars, control characters stripped. */
function xg_preview($s) {
    if (!is_string($s) || $s === '') return null;
    $s = preg_replace('/[\x00-\x1F\x7F]/u', '', $s);
    $s = trim($s);
    if ($s === '') return null;
    if (function_exists('mb_substr')) $s = mb_substr($s, 0, 120, 'UTF-8');
    else $s = substr($s, 0, 120);
    return $s;
}

/* Simple per-key rate limit, stored in MySQL so it survives
   across PHP processes (shared hosting has no shared memory).
   Returns true when the call is allowed.
   Keys are PER-ENDPOINT (audit #14): every caller prefixes its
   own namespace ('publish:ip:', 'auth:ip:', 'codes:ip:', ...)
   so one endpoint's traffic can never exhaust another's budget
   — the old shared 'ip:<addr>' key meant >10 publishes/minute
   also blocked code allocation and sign-in from that address.
   Long keys (room ids) are hashed to fit the VARCHAR(128). */
function xg_rate_limit($key, $limit, $windowSec) {
    if (strlen($key) > 120) $key = substr($key, 0, 40) . ':' . hash('sha256', $key);
    $pdo = xg_db();
    $now = time();
    $windowStart = $now - ($now % $windowSec);
    try {
        /* ONE atomic upsert (audit track B): the old
           SELECT ... FOR UPDATE + INSERT had no row to lock on
           first use, so parallel requests raced the insert,
           the losers threw, and the fail-open catch let them
           all through — the limit could be burst past. The
           upsert serialises on the primary key; the count is
           then read back on this connection. Counts keep
           rising past the limit inside the window, which is
           fine: the next window starts fresh. */
        $st = $pdo->prepare('INSERT INTO rate_limits (k, window_start, cnt) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE cnt = cnt + 1');
        $st->execute(array($key, $windowStart));
        $st = $pdo->prepare('SELECT cnt FROM rate_limits WHERE k = ? AND window_start = ?');
        $st->execute(array($key, $windowStart));
        $row = $st->fetch();
        $cnt = $row ? (int)$row['cnt'] : 1;
        if ($cnt === 1) {
            /* Prune this key's old windows (the cron prunes
               globally) so the table never grows. */
            $st = $pdo->prepare('DELETE FROM rate_limits WHERE k = ? AND window_start < ?');
            $st->execute(array($key, $windowStart - $windowSec));
        }
        return $cnt <= $limit;
    } catch (Exception $e) {
        /* A rate-limit failure must never block the API itself
           (e.g. table not imported yet on a partial deploy).
           With the atomic upsert this path is a genuine DB
           failure, in which case the endpoint's own queries
           fail too — except unfurl, which is separately
           SSRF-guarded. */
        return true;
    }
}
function xg_client_ip() {
    $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    if (!is_string($ip) || $ip === '') return 'unknown';
    /* IPv6: rate-limit the /64, not the single address — a
       host typically owns the whole /64 and could otherwise
       rotate addresses to mint a fresh budget per request.
       REMOTE_ADDR only: forwarding headers are attacker-
       controlled and are never trusted here. (If the host
       ever puts a proxy in front, every visitor would share
       one budget — verify REMOTE_ADDR is the real client.) */
    if (strpos($ip, ':') !== false) {
        $bin = @inet_pton($ip);
        if ($bin !== false && strlen($bin) === 16) {
            $masked = substr($bin, 0, 8) . str_repeat("\x00", 8);
            $net = defined('AF_INET6') ? @inet_ntop(AF_INET6, $masked) : false;
            if (is_string($net) && $net !== '') return $net . '/64';
        }
    }
    return substr($ip, 0, 64);
}

/* The account token: 'Authorization: Bearer <token>' or a
   'token' field in the JSON body — NEVER ?token= (URLs land
   in server logs, browser history and Referer headers; the
   client has always used header/body). The token is looked
   up by its SHA-256 hash and must not be expired. Returns the
   account row (id, username) or null. Transport never requires
   a token; account features do. */
function xg_token_account($body = null) {
    $token = null;
    $auth = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (is_string($auth) && stripos($auth, 'Bearer ') === 0) $token = trim(substr($auth, 7));
    if ($token === null && is_array($body) && isset($body['token']) && is_string($body['token'])) $token = $body['token'];
    if ($token === null || preg_match('/^[0-9a-f]{64}$/', $token) !== 1) return null;
    $hash = hash('sha256', $token);
    $pdo = xg_db();
    $st = $pdo->prepare('SELECT a.id, a.username FROM account_tokens t JOIN accounts a ON a.id = t.account_id WHERE t.token_hash = ? AND t.expires_at > NOW() LIMIT 1');
    $st->execute(array($hash));
    $row = $st->fetch();
    return $row ? $row : null;
}

/* Mint a new token for an account: random_bytes(32), stored only
   as a SHA-256 hash, 30-day expiry. Returns the PLAINTEXT token
   (the only time it exists) or null on failure. */
function xg_mint_token($accountId, $deviceId, $pubkey) {
    $token = bin2hex(random_bytes(32));
    $hash = hash('sha256', $token);
    $pdo = xg_db();
    $st = $pdo->prepare('INSERT INTO account_tokens (account_id, token_hash, device_id, pubkey, expires_at) VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 30 DAY))');
    $ok = $st->execute(array($accountId, $hash, $deviceId, $pubkey));
    if (!$ok) return null;
    /* Bound token rows per account: drop expired ones and keep
       only the newest 20 sessions, so repeated logins cannot
       grow the table (or leave a pile of live tokens) forever. */
    try {
        $st = $pdo->prepare('DELETE FROM account_tokens WHERE account_id = ? AND expires_at <= NOW()');
        $st->execute(array($accountId));
        $st = $pdo->prepare('SELECT id FROM account_tokens WHERE account_id = ? ORDER BY id DESC LIMIT 1000 OFFSET 20');
        $st->execute(array($accountId));
        $old = array();
        foreach ($st->fetchAll() as $r) $old[] = (int)$r['id'];
        if ($old) {
            $st = $pdo->prepare('DELETE FROM account_tokens WHERE id IN (' . implode(',', array_fill(0, count($old), '?')) . ')');
            $st->execute($old);
        }
    } catch (Exception $e) { /* pruning is best-effort */ }
    return $token;
}

/* Is this account an admin of this room? The server keeps its OWN
   admin list (room_admins), seeded by the room's first publisher
   (creator-admin) and managed by admins via /api/rooms/admins.
   This is separate from the app's in-meta admin list — the two can
   drift; the server enforces its own list, for server-routed
   messages only. */
function xg_is_room_admin($accountId, $room) {
    $pdo = xg_db();
    $st = $pdo->prepare('SELECT 1 FROM room_admins WHERE room = ? AND account_id = ? LIMIT 1');
    $st->execute(array($room, $accountId));
    return (bool)$st->fetch();
}

/* Distinct senders in a room (server-routed messages only, last
   30 days — older rows are cleaned by the cron). Used for the
   5,000-member cap. */
function xg_room_sender_count($room) {
    $pdo = xg_db();
    $st = $pdo->prepare('SELECT COUNT(DISTINCT sender_pubkey) AS c FROM messages WHERE room = ?');
    $st->execute(array($room));
    $row = $st->fetch();
    return $row ? (int)$row['c'] : 0;
}

/* ------------------------------------------------------------------ */
/* Schema feature-detection (hardening round, 12 Dec 2026).          */
/*                                                                    */
/* The hardening schema (schema-hardening.sql / schema-unfurl.sql)    */
/* adds columns/tables the code can use when present. Code must       */
/* keep working BEFORE the import and AFTER it, in either deploy      */
/* order, so optional schema is detected once per request instead     */
/* of assumed. A failed probe answers "absent" (legacy behaviour),    */
/* never an error.                                                    */
/* ------------------------------------------------------------------ */
function xg_table_exists($table) {
    static $cache = array();
    if (isset($cache[$table])) return $cache[$table];
    $ok = false;
    try {
        $st = xg_db()->prepare('SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1');
        $st->execute(array($table));
        $ok = (bool)$st->fetch();
    } catch (Exception $e) { $ok = false; }
    $cache[$table] = $ok;
    return $ok;
}

function xg_table_has_column($table, $column) {
    static $cache = array();
    $k = $table . '.' . $column;
    if (isset($cache[$k])) return $cache[$k];
    $ok = false;
    try {
        $st = xg_db()->prepare('SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1');
        $st->execute(array($table, $column));
        $ok = (bool)$st->fetch();
    } catch (Exception $e) { $ok = false; }
    $cache[$k] = $ok;
    return $ok;
}

/* The API site's own public base URL ('https://host', no trailing
   slash), for building logo/thumb URLs. Prefer the configured
   'site_base' (config.php) — the Host header is attacker-
   controlled and must never be reflected into og:image or a
   cached URL (audit #8). Without config, accept only a plausible
   Hostinger site host; anything else returns '' and callers fall
   back to defaults instead of trusting the header. */
function xg_site_base() {
    try {
        $c = xg_config();
        if (isset($c['site_base']) && is_string($c['site_base'])) {
            $b = rtrim(trim($c['site_base']), '/');
            if (preg_match('#^https://[A-Za-z0-9.-]+(?::443)?$#', $b) === 1) return $b;
        }
    } catch (Exception $e) { /* fall through to host check */ }
    $host = isset($_SERVER['HTTP_HOST']) ? strtolower((string)$_SERVER['HTTP_HOST']) : '';
    if (preg_match('/^[a-z0-9-]+\.hostingersite\.com$/', $host) === 1) return 'https://' . $host;
    return '';
}

/* Magic-byte image sniffing (audit #8): the declared MIME of an
   uploaded logo is never trusted — the bytes must actually be
   the image type claimed. Returns the real MIME or null. */
function xg_image_magic_mime($bin) {
    if (!is_string($bin) || strlen($bin) < 12) return null;
    if (substr($bin, 0, 3) === "\xFF\xD8\xFF") return 'image/jpeg';
    if (substr($bin, 0, 8) === "\x89PNG\r\n\x1A\n") return 'image/png';
    if (substr($bin, 0, 6) === 'GIF87a' || substr($bin, 0, 6) === 'GIF89a') return 'image/gif';
    if (substr($bin, 0, 4) === 'RIFF' && substr($bin, 8, 4) === 'WEBP') return 'image/webp';
    return null;
}

/* Validate + normalise a group logo data URL for storage.
   Returns the data URL to store ('' to clear), or null when the
   logo is invalid. Checks: data-URL shape, 200 KB cap, base64
   decodes, magic bytes match the declared type, real image
   dimensions within sane bounds (decompression-bomb guard).
   When GD is available the image is re-encoded (max 1200px,
   metadata stripped by the re-encode) so nothing but pixels is
   stored or later served; without GD the magic-checked bytes
   are stored as-is. */
function xg_normalize_logo_data_url($logo) {
    if ($logo === null || $logo === '') return '';
    if (!is_string($logo)) return null;
    if (strlen($logo) > 200 * 1024) return null;
    if (preg_match('/^data:image\/(jpeg|png|gif|webp);base64,([A-Za-z0-9+\/=]+)$/', $logo, $m) !== 1) return null;
    $bin = base64_decode($m[2], true);
    if ($bin === false || $bin === '' || strlen($bin) > 200 * 1024) return null;
    $declared = 'image/' . $m[1];
    if (xg_image_magic_mime($bin) !== $declared) return null;
    $info = @getimagesizefromstring($bin);
    if ($info === false) return null;
    $w = (int)$info[0]; $h = (int)$info[1];
    if ($w < 1 || $h < 1 || $w > 4096 || $h > 4096 || $w * $h > 16777216) return null;
    if (!function_exists('imagecreatefromstring')) return $logo; /* magic-checked; no GD to re-encode with */
    $img = @imagecreatefromstring($bin);
    if ($img === false) return null;
    try {
        $max = 1200;
        if ($w > $max || $h > $max) {
            $scale = min($max / $w, $max / $h);
            $nw = max(1, (int)round($w * $scale));
            $nh = max(1, (int)round($h * $scale));
            $resized = imagecreatetruecolor($nw, $nh);
            if ($resized === false) return null;
            if ($declared === 'image/png' || $declared === 'image/gif' || $declared === 'image/webp') {
                imagealphablending($resized, false);
                imagesavealpha($resized, true);
            }
            imagecopyresampled($resized, $img, 0, 0, 0, 0, $nw, $nh, $w, $h);
            $img = $resized;
        }
        /* PNG stays PNG (alpha); everything else becomes JPEG. */
        ob_start();
        if ($declared === 'image/png') { $ok = imagepng($img); $mime = 'image/png'; }
        else { $ok = imagejpeg($img, null, 85); $mime = 'image/jpeg'; }
        $out = ob_get_clean();
        if (!$ok || !is_string($out) || $out === '') return null;
        $dataUrl = 'data:' . $mime . ';base64,' . base64_encode($out);
        if (strlen($dataUrl) > 200 * 1024) return null;
        return $dataUrl;
    } catch (Throwable $e) {
        return null;
    }
}

/* Web Push endpoint allowlist (audit #7): subscriptions may only
   point at real push services. Without this, /push/subscribe +
   the cron is an SSRF-ish POST cannon at arbitrary https URLs.
   Known services: FCM (Chrome/Opera), Mozilla autopush
   (Firefox), WNS (Edge), Apple (Safari). https only, no
   userinfo, default port only, no IP literals. */
function xg_push_endpoint_allowed($endpoint) {
    if (!is_string($endpoint) || $endpoint === '' || strlen($endpoint) > 1024) return false;
    $p = parse_url($endpoint);
    if (!is_array($p)) return false;
    if (($p['scheme'] ?? '') !== 'https') return false;
    if (isset($p['user']) || isset($p['pass'])) return false;
    if (isset($p['port']) && (int)$p['port'] !== 443) return false;
    $host = strtolower((string)($p['host'] ?? ''));
    if ($host === '' || filter_var($host, FILTER_VALIDATE_IP) !== false) return false;
    $exact = array('fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com');
    if (in_array($host, $exact, true)) return true;
    $suffixes = array('.notify.windows.com', '.push.apple.com', '.push.services.mozilla.com');
    foreach ($suffixes as $s) {
        if (strlen($host) > strlen($s) && substr($host, -strlen($s)) === $s) return true;
    }
    return false;
}

/* ------------------------------------------------------------------ */
/* 4-char user codes (the counter, POST /api/codes).                  */
/*                                                                    */
/* The encoding is the SAME permutation the Cloudflare worker used    */
/* (tools/counter-worker/worker.js) — and the same one the app uses   */
/* (seqToCode in index.html) — so existing codes stay valid and new   */
/* codes continue the same namespace:                                 */
/*   MOD = 36^4 = 1679616, MULTIPLIER = 1138573, OFFSET = 618576,     */
/*   code = base36((seq * MULTIPLIER + OFFSET) % MOD), zero-padded    */
/*   to 4 chars, alphabet 0-9A-Z. seq 1 maps to "1NTP". The           */
/*   permutation is a bijection, so every seq maps to a distinct      */
/*   code. Rude codes are never handed out: their seq is burned       */
/*   (skipped) and the next seq is taken instead.                     */
/* ------------------------------------------------------------------ */
define('XG_CODE_MOD', 1679616);
define('XG_CODE_MULTIPLIER', 1138573);
define('XG_CODE_OFFSET', 618576);
define('XG_CODE_ALPHABET', '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
/* Must stay in sync with worker.js and the app's CODE_RUDE. */
$xg_code_rude = array(
    'ANAL', 'ANUS', 'ARSE', 'CLIT', 'COCK', 'CRAP', 'CUNT', 'DICK',
    'DYKE', 'FUCK', 'FUKK', 'GOOK', 'JIZZ', 'KIKE', 'PISS', 'PORN',
    'SHIT', 'SLUT', 'SPIC', 'TWAT', 'WANK', 'WHOR', 'SH1T', '5HIT',
    'F0CK', 'C0CK', 'D1CK', 'P1SS', 'TW4T', 'SLU7', 'CUN7', 'FUKC',
    /* '0000' is not rude, but seq 1214832 maps to it and an
       all-zero code looks like a missing/unset code — burn it too. */
    '0000',
);

function xg_code_for_seq($seq) {
    $n = ($seq * XG_CODE_MULTIPLIER + XG_CODE_OFFSET) % XG_CODE_MOD;
    $s = '';
    do {
        $s = XG_CODE_ALPHABET[$n % 36] . $s;
        $n = (int)($n / 36);
    } while ($n > 0);
    return str_pad($s, 4, '0', STR_PAD_LEFT);
}

function xg_code_is_rude($code) {
    global $xg_code_rude;
    return in_array($code, $xg_code_rude, true);
}

/* Allocate the next code sequence, atomically.
   One UPDATE statement, row-locked: two simultaneous callers can
   never receive the same seq (the MySQL LAST_INSERT_ID trick —
   the UPDATE sets the session's last-insert-id to the new value,
   and the SELECT reads it back before anything else can run on
   this connection). A rude code burns its seq and the loop takes
   the next one. Returns array('seq' => N), array('exhausted' =>
   true) when the 4-char namespace is used up, or null when the
   counter is not usable (the counter_state row is missing — the
   table is seeded by schema-codes.sql at deploy time and is NEVER
   auto-created at 0 here, because seq 1 ("1NTP") is already taken
   by the first member; auto-seeding at 0 would hand out a
   duplicate). */
function xg_alloc_code_seq($pdo) {
    for ($i = 0; $i < 1000; $i++) {
        try {
            $st = $pdo->prepare('UPDATE counter_state SET seq = LAST_INSERT_ID(seq + 1) WHERE id = 1');
            $st->execute();
            if ($st->rowCount() === 0) return null; /* counter row missing — not seeded */
            $row = $pdo->query('SELECT LAST_INSERT_ID() AS s')->fetch();
            $seq = $row ? (int)$row['s'] : 0;
        } catch (PDOException $e) {
            error_log('x-group api: counter alloc failed: ' . $e->getMessage());
            return null;
        }
        if ($seq < 1) return null;
        if ($seq >= XG_CODE_MOD) return array('exhausted' => true);
        if (!xg_code_is_rude(xg_code_for_seq($seq))) return array('seq' => $seq);
        /* rude code — burn this seq and take the next one */
    }
    error_log('x-group api: counter alloc gave up after 1000 rude seqs in a row');
    return null;
}
