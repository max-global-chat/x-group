// E2EE harness tests — Signal Protocol Sender Keys through the real app.
// Two (sometimes three) app instances share one self-built signal-wasm
// module (the vendored repo-root files) and real nostr-tools; their
// transports are stubbed per instance and delivery is simulated by
// calling the receiving instance's own ingress functions /
// handleNostrEvent, exactly as the MQTT callback and the Nostr
// subscription would.
//
// Run: node test-e2ee.mjs   (exit 0 = all checks pass)
import { loadApp } from './harness.mjs';
import { readFileSync } from 'node:fs';
import { initSync } from '../signal_wasm.js';
import * as Sig from '../signal_wasm.js';
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from '../tools/e2ee-prototype/node_modules/nostr-tools/lib/esm/index.js';
import { webcrypto } from 'node:crypto';

initSync({ module: readFileSync(new URL('../signal_wasm_bg.wasm', import.meta.url)) });

/* No default group (phase 1): boot lands on Home with no room
   bound, so members explicitly join/open this real shared group —
   the room every check below was written against when it was the
   boot default. Assertions are unchanged. */
const TOPIC = 'gc-testroom01';
let pass = 0, fail = 0; const failures = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS: ' + name); }
  else { fail++; failures.push(name); console.log('FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}
const b64 = (u8) => Buffer.from(u8).toString('base64');
function bubble(ctx, id) { return ctx.$('messages').querySelector('.msg[data-mid="' + id + '"]'); }

// One member: an app instance with real crypto, a Nostr key, and
// stubbed transports that record everything it publishes.
/* First-chat setup (9 Dec 2026): a fresh member has no name and
   cannot send until they pick one — so the harness seeds a name
   here, making every test member an "existing member". The setup
   sheet itself is covered by test-login. */
let memberN = 0;
function makeMember(opts = {}) {
  memberN++;
  const seeds = { ...(opts.seedLocalStorage || {}) };
  if (!seeds.gc_display_name) seeds.gc_display_name = 'E2EUser-' + memberN;
  const app = loadApp({ withWindowEvents: true, ...opts, seedLocalStorage: seeds });
  const ctx = app.ctx;
  ctx.crypto.subtle = webcrypto.subtle;   // the harness fake has digest only; AES-GCM needs the real one
  ctx.E2EE_WASM = Sig;
  // Real nostr-tools, realm-bridged: the app runs in a vm context whose
  // Object differs from Node's, and nostr-tools validates events with
  // `obj instanceof Object`. A JSON round-trip re-homes the event into
  // this realm before nostr-tools touches it (production is single-realm,
  // so this is a harness-only bridge, not an app workaround).
  const realm = (ev) => JSON.parse(JSON.stringify(ev));
  ctx.NostrTools = {
    generateSecretKey, getPublicKey,
    finalizeEvent: (ev, sk) => finalizeEvent(realm(ev), sk),
    verifyEvent: (ev) => verifyEvent(realm(ev)),
  };
  const sk = generateSecretKey();
  ctx.nostrSk = sk;
  // The harness has no MQTT broker: stub a connected client so the
  // plaintext (v1) send path can publish. The E2EE path publishes
  // directly and does not need it.
  ctx.client = { connected: true };
  const out = [];
  ctx.publish = (topic, obj) => { out.push({ via: 'mqtt', topic, obj }); return true; };
  ctx.nostrPublish = (chan, obj) => { out.push({ via: 'nostr', chan, obj }); return Promise.resolve(true); };
  ctx.nostrPublishEventToRelays = (ev, relays) => { out.push({ via: 'nostr-ev', ev }); return Promise.resolve([true]); };
  ctx.switchGroup(TOPIC);   /* join/open the shared group (no boot default any more) */
  return { app, ctx, out, sk, pub: getPublicKey(sk) };
}
async function bootMember(m) {
  const ok = await m.ctx.E2EE.boot();
  await m.app.flush();
  return ok;
}
// Take (and remove) only the items matching `topic`; the rest stay queued.
function takeOut(m, topic) {
  const got = [], kept = [];
  for (const it of m.out.splice(0)) { if (!topic || it.topic === topic) got.push(it); else kept.push(it); }
  m.out.push(...kept);
  return got;
}
function nostrEv(ctx, chan, obj, sk) {
  return finalizeEvent({ kind: 1, created_at: Math.floor(ctx.Date.now() / 1000), tags: [['g', TOPIC], ['c', chan]], content: JSON.stringify(obj) }, sk);
}

const alice = makeMember();
const bob = makeMember();
const carol = makeMember();

// --- 1. Boot ------------------------------------------------------------
check('e1a Alice boots with real WASM + Nostr key', (await bootMember(alice)) === true && alice.ctx.E2EE.isBooted());
check('e1b Alice identity is bound to her Nostr pubkey', alice.ctx.E2EE.myPubHex() === alice.pub);
check('e1c Alice has a fresh distribution id after boot', typeof alice.ctx.E2EE._debug.distId() === 'string' && alice.ctx.E2EE._debug.distId().length > 0);
check('e1d Bob boots too', (await bootMember(bob)) === true);
check('e1e Carol boots too', (await bootMember(carol)) === true);

// --- 2. Key bundles ------------------------------------------------------
const aliceBundleEv = takeOut(alice, TOPIC + '/keybundle')[0];
check('e2a Alice published a signed key-bundle event (MQTT)', !!aliceBundleEv && verifyEvent(aliceBundleEv.obj) === true);
check('e2b bundle binds the Signal identity to the Nostr pubkey',
  aliceBundleEv && JSON.parse(aliceBundleEv.obj.content).nostrPub === alice.pub &&
  JSON.parse(aliceBundleEv.obj.content).preKeys.length === 0 &&
  !!JSON.parse(aliceBundleEv.obj.content).signedPreKey && !!JSON.parse(aliceBundleEv.obj.content).kyberPreKey);
const bobBundleEv = takeOut(bob, TOPIC + '/keybundle')[0];
check('e2c Bob published a signed key-bundle event too', !!bobBundleEv && verifyEvent(bobBundleEv.obj) === true);

// Tampered bundle: same event, swapped identity key — must fail verification.
const tampered = JSON.parse(JSON.stringify(aliceBundleEv.obj));
const tc = JSON.parse(tampered.content);
tc.identityKey = b64(new Uint8Array(33).fill(9));
tampered.content = JSON.stringify(tc);
check('e2d tampered bundle fails Nostr signature verification', verifyEvent(tampered) === false);

// --- 3. Bundle exchange + safety numbers ----------------------------------
await bob.ctx.E2EE.ingressKeyBundle(aliceBundleEv.obj, 'mqtt');
await alice.ctx.E2EE.ingressKeyBundle(bobBundleEv.obj, 'mqtt');
await alice.app.flush(); await bob.app.flush();
check('e3a Bob holds Alice’s verified bundle', !!bob.ctx.E2EE.bundles()[alice.pub]);
check('e3b Alice holds Bob’s verified bundle', !!alice.ctx.E2EE.bundles()[bob.pub]);
const snAB = alice.ctx.E2EE.safetyNumber(bob.pub);
const snAB2 = alice.ctx.E2EE.safetyNumber(bob.pub);
check('e3c safety number is a 60-digit string, stable across recompute',
  /^\d{60}$/.test(snAB || '') && snAB === snAB2, snAB);
const carolBundleEv = takeOut(carol, TOPIC + '/keybundle')[0];
await alice.ctx.E2EE.ingressKeyBundle(carolBundleEv.obj, 'mqtt');
const snAC = alice.ctx.E2EE.safetyNumber(carol.pub);
check('e3d safety number differs per contact', !!snAC && snAC !== snAB);
check('e3e short Nostr fingerprint is shown for a member',
  typeof alice.ctx.E2EE.fingerprint(bob.pub) === 'string' && alice.ctx.E2EE.fingerprint(bob.pub).length > 10);

// --- 4. Encrypted send: envelope shape + no plaintext on the wire --------
alice.ctx.e2eeOn = true; bob.ctx.e2eeOn = true;
alice.ctx.sendMessage({ type: 'text', text: 'hello encrypted, this is secret' });
alice.app.tick(10); await alice.app.flush();
const msgOut = takeOut(alice, TOPIC + '/messages');
const env = msgOut.length ? msgOut[msgOut.length - 1].obj : null;
check('e4a Alice published a v2 envelope (not plaintext)',
  !!env && env.v === 2 && env.enc === 1 && env.from === alice.pub &&
  typeof env.dist === 'string' && typeof env.skm === 'string' && env.skm.length > 10, JSON.stringify(env || null).slice(0, 120));
check('e4b the plaintext never appears on the wire',
  !!env && !JSON.stringify(alice.out).includes('hello encrypted') && !JSON.stringify(msgOut).includes('hello encrypted'));
check('e4c Alice’s local echo shows the lock (marked encrypted)',
  alice.ctx.messages.some((m) => m.text === 'hello encrypted, this is secret' && m._e2ee === true));
const keydists = takeOut(alice, TOPIC + '/keydist');
check('e4d Alice distributed her sender key to Bob before sending',
  keydists.some((k) => k.obj && k.obj.to === bob.pub && k.obj.from === alice.pub && typeof k.obj.body === 'string'));

// --- 5. Decrypt on receipt (MQTT path) -------------------------------------
for (const k of keydists) await bob.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
await bob.ctx.E2EE.ingressEnvelope(env, 'mqtt');
await bob.app.flush();
const bobMsg = bob.ctx.messages.find((m) => m.text === 'hello encrypted, this is secret');
check('e5a Bob decrypted Alice’s message (MQTT ingress)', !!bobMsg && bobMsg._e2ee === true && bobMsg.fromId === alice.ctx.myId);
check('e5b Bob’s copy carries Alice’s display name', !!bobMsg && bobMsg.name === alice.ctx.myName);

// --- 6. Nostr path + duplicate tolerance -----------------------------------
alice.ctx.sendMessage({ type: 'text', text: 'second secret, via Nostr' });
alice.app.tick(1100); await alice.app.flush();   // pumpSendQueue enforces a 1000ms gap between publishes
const env2 = takeOut(alice, TOPIC + '/messages').pop().obj;
takeOut(alice, TOPIC + '/keydist'); // Bob already has Alice's current key
const beforeCount = bob.ctx.messages.length;
await bob.ctx.handleNostrEvent(nostrEv(bob.ctx, 'messages', env2, alice.sk));
await bob.app.flush();
check('e6a Bob decrypted the Nostr-delivered envelope',
  bob.ctx.messages.some((m) => m.text === 'second secret, via Nostr' && m._e2ee === true));
const afterCount = bob.ctx.messages.length;
// Same envelope again (both transports deliver it) — benign duplicate, no second bubble.
await bob.ctx.handleNostrEvent(nostrEv(bob.ctx, 'messages', env2, alice.sk));
await bob.app.flush();
check('e6b duplicate delivery of the same envelope adds no second bubble',
  bob.ctx.messages.length === afterCount && bob.ctx.messages.length === beforeCount + 1);

// --- 7. Migration: v1 plaintext still readable ----------------------------
const oldMsg = { v: 1, type: 'text', text: 'old hello from before encryption', id: 'm_old1', fromId: 'old-device', name: 'Old', ts: bob.ctx.Date.now() };
await bob.ctx.handleNostrEvent(nostrEv(bob.ctx, 'messages', oldMsg, alice.sk));
await bob.app.flush();
const oldGot = bob.ctx.messages.find((m) => m.id === 'm_old1');
check('e7a v1 plaintext message still renders (migration)', !!oldGot && oldGot.text === 'old hello from before encryption' && !oldGot._e2ee);
const dave = makeMember();
dave.ctx.e2eeOn = false;   // an old client (or a room before the flag flips) sends plaintext
dave.ctx.sendMessage({ type: 'text', text: 'plaintext from an old client' });
dave.app.tick(10); await dave.app.flush();
const plainOut = takeOut(dave, TOPIC + '/messages').pop();
check('e7b with the flag off, a send is still plain v1 (no silent breakage)',
  !!plainOut && plainOut.obj && plainOut.obj.v === 1 && plainOut.obj.text === 'plaintext from an old client');

// --- 8. Undecryptable: a stranger's envelope, keys never arrive ------------
// Bob holds Carol's bundle (so he can open her key distribution when it
// does arrive), but NOT her sender key — that is the piece that is missing.
await bob.ctx.E2EE.ingressKeyBundle(carolBundleEv.obj, 'mqtt');
await bob.app.flush();
carol.ctx.e2eeOn = true;
const carolEnv = await carol.ctx.E2EE.encryptObject({ v: 1, type: 'text', text: 'carol secret nobody should read', id: 'm_carol1', fromId: carol.ctx.myId, name: carol.ctx.myName, ts: carol.ctx.Date.now() });
check('e8a Carol’s envelope is valid ciphertext', !!carolEnv && carolEnv.v === 2 && carolEnv.from === carol.pub);
await bob.ctx.E2EE.ingressEnvelope(carolEnv, 'mqtt');
await bob.app.flush();
check('e8b no undecryptable bubble yet — the retry queue is still waiting',
  !bob.ctx.messages.some((m) => m.id === 'm_carol1'));
bob.app.tick(15000); await bob.app.flush();
bob.app.tick(15000); await bob.app.flush();
bob.app.tick(15000); await bob.app.flush();
bob.app.tick(15000); await bob.app.flush();
const stub = bob.ctx.messages.find((m) => m.id === 'm_carol1');
check('e8c after the 60s retry window, an honest undecryptable bubble appears',
  !!stub && stub._undecryptable === true && stub._e2ee === true && !stub.text);
bob.ctx.renderAll();
const stubBubble = bubble(bob.ctx, 'm_carol1');
check('e8d the bubble says it could not be opened and offers a retry',
  !!stubBubble && stubBubble.innerHTML.includes('sent before this device had the key') && stubBubble.innerHTML.includes('data-retry-enc'));
check('e8e tap-to-retry re-queues the envelope (keys may have arrived since)',
  bob.ctx.E2EE.retryFailed('m_carol1') === true);
// Bob's bundle finally reaches Carol, so her next send distributes her
// (unchanged) sender key to him — the retry then succeeds and the stub
// is replaced by the real message, not duplicated.
await carol.ctx.E2EE.ingressKeyBundle(bobBundleEv.obj, 'mqtt');
await carol.app.flush();
carol.ctx.sendMessage({ type: 'text', text: 'carol again' });
carol.app.tick(10); await carol.app.flush();
const carolKd = takeOut(carol, TOPIC + '/keydist');
for (const k of carolKd) await bob.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
await bob.app.flush();
bob.app.tick(15000); await bob.app.flush();
const stubAfter = bob.ctx.messages.filter((m) => m.id === 'm_carol1');
check('e8f a later key arrival lets the retry succeed — the stub is replaced by the real message',
  stubAfter.length === 1 && stubAfter[0].text === 'carol secret nobody should read' && !stubAfter[0]._undecryptable);

// --- 9. Group info: room state + safety numbers ------------------------------
alice.ctx.renderE2EESection();
const e2eeHtml = alice.ctx.$('e2eeSection').innerHTML || '';
check('e9a Group info shows the encrypted room state',
  e2eeHtml.includes('end-to-end encrypted'));
/* Dec 2026 redesign: Group info no longer lists per-member safety
   numbers (Copy/Confirm live in a 1-to-1 chat's info instead). */
check('e9b Group info shows NO per-member safety number any more (no digits, no Copy button)',
  !/\d{5} \d{5}/.test(e2eeHtml) && !e2eeHtml.includes('Copy number') && !e2eeHtml.includes('Confirmed'));
check('e9c the 1-to-1 chat info still shows the safety number (compare it with the other person)',
  (() => {
    const back = alice.ctx.currentGroupId;
    alice.ctx.switchDM(bob.pub);
    alice.ctx.openDmInfo();
    const dmHtml = alice.ctx.$('dmE2eeSection').innerHTML || '';
    const ok = dmHtml.includes('Safety number') && /\d{60}/.test(dmHtml);
    alice.ctx.switchGroup(back);   /* restore the group room for the checks below */
    alice.ctx.showChatView();
    return ok;
  })());

// --- 10. Side channels are encrypted too --------------------------------------
const targetMsg = bob.ctx.messages.find((m) => m.text === 'hello encrypted, this is secret');
alice.ctx.publishReaction({ id: 'r_e2e1', targetId: targetMsg.id, emoji: '❤️', byId: alice.ctx.myId, byName: alice.ctx.myName, ts: alice.ctx.Date.now() });
await alice.app.flush();
const reactOut = takeOut(alice, TOPIC + '/reactions');
check('e10a a reaction goes out as a v2 envelope, not plaintext',
  reactOut.length > 0 && reactOut[reactOut.length - 1].obj.v === 2 && reactOut[reactOut.length - 1].obj.enc === 1 &&
  !JSON.stringify(reactOut).includes('❤️'));
for (const r of reactOut) await bob.ctx.E2EE.ingressSide(r.obj, 'react', bob.ctx.applyReaction, 'mqtt');
await bob.app.flush();
const rxnMap = bob.ctx.reactions[targetMsg.id] || {};
check('e10b Bob applied the encrypted reaction', rxnMap[alice.ctx.myId] && rxnMap[alice.ctx.myId].emoji === '❤️');

// --- 11. Rotation on join ----------------------------------------------------
const distBeforeJoin = alice.ctx.E2EE._debug.distId();
const eve = makeMember();
await bootMember(eve);
const eveBundleEv = takeOut(eve, TOPIC + '/keybundle')[0];
await alice.ctx.E2EE.ingressKeyBundle(eveBundleEv.obj, 'mqtt');
await alice.app.flush();
check('e11a a new bundle does not rotate instantly (5s debounce)', alice.ctx.E2EE._debug.distId() === distBeforeJoin);
alice.app.tick(6000); await alice.app.flush();
check('e11b joining rotates Alice’s sender key', alice.ctx.E2EE._debug.distId() !== distBeforeJoin);
const joinKd = takeOut(alice, TOPIC + '/keydist');
check('e11c the fresh key is distributed to the newcomer (and everyone else)',
  joinKd.some((k) => k.obj && k.obj.to === eve.pub));

// --- 12. Rotation on boot + persistence -------------------------------------
// Copy Alice's whole durable E2EE store (identity, prekeys, sessions,
// sender keys, indexes) into a fresh app — the "reload".
const aliceLs = {};
for (const k of ['identity', 'regId', 'signedPrekey', 'kyberPrekey', 'sessions', 'senderkeys', 'distId', 'trusted']) {
  const v = alice.app.ls('gc_e2ee_v1_' + k);
  if (v !== undefined) aliceLs['gc_e2ee_v1_' + k] = v;
}
for (const pub of JSON.parse(aliceLs['gc_e2ee_v1_sessions'] || '[]')) {
  const v = alice.app.ls('gc_e2ee_v1_session:' + pub);
  if (v !== undefined) aliceLs['gc_e2ee_v1_session:' + pub] = v;
}
for (const k of JSON.parse(aliceLs['gc_e2ee_v1_senderkeys'] || '[]')) {
  const v = alice.app.ls('gc_e2ee_v1_senderkey:' + k);
  if (v !== undefined) aliceLs['gc_e2ee_v1_senderkey:' + k] = v;
}
const aliceReload = loadApp({ withWindowEvents: true, seedLocalStorage: aliceLs });
const rctx = aliceReload.ctx;
rctx.crypto.subtle = webcrypto.subtle;
rctx.E2EE_WASM = Sig;
rctx.NostrTools = {
  generateSecretKey, getPublicKey,
  finalizeEvent: (ev, sk) => finalizeEvent(JSON.parse(JSON.stringify(ev)), sk),
  verifyEvent: (ev) => verifyEvent(JSON.parse(JSON.stringify(ev))),
};
rctx.nostrSk = alice.sk;   // same Nostr key => same Signal identity
rctx.publish = (topic, obj) => true;
rctx.nostrPublish = (chan, obj) => Promise.resolve(true);
rctx.nostrPublishEventToRelays = (ev, relays) => Promise.resolve([true]);
rctx.switchGroup(TOPIC);   /* the reload re-opens the shared group (boot itself lands on Home) */
rctx.e2eeOn = true;
const okReload = await rctx.E2EE.boot();
await aliceReload.flush();
check('e12a reloaded identity boots from the persisted store', okReload === true && rctx.E2EE.myPubHex() === alice.pub);
check('e12b a reload never reuses the old distribution id (rotate on boot)',
  rctx.E2EE._debug.distId() !== alice.ctx.E2EE._debug.distId());
// The reloaded client encrypts (identity + keys survived the reload).
const envR = await rctx.E2EE.encryptObject({ v: 1, type: 'text', text: 'hello again after reload', id: 'm_reload1', fromId: rctx.myId, name: rctx.myName, ts: rctx.Date.now() });
check('e12c reloaded identity encrypts (identity + keys survived)',
  !!envR && envR.v === 2 && envR.from === alice.pub);
// And it still decrypts: Bob speaks to the reloaded Alice, whose
// rehydrated session must open his pairwise message.
bob.ctx.sendMessage({ type: 'text', text: 'bob to reloaded alice' });
bob.app.tick(10); await bob.app.flush();
const bEnv = takeOut(bob, TOPIC + '/messages').pop().obj;
const bKd = takeOut(bob, TOPIC + '/keydist');
// The reloaded client needs Bob's bundle before his key distribution
// can be opened (mirrors the relay backfill after a real reload).
await rctx.E2EE.ingressKeyBundle(bobBundleEv.obj, 'mqtt');
await aliceReload.flush();
for (const k of bKd) await rctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
await rctx.E2EE.ingressEnvelope(bEnv, 'mqtt');
await aliceReload.flush();
check('e12d reloaded identity decrypts Bob’s message (sessions persisted)',
  rctx.messages.some((m) => m.text === 'bob to reloaded alice' && m._e2ee === true));

// --- 13. Media keys (AES-256-GCM) --------------------------------------------
const mediaPlain = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const mediaEnc = await alice.ctx.E2EE.encryptMedia(mediaPlain);
check('e13a encryptMedia returns key/iv/tag/hash + ciphertext',
  !!mediaEnc && mediaEnc.key.length === 32 && mediaEnc.iv.length === 12 &&
  mediaEnc.tag.length === 16 && mediaEnc.bytes.length === mediaPlain.length + 16 &&
  typeof mediaEnc.hash === 'string' && mediaEnc.hash.length === 64);
const mediaDec = await alice.ctx.E2EE.decryptMedia(mediaEnc.bytes, b64(mediaEnc.key), b64(mediaEnc.iv));
check('e13b decryptMedia round-trips the bytes',
  mediaDec.length === mediaPlain.length && mediaDec.every((b, i) => b === mediaPlain[i]));
const hostedBlob = new Blob([mediaEnc.bytes], { type: 'video/mp4' });
const plainBlob = await alice.ctx.E2EE.decryptHostedBlob(
  { mediaKey: b64(mediaEnc.key), mediaIv: b64(mediaEnc.iv), mediaHash: mediaEnc.hash, fileType: 'video/mp4' }, hostedBlob);
const plainBytes = new Uint8Array(await plainBlob.arrayBuffer());
check('e13c decryptHostedBlob verifies the hash and returns the playable bytes',
  plainBytes.length === mediaPlain.length && plainBytes.every((b, i) => b === mediaPlain[i]));
let hashMismatch = false;
try {
  await alice.ctx.E2EE.decryptHostedBlob(
    { mediaKey: b64(mediaEnc.key), mediaIv: b64(mediaEnc.iv), mediaHash: '00'.repeat(32), fileType: 'video/mp4' }, hostedBlob);
} catch (e) { hashMismatch = true; }
check('e13d a hash mismatch refuses to decrypt (tampered hosted file)', hashMismatch === true);

// --- 14. Chunked file transfer, encrypted -------------------------------------
const chunkFile = { name: 'clip.mp4', size: 100, type: 'video/mp4', arrayBuffer: async () => { const b = new ArrayBuffer(100); new Uint8Array(b).fill(66); return b; } };
alice.ctx.e2eeOn = true;
alice.ctx.offerFile(chunkFile, '');
await alice.app.flush();
const offerMsg = alice.ctx.messages.find((m) => m.type === 'file-offer' && m.fileName === 'clip.mp4');
check('e14a an encrypted offer carries a per-file key (inside the encrypted message)',
  !!offerMsg && typeof offerMsg.fileKey === 'string' && offerMsg.fileKey.length > 20);
const chunkOut = [];
alice.ctx.nostrPublish = (chan, obj) => { if (chan === 'chunk') chunkOut.push(obj); return Promise.resolve(true); };
const chunkP = alice.ctx.sendFileChunks('bob', offerMsg.fileId, chunkFile);
await alice.app.flush();   // let the async send reach its 60ms batch-gap timer first
alice.app.tick(200);
await chunkP; await alice.app.flush();
check('e14b chunks are published encrypted (IV present, ciphertext not the plaintext)',
  chunkOut.length > 0 && chunkOut.every((c) => typeof c.iv === 'string' && typeof c.data === 'string' &&
    Buffer.from(c.data, 'base64').toString('latin1').indexOf('B'.repeat(10)) === -1));
let chunkDecOk = chunkOut.length === 1;
for (const c of chunkOut) {
  try {
    const pt = await alice.ctx.E2EE.decryptMedia(new Uint8Array(Buffer.from(c.data, 'base64')), offerMsg.fileKey, c.iv);
    if (pt.length !== 100 || !pt.every((b) => b === 66)) chunkDecOk = false;
  } catch (e) { chunkDecOk = false; }
}
check('e14c every encrypted chunk decrypts with the offer key', chunkDecOk);

// --- 15. Absence sweep (7 days) + 24h epoch ---------------------------------
const distBeforeSweep = alice.ctx.E2EE._debug.distId();
alice.app.tick(8 * 24 * 60 * 60 * 1000); await alice.app.flush();
check('e15a a member absent 7 days is dropped from the member set',
  !alice.ctx.E2EE.members()[bob.pub] && !alice.ctx.E2EE.bundles()[bob.pub]);
check('e15b the absence sweep rotated the sender key',
  alice.ctx.E2EE._debug.distId() !== distBeforeSweep);

// --- 16. The flag flip ---------------------------------------------------------
const frank = makeMember();
await bootMember(frank);
check('e16a before any meta, the room flag is off', frank.ctx.e2eeOn === false);
frank.ctx.applyMeta({ v: 1, name: 'X', ts: frank.ctx.Date.now(), e2ee: true, e2eeTs: frank.ctx.Date.now() }, frank.ctx.Date.now());
await frank.app.flush();
check('e16b a meta with e2ee:true flips the flag on', frank.ctx.e2eeOn === true);
frank.ctx.applyMeta({ v: 1, name: 'X', ts: frank.ctx.Date.now() + 1000, e2ee: false, e2eeTs: frank.ctx.Date.now() + 1000 }, frank.ctx.Date.now() + 1000);
await frank.app.flush();
check('e16c the flag never flips back (one-way)', frank.ctx.e2eeOn === true);

// --- 17. Live failure, 1 Dec 2026: the bundle is published once, at
// E2EE boot — which runs before any transport is up (WASM loads in
// ~1s, a cold MQTT connect takes 7–21s) and with Nostr at 0/2 both
// legs fail silently. Nothing re-publishes it, so no key material
// ever leaves the device and every message is undecryptable on
// arrival. Reproduced here by failing both transports at boot.
const ivan = makeMember();
const judy = makeMember();
ivan.ctx.publish = () => false;
ivan.ctx.nostrPublish = () => Promise.resolve(false);
ivan.ctx.nostrPublishEventToRelays = () => Promise.resolve(false);
judy.ctx.publish = () => false;
judy.ctx.nostrPublish = () => Promise.resolve(false);
judy.ctx.nostrPublishEventToRelays = () => Promise.resolve(false);
check('e17a Ivan boots with both transports down', (await bootMember(ivan)) === true);
check('e17b Judy boots with both transports down', (await bootMember(judy)) === true);
check('e17c no bundle left either device at boot (the live failure)',
  takeOut(ivan, TOPIC + '/keybundle').length === 0 && takeOut(judy, TOPIC + '/keybundle').length === 0 &&
  !ivan.ctx.E2EE.bundles()[judy.pub] && !judy.ctx.E2EE.bundles()[ivan.pub]);
// Transports come up (MQTT connects). The connect handler now calls
// onTransportReady — simulate it — and the bundle goes out.
ivan.ctx.publish = (topic, obj) => { ivan.out.push({ via: 'mqtt', topic, obj }); return true; };
ivan.ctx.nostrPublish = (chan, obj) => { ivan.out.push({ via: 'nostr', chan, obj }); return Promise.resolve(true); };
ivan.ctx.nostrPublishEventToRelays = (ev, relays) => { ivan.out.push({ via: 'nostr-ev', ev }); return Promise.resolve([true]); };
judy.ctx.publish = (topic, obj) => { judy.out.push({ via: 'mqtt', topic, obj }); return true; };
judy.ctx.nostrPublish = (chan, obj) => { judy.out.push({ via: 'nostr', chan, obj }); return Promise.resolve(true); };
judy.ctx.nostrPublishEventToRelays = (ev, relays) => { judy.out.push({ via: 'nostr-ev', ev }); return Promise.resolve([true]); };
ivan.ctx.E2EE.onTransportReady();
judy.ctx.E2EE.onTransportReady();
await ivan.app.flush(); await judy.app.flush();
const ivanBundle2 = takeOut(ivan, TOPIC + '/keybundle')[0];
const judyBundle2 = takeOut(judy, TOPIC + '/keybundle')[0];
check('e17d onTransportReady re-publishes the bundle once the transport is up',
  !!ivanBundle2 && !!judyBundle2 && verifyEvent(ivanBundle2.obj) === true && verifyEvent(judyBundle2.obj) === true);
await judy.ctx.E2EE.ingressKeyBundle(ivanBundle2.obj, 'mqtt');
await ivan.ctx.E2EE.ingressKeyBundle(judyBundle2.obj, 'mqtt');
await ivan.app.flush(); await judy.app.flush();
check('e17e after the re-publish, both sides hold each other’s bundles',
  !!ivan.ctx.E2EE.bundles()[judy.pub] && !!judy.ctx.E2EE.bundles()[ivan.pub]);
// The join rotation (5s debounce) distributes both sender keys; deliver them.
ivan.app.tick(6000); judy.app.tick(6000);
await ivan.app.flush(); await judy.app.flush();
for (const k of takeOut(ivan, TOPIC + '/keydist')) await judy.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
for (const k of takeOut(judy, TOPIC + '/keydist')) await ivan.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
await ivan.app.flush(); await judy.app.flush();
ivan.ctx.e2eeOn = true; judy.ctx.e2eeOn = true;
ivan.ctx.sendMessage({ type: 'text', text: 'hello after the fix' });
ivan.app.tick(10); await ivan.app.flush();
const fixEnv = takeOut(ivan, TOPIC + '/messages').pop().obj;
await judy.ctx.E2EE.ingressEnvelope(fixEnv, 'mqtt');
await judy.app.flush();
check('e17f the first message after the fix decrypts (the live failure, healed)',
  judy.ctx.messages.some((m) => m.text === 'hello after the fix' && m._e2ee === true));
// The 60s re-publish timer is the backstop when no connect event
// fires: a third member boots with transports down, they come up,
// and the timer alone gets the bundle out.
const karl = makeMember();
karl.ctx.publish = () => false;
karl.ctx.nostrPublish = () => Promise.resolve(false);
karl.ctx.nostrPublishEventToRelays = () => Promise.resolve(false);
await bootMember(karl);
karl.ctx.publish = (topic, obj) => { karl.out.push({ via: 'mqtt', topic, obj }); return true; };
karl.ctx.nostrPublish = (chan, obj) => { karl.out.push({ via: 'nostr', chan, obj }); return Promise.resolve(true); };
karl.ctx.nostrPublishEventToRelays = (ev, relays) => { karl.out.push({ via: 'nostr-ev', ev }); return Promise.resolve([true]); };
karl.app.tick(60000); await karl.app.flush();
check('e17g the 60s re-publish timer gets the bundle out with no connect event',
  takeOut(karl, TOPIC + '/keybundle').length >= 1);

// --- 18. Explicit key requests ---------------------------------------------
// Lena and Mike hold each other’s bundles, but Lena’s sender-key
// distribution to Mike is lost in transit. The retry must ask Lena
// for keys by name — not just hope she notices a bundle.
const lena = makeMember();
const mike = makeMember();
await bootMember(lena); await bootMember(mike);
const lenaB = takeOut(lena, TOPIC + '/keybundle')[0];
const mikeB = takeOut(mike, TOPIC + '/keybundle')[0];
await mike.ctx.E2EE.ingressKeyBundle(lenaB.obj, 'mqtt');
await lena.ctx.E2EE.ingressKeyBundle(mikeB.obj, 'mqtt');
await lena.app.flush(); await mike.app.flush();
lena.app.tick(6000); mike.app.tick(6000);
await lena.app.flush(); await mike.app.flush();
takeOut(lena, TOPIC + '/keydist'); takeOut(mike, TOPIC + '/keydist');
takeOut(lena, TOPIC + '/keybundle'); takeOut(mike, TOPIC + '/keybundle');
lena.ctx.e2eeOn = true; mike.ctx.e2eeOn = true;
const lenaEnv = await lena.ctx.E2EE.encryptObject({ v: 1, type: 'text', text: 'lena secret, keydist lost', id: 'm_lena1', fromId: lena.ctx.myId, name: lena.ctx.myName, ts: lena.ctx.Date.now() });
takeOut(lena, TOPIC + '/keydist'); // the distribution is lost — deliver only the envelope
await mike.ctx.E2EE.ingressEnvelope(lenaEnv, 'mqtt');
await mike.app.flush();
check('e18a the envelope is undecryptable without the key (retry queued)',
  !mike.ctx.messages.some((m) => m.text === 'lena secret, keydist lost') &&
  mike.ctx.E2EE._debug.pendingRetry().includes('m_lena1'));
const reqs = takeOut(mike, TOPIC + '/keyreq');
// Hardening: a keyreq is a SIGNED Nostr event; the request rides in content.
const unwrapReq = (r) => { try { return JSON.parse(r.obj.content); } catch { return null; } };
check('e18b Mike asked Lena for keys by name (signed keyreq)',
  reqs.some((r) => { const q = unwrapReq(r); return q && q.type === 'keyreq' && q.from === mike.pub && q.need === lena.pub && r.obj.pubkey === mike.pub && !!r.obj.sig; }));
const req = reqs.find((r) => { const q = unwrapReq(r); return q && q.need === lena.pub; }).obj;
await lena.ctx.E2EE.ingressKeyReq(req, 'mqtt');
await lena.app.flush();
const lenaKd = takeOut(lena, TOPIC + '/keydist');
check('e18c Lena re-sent her sender key to Mike on the key request',
  lenaKd.some((k) => k.obj && k.obj.to === mike.pub && k.obj.from === lena.pub));
for (const k of lenaKd) await mike.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
await mike.app.flush();
mike.app.tick(15000); await mike.app.flush();
check('e18d the retry now succeeds — Mike reads Lena’s message',
  mike.ctx.messages.some((m) => m.id === 'm_lena1' && m.text === 'lena secret, keydist lost' && !m._undecryptable));

// --- 19. Reload-proof retry --------------------------------------------------
// Nina cannot open Omar’s message (his new sender key never arrived).
// After the 60s window the stub must keep the ciphertext, so a reload
// does not strand it with a dead "Try again" button.
const nina = makeMember();
const omar = makeMember();
await bootMember(nina); await bootMember(omar);
const ninaB = takeOut(nina, TOPIC + '/keybundle')[0];
const omarB = takeOut(omar, TOPIC + '/keybundle')[0];
await omar.ctx.E2EE.ingressKeyBundle(ninaB.obj, 'mqtt');
await nina.ctx.E2EE.ingressKeyBundle(omarB.obj, 'mqtt');
await nina.app.flush(); await omar.app.flush();
nina.app.tick(6000); omar.app.tick(6000);
await nina.app.flush(); await omar.app.flush();
takeOut(nina, TOPIC + '/keydist'); takeOut(omar, TOPIC + '/keydist');
nina.ctx.e2eeOn = true; omar.ctx.e2eeOn = true;
await omar.ctx.E2EE.rotateSenderKey();
await omar.app.flush();
takeOut(omar, TOPIC + '/keydist'); // the new key never reaches Nina
const omarEnv = await omar.ctx.E2EE.encryptObject({ v: 1, type: 'text', text: 'omar secret, new key lost', id: 'm_omar1', fromId: omar.ctx.myId, name: omar.ctx.myName, ts: omar.ctx.Date.now() });
takeOut(omar, TOPIC + '/keydist');
await nina.ctx.E2EE.ingressEnvelope(omarEnv, 'mqtt');
await nina.app.flush();
nina.app.tick(15000); await nina.app.flush();
nina.app.tick(15000); await nina.app.flush();
nina.app.tick(15000); await nina.app.flush();
nina.app.tick(15000); await nina.app.flush();
const omarStub = nina.ctx.messages.find((m) => m.id === 'm_omar1');
check('e19a the stub keeps the ciphertext and the sender after the 60s window',
  !!omarStub && omarStub._undecryptable === true && typeof omarStub.skm === 'string' && omarStub.skm.length > 10 &&
  omarStub._e2eeFrom === omar.pub);
const savedHist = JSON.parse(nina.app.ls('gc_msgs_v1:' + TOPIC) || '[]');
const savedStub = savedHist.find((m) => m && m.id === 'm_omar1');
check('e19b the stub (with its ciphertext) is persisted in local history',
  !!savedStub && savedStub._undecryptable === true && typeof savedStub.skm === 'string' && savedStub.skm.length > 10);
// A reload wipes the in-memory failed map — "Try again" must still work,
// rebuilt from the stored stub.
delete nina.ctx.E2EE.failed()['m_omar1'];
takeOut(nina, TOPIC + '/keyreq'); // drain requests from the first retry queue
const retryOk = nina.ctx.E2EE.retryFailed('m_omar1');
await nina.app.flush(); // let the rebuilt ingress run before asserting
check('e19c retry works after the in-memory state is lost (reload)',
  retryOk === true &&
  nina.ctx.E2EE._debug.pendingRetry().includes('m_omar1'));
check('e19d the rebuilt retry asks Omar for keys by name',
  takeOut(nina, TOPIC + '/keyreq').some((r) => { try { return JSON.parse(r.obj.content).need === omar.pub; } catch { return false; } }));
// A second stranded message, healed the way boot heals it: the stored
// stubs are re-queued (see retryStoredUndecryptable), no failed map needed.
await omar.ctx.E2EE.rotateSenderKey();
await omar.app.flush();
takeOut(omar, TOPIC + '/keydist');
const omarEnv2 = await omar.ctx.E2EE.encryptObject({ v: 1, type: 'text', text: 'omar secret two, also lost', id: 'm_omar2', fromId: omar.ctx.myId, name: omar.ctx.myName, ts: omar.ctx.Date.now() });
takeOut(omar, TOPIC + '/keydist');
await nina.ctx.E2EE.ingressEnvelope(omarEnv2, 'mqtt');
await nina.app.flush();
nina.app.tick(15000); await nina.app.flush();
nina.app.tick(15000); await nina.app.flush();
nina.app.tick(15000); await nina.app.flush();
nina.app.tick(15000); await nina.app.flush();
delete nina.ctx.E2EE.failed()['m_omar2'];
nina.ctx.E2EE.retryStoredUndecryptable();
await nina.app.flush();
check('e19e boot re-queues stored undecryptable stubs and asks for keys',
  nina.ctx.E2EE._debug.pendingRetry().includes('m_omar2') &&
  takeOut(nina, TOPIC + '/keyreq').some((r) => { try { return JSON.parse(r.obj.content).need === omar.pub; } catch { return false; } }));

// --- 20. Live failure, round 2 (1 Dec 2026, fixed build): the Nostr
// router passed ev.pubkey — a bare string — where ingressKeyBundle
// expects the whole signed event (it calls verifyEvent(ev) and reads
// ev.content). verifyEvent throws on a string, so EVERY bundle
// delivered over Nostr was dropped, no member ever learned another's
// keys, and every message stayed undecryptable — even though the
// MQTT topics, the Nostr filters, onTransportReady and the 60s
// republish timer were all correct, and MQTT was down live ("Live
// via Nostr · 0 of 7 relays"), so Nostr was the only path. The
// harness missed it because every bundle exchange called
// ingressKeyBundle(..., 'mqtt') directly, never through
// handleNostrEvent with channel 'keybundle'. This section delivers
// the bundles through the REAL Nostr router, using the exact events
// the members published.
const quinn = makeMember();
const ruth = makeMember();
// Harness fidelity: the app creates its Nostr pool at boot
// (nostrConnect, top level), so live the `if(nostrPool)` guards on
// the keydist/keyreq Nostr legs always pass. The harness never runs
// nostrConnect, so the pool stays null and those legs are silently
// skipped — a truthy stub here mirrors a live client.
quinn.ctx.nostrPool = {}; ruth.ctx.nostrPool = {};
await bootMember(quinn); await bootMember(ruth);
const quinnB = takeOut(quinn, TOPIC + '/keybundle')[0];
const ruthB = takeOut(ruth, TOPIC + '/keybundle')[0];
// Structural: every key channel the code publishes is in the real
// subscribe/filter list, named by the code's own topic constants
// (not by stubs) — a publish/subscribe name mismatch fails here
// by construction, on either transport.
const filterChans = quinn.ctx.nostrFilters().map((f) => (f['#c'] || [])[0]);
check('e20a every key channel is in the real Nostr filter list, named by the code’s own topic constants',
  ['keybundle', 'keydist', 'keyreq'].every((ch) =>
    quinn.ctx['T_' + ch.toUpperCase()] === quinn.ctx.TOPIC_BASE + '/' + ch && filterChans.includes(ch)));
// The exact events the members published, delivered through the
// real Nostr router (handleNostrEvent, channel 'keybundle').
await ruth.ctx.handleNostrEvent(quinnB.obj);
await quinn.ctx.handleNostrEvent(ruthB.obj);
await quinn.app.flush(); await ruth.app.flush();
check('e20b Ruth holds Quinn’s bundle after Nostr delivery (the live failure)',
  !!ruth.ctx.E2EE.bundles()[quinn.pub]);
check('e20c Quinn holds Ruth’s bundle after Nostr delivery',
  !!quinn.ctx.E2EE.bundles()[ruth.pub]);
// A tampered bundle through the same router must still be rejected
// — the fix passes the event through, it does not skip verification.
const sam = makeMember();
await bootMember(sam);
const samB = takeOut(sam, TOPIC + '/keybundle')[0];
const samTampered = JSON.parse(JSON.stringify(samB.obj));
const samTc = JSON.parse(samTampered.content);
samTc.identityKey = b64(new Uint8Array(33).fill(7));
samTampered.content = JSON.stringify(samTc);
await ruth.ctx.handleNostrEvent(samTampered);
await ruth.app.flush();
check('e20d a tampered bundle via the Nostr router is still rejected (verification intact)',
  !ruth.ctx.E2EE.bundles()[sam.pub]);
// End-to-end on the Nostr path alone: the join rotation distributes
// both sender keys; deliver ONLY the Nostr copies of the key
// distributions, then the envelope — no MQTT ingress anywhere.
function takeNostr(m, chan) {
  const got = [], kept = [];
  for (const it of m.out.splice(0)) { if (it.chan === chan) got.push(it); else kept.push(it); }
  m.out.push(...kept);
  return got;
}
quinn.app.tick(6000); ruth.app.tick(6000);
await quinn.app.flush(); await ruth.app.flush();
for (const k of takeNostr(quinn, 'keydist')) await ruth.ctx.handleNostrEvent(nostrEv(ruth.ctx, 'keydist', k.obj, quinn.sk));
for (const k of takeNostr(ruth, 'keydist')) await quinn.ctx.handleNostrEvent(nostrEv(quinn.ctx, 'keydist', k.obj, ruth.sk));
await quinn.app.flush(); await ruth.app.flush();
quinn.ctx.e2eeOn = true; ruth.ctx.e2eeOn = true;
quinn.ctx.sendMessage({ type: 'text', text: 'nostr-only hello, keys exchanged over Nostr' });
quinn.app.tick(1100); await quinn.app.flush();
const nostrEnv = takeOut(quinn, TOPIC + '/messages').pop().obj;
await ruth.ctx.handleNostrEvent(nostrEv(ruth.ctx, 'messages', nostrEnv, quinn.sk));
await ruth.app.flush();
check('e20e Ruth decrypts Quinn’s message delivered over Nostr only (bundles + keydist + envelope)',
  ruth.ctx.messages.some((m) => m.text === 'nostr-only hello, keys exchanged over Nostr' && m._e2ee === true));
check('e20f Ruth’s Group info can show Quinn’s safety number (keys seen)',
  typeof ruth.ctx.E2EE.safetyNumber(quinn.pub) === 'string' && /^\d{60}$/.test(ruth.ctx.E2EE.safetyNumber(quinn.pub) || ''));

// --- 21. B-8: previous sender key kept for a grace period -----------------
// Uma sends a message under dist1; Vic never receives the
// distribution. Uma rotates; Vic's retry must ask for keys naming
// dist1, and Uma must answer with THAT distribution — not the new one.
const uma = makeMember();
const vic = makeMember();
await bootMember(uma); await bootMember(vic);
const umaB = takeOut(uma, TOPIC + '/keybundle')[0];
const vicB = takeOut(vic, TOPIC + '/keybundle')[0];
await vic.ctx.E2EE.ingressKeyBundle(umaB.obj, 'mqtt');
await uma.ctx.E2EE.ingressKeyBundle(vicB.obj, 'mqtt');
await uma.app.flush(); await vic.app.flush();
uma.app.tick(6000); vic.app.tick(6000);
await uma.app.flush(); await vic.app.flush();
takeOut(uma, TOPIC + '/keydist'); takeOut(vic, TOPIC + '/keydist');
uma.ctx.e2eeOn = true; vic.ctx.e2eeOn = true;
const dist1 = uma.ctx.E2EE._debug.distId();
const umaEnv1 = await uma.ctx.E2EE.encryptObject({ v: 1, type: 'text', text: 'uma secret under dist1', id: 'm_uma1', fromId: uma.ctx.myId, name: uma.ctx.myName, ts: uma.ctx.Date.now() });
takeOut(uma, TOPIC + '/keydist'); // the distribution is lost — deliver only the envelope, AFTER the rotation
await uma.ctx.E2EE.rotateSenderKey();
await uma.app.flush();
takeOut(uma, TOPIC + '/keydist'); // the rotation's fan-out of the new key is not part of this test
const dist2 = uma.ctx.E2EE._debug.distId();
check('e21a rotation creates a new distribution id',
  typeof dist2 === 'string' && dist2.length > 0 && dist2 !== dist1);
check('e21b the rotated key is kept as the previous key, with a fresh grace timestamp',
  typeof uma.ctx.E2EE._debug.prevDistId === 'function' && typeof uma.ctx.E2EE._debug.prevDistTs === 'function' && uma.ctx.E2EE._debug.prevDistId() === dist1 &&
  typeof uma.ctx.E2EE._debug.prevDistTs() === 'number' &&
  uma.ctx.Date.now() - uma.ctx.E2EE._debug.prevDistTs() < 60000);
check('e21c the old sender-key record is still in storage (not deleted on rotation)',
  !!uma.app.ls('gc_e2ee_v1_senderkey:' + uma.pub + ':' + dist1));
check('e21d the previous distribution bytes are persisted for a reload (per-room store)',
  (uma.app.ls('gc_e2ee_v1_roomKeysV2') || '').includes(dist1));
await vic.ctx.E2EE.ingressEnvelope(umaEnv1, 'mqtt');
await vic.app.flush();
check('e21e the envelope is undecryptable without the key (retry queued)',
  vic.ctx.E2EE._debug.pendingRetry().includes('m_uma1'));
const reqs21 = takeOut(vic, TOPIC + '/keyreq');
const unwrap21 = (r) => { try { return JSON.parse(r.obj.content); } catch { return null; } };
check('e21f the signed key request names the old distribution it cannot open',
  reqs21.some((r) => { const q = unwrap21(r); return q && q.need === uma.pub && q.dist === dist1 && r.obj.pubkey === vic.pub; }));
const req21 = reqs21.find((r) => { const q = unwrap21(r); return q && q.need === uma.pub; }).obj;
await uma.ctx.E2EE.ingressKeyReq(req21, 'mqtt');
await uma.app.flush();
const umaKd21 = takeOut(uma, TOPIC + '/keydist');
check('e21g the sender answers with the PREVIOUS distribution for that dist',
  umaKd21.some((k) => k.obj && k.obj.to === vic.pub && k.obj.dist === dist1));
for (const k of umaKd21) await vic.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
await vic.app.flush();
vic.app.tick(15000); await vic.app.flush();
check('e21h the retry now succeeds — Vic reads the message encrypted under the rotated key',
  vic.ctx.messages.some((m) => m.id === 'm_uma1' && m.text === 'uma secret under dist1' && !m._undecryptable));
// Hardening: a request naming a distribution that is not this
// room's gets NO distribution (scoped answers), and an unsigned
// request is refused outright.
uma.app.tick(6000); await uma.app.flush(); // past the 5s per-requester debounce
vic.ctx.E2EE.requestKeys(uma.pub, '00000000-0000-4000-8000-000000000000');
await vic.app.flush();
const vicReq2 = takeOut(vic, TOPIC + '/keyreq').pop().obj;
const unknownRes = await uma.ctx.E2EE.ingressKeyReq(vicReq2, 'mqtt');
await uma.app.flush();
const umaKd21b = takeOut(uma, TOPIC + '/keydist');
check('e21i a key request naming an unknown/other-room distribution gets no key',
  unknownRes === 'unknown-dist' && !umaKd21b.some((k) => k.obj && k.obj.to === vic.pub));
const unsignedRes = await uma.ctx.E2EE.ingressKeyReq({ type: 'keyreq', from: vic.pub, need: uma.pub, ts: uma.ctx.Date.now() }, 'mqtt');
check('e21i2 an unsigned key request is refused', unsignedRes === 'unsigned');
// Bounded retention: after the grace period the retired key is gone
// (the 24h epoch rotation supersedes it first, and the grace timer
// would drop it even without a rotation).
uma.app.tick(36 * 60 * 60 * 1000 + 1000); await uma.app.flush();
check('e21j after the grace period the retired key record is gone from storage',
  !uma.app.ls('gc_e2ee_v1_senderkey:' + uma.pub + ':' + dist1));
check('e21k after the grace period the previous slot no longer names the retired key',
  typeof uma.ctx.E2EE._debug.prevDistId === 'function' && uma.ctx.E2EE._debug.prevDistId() !== dist1);

// --- 21b. New-member history: past sender keys are archived ----------
// A member who joins later must read messages encrypted under keys
// that rotated away long ago — not just the single grace-period
// previous key. Uma rotates a SECOND time, so dist1 is twice
// rotated and no longer the previous key; it must still be in the
// archive, and a key request naming it must be answered with the
// archived bytes.
await uma.ctx.E2EE.rotateSenderKey();
await uma.app.flush();
takeOut(uma, TOPIC + '/keydist'); // the second rotation's fan-out is not part of this test
const dist3 = uma.ctx.E2EE._debug.distId();
check('e21l the twice-rotated key is no longer the previous key', uma.ctx.E2EE._debug.prevDistId() !== dist1);
check('e21m the twice-rotated key is still in the distribution archive', uma.ctx.E2EE._debug.distArchive().some((e) => e.dist === dist1));
check('e21n the archive also holds the once-rotated key', uma.ctx.E2EE._debug.distArchive().some((e) => e.dist === dist2));
// A brand-new member (Walt) who never received any key gets the
// dist1 envelope, asks for keys naming dist1, and must be answered
// with the ARCHIVED dist1 — not the current key.
const walt = makeMember();
await bootMember(walt);
const waltB = takeOut(walt, TOPIC + '/keybundle')[0];
const umaB2 = takeOut(uma, TOPIC + '/keybundle')[0];
await walt.ctx.E2EE.ingressKeyBundle(umaB2.obj, 'mqtt');
await uma.ctx.E2EE.ingressKeyBundle(waltB.obj, 'mqtt');
await uma.app.flush(); await walt.app.flush();
walt.app.tick(6000); uma.app.tick(6000);
await uma.app.flush(); await walt.app.flush();
takeOut(uma, TOPIC + '/keydist'); takeOut(walt, TOPIC + '/keydist');
walt.ctx.e2eeOn = true;
await walt.ctx.E2EE.ingressEnvelope(umaEnv1, 'mqtt');
await walt.app.flush();
check('e21o the new member cannot open the old message without any key (retry queued)',
  walt.ctx.E2EE._debug.pendingRetry().includes('m_uma1'));
const reqsWalt = takeOut(walt, TOPIC + '/keyreq');
const reqWaltEv = reqsWalt.find((r) => { try { return JSON.parse(r.obj.content).need === uma.pub; } catch { return false; } }).obj;
const reqWalt = JSON.parse(reqWaltEv.content);
check('e21p the new member asks for keys naming the old distribution', reqWalt && reqWalt.dist === dist1);
await uma.ctx.E2EE.ingressKeyReq(reqWaltEv, 'mqtt');
await uma.app.flush();
const umaKdWalt = takeOut(uma, TOPIC + '/keydist');
check('e21q the sender answers the new member with the ARCHIVED distribution for that dist',
  umaKdWalt.some((k) => k.obj && k.obj.to === walt.pub && k.obj.dist === dist1));
for (const k of umaKdWalt) await walt.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
await walt.app.flush();
walt.app.tick(15000); await walt.app.flush();
check('e21r the new member now reads the old message encrypted under the twice-rotated key',
  walt.ctx.messages.some((m) => m.id === 'm_uma1' && m.text === 'uma secret under dist1' && !m._undecryptable));
// Bounded retention: the archive never grows past 30 entries.
for (let i = 0; i < 35; i++) await uma.ctx.E2EE._debug.archiveDist('00000000-0000-4000-8000-' + String(100000000000 + i), new Uint8Array([1, 2, 3]), uma.ctx.Date.now());
check('e21s the distribution archive is capped at 30 entries',
  uma.ctx.E2EE._debug.distArchive().length <= 30);

// --- 22. Identity export / import (L-5 partial, opt-in only) ---------------
// Xena's profile is seeded with known values so the export v2
// round-trip can assert the exact name, code, photo, country and
// device id move over (not just "something").
const XENA_PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const xena = makeMember({ seedLocalStorage: {
  gc_display_name: 'XenaTest',
  gc_user_code_v1: JSON.stringify({ seq: 424242, code: 'K7Q2', provisional: false }),
  gc_photo_v1: XENA_PHOTO,
  gc_country_v1: JSON.stringify({ code: 'in', source: 'manual', manual: true }),
  gc_uid: 'u_xenatest99',
} });
const yara = makeMember();
await bootMember(xena); await bootMember(yara);
// Give Yara a real session + distribution first, so the import's wipe
// has something to remove.
const xenaB = takeOut(xena, TOPIC + '/keybundle')[0];
const yaraB = takeOut(yara, TOPIC + '/keybundle')[0];
await yara.ctx.E2EE.ingressKeyBundle(xenaB.obj, 'mqtt');
await xena.ctx.E2EE.ingressKeyBundle(yaraB.obj, 'mqtt');
await xena.app.flush(); await yara.app.flush();
const xBlob = typeof xena.ctx.E2EE.exportIdentity === 'function' ? xena.ctx.E2EE.exportIdentity() : null;
check('e22a export v2 returns a versioned blob with this device’s Nostr key + Signal identity + profile',
  !!xBlob && xBlob.v === 2 && xBlob.kind === 'x-group-identity' && xBlob.app === 'X Group' &&
  xBlob.nostrSk === Buffer.from(xena.sk).toString('hex') &&
  typeof xBlob.signal.identity === 'string' && xBlob.signal.identity.length > 10 &&
  typeof xBlob.signal.regId === 'number' &&
  !!xBlob.profile && xBlob.profile.name === 'XenaTest' &&
  !!xBlob.profile.code && xBlob.profile.code.code === 'K7Q2' && xBlob.profile.code.seq === 424242 && xBlob.profile.code.provisional === false &&
  xBlob.profile.photo === XENA_PHOTO &&
  !!xBlob.profile.country && xBlob.profile.country.code === 'in' &&
  xBlob.profile.deviceId === 'u_xenatest99');
check('e22b import of a valid blob succeeds',
  typeof yara.ctx.E2EE.importIdentity === 'function' && (await yara.ctx.E2EE.importIdentity(JSON.stringify(xBlob))) === true);
check('e22c the stored Signal identity is now Xena’s',
  !!xBlob && yara.app.ls('gc_e2ee_v1_identity') === xBlob.signal.identity);
check('e22d the stored Nostr key is now Xena’s',
  !!xBlob && yara.app.ls('gc_nostr_sk') === xBlob.nostrSk);
check('e22e the import wiped the old device’s sessions, sender keys and distribution id',
  !yara.app.ls('gc_e2ee_v1_sessions') && !yara.app.ls('gc_e2ee_v1_senderkeys') && !yara.app.ls('gc_e2ee_v1_distId'));
check('e22n the import stored Xena’s profile on the new device (name, code + sequence, photo, country, device id)',
  yara.app.ls('gc_display_name') === 'XenaTest' &&
  JSON.parse(yara.app.ls('gc_user_code_v1') || '{}').code === 'K7Q2' &&
  JSON.parse(yara.app.ls('gc_user_code_v1') || '{}').seq === 424242 &&
  yara.app.ls('gc_photo_v1') === XENA_PHOTO &&
  JSON.parse(yara.app.ls('gc_country_v1') || '{}').code === 'in' &&
  yara.app.ls('gc_uid') === 'u_xenatest99');
// A fresh device booting on the imported keys IS Xena (same pubkey).
function makeSeededMember(seeds, opts = {}) {
  const app = loadApp({ withWindowEvents: true, seedLocalStorage: seeds, ...opts });
  const ctx = app.ctx;
  ctx.crypto.subtle = webcrypto.subtle;
  ctx.E2EE_WASM = Sig;
  const realm = (ev) => JSON.parse(JSON.stringify(ev));
  ctx.NostrTools = {
    generateSecretKey, getPublicKey,
    finalizeEvent: (ev, sk) => finalizeEvent(realm(ev), sk),
    verifyEvent: (ev) => verifyEvent(realm(ev)),
  };
  ctx.client = { connected: true };
  const out = [];
  ctx.publish = (topic, obj) => { out.push({ via: 'mqtt', topic, obj }); return true; };
  ctx.nostrPublish = (chan, obj) => { out.push({ via: 'nostr', chan, obj }); return Promise.resolve(true); };
  ctx.nostrPublishEventToRelays = (ev, relays) => { out.push({ via: 'nostr-ev', ev }); return Promise.resolve([true]); };
  ctx.switchGroup(TOPIC);   /* re-open the shared group after the simulated reload */
  return { app, ctx, out };
}
const yaraSeeds = {
  gc_nostr_sk: yara.app.ls('gc_nostr_sk'),
  gc_e2ee_v1_identity: yara.app.ls('gc_e2ee_v1_identity'),
  gc_e2ee_v1_regId: yara.app.ls('gc_e2ee_v1_regId'),
  gc_e2ee_v1_signedPrekey: yara.app.ls('gc_e2ee_v1_signedPrekey'),
  gc_e2ee_v1_kyberPrekey: yara.app.ls('gc_e2ee_v1_kyberPrekey'),
};
const yaraNew = makeSeededMember(yaraSeeds);
check('e22f a fresh boot on the imported keys is Xena (same Nostr pubkey, same Signal identity)',
  (await bootMember(yaraNew)) === true && yaraNew.ctx.E2EE.myPubHex() === xena.pub);
// A fresh boot on the imported PROFILE is Xena too — same name, code,
// photo, country, device id — not a stranger with a fresh random name.
const yaraSeeds2 = {
  ...yaraSeeds,
  gc_display_name: yara.app.ls('gc_display_name'),
  gc_user_code_v1: yara.app.ls('gc_user_code_v1'),
  gc_photo_v1: yara.app.ls('gc_photo_v1'),
  gc_country_v1: yara.app.ls('gc_country_v1'),
  gc_uid: yara.app.ls('gc_uid'),
};
const yaraNew2 = makeSeededMember(yaraSeeds2);
check('e22o a fresh boot on the imported profile is Xena — same name, code, photo, country, device id',
  (await bootMember(yaraNew2)) === true && yaraNew2.ctx.myName === 'XenaTest' &&
  yaraNew2.ctx.UserCode.code() === 'K7Q2' && !yaraNew2.ctx.UserCode.isProvisional() &&
  yaraNew2.ctx.myPhoto === XENA_PHOTO && yaraNew2.ctx.myCountry === 'in' &&
  yaraNew2.ctx.myId === 'u_xenatest99');
// Same safety number: Yara-as-Xena with Zoe matches Xena with Zoe
// (the moved identity key, not a new one).
const zoe = makeMember();
await bootMember(zoe);
const zoeB = takeOut(zoe, TOPIC + '/keybundle')[0];
await xena.ctx.E2EE.ingressKeyBundle(zoeB.obj, 'mqtt');
await yaraNew2.ctx.E2EE.ingressKeyBundle(zoeB.obj, 'mqtt');
await xena.app.flush(); await yaraNew2.app.flush();
check('e22r after the move, Yara (as Xena) shows the SAME safety number with Zoe as Xena does',
  xena.ctx.E2EE.safetyNumber(zoe.pub) === yaraNew2.ctx.E2EE.safetyNumber(zoe.pub) &&
  /^\d{60}$/.test(xena.ctx.E2EE.safetyNumber(zoe.pub) || ''));
// Invalid imports change nothing.
check('e22g import rejects a wrong-kind blob and changes nothing',
  !!xBlob && typeof yara.ctx.E2EE.importIdentity === 'function' && (await yara.ctx.E2EE.importIdentity(JSON.stringify({ v: 1, kind: 'not-an-identity', nostrSk: xBlob.nostrSk, signal: xBlob.signal }))) === false &&
  yara.app.ls('gc_nostr_sk') === xBlob.nostrSk);
check('e22h import rejects a bad Nostr key and changes nothing',
  typeof yara.ctx.E2EE.importIdentity === 'function' && (await yara.ctx.E2EE.importIdentity(JSON.stringify({ ...xBlob, nostrSk: 'zz'.repeat(32) }))) === false &&
  yara.app.ls('gc_nostr_sk') === xBlob.nostrSk);
check('e22i import rejects garbage text and changes nothing',
  typeof yara.ctx.E2EE.importIdentity === 'function' && (await yara.ctx.E2EE.importIdentity('hello world')) === false &&
  yara.app.ls('gc_nostr_sk') === xBlob.nostrSk);
const zed = makeMember(); // never booted
check('e22j export before boot returns null (nothing to export yet)',
  typeof zed.ctx.E2EE.exportIdentity === 'function' && zed.ctx.E2EE.exportIdentity() === null);
// Settings wiring: the import box rejects garbage through the real
// button, and the copy button reports the export.
{
  const zctx = yaraNew.ctx;
  zctx.$('settingsIdentityPaste').value = 'not an identity';
  zctx.$('settingsIdentityConfirm').checked = true;
  zctx.$('settingsIdentityConfirm').dispatchEvent({ type: 'change' });
  check('e22k ticking the confirm box enables the Import button (it starts disabled)',
    zctx.$('settingsIdentityImportBtn').disabled === false);
  zctx.$('settingsIdentityImportBtn').click();
  await yaraNew.app.flush();
  check('e22l importing garbage through Settings says so and changes nothing',
    zctx.$('settingsIdentityNote').textContent.indexOf('does not look like an X Group identity') >= 0 &&
    zctx.E2EE.myPubHex() === xena.pub);
  zctx.$('settingsIdentityCopyBtn').click();
  check('e22m the Copy identity button reports the export (toast confirms)',
    zctx.$('toast').textContent.indexOf('Copy is disabled') === 0);
}

// --- 22b. A v1 file (keys only) still imports — keys move, this
// device keeps its own name and code (never a fresh random name).
const wanda = makeMember();
await bootMember(wanda);
const wandaName = wanda.ctx.myName;
const wandaCode = wanda.ctx.UserCode.code();
const v1Blob = { v: 1, kind: 'global-chat-identity', app: 'Global Chat', nostrSk: xBlob.nostrSk, signal: xBlob.signal };
check('e22p a v1 (keys-only) export still imports',
  typeof wanda.ctx.E2EE.importIdentity === 'function' && (await wanda.ctx.E2EE.importIdentity(JSON.stringify(v1Blob))) === true);
check('e22q after a v1 import the keys are Xena’s but the device keeps its own name and code',
  wanda.app.ls('gc_nostr_sk') === xBlob.nostrSk &&
  wanda.app.ls('gc_e2ee_v1_identity') === xBlob.signal.identity &&
  wanda.app.ls('gc_display_name') === wandaName &&
  wanda.ctx.UserCode.code() === wandaCode);

// --- 23. One identity per device: the Signal identity + import mirror (idl)
// Dave boots with the fake IndexedDB on, so the E2EE store's mirror
// (storeSet writes BOTH stores) is exercised through the real boot.
// The SimplePool is faked here: the real one would open live relay
// sockets from the harness, which no check needs.
const erin = makeMember({ withIndexedDB: true });
erin.ctx.NostrTools = { ...erin.ctx.NostrTools, SimplePool: class FakePool { subscribeMany() { return { unsub() {} }; } } };
await erin.app.flush(); await erin.app.flush(); // let resolveIdentity() finish first (Nostr key minted, transports started)
check('idl1e Signal identity is written to BOTH stores after boot (IndexedDB + localStorage)',
  (await bootMember(erin)) === true && !!erin.app.ls('gc_e2ee_v1_identity') && erin.app.idbDump()['identity'] === erin.app.ls('gc_e2ee_v1_identity'));
check('idl1e the Signal regId and prekeys are mirrored too',
  !!erin.app.ls('gc_e2ee_v1_regId') && erin.app.idbDump()['regId'] === erin.app.ls('gc_e2ee_v1_regId') &&
  !!erin.app.ls('gc_e2ee_v1_signedPrekey') && !!erin.app.idbDump()['signedPrekey']);
// IndexedDB wiped, localStorage carried: a fresh boot reuses the SAME
// Signal identity from the localStorage mirror (it must not regenerate).
const erinSeeds = {
  gc_nostr_sk: erin.app.ls('gc_nostr_sk'),
  gc_e2ee_v1_identity: erin.app.ls('gc_e2ee_v1_identity'),
  gc_e2ee_v1_regId: erin.app.ls('gc_e2ee_v1_regId'),
  gc_e2ee_v1_signedPrekey: erin.app.ls('gc_e2ee_v1_signedPrekey'),
  gc_e2ee_v1_kyberPrekey: erin.app.ls('gc_e2ee_v1_kyberPrekey'),
};
const erin2 = makeSeededMember(erinSeeds, { withIndexedDB: true });
erin2.ctx.NostrTools = { ...erin2.ctx.NostrTools, SimplePool: class FakePool { subscribeMany() { return { unsub() {} }; } } };
await erin2.app.flush(); await erin2.app.flush(); // resolveIdentity() first (Nostr key reloaded from localStorage)
check('idl1e IndexedDB wiped: a fresh boot reuses the same Signal identity from localStorage',
  (await bootMember(erin2)) === true && erin2.app.ls('gc_e2ee_v1_identity') === erin.app.ls('gc_e2ee_v1_identity'));
check('idl1e IndexedDB wiped: the Signal identity is mirrored back into IndexedDB',
  erin2.app.idbDump()['identity'] === erin.app.ls('gc_e2ee_v1_identity'));
// Import writes both stores too (Nostr key via the identity mirror,
// Signal identity via the store mirror).
const erinImportOk = typeof erin.ctx.E2EE.importIdentity === 'function' && !!xBlob && (await erin.ctx.E2EE.importIdentity(JSON.stringify(xBlob))) === true;
await erin.app.flush(); await erin.app.flush();
check('idl1g import writes the Nostr key to both stores',
  erinImportOk === true && erin.app.ls('gc_nostr_sk') === xBlob.nostrSk && erin.app.idbDump()['id:nostrSk'] === xBlob.nostrSk);
check('idl1g import writes the Signal identity to both stores',
  erin.app.ls('gc_e2ee_v1_identity') === xBlob.signal.identity && erin.app.idbDump()['identity'] === xBlob.signal.identity);
check('idl1h import writes the profile to both stores too',
  erin.app.ls('gc_display_name') === 'XenaTest' && erin.app.idbDump()['id:name'] === 'XenaTest' &&
  erin.app.ls('gc_uid') === 'u_xenatest99' && erin.app.idbDump()['id:uid'] === 'u_xenatest99' &&
  JSON.parse(erin.app.ls('gc_user_code_v1') || '{}').code === 'K7Q2' &&
  erin.app.idbDump()['id:code'] === erin.app.ls('gc_user_code_v1') &&
  erin.app.ls('gc_photo_v1') === XENA_PHOTO && erin.app.idbDump()['id:photo'] === XENA_PHOTO);


// --- 24. E2EE hardening: per-room keys, identity binding, keyreq auth ---
const ana = makeMember(); const ben = makeMember(); const cy = makeMember();
await bootMember(ana); await bootMember(ben); await bootMember(cy);
const anaB = takeOut(ana, TOPIC + '/keybundle')[0];
const benB = takeOut(ben, TOPIC + '/keybundle')[0];
check('e24a the signed bundle carries the device id (identity binding)',
  JSON.parse(anaB.obj.content).deviceId === ana.ctx.myId);
await ben.ctx.E2EE.ingressKeyBundle(anaB.obj, 'mqtt');
await ana.ctx.E2EE.ingressKeyBundle(benB.obj, 'mqtt');
await ana.app.flush(); await ben.app.flush();
ana.app.tick(6000); ben.app.tick(6000);
await ana.app.flush(); await ben.app.flush();
for (const k of takeOut(ben, TOPIC + '/keydist')) await ana.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
for (const k of takeOut(ana, TOPIC + '/keydist')) await ben.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
await ana.app.flush(); await ben.app.flush();
ana.ctx.e2eeOn = true; ben.ctx.e2eeOn = true;
const anaDistRoom1 = ana.ctx.E2EE._debug.distId();
// Per-room: a second room gets its OWN distribution; returning
// reuses room 1's (no boot/switch churn).
const room2 = ana.ctx.createGroup('Room2Test');
await ana.app.flush();
ana.ctx.e2eeOn = true;
await ana.ctx.E2EE.onRoomEncrypted(); await ana.app.flush();
const anaDistRoom2 = ana.ctx.E2EE._debug.distId(room2);
check('e24b each room has its own sender key', !!anaDistRoom2 && anaDistRoom2 !== anaDistRoom1);
ana.ctx.switchGroup(TOPIC); await ana.app.flush();
check('e24c returning to room 1 reuses its distribution (no churn)',
  ana.ctx.E2EE._debug.distId() === anaDistRoom1);
await ana.ctx.E2EE.rotateSenderKey(room2); await ana.app.flush();
check('e24d rotating room 2 leaves room 1 key and archive untouched',
  ana.ctx.E2EE._debug.distId() === anaDistRoom1 &&
  ana.ctx.E2EE._debug.distArchive().every((e) => e.dist !== anaDistRoom2));
// Identity binding: Ben encrypts a message CLAIMING to be Ana.
const forgedEnv = await ben.ctx.E2EE.encryptObject({ v: 1, type: 'text', text: 'forged as ana', id: 'm_forged1', fromId: ana.ctx.myId, name: ana.ctx.myName, ts: ben.ctx.Date.now(), _room: TOPIC });
for (const k of takeOut(ben, TOPIC + '/keydist')) await ana.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
await ana.ctx.E2EE.ingressEnvelope(forgedEnv, 'mqtt'); await ana.app.flush();
const forgedMsg = ana.ctx.messages.find((m) => m.id === 'm_forged1');
check('e24e a message claiming another member\'s id is unverified, never rendered as theirs/mine',
  !!forgedMsg && forgedMsg._unverified === true && forgedMsg.fromId !== ana.ctx.myId && forgedMsg.fromId !== ben.ctx.myId);
// Forged admin/author delete via side channel is rejected; a legit
// author delete still works.
ana.ctx.messages.push({ id: 'm_target24', type: 'text', v: 1, fromId: 'adminX', name: 'AdminX', ts: ana.ctx.Date.now(), text: 'target' });
const forgedDel = await ben.ctx.E2EE.encryptObject({ kind: 'delete', v: 1, id: 'd_forged24', targetId: 'm_target24', byId: 'adminX', byName: 'AdminX', ts: ben.ctx.Date.now(), _room: TOPIC });
await ana.ctx.E2EE.ingressSide(forgedDel, 'delete', ana.ctx.applyDelete, 'mqtt'); await ana.app.flush();
check('e24f a delete claiming the author/admin id from another key is rejected',
  ana.ctx.messages.find((m) => m.id === 'm_target24').deleted !== true);
const benMsgEnv = await ben.ctx.E2EE.encryptObject({ v: 1, type: 'text', text: 'ben legit', id: 'm_ben24', fromId: ben.ctx.myId, name: ben.ctx.myName, ts: ben.ctx.Date.now(), _room: TOPIC });
await ana.ctx.E2EE.ingressEnvelope(benMsgEnv, 'mqtt'); await ana.app.flush();
const legitDel = await ben.ctx.E2EE.encryptObject({ kind: 'delete', v: 1, id: 'd_legit24', targetId: 'm_ben24', byId: ben.ctx.myId, byName: ben.ctx.myName, ts: ben.ctx.Date.now(), _room: TOPIC });
await ana.ctx.E2EE.ingressSide(legitDel, 'delete', ana.ctx.applyDelete, 'mqtt'); await ana.app.flush();
check('e24g the real author\'s delete still works',
  ana.ctx.messages.find((m) => m.id === 'm_ben24').deleted === true);
// Keyreq auth: a stranger (no bundle in the room) gets no key.
takeOut(cy, TOPIC + '/keybundle');
cy.ctx.E2EE.requestKeys(ana.pub, ana.ctx.E2EE._debug.distId());
await cy.app.flush();
const cyReq = takeOut(cy, TOPIC + '/keyreq').pop().obj;
takeOut(ana, TOPIC + '/keydist');
const cyRes = await ana.ctx.E2EE.ingressKeyReq(cyReq, 'mqtt'); await ana.app.flush();
check('e24h a stranger key request gets the public bundle only, no distribution',
  cyRes === 'bundle-only' && !takeOut(ana, TOPIC + '/keydist').some((k) => k.obj && k.obj.to === cy.pub));
// Scoped answers: a member asking room 1 for room 2's key gets nothing.
ben.app.tick(6000); ana.app.tick(6000); await ben.app.flush(); await ana.app.flush();
await ana.ctx.E2EE.ingressKeyBundle(benB.obj, 'mqtt'); await ana.app.flush();
takeOut(ana, TOPIC + '/keydist');
ben.ctx.E2EE.requestKeys(ana.pub, ana.ctx.E2EE._debug.distId(room2), TOPIC);
await ben.app.flush();
const benReq = takeOut(ben, TOPIC + '/keyreq').pop().obj;
takeOut(ana, TOPIC + '/keydist');
const benRes = await ana.ctx.E2EE.ingressKeyReq(benReq, 'mqtt'); await ana.app.flush();
check('e24i a key request naming another room\'s distribution is not answered with it',
  benRes === 'unknown-dist' && !takeOut(ana, TOPIC + '/keydist').some((k) => k.obj && k.obj.to === ben.pub));
// Boot does not rotate/evict: reload with the same stored state.
await ana.ctx.E2EE.rotateSenderKey(); await ana.app.flush();
const anaDistBefore = ana.ctx.E2EE._debug.distId();
const anaArchBefore = ana.ctx.E2EE._debug.distArchive().length;
const seedKeys = ['gc_uid', 'gc_display_name', 'gc_nostr_sk', 'gc_e2ee_v1_identity', 'gc_e2ee_v1_regId',
  'gc_e2ee_v1_signedPrekey', 'gc_e2ee_v1_kyberPrekey', 'gc_e2ee_v1_roomKeysV2', 'gc_e2ee_v1_senderkeys', 'gc_e2ee_v1_sessions'];
const anaSeeds = {};
for (const k of seedKeys) { const v = ana.app.ls(k); if (v) anaSeeds[k] = v; }
try {
  for (const k of JSON.parse(anaSeeds.gc_e2ee_v1_senderkeys || '[]')) {
    const v = ana.app.ls('gc_e2ee_v1_senderkey:' + k); if (v) anaSeeds['gc_e2ee_v1_senderkey:' + k] = v;
  }
} catch {}
const ana2 = makeSeededMember(anaSeeds);
await bootMember(ana2); await ana2.app.flush();
check('e24j reload reuses the room distribution and keeps the archive (no boot churn)',
  ana2.ctx.E2EE._debug.distId() === anaDistBefore &&
  ana2.ctx.E2EE._debug.distArchive().length === anaArchBefore);
// Legacy migration: old global-key state becomes the legacy archive.
const legSeeds = { ...anaSeeds,
  gc_e2ee_v1_distId: '11111111-2222-4333-8444-555555555555',
  gc_e2ee_v1_distBytes: b64(new Uint8Array(40).fill(3)),
  gc_e2ee_v1_distArchive: JSON.stringify([{ dist: '66666666-7777-4888-8999-000000000000', bytes: b64(new Uint8Array(40).fill(4)), ts: Date.now() }]),
};
delete legSeeds.gc_e2ee_v1_roomKeysV2;
const leg = makeSeededMember(legSeeds);
await bootMember(leg); await leg.app.flush();
check('e24k old global distributions migrate to the legacy archive; new sends use a room key',
  leg.ctx.E2EE._debug.legacyArchive().some((e) => e.dist === '11111111-2222-4333-8444-555555555555') &&
  leg.ctx.E2EE._debug.legacyArchive().some((e) => e.dist === '66666666-7777-4888-8999-000000000000') &&
  leg.ctx.E2EE._debug.distId() !== '11111111-2222-4333-8444-555555555555');


// --- 25. No default group: bundle publishing from Home -------------
// Boot lands on Home with no room bound. The bundle must go to
// every joined background room — never to room '' (a g='' bundle on
// the relays) — and with no joined rooms it must not publish at
// all. The e2ee flag flip likewise must not fire on Home.
const home1 = makeMember();
await bootMember(home1);
takeOut(home1, TOPIC + '/keybundle');
home1.ctx.unbindRoom();   /* back on Home; TOPIC is now a background room */
home1.out.length = 0;
home1.app.tick(11000); await home1.app.flush();   /* past the 10s flip timer */
check('e25a the e2ee flip does not fire on Home (no room bound)', home1.ctx.e2eeOn === false);
home1.ctx.E2EE.onTransportReady();
await home1.app.flush();
check('e25b on Home, the bundle is published to the joined background room',
  home1.out.some((it) => it.topic === TOPIC + '/keybundle'));
check('e25c on Home, no bundle is published for room \'\' (no /keybundle topic, no g=\'\' event)',
  !home1.out.some((it) => it.topic === '/keybundle') &&
  !home1.out.some((it) => it.ev && (it.ev.tags || []).some((t) => t[0] === 'g' && t[1] === '')));
const home2 = makeMember();
await bootMember(home2);
home2.ctx.groups = [];   /* joined nothing */
home2.ctx.unbindRoom();
home2.out.length = 0;
home2.ctx.E2EE.onTransportReady();
await home2.app.flush();
check('e25d on Home with no joined rooms, no bundle is published anywhere',
  !home2.out.some((it) => (it.topic && it.topic.endsWith('/keybundle')) ||
    (it.ev && (it.ev.tags || []).some((t) => t[0] === 'c' && t[1] === 'keybundle'))));

console.log(`\n${pass} passed, ${fail} failed${fail ? ' — FAILURES: ' + failures.join('; ') : ''}`);
process.exit(fail ? 1 : 0);
