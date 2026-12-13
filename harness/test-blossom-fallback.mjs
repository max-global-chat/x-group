// Blossom HTTP fallback transport harness tests (9 Dec 2026).
//
// Resilience #5: when every WebSocket transport is down (no MQTT
// broker, no Nostr relay — the same condition that shows "No chat
// connection"), the app falls back to plain HTTPS through Blossom,
// which works wherever the site itself loads. The sender PUTs the
// SAME signed kind-1 event the Nostr path would publish as a blob
// to a per-room mailbox (a Nostr keypair derived from the room id;
// every member derives the same key, so one list poll per room);
// receivers poll GET /list/<mailbox-pubkey> and feed new blobs
// through handleNostrEvent with via='blossom'. An HTTP 2xx with a
// matching sha256 counts as a delivery confirmation, like a relay
// OK. Messages only — presence, typing, key distribution and the
// side channels stay wss-only. The fallback arms only after a real
// wss attempt (a full broker cycle, or Nostr was live once) and
// deactivates the moment any wss transport is live again.
//
// Run: node test-blossom-fallback.mjs   (exit 0 = all checks pass)
import { loadApp } from './harness.mjs';
import { readFileSync } from 'node:fs';
import { initSync } from '../signal_wasm.js';
import * as Sig from '../signal_wasm.js';
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from '../tools/e2ee-prototype/node_modules/nostr-tools/lib/esm/index.js';
import { webcrypto, createHash } from 'node:crypto';

initSync({ module: readFileSync(new URL('../signal_wasm_bg.wasm', import.meta.url)) });

let pass = 0, fail = 0; const failures = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS: ' + name); }
  else { fail++; failures.push(name); console.log('FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}

const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function tag(re) { return re.test(HTML); }
const TOPIC = 'gc-testroom01';   /* shared test group (no boot default any more) */
const RELAYS = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.damus.io', 'wss://relay.snort.social', 'wss://relay.nos.social', 'wss://nostr.mom', 'wss://offchain.pub'];
const sha256hex = (s) => createHash('sha256').update(s).digest('hex');

// Fake Nostr pool: subscriptions for nostrConnect, a mode switch
// for publish (up = every relay ACKs, down = every relay rejects),
// and a connection map the app reads as authoritative.
function makePool() {
  const pool = {
    subs: [], connected: {}, mode: 'up',
    subscribeMany(relays, filters, params) {
      const url = relays[0];
      const rec = { url, filters, params, closed: false };
      this.subs.push(rec);
      return { close() { rec.closed = true; } };
    },
    listConnectionStatus() {
      const m = new Map();
      for (const u of RELAYS) m.set(u, this.mode === 'up' ? true : !!this.connected[u]);
      return m;
    },
    publish(urls, ev) {
      if (this.mode === 'up') return (urls || []).map(() => Promise.resolve());
      return (urls || []).map(() => Promise.reject(new Error('relay down')));
    },
    subFor(url) { return this.subs.find((s) => s.url === url && !s.closed); },
    eose(url) { const s = this.subFor(url); if (s) s.params.oneose && s.params.oneose(); },
    drop(url) { const s = this.subFor(url); if (s) { s.closed = true; s.params.onclose && s.params.onclose(['socket closed']); } },
  };
  for (const u of RELAYS) pool.connected[u] = true;
  return pool;
}
function eoseAll(pool) { for (const u of RELAYS) pool.eose(u); }
function dropAll(pool) { pool.mode = 'down'; for (const u of RELAYS) { pool.connected[u] = false; pool.drop(u); } }

// One member: real crypto + real WASM, stubbed transports, and a
// fetch wrapper that records method/body (the FakeFetch call itself
// only records the URL). Transports start UP; tests switch them down.
let memberN = 0;
function makeMember(opts = {}) {
  memberN++;
  const seeds = { ...(opts.seedLocalStorage || {}) };
  if (!seeds.gc_display_name) seeds.gc_display_name = 'BFUser-' + memberN;
  if (!seeds.gc_uid) seeds.gc_uid = 'u_bf_' + memberN;
  if (!seeds.gc_user_code_v1) seeds.gc_user_code_v1 = JSON.stringify({ seq: memberN, code: 'B' + String(memberN).padStart(3, '0'), provisional: false });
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
  ctx.fetch = (url, fopts) => { seen.push({ url, opts: fopts || {} }); return realFetch(url); };
  ctx.client = { connected: true };
  ctx.nostrPool = makePool();
  ctx.switchGroup(TOPIC);   /* join/open the shared group (no boot default any more) */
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
// or fail). The caller flushes and — for fallback sends — answers
// the PUT before awaiting it: awaiting first would hang, because
// the cycle cannot settle until the PUT is answered and the fake
// timers do not keep the Node event loop alive.
function fireSend(m, text) {
  const r = m.ctx.sendMessage({ type: 'text', text });
  m.app.tick(1100);
  return r;
}
// Flush until a predicate holds (webcrypto digests + the async
// publish chain need a few event-loop turns; two flushes are not
// always enough when several app instances are alive in one
// process). Returns the predicate's final value.
async function drainUntil(m, pred, tries = 150) {
  for (let i = 0; i < tries; i++) {
    await m.app.flush();
    if (pred()) return true;
  }
  return pred();
}
const msgWithText = (m, t) => (m.ctx.messages || []).find((x) => x && x.text === t);
// Fetch calls recorded by the wrapper, by Blossom endpoint.
const putCalls = (m) => m.seen.filter((c) => typeof c.url === 'string' && /\/upload$/.test(c.url) && c.opts && c.opts.method === 'PUT');
const listCalls = (m) => m.seen.filter((c) => typeof c.url === 'string' && c.url.indexOf('/list/') !== -1);
const blobCalls = (m) => m.seen.filter((c) => typeof c.url === 'string' && /^https:\/\/[^/]+\/[0-9a-f]{64}$/.test(c.url));
const fetchCall = (app, url) => {
  // Find by URL — but the same URL recurs (the `since` watermark
  // only moves when a round finds a new blob), so answer the
  // oldest UNANSWERED call for it: re-answering an already
  // resolved call is a no-op and would stall the waiter.
  const matches = app.FakeFetch.calls.filter((c) => c.url === url);
  return matches.find((c) => !c.response) || matches[matches.length - 1];
};
// Answer one full poll round: the tick lists the three Blossom
// servers in sequence, so answer each list call as it appears.
// `base` is the list-call count before this round's first call.
async function answerRound(m, body, base) {
  for (let s = 0; s < 3; s++) {
    await drainUntil(m, () => listCalls(m).length > base + s);
    const call = listCalls(m)[base + s];
    if (call) fetchCall(m.app, call.url).respond(200, [body]);
  }
  await m.app.flush(); await m.app.flush();
}
// Answer a recorded PUT with a matching descriptor (2xx + sha256).
function answerPut(m, call) {
  const body = String(call.opts.body || '');
  const hex = sha256hex(body);
  const fc = fetchCall(m.app, call.url);
  if (fc) fc.respond(200, [JSON.stringify({ url: 'https://blossom.primal.net/' + hex + '.json', sha256: hex })]);
  return hex;
}
// Switch a member to "all wss down, after a real attempt".
function goDown(m) {
  m.ctx.client = null;
  m.ctx.nostrPool.mode = 'down';
  for (const u of RELAYS) m.ctx.nostrPool.connected[u] = false;
  m.ctx.brokerCycle = 1;
}
// A signed kind-1 message event for the open room (test realm).
function nostrEv(ctx, chan, obj, sk) {
  return finalizeEvent({ kind: 1, created_at: Math.floor(ctx.Date.now() / 1000), tags: [['g', TOPIC], ['c', chan]], content: JSON.stringify(obj) }, sk);
}

async function main() {

  // ---- static: the fallback API, constants, wiring ----------------
  check('bf0 the fallback API exists (armed/live/publish/poll/validate + event builder)',
    tag(/function blossomFallbackWssDown\(\)/) &&
    tag(/function blossomFallbackArmed\(\)/) &&
    tag(/function blossomMailboxKey\(roomTag\)/) &&
    tag(/function blossomPublishEvent\(ev\)/) &&
    tag(/function blossomPublishMessage\(m\)/) &&
    tag(/function blossomPollTick\(\)/) &&
    tag(/function blossomPollSync\(\)/) &&
    tag(/function blossomPollStart\(\)/) &&
    tag(/function blossomPollStop\(\)/) &&
    tag(/function blossomValidateEvent\(ev, roomTag\)/) &&
    tag(/function buildNostrMessageEvent\(chan, obj\)/));
  check('bf0b BLOSSOM_SERVERS has Primal first plus blossom.band and nostr.download',
    tag(/var BLOSSOM_SERVERS = \['https:\/\/blossom\.primal\.net', 'https:\/\/blossom\.band', 'https:\/\/nostr\.download'\];/));
  check('bf0c the hardcoded relay list is unchanged (7, same order)',
    tag(/var NOSTR_RELAYS = \['wss:\/\/nos\.lol', 'wss:\/\/relay\.primal\.net', 'wss:\/\/relay\.damus\.io', 'wss:\/\/relay\.snort\.social', 'wss:\/\/relay\.nos\.social', 'wss:\/\/nostr\.mom', 'wss:\/\/offchain\.pub'\];/));
  check('bf0d the hardcoded broker list is unchanged (4, EMQX first, iotbhai last)',
    tag(/var BROKERS = \[\s*\{\s*name:'EMQX',\s*url:'wss:\/\/broker\.emqx\.io:8084\/mqtt'\},\s*\{name:'HiveMQ',\s*url:'wss:\/\/broker\.hivemq\.com:8884\/mqtt'\},\s*\{name:'Mosquitto',\s*url:'wss:\/\/test\.mosquitto\.org:8081\/mqtt'\},\s*\{name:'iotbhai',\s*url:'wss:\/\/mqtt\.iotbhai\.io'\}\s*\];/));
  check('bf0e dlvRunAttempt gains a Blossom leg and only parks when no transport at all is available',
    tag(/if\(!mqttOk && !nostrOk && !blossomOk( && !serverOk)?\)\{/) &&
    tag(/if\(blossomOk && isNostrEligible\(m\)\) legs\.push\(blossomPublishMessage\(m\)\);/));
  check('bf0f publishEnvelope grows a Blossom leg gated to the messages channel only',
    tag(/if\(chan==='messages' && blossomFallbackArmed\(\)\)\{/) &&
    tag(/legs\.push\(blossomPublishEvent\(_bev\)\)/));
  check('bf0g the send surface is exactly the two message paths (no keydist/side-channel leg)',
    (HTML.split('blossomPublishEvent(').length - 1) === 3 &&
    (HTML.split('blossomPublishMessage(').length - 1) === 2);
  check('bf0h handleNostrEvent takes a source and skips the Nostr-liveness latch for blossom events',
    tag(/function handleNostrEvent\(ev, via\)\{/) &&
    tag(/if\(via!=='blossom'( && via!=='server')? && !nostrLive\)\{ nostrLive=true; refreshStatus\(\); flushOutbox\(\); \}/));
  check('bf0i the header has a Blossom fallback state',
    tag(/Live via Blossom \(slow\)/));
  check('bf0j the fallback constants are set (15 s base poll, 60 s cap, 8 s fetch timeout, 64 KB event cap, 50 blobs/round, 6 h lookback)',
    tag(/BLOSSOM_FALLBACK_POLL_BASE_MS=15000/) &&
    tag(/BLOSSOM_FALLBACK_POLL_MAX_MS=60000/) &&
    tag(/BLOSSOM_FALLBACK_FETCH_TIMEOUT_MS=8000/) &&
    tag(/BLOSSOM_EVENT_MAX_BYTES=65536/) &&
    tag(/BLOSSOM_POLL_MAX_BLOBS=50/) &&
    tag(/BLOSSOM_MAILBOX_SINCE_HOURS=6/));
  check('bf0k the wipe cutoff is unchanged',
    tag(/var ROOM_RESET_AT=1796805000000/));
  check('bf0l the mailbox validator requires this room + the messages channel',
    tag(/if\(g!==roomTag \|\| c!=='messages'\) return null;/));
  check('bf0m the poller only runs while a chat is actually open (not the home list)',
    tag(/currentView==='chat'/) && tag(/function blossomPollSync\(\)/));
  check('bf0n the earlier builds are intact (scoring, relaylist, resilience, delivery)',
    tag(/function nostrRelayScore\(url\)/) &&
    tag(/transportListLoaded/) &&
    tag(/function probeNetBlocked\(\)/) &&
    tag(/var DLV_MAX_ATTEMPTS=3/));

  // ---- (a) the fallback stays OFF while any wss transport is live --
  const A = makeMember();
  check('bf1a with MQTT connected and relays up, wss is not down and the fallback is not armed',
    A.ctx.blossomFallbackWssDown() === false && A.ctx.blossomFallbackArmed() === false);
  const p1 = fireSend(A, 'hello while live');
  await A.app.flush(); await A.app.flush(); await p1;
  check('bf1b a send while wss is live makes no Blossom PUT at all',
    putCalls(A).length === 0 && !!msgWithText(A, 'hello while live') && msgWithText(A, 'hello while live').pending !== true);
  A.ctx.client = null;   /* MQTT down, relays still up */
  check('bf1c with MQTT down but relays still up, the fallback stays off',
    A.ctx.blossomFallbackWssDown() === false && A.ctx.blossomFallbackArmed() === false);

  // ---- (b) arming: all wss down, after a real attempt ----------------
  const B = makeMember();
  goDown(B);
  check('bf2a all wss down after a broker cycle: wss is down and the fallback is armed',
    B.ctx.blossomFallbackWssDown() === true && B.ctx.blossomFallbackArmed() === true);
  const B2 = makeMember();
  B2.ctx.client = null;
  B2.ctx.nostrPool.mode = 'down';
  for (const u of RELAYS) B2.ctx.nostrPool.connected[u] = false;
  B2.ctx.brokerCycle = 0;   /* never tried anything yet */
  check('bf2b all wss down but nothing ever tried: the gate stays shut (no Blossom traffic at boot)',
    B2.ctx.blossomFallbackWssDown() === false && B2.ctx.blossomFallbackArmed() === false);
  const k1 = await B.ctx.blossomMailboxKey(TOPIC);
  const k2 = await B.ctx.blossomMailboxKey(TOPIC);
  const k3 = await B.ctx.blossomMailboxKey('gc-abcdefghij');
  check('bf2c the mailbox key is deterministic per room (same room, same pubkey; another room, another pubkey)',
    !!k1 && !!k2 && k1.pk === k2.pk && !!k3 && k3.pk !== k1.pk && /^[0-9a-f]{64}$/.test(k1.pk));

  // ---- (c) a plaintext send goes out over Blossom and confirms ----
  const C = makeMember();
  goDown(C);
  const cP = fireSend(C, 'hello over blossom');
  await drainUntil(C, () => putCalls(C).length > 0);
  const cPuts = putCalls(C);
  check('bf3a a send with all wss down makes exactly one Blossom PUT (Primal first)',
    cPuts.length === 1 && cPuts[0].url === 'https://blossom.primal.net/upload' && cPuts[0].opts.method === 'PUT');
  const cBody = JSON.parse(String(cPuts[0].opts.body || 'null'));
  check('bf3b the blob is the signed Nostr event (kind 1, this room, messages channel, valid signature)',
    !!cBody && cBody.kind === 1 && verifyEvent(JSON.parse(JSON.stringify(cBody))) === true &&
    cBody.tags.some((t) => t[0] === 'g' && t[1] === TOPIC) &&
    cBody.tags.some((t) => t[0] === 'c' && t[1] === 'messages') &&
    JSON.parse(cBody.content).text === 'hello over blossom');
  answerPut(C, cPuts[0]);
  await drainUntil(C, () => { const mm = msgWithText(C, 'hello over blossom'); return !!mm && mm.pending !== true && mm.sendFailed !== true; });
  C.app.tick(1); await C.app.flush();   /* the deferred outbox flush from blossomNoteLive */
  await cP;
  const cMsg = msgWithText(C, 'hello over blossom');
  check('bf3c the HTTP 2xx confirms the send (double tick, not failed)',
    !!cMsg && cMsg.pending !== true && cMsg.sendFailed !== true);
  check('bf3d no second PUT: the deferred flush does not re-send a confirmed message',
    putCalls(C).length === 1);
  // Deliver the uploaded event to a second member over the fallback.
  const D = makeMember();
  await D.ctx.handleNostrEvent(JSON.parse(JSON.stringify(cBody)), 'blossom');
  await D.app.flush();
  check('bf3e the receiver gets the blossom-delivered message',
    !!msgWithText(D, 'hello over blossom'));
  check('bf3f a blossom delivery does NOT trip the Nostr-liveness latch',
    D.ctx.nostrLive === false);
  const dBefore = D.ctx.messages.length;
  await D.ctx.handleNostrEvent(JSON.parse(JSON.stringify(cBody)), 'nostr');
  await D.app.flush();
  check('bf3g the same event arriving later over wss adds no duplicate bubble',
    D.ctx.messages.length === dBefore);

  // ---- (d) an encrypted send goes out as an envelope, never plaintext --
  const alice = makeMember();
  const bob = makeMember();
  check('bf4a Alice and Bob boot with real WASM + Nostr keys',
    (await bootMember(alice)) === true && (await bootMember(bob)) === true);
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
  check('bf4b setup: Bob decrypted the first message (sender key distributed)',
    !!msgWithText(bob, 'hello encrypted first') && msgWithText(bob, 'hello encrypted first')._e2ee === true);
  goDown(alice);
  const aP = fireSend(alice, 'secret over blossom');
  await drainUntil(alice, () => putCalls(alice).length > 0);
  const aPuts = putCalls(alice);
  check('bf4c the fallback send makes exactly one Blossom PUT',
    aPuts.length === 1 && aPuts[0].url === 'https://blossom.primal.net/upload');
  const aBody = JSON.parse(String(aPuts[0].opts.body || 'null'));
  const aContent = JSON.parse(aBody.content);
  check('bf4d the blob is a v2 envelope (ciphertext only — the plaintext never appears on the wire)',
    aContent.v === 2 && aContent.enc === 1 && typeof aContent.skm === 'string' && aContent.skm.length > 10 &&
    !String(aPuts[0].opts.body).includes('secret over blossom'));
  check('bf4e the envelope event itself is signed',
    verifyEvent(JSON.parse(JSON.stringify(aBody))) === true);
  answerPut(alice, aPuts[0]);
  await drainUntil(alice, () => { const mm = msgWithText(alice, 'secret over blossom'); return !!mm && mm.pending !== true && mm.sendFailed !== true; });
  await aP;
  const aMsg = msgWithText(alice, 'secret over blossom');
  check('bf4f Alice confirms the encrypted send on the HTTP 2xx',
    !!aMsg && aMsg.pending !== true && aMsg.sendFailed !== true);
  await bob.ctx.handleNostrEvent(JSON.parse(JSON.stringify(aBody)), 'blossom');
  await bob.app.flush();
  check('bf4g Bob decrypts the blossom-delivered envelope',
    !!msgWithText(bob, 'secret over blossom') && msgWithText(bob, 'secret over blossom')._e2ee === true);
  check('bf4h Bob’s Nostr-liveness latch is still untouched after a blossom delivery',
    bob.ctx.nostrLive === false);
  const bBefore = bob.ctx.messages.length;
  await bob.ctx.handleNostrEvent(JSON.parse(JSON.stringify(aBody)), 'nostr');
  await bob.app.flush();
  check('bf4i the same envelope arriving later over wss adds no duplicate bubble',
    bob.ctx.messages.length === bBefore);
  // A key distribution must never grow a Blossom leg.
  let nostrAttempts = 0;
  const origPub = alice.ctx.nostrPool.publish.bind(alice.ctx.nostrPool);
  alice.ctx.nostrPool.publish = (...a) => { nostrAttempts++; return origPub(...a); };
  const kdOk = await alice.ctx.E2EE.sendEncrypted({ to: bob.pub, from: alice.pub, body: 'test-keydist' }, TOPIC + '/keydist', 'keydist');
  await alice.app.flush();
  check('bf4j a keydist never goes over Blossom (Nostr leg attempted and failed, no PUT)',
    kdOk === false && nostrAttempts > 0 && putCalls(alice).length === aPuts.length);

  // ---- (e) polling: discovery, backoff, validation, recovery -------
  const E = makeMember();
  E.ctx.client = null;   /* MQTT down from the start, so Nostr is the live transport (as in the resilience suite's bare loadApp) */
  E.ctx.nostrPool = null;   /* let nostrConnect() build the pool via SimplePool — a pre-set pool makes it return early */
  const epool = makePool();
  E.ctx.NostrTools.SimplePool = function () { return epool; };
  E.ctx.nostrConnect();
  E.app.tick(1000);
  eoseAll(epool);
  await E.app.flush();
  check('bf5a setup: live via Nostr with all seven connected',
    E.ctx.nostrLive === true && E.ctx.$('connText').textContent === 'Connected');
  dropAll(epool);
  await E.app.flush();
  E.ctx.brokerCycle = 1;
  E.ctx.currentView = 'chat';
  E.ctx.refreshStatus();
  check('bf5b armed but unproven: the header still says no connection, not Blossom',
    E.ctx.$('connText').textContent === 'Offline — messages will send when you reconnect' &&
    E.ctx.blossomFallbackLive === false);
  await drainUntil(E, () => listCalls(E).length > 0);
  const eList1 = listCalls(E)[0];
  check('bf5c the poller starts on wss-down and lists the room mailbox (BUD-02, with since)',
    !!eList1 && eList1.url.indexOf('https://blossom.primal.net/list/') === 0 && eList1.url.indexOf('?since=') !== -1);
  // Round 1: three lists (one per server), all empty.
  await answerRound(E, '[]', 0);
  await drainUntil(E, () => E.ctx.blossomFallbackLive === true);
  check('bf5d a 200 list (even empty) proves the fallback: header Connected, plain slow-network tooltip (no transport jargon)',
    E.ctx.blossomFallbackLive === true &&
    E.ctx.$('connText').textContent === 'Connected' &&
    (E.ctx.$('groupSub').title || '') === 'Connected — messages may arrive slower on this network');
  // Empty round backs off: no new poll at 15 s, one at 30 s.
  E.app.tick(15000); await E.app.flush();
  check('bf5e after an empty round the next poll waits (not at 15 s)',
    listCalls(E).length === 3);
  E.app.tick(15000); await drainUntil(E, () => listCalls(E).length > 3);
  check('bf5f after an empty round the next poll fires at 30 s',
    listCalls(E).length === 4);
  // Round 2: one valid blob (same entry on all three mirrors) → the message arrives, delay resets.
  const peerSk = generateSecretKey();
  const pollEv = nostrEv(E.ctx, 'messages', { id: 'm_bf_poll1', v: 1, type: 'text', text: 'hello over blossom poll', fromId: 'peer-bf', name: 'PollPeer', ts: E.ctx.Date.now() }, peerSk);
  const pollJson = JSON.stringify(pollEv);
  const pollSha = sha256hex(pollJson);
  const pollEntry = JSON.stringify([{ url: 'https://blossom.primal.net/' + pollSha, sha256: pollSha, size: pollJson.length, type: 'application/json', uploaded: Math.floor(E.ctx.Date.now() / 1000) }]);
  await answerRound(E, pollEntry, 3);
  await drainUntil(E, () => blobCalls(E).length > 0);
  const eBlob = blobCalls(E)[0];
  check('bf5g a listed blob is fetched by its hash',
    !!eBlob && eBlob.url === 'https://blossom.primal.net/' + pollSha);
  fetchCall(E.app, eBlob.url).respond(200, [pollJson]);
  await drainUntil(E, () => !!msgWithText(E, 'hello over blossom poll'));
  check('bf5h the polled message arrives in the chat',
    !!msgWithText(E, 'hello over blossom poll'));
  check('bf5i a blossom poll leaves the Nostr-liveness latch as it was (still true from the earlier live session)',
    E.ctx.nostrLive === true);   /* the fresh-member latch case is bf3f/bf4h */
  const since2 = Number(new URL(listCalls(E)[3].url).searchParams.get('since'));
  E.app.tick(15000); await drainUntil(E, () => listCalls(E).length > 6);
  check('bf5j after a round with a new message the poll resets to 15 s',
    listCalls(E).length === 7);
  const since3 = Number(new URL(listCalls(E)[6].url).searchParams.get('since'));
  check('bf5k the since watermark advances (no full re-pull every round)',
    since3 > since2);
  // Round 3: a blob whose bytes do not match its hash is ignored.
  const badEv = nostrEv(E.ctx, 'messages', { id: 'm_bf_bad1', v: 1, type: 'text', text: 'hash mismatch, ignore me', fromId: 'peer-bf', name: 'PollPeer', ts: E.ctx.Date.now() }, peerSk);
  const badJson = JSON.stringify(badEv);
  const badEntry = JSON.stringify([{ url: 'https://blossom.primal.net/' + 'f'.repeat(64), sha256: 'f'.repeat(64), size: badJson.length, type: 'application/json', uploaded: Math.floor(E.ctx.Date.now() / 1000) }]);
  await answerRound(E, badEntry, 6);
  await drainUntil(E, () => blobCalls(E).some((c) => c.url === 'https://blossom.primal.net/' + 'f'.repeat(64)));
  const eBadBlob = blobCalls(E).find((c) => c.url === 'https://blossom.primal.net/' + 'f'.repeat(64));
  check('bf5l a listed blob is still fetched even with a suspicious hash',
    !!eBadBlob);
  fetchCall(E.app, eBadBlob.url).respond(200, [badJson]);
  await E.app.flush(); await E.app.flush(); await E.app.flush();
  check('bf5m a blob whose bytes do not match its hash is ignored (no message)',
    !msgWithText(E, 'hash mismatch, ignore me'));
  // Round 4 (direct tick): a blob for another room is ignored.
  const wrongEv = finalizeEvent({ kind: 1, created_at: Math.floor(E.ctx.Date.now() / 1000), tags: [['g', 'gc-abcdefghij'], ['c', 'messages']], content: JSON.stringify({ id: 'm_bf_bad2', v: 1, type: 'text', text: 'wrong room, ignore me', fromId: 'peer-bf', name: 'PollPeer', ts: E.ctx.Date.now() }) }, peerSk);
  const wrongJson = JSON.stringify(wrongEv);
  const wrongSha = sha256hex(wrongJson);
  const wrongEntry = JSON.stringify([{ url: 'https://blossom.primal.net/' + wrongSha, sha256: wrongSha, size: wrongJson.length, type: 'application/json', uploaded: Math.floor(E.ctx.Date.now() / 1000) }]);
  const listsBefore4 = listCalls(E).length;
  const tickP = E.ctx.blossomPollTick();   /* do NOT await yet: the tick cannot finish until its lists are answered */
  await answerRound(E, wrongEntry, listsBefore4);
  await drainUntil(E, () => blobCalls(E).some((c) => c.url === 'https://blossom.primal.net/' + wrongSha));
  const eWrongBlob = blobCalls(E).find((c) => c.url === 'https://blossom.primal.net/' + wrongSha);
  if (eWrongBlob) fetchCall(E.app, eWrongBlob.url).respond(200, [wrongJson]);
  await E.app.flush(); await E.app.flush(); await E.app.flush();
  await tickP;
  check('bf5n a blob for another room is ignored (no message)',
    !msgWithText(E, 'wrong room, ignore me'));
  // Recovery: wss comes back → polling stops, header leaves Blossom.
  const listsBefore = listCalls(E).length;
  E.ctx.client = { connected: true };
  E.ctx.refreshStatus();
  check('bf5o on wss recovery the fallback flag clears and the header leaves Blossom',
    E.ctx.blossomFallbackLive === false && (E.ctx.$('connText').textContent || '').indexOf('Blossom') === -1 &&
    E.ctx.$('connText').textContent === 'Connected');
  E.app.tick(120000); await E.app.flush();
  check('bf5p after recovery no further mailbox polls happen',
    listCalls(E).length === listsBefore);

  // ---- (f) no regression: earlier builds intact at runtime ----------
  const F = makeMember();
  check('bf6a scoring still works (nostrRelayScore / backoff)',
    typeof F.ctx.nostrRelayScore === 'function' && ['unknown', 'down', 'healthy', 'degraded'].includes(F.ctx.nostrRelayScore('wss://nos.lol').state) &&
    typeof F.ctx.nostrPublishBackoffMs === 'function' && F.ctx.nostrPublishBackoffMs('wss://nos.lol', 0) === 5000);
  check('bf6b the honest-header probe still exists (resilience intact)',
    typeof F.ctx.probeNetBlocked === 'function' && F.ctx.NET_BLOCKED_PROBE_URL === 'https://nos.lol');
  check('bf6c the login entry points still exist (login intact)',
    typeof F.ctx.sendMessage === 'function' && typeof F.ctx.showSetupSheet === 'function' && !!F.ctx.$('setupSheetBg'));
  check('bf6d the transport-list loader still exists (relaylist intact)',
    typeof F.ctx.loadTransportList === 'function' && F.ctx.transportListLoaded === false);

  console.log('\nBLOSSOM-FALLBACK SUITE: ' + pass + ' passed, ' + fail + ' failed');
  if (failures.length) console.log('FAILURES: ' + failures.join(' | '));
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
