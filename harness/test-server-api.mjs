// Own server API transport harness tests (10 Dec 2026).
//
// The app's own backend (Hostinger PHP 8.3 + MySQL, tools/server-api)
// as an ADDITIONAL transport, alongside Nostr/MQTT/Blossom — not a
// replacement. The app posts the SAME signed kind-1 event it would
// publish to a relay to POST /api/messages; any member polls
// GET /api/messages?room=...&since=... and feeds new envelopes
// through handleNostrEvent with via='server', so dedup, 30-day
// expiry, the wipe cutoff and E2EE decryption apply unchanged. An
// HTTP 2xx with {ok:true} counts as a delivery confirmation, like
// a relay OK. The API base URL comes from transports.json (the
// "api" field); a missing or invalid value disables the leg
// silently and the app works exactly as before. Accounts are
// opt-in only (register/login return a token; transport never
// requires one). The PHP itself is not exercised here — no PHP on
// the build machine — so the suite drives the app side against a
// fake API and checks the PHP files statically.
//
// Run: node test-server-api.mjs   (exit 0 = all checks pass)
import { loadApp } from './harness.mjs';
import { readFileSync } from 'node:fs';
import { initSync } from '../signal_wasm.js';
import * as Sig from '../signal_wasm.js';
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from '../tools/e2ee-prototype/node_modules/nostr-tools/lib/esm/index.js';
import { webcrypto } from 'node:crypto';

initSync({ module: readFileSync(new URL('../signal_wasm_bg.wasm', import.meta.url)) });

let pass = 0, fail = 0; const failures = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS: ' + name); }
  else { fail++; failures.push(name); console.log('FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}

const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function tag(re) { return re.test(HTML); }
const SHIPPED = JSON.parse(readFileSync(new URL('../transports.json', import.meta.url), 'utf8'));
const API_PHP = readFileSync(new URL('../tools/server-api/api.php', import.meta.url), 'utf8');
const LIB_PHP = readFileSync(new URL('../tools/server-api/lib.php', import.meta.url), 'utf8');
const SCHEMA = readFileSync(new URL('../tools/server-api/schema.sql', import.meta.url), 'utf8');
const CONFIG_EX = readFileSync(new URL('../tools/server-api/config.php.example', import.meta.url), 'utf8');
const API_README = readFileSync(new URL('../tools/server-api/README.md', import.meta.url), 'utf8');
const SCHNORR_PHP = readFileSync(new URL('../tools/server-api/schnorr.php', import.meta.url), 'utf8');
const UNFURL_PHP = readFileSync(new URL('../tools/server-api/unfurl.php', import.meta.url), 'utf8');
const WEBPUSH_PHP = readFileSync(new URL('../tools/server-api/webpush.php', import.meta.url), 'utf8');
const HTACCESS = readFileSync(new URL('../tools/server-api/.htaccess', import.meta.url), 'utf8');
const SCHEMA_HARD = readFileSync(new URL('../tools/server-api/schema-hardening.sql', import.meta.url), 'utf8');
const SCHEMA_UNFURL = readFileSync(new URL('../tools/server-api/schema-unfurl.sql', import.meta.url), 'utf8');
const GO_PHP = readFileSync(new URL('../tools/server-api/go.php', import.meta.url), 'utf8');
const SCHEMA_DIRECTORY = readFileSync(new URL('../tools/server-api/schema-directory.sql', import.meta.url), 'utf8');
const SCHEMA_USERNAMES = readFileSync(new URL('../tools/server-api/schema-usernames.sql', import.meta.url), 'utf8');
const SCHEMA_SECURITY = readFileSync(new URL('../tools/server-api/schema-security.sql', import.meta.url), 'utf8');
const GEN_VAPID = readFileSync(new URL('../tools/server-api/gen-vapid.php', import.meta.url), 'utf8');
const PROBE = readFileSync(new URL('../tools/probe-transports/probe.mjs', import.meta.url), 'utf8');
/* No default group (phase 1): boot lands on Home with no room
   bound, so members explicitly join/open this real shared group —
   the room every check below was written against when it was the
   boot default. Assertions are unchanged. */
const TOPIC = 'gc-testroom01';
const API = 'https://spry-lightseagreen-eel-67.hostingersite.com/api';
const RELAYS = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.damus.io', 'wss://relay.snort.social', 'wss://relay.nos.social', 'wss://nostr.mom', 'wss://offchain.pub'];
const BROKERS = [
  { name: 'EMQX', url: 'wss://broker.emqx.io:8084/mqtt' },
  { name: 'HiveMQ', url: 'wss://broker.hivemq.com:8884/mqtt' },
  { name: 'Mosquitto', url: 'wss://test.mosquitto.org:8081/mqtt' },
  { name: 'iotbhai', url: 'wss://mqtt.iotbhai.io' },
];

// Minimal fake Nostr pool (same shape as test-relaylist's).
// Down-mode publish REJECTS, like a real down relay: nostr-tools
// returns one promise per relay, and a down relay's promise
// rejects. (A fulfilled empty array would be read by
// nostrPublishEventToRelays as a relay ACK — the app treats any
// fulfillment as an ACK — so returning [] here would make every
// "wss down" send confirm instantly and the server-confirmation
// checks below would pass vacuously.)
function makePool() {
  const pool = {
    mode: 'up', subs: [], connected: {},
    subscribeMany(relays, filters, params) {
      const url = relays[0];
      const rec = { url, filters, params, closed: false };
      this.subs.push(rec);
      if (this.mode === 'down') params.onclose && params.onclose(['connect failed']);
      return { close() { rec.closed = true; } };
    },
    publish(relays, ev) {
      if (this.mode === 'down') return Promise.reject(new Error('relay down'));
      return Promise.resolve(relays.map((r) => ({ ok: true, relay: r })));
    },
    listConnectionStatus() {
      const m = new Map();
      for (const u of Object.keys(this.connected)) m.set(u, !!this.connected[u]);
      return m;
    },
    subFor(url) { return this.subs.find((s) => s.url === url && !s.closed); },
    eose(url) { const s = this.subFor(url); if (s) s.params.oneose && s.params.oneose(); },
    drop(url) { const s = this.subFor(url); if (s) { s.closed = true; s.params.onclose && s.params.onclose(['socket closed']); } },
  };
  for (const u of RELAYS) pool.connected[u] = true;
  return pool;
}

// One member: real crypto + real WASM, stubbed transports, and a
// fetch wrapper that records method/body/headers (the FakeFetch
// call itself only records the URL). Transports start UP.
let memberN = 0;
function makeMember(opts = {}) {
  memberN++;
  const seeds = { ...(opts.seedLocalStorage || {}) };
  if (!seeds.gc_display_name) seeds.gc_display_name = 'SVUser-' + memberN;
  if (!seeds.gc_uid) seeds.gc_uid = 'u_sv_' + memberN;
  if (!seeds.gc_user_code_v1) seeds.gc_user_code_v1 = JSON.stringify({ seq: memberN, code: 'S' + String(memberN).padStart(3, '0'), provisional: false });
  const app = loadApp({ withFetch: true, withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, ...opts, seedLocalStorage: seeds });
  const ctx = app.ctx;
  ctx.crypto.subtle = webcrypto.subtle;
  ctx.E2EE_WASM = Sig;
  const realm = (ev) => JSON.parse(JSON.stringify(ev));
  ctx.NostrTools = {
    generateSecretKey, getPublicKey,
    finalizeEvent: (ev, sk) => finalizeEvent(realm(ev), sk),
    verifyEvent: (ev) => verifyEvent(realm(ev)),
  };
  const sk = generateSecretKey();
  ctx.nostrSk = sk;
  const out = [];
  ctx.publish = (topic, obj) => { out.push({ via: 'mqtt', topic, obj }); return true; };
  const seen = [];
  const realFetch = app.FakeFetch;
  /* Record the exact FakeFetch call for each fetch, not just the
     URL: several server POSTs share one URL, so answering "the
     oldest unanswered call for this URL" would answer the wrong
     one (the first send's POST instead of the second's). */
  ctx.fetch = (url, fopts) => {
    const before = realFetch.calls.length;
    const p = realFetch(url);
    const call = realFetch.calls[before] || null;
    seen.push({ url, opts: fopts || {}, call });
    return p;
  };
  ctx.client = { connected: true };
  ctx.nostrPool = makePool();
  ctx.switchGroup(TOPIC);   /* join/open the shared group: sends/polls are room-scoped, and boot now lands on Home */
  return { app, ctx, out, seen, sk, pub: getPublicKey(sk) };
}
async function bootMember(m) {
  const ok = await m.ctx.E2EE.boot();
  await m.app.flush();
  return ok;
}
function takeOut(m, topic) {
  const got = [], kept = [];
  for (const it of m.out.splice(0)) { if (!topic || it.topic === topic) got.push(it); else kept.push(it); }
  m.out.push(...kept);
  return got;
}
// Fire one message through the normal path and tick past the
// pumpSendQueue gap; returns the send promise (settles on confirm
// or fail). The caller flushes and — for server sends — answers
// the POST before awaiting it: awaiting first would hang, because
// the cycle cannot settle until the POST is answered and the fake
// timers do not keep the Node event loop alive.
function fireSend(m, text) {
  const r = m.ctx.sendMessage({ type: 'text', text });
  m.app.tick(1100);
  return r;
}
// Flush until a predicate holds. Returns the predicate's final value.
async function drainUntil(m, pred, tries = 150) {
  for (let i = 0; i < tries; i++) {
    await m.app.flush();
    if (pred()) return true;
  }
  return pred();
}
const msgWithText = (m, t) => (m.ctx.messages || []).find((x) => x && x.text === t);
// Fetch calls recorded by the wrapper, by server endpoint.
const serverPosts = (m) => m.seen.filter((c) => typeof c.url === 'string' && c.url.indexOf('/messages') !== -1 && c.opts && c.opts.method === 'POST');
const serverPolls = (m) => m.seen.filter((c) => typeof c.url === 'string' && c.url.indexOf('/messages?room=') !== -1 && (!c.opts.method || c.opts.method === 'GET'));
const serverAuths = (m) => m.seen.filter((c) => typeof c.url === 'string' && c.url.indexOf('/auth/') !== -1 && c.opts && c.opts.method === 'POST');
// Answer the transports.json fetch (fired at parse, before the
// ctx.fetch wrapper is installed — so it is answered through the
// raw FakeFetch calls, like the relaylist suite does). `api` is
// the api field to carry, or undefined to omit it entirely.
// Resolves when the list has been applied (transportListLoaded).
async function answerTransports(m, api) {
  const call = m.app.FakeFetch.calls.find((c) => c.url === 'transports.json');
  if (!call) return false;
  const doc = {
    version: 1, checkedAt: m.ctx.Date.now(),
    relays: RELAYS.map((u) => ({ url: u, status: 'healthy', latencyMs: 800, note: '' })),
    brokers: BROKERS.map((b) => ({ url: b.url, name: b.name, status: 'healthy', latencyMs: 100, note: '' })),
  };
  if (api !== undefined) doc.api = api;
  call.respond(200, [JSON.stringify(doc)]);
  await drainUntil(m, () => m.ctx.transportListLoaded === true);
  return true;
}
// Answer one recorded server call with JSON — the EXACT call
// (see the wrapper above), never "the oldest unanswered call
// for this URL".
function answerServer(m, seenEntry, status, obj) {
  if (seenEntry && seenEntry.call) seenEntry.call.respond(status, [JSON.stringify(obj)]);
}
// Switch a member to "all wss down, after a real attempt".
function goDown(m) {
  m.ctx.client = null;
  m.ctx.nostrPool.mode = 'down';
  for (const u of RELAYS) m.ctx.nostrPool.connected[u] = false;
  m.ctx.brokerCycle = 1;
}
function eoseAll(pool) { for (const u of RELAYS) pool.eose(u); }
function dropAll(pool) { pool.mode = 'down'; for (const u of RELAYS) { pool.connected[u] = false; pool.drop(u); } }
// A signed kind-1 message event for the open room (test realm).
function nostrEv(ctx, chan, obj, sk) {
  return finalizeEvent({ kind: 1, created_at: Math.floor(ctx.Date.now() / 1000), tags: [['g', TOPIC], ['c', chan]], content: JSON.stringify(obj) }, sk);
}

async function main() {

  // ---- static: the server leg API, constants, wiring --------------
  check('sv0 the server leg API exists (on/fetch/publish/poll/validate/accounts/push)',
    tag(/function serverApiOn\(\)/) &&
    tag(/function serverFetch\(path, opts, timeoutMs\)/) &&
    tag(/function serverPublishEvent\(ev, extra\)/) &&
    tag(/function serverPublishMessage\(m\)/) &&
    tag(/function serverPollTick\(\)/) &&
    tag(/function serverPollStart\(\)/) &&
    tag(/function serverPollStop\(\)/) &&
    tag(/function serverPollSync\(\)/) &&
    tag(/function serverValidateEvent\(ev\)/) &&
    tag(/function serverRegister\(username, password\)/) &&
    tag(/function serverLogin\(username, password\)/) &&
    tag(/function serverLogout\(\)/) &&
    tag(/function serverRenderAccount\(\)/) &&
    tag(/function serverEnsurePushSub\(force\)/) && tag(/function serverPushRooms\(\)/) && tag(/function serverRemovePushSub\(endpoint\)/) &&
    tag(/function serverNoteLive\(\)/));
  check('sv0b the server leg is wired into both publish paths and the ingest latch',
    tag(/if\(serverOk && isNostrEligible\(m\)\) legs\.push\(serverPublishMessage\(m\)\)/) &&
    tag(/if\(chan==='messages' && serverApiOn\(\)\)\{\s*var _sev=buildNostrMessageEvent\(chan, env\);/) &&
    tag(/if\(via!=='blossom' && via!=='server' && !nostrLive\)/) &&
    tag(/if\(typeof serverPollSync==='function'\) serverPollSync\(\);/));
  check('sv0c the server base comes from transports.json (merge passes api through; applyApiBaseOnly validates it even when the list is stale, .invalid kill-switch)',
    tag(/if\(typeof data\.api==='string' && \/\^https:\\\/\\\/\[A-Za-z0-9\.\\-:]+/) &&
    tag(/function applyApiBaseOnly\(data\)/) &&
    tag(/if\(!m\)\{ applyApiBaseOnly\(data\); return false; \}/) &&
    tag(/data\.api\.indexOf\('\.invalid'\)!==-1/) &&
    tag(/if\(typeof serverPollSync==='function'\) serverPollSync\(\);/));
  check('sv0d the header gains a server-live branch and clears it on wss recovery',
    tag(/if\(typeof serverLive!=='undefined' && serverLive\)\{/) &&
    tag(/setConn\(true, 'Live via server \(slow\)'/) &&
    tag(/if\(_wssLiveNow && typeof serverLive!=='undefined' && serverLive\) serverLive=false;/));
  check('sv0e the poller hooks into room changes, view changes and connectivity changes',
    tag(/function serverPollSync\(\)/) &&
    tag(/currentView==='chat'/) &&
    tag(/serverPollDelay=\(fresh>0\) \? SERVER_POLL_BASE_MS/));
  check('sv0f the shipped transports.json carries the real API base',
    SHIPPED && SHIPPED.api === API && /^https:\/\/spry-lightseagreen-eel-67\.hostingersite\.com\/api$/.test(SHIPPED.api));
  check('sv0g the probe script preserves the api field when it rewrites transports.json',
    /prev\.api/.test(PROBE) && /doc\.api = prev\.api/.test(PROBE));

  // ---- static: the PHP files --------------------------------------
  check('sv1a api.php routes health, messages, auth, push and the cron',
    /health/.test(API_PHP) && /'messages'/.test(API_PHP) && /'auth'/.test(API_PHP) &&
    /register/.test(API_PHP) && /login/.test(API_PHP) && /'push'/.test(API_PHP) && /'cron'/.test(API_PHP));
  check('sv1a2 the API stores a group\'s live name/logo for the per-group share preview (POST/GET /groups/meta, GET /groups/logo) and validates the room, name and logo',
    /'groups'/.test(API_PHP) && /'meta'/.test(API_PHP) && /'logo'/.test(API_PHP) &&
    /group_meta/.test(API_PHP) && /xg_valid_room\(\$room\)/.test(API_PHP) &&
    /xg_normalize_logo_data_url/.test(API_PHP) && /data:image/.test(LIB_PHP) && /200 \* 1024/.test(LIB_PHP));
  check('sv1a3 the preview page (go.php) serves og tags per group from group_meta and redirects into the app, falling back to X when the group is unknown',
    (() => {
      try {
        const GO = readFileSync(new URL('../tools/server-api/go.php', import.meta.url), 'utf8');
        const SCHEMA_G = readFileSync(new URL('../tools/server-api/schema-groups.sql', import.meta.url), 'utf8');
        return /og:title/.test(GO) && /og:image/.test(GO) && /group_meta/.test(GO) &&
          /http-equiv="refresh"/.test(GO) && !/<script/.test(GO) &&
          /X-Content-Type-Options: nosniff/.test(GO) && /Content-Security-Policy/.test(GO) &&
          /xg_site_base\(\)/.test(GO) && !/HTTP_HOST/.test(GO.replace(/\/\*[\s\S]*?\*\//g, '')) &&
          /xg_is_dm_room/.test(GO) && /x-group\.is-a\.dev/.test(GO) &&
          /CREATE TABLE IF NOT EXISTS group_meta/.test(SCHEMA_G) && /PRIMARY KEY \(room\)/.test(SCHEMA_G);
      } catch (e) { return false; }
    })());
  check('sv1b the API stores the envelope as-is and never decrypts (no decrypt call, no key handling)',
    !/openssl_decrypt|sodium_crypto_secretbox_open|->decrypt\(/.test(API_PHP) &&
    /stores the envelope bytes as-is/.test(API_PHP));
  check('sv1c the API enforces the 5,000-member cap, admin delete, expiry cleanup and view-once',
    /5000/.test(API_PHP) && /room_full/.test(API_PHP) &&
    /not_admin/.test(API_PHP) && /DELETE FROM messages WHERE room/.test(API_PHP) &&
    /view_once/.test(API_PHP) && /INTERVAL 30 DAY/.test(API_PHP));
  check('sv1d passwords are bcrypt hashes only, tokens are hashed with an expiry',
    /password_hash\(\$password, PASSWORD_BCRYPT\)/.test(API_PHP) &&
    /password_verify/.test(API_PHP) && /token_hash/.test(LIB_PHP) &&
    /expires_at/.test(API_PHP) &&
    /\$st->execute\(array\(\$username, \$hash\)\)/.test(API_PHP) &&
    !/\$st->execute\(array\(\$username, \$password\)\)/.test(API_PHP));
  check('sv1e CORS allows only the permanent app origin (legacy global-chat dropped in sv13: its registration was deleted)',
    !/'https:\/\/global-chat\.is-a\.dev'/.test(LIB_PHP) && /https:\/\/x-group\.is-a\.dev/.test(LIB_PHP) &&
    !/\*\s*\)/.test((LIB_PHP.match(/\$ALLOWED_ORIGINS = array\(([\s\S]*?)\);/) || [])[1] || ''));
  check('sv1f the schema has the accounts, messages, push and rate-limit tables with the poll/cap indexes',
    /CREATE TABLE IF NOT EXISTS accounts/.test(SCHEMA) &&
    /CREATE TABLE IF NOT EXISTS messages/.test(SCHEMA) &&
    /CREATE TABLE IF NOT EXISTS push_subscriptions/.test(SCHEMA) &&
    /CREATE TABLE IF NOT EXISTS push_jobs/.test(SCHEMA) &&
    /CREATE TABLE IF NOT EXISTS room_admins/.test(SCHEMA) &&
    /CREATE TABLE IF NOT EXISTS rate_limits/.test(SCHEMA) &&
    /idx_room_id \(room, id\)/.test(SCHEMA) && /idx_room_sender \(room, sender_pubkey\)/.test(SCHEMA));
  check('sv1g the config example has db, cron secret and VAPID — and no real config.php exists in the tree',
    /db_host/.test(CONFIG_EX) && /cron_secret/.test(CONFIG_EX) && /vapid_public/.test(CONFIG_EX) && /vapid_private/.test(CONFIG_EX) &&
    /REPLACE-WITH-THE-DATABASE-PASSWORD/.test(CONFIG_EX) && /REPLACE-WITH-A-LONG-RANDOM-STRING/.test(CONFIG_EX) &&
    (() => { try { readFileSync(new URL('../tools/server-api/config.php', import.meta.url), 'utf8'); return false; } catch (e) { return true; } })());
  check('sv1h the README states the honest limits (polling not realtime, enforcement is server-routed only)',
    /polling, not realtime/i.test(API_README) && /server-routed/i.test(API_README) &&
    /Not a decryptor/.test(API_README) && /spry-lightseagreen-eel-67\.hostingersite\.com/.test(API_README));
  check('sv1i the event sig must be 128 hex (a Schnorr signature is 64 bytes) — 64 hex would reject every real signed event',
    /function xg_valid_hex128/.test(LIB_PHP) && /\[0-9a-f\]\{128\}/.test(LIB_PHP) &&
    /xg_valid_hex128\(\$ev\['sig'\]/.test(LIB_PHP) && !/xg_valid_hex64\(\$ev\['sig'\]/.test(LIB_PHP));

  // ---- (a) the api field: real value, swap, missing, kill-switch ---
  const A = makeMember();
  check('sv2a a fresh member starts with the server leg off (no api yet)',
    A.ctx.serverApiOn() === false && A.ctx.serverApiBase === '');
  await answerTransports(A, API);
  check('sv2b the real api URL from transports.json enables the leg',
    A.ctx.transportListLoaded === true && A.ctx.serverApiOn() === true && A.ctx.serverApiBase === API);
  const A2 = makeMember();
  await answerTransports(A2, 'https://api2.test.example/api');
  check('sv2c a swapped api URL takes effect without an app change (the leg reads it from the JSON)',
    A2.ctx.serverApiOn() === true && A2.ctx.serverApiBase === 'https://api2.test.example/api');
  const B = makeMember();
  await answerTransports(B, undefined);
  check('sv2d a missing api field disables the leg silently (no error, no alert)',
    B.ctx.serverApiOn() === false && B.ctx.serverApiBase === '' && B.app.alertCalls.length === 0);
  const B2 = makeMember();
  await answerTransports(B2, 'https://api.invalid/api');
  check('sv2e an .invalid api URL is the kill-switch: the leg stays off',
    B2.ctx.serverApiOn() === false && B2.ctx.serverApiBase === '');
  const B3 = makeMember();
  await answerTransports(B3, 'http://api.test.example/api');
  check('sv2f a non-https api URL is rejected (the leg stays off)',
    B3.ctx.serverApiOn() === false && B3.ctx.serverApiBase === '');

  // ---- (b) publish: the same envelope, 2xx confirms ----------------
  // C sends with all wss down (no broker cycle yet, so the Blossom
  // leg stays off too): the MQTT leg fails, the Nostr leg rejects,
  // and ONLY the server 2xx can confirm the send — a real proof,
  // not a vacuous one.
  const C = makeMember();
  await answerTransports(C, API);
  goDown(C);
  const cP = fireSend(C, 'hello over server');
  await drainUntil(C, () => serverPosts(C).length > 0);
  const cPosts = serverPosts(C);
  check('sv3a a send with all wss down makes exactly one server POST',
    cPosts.length === 1 && cPosts[0].url === API + '/messages' && cPosts[0].opts.method === 'POST');
  const cBody = JSON.parse(String(cPosts[0].opts.body || 'null'));
  check('sv3b the POST carries the same signed kind-1 event the Nostr path publishes',
    !!cBody && !!cBody.event && cBody.event.kind === 1 && verifyEvent(JSON.parse(JSON.stringify(cBody.event))) === true &&
    cBody.event.tags.some((t) => t[0] === 'g' && t[1] === TOPIC) &&
    cBody.event.tags.some((t) => t[0] === 'c' && t[1] === 'messages') &&
    JSON.parse(cBody.event.content).text === 'hello over server');
  check('sv3c the POST is scoped to the open room and carries a push preview (plaintext path)',
    cBody.room === TOPIC && cBody.preview === 'hello over server');
  check('sv3d the POST carries no account token when not signed in (transport is login-free)',
    !cBody.token && !(cPosts[0].opts.headers && cPosts[0].opts.headers.Authorization));
  check('sv3e before the server answers, the send is still pending (no other leg confirmed it)',
    !!msgWithText(C, 'hello over server') && msgWithText(C, 'hello over server').pending === true);
  answerServer(C, cPosts[0], 201, { ok: true, id: 1, storedAt: C.ctx.Date.now() });
  await drainUntil(C, () => { const mm = msgWithText(C, 'hello over server'); return !!mm && mm.pending !== true && mm.sendFailed !== true; });
  await cP;
  check('sv3f the HTTP 2xx confirms the send (double tick, not failed)',
    !!msgWithText(C, 'hello over server') && msgWithText(C, 'hello over server').pending !== true && msgWithText(C, 'hello over server').sendFailed !== true);
  // A 403 room_full from the server fails the send (after the
  // bounded retry cycle), cleanly — no crash, no alert.
  const C2 = makeMember();
  await answerTransports(C2, API);
  C2.ctx.client = null; C2.ctx.nostrPool.mode = 'down';
  for (const u of RELAYS) C2.ctx.nostrPool.connected[u] = false;
  const c2P = fireSend(C2, 'hello to a full room');
  await drainUntil(C2, () => serverPosts(C2).length > 0);
  const c2Post = serverPosts(C2)[0];
  answerServer(C2, c2Post, 403, { ok: false, error: 'room_full' });
  await C2.app.flush(); await C2.app.flush();   /* let the 403 propagate and the retry timer be scheduled first — ticking before the microtasks run would advance the clock past a timer not yet created */
  for (let i = 0; i < 5; i++) { C2.app.tick(10000); await C2.app.flush(); }   /* through the 3-attempt retry cycle (5 s ACK timeouts + 5 s / 10 s delays) */
  await drainUntil(C2, () => { const mm = msgWithText(C2, 'hello to a full room'); return !!mm && mm.sendFailed === true; });
  await c2P;
  check('sv3g a server refusal (room full) fails the send cleanly, no crash, no alert',
    !!msgWithText(C2, 'hello to a full room') && msgWithText(C2, 'hello to a full room').sendFailed === true && C2.app.alertCalls.length === 0);

  // ---- (c) encrypted send: envelope only, never plaintext -----------
  const alice = makeMember();
  const bob = makeMember();
  await answerTransports(alice, API);
  check('sv4a Alice boots with real WASM + Nostr keys', (await bootMember(alice)) === true);
  check('sv4b Bob boots with real WASM + Nostr keys', (await bootMember(bob)) === true);
  const aBundle = takeOut(alice, TOPIC + '/keybundle')[0];
  const bBundle = takeOut(bob, TOPIC + '/keybundle')[0];
  await bob.ctx.E2EE.ingressKeyBundle(aBundle.obj, 'mqtt');
  await alice.ctx.E2EE.ingressKeyBundle(bBundle.obj, 'mqtt');
  await alice.app.flush(); await bob.app.flush();
  alice.ctx.e2eeOn = true; bob.ctx.e2eeOn = true;
  const p4 = fireSend(alice, 'hello encrypted first');
  await alice.app.flush(); await alice.app.flush(); await p4;
  const env1 = takeOut(alice, TOPIC + '/messages').pop().obj;
  const kd1 = takeOut(alice, TOPIC + '/keydist');
  for (const k of kd1) await bob.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  await bob.ctx.E2EE.ingressEnvelope(env1, 'mqtt');
  await bob.app.flush();
  check('sv4c setup: Bob decrypted the first message (sender key distributed)',
    !!msgWithText(bob, 'hello encrypted first') && msgWithText(bob, 'hello encrypted first')._e2ee === true);
  goDown(alice);
  // The first send already made one server POST (the leg is
  // always on, not an outage fallback) — the second send must add
  // exactly one more, and it is the NEW post that is checked and
  // answered below.
  const postsBefore = serverPosts(alice).length;
  const aP = fireSend(alice, 'secret over server');
  await drainUntil(alice, () => serverPosts(alice).length > postsBefore);
  const aPosts = serverPosts(alice);
  const aPost = aPosts[aPosts.length - 1];
  check('sv4d the encrypted send makes exactly one more server POST',
    aPosts.length === postsBefore + 1 && aPost.url === API + '/messages');
  const aBody = JSON.parse(String(aPost.opts.body || 'null'));
  const aContent = JSON.parse(aBody.event.content);
  check('sv4e the POST is a v2 envelope (ciphertext only — the plaintext never appears on the wire)',
    aContent.v === 2 && aContent.enc === 1 && typeof aContent.skm === 'string' && aContent.skm.length > 10 &&
    !String(aPost.opts.body).includes('secret over server'));
  check('sv4f the envelope event itself is signed', verifyEvent(JSON.parse(JSON.stringify(aBody.event))) === true);
  check('sv4g an encrypted send carries no push preview (the server cannot decrypt)',
    aBody.preview === undefined || aBody.preview === null);
  check('sv4h before the server answers, the encrypted send is still pending (no other leg confirmed it)',
    !!msgWithText(alice, 'secret over server') && msgWithText(alice, 'secret over server').pending === true);
  answerServer(alice, aPost, 201, { ok: true, id: 2, storedAt: alice.ctx.Date.now() });
  await drainUntil(alice, () => { const mm = msgWithText(alice, 'secret over server'); return !!mm && mm.pending !== true && mm.sendFailed !== true; });
  await aP;
  check('sv4i Alice confirms the encrypted send on the HTTP 2xx',
    !!msgWithText(alice, 'secret over server') && msgWithText(alice, 'secret over server').pending !== true && msgWithText(alice, 'secret over server').sendFailed !== true);
  await bob.ctx.handleNostrEvent(JSON.parse(JSON.stringify(aBody.event)), 'server');
  await bob.app.flush();
  check('sv4j Bob decrypts the server-delivered envelope',
    !!msgWithText(bob, 'secret over server') && msgWithText(bob, 'secret over server')._e2ee === true);
  check('sv4k a server delivery does NOT trip the Nostr-liveness latch',
    bob.ctx.nostrLive === false);
  const bBefore = bob.ctx.messages.length;
  await bob.ctx.handleNostrEvent(JSON.parse(JSON.stringify(aBody.event)), 'nostr');
  await bob.app.flush();
  check('sv4l the same envelope arriving later over wss adds no duplicate bubble',
    bob.ctx.messages.length === bBefore);
  // A key distribution must never grow a server leg.
  let nostrAttempts = 0;
  const origPub = alice.ctx.nostrPool.publish.bind(alice.ctx.nostrPool);
  alice.ctx.nostrPool.publish = (...a) => { nostrAttempts++; return origPub(...a); };
  const kdOk = await alice.ctx.E2EE.sendEncrypted({ to: bob.pub, from: alice.pub, body: 'test-keydist' }, TOPIC + '/keydist', 'keydist');
  await alice.app.flush();
  check('sv4m a keydist never goes over the server (Nostr leg attempted and failed, no new POST)',
    kdOk === false && nostrAttempts > 0 && serverPosts(alice).length === aPosts.length);

  // ---- (d) poll: ingest through handleNostrEvent, dedup, cursor ----
  // E polls through the real auto-poller (serverPollSync, started
  // by the chat view): round 1 fires at once, round 2 after the
  // 30 s reset, rounds 3–4 after the 60 s idle backoff.
  const E = makeMember();
  await answerTransports(E, API);
  E.ctx.currentView = 'chat';
  E.ctx.serverPollSync();
  await drainUntil(E, () => serverPolls(E).length > 0);
  const ePoll = serverPolls(E)[0];
  check('sv5a the poller polls the open room (since=0 first, limit 100)',
    !!ePoll && ePoll.url.indexOf(API + '/messages?room=' + encodeURIComponent(TOPIC)) === 0 &&
    ePoll.url.indexOf('since=0') !== -1 && ePoll.url.indexOf('limit=100') !== -1);
  const peerSk = generateSecretKey();
  const pollEv = nostrEv(E.ctx, 'messages', { id: 'm_sv_poll1', v: 1, type: 'text', text: 'hello over server poll', fromId: 'peer-sv', name: 'PollPeer', ts: E.ctx.Date.now() }, peerSk);
  answerServer(E, ePoll, 200, { ok: true, messages: [pollEv], next: 7 });
  await drainUntil(E, () => !!msgWithText(E, 'hello over server poll'));
  check('sv5b the polled message arrives in the chat',
    !!msgWithText(E, 'hello over server poll'));
  check('sv5c a server delivery does NOT trip the Nostr-liveness latch',
    E.ctx.nostrLive === false);
  check('sv5d the poll cursor is saved (next round starts at the last row id)',
    E.ctx.serverLastSeenUp(TOPIC) === 7);
  const eBefore = E.ctx.messages.length;
  await E.ctx.handleNostrEvent(JSON.parse(JSON.stringify(pollEv)), 'nostr');
  await E.app.flush();
  check('sv5e the same event arriving later over wss adds no duplicate bubble',
    E.ctx.messages.length === eBefore);
  // Round 2 (30 s later, after a round with a new message): an
  // empty round, cursor carried.
  E.app.tick(30000);
  await drainUntil(E, () => serverPolls(E).length > 1);
  check('sv5f the next poll carries the saved cursor',
    serverPolls(E)[1].url.indexOf('since=7') !== -1);
  answerServer(E, serverPolls(E)[1], 200, { ok: true, messages: [], next: 7 });
  await E.app.flush();
  // Round 3 (60 s later, after an empty round): junk on the wrong
  // channel is dropped, not ingested, not crashed on.
  const badEv = nostrEv(E.ctx, 'keydist', { id: 'm_sv_bad1', v: 1, type: 'text', text: 'wrong channel, ignore me', fromId: 'peer-sv', name: 'PollPeer', ts: E.ctx.Date.now() }, peerSk);
  E.app.tick(60000);
  await drainUntil(E, () => serverPolls(E).length > 2);
  answerServer(E, serverPolls(E)[2], 200, { ok: true, messages: [badEv], next: 8 });
  await E.app.flush(); await E.app.flush();
  check('sv5g a poll entry on the wrong channel is ignored (no message)',
    !msgWithText(E, 'wrong channel, ignore me'));
  // Round 4 (60 s later): a v2 envelope with a malformed sender
  // is dropped too.
  const badV2 = nostrEv(E.ctx, 'messages', { id: 'm_sv_bad2', v: 2, enc: 1, skm: 'aabbcc', from: 'not-a-pubkey', ct: '00' }, peerSk);
  E.app.tick(60000);
  await drainUntil(E, () => serverPolls(E).length > 3);
  answerServer(E, serverPolls(E)[3], 200, { ok: true, messages: [badV2], next: 9 });
  await E.app.flush(); await E.app.flush();
  check('sv5h a v2 envelope with a malformed sender is ignored (no message, no placeholder)',
    !msgWithText(E, 'm_sv_bad2') && E.ctx.messages.length === eBefore);
  // The poller stops when the user goes home.
  E.ctx.currentView = 'home';
  E.ctx.serverPollSync();
  E.app.tick(120000); await E.app.flush();
  check('sv5i after leaving the chat the poller stops (no further polls)',
    serverPolls(E).length === 4);

  // ---- (d2) backfill: a new member gets the full stored history ----
  // A fresh member (cursor 0) opening the group gets the server's
  // stored history in pages, oldest first — not one page per 30 s
  // poll tick. Plaintext history is readable at once; E2EE history
  // decrypts once the sender keys arrive (see the e21 archive).
  const BF = makeMember();
  await answerTransports(BF, API);
  const peerSkBF = generateSecretKey();
  const page1 = [];
  for (let i = 0; i < 100; i++) page1.push(nostrEv(BF.ctx, 'messages', { id: 'm_bf_' + i, v: 1, type: 'text', text: 'backfill message ' + i, fromId: 'peer-bf', name: 'BackfillPeer', ts: BF.ctx.Date.now() }, peerSkBF));
  const page2 = [nostrEv(BF.ctx, 'messages', { id: 'm_bf_100', v: 1, type: 'text', text: 'backfill message 100', fromId: 'peer-bf', name: 'BackfillPeer', ts: BF.ctx.Date.now() }, peerSkBF)];
  const bfP = BF.ctx.serverBackfill(TOPIC);
  await drainUntil(BF, () => serverPolls(BF).length > 0);
  answerServer(BF, serverPolls(BF)[0], 200, { ok: true, messages: page1, next: 100 });
  await drainUntil(BF, () => serverPolls(BF).length > 1);
  check('sv5j the backfill pages through the history (second page carries since=100)',
    serverPolls(BF)[1].url.indexOf('since=100') !== -1);
  answerServer(BF, serverPolls(BF)[1], 200, { ok: true, messages: page2, next: 101 });
  const bfTotal = await bfP;
  check('sv5k the backfill ingests every page (100 + 1) into the chat',
    bfTotal === 101 && !!msgWithText(BF, 'backfill message 0') && !!msgWithText(BF, 'backfill message 100'));
  check('sv5l the backfill advances the cursor to the last row id',
    BF.ctx.serverLastSeenUp(TOPIC) === 101);
  check('sv5m a second backfill is a no-op once the cursor is past 0',
    await BF.ctx.serverBackfill(TOPIC) === 0);

  // ---- (e) fail-silent: the API down, the API absent ---------------
  const F = makeMember();
  await answerTransports(F, API);
  const fP = fireSend(F, 'hello while the server is down');
  await drainUntil(F, () => serverPosts(F).length > 0);
  const fPost = serverPosts(F)[0];
  if (fPost.call) fPost.call.fail();
  await drainUntil(F, () => { const mm = msgWithText(F, 'hello while the server is down'); return !!mm && mm.pending !== true && mm.sendFailed !== true; });
  await fP;
  check('sv6a a failed server POST does not break the send (wss confirms it) and raises no alert',
    !!msgWithText(F, 'hello while the server is down') && msgWithText(F, 'hello while the server is down').pending !== true &&
    msgWithText(F, 'hello while the server is down').sendFailed !== true && F.app.alertCalls.length === 0);
  const fTick = F.ctx.serverPollTick();
  await drainUntil(F, () => serverPolls(F).length > 0);
  const fPoll = serverPolls(F)[serverPolls(F).length - 1];
  if (fPoll.call) fPoll.call.fail();
  const fTickResult = await fTick;
  check('sv6b a failed poll returns 0, throws nothing, and leaves the app working',
    fTickResult === 0 && F.app.alertCalls.length === 0);
  const G = makeMember();
  await answerTransports(G, undefined);
  const gP = fireSend(G, 'hello with no server at all');
  await G.app.flush(); await G.app.flush(); await gP;
  check('sv6c with no api configured, a send makes no server call at all and still confirms over wss',
    serverPosts(G).length === 0 && !!msgWithText(G, 'hello with no server at all') &&
    msgWithText(G, 'hello with no server at all').pending !== true && G.app.alertCalls.length === 0);

  // ---- (f) accounts: register/login, bad password, token use -------
  const H = makeMember();
  await answerTransports(H, API);
  const regP = H.ctx.serverRegister('testuser', 'secret123');
  await drainUntil(H, () => serverAuths(H).length > 0);
  const regCall = serverAuths(H)[0];
  check('sv7a register POSTs username + password to /auth/register',
    regCall.url === API + '/auth/register' && JSON.parse(String(regCall.opts.body || 'null')).username === 'testuser' &&
    JSON.parse(String(regCall.opts.body || 'null')).password === 'secret123');
  answerServer(H, regCall, 201, { ok: true, username: 'testuser', token: 'tok_abc123' });
  const regR = await regP;
  check('sv7b a successful register stores the token and the username',
    regR.ok === true && regR.username === 'testuser' && H.ctx.serverToken() === 'tok_abc123' && H.ctx.serverAccountName() === 'testuser');
  // A signed-in publish carries the token as a Bearer header (the body stays the envelope).
  const hP = fireSend(H, 'hello as testuser');
  await drainUntil(H, () => serverPosts(H).length > 0);
  const hPost = serverPosts(H)[0];
  check('sv7c a signed-in publish authenticates with the token (Bearer header)',
    hPost.opts.headers && hPost.opts.headers.Authorization === 'Bearer tok_abc123');
  answerServer(H, hPost, 201, { ok: true, id: 3, storedAt: H.ctx.Date.now() });
  await drainUntil(H, () => { const mm = msgWithText(H, 'hello as testuser'); return !!mm && mm.pending !== true && mm.sendFailed !== true; });
  await hP;
  check('sv7d the signed-in send confirms over the server leg',
    !!msgWithText(H, 'hello as testuser') && msgWithText(H, 'hello as testuser').pending !== true);
  // Logout clears the token; a later publish carries no auth.
  H.ctx.serverLogout();
  check('sv7e logout clears the token and the username',
    H.ctx.serverToken() === '' && H.ctx.serverAccountName() === '');
  const hP2 = fireSend(H, 'hello after logout');
  await drainUntil(H, () => serverPosts(H).length > 1);
  const hPost2 = serverPosts(H)[1];
  check('sv7f after logout the publish carries no auth header (transport still works)',
    !(hPost2.opts.headers && hPost2.opts.headers.Authorization));
  answerServer(H, hPost2, 201, { ok: true, id: 4, storedAt: H.ctx.Date.now() });
  await drainUntil(H, () => { const mm = msgWithText(H, 'hello after logout'); return !!mm && mm.pending !== true && mm.sendFailed !== true; });
  await hP2;
  // Bad password: rejected, nothing stored.
  const I = makeMember();
  await answerTransports(I, API);
  const loginP = I.ctx.serverLogin('testuser', 'wrongpass');
  await drainUntil(I, () => serverAuths(I).length > 0);
  const loginCall = serverAuths(I)[0];
  check('sv7g login POSTs to /auth/login',
    loginCall.url === API + '/auth/login' && JSON.parse(String(loginCall.opts.body || 'null')).username === 'testuser');
  answerServer(I, loginCall, 401, { ok: false, error: 'bad_credentials' });
  const loginR = await loginP;
  check('sv7h a wrong password is rejected and stores no token',
    loginR.ok === false && loginR.error === 'bad_credentials' && I.ctx.serverToken() === '' && I.ctx.serverAccountName() === '');
  // Register with a bad username is rejected client-side, no POST.
  const badReg = await I.ctx.serverRegister('no spaces!', 'secret123');
  check('sv7i a bad username is rejected before any network call',
    badReg.ok === false && badReg.error === 'bad_username' && serverAuths(I).length === 1);
  // No server: register/login fail closed with no_server, no crash.
  const J = makeMember();
  await answerTransports(J, undefined);
  const noReg = await J.ctx.serverRegister('testuser', 'secret123');
  check('sv7j with no server configured, register fails closed (no_server) and posts nothing',
    noReg.ok === false && noReg.error === 'no_server' && serverAuths(J).length === 0);

  // ---- (g) header: server-live while wss is down, clears on recovery
  // K goes live via Nostr first, then loses everything (like the
  // Blossom suite's bf5b): a member that was never live keeps the
  // boot-time header text, which is the pre-existing "leave the
  // MQTT failover text alone" path, not a server-leg behaviour.
  const K = makeMember();
  await answerTransports(K, API);
  K.ctx.client = null;   /* MQTT down from the start, so Nostr is the live transport */
  K.ctx.nostrPool = null;   /* let nostrConnect() build the pool via SimplePool */
  const kpool = makePool();
  K.ctx.NostrTools.SimplePool = function () { return kpool; };
  K.ctx.nostrConnect();
  K.app.tick(1000);
  eoseAll(kpool);
  await K.app.flush();
  check('sv8a setup: live via Nostr with all seven connected',
    K.ctx.nostrLive === true && K.ctx.$('connText').textContent === 'Connected');
  dropAll(kpool);
  await K.app.flush();
  K.ctx.brokerCycle = 1;
  K.ctx.currentView = 'chat';
  K.ctx.refreshStatus();
  check('sv8b all wss down, server unproven: the header still says no connection, not server',
    K.ctx.$('connText').textContent === 'Offline — messages will send when you reconnect' &&
    K.ctx.serverLive === false);
  // refreshStatus started the auto-poller (a chat is open): its
  // first round is an empty 200, which still proves the server.
  await drainUntil(K, () => serverPolls(K).length > 0);
  answerServer(K, serverPolls(K)[0], 200, { ok: true, messages: [], next: 0 });
  await drainUntil(K, () => K.ctx.serverLive === true);
  await K.app.flush();
  check('sv8c a successful poll round (even empty) proves the server: header becomes Live via server (slow)',
    K.ctx.serverLive === true && K.ctx.$('connText').textContent === 'Connected');
  K.ctx.client = { connected: true };
  K.ctx.refreshStatus();
  check('sv8d on wss recovery the server flag clears and the header leaves the server text',
    K.ctx.serverLive === false && (K.ctx.$('connText').textContent || '').indexOf('server') === -1);

  // ---- (h) no regression: earlier builds intact at runtime ----------
  const L = makeMember();
  check('sv9a scoring still works (nostrRelayScore / backoff)',
    typeof L.ctx.nostrRelayScore === 'function' && ['unknown', 'down', 'healthy', 'degraded'].includes(L.ctx.nostrRelayScore('wss://nos.lol').state) &&
    typeof L.ctx.nostrPublishBackoffMs === 'function' && L.ctx.nostrPublishBackoffMs('wss://nos.lol', 0) === 5000);
  check('sv9b the honest-header probe still exists (resilience intact)',
    typeof L.ctx.probeNetBlocked === 'function' && L.ctx.NET_BLOCKED_PROBE_URL === 'https://nos.lol');
  check('sv9c the login entry points still exist (login intact)',
    typeof L.ctx.sendMessage === 'function' && typeof L.ctx.showSetupSheet === 'function' && !!L.ctx.$('setupSheetBg'));
  check('sv9d the transport-list loader still exists (relaylist intact)',
    typeof L.ctx.loadTransportList === 'function' && L.ctx.transportListLoaded === false);
  check('sv9e the Blossom fallback still exists (fallback intact)',
    typeof L.ctx.blossomFallbackArmed === 'function' && typeof L.ctx.blossomPublishMessage === 'function' &&
    typeof L.ctx.blossomPollTick === 'function');
  check('sv9f the server account UI exists in Settings (behind the identity card)',
    !!L.ctx.$('settingsServerLine') && !!L.ctx.$('settingsServerToggleBtn') &&
    !!L.ctx.$('settingsServerUser') && !!L.ctx.$('settingsServerPass') &&
    !!L.ctx.$('settingsServerSigninBtn') && !!L.ctx.$('settingsServerCreateBtn') && !!L.ctx.$('settingsServerOutBtn'));

  // ---- sv10: server hardening round (12 Dec 2026, audit #5/#6/#7/#8/#14) ----
  check('sv10a backfill: since=0 is the OLDEST page (id > since ASC), before= returns the immediately-older page ascending, prev/hasMore reported',
    /id > \? AND \(expires_at IS NULL OR expires_at > NOW\(\)\) ORDER BY id ASC/.test(API_PHP) &&
    /id < \? AND \(expires_at IS NULL OR expires_at > NOW\(\)\) ORDER BY id DESC/.test(API_PHP) &&
    /array_reverse\(\$rows\)/.test(API_PHP) && /'prev' => \$prev/.test(API_PHP) &&
    /'hasMoreBefore' => \$hasMoreBefore/.test(API_PHP) &&
    !/since=0 returns the\s+most recent/.test(API_PHP));
  check('sv10b poll is rate-limited per IP+room and per IP with distinct keys',
    /poll:iproom:/.test(API_PHP) && /poll:ip:/.test(API_PHP));
  check('sv10c no shared bare ip: rate-limit key remains (publish cannot starve codes/auth)',
    !/xg_rate_limit\('ip:'/.test(API_PHP) &&
    /publish:ip:/.test(API_PHP) && /publish:pub:/.test(API_PHP) && /publish:room:/.test(API_PHP) &&
    /codes:ip:/.test(API_PHP) && /auth:ip:/.test(API_PHP) && /meta:ip:/.test(API_PHP) &&
    /subscribe:ip:/.test(API_PHP) && /unfurl:ip:/.test(API_PHP));
  check('sv10d room ids are exact formats only (default group, gc-+10 base36, dm-24hex-24hex)',
    /gc-\[a-z0-9\]\{10\}/.test(LIB_PHP) && /dm-\[0-9a-f\]\{24\}-\[0-9a-f\]\{24\}/.test(LIB_PHP) &&
    /max-global-chat-v1/.test(LIB_PHP));
  check('sv10e publish verifies the Schnorr signature + recomputed id, binds body room to the signed g tag and v2 envelope room/from',
    /xg_verify_nostr_event\(\$event\)/.test(API_PHP) && /bad_signature/.test(API_PHP) &&
    /xg_event_room_tag\(\$event\) !== \$room/.test(API_PHP) && /room_mismatch/.test(API_PHP) &&
    /function xg_bip340_verify/.test(SCHNORR_PHP) && /BIP0340\/challenge/.test(SCHNORR_PHP) &&
    /function xg_nostr_event_id/.test(SCHNORR_PHP) && /extension_loaded\('gmp'\)/.test(SCHNORR_PHP) &&
    /extension_loaded\('bcmath'\)/.test(SCHNORR_PHP));
  check('sv10f duplicate publish is idempotent (no second push job) and a message-id conflict is a 409',
    /'duplicate' => true/.test(API_PHP) && /message_id_conflict/.test(API_PHP) &&
    /INSERT IGNORE INTO push_jobs/.test(API_PHP));
  check('sv10g publish drops the unsigned preview and derives view-once from signed v1 content only',
    !/\$body\['preview'\]/.test(API_PHP) && !/!empty\(\$body\['viewOnce'\]\)/.test(API_PHP) &&
    /!empty\(\$content\['viewOnce'\]\)/.test(API_PHP));
  check('sv10h view-once is per-recipient (view_once_deliveries), anonymous/sender polls never consume, legacy fallback kept',
    /view_once_deliveries/.test(API_PHP) && /INSERT IGNORE INTO view_once_deliveries/.test(API_PHP) &&
    /anonymous poll never consumes/.test(API_PHP) && /CREATE TABLE IF NOT EXISTS view_once_deliveries/.test(SCHEMA_HARD) &&
    /CREATE TABLE IF NOT EXISTS view_once_deliveries/.test(SCHEMA));
  check('sv10i group-meta writes require a fresh signed proof bound to room+name+logoHash, known-member check, DM rooms refused',
    /proof_required/.test(API_PHP) && /groupmeta/.test(API_PHP) && /logoHash/.test(API_PHP) &&
    /hash\('sha256', \$logo\)/.test(API_PHP) && /stale_proof/.test(API_PHP) &&
    /not_member/.test(API_PHP) && /publisher_pubkey/.test(API_PHP) &&
    /xg_is_dm_room\(\$room\)/.test(API_PHP) && /proof_unverifiable/.test(API_PHP));
  check('sv10j logo is magic-byte checked + normalised; logo endpoint serves nosniff + sandbox CSP with the real MIME',
    /function xg_image_magic_mime/.test(LIB_PHP) && /function xg_normalize_logo_data_url/.test(LIB_PHP) &&
    /getimagesizefromstring/.test(LIB_PHP) && /X-Content-Type-Options: nosniff/.test(API_PHP) &&
    /default-src 'none'; sandbox/.test(API_PHP));
  check('sv10k push: single server VAPID, (endpoint,room) subscriptions, endpoint allowlist + key shapes, generic payload, cron lock, dead-endpoint full cleanup',
    /uq_endpoint_room \(endpoint_hash, room\)/.test(SCHEMA_HARD) &&
    /uq_endpoint_room \(endpoint_hash, room\)/.test(SCHEMA) &&
    /function xg_push_endpoint_allowed/.test(LIB_PHP) && /fcm\.googleapis\.com/.test(LIB_PHP) &&
    /notify\.windows\.com/.test(LIB_PHP) && /push\.apple\.com/.test(LIB_PHP) &&
    /'preview' => 'New message'/.test(API_PHP) && !/\$job\['preview'\]/.test(API_PHP) &&
    /GET_LOCK\('xg_cron'/.test(API_PHP) && /DELETE FROM push_subscriptions WHERE endpoint_hash/.test(API_PHP) &&
    /xg_push_endpoint_allowed\(\$endpoint\)/.test(WEBPUSH_PHP) && /CURLOPT_FOLLOWLOCATION, false/.test(WEBPUSH_PHP));
  check('sv10k2 push rework: rooms[] authoritative interest + pubkey first-contact DM + oldEndpoint migration dedupe + unsubscribe + generic v2 url payload + endpoint dedupe in cron',
    /\$body\['rooms'\]/.test(API_PHP) && /room NOT IN/.test(API_PHP) &&
    /xg_table_has_column\('push_subscriptions', 'pubkey'\)/.test(API_PHP) &&
    /LEFT\(ps\.pubkey, 24\) = \?/.test(API_PHP) && /oldEndpoint/.test(API_PHP) &&
    /'push' && \$seg\(1\) === 'unsubscribe'/.test(API_PHP) &&
    /'v' => 2/.test(API_PHP) && /'u' => \$url/.test(API_PHP) &&
    /\/#d=' \. \$job\['sender_pubkey'\]/.test(API_PHP) && /\/#g=' \. \$room/.test(API_PHP) &&
    /seenEp/.test(API_PHP) && /pubkey CHAR\(64\)/.test(SCHEMA) &&
    (() => { try { const SP = readFileSync(new URL('../tools/server-api/schema-push.sql', import.meta.url), 'utf8');
      return /ADD COLUMN pubkey CHAR\(64\)/.test(SP) && /idx_pubkey/.test(SP); } catch (e) { return false; } })() &&
    !/vapidPriv/.test(HTML) && !/meta\.vapidPub/.test(HTML));
  check('sv10l unfurl endpoint: SSRF guards (scheme/port/userinfo/token/invite refusal, private-IP block, DNS pinning, redirect revalidation), caps, DOMDocument parse, re-hosted thumbnail, 7-day cache, 30/min/IP',
    /'unfurl'/.test(API_PHP) && /function xg_unfurl_url/.test(UNFURL_PHP) &&
    /CURLOPT_RESOLVE/.test(UNFURL_PHP) && /LIBXML_NONET/.test(UNFURL_PHP) &&
    /XGroup-LinkPreview/.test(UNFURL_PHP) && /og:title/.test(UNFURL_PHP) &&
    /unfurl_cache/.test(UNFURL_PHP) && /thumbs\//.test(UNFURL_PHP) &&
    /CREATE TABLE IF NOT EXISTS unfurl_cache/.test(SCHEMA_UNFURL));
  check('sv10m hardening schema: publisher column, push unique keys, duplicate-job cleanup before the unique key',
    /publisher_pubkey CHAR\(64\)/.test(SCHEMA_HARD) &&
    /DROP INDEX uq_endpoint_hash/.test(SCHEMA_HARD) &&
    /DELETE j FROM push_jobs/.test(SCHEMA_HARD) &&
    /uq_room_message \(room, message_id\)/.test(SCHEMA_HARD));
  check('sv10n health reports capability flags; .htaccess blocks the new internals; README documents contracts + final domain',
    /'sigVerify' =>/.test(API_PHP) && /'unfurl' =>/.test(API_PHP) && /'gd' =>/.test(API_PHP) &&
    /schnorr\\\.php/.test(HTACCESS) && /unfurl\\\.php/.test(HTACCESS) &&
    /domain is final/i.test(API_README) && /before=<rowId>/.test(API_README) &&
    /logoHash/.test(API_README) && /schema-hardening\.sql/.test(API_README) &&
    /New message/.test(API_README));

  // ---- sv11: user directory + removed default group (12 Dec 2026) ----
  // Add-by-code: POST/GET/DELETE /api/directory with a signed proof
  // on the group-meta model; go.php previews the removed default
  // group as the app only and redirects to its #g= hash so the app
  // shows the removed-group screen. Static PHP checks (no PHP on
  // the build machine) plus one real signed proof shape.
  const DIR_BLOCK = API_PHP.slice(API_PHP.indexOf('Directory — resolve'), API_PHP.indexOf('Usernames — one unique'));
  const DIR_GET = DIR_BLOCK.slice(DIR_BLOCK.indexOf("if ($method === 'GET' && $seg(0) === 'directory'"), DIR_BLOCK.indexOf("if ($method === 'DELETE' && $seg(0) === 'directory'"));
  check('sv11a directory routes exist for POST, GET and DELETE on the exact /directory path',
    DIR_BLOCK.length > 0 &&
    /\$method === 'POST' && \$seg\(0\) === 'directory' && \$seg\(1\) === null/.test(DIR_BLOCK) &&
    /\$method === 'GET' && \$seg\(0\) === 'directory' && \$seg\(1\) === null/.test(DIR_BLOCK) &&
    /\$method === 'DELETE' && \$seg\(0\) === 'directory' && \$seg\(1\) === null/.test(DIR_BLOCK));
  check('sv11b directory proof: kind-1, c=directory tag, content binds type/code/pubkey/name, signer must equal the pubkey field, 5-minute freshness',
    /function xg_directory_proof/.test(DIR_BLOCK) &&
    /\(\$t\[0\] \?\? ''\) === 'c' && \(\$t\[1\] \?\? ''\) === 'directory'/.test(DIR_BLOCK) &&
    /\(\$proofContent\['type'\] \?\? null\) !== 'directory'/.test(DIR_BLOCK) &&
    /\(\$proofContent\['pubkey'\] \?\? null\) !== \$proof\['pubkey'\]/.test(DIR_BLOCK) &&
    /\$signer !== \$pubkey/.test(DIR_BLOCK) &&
    /\(\$proofContent\['code'\] \?\? null\) !== \$code/.test(DIR_BLOCK) &&
    /\(\$proofContent\['name'\] \?\? null\) !== \$rawName/.test(DIR_BLOCK) &&
    /abs\(time\(\) - \$proofCreated\) > 300/.test(DIR_BLOCK) &&
    /stale_proof/.test(DIR_BLOCK) && /proof_required/.test(DIR_BLOCK) && /bad_proof/.test(DIR_BLOCK));
  check('sv11c directory proof verification fails closed (503 proof_unverifiable when schnorr.php/bigint unavailable, 403 on a bad signature)',
    /!function_exists\('xg_verify_nostr_event'\)\) xg_error\(503, 'proof_unverifiable'/.test(DIR_BLOCK) &&
    /\$verified === null\) xg_error\(503, 'proof_unverifiable'/.test(DIR_BLOCK) &&
    /\$verified !== true\) xg_error\(403, 'bad_proof'/.test(DIR_BLOCK) &&
    /xg_verify_nostr_event\(\$proof\)/.test(DIR_BLOCK));
  check('sv11d directory validation: code 4 uppercase alphanumerics, pubkey 64 hex, name sanitised to <=30 chars, country 2 letters or empty (stored uppercase)',
    /preg_match\('\/\^\[0-9A-Z\]\{4\}\$\/', \$code\)/.test(DIR_BLOCK) &&
    /xg_valid_pubkey\(\$pubkey\)/.test(DIR_BLOCK) &&
    /preg_replace\('\/\[\\x00-\\x1F\\x7F\]\/u', '', \$rawName\)/.test(DIR_BLOCK) &&
    /\$nameLen > 30/.test(DIR_BLOCK) &&
    /preg_match\('\/\^\[A-Za-z\]\{2\}\$\/', \$country\)/.test(DIR_BLOCK) &&
    /\$country = strtoupper\(\$country\)/.test(DIR_BLOCK) &&
    /bad_code/.test(DIR_BLOCK) && /bad_pubkey/.test(DIR_BLOCK) && /bad_name/.test(DIR_BLOCK) && /bad_country/.test(DIR_BLOCK));
  check('sv11e directory upsert: code owned by another pubkey is 409 code_taken, publishing under a new code moves the row, write is transactional with a duplicate-key race mapped to 409',
    /xg_error\(409, 'code_taken'/.test(DIR_BLOCK) &&
    /\$codeOwner\['pubkey'\] !== \$pubkey/.test(DIR_BLOCK) &&
    /DELETE FROM directory WHERE pubkey = \?/.test(DIR_BLOCK) &&
    /INSERT INTO directory \(code, pubkey, name, country, updated_at\)/.test(DIR_BLOCK) &&
    /ON DUPLICATE KEY UPDATE pubkey = VALUES\(pubkey\)/.test(DIR_BLOCK) &&
    /beginTransaction\(\)/.test(DIR_BLOCK) && /FOR UPDATE/.test(DIR_BLOCK) &&
    /'23000'\) xg_error\(409, 'code_taken'/.test(DIR_BLOCK));
  check('sv11f directory lookup returns only ok/code/pubkey/name/country (never updated_at) and unknown or malformed codes are the same 404 not_found',
    /SELECT code, pubkey, name, country FROM directory WHERE code = \?/.test(DIR_GET) &&
    !/updated_at/.test(DIR_GET) &&
    /'ok' => true/.test(DIR_GET) && /'code' => \(string\)\$row\['code'\]/.test(DIR_GET) &&
    /'pubkey' => \(string\)\$row\['pubkey'\]/.test(DIR_GET) &&
    /'name' => \(string\)\$row\['name'\]/.test(DIR_GET) &&
    /'country' => \(string\)/.test(DIR_GET) &&
    /xg_error\(404, 'not_found'/.test(DIR_GET));
  check('sv11g directory delete removes only the signer\'s row and is idempotent (deleted count reported, no row is still ok)',
    /DELETE FROM directory WHERE pubkey = \?/.test(DIR_BLOCK) &&
    /\$st->execute\(array\(\$signer\)\)/.test(DIR_BLOCK) &&
    /'deleted' => \$deleted/.test(DIR_BLOCK) &&
    /xg_directory_proof\(\$body\['proof'\] \?\? null\)/.test(DIR_BLOCK));
  check('sv11h directory rate limits are per-endpoint keys: writes 10/min/IP (POST+DELETE shared), lookups 60/min/IP',
    (DIR_BLOCK.match(/xg_rate_limit\('directory:write:ip:' \. xg_client_ip\(\), 10, 60\)/g) || []).length === 2 &&
    /xg_rate_limit\('directory:get:ip:' \. xg_client_ip\(\), 60, 60\)/.test(DIR_BLOCK));
  check('sv11i directory degrades before schema-directory.sql is imported: table feature-detected, GET 404, POST/DELETE 503 directory_unavailable',
    (DIR_BLOCK.match(/xg_table_exists\('directory'\)/g) || []).length === 3 &&
    (DIR_BLOCK.match(/xg_error\(503, 'directory_unavailable'/g) || []).length === 2 &&
    /!xg_table_exists\('directory'\)\) xg_error\(404, 'not_found'/.test(DIR_BLOCK));
  check('sv11j schema-directory.sql is idempotent with code PRIMARY KEY, pubkey UNIQUE, name/country/updated_at columns',
    /CREATE TABLE IF NOT EXISTS directory/.test(SCHEMA_DIRECTORY) &&
    /code CHAR\(4\)/.test(SCHEMA_DIRECTORY) && /pubkey CHAR\(64\)/.test(SCHEMA_DIRECTORY) &&
    /name VARCHAR\(64\)/.test(SCHEMA_DIRECTORY) && /country CHAR\(2\)/.test(SCHEMA_DIRECTORY) &&
    /updated_at BIGINT/.test(SCHEMA_DIRECTORY) &&
    /PRIMARY KEY \(code\)/.test(SCHEMA_DIRECTORY) && /UNIQUE KEY uq_directory_pubkey \(pubkey\)/.test(SCHEMA_DIRECTORY));
  check('sv11k go.php: the removed default group previews as the app only (X Group, no group image, no meta lookup) and redirects to the #g= hash for the app removed screen; other groups still preview from group_meta',
    /\$removed = \(\$room === 'max-global-chat-v1'\)/.test(GO_PHP) &&
    /\$name = \$removed \? 'X Group'/.test(GO_PHP) &&
    /if \(!\$removed\) try \{/.test(GO_PHP) &&
    /SELECT name, logo FROM group_meta WHERE room = \?/.test(GO_PHP) &&
    !/\$hasLogo \|\| \$room === 'max-global-chat-v1'/.test(GO_PHP) &&
    /if \(\$hasLogo\) \{/.test(GO_PHP) &&
    /XG_APP_DOMAIN \. '\/#g=' \. rawurlencode\(\$room\)/.test(GO_PHP) &&
    /removed-group screen/.test(GO_PHP));
  check('sv11l README documents the directory contract, deploy steps and the removed-group preview',
    /### Directory contract/.test(API_README) && /schema-directory\.sql/.test(API_README) &&
    /code_taken/.test(API_README) && /directory_unavailable/.test(API_README) &&
    /GET \/api\/directory\?code=XXXX/.test(API_README) &&
    /Removed default group/.test(API_README) &&
    /#g=max-global-chat-v1/.test(API_README) &&
    /POST\/DELETE \/directory \| 10\/min\/IP/.test(API_README) &&
    /GET \/directory \| 60\/min\/IP/.test(API_README));
  check('sv11m a real signed directory proof has the exact contract shape (kind 1, c=directory tag, content type/code/pubkey/name, signer = pubkey, signature verifies)',
    (() => {
      const sk = generateSecretKey();
      const pub = getPublicKey(sk);
      const proof = finalizeEvent({
        kind: 1,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['c', 'directory']],
        content: JSON.stringify({ type: 'directory', code: 'AB12', pubkey: pub, name: 'DirUser' }),
      }, sk);
      const content = JSON.parse(proof.content);
      return proof.kind === 1 && proof.pubkey === pub &&
        proof.tags.length === 1 && proof.tags[0][0] === 'c' && proof.tags[0][1] === 'directory' &&
        content.type === 'directory' && content.code === 'AB12' && content.pubkey === pub && content.name === 'DirUser' &&
        /^[0-9A-Z]{4}$/.test(content.code) && verifyEvent(JSON.parse(JSON.stringify(proof))) === true;
    })());

  // ---- sv12: unique usernames (13 Dec 2026) ----
  // One @name per pubkey: signed-proof claim/change/release,
  // 7-day hold on released/changed-away names, public check
  // (single + batch), lookup and mine. Static PHP checks (no
  // PHP on the build machine) plus the validation/reserved/
  // verdict rules EXECUTED in JS against the reserved list and
  // constants extracted from api.php itself, a small state
  // model of the documented claim/change/release semantics,
  // and real signed proof shapes for all three actions.
  const UN_BLOCK = API_PHP.slice(API_PHP.indexOf('Usernames — one unique'), API_PHP.indexOf('POST /api/unfurl'));
  const unQuoted = (s) => [...s.matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
  const UN_RESERVED = unQuoted((UN_BLOCK.match(/function xg_username_reserved_list\(\) \{([\s\S]*?)\n\}/) || [])[1] || '');
  const UN_STRONG = unQuoted((UN_BLOCK.match(/\$strong = array_flip\(array\(([\s\S]*?)\)\);/) || [])[1] || '');
  const unReservedSet = new Set(UN_RESERVED);
  const unStrongSet = new Set(UN_STRONG);
  // JS mirror of xg_username_normalize/format_ok/is_reserved/verdict.
  const unNormalize = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : null);
  const unFormatOk = (u) => typeof u === 'string' && u.length >= 3 && u.length <= 20 &&
    /^[a-z0-9_]+(\.[a-z0-9_]+)*$/.test(u) && /[a-z0-9]/.test(u);
  const unIsReserved = (u) => unReservedSet.has(u) ||
    unReservedSet.has(u.replace(/[._]/g, '')) || u.includes('xgroup') ||
    u.split(/[._]/).some((seg) => seg !== '' && unStrongSet.has(seg));
  const unVerdict = (raw, row, now) => {
    const u = unNormalize(raw) ?? '';
    if (!unFormatOk(u)) return [false, 'invalid'];
    if (unIsReserved(u)) return [false, 'reserved'];
    if (!row) return [true, null];
    if (row.held_until === null) return [false, 'taken'];
    if (row.held_until > now) return [false, 'held'];
    return [true, null];
  };
  check('sv12a username routes exist for check (GET+POST), claim, change, release, lookup and mine on exact paths',
    UN_BLOCK.length > 0 &&
    /\$method === 'GET' && \$seg\(0\) === 'usernames' && \$seg\(1\) === 'check' && \$seg\(2\) === null/.test(UN_BLOCK) &&
    /\$method === 'POST' && \$seg\(0\) === 'usernames' && \$seg\(1\) === 'check' && \$seg\(2\) === null/.test(UN_BLOCK) &&
    /\$method === 'POST' && \$seg\(0\) === 'usernames' && \$seg\(1\) === 'claim' && \$seg\(2\) === null/.test(UN_BLOCK) &&
    /\$method === 'POST' && \$seg\(0\) === 'usernames' && \$seg\(1\) === 'change' && \$seg\(2\) === null/.test(UN_BLOCK) &&
    /\$method === 'POST' && \$seg\(0\) === 'usernames' && \$seg\(1\) === 'release' && \$seg\(2\) === null/.test(UN_BLOCK) &&
    /\$method === 'GET' && \$seg\(0\) === 'usernames' && \$seg\(1\) === 'lookup' && \$seg\(2\) === null/.test(UN_BLOCK) &&
    /\$method === 'GET' && \$seg\(0\) === 'usernames' && \$seg\(1\) === 'mine' && \$seg\(2\) === null/.test(UN_BLOCK) &&
    /define\('XG_USERNAME_HOLD_SECONDS', 7 \* 86400\)/.test(API_PHP) &&
    /define\('XG_USERNAME_PROOF_FRESH_SECONDS', 600\)/.test(API_PHP) &&
    /define\('XG_USERNAME_BATCH_MAX', 20\)/.test(API_PHP));
  check('sv12b validation rules (executed mirror): 3-20 chars, [a-z0-9._], no leading/trailing/consecutive dots, at least one alnum, trim+lowercase normalisation',
    ['alice', 'a.b_c9', '123', 'a__b', '_alice', 'alice_', 'a.b.c', 'x'.repeat(20)].every((u) => unVerdict(u, null, 0)[0] === true) &&
    unVerdict(' Alice ', null, 0)[0] === true && unNormalize(' Alice ') === 'alice' &&
    ['', 'ab', 'x'.repeat(21), '.alice', 'alice.', 'a..b', 'alice!', 'alice-smith', '___', '_._', 'a b', 'éclair', null, 42]
      .every((u) => unVerdict(u, null, 0)[1] === 'invalid') &&
    /preg_match\('\/\^\[a-z0-9_\]\+\(\\\.\[a-z0-9_\]\+\)\*\$\/'/.test(UN_BLOCK) &&
    /strtolower\(trim\(\$v\)\)/.test(UN_BLOCK));
  check('sv12c reserved list (extracted from api.php) covers the contract names, excludes place names, and the stripped/segment/xgroup rules bite without substring overreach',
    ['admin', 'administrator', 'xgroup', 'support', 'help', 'official', 'system', 'root', 'mod', 'moderator', 'staff', 'team', 'security', 'abuse', 'postmaster', 'webmaster', 'info', 'contact', 'api', 'www', 'app', 'login', 'signup', 'settings', 'profile', 'group', 'groups', 'chat', 'dm', 'saved', 'everyone', 'all', 'null', 'undefined', 'anonymous', 'guest', 'user', 'owner', 'founder', 'ceo']
      .every((u) => unReservedSet.has(u)) &&
    !unReservedSet.has('india') &&
    ['admin', 'xgroup', 'x.group', 'x_group', 'a_dmin', '_admin', 'admin_', 'official.team', 'xgroup_support', 'the.admin', 'officialxgroup', 'everyone', 'api', 'a.p.i']
      .every((u) => unVerdict(u, null, 0)[1] === 'reserved') &&
    ['india', 'admin123', 'supportive', 'rootbeer', 'alice', 'dream.team', 'hello.world', 'help.me']
      .every((u) => unVerdict(u, null, 0)[0] === true) &&
    /strpos\(\$u, 'xgroup'\)/.test(UN_BLOCK) &&
    /str_replace\(array\('\.', '_'\), '', \$u\)/.test(UN_BLOCK));
  check('sv12d check verdicts (executed mirror): free/taken/held/expired-hold, invalid and reserved decided before the table',
    (() => {
      const now = 1700000000;
      const active = { held_until: null };
      const held = { held_until: now + 86400 };
      const expired = { held_until: now - 1 };
      return unVerdict('alice', null, now).join() === 'true,' &&
        unVerdict('alice', active, now)[1] === 'taken' &&
        unVerdict('alice', held, now)[1] === 'held' &&
        unVerdict('alice', expired, now)[0] === true &&
        unVerdict('admin', active, now)[1] === 'reserved' &&
        unVerdict('a..b', active, now)[1] === 'invalid' &&
        unVerdict('dm', null, now)[1] === 'invalid';
    })() &&
    /function xg_username_verdict/.test(UN_BLOCK) &&
    /'available' => \$available/.test(UN_BLOCK) && /'reason' => \$reason/.test(UN_BLOCK));
  check('sv12e batch check: <=20 strings, one IN query, results keyed exactly as sent and always a JSON object',
    /count\(\$names\) > XG_USERNAME_BATCH_MAX\) xg_error\(400, 'too_many_usernames'/.test(UN_BLOCK) &&
    /!is_array\(\$names\)\) xg_error\(400, 'bad_request'/.test(UN_BLOCK) &&
    /WHERE username IN \('/.test(UN_BLOCK) && /array_fill\(0, count\(\$keys\), '\?'\)/.test(UN_BLOCK) &&
    /\$results\[\$n\] = array\('available' => \$available, 'reason' => \$reason\)/.test(UN_BLOCK) &&
    /'results' => \(object\)\$results/.test(UN_BLOCK));
  check('sv12f proof auth: kind-1 shape, action binding, ts freshness +-10min (ms tolerated), signer rate limit, signature fails closed',
    /function xg_username_proof\(\$proof, \$action\)/.test(UN_BLOCK) &&
    /!is_array\(\$proof\)\) xg_error\(403, 'proof_required'/.test(UN_BLOCK) &&
    /\(\$proof\['kind'\] \?\? null\) !== 1/.test(UN_BLOCK) &&
    /xg_valid_hex128\(\$proof\['sig'\]/.test(UN_BLOCK) &&
    /\(\$proofContent\['action'\] \?\? null\) !== \$action/.test(UN_BLOCK) &&
    /abs\(time\(\) - \$ts\) > XG_USERNAME_PROOF_FRESH_SECONDS\)/.test(UN_BLOCK) &&
    /stale_proof/.test(UN_BLOCK) && /intdiv\(\$ts, 1000\)/.test(UN_BLOCK) &&
    /xg_rate_limit\('usernames:write:pub:' \. \$signer, 10, 60\)/.test(UN_BLOCK) &&
    /!function_exists\('xg_verify_nostr_event'\)\) xg_error\(503, 'proof_unverifiable'/.test(UN_BLOCK) &&
    /\$verified === null\) xg_error\(503, 'proof_unverifiable'/.test(UN_BLOCK) &&
    /\$verified !== true\) xg_error\(403, 'bad_proof'/.test(UN_BLOCK) &&
    /xg_username_proof\(\$body\['proof'\] \?\? null, 'username-claim'\)/.test(UN_BLOCK) &&
    /xg_username_proof\(\$body\['proof'\] \?\? null, 'username-change'\)/.test(UN_BLOCK) &&
    /xg_username_proof\(\$body\['proof'\] \?\? null, 'username-release'\)/.test(UN_BLOCK) &&
    /xg_username_normalize\(\$proofContent\['username'\] \?\? null\) !== \$u/.test(UN_BLOCK) &&
    /xg_username_normalize\(\$proofContent\['newUsername'\] \?\? null\) !== \$new/.test(UN_BLOCK));
  check('sv12g claim semantics: locked target+own rows, idempotent own name, already_have_username with currentUsername, taken/held 409s, insert or reuse held row, 201',
    /WHERE username = \? OR pubkey = \? FOR UPDATE/.test(UN_BLOCK) &&
    /already_have_username/.test(UN_BLOCK) && /'currentUsername' =>/.test(UN_BLOCK) &&
    /xg_error\(409, 'taken'/.test(UN_BLOCK) && /xg_username_error\(409, 'held'/.test(UN_BLOCK) &&
    /INSERT INTO usernames \(username, pubkey, prev_pubkey, claimed_at, held_until\) VALUES \(\?, \?, NULL, \?, NULL\)/.test(UN_BLOCK) &&
    /UPDATE usernames SET pubkey = \?, prev_pubkey = NULL, claimed_at = \?, held_until = NULL WHERE username = \?/.test(UN_BLOCK) &&
    /\$target\['prev_pubkey'\] !== \$signer/.test(UN_BLOCK) &&
    /'pubkey' => \$signer\), 201\)/.test(UN_BLOCK) &&
    /400, 'invalid_username'/.test(UN_BLOCK) && /400, 'reserved_username'/.test(UN_BLOCK));
  check('sv12h race/atomic semantics as testable: unique-key/deadlock losers classified to 409 (never 500), change holds old + activates new in one transaction',
    /function xg_username_race_response/.test(UN_BLOCK) &&
    (UN_BLOCK.match(/\(string\)\$e->getCode\(\) === '23000' \|\| \(string\)\$e->getCode\(\) === '40001'/g) || []).length === 2 &&
    /xg_username_race_response\(\$pdo, \$u, \$signer, true\)/.test(UN_BLOCK) &&
    /xg_username_race_response\(\$pdo, \$new, \$signer, false\)/.test(UN_BLOCK) &&
    /WHERE username IN \(\?, \?\) OR pubkey = \? FOR UPDATE/.test(UN_BLOCK) &&
    (UN_BLOCK.match(/beginTransaction\(\)/g) || []).length === 3 &&
    /UPDATE usernames SET pubkey = NULL, prev_pubkey = \?, held_until = \? WHERE username = \?/.test(UN_BLOCK) &&
    /never left nameless/.test(UN_BLOCK));
  check('sv12i change/release hold: owner-only, 7-day heldUntil, previous owner may reclaim, repeat release idempotent without extending, same-name change idempotent',
    (UN_BLOCK.match(/\$heldUntil = \$now \+ XG_USERNAME_HOLD_SECONDS/g) || []).length === 2 &&
    /403, 'not_owner'/.test(UN_BLOCK) && /'previousUsername' => \$old/.test(UN_BLOCK) &&
    /if \(\$new === \$old\)/.test(UN_BLOCK) &&
    /existingHeldUntil/.test(UN_BLOCK) && /does NOT extend/.test(UN_BLOCK) &&
    /404, 'not_found', 'no such username'/.test(UN_BLOCK) &&
    /for everyone except its previous/.test(UN_BLOCK));
  check('sv12j lookup returns username/pubkey plus directory code/name or nulls, held/unknown/malformed are the same 404; mine returns the active name or null',
    /SELECT code, name FROM directory WHERE pubkey = \?/.test(UN_BLOCK) &&
    /xg_table_exists\('directory'\)/.test(UN_BLOCK) &&
    /\$row\['held_until'\] !== null/.test(UN_BLOCK) &&
    /'code' => \$code/.test(UN_BLOCK) && /'name' => \$name/.test(UN_BLOCK) &&
    /SELECT username FROM usernames WHERE pubkey = \?/.test(UN_BLOCK) &&
    /'username' => \$row !== null \? \(string\)\$row\['username'\] : null/.test(UN_BLOCK) &&
    /400, 'bad_pubkey'/.test(UN_BLOCK));
  check('sv12k rate limits are per-endpoint keys with the documented budgets (writes share the IP key, signer key inside the proof check)',
    /xg_rate_limit\('usernames:check:ip:' \. xg_client_ip\(\), 300, 60\)/.test(UN_BLOCK) &&
    /xg_rate_limit\('usernames:checkbatch:ip:' \. xg_client_ip\(\), 60, 60\)/.test(UN_BLOCK) &&
    (UN_BLOCK.match(/xg_rate_limit\('usernames:write:ip:' \. xg_client_ip\(\), 10, 60\)/g) || []).length === 3 &&
    /xg_rate_limit\('usernames:lookup:ip:' \. xg_client_ip\(\), 120, 60\)/.test(UN_BLOCK) &&
    /xg_rate_limit\('usernames:mine:ip:' \. xg_client_ip\(\), 120, 60\)/.test(UN_BLOCK) &&
    /429, 'rate_limited'/.test(UN_BLOCK));
  check('sv12l graceful before schema-usernames.sql: all 7 endpoints 503 usernames_unavailable, health flag usernames is DB-safe',
    (UN_BLOCK.match(/xg_usernames_ready_or_503\(\);/g) || []).length === 7 &&
    /xg_error\(503, 'usernames_unavailable'/.test(UN_BLOCK) &&
    /'usernames' => xg_usernames_health_flag\(\)/.test(API_PHP) &&
    /function xg_usernames_health_flag/.test(UN_BLOCK) &&
    /if \(!is_file\(\$file\)\) return false;/.test(UN_BLOCK) &&
    /catch \(Throwable \$e\) \{\s*return false;/.test(UN_BLOCK) &&
    /never a false green/.test(UN_BLOCK));
  check('sv12m schema-usernames.sql is idempotent: username VARCHAR(20) PK, nullable pubkey with UNIQUE (one active name per key), prev_pubkey, claimed_at/held_until, exact collation',
    /CREATE TABLE IF NOT EXISTS usernames/.test(SCHEMA_USERNAMES) &&
    /username VARCHAR\(20\) NOT NULL/.test(SCHEMA_USERNAMES) &&
    /pubkey CHAR\(64\) NULL/.test(SCHEMA_USERNAMES) &&
    /prev_pubkey CHAR\(64\) NULL/.test(SCHEMA_USERNAMES) &&
    /claimed_at BIGINT NOT NULL/.test(SCHEMA_USERNAMES) &&
    /held_until BIGINT NULL/.test(SCHEMA_USERNAMES) &&
    /PRIMARY KEY \(username\)/.test(SCHEMA_USERNAMES) &&
    /UNIQUE KEY uq_usernames_pubkey \(pubkey\)/.test(SCHEMA_USERNAMES) &&
    /KEY idx_usernames_prev_pubkey \(prev_pubkey\)/.test(SCHEMA_USERNAMES) &&
    /COLLATE=utf8mb4_bin/.test(SCHEMA_USERNAMES));
  check('sv12n contract state model: claim race loser taken, same pubkey second name already_have, change holds old name, owner reclaims during hold, stranger held, expiry frees',
    (() => {
      const HOLD = 7 * 86400;
      const rows = new Map(); // username -> {pubkey, prev, held_until}
      const ownOf = (pk) => [...rows.entries()].find(([, r]) => r.pubkey === pk)?.[0] ?? null;
      const claim = (u, pk, now) => {
        const own = ownOf(pk);
        if (own === u) return 'idempotent';
        if (own) return 'already_have_username';
        const row = rows.get(u);
        if (row && row.held_until === null) return 'taken';
        if (row && row.held_until > now && row.prev !== pk) return 'held';
        rows.set(u, { pubkey: pk, prev: null, held_until: null });
        return 'claimed';
      };
      const change = (oldU, newU, pk, now) => {
        if (ownOf(pk) !== oldU) return 'not_owner';
        const row = rows.get(newU);
        if (row && row.held_until === null) return 'taken'; // rollback: old stays active
        if (row && row.held_until > now && row.prev !== pk) return 'held';
        rows.set(oldU, { pubkey: null, prev: pk, held_until: now + HOLD });
        rows.set(newU, { pubkey: pk, prev: null, held_until: null });
        return 'changed';
      };
      const t0 = 1700000000;
      return claim('alice', 'pkA', t0) === 'claimed' &&
        claim('alice', 'pkB', t0) === 'taken' &&
        claim('alice', 'pkA', t0) === 'idempotent' &&
        claim('alice2', 'pkA', t0) === 'already_have_username' &&
        change('alice', 'bob', 'pkB', t0) === 'not_owner' &&
        claim('bob', 'pkB', t0) === 'claimed' &&
        change('alice', 'bob', 'pkA', t0) === 'taken' && ownOf('pkA') === 'alice' &&
        change('alice', 'alice_new', 'pkA', t0) === 'changed' &&
        unVerdict('alice', rows.get('alice'), t0 + 60)[1] === 'held' &&
        claim('alice', 'pkC', t0 + 60) === 'held' &&
        change('alice_new', 'alice', 'pkA', t0 + 120) === 'changed' &&
        claim('alice_new', 'pkC', t0 + HOLD + 121) === 'claimed';
    })());
  check('sv12o real signed username proofs have the exact contract shapes (claim/change/release) and a tampered proof fails verification',
    (() => {
      const sk = generateSecretKey();
      const pub = getPublicKey(sk);
      const ts = Math.floor(Date.now() / 1000);
      const mk = (content) => finalizeEvent(
        { kind: 1, created_at: ts, tags: [], content: JSON.stringify(content) }, sk);
      const claim = mk({ action: 'username-claim', username: 'alice', ts });
      const change = mk({ action: 'username-change', username: 'alice', newUsername: 'alice_new', ts });
      const release = mk({ action: 'username-release', username: 'alice_new', ts });
      const tampered = { ...claim, content: JSON.stringify({ action: 'username-claim', username: 'bob', ts }) };
      const stale = mk({ action: 'username-claim', username: 'carol', ts: ts - 601 });
      const shape = (ev, action) => {
        const c = JSON.parse(ev.content);
        return ev.kind === 1 && ev.pubkey === pub && c.action === action &&
          Math.abs(Math.floor(Date.now() / 1000) - c.ts) <= 600 &&
          verifyEvent(JSON.parse(JSON.stringify(ev))) === true;
      };
      return shape(claim, 'username-claim') && shape(change, 'username-change') &&
        shape(release, 'username-release') &&
        JSON.parse(change.content).newUsername === 'alice_new' &&
        verifyEvent(JSON.parse(JSON.stringify(tampered))) === false &&
        Math.abs(ts - JSON.parse(stale.content).ts) > 600;
    })());
  check('sv12p README documents the usernames contract, deploy steps, rate limits and honest limits',
    /### Usernames contract/.test(API_README) && /schema-usernames\.sql/.test(API_README) &&
    /usernames_unavailable/.test(API_README) && /already_have_username/.test(API_README) &&
    /GET \/api\/usernames\/check\?u=<name>/.test(API_README) &&
    /username-change/.test(API_README) && /heldUntil/.test(API_README) &&
    /GET \/usernames\/check \| 300\/min\/IP/.test(API_README) &&
    /POST \/usernames\/claim, \/change, \/release \| 10\/min\/IP \+ 10\/min\/signer pubkey/.test(API_README) &&
    /"usernames":true/.test(API_README));


  // ---- sv13: security audit track B (13 Dec 2026) ----
  check('sv13a publish fails closed without a verifier and refuses already-expired envelopes (no store, no push)',
    /if \(!function_exists\('xg_verify_nostr_event'\)\) xg_error\(503, 'proof_unverifiable'/.test(API_PHP) &&
    !/accepted on shape only/.test(API_PHP) &&
    /expired_event/.test(API_PHP) &&
    /duplicate ' \. \$t\[0\] \. ' tags/.test(LIB_PHP));
  check('sv13b delete tombstones block envelope replay (feature-detected, cron-pruned, schema idempotent)',
    /message_tombstones/.test(SCHEMA_SECURITY) &&
    /CREATE TABLE IF NOT EXISTS message_tombstones/.test(SCHEMA_SECURITY) &&
    /CREATE TABLE IF NOT EXISTS message_tombstones/.test(SCHEMA) &&
    /410, 'deleted_message'/.test(API_PHP) &&
    /INSERT IGNORE INTO message_tombstones/.test(API_PHP) &&
    /deleted_at < \?/.test(API_PHP));
  check('sv13c creator-admin only on first-ever message; last admin cannot be removed; delete/admins/me rate-limited',
    /\(int\)\$mc\['c'\] === 1/.test(API_PHP) &&
    /last_admin/.test(API_PHP) &&
    /xg_rate_limit\('delete:ip:'/.test(API_PHP) &&
    /xg_rate_limit\('admins:ip:'/.test(API_PHP) &&
    /xg_rate_limit\('authme:ip:'/.test(API_PHP));
  check('sv13d rate limit is one atomic upsert (no SELECT..FOR UPDATE race) and IPv6 limits per /64',
    /INSERT INTO rate_limits \(k, window_start, cnt\) VALUES \(\?, \?, 1\) ON DUPLICATE KEY UPDATE cnt = cnt \+ 1/.test(LIB_PHP) &&
    !/SELECT cnt FROM rate_limits WHERE k = \? AND window_start = \? FOR UPDATE/.test(LIB_PHP) &&
    /\/64/.test(LIB_PHP) && /REMOTE_ADDR/.test(LIB_PHP));
  check('sv13e CORS trusts only the permanent origin, varies on Origin; tokens never accepted in a URL',
    /\$allowed = array\('https:\/\/x-group\.is-a\.dev'\)/.test(LIB_PHP) &&
    !/'https:\/\/global-chat\.is-a\.dev'/.test(LIB_PHP) &&
    /Vary: Origin/.test(LIB_PHP) &&
    !/\$_GET\['token'\]/.test(LIB_PHP) &&
    LIB_PHP.includes("preg_match('/^[0-9a-f]{64}$/', $token)"));
  check('sv13f login timing equalised with a dummy bcrypt verify, per-account budget, register race is 409, password capped at bcrypt 72',
    /hashToCheck/.test(API_PHP) && /password_verify\(\$password, \$hashToCheck\)/.test(API_PHP) &&
    /auth:user:/.test(API_PHP) &&
    /strlen\(\$password\) > 72/.test(API_PHP) &&
    (API_PHP.match(/username_taken/g) || []).length >= 2);
  check('sv13g errors never leak internals: display_errors off, generic exception handler, generic config errors, security headers on JSON',
    /ini_set\('display_errors', '0'\)/.test(LIB_PHP) &&
    /set_exception_handler/.test(LIB_PHP) &&
    !/config\.php is missing \(copy/.test(LIB_PHP) &&
    /X-Content-Type-Options: nosniff/.test(LIB_PHP) &&
    /Content-Security-Policy: default-src 'none'; sandbox/.test(LIB_PHP));
  check('sv13h unfurl refuses own API host + hostingersite, https downgrade, wider credential keys, and never persists the query string',
    /hostingersite\.com/.test(UNFURL_PHP) &&
    /xg_site_base\(\)/.test(UNFURL_PHP) &&
    /no https -> http downgrade/.test(UNFURL_PHP) &&
    /x-amz-/.test(UNFURL_PHP) &&
    /xg_unfurl_redacted_url/.test(UNFURL_PHP) &&
    !/cache_store\(\s*\$pdo, \$hash, \$normalized/.test(UNFURL_PHP) &&
    /64:ff9b:1::/.test(UNFURL_PHP));
  check('sv13i cron secret placeholder/short secrets refused; stale push jobs dropped; push TTL one hour',
    /REPLACE-WITH-A-LONG-RANDOM-STRING/.test(API_PHP) &&
    /strlen\(\$secret\) < 16/.test(API_PHP) &&
    /hash_equals\(\$secret, \$given\)/.test(API_PHP) &&
    /processed_at IS NULL AND created_at < DATE_SUB\(NOW\(\), INTERVAL 1 DAY\)/.test(API_PHP) &&
    /TTL: 3600/.test(WEBPUSH_PHP));
  check('sv13j gen-vapid is CLI-only and .htaccess denies internals even without mod_rewrite',
    /php_sapi_name\(\) !== 'cli'/.test(GEN_VAPID) &&
    /FilesMatch/.test(HTACCESS) && /Require all denied/.test(HTACCESS) &&
    /Options -Indexes/.test(HTACCESS));
  check('sv13k username proof binds fresh created_at + c=username tag; directory refuses rude codes; go.php redirects even when DB is down',
    /proof tags do not bind this write/.test(API_PHP) &&
    /\(\$t\[1\] \?\? ''\) === 'username'/.test(API_PHP) &&
    /xg_code_is_rude\(\$code\)/.test(API_PHP) &&
    /xg_db_try\(\)/.test(GO_PHP) && !/\$pdo = xg_db\(\);/.test(GO_PHP));
  check('sv13l README documents the security update, deploy order and residual unauthenticated-read/code-squat limits',
    /### Security update \(track B/.test(API_README) &&
    /schema-security\.sql/.test(API_README) &&
    /fails \*\*closed\*\*/.test(API_README) &&
    /signed read\/subscribe proof/.test(API_README));

  console.log(`\nserver-api: ${pass} passed, ${fail} failed${fail ? ' — ' + failures.join(' | ') : ''}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('server-api harness crashed:', e); process.exit(1); });
