<?php
/* X Group — Web Push sender (tools/server-api/webpush.php).
 *
 * Sends Web Push notifications the standard way: a VAPID JWT
 * (ES256) for authentication and an RFC 8291 aes128gcm-encrypted
 * payload. Plain PHP + the openssl and hash extensions only — no
 * Composer, no library. The server holds its OWN VAPID keypair
 * (generated once at deploy, private key in config.php); the
 * client subscribes under the server's public key (GET /api/vapid)
 * and posts the subscription to /api/push/subscribe.
 *
 * The payload is GENERIC: {"v":2, "from":"X Group",
 * "preview":"New message", "g":"<room>", "t":"<title>",
 * "u":"/#g=<id>" | "/#d=<peer pubkey>"} — room hint + exact-chat
 * url, never sender name or message text. The worker gates on
 * the device's room list and shows "New message".
 *
 * NOTE: this file cannot be tested on the build machine (no PHP
 * there). It is written against the documented behaviour of
 * openssl_pkey_derive (PHP >= 7.3), hash_hkdf (PHP >= 7.1.2) and
 * openssl_encrypt('aes-128-gcm'). The first live push after
 * deploy is the real test — see README.md.
 */

function wp_b64url_encode($bin) {
    return rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');
}

function wp_b64url_decode($s) {
    if (!is_string($s) || $s === '') return false;
    $s = strtr($s, '-_', '+/');
    $pad = strlen($s) % 4;
    if ($pad) $s .= str_repeat('=', 4 - $pad);
    $d = base64_decode($s, true);
    return $d === false ? false : $d;
}

/* ECDSA signature: OpenSSL returns DER (SEQUENCE of two
   INTEGERs); JWT needs the raw 64-byte R||S form. */
function wp_der_to_raw($der) {
    if (!is_string($der) || strlen($der) < 8 || ord($der[0]) !== 0x30) return null;
    $p = 1;
    $len = ord($der[$p++]);
    if ($len & 0x80) {
        $n = $len & 0x7f;
        if ($n <= 0 || $n > 4) return null;
        $len = 0;
        for ($i = 0; $i < $n; $i++) $len = ($len << 8) | ord($der[$p++]);
    }
    if ($p >= strlen($der) || ord($der[$p]) !== 0x02) return null;
    $p++;
    $lenR = ord($der[$p++]);
    $r = substr($der, $p, $lenR); $p += $lenR;
    if ($p >= strlen($der) || ord($der[$p]) !== 0x02) return null;
    $p++;
    $lenS = ord($der[$p++]);
    $s = substr($der, $p, $lenS);
    if ($r === false || $s === false) return null;
    $r = ltrim($r, "\x00");
    $s = ltrim($s, "\x00");
    if (strlen($r) > 32 || strlen($s) > 32) return null;
    return str_pad($r, 32, "\x00", STR_PAD_LEFT) . str_pad($s, 32, "\x00", STR_PAD_LEFT);
}

/* Uncompressed P-256 public point (65 bytes, 0x04 || x || y) for
   an EC private key resource, base64url-encoded. */
function wp_public_point_b64($privKey) {
    $det = openssl_pkey_get_details($privKey);
    if (!is_array($det) || !isset($det['ec']['x']) || !isset($det['ec']['y'])) return null;
    /* M8: OpenSSL strips leading zero bytes from EC coordinates
       (~1 in 128 keys per coordinate) — left-pad to 32 instead
       of rejecting a perfectly good key. */
    $x = str_pad($det['ec']['x'], 32, "\x00", STR_PAD_LEFT);
    $y = str_pad($det['ec']['y'], 32, "\x00", STR_PAD_LEFT);
    if (strlen($x) !== 32 || strlen($y) !== 32) return null;
    return wp_b64url_encode("\x04" . $x . $y);
}

/* The VAPID Authorization header value for a push endpoint:
   'vapid t=<jwt>,k=<server public key>'. $aud is the push
   service origin (scheme://host of the endpoint URL). */
function wp_vapid_auth($aud, $privPem, $subject) {
    $priv = openssl_pkey_get_private($privPem);
    if ($priv === false) return null;
    $pubB64 = wp_public_point_b64($priv);
    if ($pubB64 === null) return null;
    $header = wp_b64url_encode('{"typ":"JWT","alg":"ES256"}');
    $claims = wp_b64url_encode(json_encode(array(
        'aud' => $aud,
        'exp' => time() + 12 * 3600,
        'sub' => $subject,
    )));
    $data = $header . '.' . $claims;
    $ok = openssl_sign($data, $der, $priv, OPENSSL_ALGO_SHA256);
    if (!$ok) return null;
    $raw = wp_der_to_raw($der);
    if ($raw === null) return null;
    return 'vapid t=' . $data . '.' . wp_b64url_encode($raw) . ',k=' . $pubB64;
}

/* ECDH shared secret between a peer's raw public point (base64url,
   65 bytes) and our private key. The peer key is rebuilt as a
   SubjectPublicKeyInfo PEM: the DER prefix below is the fixed
   encoding for id-ecPublicKey + prime256v1. */
function wp_ecdh($peerB64, $privPem) {
    $raw = wp_b64url_decode($peerB64);
    if ($raw === false || strlen($raw) !== 65 || $raw[0] !== "\x04") return null;
    $der = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . $raw;
    $pem = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
    $peer = openssl_pkey_get_public($pem);
    $priv = openssl_pkey_get_private($privPem);
    if ($peer === false || $priv === false) return null;
    $shared = openssl_pkey_derive($peer, $priv, 32);
    return ($shared === false) ? null : $shared;
}

/* RFC 8291 aes128gcm: encrypt $plaintext for a subscription.
   Returns array('body' => bytes, 'salt' => b64url, 'dh' => b64url)
   or null. A FRESH ephemeral keypair is generated per message —
   the VAPID key authenticates; it never encrypts. */
function wp_encrypt_aes128gcm($plaintext, $peerB64, $authB64) {
    $peerRaw = wp_b64url_decode($peerB64);
    $auth = wp_b64url_decode($authB64);
    if ($peerRaw === false || strlen($peerRaw) !== 65 || $auth === false || $auth === '') return null;
    /* Ephemeral sender keypair (P-256). */
    $eph = openssl_pkey_new(array('private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1'));
    if ($eph === false) return null;
    $det = openssl_pkey_get_details($eph);
    if (!is_array($det) || !isset($det['ec']['x']) || !isset($det['ec']['y'])) return null;
    $ephPubRaw = "\x04" . str_pad($det['ec']['x'], 32, "\x00", STR_PAD_LEFT)
        . str_pad($det['ec']['y'], 32, "\x00", STR_PAD_LEFT);   /* M8 padding, as above */
    if (strlen($ephPubRaw) !== 65) return null;
    /* ECDH with the ephemeral private key: build its PEM so
       openssl_pkey_derive can use it. */
    $ephPem = '';
    if (!openssl_pkey_export($eph, $ephPem)) return null;
    $shared = wp_ecdh($peerB64, $ephPem);
    if ($shared === null) return null;
    $salt = random_bytes(16);
    /* IKM = HKDF-Expand(HKDF-Extract(auth, shared),
       'WebPush: info' || 0x00 || recipientPub || senderPub, 32). */
    $context = "WebPush: info\x00" . $peerRaw . $ephPubRaw;
    $ikm = hash_hkdf('sha256', $shared, 32, $context, $auth);
    if ($ikm === false || strlen($ikm) !== 32) return null;
    /* CEK / nonce (RFC 8291 section 3.4, RFC 8188 section 2.3):
       HKDF with the IKM above as input keying material, the
       per-message $salt (sent in the body header) as the HKDF
       SALT, and info = "Content-Encoding: aes128gcm" || 0x00
       (resp. "Content-Encoding: nonce" || 0x00).
       hash_hkdf(algo, ikm, length, info, salt) runs Extract
       with that salt and appends the Expand counter itself.
       The old code passed info . "\x01" and an EMPTY salt, so
       the derived CEK/nonce matched nothing a receiver could
       reproduce: every push arrived undecryptable and the
       browser silently dropped it (closed-app push never
       showed on a real phone). Do not re-add the \x01. */
    $cek = hash_hkdf('sha256', $ikm, 16, "Content-Encoding: aes128gcm\x00", $salt);
    $nonce = hash_hkdf('sha256', $ikm, 12, "Content-Encoding: nonce\x00", $salt);
    if ($cek === false || $nonce === false) return null;
    /* The record is the plaintext plus the 0x02 padding
       delimiter; the 16-byte GCM tag is appended to the wire. */
    $record = $plaintext . "\x02";
    $tag = '';
    $ct = openssl_encrypt($record, 'aes-128-gcm', $cek, OPENSSL_RAW_DATA, $nonce, $tag);
    if ($ct === false || strlen($tag) !== 16) return null;
    $body = $salt . pack('N', 4096) . chr(65) . $ephPubRaw . $ct . $tag;
    return array('body' => $body, 'salt' => wp_b64url_encode($salt), 'dh' => wp_b64url_encode($ephPubRaw));
}

/* Send one push. Returns the HTTP status code (201/200 = ok,
   404/410 = dead subscription, anything else = transient), or
   null when the request itself could not be made. */
function wp_send($endpoint, $p256dhB64, $authB64, $payloadJson, $vapidPrivPem, $vapidSubject, $opts = array()) {
    /* SSRF guard (audit #7): even a subscription row planted
       before the allowlist existed may only be POSTed to a real
       push service over https. Returns 410 so the cron deletes
       such rows as dead instead of retrying them forever. */
    if (function_exists('xg_push_endpoint_allowed') && !xg_push_endpoint_allowed($endpoint)) return 410;
    $parts = parse_url($endpoint);
    if (!is_array($parts) || ($parts['scheme'] ?? '') !== 'https' || empty($parts['host'])) return 410;
    $aud = $parts['scheme'] . '://' . $parts['host'] . (isset($parts['port']) ? ':' . $parts['port'] : '');
    $enc = wp_encrypt_aes128gcm($payloadJson, $p256dhB64, $authB64);
    if ($enc === null) return null;
    $authHeader = wp_vapid_auth($aud, $vapidPrivPem, $vapidSubject);
    if ($authHeader === null) return null;
    $headers = array(
        'Content-Type: application/octet-stream',
        'Content-Encoding: aes128gcm',
        'Encryption: salt=' . $enc['salt'],
        'Crypto-Key: dh=' . $enc['dh'],
        'Authorization: ' . $authHeader,
        /* H4: ~12 h TTL (an offline phone still gets woken when
           it returns; the generic payload + exact-chat tap stay
           true), high urgency for a chat message, and a Topic so
           the push service itself coalesces a burst per room. */
        'TTL: ' . (isset($opts['ttl']) ? max(0, min(86400, (int)$opts['ttl'])) : 43200),
        'Urgency: ' . (isset($opts['urgency']) && in_array($opts['urgency'], array('very-low', 'low', 'normal', 'high'), true) ? $opts['urgency'] : 'high'),
    );
    if (isset($opts['topic']) && is_string($opts['topic'])
        && preg_match('/^[A-Za-z0-9_-]{1,32}$/', $opts['topic']) === 1) {
        $headers[] = 'Topic: ' . $opts['topic'];
    }
    /* cURL first (present on Hostinger), stream fallback. */
    if (function_exists('curl_init')) {
        $ch = curl_init($endpoint);
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_POSTFIELDS, $enc['body']);
        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_TIMEOUT, 5);
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 3);
        curl_setopt($ch, CURLOPT_FOLLOWLOCATION, false);
        if (defined('CURLPROTO_HTTPS')) {
            curl_setopt($ch, CURLOPT_PROTOCOLS, CURLPROTO_HTTPS);
            curl_setopt($ch, CURLOPT_REDIR_PROTOCOLS, CURLPROTO_HTTPS);
        }
        curl_setopt($ch, CURLOPT_HEADER, false);
        curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err = curl_errno($ch);
        curl_close($ch);
        if ($err) return null;
        return $code;
    }
    $ctx = stream_context_create(array('http' => array(
        'method' => 'POST',
        'header' => implode("\r\n", $headers),
        'content' => $enc['body'],
        'timeout' => 5,
        'follow_location' => 0,
        'ignore_errors' => true,
    )));
    $res = @file_get_contents($endpoint, false, $ctx);
    if ($res === false) return null;
    if (isset($http_response_header) && is_array($http_response_header)) {
        foreach ($http_response_header as $h) {
            if (preg_match('/^HTTP\/\S+\s+(\d{3})/', $h, $m)) return (int)$m[1];
        }
    }
    return null;
}
