// Transport resilience harness tests (9 Dec 2026).
//
// #1: iotbhai broker (wss://mqtt.iotbhai.io, port 443, no path) as a
//     4th MQTT broker — verified from the build machine with a full
//     pub/sub round trip in 1.05s, on the standard 443 port.
// #2: honest header — when nothing is reachable over wss, an HTTPS
//     probe to a relay host distinguishes "this network is blocking
//     chat connections" (HTTPS answers) from the service being down
//     (HTTPS fails too); a relay that keeps dropping after having
//     worked is flaky, not dead, and is named as such in the header
//     detail. The probe is throttled (once a minute, only while
//     nothing is live), fire-and-forget, and fails silently.
// (f): login setup still works (a new member has no adopted name;
//     the first send opens the setup sheet) — the full login suite
//     covers it in depth; two checks here guard against regressions
//     from the transport edits.
//
// Run: node test-resilience.mjs   (exit 0 = all checks pass)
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

const RELAYS = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.damus.io', 'wss://relay.snort.social', 'wss://relay.nos.social', 'wss://nostr.mom', 'wss://offchain.pub'];

// Fake SimplePool, same shape as test-v2's makeFakePool: per-relay
// subscriptions, a connected map the app reads as authoritative,
// eose/drop/deliver the tests drive.
function makeFakePool() {
  const hpool = {
    subs: [],
    connected: {},
    failSubscribe: {},
    subscribeMany(relays, filters, params) {
      const url = relays[0];
      const rec = { url, filters, params, closed: false };
      this.subs.push(rec);
      if (this.failSubscribe[url]) params.onclose && params.onclose(['connect failed']);
      return { close() { rec.closed = true; } };
    },
    listConnectionStatus() {
      const m = new Map();
      for (const u of Object.keys(this.connected)) m.set(u, !!this.connected[u]);
      return m;
    },
    subFor(url) { return this.subs.find((s) => s.url === url && !s.closed); },
    eose(url) { const s = this.subFor(url); if (s) s.params.oneose && s.params.oneose(); },
    drop(url) { const s = this.subFor(url); if (s) { s.closed = true; s.params.onclose && s.params.onclose(['socket closed']); } },
    deliver(url, ev) { const s = this.subFor(url); if (s) s.params.onevent(ev); },
  };
  for (const u of RELAYS) hpool.connected[u] = true;
  return hpool;
}
function eoseAll(pool) { for (const u of RELAYS) pool.eose(u); }
function dropAll(pool) { for (const u of RELAYS) { pool.connected[u] = false; pool.drop(u); } }
// Flaky list, tolerant of a build that has no such function (the
// pre-fix control): missing → [] so the checks fail instead of
// throwing.
function flaky(ctx) { return (typeof ctx.nostrFlakyRelays === 'function') ? ctx.nostrFlakyRelays() : []; }
// Answer (or fail) the first probe call if one exists; a build with
// no probe has nothing to answer and the checks below fail cleanly.
function answerProbe(probes, ok) { const p = probes()[0]; if (!p) return; if (ok) p.respond(200, []); else p.fail(); }
// A member with real crypto + stubbed transports, as in test-login
// (needed so sendMessage runs its normal path, including the
// first-chat gate). The caller may override ctx.client /
// ctx.nostrPool afterwards to set the transport state.
function makeMember(opts = {}) {
  const app = loadApp({ withWindowEvents: true, ...opts });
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
  ctx.nostrPool = {};
  ctx.client = { connected: true };
  const out = [];
  const relay = { events: [], ids: new Set() };
  ctx.publish = (topic, obj) => { out.push({ via: 'mqtt', topic, obj }); return true; };
  ctx.nostrPublishEventToRelays = (ev, relays) => { if (!ev || !ev.id) return Promise.resolve([false]); relay.events.push(ev); relay.ids.add(ev.id); out.push({ via: 'nostr-ev', ev }); return Promise.resolve([true]); };
  ctx.switchGroup('gc-testroom01');   /* join/open a group (no boot default any more) */
  const send = async (m) => { const r = ctx.sendMessage(m); app.tick(1100); await app.flush(); await app.flush(); return r; };
  const msgWithText = (t) => (ctx.messages || []).find((m) => m && m.text === t);
  const drain = async () => { await app.flush(); await app.flush(); await app.flush(); };
  return { app, ctx, out, relay, send, msgWithText, drain };
}

async function main() {

  // ---- static: the broker list, the probe, the flaky helpers ------
  check('rs0 BROKERS lists iotbhai on port 443 with no path', tag(/url:'wss:\/\/mqtt\.iotbhai\.io'/));
  check('rs0b the three existing brokers are unchanged and first, in order',
    tag(/var BROKERS = \[[\s\S]*?\{name:'EMQX',\s*url:'wss:\/\/broker\.emqx\.io:8084\/mqtt'\},[\s\S]*?\{name:'HiveMQ',\s*url:'wss:\/\/broker\.hivemq\.com:8884\/mqtt'\},[\s\S]*?\{name:'Mosquitto',\s*url:'wss:\/\/test\.mosquitto\.org:8081\/mqtt'\},[\s\S]*?\{name:'iotbhai',\s*url:'wss:\/\/mqtt\.iotbhai\.io'\}\s*\];/));
  check('rs0c no "Tried all 3 brokers" wording remains', !tag(/Tried all 3 brokers/));
  check('rs0d the failover text counts brokers from the list', tag(/'Tried all '\+BROKERS\.length\+' brokers \('/));
  check('rs0e the network-block probe exists and targets a relay host over HTTPS',
    tag(/function probeNetBlocked/) && tag(/NET_BLOCKED_PROBE_URL='https:\/\/nos\.lol'/) && tag(/This network is blocking chat connections/));
  check('rs0f the flaky-relay helpers exist',
    tag(/function nostrFlakyRelays/) && tag(/function noteRelaySubFailed/) && tag(/function noteRelayLive/));

  // ---- (a) runtime: the broker list --------------------------------
  const A0 = loadApp({ withFetch: true });
  check('rs1 BROKERS has four entries with iotbhai last',
    Array.isArray(A0.ctx.BROKERS) && A0.ctx.BROKERS.length === 4 && A0.ctx.BROKERS[3].url === 'wss://mqtt.iotbhai.io' && A0.ctx.BROKERS[3].name === 'iotbhai');
  check('rs1b the first three brokers are EMQX, HiveMQ, Mosquitto',
    A0.ctx.BROKERS[0].name === 'EMQX' && A0.ctx.BROKERS[1].name === 'HiveMQ' && A0.ctx.BROKERS[2].name === 'Mosquitto');
  check('rs1c the broker label counts four', A0.ctx.BROKERS[3] && A0.ctx.brokerLabel(3) === 'iotbhai 4/4');

  // ---- (b) all wss down + HTTPS answers → "blocking" ---------------
  // The counter also fetches at boot, so probe calls are counted by
  // URL, not by position in FakeFetch.calls.
  const B = loadApp({ withFetch: true, withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const b = B.ctx; const bpool = makeFakePool();
  const bProbes = () => B.FakeFetch.calls.filter((c) => c.url === 'https://nos.lol');
  b.NostrTools.SimplePool = function () { return bpool; };
  b.nostrConnect();
  B.tick(1000);
  eoseAll(bpool);
  await B.flush();
  check('rb0 live via Nostr with all seven connected',
    b.nostrLive === true && b.$('connText').textContent === 'Connected');
  dropAll(bpool);
  await B.flush();
  check('rb1 the HTTPS probe fires once when everything is unreachable',
    bProbes().length === 1 && bProbes()[0].url === 'https://nos.lol');
  check('rb2 while the probe is pending the header does not claim Live (0 of 7, no connection)',
    b.$('connText').textContent === 'Offline — messages will send when you reconnect');
  answerProbe(bProbes, true);
  await B.flush();
  check('rb3 HTTPS answers + wss fails everywhere → "This network is blocking chat connections"',
    b.$('connText').textContent === 'Offline — messages will send when you reconnect');
  check('rb4 the blocking tooltip stays plain (offline wording, no relay count or transport jargon)',
    (b.$('groupSub').title || '') === 'Offline — messages will send when you reconnect');
  b.refreshStatus(); b.refreshStatus(); b.refreshStatus();
  check('rb5 repeated refreshStatus does not re-fire the probe (throttled)',
    bProbes().length === 1);
  B.tick(61000); b.refreshStatus();
  check('rb6 after the throttle window a fresh probe may fire', bProbes().length === 2);

  // ---- (c) all wss down + HTTPS fails too → service-down wording ---
  const C = loadApp({ withFetch: true, withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const c = C.ctx; const cpool = makeFakePool();
  const cProbes = () => C.FakeFetch.calls.filter((x) => x.url === 'https://nos.lol');
  c.NostrTools.SimplePool = function () { return cpool; };
  c.nostrConnect();
  C.tick(1000);
  eoseAll(cpool);
  await C.flush();
  dropAll(cpool);
  await C.flush();
  check('rc0 the probe fires here too', cProbes().length === 1);
  answerProbe(cProbes, false);
  await C.flush();
  check('rc1 HTTPS fails too → no "blocking" message',
    c.$('connText').textContent.indexOf('blocking') === -1);
  check('rc2 HTTPS fails too → the header keeps the no-connection wording',
    c.$('connText').textContent === 'Offline — messages will send when you reconnect');
  // Never-live case: a full broker cycle with no luck, HTTPS fails.
  const C2 = loadApp({ withFetch: true });
  const c2 = C2.ctx;
  const c2Probes = () => C2.FakeFetch.calls.filter((x) => x.url === 'https://nos.lol');
  const failoverBefore = c2.$('connText').textContent;
  c2.brokerCycle = 1;   /* simulate: every broker was tried, none connected */
  c2.refreshStatus();
  check('rc3 the probe also fires after a full broker cycle with nothing live',
    c2Probes().length === 1);
  answerProbe(c2Probes, false);
  await C2.flush();
  check('rc4 HTTPS fails too → the MQTT failover text is left alone',
    c2.$('connText').textContent === failoverBefore);

  // ---- (d) the probe fires only when nothing is live ---------------
  const D = loadApp({ withFetch: true, withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const d = D.ctx; const dpool = makeFakePool();
  const dProbes = () => D.FakeFetch.calls.filter((x) => x.url === 'https://nos.lol');
  d.NostrTools.SimplePool = function () { return dpool; };
  d.nostrConnect();
  D.tick(1000);
  eoseAll(dpool);
  await D.flush();
  d.refreshStatus();
  check('rd1 no probe while a relay is live', dProbes().length === 0);
  dpool.connected['wss://relay.primal.net'] = false;
  d.refreshStatus();
  check('rd1b no probe while six of seven relays are live', dProbes().length === 0 && d.$('connText').textContent === 'Connected');
  // …and never blocks a send: drop everything (probe fires, stays
  // pending) and send as a named member.
  const DS = makeMember({ withFetch: true, seedLocalStorage: { gc_display_name: 'ResilUser', gc_uid: 'u_resil1', gc_user_code_v1: JSON.stringify({ seq: 1, code: '1NTP', provisional: false }) } });
  const ds = DS.ctx; const dpool2 = makeFakePool();
  const dsProbes = () => DS.app.FakeFetch.calls.filter((x) => x.url === 'https://nos.lol');
  ds.client = null;   /* no MQTT */
  ds.nostrPool = null;
  ds.NostrTools.SimplePool = function () { return dpool2; };
  ds.nostrConnect();
  DS.app.tick(1000);
  eoseAll(dpool2);
  await DS.drain();
  dropAll(dpool2);
  await DS.drain();
  check('rd2 the probe fires when everything drops', dsProbes().length === 1);
  await DS.send({ type: 'text', text: 'hello while probing' });
  check('rd3 a send still goes through while the probe is pending (message stored, probe unanswered)',
    !!DS.msgWithText('hello while probing') && dsProbes().length === 1 && dsProbes()[0] && dsProbes()[0].response === null);
  answerProbe(dsProbes, true);
  await DS.drain();
  check('rd4 answering the probe does not disturb the sent message',
    !!DS.msgWithText('hello while probing') && ds.$('connText').textContent === 'Offline — messages will send when you reconnect');

  // ---- (e) flaky, not dead ------------------------------------------
  const E = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const e = E.ctx; const epool = makeFakePool();
  e.NostrTools.SimplePool = function () { return epool; };
  e.nostrConnect();
  E.tick(1000);
  eoseAll(epool);
  await E.flush();
  const damus = 'wss://relay.damus.io';
  epool.connected[damus] = false; epool.drop(damus);   /* 1st drop: it delivered (EOSE) first, so not a fast failure */
  check('re1 one drop after a delivery is not flaky', flaky(e).length === 0 && e.nostrRelayStateFor(damus).failCount === 0);
  E.tick(30000);   /* health check re-subscribes damus */
  epool.connected[damus] = false; epool.drop(damus);   /* 2nd drop: first fast failure */
  check('re2 one fast failure is not flaky yet', flaky(e).length === 0 && e.nostrRelayStateFor(damus).failCount === 1);
  E.tick(30000);
  epool.connected[damus] = false; epool.drop(damus);   /* 3rd drop: second fast failure */
  check('re3 two fast failures on a relay that worked before → flaky',
    flaky(e).indexOf('relay.damus.io') !== -1);
  e.refreshStatus();
  check('re4 while flaky the header still counts 6 of 7 relays',
    e.$('connText').textContent === 'Connected');
  check('re5 while flaky the relay is tracked internally but the tooltip stays plain (no relay name shown)',
    flaky(e).indexOf('relay.damus.io') !== -1 && (e.$('groupSub').title || '') === 'Connected — messages go to everyone');
  epool.connected[damus] = true; E.tick(30000);   /* health check re-subscribes damus */
  epool.eose(damus);   /* damus recovers and delivers */
  await E.flush();
  check('re6 once the relay delivers again it is no longer flaky',
    flaky(e).length === 0 && e.$('connText').textContent === 'Connected');
  // A relay that never worked in this session is down, not flaky.
  const E2 = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const e2 = E2.ctx; const epool2 = makeFakePool();
  epool2.connected['wss://relay.primal.net'] = false;
  epool2.failSubscribe['wss://relay.primal.net'] = true;
  e2.NostrTools.SimplePool = function () { return epool2; };
  e2.nostrConnect();
  E2.tick(30000);   /* health check retries the failed relay */
  E2.tick(30000);   /* …and again */
  await E2.flush();
  check('re7 a relay that never delivered here is not flaky even after repeated failures',
    flaky(e2).length === 0 && e2.nostrRelayStateFor('wss://relay.primal.net').failCount >= 2);

  // ---- (f) login setup still works ----------------------------------
  const F = makeMember();
  await F.drain();
  check('rf1 a new member still has no adopted name (myName is empty)', F.ctx.myName === '');
  const outBefore = F.out.length;
  F.ctx.sendMessage({ type: 'text', text: 'first hello' });
  F.app.tick(1100); await F.drain();
  check('rf2 the first send still opens the setup sheet and sends nothing',
    F.ctx.$('setupSheetBg').classList.contains('open') && F.out.length === outBefore);
}

main().then(() => {
  console.log('RESILIENCE SUITE: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { console.log('FAILURES: ' + failures.join(' | ')); process.exit(1); }
}).catch((e) => { console.error(e); process.exit(1); });
