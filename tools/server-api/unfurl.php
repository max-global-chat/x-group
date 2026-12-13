<?php
/**
 * Privacy-first link unfurling for the X Group server API.
 *
 * Loaded (require_once) by api.php after lib.php. This file only defines
 * functions; it produces no output on include.
 *
 * Public API:
 *   xg_unfurl_url($url)        -> preview array (see below)
 *   xg_unfurl_cleanup($limit)  -> number of expired cache rows deleted
 *   xg_unfurl_thumb_dir()      -> absolute thumbs directory path, or null
 *
 * xg_unfurl_url() result semantics:
 *   success: array('ok' => true, 'title' => string,
 *                  'description' => string, 'image' => string|null)
 *            'image' is a RELATIVE path such as 'thumbs/<32hex>.jpg'
 *            (the caller makes it absolute) or null. ok=true means the
 *            page was fetched over a validated connection and parsed;
 *            title/description may both be '' if the page carries no
 *            usable metadata, and image may be null if there was no
 *            usable og/twitter image or thumbnailing failed.
 *   failure: array('ok' => false, 'error' => 'unfurl_failed')
 *            Always this exact shape. It never throws and never leaks
 *            internal detail (no status codes, hosts, or error text).
 *
 * Privacy / SSRF posture (the guards are the feature):
 *   - Only http/https, no userinfo, default ports only, public hosts only.
 *   - Invite links (#g= / #d=), our own domains, and URLs carrying
 *     credential-looking query parameters are refused outright and are
 *     never fetched, cached, or logged.
 *   - Every DNS answer (A and AAAA) must be a public IP; a single
 *     private/reserved answer poisons the whole lookup. The validated
 *     IP is pinned with CURLOPT_RESOLVE so the connection cannot be
 *     rebound to a different address between check and connect, while
 *     TLS peer/host verification stays fully on.
 *   - Redirects are followed manually (max 3), re-validating URL, DNS
 *     and pin on every hop. No cookies, no auth headers, a fixed
 *     identifying User-Agent, tight timeouts and size caps.
 *   - Thumbnails are re-encoded locally with GD and served from our own
 *     thumbs/ directory. The original image URL is NEVER hotlinked:
 *     any thumbnail failure yields image=null.
 *   - Nothing is logged here. In particular URLs (which may carry query
 *     strings) are never written to any log.
 *
 * Caller responsibilities (api.php route): authentication / rate
 * limiting, making the relative thumb path absolute, JSON formatting,
 * and periodically calling xg_unfurl_cleanup() (e.g. from cron).
 *
 * Caveats:
 *   - Fails closed (ok=false, image=null) if the curl extension is
 *     missing; thumbnails additionally need GD.
 *   - DNS resolution itself (dns_get_record/gethostbynamel) has no
 *     caller-settable timeout in PHP, so a pathological resolver could
 *     add delay beyond the 5s fetch budget. The fetch itself is capped.
 *   - Cache storage uses xg_db() from lib.php. Table creation is lazy
 *     and any table error simply disables caching for the request; but
 *     note xg_db() itself terminates the request on a database
 *     connection failure (lib.php behaviour), which cannot be caught.
 *   - EXIF orientation of source images is not applied (GD decodes the
 *     stored pixels); og:images are almost never EXIF-rotated.
 */

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

/**
 * Fetch and parse a link preview for $url. See file header for the
 * exact result shapes. Never throws, never outputs.
 */
function xg_unfurl_url($url)
{
    try {
        if (!is_string($url)) {
            return xg_unfurl_fail();
        }
        $normalized = trim($url);

        // Validate first: refused URLs (invite links, credential query
        // params, private hosts, ...) are never fetched or cached.
        $info = xg_unfurl_validate_url($normalized);
        if ($info === null) {
            return xg_unfurl_fail();
        }

        $hash = hash('sha256', $normalized);
        $pdo = xg_unfurl_db(true);
        $oldThumb = null;

        if ($pdo !== null) {
            $row = xg_unfurl_cache_get($pdo, $hash);
            if (is_array($row)) {
                if (isset($row['thumb_path']) && is_string($row['thumb_path'])) {
                    $oldThumb = $row['thumb_path'];
                }
                if (isset($row['expires_at']) && (int) $row['expires_at'] > time()) {
                    if (!empty($row['ok'])) {
                        $image = null;
                        if ($oldThumb !== null) {
                            $abs = xg_unfurl_thumb_abspath($oldThumb);
                            if ($abs !== null && is_file($abs)) {
                                $image = $oldThumb;
                            }
                        }
                        return array(
                            'ok' => true,
                            'title' => isset($row['title']) ? (string) $row['title'] : '',
                            'description' => isset($row['description']) ? (string) $row['description'] : '',
                            'image' => $image,
                        );
                    }
                    return xg_unfurl_fail();
                }
                // Expired row: fall through and refetch. $oldThumb is
                // removed below once the replacement row is stored.
            }
        }

        $page = xg_unfurl_fetch(
            $normalized,
            'text/html',
            512 * 1024,
            array('text/html', 'application/xhtml+xml')
        );
        if ($page === null) {
            xg_unfurl_cache_negative($pdo, $hash, xg_unfurl_redacted_url($info), $oldThumb);
            return xg_unfurl_fail();
        }

        $parsed = xg_unfurl_parse_html($page['body'], $page['charset']);
        if ($parsed === null) {
            xg_unfurl_cache_negative($pdo, $hash, xg_unfurl_redacted_url($info), $oldThumb);
            return xg_unfurl_fail();
        }

        $title = xg_unfurl_pick_text($parsed['titles'], 200);
        $description = xg_unfurl_pick_text($parsed['descriptions'], 300);

        // First image candidate (og before twitter) that is a valid,
        // fetchable URL gets one thumbnail attempt. If that attempt
        // fails we return image=null rather than trying more URLs or,
        // worse, hotlinking the original.
        $image = null;
        foreach ($parsed['images'] as $candidate) {
            $resolved = xg_unfurl_resolve_relative($page['final_info'], $candidate);
            if ($resolved === null) {
                continue;
            }
            if (xg_unfurl_validate_url($resolved) === null) {
                continue;
            }
            $image = xg_unfurl_make_thumb($resolved);
            break;
        }

        if ($pdo !== null) {
            $stored = xg_unfurl_cache_store(
                $pdo, $hash, xg_unfurl_redacted_url($info), 1, $title, $description, $image, 7 * 24 * 3600
            );
            if ($stored && $oldThumb !== null && $oldThumb !== $image) {
                xg_unfurl_unlink_thumb($oldThumb);
            }
        }

        return array(
            'ok' => true,
            'title' => $title,
            'description' => $description,
            'image' => $image,
        );
    } catch (Throwable $e) {
        return xg_unfurl_fail();
    }
}

/**
 * Delete up to $limit expired cache rows and their thumbnail files.
 * Returns the number of rows deleted. Safe (returns 0) when the table
 * or thumbs directory does not exist; creates neither.
 */
function xg_unfurl_cleanup($limit = 100)
{
    $deleted = 0;
    try {
        $limit = (int) $limit;
        if ($limit <= 0) {
            return 0;
        }
        if ($limit > 1000) {
            $limit = 1000;
        }
        $pdo = xg_unfurl_db(false);
        if ($pdo === null) {
            return 0;
        }
        $now = time();
        $stmt = $pdo->prepare(
            'SELECT url_hash, thumb_path FROM unfurl_cache ' .
            'WHERE expires_at <= ? ORDER BY expires_at ASC LIMIT ?'
        );
        $stmt->bindValue(1, $now, PDO::PARAM_INT);
        $stmt->bindValue(2, $limit, PDO::PARAM_INT);
        $stmt->execute();
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        if (!is_array($rows)) {
            return 0;
        }
        $del = $pdo->prepare(
            'DELETE FROM unfurl_cache WHERE url_hash = ? AND expires_at <= ?'
        );
        foreach ($rows as $row) {
            if (!is_array($row) || !isset($row['url_hash'])) {
                continue;
            }
            // The expires_at guard avoids deleting a row that another
            // request refreshed between our SELECT and DELETE.
            $del->execute(array((string) $row['url_hash'], $now));
            if ($del->rowCount() > 0) {
                $deleted++;
                if (isset($row['thumb_path']) && is_string($row['thumb_path'])) {
                    xg_unfurl_unlink_thumb($row['thumb_path']);
                }
            }
        }
        return $deleted;
    } catch (Throwable $e) {
        return $deleted;
    }
}

/**
 * Absolute path to the thumbnails directory (site root + '/thumbs',
 * i.e. dirname(__DIR__) . '/thumbs' when this file lives in api/).
 * Creates the directory plus a protective .htaccess (no script
 * execution, no listing) and index.html when missing.
 * Returns the path, or null if it cannot be created/written/protected.
 */
function xg_unfurl_thumb_dir()
{
    try {
        $dir = dirname(__DIR__) . '/thumbs';
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
            if (!is_dir($dir)) {
                return null;
            }
            @chmod($dir, 0755);
        }
        if (!is_writable($dir)) {
            return null;
        }

        $htaccess = $dir . '/.htaccess';
        if (!is_file($htaccess)) {
            $rules = "Options -Indexes -ExecCGI\n"
                . "RemoveHandler .php .phtml .phar .cgi .pl .py\n"
                . "RemoveType .php .phtml .phar .cgi .pl .py\n"
                . "<FilesMatch \"\\.(?:php\\d*|phtml|phar|cgi|pl|py|shtml)$\">\n"
                . "  <IfModule mod_authz_core.c>\n"
                . "    Require all denied\n"
                . "  </IfModule>\n"
                . "  <IfModule !mod_authz_core.c>\n"
                . "    Order allow,deny\n"
                . "    Deny from all\n"
                . "  </IfModule>\n"
                . "</FilesMatch>\n";
            @file_put_contents($htaccess, $rules, LOCK_EX);
            if (!is_file($htaccess)) {
                // Fail closed: never serve thumbnails from a directory
                // we could not protect.
                return null;
            }
        } else {
            // A pre-existing .htaccess we did not write must
            // actually deny script execution; otherwise fail
            // closed (image=null) rather than serve from an
            // unprotected directory.
            $existing = @file_get_contents($htaccess);
            if (!is_string($existing)
                || strpos($existing, 'Require all denied') === false) {
                return null;
            }
        }

        $index = $dir . '/index.html';
        if (!is_file($index)) {
            @file_put_contents($index, "<!DOCTYPE html><title></title>\n", LOCK_EX);
            if (!is_file($index)) {
                return null;
            }
        }

        return $dir;
    } catch (Throwable $e) {
        return null;
    }
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function xg_unfurl_fail()
{
    return array('ok' => false, 'error' => 'unfurl_failed');
}

/** Absolute path for a stored relative thumb path, or null if invalid. */
function xg_unfurl_thumb_abspath($relative)
{
    if (!is_string($relative)) {
        return null;
    }
    // Only ever our own generated names; this also makes path traversal
    // through a tampered cache row impossible.
    if (preg_match('#^thumbs/[a-f0-9]{32}\.jpg$#', $relative) !== 1) {
        return null;
    }
    return dirname(__DIR__) . '/' . $relative;
}

function xg_unfurl_unlink_thumb($relative)
{
    try {
        $abs = xg_unfurl_thumb_abspath($relative);
        if ($abs !== null && is_file($abs)) {
            @unlink($abs);
        }
    } catch (Throwable $e) {
        // Best effort only.
    }
}

/* ------------------------------------------------------------------ */
/* URL validation (no DNS here; see xg_unfurl_resolve_public_ips)      */
/* ------------------------------------------------------------------ */

/**
 * Validate a URL string against every syntactic/policy rule.
 * Returns an info array (scheme, host, port, path, query, authority,
 * fetch_url, is_ip, ip_version) or null when refused.
 */
function xg_unfurl_validate_url($url)
{
    try {
        if (!is_string($url)) {
            return null;
        }
        $url = trim($url);
        $len = strlen($url);
        if ($len === 0 || $len > 2048) {
            return null;
        }
        // No whitespace, controls, DEL, or backslashes anywhere.
        if (preg_match('/[\x00-\x20\x7F\\\\]/', $url) === 1) {
            return null;
        }
        // Invite links must never be unfurled (they carry room ids).
        if (strpos($url, '#g=') !== false || strpos($url, '#d=') !== false) {
            return null;
        }

        $parts = parse_url($url);
        if ($parts === false || !isset($parts['scheme']) || !isset($parts['host'])) {
            return null;
        }
        $scheme = strtolower($parts['scheme']);
        if ($scheme !== 'http' && $scheme !== 'https') {
            return null;
        }
        // No embedded credentials, ever.
        if (isset($parts['user']) || isset($parts['pass'])) {
            return null;
        }
        $defaultPort = ($scheme === 'https') ? 443 : 80;
        if (isset($parts['port']) && (int) $parts['port'] !== $defaultPort) {
            return null;
        }

        $host = strtolower(trim($parts['host']));
        // Strip IPv6 literal brackets (parse_url keeps them).
        $isBracketed = false;
        if (strlen($host) >= 2 && $host[0] === '[' && substr($host, -1) === ']') {
            $host = substr($host, 1, -1);
            $isBracketed = true;
        }
        // A single trailing root dot is harmless; normalise it away.
        if (!$isBracketed && substr($host, -1) === '.') {
            $host = substr($host, 0, -1);
        }
        if ($host === '') {
            return null;
        }

        // Credential-looking query parameters: refuse the whole URL so
        // secrets are never fetched, cached, or reflected anywhere.
        $query = isset($parts['query']) ? $parts['query'] : null;
        if ($query !== null && $query !== '') {
            $banned = array(
                'token' => true, 'access_token' => true, 'api_key' => true,
                'apikey' => true, 'password' => true, 'secret' => true,
                'auth' => true, 'session' => true, 'key' => true,
                'sig' => true, 'signature' => true, 'jwt' => true,
                'code' => true, 'otp' => true, 'sessionid' => true,
                'session_id' => true, 'access-token' => true,
                'auth_token' => true, 'credential' => true,
            );
            foreach (explode('&', $query) as $pair) {
                if ($pair === '') {
                    continue;
                }
                $eq = strpos($pair, '=');
                $key = ($eq === false) ? $pair : substr($pair, 0, $eq);
                $key = strtolower(urldecode($key));
                if (isset($banned[$key])
                    || strpos($key, 'x-amz-') === 0
                    || strpos($key, 'x-goog-') === 0) {
                    return null;
                }
            }
        }

        $isIp = false;
        $ipVersion = 0;
        if (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
            $isIp = true;
            $ipVersion = 4;
        } elseif (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false) {
            $isIp = true;
            $ipVersion = 6;
        }

        if ($isIp) {
            if ($ipVersion === 6 && !$isBracketed) {
                return null; // IPv6 literals must be bracketed in URLs.
            }
            if (!xg_unfurl_ip_is_public($host)) {
                return null;
            }
        } else {
            if ($isBracketed) {
                return null; // Brackets are only for IP literals.
            }
            // IDN -> punycode when needed; refuse unconvertible names.
            if (preg_match('/[^\x00-\x7F]/', $host) === 1) {
                if (!function_exists('idn_to_ascii')) {
                    return null;
                }
                $variant = defined('INTL_IDNA_VARIANT_UTS46')
                    ? INTL_IDNA_VARIANT_UTS46 : 0;
                $ascii = @idn_to_ascii($host, IDNA_DEFAULT, $variant);
                if (!is_string($ascii) || $ascii === '') {
                    return null;
                }
                $host = strtolower($ascii);
            }
            if (strlen($host) > 253) {
                return null;
            }
            // At least two labels (rejects single-label intranet names),
            // LDH labels only (rejects underscores and empty labels).
            if (preg_match(
                '/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?' .
                '(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/',
                $host
            ) !== 1) {
                return null;
            }
            $labels = explode('.', $host);
            $tld = $labels[count($labels) - 1];
            // All-numeric TLDs are inet_aton-style IP obfuscations
            // (e.g. 127.1, 0x7f.0.0.1), never real public hostnames.
            if (preg_match('/^[0-9]+$/', $tld) === 1) {
                return null;
            }
            if ($host === 'localhost' || substr($host, -10) === '.localhost') {
                return null;
            }
            foreach (array('.local', '.internal', '.lan', '.home', '.corp') as $suffix) {
                if (substr($host, -strlen($suffix)) === $suffix) {
                    return null;
                }
            }
            // Never unfurl ourselves (loop / invite-preview
            // recursion) — including this API site itself: its
            // GET endpoints have side effects a fetch must not
            // trigger (e.g. a poll URL consuming a view-once
            // delivery), and other tenants on the shared
            // *.hostingersite.com domain are not link previews.
            foreach (array('global-chat.is-a.dev', 'x-group.is-a.dev', 'hostingersite.com') as $own) {
                if ($host === $own || substr($host, -strlen($own) - 1) === '.' . $own) {
                    return null;
                }
            }
            if (function_exists('xg_site_base')) {
                $ownBase = xg_site_base();
                if ($ownBase !== '') {
                    $ownHost = parse_url($ownBase, PHP_URL_HOST);
                    if (is_string($ownHost) && strtolower($ownHost) === $host) {
                        return null;
                    }
                }
            }
        }

        $path = isset($parts['path']) ? $parts['path'] : '';
        if ($path === '') {
            $path = '/';
        } elseif ($path[0] !== '/') {
            $path = '/' . $path;
        }

        $authority = ($ipVersion === 6) ? '[' . $host . ']' : $host;
        // Only default ports are allowed and they are omitted from the
        // fetch URL, so Host/SNI/cert checks see the canonical name.
        $fetchUrl = $scheme . '://' . $authority . $path;
        if ($query !== null && $query !== '') {
            $fetchUrl .= '?' . $query;
        }

        return array(
            'scheme' => $scheme,
            'host' => $host,
            'port' => $defaultPort,
            'path' => $path,
            'query' => $query,
            'authority' => $authority,
            'fetch_url' => $fetchUrl,
            'is_ip' => $isIp,
            'ip_version' => $ipVersion,
        );
    } catch (Throwable $e) {
        return null;
    }
}

/** True when $ip is a globally routable unicast address. */
function xg_unfurl_ip_is_public($ip)
{
    try {
        if (!is_string($ip)) {
            return false;
        }
        $bin = @inet_pton($ip);
        if ($bin === false) {
            return false;
        }
        if (strlen($bin) === 4) {
            $blocked = array(
                array('0.0.0.0', 8),        // "this" network
                array('10.0.0.0', 8),       // private
                array('100.64.0.0', 10),    // CGNAT shared address space
                array('127.0.0.0', 8),      // loopback
                array('169.254.0.0', 16),   // link-local
                array('172.16.0.0', 12),    // private
                array('192.0.0.0', 24),     // IETF protocol assignments
                array('192.0.2.0', 24),     // TEST-NET-1 documentation
                array('192.88.99.0', 24),   // 6to4 relay anycast (deprecated)
                array('192.168.0.0', 16),   // private
                array('198.18.0.0', 15),    // benchmarking
                array('198.51.100.0', 24),  // TEST-NET-2 documentation
                array('203.0.113.0', 24),   // TEST-NET-3 documentation
                array('224.0.0.0', 4),      // multicast
                array('240.0.0.0', 4),      // reserved (incl. broadcast)
            );
        } elseif (strlen($bin) === 16) {
            $blocked = array(
                array('::', 128),              // unspecified
                array('::1', 128),             // loopback
                array('::', 96),               // IPv4-compatible (deprecated)
                array('::ffff:0.0.0.0', 96),   // IPv4-mapped
                array('::ffff:0:0', 96),       // IPv4-translated
                array('64:ff9b::', 96),        // NAT64 well-known prefix
                array('64:ff9b:1::', 48),      // NAT64 local-use
                array('2001::', 23),           // IETF special registry
                array('100::', 64),            // discard-only
                array('2001::', 32),           // Teredo
                array('2001:2::', 48),         // benchmarking
                array('2001:db8::', 32),       // documentation
                array('2001:10::', 28),        // ORCHID (deprecated)
                array('2001:20::', 28),        // ORCHIDv2
                array('2002::', 16),           // 6to4
                array('5f00::', 16),           // SRv6 SIDs
                array('fc00::', 7),            // unique-local
                array('fe80::', 10),           // link-local
                array('fec0::', 10),           // site-local (deprecated)
                array('ff00::', 8),            // multicast
            );
        } else {
            return false;
        }
        foreach ($blocked as $range) {
            $netBin = @inet_pton($range[0]);
            if ($netBin === false || strlen($netBin) !== strlen($bin)) {
                continue;
            }
            if (xg_unfurl_prefix_match($bin, $netBin, (int) $range[1])) {
                return false;
            }
        }
        return true;
    } catch (Throwable $e) {
        return false;
    }
}

/** Binary prefix comparison for CIDR checks. */
function xg_unfurl_prefix_match($bin, $netBin, $bits)
{
    $fullBytes = intdiv($bits, 8);
    if ($fullBytes > 0 && substr($bin, 0, $fullBytes) !== substr($netBin, 0, $fullBytes)) {
        return false;
    }
    $rem = $bits % 8;
    if ($rem === 0) {
        return true;
    }
    $mask = (0xFF << (8 - $rem)) & 0xFF;
    return (ord($bin[$fullBytes]) & $mask) === (ord($netBin[$fullBytes]) & $mask);
}

/**
 * Resolve a validated host to IPs and require EVERY answer to be
 * public. Returns a list of IPs (IPv4 first, for pinning preference)
 * or null when resolution fails or any answer is non-public.
 */
function xg_unfurl_resolve_public_ips($info)
{
    try {
        if (!empty($info['is_ip'])) {
            return xg_unfurl_ip_is_public($info['host']) ? array($info['host']) : null;
        }
        $host = $info['host'];
        $ips = array();

        $records = @dns_get_record($host, DNS_A + DNS_AAAA);
        if (is_array($records)) {
            foreach ($records as $rec) {
                if (!is_array($rec)) {
                    continue;
                }
                if (isset($rec['ip']) && is_string($rec['ip'])) {
                    $ips[] = $rec['ip'];
                }
                if (isset($rec['ipv6']) && is_string($rec['ipv6'])) {
                    $ips[] = $rec['ipv6'];
                }
            }
        }
        if (count($ips) === 0) {
            $list = @gethostbynamel($host);
            if (is_array($list)) {
                foreach ($list as $ip) {
                    if (is_string($ip)) {
                        $ips[] = $ip;
                    }
                }
            }
        }
        if (count($ips) === 0) {
            return null;
        }

        $seen = array();
        $v4 = array();
        $v6 = array();
        foreach ($ips as $ip) {
            $key = strtolower($ip);
            if (isset($seen[$key])) {
                continue;
            }
            $seen[$key] = true;
            $valid4 = filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false;
            $valid6 = filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false;
            if (!$valid4 && !$valid6) {
                return null;
            }
            // One bad answer poisons the lookup: a rebinding attacker
            // must not be able to hide a private address in the set.
            if (!xg_unfurl_ip_is_public($ip)) {
                return null;
            }
            if ($valid4) {
                $v4[] = $ip;
            } else {
                $v6[] = $ip;
            }
        }
        $all = array_merge($v4, $v6);
        return count($all) > 0 ? $all : null;
    } catch (Throwable $e) {
        return null;
    }
}

/* ------------------------------------------------------------------ */
/* Relative URL resolution (redirects and og:image)                    */
/* ------------------------------------------------------------------ */

/**
 * Resolve $ref against a validated base info array. Returns an
 * absolute URL string (still to be validated by the caller) or null.
 */
function xg_unfurl_resolve_relative($baseInfo, $ref)
{
    try {
        if (!is_array($baseInfo) || !is_string($ref)) {
            return null;
        }
        $ref = trim($ref);
        if ($ref === '') {
            return null;
        }
        // Spaces in Location/og:image are common in the wild; encode
        // rather than refuse. Other controls/backslashes are refused
        // by validation later.
        $ref = str_replace(' ', '%20', $ref);
        if (preg_match('/[\x00-\x1F\x7F\\\\]/', $ref) === 1) {
            return null;
        }

        // Absolute URI (has a scheme): hand back as-is for validation.
        if (preg_match('/^[a-zA-Z][a-zA-Z0-9+.-]*:/', $ref) === 1) {
            return $ref;
        }
        $origin = $baseInfo['scheme'] . '://' . $baseInfo['authority'];

        if (substr($ref, 0, 2) === '//') {
            return $baseInfo['scheme'] . ':' . $ref;
        }
        if ($ref[0] === '/') {
            return $origin . xg_unfurl_normalize_path($ref);
        }
        if ($ref[0] === '?') {
            return $origin . $baseInfo['path'] . $ref;
        }
        if ($ref[0] === '#') {
            // Fragment-only redirect: same document. Returning the base
            // URL lets the redirect hop cap terminate any loop.
            $base = $origin . $baseInfo['path'];
            if (isset($baseInfo['query']) && $baseInfo['query'] !== null && $baseInfo['query'] !== '') {
                $base .= '?' . $baseInfo['query'];
            }
            return $base;
        }

        // Relative path: merge with the base path's directory, keeping
        // any query/fragment suffix of the reference intact.
        $suffix = '';
        $pathPart = $ref;
        $cut = strcspn($ref, '?#');
        if ($cut < strlen($ref)) {
            $pathPart = substr($ref, 0, $cut);
            $suffix = substr($ref, $cut);
        }
        $basePath = $baseInfo['path'];
        $slash = strrpos($basePath, '/');
        $dir = ($slash === false) ? '/' : substr($basePath, 0, $slash + 1);
        return $origin . xg_unfurl_normalize_path($dir . $pathPart) . $suffix;
    } catch (Throwable $e) {
        return null;
    }
}

/** Remove dot segments from an absolute path (RFC 3986 section 5.2.4). */
function xg_unfurl_normalize_path($path)
{
    // Split off any query/fragment suffix first.
    $suffix = '';
    $cut = strcspn($path, '?#');
    if ($cut < strlen($path)) {
        $suffix = substr($path, $cut);
        $path = substr($path, 0, $cut);
    }
    $trailingSlash = (substr($path, -1) === '/'
        || substr($path, -2) === '/.'
        || substr($path, -3) === '/..');
    $out = array();
    foreach (explode('/', $path) as $segment) {
        if ($segment === '' || $segment === '.') {
            continue;
        }
        if ($segment === '..') {
            array_pop($out);
            continue;
        }
        $out[] = $segment;
    }
    $result = '/' . implode('/', $out);
    if ($trailingSlash && substr($result, -1) !== '/') {
        $result .= '/';
    }
    return $result . $suffix;
}

/* ------------------------------------------------------------------ */
/* Guarded fetching (cURL only, pinned IP, manual redirects)           */
/* ------------------------------------------------------------------ */

/**
 * Fetch $url with every SSRF guard applied on every redirect hop.
 * Returns array('body', 'content_type', 'charset', 'final_url',
 * 'final_info') on HTTP 200 with an allowed Content-Type, else null.
 * Total budget 5s across the whole redirect chain, 2s connect cap,
 * $maxBytes enforced while streaming.
 */
function xg_unfurl_fetch($url, $accept, $maxBytes, $allowedTypes)
{
    try {
        if (!function_exists('curl_init') || !function_exists('curl_setopt_array')) {
            return null; // Fail closed without cURL: no fallback fetcher.
        }
        $current = $url;
        $initialScheme = null;
        $deadline = microtime(true) + 5.0;

        // Initial request plus at most 3 redirects.
        for ($hop = 0; $hop <= 3; $hop++) {
            $info = xg_unfurl_validate_url($current);
            if ($info === null) {
                return null;
            }
            if ($initialScheme === null) {
                $initialScheme = $info['scheme'];
            } elseif ($initialScheme === 'https' && $info['scheme'] !== 'https') {
                return null; // no https -> http downgrade on redirect
            }
            $ips = xg_unfurl_resolve_public_ips($info);
            if ($ips === null || count($ips) === 0) {
                return null;
            }
            $remainingMs = (int) floor(($deadline - microtime(true)) * 1000);
            if ($remainingMs <= 0) {
                return null;
            }

            $body = '';
            $received = 0;
            $tooBig = false;
            $headers = array();
            $headerBytes = 0;
            $headerTooBig = false;
            $statusFromHeaders = 0;

            $ch = curl_init();
            if ($ch === false) {
                return null;
            }
            try {
                $options = array(
                    CURLOPT_URL => $info['fetch_url'],
                    CURLOPT_HTTPGET => true,
                    CURLOPT_RETURNTRANSFER => false,
                    CURLOPT_HEADER => false,
                    CURLOPT_FOLLOWLOCATION => false,
                    CURLOPT_MAXREDIRS => 0,
                    CURLOPT_CONNECTTIMEOUT_MS => min(2000, $remainingMs),
                    CURLOPT_TIMEOUT_MS => $remainingMs,
                    CURLOPT_NOSIGNAL => true,
                    CURLOPT_FRESH_CONNECT => true,
                    CURLOPT_FORBID_REUSE => true,
                    CURLOPT_SSL_VERIFYPEER => true,
                    CURLOPT_SSL_VERIFYHOST => 2,
                    CURLOPT_USERAGENT => 'XGroup-LinkPreview/1.0 (+https://x-group.is-a.dev/)',
                    CURLOPT_HTTPHEADER => array('Accept: ' . $accept),
                    CURLOPT_ENCODING => '',
                    CURLOPT_BUFFERSIZE => 16384,
                    // No CURLOPT_COOKIE* and no auth options are set:
                    // no cookies are sent or stored, ever.
                    CURLOPT_WRITEFUNCTION => function ($ch, $data) use (
                        &$body, &$received, &$tooBig, &$statusFromHeaders, $maxBytes
                    ) {
                        $len = strlen($data);
                        $received += $len;
                        if ($received > $maxBytes) {
                            $tooBig = true;
                            return 0; // Abort the transfer.
                        }
                        $isRedirect = in_array(
                            $statusFromHeaders, array(301, 302, 303, 307, 308), true
                        );
                        if (!$isRedirect) {
                            $body .= $data;
                        }
                        return $len;
                    },
                    CURLOPT_HEADERFUNCTION => function ($ch, $line) use (
                        &$headers, &$headerBytes, &$headerTooBig, &$statusFromHeaders
                    ) {
                        $len = strlen($line);
                        $headerBytes += $len;
                        if ($headerBytes > 65536) {
                            $headerTooBig = true;
                            return 0;
                        }
                        $trimmed = trim($line);
                        if (preg_match('#^HTTP/\S+\s+(\d{3})#', $trimmed, $m) === 1) {
                            // New response block (e.g. after 100-continue).
                            $statusFromHeaders = (int) $m[1];
                            $headers = array();
                        } elseif ($trimmed !== '') {
                            $colon = strpos($trimmed, ':');
                            if ($colon !== false) {
                                $name = strtolower(trim(substr($trimmed, 0, $colon)));
                                $value = trim(substr($trimmed, $colon + 1));
                                if ($name !== '') {
                                    $headers[$name] = $value;
                                }
                            }
                        }
                        return $len;
                    },
                );

                // Pin the validated IP. Host header, SNI and certificate
                // verification still use the hostname from the URL.
                if (empty($info['is_ip'])) {
                    $pinIp = $ips[0];
                    $pinAddr = (strpos($pinIp, ':') !== false)
                        ? '[' . $pinIp . ']' : $pinIp;
                    $options[CURLOPT_RESOLVE] = array(
                        $info['host'] . ':' . $info['port'] . ':' . $pinAddr,
                    );
                    if (defined('CURLOPT_IPRESOLVE')) {
                        $options[CURLOPT_IPRESOLVE] = (strpos($pinIp, ':') !== false)
                            ? CURL_IPRESOLVE_V6 : CURL_IPRESOLVE_V4;
                    }
                }
                if (defined('CURLOPT_PROTOCOLS') && defined('CURLPROTO_HTTP')
                    && defined('CURLPROTO_HTTPS')) {
                    $options[CURLOPT_PROTOCOLS] = CURLPROTO_HTTP | CURLPROTO_HTTPS;
                }
                if (defined('CURLOPT_REDIR_PROTOCOLS') && defined('CURLPROTO_HTTP')
                    && defined('CURLPROTO_HTTPS')) {
                    $options[CURLOPT_REDIR_PROTOCOLS] = CURLPROTO_HTTP | CURLPROTO_HTTPS;
                }

                if (!curl_setopt_array($ch, $options)) {
                    return null;
                }
                $ok = curl_exec($ch);
                $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
                $infoContentType = curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
            } finally {
                curl_close($ch);
            }

            if ($tooBig || $headerTooBig || $ok === false) {
                return null;
            }

            if (in_array($status, array(301, 302, 303, 307, 308), true)) {
                if ($hop === 3) {
                    return null; // Redirect budget exhausted.
                }
                if (!isset($headers['location']) || trim($headers['location']) === '') {
                    return null;
                }
                $next = xg_unfurl_resolve_relative($info, $headers['location']);
                if ($next === null) {
                    return null;
                }
                $current = $next; // Fully re-validated next iteration.
                continue;
            }

            if ($status !== 200) {
                return null;
            }

            $rawType = null;
            if (isset($headers['content-type'])) {
                $rawType = $headers['content-type'];
            } elseif (is_string($infoContentType) && $infoContentType !== '') {
                $rawType = $infoContentType;
            }
            if (!is_string($rawType) || trim($rawType) === '') {
                return null; // Missing Content-Type: refuse to guess.
            }
            $typeParts = explode(';', $rawType);
            $contentType = strtolower(trim($typeParts[0]));
            if (!in_array($contentType, $allowedTypes, true)) {
                return null;
            }
            $charset = null;
            if (preg_match('/charset\s*=\s*"?([A-Za-z0-9._-]+)"?/i', $rawType, $m) === 1) {
                $charset = strtolower($m[1]);
            }

            return array(
                'body' => $body,
                'content_type' => $contentType,
                'charset' => $charset,
                'final_url' => $info['fetch_url'],
                'final_info' => $info,
            );
        }
        return null;
    } catch (Throwable $e) {
        return null;
    }
}

/* ------------------------------------------------------------------ */
/* HTML parsing                                                        */
/* ------------------------------------------------------------------ */

/**
 * Parse metadata from an HTML body. Returns array('titles' => [...],
 * 'descriptions' => [...], 'images' => [...]) with candidates in
 * priority order, or null when the body cannot be parsed at all.
 * LIBXML_NONET guarantees no external entity/DTD fetching.
 */
function xg_unfurl_parse_html($body, $headerCharset)
{
    try {
        if (!is_string($body) || trim($body) === '') {
            return null;
        }
        if (!class_exists('DOMDocument') || !function_exists('libxml_use_internal_errors')) {
            return null;
        }

        // Determine charset: HTTP header first, then <meta> sniffing.
        $charset = $headerCharset;
        if (!is_string($charset) || $charset === '') {
            $head = substr($body, 0, 4096);
            if (preg_match('/<meta[^>]+charset\s*=\s*["\']?\s*([A-Za-z0-9._-]+)/i', $head, $m) === 1) {
                $charset = strtolower($m[1]);
            }
        }

        // Normalise to UTF-8 so DOMDocument does not mangle text.
        if (substr($body, 0, 3) === "\xEF\xBB\xBF") {
            $body = substr($body, 3);
        }
        if (is_string($charset) && $charset !== ''
            && $charset !== 'utf-8' && $charset !== 'utf8'
            && preg_match('/^[A-Za-z0-9._-]+$/', $charset) === 1) {
            $converted = null;
            if (function_exists('mb_convert_encoding')) {
                try {
                    $converted = @mb_convert_encoding($body, 'UTF-8', $charset);
                } catch (Throwable $e) {
                    $converted = null;
                }
            }
            if (!is_string($converted) && function_exists('iconv')) {
                $converted = @iconv($charset, 'UTF-8//IGNORE', $body);
            }
            if (is_string($converted) && $converted !== '') {
                $body = $converted;
            }
        }
        // Drop any existing XML prolog, then declare UTF-8 explicitly.
        $body = preg_replace('/^\s*<\?xml[^>]*\?>/i', '', $body, 1);
        if (!is_string($body) || trim($body) === '') {
            return null;
        }
        $html = '<?xml encoding="UTF-8"?>' . $body;

        $prev = libxml_use_internal_errors(true);
        try {
            $doc = new DOMDocument();
            $options = 0;
            if (defined('LIBXML_NONET')) {
                $options |= LIBXML_NONET;
            }
            if (defined('LIBXML_NOERROR')) {
                $options |= LIBXML_NOERROR;
            }
            if (defined('LIBXML_NOWARNING')) {
                $options |= LIBXML_NOWARNING;
            }
            if (defined('LIBXML_COMPACT')) {
                $options |= LIBXML_COMPACT;
            }
            $loaded = @$doc->loadHTML($html, $options);
            libxml_clear_errors();
        } finally {
            libxml_use_internal_errors($prev);
        }
        if ($loaded !== true) {
            return null;
        }

        // First non-empty value per metadata key wins.
        $meta = array();
        $metaNodes = $doc->getElementsByTagName('meta');
        if ($metaNodes !== null) {
            foreach ($metaNodes as $node) {
                if (!($node instanceof DOMElement)) {
                    continue;
                }
                $key = '';
                foreach (array('property', 'name') as $attr) {
                    $val = strtolower(trim($node->getAttribute($attr)));
                    if ($val !== '') {
                        $key = $val;
                        break;
                    }
                }
                if ($key === '' || isset($meta[$key])) {
                    continue;
                }
                $content = trim($node->getAttribute('content'));
                if ($content !== '') {
                    $meta[$key] = $content;
                }
            }
        }

        $titleTag = null;
        $titleNodes = $doc->getElementsByTagName('title');
        if ($titleNodes !== null && $titleNodes->length > 0) {
            $first = $titleNodes->item(0);
            if ($first !== null) {
                $text = trim($first->textContent);
                if ($text !== '') {
                    $titleTag = $text;
                }
            }
        }

        $titles = array();
        foreach (array('og:title', 'twitter:title') as $key) {
            if (isset($meta[$key])) {
                $titles[] = $meta[$key];
            }
        }
        if ($titleTag !== null) {
            $titles[] = $titleTag;
        }

        $descriptions = array();
        foreach (array('og:description', 'twitter:description', 'description') as $key) {
            if (isset($meta[$key])) {
                $descriptions[] = $meta[$key];
            }
        }

        $images = array();
        foreach (array('og:image', 'og:image:secure_url', 'og:image:url',
                       'twitter:image', 'twitter:image:src') as $key) {
            if (isset($meta[$key])) {
                $images[] = html_entity_decode($meta[$key], ENT_QUOTES | ENT_HTML5, 'UTF-8');
            }
        }

        return array(
            'titles' => $titles,
            'descriptions' => $descriptions,
            'images' => $images,
        );
    } catch (Throwable $e) {
        return null;
    }
}

/** Clean a candidate text value; returns '' when nothing usable remains. */
function xg_unfurl_clean_text($text, $maxChars)
{
    try {
        if (!is_string($text)) {
            return '';
        }
        $text = html_entity_decode($text, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $text = strip_tags($text);
        $text = str_replace("\xC2\xA0", ' ', $text); // NBSP -> space
        $cleaned = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $text);
        if (!is_string($cleaned)) {
            $cleaned = preg_replace('/[\x00-\x1F\x7F]+/', ' ', $text);
        }
        if (!is_string($cleaned)) {
            return '';
        }
        $collapsed = preg_replace('/\s+/u', ' ', $cleaned);
        if (!is_string($collapsed)) {
            $collapsed = preg_replace('/\s+/', ' ', $cleaned);
        }
        if (!is_string($collapsed)) {
            return '';
        }
        $collapsed = trim($collapsed);
        if (function_exists('mb_strlen') && function_exists('mb_substr')) {
            if (mb_strlen($collapsed, 'UTF-8') > $maxChars) {
                $collapsed = trim(mb_substr($collapsed, 0, $maxChars, 'UTF-8'));
            }
        } elseif (strlen($collapsed) > $maxChars) {
            $collapsed = trim(substr($collapsed, 0, $maxChars));
        }
        return $collapsed;
    } catch (Throwable $e) {
        return '';
    }
}

/** First candidate that cleans to non-empty text, capped; else ''. */
function xg_unfurl_pick_text($candidates, $maxChars)
{
    if (!is_array($candidates)) {
        return '';
    }
    foreach ($candidates as $candidate) {
        $clean = xg_unfurl_clean_text($candidate, $maxChars);
        if ($clean !== '') {
            return $clean;
        }
    }
    return '';
}

/* ------------------------------------------------------------------ */
/* Thumbnailing (re-encode locally; never hotlink)                     */
/* ------------------------------------------------------------------ */

/**
 * Fetch an image through the same SSRF guards, verify type by both
 * Content-Type and magic bytes, re-encode with GD (max width 800, no
 * upscale, JPEG quality 82) into thumbs/, and return the relative
 * path. Any failure returns null.
 */
function xg_unfurl_make_thumb($imageUrl)
{
    $src = null;
    $dst = null;
    try {
        $allowed = array('image/jpeg', 'image/png', 'image/gif', 'image/webp');
        $fetched = xg_unfurl_fetch(
            $imageUrl,
            'image/jpeg,image/png,image/gif,image/webp',
            3 * 1024 * 1024,
            $allowed
        );
        if ($fetched === null) {
            return null;
        }
        $data = $fetched['body'];
        $type = $fetched['content_type'];
        if (!is_string($data) || strlen($data) < 12) {
            return null;
        }

        // Magic bytes must agree with the declared Content-Type.
        $magicOk = false;
        $expectedImageType = null;
        if ($type === 'image/jpeg') {
            $magicOk = substr($data, 0, 3) === "\xFF\xD8\xFF";
            $expectedImageType = IMAGETYPE_JPEG;
        } elseif ($type === 'image/png') {
            $magicOk = substr($data, 0, 8) === "\x89PNG\r\n\x1A\n";
            $expectedImageType = IMAGETYPE_PNG;
        } elseif ($type === 'image/gif') {
            $head = substr($data, 0, 6);
            $magicOk = ($head === 'GIF87a' || $head === 'GIF89a');
            $expectedImageType = IMAGETYPE_GIF;
        } elseif ($type === 'image/webp') {
            $magicOk = substr($data, 0, 4) === 'RIFF'
                && substr($data, 8, 4) === 'WEBP';
            $expectedImageType = IMAGETYPE_WEBP;
        }
        if (!$magicOk) {
            return null;
        }

        // Dimensions and pixel cap BEFORE decoding (decompression bomb
        // guard): reject anything over 25 megapixels.
        $size = @getimagesizefromstring($data);
        if (!is_array($size) || !isset($size[0], $size[1], $size[2])) {
            return null;
        }
        $width = (int) $size[0];
        $height = (int) $size[1];
        if ($width <= 0 || $height <= 0) {
            return null;
        }
        if ($expectedImageType !== null && (int) $size[2] !== $expectedImageType) {
            return null;
        }
        if ($width > (int) floor(25000000 / $height)) {
            return null;
        }

        foreach (array('imagecreatefromstring', 'imagecreatetruecolor',
                       'imagecopyresampled', 'imagejpeg', 'imagesx', 'imagesy') as $fn) {
            if (!function_exists($fn)) {
                return null; // No GD: image=null, never hotlink.
            }
        }

        // For animated GIF/WebP, GD decodes the first frame.
        $src = @imagecreatefromstring($data);
        if ($src === false || (!is_object($src) && !is_resource($src))) {
            return null;
        }
        $srcW = imagesx($src);
        $srcH = imagesy($src);
        if ($srcW <= 0 || $srcH <= 0 || $srcW > (int) floor(25000000 / $srcH)) {
            return null;
        }

        $dstW = min(800, $srcW);
        $dstH = max(1, (int) round($srcH * $dstW / $srcW));
        $dst = imagecreatetruecolor($dstW, $dstH);
        if ($dst === false || (!is_object($dst) && !is_resource($dst))) {
            return null;
        }
        // Flatten transparency onto white for JPEG output. Re-encoding
        // also strips EXIF/metadata and any embedded payloads.
        $white = imagecolorallocate($dst, 255, 255, 255);
        if ($white !== false) {
            imagefill($dst, 0, 0, $white);
        }
        imagealphablending($dst, true);
        if (!imagecopyresampled($dst, $src, 0, 0, 0, 0, $dstW, $dstH, $srcW, $srcH)) {
            return null;
        }

        $dir = xg_unfurl_thumb_dir();
        if ($dir === null) {
            return null;
        }
        for ($attempt = 0; $attempt < 5; $attempt++) {
            $name = xg_unfurl_random_hex32();
            if ($name === null) {
                return null;
            }
            $path = $dir . '/' . $name . '.jpg';
            if (file_exists($path)) {
                continue;
            }
            if (!@imagejpeg($dst, $path, 82)) {
                if (is_file($path)) {
                    @unlink($path);
                }
                return null;
            }
            if (!is_file($path) || @filesize($path) === 0) {
                if (is_file($path)) {
                    @unlink($path);
                }
                return null;
            }
            @chmod($path, 0644);
            return 'thumbs/' . $name . '.jpg';
        }
        return null;
    } catch (Throwable $e) {
        return null;
    } finally {
        if ((is_object($src) || is_resource($src)) && function_exists('imagedestroy')) {
            @imagedestroy($src);
        }
        if ((is_object($dst) || is_resource($dst)) && function_exists('imagedestroy')) {
            @imagedestroy($dst);
        }
    }
}

/** 32 lowercase hex chars from a CSPRNG, or null. */
function xg_unfurl_random_hex32()
{
    try {
        if (function_exists('random_bytes')) {
            return bin2hex(random_bytes(16));
        }
    } catch (Throwable $e) {
        // Fall through to the OpenSSL source.
    }
    try {
        if (function_exists('openssl_random_pseudo_bytes')) {
            $bytes = openssl_random_pseudo_bytes(16, $strong);
            if (is_string($bytes) && strlen($bytes) === 16 && $strong) {
                return bin2hex($bytes);
            }
        }
    } catch (Throwable $e) {
        // No secure source available.
    }
    return null;
}

/* The URL as stored in the cache: scheme + host + path only.
   The query string (which may carry private parameters the
   banned-key list did not catch) is never persisted; the
   cache key is the hash of the full URL. */
function xg_unfurl_redacted_url($info)
{
    if (!is_array($info)) {
        return '';
    }
    return $info['scheme'] . '://' . $info['authority'] . $info['path'];
}

/* ------------------------------------------------------------------ */
/* Cache (lazy table creation; any failure means "uncached")           */
/* ------------------------------------------------------------------ */

/**
 * PDO handle via lib.php xg_db(), optionally ensuring the cache table
 * exists (once per request). Returns null when caching is unavailable;
 * callers then simply proceed uncached. Note: xg_db() itself exits the
 * request on a connection failure (lib.php behaviour) - only table /
 * query failures are absorbable here.
 */
function xg_unfurl_db($createTable)
{
    static $pdo = null;
    static $triedConnect = false;
    static $tableReady = false;
    static $tableFailed = false;

    try {
        if (!$triedConnect) {
            $triedConnect = true;
            if (!function_exists('xg_db')) {
                return null;
            }
            $candidate = xg_db();
            if ($candidate instanceof PDO) {
                $pdo = $candidate;
            }
        }
        if ($pdo === null) {
            return null;
        }
        if ($createTable && !$tableReady) {
            if ($tableFailed) {
                return null;
            }
            try {
                $pdo->exec(
                    'CREATE TABLE IF NOT EXISTS unfurl_cache (' .
                    'url_hash CHAR(64) NOT NULL, ' .
                    'url TEXT NOT NULL, ' .
                    'ok TINYINT NOT NULL DEFAULT 0, ' .
                    'title VARCHAR(255) NOT NULL DEFAULT \'\', ' .
                    'description VARCHAR(512) NOT NULL DEFAULT \'\', ' .
                    'thumb_path VARCHAR(128) NULL, ' .
                    'fetched_at INT NOT NULL DEFAULT 0, ' .
                    'expires_at INT NOT NULL DEFAULT 0, ' .
                    'PRIMARY KEY (url_hash), ' .
                    'KEY idx_unfurl_expires (expires_at)' .
                    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
                );
                $tableReady = true;
            } catch (Throwable $e) {
                $tableFailed = true;
                return null;
            }
        }
        return $pdo;
    } catch (Throwable $e) {
        return null;
    }
}

function xg_unfurl_cache_get($pdo, $hash)
{
    try {
        $stmt = $pdo->prepare(
            'SELECT url_hash, url, ok, title, description, thumb_path, ' .
            'fetched_at, expires_at FROM unfurl_cache WHERE url_hash = ? LIMIT 1'
        );
        $stmt->execute(array($hash));
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return is_array($row) ? $row : null;
    } catch (Throwable $e) {
        return null;
    }
}

function xg_unfurl_cache_store($pdo, $hash, $url, $ok, $title, $description, $thumbPath, $ttl)
{
    try {
        if ($pdo === null) {
            return false;
        }
        $now = time();
        $stmt = $pdo->prepare(
            'INSERT INTO unfurl_cache ' .
            '(url_hash, url, ok, title, description, thumb_path, fetched_at, expires_at) ' .
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' .
            'ON DUPLICATE KEY UPDATE url = VALUES(url), ok = VALUES(ok), ' .
            'title = VALUES(title), description = VALUES(description), ' .
            'thumb_path = VALUES(thumb_path), fetched_at = VALUES(fetched_at), ' .
            'expires_at = VALUES(expires_at)'
        );
        $stmt->execute(array(
            $hash,
            $url,
            (int) $ok,
            (string) $title,
            (string) $description,
            $thumbPath,
            $now,
            $now + (int) $ttl,
        ));
        return true;
    } catch (Throwable $e) {
        return false;
    }
}

/** Negative-cache a failure for 1 hour and drop any stale thumbnail. */
function xg_unfurl_cache_negative($pdo, $hash, $url, $oldThumb)
{
    if ($pdo === null) {
        return;
    }
    $stored = xg_unfurl_cache_store($pdo, $hash, $url, 0, '', '', null, 3600);
    if ($stored && $oldThumb !== null) {
        xg_unfurl_unlink_thumb($oldThumb);
    }
}
