// Home page + 1-to-1 chats suite for ~/workspace/global-chat/index.html
// Covers: home list rendering/ordering/search/unread, view switching +
// browser-back navigation, DM room derivation (both sides compute the
// same id), DM isolation, DM E2EE (real WASM, both directions), admin
// assignment (creator first, assign/remove, stale-publish protection),
// add-people invite flow, join validation, flag in chat for new messages.
// Run with: node test-home-dm.mjs   (exit 0 = all checks pass)
import { loadApp, extractScript } from './harness.mjs';
import { readFileSync } from 'node:fs';
import { initSync } from '../signal_wasm.js';
import * as Sig from '../signal_wasm.js';
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from '../tools/e2ee-prototype/node_modules/nostr-tools/lib/esm/index.js';
import { webcrypto } from 'node:crypto';

initSync({ module: readFileSync(new URL('../signal_wasm_bg.wasm', import.meta.url)) });

const TOPIC = 'gc-aaaaaaaaaa'; /* phase 1: a real group (Alpha), no default group */
let pass = 0, fail = 0; const failures = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS: ' + name); }
  else { fail++; failures.push(name); console.log('FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}
const b64 = (u8) => Buffer.from(u8).toString('base64');
function textMsg(ctx, id, text, fromId, over = {}) {
  return {
    type: 'text', v: 1, id, fromId, name: (ctx && fromId === ctx.myId) ? ctx.myName : 'PeerOne',
    ts: ctx ? ctx.Date.now() : 1793000000000, text, ...over,
  };
}
function bubble(ctx, id) { return ctx.$('messages').querySelector('.msg[data-mid="' + id + '"]'); }

// One member: an app instance with real crypto, a Nostr key, and
// stubbed transports that record everything it publishes (same shape
// as test-e2ee.mjs's makeMember).
/* First-chat setup (9 Dec 2026): a fresh member has no name and
   cannot send until they pick one — so the harness seeds a name
   here, making every test member an "existing member". The setup
   sheet itself is covered by test-login. */
let memberN = 0;
function makeMember() {
  memberN++;
  const app = loadApp({ withWindowEvents: true, seedLocalStorage: { gc_display_name: 'DmUser-' + memberN } });
  const ctx = app.ctx;
  ctx.crypto.subtle = webcrypto.subtle;
  ctx.E2EE_WASM = Sig;
  ctx.ensureGroup(TOPIC, 'Alpha'); ctx.switchGroup(TOPIC); /* phase 1: open a real group */
  const realm = (ev) => JSON.parse(JSON.stringify(ev));
  ctx.NostrTools = {
    generateSecretKey, getPublicKey,
    finalizeEvent: (ev, sk) => finalizeEvent(realm(ev), sk),
    verifyEvent: (ev) => verifyEvent(realm(ev)),
  };
  const sk = generateSecretKey();
  ctx.nostrSk = sk;
  ctx.client = { connected: true };
  const out = [];
  ctx.publish = (topic, obj) => { out.push({ via: 'mqtt', topic, obj }); return true; };
  ctx.nostrPublish = (chan, obj) => { out.push({ via: 'nostr', chan, obj }); return Promise.resolve(true); };
  ctx.nostrPublishEventToRelays = (ev, relays) => { out.push({ via: 'nostr-ev', ev }); return Promise.resolve([true]); };
  return { app, ctx, out, sk, pub: getPublicKey(sk) };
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
function homeRows(app) {
  return Array.from(app.doc.getElementById('homeList').querySelectorAll('.chat-row'));
}
/* JPEG dimensions without a decoder: scan for the SOF0/SOF2 marker
   (0xFFC0/0xFFC2) and read the big-endian height/width after it. */
function jpegDims(buf) {
  for (let i = 2; i < buf.length - 9; i++) {
    if (buf[i] === 0xFF && (buf[i + 1] === 0xC0 || buf[i + 1] === 0xC2)) {
      return { h: (buf[i + 5] << 8) | buf[i + 6], w: (buf[i + 7] << 8) | buf[i + 8] };
    }
  }
  return null;
}
// A member's transports taken DOWN (the fresh #d= deep-link boot):
// the MQTT publish stub mirrors the real guard (false while
// disconnected) and the Nostr publish resolves false while the pool
// is down — nothing leaves the device on either leg.
function takeTransportsDown(m) {
  m.ctx.client = { connected: false, subscribe: () => {}, unsubscribe: () => {} };
  m.ctx.publish = (topic, obj) => {
    if (!m.ctx.client || !m.ctx.client.connected) return false;
    m.out.push({ via: 'mqtt', topic, obj });
    return true;
  };
  m.ctx.nostrPool = null;
  m.ctx.nostrPublishEventToRelays = (ev, relays) => Promise.resolve(false);
  m.out.length = 0;
}
function bringMqttUp(m) {
  m.ctx.client = { connected: true, subscribe: () => {}, unsubscribe: () => {} };
}
function bringNostrUp(m) {
  m.ctx.nostrPool = {};
  m.ctx.nostrPublishEventToRelays = (ev, relays) => { m.out.push({ via: 'nostr-ev', ev }); return Promise.resolve(true); };
}
// Every DM hello that actually left this member, on either leg.
function hellosOut(m) {
  return m.out.filter((it) =>
    (it.via === 'mqtt' && it.topic && it.topic.indexOf('dm-inbox/') === 0) ||
    (it.via === 'nostr-ev' && it.ev && (it.ev.tags || []).some((t) => t[0] === 'c' && t[1] === 'dmhello')));
}
/* Round 6: the invite flow is async — each pick's publish is
   awaited while its DM is current, and the publish itself runs on
   the rate-limited pump (a fake timer). One tick+flush round
   settles one pick (the timer fires, then the microtasks resume
   the flow to the next pick), so drive one round per pick plus
   one, then await the result. */
async function settleInvites(app, p, picks) {
  for (let i = 0; i < picks + 1; i++) { app.tick(2000); await app.flush(); }
  return await p;
}

async function main() {
  // ------------------------------------------------ home list: boot, render, order, search
  // Seeded timestamps sit on the harness's fixed fake epoch
  // (1793000000000) so the messages are fresh, not expired/pre-reset.
  const msgX = textMsg(null, 'mx1', 'hello in Alpha', 'peer1', { ts: 1793000000000, name: 'PeerOne' });
  const msgG = textMsg(null, 'mg1', 'hello in Test Group', 'peer2', { ts: 1793000001000, name: 'PeerTwo' });
  const homeApp = loadApp({
    withDocumentEvents: true,
    seedLocalStorage: {
      'gc_msgs_v1:gc-aaaaaaaaaa': [msgX],
      'gc_msgs_v1:gc-testgroup1': [msgG],
      gc_groups_v1: [{ id: 'gc-aaaaaaaaaa', name: 'Alpha', logo: '', joinedAt: 0 }, { id: 'gc-testgroup1', name: 'Test Group', logo: '', joinedAt: 0 }],
    },
  });
  const hctx = homeApp.ctx;
  check('h1 the app boots to the home view (chats list is the landing page)',
    hctx.currentView === 'home' && homeApp.doc.getElementById('app').getAttribute('data-view') === 'home');
  const rows0 = homeRows(homeApp);
  check('h2 the home list shows the own groups (no default group)',
    rows0.length === 3 && rows0[0].textContent.includes('Saved messages') && rows0.some((r) => r.textContent.includes('Test Group')) && rows0.some((r) => r.textContent.includes('Alpha')));
  check('h3 the home list shows the last-message preview for a group',
    rows0.some((r) => r.textContent.includes('hello in Alpha')));
  check('h4 the home list orders by newest activity first (Test Group above Alpha)',
    rows0[1].textContent.includes('Test Group') && rows0[2].textContent.includes('Alpha'));
  hctx.$('homeSearchInput').value = 'test';
  hctx.renderHomeList();
  const rowsQ = homeRows(homeApp);
  check('h5 searching the home list filters by name',
    rowsQ.length === 1 && rowsQ[0].textContent.includes('Test Group'));
  hctx.$('homeSearchInput').value = 'zzz-no-match';
  hctx.renderHomeList();
  check('h6 searching with no match shows no rows', homeRows(homeApp).length === 0);
  hctx.$('homeSearchInput').value = '';
  hctx.renderHomeList();
  check('hr4f a search with no match says so — it never claims "no chats yet" while chats exist',
    (() => {
      hctx.$('homeSearchInput').value = 'zzzz';
      hctx.renderHomeList();
      const note = hctx.$('homeEmptyNote');
      const saysNoMatch = note && note.style.display !== 'none' && note.textContent.indexOf('No chats or people match') >= 0 && note.textContent.indexOf('zzzz') >= 0;
      hctx.$('homeSearchInput').value = '';
      hctx.renderHomeList();
      const restored = note && note.textContent.indexOf('No chats yet') >= 0;
      return saysNoMatch && restored;
    })());
  /* Dec 2026 redesign: the big top buttons are gone — "New group"
     and "New chat" live in a small menu above the bottom + button. */
  check('hr1a the big top "New group" / "New chat" buttons are gone; both actions live in the FAB menu',
    (() => {
      const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
      return !src.includes('id="homeNewGroupBtn"') && !src.includes('id="homeNewChatBtn"') &&
        !src.includes('id="homeActions"') &&
        src.includes('id="homeFabMenu"') && src.includes('id="homeFabNewGroupBtn"') &&
        src.includes('id="homeFabNewChatBtn"') && src.includes('aria-label="New chat or group"');
    })());
  check('hr1b tapping the + button opens the menu (the two options are wired — see hr1c/hr1d)',
    (() => {
      hctx.$('homeFab').click();
      return hctx.$('homeFabMenu').classList.contains('open');
    })());
  check('hr1c tapping "New chat" in the menu closes it and opens the new-chat picker',
    (() => {
      hctx.$('homeFabNewChatBtn').click();
      return !hctx.$('homeFabMenu').classList.contains('open') &&
        hctx.$('newChatModalBg').classList.contains('open');
    })());
  hctx.$('newChatCloseBtn').click();
  check('hr1d tapping "New group" in the menu opens the picker with the group-name field focused',
    (() => {
      hctx.$('homeFab').click();
      hctx.$('homeFabNewGroupBtn').click();
      return !hctx.$('homeFabMenu').classList.contains('open') &&
        hctx.$('newChatModalBg').classList.contains('open') &&
        homeApp.doc.activeElement === hctx.$('ncGroupName');
    })());
  hctx.$('newChatCloseBtn').click();
  check('hr1e tapping anywhere else closes the FAB menu',
    (() => {
      hctx.$('homeFab').click();
      if (!hctx.$('homeFabMenu').classList.contains('open')) return false;
      homeApp.doc.dispatchEvent({ type: 'click', target: homeApp.doc.getElementById('app') });
      return !hctx.$('homeFabMenu').classList.contains('open');
    })());

  /* Dec 2026 redesign: home search finds a 4-char code instantly,
     including known people who have no chat entry yet. */
  hctx.Profiles._map['peer-dev-9'] = { id: 'peer-dev-9', name: 'SearchPerson', code: 'SRCH', codeProv: false, country: 'in', photo: '', ts: 1793000000000 };
  hctx.$('homeSearchInput').value = 'srch';
  hctx.renderHomeList();
  check('hr4a typing a member\'s 4-char code shows them at once (no chat entry needed)',
    homeRows(homeApp).some((r) => r.textContent.includes('SearchPerson') && r.textContent.includes('SRCH')));
  check('hr4b the code search is case-insensitive (lowercase query matches the stored code)',
    homeRows(homeApp).some((r) => r.getAttribute('data-kind') === 'person' && r.textContent.includes('SRCH')));
  hctx.$('homeSearchInput').value = 'searchperson';
  hctx.renderHomeList();
  check('hr4c searching by display name finds the same person',
    homeRows(homeApp).some((r) => r.getAttribute('data-kind') === 'person' && r.textContent.includes('SearchPerson')));
  check('hr4d the home search has no debounce — the input handler renders immediately',
    (() => {
      const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
      return src.includes("$('homeSearchInput').addEventListener('input', function(){ updateHomeSearchChrome(); renderHomeList(); });");
    })());
  check('hr4e tapping a found person opens a 1-to-1 chat with them',
    (() => {
      const PUB9 = getPublicKey(generateSecretKey());
      hctx.E2EE.noteMemberPub('peer-dev-9', PUB9);
      hctx.$('homeSearchInput').value = 'srch';
      hctx.renderHomeList();
      const row = homeRows(homeApp).find((r) => r.getAttribute('data-kind') === 'person');
      if (!row) return false;
      hctx.$('homeList').dispatch('click', { target: row });
      return hctx.currentView === 'chat' && hctx.isDM(hctx.currentGroupId);
    })());
  hctx.$('homeSearchInput').value = '';
  hctx.renderHomeList();

  /* Dec 2026 redesign: the share preview is the group picture,
     full-bleed — the generator cover-fits it, draws no text and
     never draws the app logo. */
  check('hr6a the og-image generator draws the group picture full-bleed (cover-fit, no text, no app logo)',
    (() => {
      const gen = readFileSync(new URL('../tools/regenerate-og-image.py', import.meta.url), 'utf8');
      return gen.includes('def cover_fit') && !gen.includes('ImageFont') && !gen.includes('.text(') &&
        !gen.includes('075E55') && !gen.includes('Join the');
    })());
  check('hr6b the regenerated og-image.jpg is 1200x630 and under the 300 KB cron limit',
    (() => {
      const buf = readFileSync(new URL('../og-image.jpg', import.meta.url));
      const d = jpegDims(buf);
      return !!d && d.w === 1200 && d.h === 630 && buf.length < 300 * 1024;
    })());

  /* Dec 2026 DM timer fix: the 1-to-1 info dialog showed the wrong
     disappearing-messages timer (live 4 Dec 2026: the dialog said
     Off while the DM was on 7 days), because a peer's timer change
     made while I was in another room never reached that DM room's
     saved meta, and the dialog rendered once from the stale
     in-memory value. */
  const tim = makeMember();
  const tom = makeMember();
  check('dt3a Tim and Tom boot E2EE', (await bootMember(tim)) === true && (await bootMember(tom)) === true);
  const timDmId = tim.ctx.dmRoomId(tim.pub, tom.pub);
  tim.ctx.switchDM(tom.pub);
  /* The peer set a 7-day timer while Tim was elsewhere: the saved
     meta for the DM carries it, but the in-memory value is Off
     (the stale-save case the live bug showed). */
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  tim.ctx.localStorage.setItem('gc_meta_v1:' + timDmId, JSON.stringify({
    ts: 2000, disappear: WEEK_MS, disappearTs: 2000,
  }));
  tim.ctx.disappearMs = 0;
  tim.ctx.lastDisappearTs = 2000;
  tim.ctx.renderDmInfo();
  check('dt3b the DM info dialog shows the DM room\'s own saved timer (7 days), not the stale in-memory Off',
    tim.ctx.$('dmDisappearSelect').value === String(WEEK_MS));
  /* With the dialog open, a timer meta landing for this DM refreshes
     the combobox instead of leaving it frozen at the open-time value.
     (The select is set to 7 days up front on purpose: the check only
     proves the refresh if the meta moves it to something else.) */
  tim.ctx.$('dmInfoModalBg').classList.add('open');
  tim.ctx.disappearMs = WEEK_MS;
  tim.ctx.lastDisappearTs = 2000;
  tim.ctx.$('dmDisappearSelect').value = String(WEEK_MS);
  tim.ctx.applyMeta({ disappear: 0, disappearTs: 3000, ts: 3000 });
  check('dt4a a timer meta applied while the DM info dialog is open refreshes the combobox',
    tim.ctx.$('dmDisappearSelect').value === '0' && tim.ctx.disappearMs === 0);
  /* ...and with the dialog closed, a timer meta does NOT touch it. */
  tim.ctx.$('dmInfoModalBg').classList.remove('open');
  tim.ctx.$('dmDisappearSelect').value = String(WEEK_MS);
  tim.ctx.applyMeta({ disappear: WEEK_MS, disappearTs: 4000, ts: 4000 });
  check('dt4b with the dialog closed, a timer meta does NOT touch the combobox',
    tim.ctx.$('dmDisappearSelect').value === String(WEEK_MS) && tim.ctx.disappearMs === WEEK_MS);

  // ------------------------------------------------ home: unread counts
  // The seeded Alpha message is unread (never opened). Opening Alpha marks it read.
  const unread0 = hctx.homeChats().find((c) => c.id === 'gc-aaaaaaaaaa');
  check('h8 a message in a room never opened counts as unread on the home row',
    !!unread0 && unread0.unread === 1);
  hctx.switchGroup('gc-aaaaaaaaaa');
  hctx.showChatView();
  check('h9 opening a chat marks its room read (unread badge clears)',
    hctx.roomUnread('gc-aaaaaaaaaa') === 0);
  check('h10 opening a chat switches the view to the chat',
    hctx.currentView === 'chat' && homeApp.doc.getElementById('app').getAttribute('data-view') === 'chat');
  // A message arriving while the chat is open is read on arrival.
  hctx.addMessage(textMsg(hctx, 'mx2', 'arrives while open', 'peer1', { name: 'PeerOne' }));
  check('h11 a message arriving while its chat is open never shows an unread badge',
    hctx.roomUnread('gc-aaaaaaaaaa') === 0);
  // The same message arriving while on home DOES count (the fake
  // clock must advance past the read mark, or the timestamps tie).
  hctx.showHome();
  homeApp.tick(1000);
  hctx.addMessage(textMsg(hctx, 'mx3', 'arrives while on home', 'peer1', { name: 'PeerOne' }));
  check('h12 a message arriving while on the home list counts as unread',
    hctx.roomUnread('gc-aaaaaaaaaa') === 1);
  hctx.showChatView();
  check('h13 returning to the chat clears the unread count again',
    hctx.roomUnread('gc-aaaaaaaaaa') === 0);

  // ------------------------------------------------ home: view switching + browser back
  const navApp = loadApp({ withHistory: true, withWindowEvents: true });
  const nctx = navApp.ctx;
  nctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); nctx.switchGroup('gc-aaaaaaaaaa');
  nctx.showChatView();
  check('h14 opening a chat pushes one history state (browser back returns home)',
    navApp.ctx.history && navApp.ctx.history.length === 2 && nctx.currentView === 'chat');
  nctx.history.back();
  check('h15 browser back from a chat shows the home list',
    nctx.currentView === 'home' && navApp.doc.getElementById('app').getAttribute('data-view') === 'home');
  nctx.showChatView();
  nctx.goHome();
  check('h16 the header back arrow returns to the home list',
    nctx.currentView === 'home');
  check('h17 the header back arrow exists in the chat header',
    !!nctx.$('chatBackBtn'));

  // ------------------------------------------------ DM: room derivation
  const PUB_A = 'aa'.repeat(32), PUB_B = 'bb'.repeat(32);
  check('d1 dmRoomId is symmetric (both sides derive the same room)',
    hctx.dmRoomId(PUB_A, PUB_B) === hctx.dmRoomId(PUB_B, PUB_A));
  check('d2 dmRoomId is deterministic and looks like a DM id',
    hctx.dmRoomId(PUB_A, PUB_B) === 'dm-' + PUB_A.slice(0, 24) + '-' + PUB_B.slice(0, 24));
  check('d3 dmRoomId rejects bad keys and DMing yourself',
    hctx.dmRoomId(PUB_A, PUB_A) === null && hctx.dmRoomId(PUB_A, 'not-a-key') === null && hctx.dmRoomId('', PUB_B) === null);
  const alice = makeMember();
  const bob = makeMember();
  check('d4 two real members derive the same DM room id from their pubkeys',
    alice.ctx.dmRoomId(alice.pub, bob.pub) === bob.ctx.dmRoomId(alice.pub, bob.pub) &&
    alice.ctx.dmRoomId(alice.pub, bob.pub).indexOf('dm-') === 0);

  // ------------------------------------------------ DM: open, encrypt, isolate
  check('e0 Alice and Bob boot E2EE', (await bootMember(alice)) === true && (await bootMember(bob)) === true);
  // Each side learns the other's device id + pubkey (as a presence
  // heartbeat in a shared group would teach it).
  alice.ctx.E2EE.noteMemberPub(bob.ctx.myId, bob.pub);
  bob.ctx.E2EE.noteMemberPub(alice.ctx.myId, alice.pub);
  alice.ctx.peers[bob.ctx.myId] = { name: bob.ctx.myName, lastSeen: alice.ctx.Date.now(), code: 'BOB1', country: 'in', photo: '' };
  bob.ctx.peers[alice.ctx.myId] = { name: alice.ctx.myName, lastSeen: bob.ctx.Date.now(), code: 'ALI1', country: 'de', photo: '' };
  const dmId = alice.ctx.dmRoomId(alice.pub, bob.pub);
  const openedA = alice.ctx.switchDM(bob.pub);
  check('d5 switchDM opens the derived DM room', openedA && alice.ctx.currentGroupId === dmId);
  check('d6 a DM room is always encrypted (no meta flag needed)',
    alice.ctx.e2eeOn === true);
  check('d7 the DM header shows the peer (name from the member directory)',
    alice.ctx.groupName === bob.ctx.myName);
  const openedB = bob.ctx.switchDM(alice.pub);
  check('d8 the other side lands in the same DM room', openedB && bob.ctx.currentGroupId === dmId);
  // Bundle exchange IN the DM room (onRoomSwitch publishes each side's
  // bundle on the DM keybundle topic; the member map was reset on switch).
  const aBundle = takeOut(alice, dmId + '/keybundle')[0];
  const bBundle = takeOut(bob, dmId + '/keybundle')[0];
  check('d9 both sides publish their key bundle in the DM room',
    !!aBundle && !!bBundle);
  await bob.ctx.E2EE.ingressKeyBundle(aBundle.obj, 'mqtt');
  await alice.ctx.E2EE.ingressKeyBundle(bBundle.obj, 'mqtt');
  await alice.app.flush(); await bob.app.flush();
  // The newcomer rotation is debounced 5s; pump it, then the keydist lands.
  alice.app.tick(6000); await alice.app.flush();
  bob.app.tick(6000); await bob.app.flush();
  const aKeydists = takeOut(alice, dmId + '/keydist');
  const bKeydists = takeOut(bob, dmId + '/keydist');
  check('d10 each side distributes its sender key in the DM room',
    aKeydists.some((k) => k.obj && k.obj.to === bob.pub) && bKeydists.some((k) => k.obj && k.obj.to === alice.pub));
  for (const k of aKeydists) await bob.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  for (const k of bKeydists) await alice.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  await alice.app.flush(); await bob.app.flush();
  // Alice sends in the DM; Bob receives and reads it.
  alice.ctx.sendMessage({ type: 'text', text: 'hello dm, this is secret' });
  alice.app.tick(10); await alice.app.flush();
  const dmOut = takeOut(alice, dmId + '/messages');
  const dmEnv = dmOut.length ? dmOut[dmOut.length - 1].obj : null;
  check('d11 a DM message goes out as a v2 envelope (not plaintext)',
    !!dmEnv && dmEnv.v === 2 && dmEnv.enc === 1 && dmEnv.from === alice.pub &&
    typeof dmEnv.skm === 'string' && dmEnv.skm.length > 10);
  check('d12 the DM plaintext never appears on the wire',
    !!dmEnv && !JSON.stringify(alice.out).includes('hello dm, this is secret'));
  await bob.ctx.E2EE.ingressEnvelope(dmEnv, 'mqtt');
  await bob.app.flush();
  const bobDmMsg = bob.ctx.messages.find((m) => m.text === 'hello dm, this is secret');
  check('d13 Bob decrypts Alice’s DM message (readable, marked encrypted)',
    !!bobDmMsg && bobDmMsg._e2ee === true && bobDmMsg.fromId === alice.ctx.myId);
  // Bob replies; Alice reads it.
  bob.ctx.sendMessage({ type: 'text', text: 'dm reply, also secret' });
  bob.app.tick(1100); await bob.app.flush();
  const dmEnv2 = takeOut(bob, dmId + '/messages').pop().obj;
  await alice.ctx.E2EE.ingressEnvelope(dmEnv2, 'mqtt');
  await alice.app.flush();
  check('d14 the DM works in both directions',
    alice.ctx.messages.some((m) => m.text === 'dm reply, also secret' && m._e2ee === true));
  // Isolation: the DM messages are in the DM room only.
  alice.ctx.switchGroup('gc-aaaaaaaaaa');
  check('d15 a DM message never appears in the group',
    !alice.ctx.messages.some((m) => m.text === 'hello dm, this is secret' || m.text === 'dm reply, also secret'));
  alice.ctx.sendMessage({ type: 'text', text: 'group message, not for the dm' });
  alice.app.tick(1100); await alice.app.flush();
  alice.ctx.switchDM(bob.pub);
  check('d16 a group message never appears in the DM',
    !alice.ctx.messages.some((m) => m.text === 'group message, not for the dm') &&
    alice.ctx.messages.some((m) => m.text === 'hello dm, this is secret'));
  // The DM is on the home list, with the peer's name, code and flag.
  alice.ctx.showHome();
  const dmRow = homeRows({ doc: alice.app.doc }).find((r) => r.getAttribute('data-kind') === 'dm');
  check('d17 the DM appears on the home list next to groups, with the peer’s code',
    !!dmRow && dmRow.textContent.includes(bob.ctx.myName));
  check('d18 the DM home row carries the peer’s flag',
    !!dmRow && dmRow.innerHTML.includes('flags.svg#flag-in'));

  // ------------------------------------------------ B-9: DM pending re-send on entry + retry timer
  // Alice sends a first DM message while Bob's bundle is unknown, so
  // it is marked pending. Bob's bundle then arrives via the
  // BACKGROUND subscription (which records it without re-sending),
  // and Alice re-enters the DM: the entry-time re-send must go out
  // now, not only when the bundle arrives in the open room.
  alice.ctx.switchDM(bob.pub);
  delete alice.ctx.E2EE.members()[bob.pub]; // Bob's bundle unknown again
  alice.ctx.sendMessage({ type: 'text', text: 'pending one, entry heals it' });
  alice.app.tick(1100); await alice.app.flush();
  const m1 = alice.ctx.messages.find((m) => m.text === 'pending one, entry heals it');
  check('r9a a first DM message sent while the peer is unknown is marked pending',
    !!m1 && alice.ctx.dmPendingIds(dmId).includes(m1.id));
  alice.ctx.switchGroup('gc-aaaaaaaaaa');
  await alice.ctx.E2EE.ingressKeyBundleBackground(bBundle.obj, 'mqtt'); // Bob learned in the background
  await alice.app.flush();
  takeOut(alice); // drain everything so the entry-time re-send is the only envelope
  alice.ctx.switchDM(bob.pub);
  await alice.app.flush();
  const entryEnv = takeOut(alice, dmId + '/messages').map((e) => e.obj).find((o) => o && o.id === m1.id);
  check('r9b re-entering the DM re-sends the pending message (same id, encrypted)',
    !!entryEnv && entryEnv.v === 2 && entryEnv.enc === 1);
  check('r9c the pending id is dropped once the re-send goes out',
    !alice.ctx.dmPendingIds(dmId).includes(m1.id));
  // Now the timer half: transports down, so the entry-time re-send
  // fails and the id stays pending; the 30s timer retries it once
  // the transports recover, then stops.
  delete alice.ctx.E2EE.members()[bob.pub];
  const pub0 = alice.ctx.publish;
  alice.ctx.publish = () => false; // both legs down: publishEnvelope can never succeed
  alice.ctx.sendMessage({ type: 'text', text: 'pending two, timer heals it' });
  alice.app.tick(1100); await alice.app.flush();
  const m2 = alice.ctx.messages.find((m) => m.text === 'pending two, timer heals it');
  check('r9d a second pending message is marked while the peer is unknown',
    !!m2 && alice.ctx.dmPendingIds(dmId).includes(m2.id));
  await alice.ctx.E2EE.ingressKeyBundleBackground(bBundle.obj, 'mqtt');
  await alice.app.flush();
  alice.ctx.switchGroup('gc-aaaaaaaaaa');
  // NOTE: the group switch wipes in-memory member state, so the
  // background-learned bundle must arrive AFTER it (as it would
  // live, on the background subscription) — otherwise the entry
  // gate rightly sees an unknown peer and keeps the backstop.
  await alice.ctx.E2EE.ingressKeyBundleBackground(bBundle.obj, 'mqtt');
  await alice.app.flush();
  takeOut(alice);
  alice.ctx.switchDM(bob.pub);
  await alice.app.flush();
  check('r9e with the transports down the entry-time re-send fails and the id stays pending',
    alice.ctx.dmPendingIds(dmId).includes(m2.id) &&
    !takeOut(alice, dmId + '/messages').some((e) => e.obj && e.obj.id === m2.id));
  alice.ctx.publish = pub0; // transports recover
  alice.app.tick(30000); await alice.app.flush();
  const timerEnv = takeOut(alice, dmId + '/messages').map((e) => e.obj).find((o) => o && o.id === m2.id);
  check('r9f the 30s retry timer re-sends the pending message once the transports recover',
    !!timerEnv && timerEnv.v === 2 && timerEnv.enc === 1);
  check('r9g the pending id is dropped after the timer’s re-send',
    !alice.ctx.dmPendingIds(dmId).includes(m2.id));
  takeOut(alice);
  alice.app.tick(30000); await alice.app.flush();
  check('r9h with nothing pending the timer stops (no further re-send)',
    !takeOut(alice, dmId + '/messages').some((e) => e.obj && e.obj.id === m2.id));
  // The re-sent messages actually arrive: Bob reads both.
  await bob.ctx.E2EE.ingressEnvelope(entryEnv, 'mqtt');
  await bob.ctx.E2EE.ingressEnvelope(timerEnv, 'mqtt');
  await bob.app.flush();
  check('r9i Bob reads both re-sent messages (same ids, no duplicates)',
    bob.ctx.messages.filter((m) => m.text === 'pending one, entry heals it').length === 1 &&
    bob.ctx.messages.filter((m) => m.text === 'pending two, timer heals it').length === 1);

  // ------------------------------------------------ DM: personal chat link deep link
  const bobPubHex = bob.pub;
  const linkApp = loadApp({
    locationHash: '#d=' + bobPubHex,
    seedLocalStorage: { gc_nostr_sk: Buffer.from(alice.sk).toString('hex') },
  });
  check('d19 opening a personal chat link (#d=<pubkey>) boots straight into that DM',
    linkApp.ctx.currentGroupId === linkApp.ctx.dmRoomId(linkApp.ctx.myNostrPub(), bobPubHex) &&
    linkApp.ctx.currentView === 'chat');
  check('d20 the DM link for a member is a #d= link',
    linkApp.ctx.dmLinkFor(bobPubHex).includes('#d=' + bobPubHex));
  const badLinkApp = loadApp({ locationHash: '#d=not-a-key' });
  check('d21 a malformed personal chat link lands on home with no room bound, not a phantom DM',
    badLinkApp.ctx.currentView === 'home' && badLinkApp.ctx.currentGroupId === ''); /* phase 1 */

  // ------------------------------------------------ background (multi-room) subscription (2 Dec 2026)
  // The app used to subscribe to ONE room at a time: a DM sent to a
  // room the recipient was not viewing could never arrive live on
  // either transport (live 2 Dec 2026, 12:36). The device now stays
  // subscribed to every room it belongs to, and events are routed by
  // their #g room tag — never applied to the room open now.
  function nostrEvFor(ctx, roomTag, chan, obj, sk) {
    return finalizeEvent({ kind: 1, created_at: Math.floor(ctx.Date.now() / 1000), tags: [['g', roomTag], ['c', chan]], content: JSON.stringify(obj) }, sk);
  }
  // Bob leaves the DM for the group; Alice sends another DM message.
  // (Mark the DM read first: the harness DM flow never called
  // showChatView, so the earlier DM message would otherwise still
  // count as unread — in the real app the open chat marks it read.)
  bob.ctx.markRoomRead(dmId);
  bob.ctx.switchGroup('gc-aaaaaaaaaa');
  check('bg0 Bob is back in the group, DM entry kept',
    bob.ctx.currentGroupId === 'gc-aaaaaaaaaa' && !!bob.ctx.dmEntryByRoom(dmId));
  alice.app.tick(60000); bob.app.tick(60000);
  alice.ctx.sendMessage({ type: 'text', text: 'background dm hello' });
  alice.app.tick(10); await alice.app.flush();
  const bgEnv = takeOut(alice, dmId + '/messages').pop().obj;
  await bob.ctx.handleNostrEvent(nostrEvFor(bob.ctx, dmId, 'messages', bgEnv, alice.sk));
  await bob.app.flush();
  const bobDmStored = JSON.parse(bob.app.ls('gc_msgs_v1:' + dmId) || '[]');
  check('bg1 a DM sent to a room the recipient is not viewing arrives in that room’s stored history',
    bobDmStored.some((m) => m.text === 'background dm hello' && m._e2ee === true),
    JSON.stringify(bobDmStored.map((m) => m.text)));
  check('bg2 the background DM never leaks into the room open now',
    !bob.ctx.messages.some((m) => m.text === 'background dm hello'));
  check('bg3 the background DM counts as unread on the home list',
    bob.ctx.roomUnread(dmId) === 1);
  check('bg4 the DM entry is on the home list with the background message',
    bob.ctx.homeChats().some((c) => c.id === dmId));
  // A plaintext message for another joined group, while Bob sits in X.
  bob.ctx.groups.push({ id: 'gc-testgroup1', name: 'Test Group', logo: '', joinedAt: 0 });
  bob.ctx.saveGroups();
  const bgGroupMsg = textMsg(bob.ctx, 'bg-g1', 'hello background group', 'peer9', { name: 'PeerNine' });
  await bob.ctx.handleNostrEvent(nostrEvFor(bob.ctx, 'gc-testgroup1', 'messages', bgGroupMsg, alice.sk));
  await bob.app.flush();
  const bgGroupStored = JSON.parse(bob.app.ls('gc_msgs_v1:gc-testgroup1') || '[]');
  check('bg5 a message for another joined group lands in that group’s stored history, not the open room',
    bgGroupStored.some((m) => m.id === 'bg-g1') && !bob.ctx.messages.some((m) => m.id === 'bg-g1'));
  // A meta event for the background group must merge into THAT room's
  // saved meta — and must never rename the room open now (the H1/H2
  // root cause: handleNostrEvent used to apply any event to the
  // current room regardless of its #g tag).
  const metaTs = bob.ctx.Date.now();
  const nameBeforeMeta = bob.ctx.groupName;
  await bob.ctx.handleNostrEvent(nostrEvFor(bob.ctx, 'gc-testgroup1', 'meta', { name: 'Renamed Group', logo: '', ts: metaTs, nameTs: metaTs, logoTs: metaTs }, alice.sk));
  await bob.app.flush();
  check('bg6 a foreign-room meta event never renames the room open now',
    bob.ctx.groupName === nameBeforeMeta, 'groupName=' + bob.ctx.groupName);
  const savedMeta = JSON.parse(bob.app.ls('gc_meta_v1:gc-testgroup1') || 'null');
  check('bg7 the foreign-room meta merges into that room’s own saved meta',
    !!savedMeta && savedMeta.name === 'Renamed Group', JSON.stringify(savedMeta));
  check('bg8 the home list shows the background room’s real name (never the open room’s)',
    bob.ctx.homeChats().find((c) => c.id === 'gc-testgroup1').name === 'Renamed Group');
  await bob.ctx.handleNostrEvent(nostrEvFor(bob.ctx, 'gc-stranger', 'meta', { name: 'Evil Rename', ts: metaTs, nameTs: metaTs }, alice.sk));
  await bob.app.flush();
  check('bg9 a meta event for a room I do not belong to is dropped',
    bob.ctx.groupName === nameBeforeMeta && !bob.ctx.homeChats().some((c) => c.id === 'gc-stranger') && !bob.app.ls('gc_meta_v1:gc-stranger'));
  // The subscription set itself: DM room + inbox on both transports.
  check('bg10 the MQTT topic set covers the DM room (background subscription)',
    bob.ctx.desiredMqttTopics().includes(dmId + '/messages') && bob.ctx.desiredMqttTopics().includes(dmId + '/keydist'));
  check('bg11 the Nostr filters cover the DM room as a background room',
    bob.ctx.nostrFilters().some((f) => f['#c'][0] === 'messages' && f['#g'].includes(dmId)));
  check('bg12 the Nostr filters include my DM inbox',
    bob.ctx.nostrFilters().some((f) => f['#c'][0] === 'dmhello' && f['#g'][0] === 'dm-inbox-' + bob.pub.slice(0, 24)));
  // DM hello / discovery: Carol has never met Alice. Alice's hello on
  // Carol's inbox creates the DM entry — without it, a first DM could
  // never arrive, because Carol is not subscribed to a DM room she
  // has no entry for.
  const carol = makeMember();
  check('bg13 Carol boots E2EE', (await bootMember(carol)) === true);
  const carolDmId = carol.ctx.dmRoomId(carol.pub, alice.pub);
  const hello = { v: 1, from: alice.pub, fromId: alice.ctx.myId, name: alice.ctx.myName, code: 'ALI1', country: 'de', room: carolDmId, ts: carol.ctx.Date.now() };
  await carol.ctx.handleNostrEvent(nostrEvFor(carol.ctx, 'dm-inbox-' + carol.pub.slice(0, 24), 'dmhello', hello, alice.sk));
  await carol.app.flush();
  check('bg14 a DM hello on my inbox creates the DM entry (discovery)',
    !!carol.ctx.dmEntryByRoom(carolDmId) && carol.ctx.homeChats().some((c) => c.id === carolDmId && c.name === alice.ctx.myName));
  // A stale (replayed) hello must never create an entry — otherwise
  // leaving a DM would resurrect it on the next subscribe.
  const dave = makeMember();
  check('bg13b Dave boots E2EE', (await bootMember(dave)) === true);
  const daveDmId = dave.ctx.dmRoomId(dave.pub, alice.pub);
  const staleHello = { v: 1, from: alice.pub, fromId: alice.ctx.myId, name: alice.ctx.myName, code: 'ALI1', country: 'de', room: daveDmId, ts: dave.ctx.Date.now() - 25 * 3600 * 1000 };
  await dave.ctx.handleNostrEvent(nostrEvFor(dave.ctx, 'dm-inbox-' + dave.pub.slice(0, 24), 'dmhello', staleHello, alice.sk));
  await dave.app.flush();
  check('bg15 a stale (replayed) hello never creates a DM entry', !dave.ctx.dmEntryByRoom(daveDmId));

  // ------------------------------------------------ DM header resolves the peer (2 Dec 2026)
  // Live 2 Dec 2026: the DM header showed "Someone" with a generic
  // "S" avatar even though the peer's name was known — the home list
  // and the bubble both had it. The header now re-resolves from the
  // peer's first message (and from the mapping a v2 envelope
  // establishes on decrypt).
  dave.ctx.E2EE.noteMemberPub(alice.ctx.myId, alice.pub);
  alice.ctx.E2EE.noteMemberPub(dave.ctx.myId, dave.pub);
  const openedDave = dave.ctx.switchDM(alice.pub);
  check('dh1 opening a DM with an unseen peer shows "Someone" until their name arrives',
    openedDave && dave.ctx.groupName === 'Someone');
  alice.ctx.switchDM(dave.pub);
  const dBundle = takeOut(dave, daveDmId + '/keybundle')[0];
  const aBundle2 = takeOut(alice, daveDmId + '/keybundle')[0];
  check('dh1b both sides publish their bundle in Dave’s DM room', !!dBundle && !!aBundle2);
  await dave.ctx.E2EE.ingressKeyBundle(aBundle2.obj, 'mqtt');
  await alice.ctx.E2EE.ingressKeyBundle(dBundle.obj, 'mqtt');
  await dave.app.flush(); await alice.app.flush();
  dave.app.tick(6000); await dave.app.flush();
  alice.app.tick(6000); await alice.app.flush();
  for (const k of takeOut(dave, daveDmId + '/keydist')) await alice.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  for (const k of takeOut(alice, daveDmId + '/keydist')) await dave.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  await dave.app.flush(); await alice.app.flush();
  alice.ctx.sendMessage({ type: 'text', text: 'hello dave, first dm' });
  alice.app.tick(10); await alice.app.flush();
  const daveEnv = takeOut(alice, daveDmId + '/messages').pop().obj;
  await dave.ctx.handleNostrEvent(nostrEvFor(dave.ctx, daveDmId, 'messages', daveEnv, alice.sk));
  await dave.app.flush();
  check('dh2 the DM header shows the peer’s name once their first message arrives',
    dave.ctx.groupName === alice.ctx.myName, 'groupName=' + dave.ctx.groupName);
  // Same header, resolved at switch time from stored history.
  const erin = makeMember();
  check('dh3 Erin boots E2EE', (await bootMember(erin)) === true);
  const erinDmId = erin.ctx.dmRoomId(erin.pub, alice.pub);
  erin.ctx.localStorage.setItem('gc_msgs_v1:' + erinDmId, JSON.stringify([
    { type: 'text', v: 1, id: 'erin-m1', fromId: alice.ctx.myId, name: alice.ctx.myName, ts: erin.ctx.Date.now(), text: 'hi erin' },
  ]));
  erin.ctx.switchDM(alice.pub);
  check('dh4 the DM header shows the peer’s name from stored history on open',
    erin.ctx.groupName === alice.ctx.myName, 'groupName=' + erin.ctx.groupName);

  // ------------------------------------------------ DM hello fills the opener's entry (3 Dec 2026)
  // Live 3 Dec 2026: a fresh browser opening a #d= link saw "Someone" —
  // the opener creates the entry at boot with no name, and the peer's
  // return hello was dropped by handleDmHello's early return for an
  // existing entry, so the name only arrived with the peer's first
  // message. The hello's profile now merges into an existing entry,
  // filling only fields not yet known.
  const henry = makeMember();
  const ivy = makeMember();
  check('dh5 Henry and Ivy boot E2EE', (await bootMember(henry)) === true && (await bootMember(ivy)) === true);
  const henryDmId = henry.ctx.dmRoomId(henry.pub, ivy.pub);
  const openedHenry = henry.ctx.switchDM(ivy.pub);
  check('dh5a opening a DM with an unseen peer shows "Someone" (entry exists, no name yet)',
    openedHenry && henry.ctx.groupName === 'Someone' && !!henry.ctx.dmEntryByRoom(henryDmId) && !henry.ctx.dmEntryByRoom(henryDmId).name,
    'groupName=' + henry.ctx.groupName);
  // Ivy learns of Henry from his hello (entry created, Henry's name in it).
  const henryHello = { v: 1, from: henry.pub, fromId: henry.ctx.myId, name: henry.ctx.myName, code: 'HEN1', country: 'gb', room: henryDmId, ts: ivy.ctx.Date.now() };
  await ivy.ctx.handleNostrEvent(nostrEvFor(ivy.ctx, 'dm-inbox-' + ivy.pub.slice(0, 24), 'dmhello', henryHello, henry.sk));
  await ivy.app.flush();
  check('dh5b the peer’s hello creates their entry with the sender’s name',
    !!ivy.ctx.dmEntryByRoom(henryDmId) && ivy.ctx.dmEntryByRoom(henryDmId).name === henry.ctx.myName,
    JSON.stringify(ivy.ctx.dmEntryByRoom(henryDmId)));
  // Ivy's side creates its entry, which sends a hello back to Henry —
  // deliver it, and Henry's existing entry gains Ivy's name.
  const ivyHellos = hellosOut(ivy);
  check('dh5c the peer sends a hello back on entry creation', ivyHellos.length >= 1,
    JSON.stringify(ivyHellos.map((h) => h.via)));
  const ivyMqttHello = ivyHellos.find((it) => it.via === 'mqtt');
  const ivyHelloObj = ivyMqttHello ? ivyMqttHello.obj : JSON.parse(ivyHellos[0].ev.content);
  await henry.ctx.handleNostrEvent(nostrEvFor(henry.ctx, 'dm-inbox-' + henry.pub.slice(0, 24), 'dmhello', ivyHelloObj, ivy.sk));
  await henry.app.flush();
  const henryEntry = henry.ctx.dmEntryByRoom(henryDmId);
  check('dh5d the return hello fills the opener’s entry with the peer’s name and code',
    !!henryEntry && henryEntry.name === ivy.ctx.myName && henryEntry.code === ivyHelloObj.code,
    JSON.stringify(henryEntry));
  check('dh5e the DM header shows the peer’s name once the return hello lands',
    henry.ctx.groupName === ivy.ctx.myName, 'groupName=' + henry.ctx.groupName);
  // A later hello with a different name must never overwrite the known one.
  const renamedHello = { v: 1, from: ivy.pub, fromId: ivy.ctx.myId, name: 'Renamed Ivy', code: 'ZZZ9', country: 'fr', room: henryDmId, ts: henry.ctx.Date.now() };
  await henry.ctx.handleNostrEvent(nostrEvFor(henry.ctx, 'dm-inbox-' + henry.pub.slice(0, 24), 'dmhello', renamedHello, ivy.sk));
  await henry.app.flush();
  check('dh5f a later hello never overwrites a known name/code',
    henry.ctx.dmEntryByRoom(henryDmId).name === ivy.ctx.myName && henry.ctx.dmEntryByRoom(henryDmId).code === ivyHelloObj.code,
    JSON.stringify(henry.ctx.dmEntryByRoom(henryDmId)));
  // A stale (replayed) hello changes nothing on an existing entry either.
  const staleHello2 = { v: 1, from: ivy.pub, fromId: ivy.ctx.myId, name: 'Stale Ivy', code: 'STL1', country: 'de', room: henryDmId, ts: henry.ctx.Date.now() - 25 * 3600 * 1000 };
  await henry.ctx.handleNostrEvent(nostrEvFor(henry.ctx, 'dm-inbox-' + henry.pub.slice(0, 24), 'dmhello', staleHello2, ivy.sk));
  await henry.app.flush();
  check('dh5g a stale hello leaves an existing entry untouched',
    henry.ctx.dmEntryByRoom(henryDmId).name === ivy.ctx.myName && henry.ctx.dmEntryByRoom(henryDmId).code === ivyHelloObj.code,
    JSON.stringify(henry.ctx.dmEntryByRoom(henryDmId)));

  // ------------------------------------------------ DM "Someone" header: ask + answer (Dec 2026)
  // The one remaining rough edge: a peer never seen by this device
  // — no hello, profile, presence or message — still showed
  // "Someone" in the DM header until first contact. switchDM
  // flushed pending hellos, but a hello sent earlier this session
  // was never re-sent (24h throttle), and a peer who already had
  // an entry never answered a hello at all (handleDmHello merged
  // it and sent nothing back). Now opening a DM with an unresolved
  // name sends a hello (the nudge), and a hello received for an
  // existing entry is answered with one (the reply) — both
  // rate-limited to one hello per peer per minute, so the exchange
  // ends after one round trip.
  const sam = makeMember();
  const tara = makeMember();
  check('sm0 Sam and Tara boot E2EE', (await bootMember(sam)) === true && (await bootMember(tara)) === true);
  sam.ctx.nostrPool = {};
  tara.ctx.nostrPool = {};
  const samDmId = sam.ctx.dmRoomId(sam.pub, tara.pub);
  // Both sides open the DM: each creates an entry with no name and
  // sends a hello. Clear the outboxes so the checks below count
  // only what the nudge/reply send.
  sam.ctx.switchDM(tara.pub);
  await sam.app.flush();
  tara.ctx.switchDM(sam.pub);
  await tara.app.flush();
  check('sm1a0 setup: both sides show "Someone" (entries exist, no names yet)',
    sam.ctx.groupName === 'Someone' && tara.ctx.groupName === 'Someone' &&
    !sam.ctx.dmEntryByRoom(samDmId).name && !tara.ctx.dmEntryByRoom(samDmId).name,
    'sam=' + sam.ctx.groupName + ' tara=' + tara.ctx.groupName);
  sam.out.length = 0; tara.out.length = 0;
  // sm1a: a minute later, re-opening the DM with the name still
  // unresolved sends a fresh hello on both legs — the old build
  // sends nothing here (legs sent this session, 24h throttle).
  sam.app.tick(61000); tara.app.tick(61000);
  sam.ctx.switchDM(tara.pub);
  await sam.app.flush();
  const samNudge = hellosOut(sam);
  check('sm1a re-opening a DM with an unresolved peer sends a fresh hello on both legs',
    samNudge.length === 2 &&
    samNudge.some((it) => it.via === 'mqtt' && it.topic === 'dm-inbox/' + tara.pub.slice(0, 24) + '/hello') &&
    samNudge.some((it) => it.via === 'nostr-ev'),
    JSON.stringify(samNudge.map((it) => it.via)));
  // sm1c: Tara already has an entry for Sam, so Sam's hello used to
  // be merged and never answered. Deliver it — Tara must reply.
  const samHello = { v: 1, from: sam.pub, fromId: sam.ctx.myId, name: sam.ctx.myName, code: 'SAM1', country: 'gb', room: samDmId, ts: tara.ctx.Date.now() };
  await tara.ctx.handleNostrEvent(nostrEvFor(tara.ctx, 'dm-inbox-' + tara.pub.slice(0, 24), 'dmhello', samHello, sam.sk));
  await tara.app.flush();
  check('sm1c the peer replies to a hello when it already has an entry',
    hellosOut(tara).length === 2 &&
    hellosOut(tara).some((it) => it.via === 'mqtt' && it.topic === 'dm-inbox/' + sam.pub.slice(0, 24) + '/hello') &&
    hellosOut(tara).some((it) => it.via === 'nostr-ev'),
    JSON.stringify(hellosOut(tara).map((it) => it.via)));
  check('sm1c2 the replying peer learned the sender’s name from the hello',
    tara.ctx.dmEntryByRoom(samDmId).name === sam.ctx.myName,
    JSON.stringify(tara.ctx.dmEntryByRoom(samDmId)));
  // sm1d: deliver Tara's reply to Sam — his entry and header resolve.
  const taraMqttHello = hellosOut(tara).find((it) => it.via === 'mqtt');
  const taraHelloObj = taraMqttHello ? taraMqttHello.obj : null;
  check('sm1d setup: Tara’s reply hello exists to deliver', !!taraHelloObj);
  if (taraHelloObj) {
    await sam.ctx.handleNostrEvent(nostrEvFor(sam.ctx, 'dm-inbox-' + sam.pub.slice(0, 24), 'dmhello', taraHelloObj, tara.sk));
    await sam.app.flush();
  }
  check('sm1d the reply hello resolves the opener’s entry and header (no "Someone")',
    !!taraHelloObj && sam.ctx.dmEntryByRoom(samDmId).name === tara.ctx.myName && sam.ctx.groupName === tara.ctx.myName,
    'groupName=' + sam.ctx.groupName + ' entry=' + JSON.stringify(sam.ctx.dmEntryByRoom(samDmId)));
  // sm1h: the home list shows exactly one row for the DM, with the resolved name.
  check('sm1h after the reply the home list shows one row for the DM with the peer’s name',
    sam.ctx.homeChats().filter((c) => c.id === samDmId).length === 1 &&
    sam.ctx.homeChats().find((c) => c.id === samDmId).name === tara.ctx.myName,
    JSON.stringify(sam.ctx.homeChats().filter((c) => c.id === samDmId).map((c) => c.name)));
  // sm1e: the exchange ends after one round trip — Sam's hello went
  // out a minute ago at most, so Tara's reply triggers no answer
  // back from him (his window is still fresh).
  check('sm1e the exchange ends after one round trip — no answer back to the reply',
    hellosOut(sam).length === 2, 'hellos=' + hellosOut(sam).length);
  // sm1b: with the name known, re-opening sends no hello at all.
  sam.out.length = 0;
  sam.app.tick(61000);
  sam.ctx.switchDM(tara.pub);
  await sam.app.flush();
  check('sm1b re-opening a DM with a known peer name sends no hello',
    hellosOut(sam).length === 0, JSON.stringify(hellosOut(sam).map((it) => it.via)));
  // sm1i: re-opening does not duplicate the home row either.
  check('sm1i re-opening the DM leaves exactly one home row for it',
    sam.ctx.homeChats().filter((c) => c.id === samDmId).length === 1);
  // sm1f: a stale hello triggers no reply and leaves the entry untouched.
  const uma = makeMember();
  const vic = makeMember();
  check('sm1f0 Uma and Vic boot E2EE', (await bootMember(uma)) === true && (await bootMember(vic)) === true);
  uma.ctx.switchDM(vic.pub);
  await uma.app.flush();
  uma.out.length = 0;
  const staleVic = { v: 1, from: vic.pub, fromId: vic.ctx.myId, name: vic.ctx.myName, code: 'VIC1', country: 'fr', room: uma.ctx.dmRoomId(uma.pub, vic.pub), ts: uma.ctx.Date.now() - 25 * 3600 * 1000 };
  await uma.ctx.handleNostrEvent(nostrEvFor(uma.ctx, 'dm-inbox-' + uma.pub.slice(0, 24), 'dmhello', staleVic, vic.sk));
  await uma.app.flush();
  check('sm1f a stale hello triggers no reply and leaves the entry nameless',
    hellosOut(uma).length === 0 && !uma.ctx.dmEntryByRoom(uma.ctx.dmRoomId(uma.pub, vic.pub)).name,
    JSON.stringify(hellosOut(uma).map((it) => it.via)));
  // sm1g: opening a DM with the transports down sends no hello and does not crash.
  const walt = makeMember();
  const xena = makeMember();
  check('sm1g0 Walt and Xena boot E2EE', (await bootMember(walt)) === true && (await bootMember(xena)) === true);
  takeTransportsDown(walt);
  const waltOpened = walt.ctx.switchDM(xena.pub);
  await walt.app.flush();
  const waltOpenedAgain = walt.ctx.switchDM(xena.pub);
  await walt.app.flush();
  check('sm1g opening a DM with the transports down sends no hello and does not crash',
    waltOpened && waltOpenedAgain && hellosOut(walt).length === 0,
    JSON.stringify(hellosOut(walt).map((it) => it.via)));
  // sm1j: wiring — the nudge lives in switchDM, the reply in handleDmHello.
  const someoneSrc = extractScript();
  const switchDmAt2 = someoneSrc.indexOf('function switchDM');
  const leaveDmAt2 = someoneSrc.indexOf('function leaveDM', switchDmAt2);
  check('sm1j opening a DM calls the unresolved-name nudge',
    switchDmAt2 >= 0 && leaveDmAt2 > switchDmAt2 && someoneSrc.slice(switchDmAt2, leaveDmAt2).includes('nudgeDmHello('));
  const helloAt = someoneSrc.indexOf('function handleDmHello');
  const createGroupAt = someoneSrc.indexOf('function createGroup', helloAt);
  check('sm1j2 a hello for an existing entry is answered with a reply hello',
    helloAt >= 0 && createGroupAt > helloAt && someoneSrc.slice(helloAt, createGroupAt).includes('replyDmHello('));

  // ------------------------------------------------ DM hello reliability (2 Dec 2026)
  // Live 2 Dec 2026, 16:20–16:24: a DM hello sent exactly once, when
  // the entry was created, was silently dropped — on a fresh #d=
  // deep-link load the entry is created at boot, before MQTT connects
  // (7–21s) and before any relay connects, so neither leg ever left
  // the device (zero dmhello events for the recipient's inbox on
  // either relay) and the recipient's home list never gained the
  // entry. Hellos are now queued per leg and flushed when each
  // transport becomes ready; a leg only counts as sent once its
  // publish is confirmed, and the hello is rebuilt at flush time so
  // its ts is always fresh. (A hello older than 24h is still
  // ignored by handleDmHello — bg15 above already proves that, so
  // it is not re-tested here.)
  // How these tests drive the transport-ready path: the harness
  // never runs the real mqttConnect/nostrConnect (no mqtt library,
  // no SimplePool), so the tests toggle the transport stubs
  // (client.connected, nostrPool, the publish stubs) and call
  // ctx.flushPendingHellos() directly — the same function the MQTT
  // on('connect') handler, onNostrRelayReady and switchDM call.
  // hr8 below statically checks those three call sites exist.
  const frank = makeMember();
  const grace = makeMember();
  check('hr0 Frank and Grace boot E2EE', (await bootMember(frank)) === true && (await bootMember(grace)) === true);
  takeTransportsDown(frank);
  const frankDmId = frank.ctx.dmRoomId(frank.pub, grace.pub);
  const openedFrank = frank.ctx.switchDM(grace.pub);
  check('hr1 a DM opened while the transports are down still creates the entry — but NO hello leaves the device',
    openedFrank && !!frank.ctx.dmEntryByRoom(frankDmId) && hellosOut(frank).length === 0,
    JSON.stringify(hellosOut(frank)));
  // Let the failed Nostr attempt's promise settle (it clears the
  // in-flight mark — the leg is owed again, not sent).
  await frank.app.flush();
  check('hr1b both hello legs are owed after the failed send',
    JSON.stringify(frank.ctx.helloLegsOwed(grace.pub)) === JSON.stringify({ mqtt: true, nostr: true }),
    JSON.stringify(frank.ctx.helloLegsOwed(grace.pub)));
  // MQTT comes up 60s later: the queued hello goes out, re-stamped.
  bringMqttUp(frank);
  frank.app.tick(60000);
  frank.ctx.flushPendingHellos();
  await frank.app.flush();
  const frankMqttHellos = hellosOut(frank).filter((it) => it.via === 'mqtt');
  check('hr2 the queued hello is flushed when MQTT comes up',
    frankMqttHellos.length === 1 && frankMqttHellos[0].topic === 'dm-inbox/' + grace.pub.slice(0, 24) + '/hello' &&
    frankMqttHellos[0].obj.room === frankDmId && frankMqttHellos[0].obj.from === frank.pub,
    JSON.stringify(frankMqttHellos.map((h) => h.topic)));
  check('hr2b the flushed hello carries a fresh ts (stamped at flush, not at entry creation)',
    frankMqttHellos.length === 1 && frankMqttHellos[0].obj.ts === frank.ctx.Date.now(),
    'ts=' + (frankMqttHellos[0] && frankMqttHellos[0].obj.ts) + ' now=' + frank.ctx.Date.now());
  check('hr2c after the MQTT flush only the Nostr leg is still owed',
    JSON.stringify(frank.ctx.helloLegsOwed(grace.pub)) === JSON.stringify({ mqtt: false, nostr: true }),
    JSON.stringify(frank.ctx.helloLegsOwed(grace.pub)));
  // A relay comes up: the Nostr leg follows, also re-stamped.
  bringNostrUp(frank);
  frank.ctx.flushPendingHellos();
  await frank.app.flush();
  const frankNostrHellos = hellosOut(frank).filter((it) => it.via === 'nostr-ev');
  check('hr3 the queued hello is flushed when a Nostr relay comes up',
    frankNostrHellos.length === 1 &&
    frankNostrHellos[0].ev.tags.some((t) => t[0] === 'g' && t[1] === 'dm-inbox-' + grace.pub.slice(0, 24)) &&
    frankNostrHellos[0].ev.tags.some((t) => t[0] === 'c' && t[1] === 'dmhello') &&
    JSON.parse(frankNostrHellos[0].ev.content).room === frankDmId,
    JSON.stringify(frankNostrHellos.map((h) => h.ev.tags)));
  check('hr3b after the Nostr flush no hello leg is owed anymore',
    JSON.stringify(frank.ctx.helloLegsOwed(grace.pub)) === JSON.stringify({ mqtt: false, nostr: false }),
    JSON.stringify(frank.ctx.helloLegsOwed(grace.pub)));
  // The flushed hello is a real, well-formed hello: delivered to
  // Grace's inbox it creates her DM entry with Frank's name/code.
  grace.app.tick(60000);
  await grace.ctx.handleNostrEvent(nostrEvFor(grace.ctx, 'dm-inbox-' + grace.pub.slice(0, 24), 'dmhello', frankMqttHellos[0].obj, frank.sk));
  await grace.app.flush();
  check('hr3c the flushed hello creates the receiver’s DM entry with the sender’s name',
    !!grace.ctx.dmEntryByRoom(frankDmId) && grace.ctx.dmEntryByRoom(frankDmId).name === frank.ctx.myName,
    JSON.stringify(grace.ctx.dmEntryByRoom(frankDmId)));
  // No duplicates: with the transports up, the hello goes out at
  // once and a later flush sends nothing more.
  const heidi = makeMember();
  const ivan = makeMember();
  check('hr4a Heidi and Ivan boot E2EE', (await bootMember(heidi)) === true && (await bootMember(ivan)) === true);
  heidi.ctx.nostrPool = {};
  heidi.ctx.switchDM(ivan.pub);
  await heidi.app.flush();
  check('hr4 with the transports up, opening a DM sends the hello at once on both legs',
    hellosOut(heidi).length === 2 &&
    hellosOut(heidi).some((it) => it.via === 'mqtt' && it.topic === 'dm-inbox/' + ivan.pub.slice(0, 24) + '/hello') &&
    hellosOut(heidi).some((it) => it.via === 'nostr-ev'),
    JSON.stringify(hellosOut(heidi).map((it) => it.via + ':' + (it.topic || 'dmhello'))));
  heidi.ctx.flushPendingHellos();
  await heidi.app.flush();
  check('hr4b flushing again sends nothing more (no duplicate hello)',
    hellosOut(heidi).length === 2, 'hellos=' + hellosOut(heidi).length);
  // 24h re-arm: a hello only lives 24h, so a peer who is still
  // silent a day later gets a fresh one on the next flush.
  heidi.app.tick(25 * 3600 * 1000);
  heidi.ctx.flushPendingHellos();
  await heidi.app.flush();
  const heidiMqttHellos = hellosOut(heidi).filter((it) => it.via === 'mqtt');
  check('hr5 after 24h with the peer still silent, a flush re-sends the hello with a fresh ts',
    hellosOut(heidi).length === 4 && heidiMqttHellos.length === 2 &&
    heidiMqttHellos[1].obj.ts === heidi.ctx.Date.now(),
    'hellos=' + hellosOut(heidi).length + ' ts=' + (heidiMqttHellos[1] && heidiMqttHellos[1].obj.ts) + ' now=' + heidi.ctx.Date.now());
  // Once the peer has answered in the room, no hello is owed at
  // all — even if the legs were never sent.
  const judy = makeMember();
  const karl = makeMember();
  check('hr6a Judy and Karl boot E2EE', (await bootMember(judy)) === true && (await bootMember(karl)) === true);
  takeTransportsDown(judy);
  const judyDmId = judy.ctx.dmRoomId(judy.pub, karl.pub);
  judy.ctx.switchDM(karl.pub);
  judy.ctx.localStorage.setItem('gc_msgs_v1:' + judyDmId, JSON.stringify([
    { type: 'text', v: 1, id: 'karl-m1', fromId: karl.ctx.myId, name: karl.ctx.myName, ts: judy.ctx.Date.now(), text: 'hi judy' },
  ]));
  bringMqttUp(judy);
  bringNostrUp(judy);
  judy.ctx.flushPendingHellos();
  await judy.app.flush();
  check('hr6 once the peer has answered in the room, no hello is sent even though the legs were never sent',
    hellosOut(judy).length === 0, JSON.stringify(hellosOut(judy).map((it) => it.via)));
  // Wiring: the flush must actually be called from the
  // transport-ready paths (the harness cannot drive the real
  // mqttConnect/nostrConnect, so this checks the call sites).
  const helloSrc = extractScript();
  const mqttOnAt = helloSrc.indexOf("client.on('connect'");
  const mqttReAt = helloSrc.indexOf("client.on('reconnect'", mqttOnAt);
  check('hr7 the MQTT connect handler flushes pending hellos',
    mqttOnAt >= 0 && mqttReAt > mqttOnAt && helloSrc.slice(mqttOnAt, mqttReAt).includes('flushPendingHellos()'));
  const relayReadyAt = helloSrc.indexOf('function onNostrRelayReady');
  const subRelayAt = helloSrc.indexOf('function nostrSubscribeRelay', relayReadyAt);
  check('hr7b the Nostr-relay-ready hook flushes pending hellos',
    relayReadyAt >= 0 && subRelayAt > relayReadyAt && helloSrc.slice(relayReadyAt, subRelayAt).includes('flushPendingHellos()'));
  const switchDmAt = helloSrc.indexOf('function switchDM');
  const leaveDmAt = helloSrc.indexOf('function leaveDM', switchDmAt);
  check('hr7c opening a DM flushes pending hellos',
    switchDmAt >= 0 && leaveDmAt > switchDmAt && helloSrc.slice(switchDmAt, leaveDmAt).includes('flushPendingHellos()'));

  // ------------------------------------------------ DM first message: cold #d= open (3 Dec 2026)
  // Live 3 Dec 2026: DMs between the user's own browsers never
  // arrived. The hello + background-receive machinery was fine —
  // the entry appeared and the envelope landed — but the FIRST
  // message, sent from a cold #d= open before the peer's bundle
  // was known, was encrypted under a sender-key distribution that
  // was never sent to the peer: encryptObject fans out only to
  // members already known, and learning the peer's bundle then
  // ROTATED (destroying that distribution) instead of distributing
  // it. The message stayed an undecryptable placeholder forever —
  // and a placeholder has no fromId, so it counted as no unread
  // either: from the user's side, the DM simply never arrived.
  // In a 1-to-1 chat the newcomer IS the peer, so learning their
  // bundle now distributes the current sender key to them instead
  // of rotating (groups keep the rotation: a new group member must
  // never read pre-join messages — see e11a–e11c in test-e2ee.mjs).
  const fAlice = makeMember();
  const fBob = makeMember();
  check('fm0 the cold-open pair boots E2EE', (await bootMember(fAlice)) === true && (await bootMember(fBob)) === true);
  const fmDmId = fAlice.ctx.dmRoomId(fAlice.pub, fBob.pub);
  const fmOpened = fBob.ctx.switchDM(fAlice.pub);
  check('fm1 B opens A’s link cold and lands in the DM', fmOpened && fBob.ctx.currentGroupId === fmDmId);
  check('fm2 at send time B knows no member in the DM (A’s bundle never arrived)',
    Object.keys(fBob.ctx.E2EE.members()).length === 0);
  fBob.ctx.sendMessage({ type: 'text', text: 'first dm — cold open' });
  fBob.app.tick(10); await fBob.app.flush();
  const fmFirstOut = takeOut(fBob, fmDmId + '/messages');
  const fmFirstEnv = fmFirstOut.length ? fmFirstOut[fmFirstOut.length - 1].obj : null;
  check('fm3 B’s first message goes out as a v2 envelope', !!fmFirstEnv && fmFirstEnv.v === 2 && fmFirstEnv.enc === 1);
  const fmFirstDist = fmFirstEnv && fmFirstEnv.dist;
  check('fm4 B distributes its sender key to NOBODY before sending (no keydist to A)',
    !fBob.out.some((it) => it.topic === fmDmId + '/keydist' && it.obj && it.obj.to === fAlice.pub));
  const fmHello = { v: 1, from: fBob.pub, fromId: fBob.ctx.myId, name: fBob.ctx.myName, code: 'BOB1', country: 'in', room: fmDmId, ts: fAlice.ctx.Date.now() };
  await fAlice.ctx.handleNostrEvent(nostrEvFor(fAlice.ctx, 'dm-inbox-' + fAlice.pub.slice(0, 24), 'dmhello', fmHello, fBob.sk));
  await fAlice.app.flush();
  check('fm5 the hello creates A’s DM entry with B’s name',
    !!fAlice.ctx.dmEntryByRoom(fmDmId) && fAlice.ctx.dmEntryByRoom(fmDmId).name === fBob.ctx.myName);
  await fAlice.ctx.handleNostrEvent(nostrEvFor(fAlice.ctx, fmDmId, 'messages', fmFirstEnv, fBob.sk));
  await fAlice.app.flush();
  const fmStored1 = JSON.parse(fAlice.app.ls('gc_msgs_v1:' + fmDmId) || '[]');
  check('fm6 the first message arrives at A — at first only as an undecryptable placeholder',
    fmStored1.length === 1 && fmStored1[0]._undecryptable === true && fmStored1[0].text === '',
    JSON.stringify(fmStored1));
  check('fm6b the placeholder DOES count as unread (its _e2eeFrom names the sender even though fromId is empty until decrypt)',
    fAlice.ctx.roomUnread(fmDmId) === 1, 'unread=' + fAlice.ctx.roomUnread(fmDmId));
  check('fm6c the placeholder carries the sender’s name from the hello (not "Someone")',
    fmStored1.length === 1 && fmStored1[0].name === fBob.ctx.myName,
    JSON.stringify(fmStored1));
  fAlice.ctx.switchDM(fBob.pub);
  await fAlice.app.flush();
  const fmABundle = takeOut(fAlice, fmDmId + '/keybundle')[0];
  check('fm7 A publishes its bundle in the DM room on open', !!fmABundle);
  await fBob.ctx.E2EE.ingressKeyBundle(fmABundle.obj, 'mqtt');
  await fBob.app.flush();
  const fmKeydists = takeOut(fBob, fmDmId + '/keydist').filter((k) => k.obj && k.obj.to === fAlice.pub);
  check('fm8 learning the peer’s bundle distributes the CURRENT sender key to them — the one the first message used',
    fmKeydists.length >= 1 && fmKeydists.some((k) => k.obj.dist === fmFirstDist),
    'firstDist=' + fmFirstDist + ' sent=' + fmKeydists.map((k) => k.obj.dist).join(','));
  check('fm8b learning the peer does NOT rotate the sender key in a DM (the first message’s distribution survives)',
    fBob.ctx.E2EE._debug.distId() === fmFirstDist, 'distId=' + fBob.ctx.E2EE._debug.distId());
  const fmBBundle = takeOut(fBob, fmDmId + '/keybundle')[0];
  await fAlice.ctx.E2EE.ingressKeyBundle(fmBBundle.obj, 'mqtt');
  await fAlice.app.flush();
  for (const k of fmKeydists) await fAlice.ctx.E2EE.ingressKeyDistBackground(k.obj, fmDmId);
  await fAlice.app.flush();
  await fAlice.ctx.E2EE.retryStoredUndecryptable();
  await fAlice.app.flush();
  const fmStored2 = JSON.parse(fAlice.app.ls('gc_msgs_v1:' + fmDmId) || '[]');
  check('fm9 after the key exchange, A’s first DM message decrypts and reads fine',
    fmStored2.some((m) => m.text === 'first dm — cold open' && m._e2ee === true),
    JSON.stringify(fmStored2));
  // Reverse direction: Carol opens the DM and sends first, before
  // Dave's bundle is known — the same orphaning, mirrored.
  const fCarol = makeMember();
  const fDave = makeMember();
  check('fm10 the reverse pair boots E2EE', (await bootMember(fCarol)) === true && (await bootMember(fDave)) === true);
  const fmDmId2 = fCarol.ctx.dmRoomId(fCarol.pub, fDave.pub);
  fCarol.ctx.switchDM(fDave.pub);
  fCarol.ctx.sendMessage({ type: 'text', text: 'first dm from carol' });
  fCarol.app.tick(10); await fCarol.app.flush();
  const fmEnv2 = takeOut(fCarol, fmDmId2 + '/messages').pop().obj;
  const fmDist2 = fmEnv2.dist;
  const fmHello2 = { v: 1, from: fCarol.pub, fromId: fCarol.ctx.myId, name: fCarol.ctx.myName, code: 'CAR1', country: 'fr', room: fmDmId2, ts: fDave.ctx.Date.now() };
  await fDave.ctx.handleNostrEvent(nostrEvFor(fDave.ctx, 'dm-inbox-' + fDave.pub.slice(0, 24), 'dmhello', fmHello2, fCarol.sk));
  await fDave.app.flush();
  await fDave.ctx.handleNostrEvent(nostrEvFor(fDave.ctx, fmDmId2, 'messages', fmEnv2, fCarol.sk));
  await fDave.app.flush();
  const fmCarolBundle = takeOut(fCarol, fmDmId2 + '/keybundle')[0];
  await fDave.ctx.E2EE.ingressKeyBundleBackground(fmCarolBundle.obj, 'mqtt');
  fDave.ctx.switchDM(fCarol.pub);
  await fDave.app.flush();
  // The open-time backfill re-delivers Carol's bundle into the DM
  // room (onRoomSwitch wipes the bundle map, so the background copy
  // from before the open is gone — the room re-learns it on open).
  await fDave.ctx.E2EE.ingressKeyBundle(fmCarolBundle.obj, 'mqtt');
  await fDave.app.flush();
  const fmDaveBundle = takeOut(fDave, fmDmId2 + '/keybundle')[0];
  await fCarol.ctx.E2EE.ingressKeyBundle(fmDaveBundle.obj, 'mqtt');
  await fCarol.app.flush();
  const fmKd2 = takeOut(fCarol, fmDmId2 + '/keydist').filter((k) => k.obj && k.obj.to === fDave.pub);
  check('fm11 the reverse direction also distributes the current key (not a rotation)',
    fmKd2.length >= 1 && fmKd2.some((k) => k.obj.dist === fmDist2) && fCarol.ctx.E2EE._debug.distId() === fmDist2,
    'firstDist=' + fmDist2 + ' sent=' + fmKd2.map((k) => k.obj.dist).join(','));
  for (const k of fmKd2) await fDave.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  await fDave.app.flush();
  const fmStored3 = JSON.parse(fDave.app.ls('gc_msgs_v1:' + fmDmId2) || '[]');
  check('fm12 Dave reads Carol’s first message after the exchange',
    fmStored3.some((m) => m.text === 'first dm from carol' && m._e2ee === true),
    JSON.stringify(fmStored3));

  // ------------------------------------------------ DM first message: the LATE key (live 3 Dec 2026)
  // The fm flow above heals the first message because the key
  // exchange completes while the retry window is still open. Live,
  // the exchange took ~3 minutes (broker failover cycling, Nostr
  // 0/2): A opened the DM at 04:11, the 4×15s retry window expired
  // at ~04:12, two "Try again" taps opened fresh windows that also
  // expired, and the sender key only arrived at ~04:14 (proven: the
  // SECOND message decrypted). The first message stayed a permanent
  // placeholder although the key was now in the store — because a
  // keydist arrival only drains the in-flight retry queue
  // (drainRetry), and a filed stub is never retried on key arrival.
  // The fix: ingressKeyDist now retries that sender's stored stubs
  // when their key arrives, so a late key still heals them.
  const fxEve = makeMember();
  const fxFrank = makeMember();
  check('fx0 the late-key pair boots E2EE', (await bootMember(fxEve)) === true && (await bootMember(fxFrank)) === true);
  const fxDmId = fxEve.ctx.dmRoomId(fxEve.pub, fxFrank.pub);
  fxFrank.ctx.switchDM(fxEve.pub);
  fxFrank.ctx.sendMessage({ type: 'text', text: 'first dm — late key' });
  fxFrank.app.tick(10); await fxFrank.app.flush();
  const fxFirstEnv = takeOut(fxFrank, fxDmId + '/messages').pop().obj;
  const fxFirstDist = fxFirstEnv.dist;
  const fxHello = { v: 1, from: fxFrank.pub, fromId: fxFrank.ctx.myId, name: fxFrank.ctx.myName, code: 'FRK1', country: 'in', room: fxDmId, ts: fxEve.ctx.Date.now() };
  await fxEve.ctx.handleNostrEvent(nostrEvFor(fxEve.ctx, 'dm-inbox-' + fxEve.pub.slice(0, 24), 'dmhello', fxHello, fxFrank.sk));
  await fxEve.app.flush();
  await fxEve.ctx.handleNostrEvent(nostrEvFor(fxEve.ctx, fxDmId, 'messages', fxFirstEnv, fxFrank.sk));
  await fxEve.app.flush();
  fxEve.ctx.switchDM(fxFrank.pub);
  await fxEve.app.flush();
  check('fx1a opening the DM queues the stub for retry',
    fxEve.ctx.E2EE._debug.pendingRetry().length === 1,
    'pending=' + JSON.stringify(fxEve.ctx.E2EE._debug.pendingRetry()));
  // The exchange never happens while the window runs: expire the
  // 4×15s cycle (one tick+flush per attempt — each attempt's async
  // decrypt must settle before the next timer is scheduled) so the
  // stub is filed dead with an empty retry queue.
  for (let i = 0; i < 4; i++) { fxEve.app.tick(15000); await fxEve.app.flush(); }
  const fxStubDead = JSON.parse(fxEve.app.ls('gc_msgs_v1:' + fxDmId) || '[]');
  check('fx1b after 61s the retry window expired and the stub is still a placeholder',
    fxEve.ctx.E2EE._debug.pendingRetry().length === 0 &&
    fxStubDead.some((m) => m._undecryptable === true && m.text === ''),
    'pending=' + JSON.stringify(fxEve.ctx.E2EE._debug.pendingRetry()) + ' stored=' + JSON.stringify(fxStubDead));
  // NOW the key finally arrives: Frank learns Eve's bundle and
  // distributes the CURRENT key (the one the first message used).
  const fxEveBundle = takeOut(fxEve, fxDmId + '/keybundle')[0];
  await fxFrank.ctx.E2EE.ingressKeyBundle(fxEveBundle.obj, 'mqtt');
  await fxFrank.app.flush();
  const fxKd = takeOut(fxFrank, fxDmId + '/keydist').filter((k) => k.obj && k.obj.to === fxEve.pub);
  check('fx1c Frank distributes the first message’s distribution (not a rotation)',
    fxKd.length >= 1 && fxKd.some((k) => k.obj.dist === fxFirstDist),
    'firstDist=' + fxFirstDist + ' sent=' + fxKd.map((k) => k.obj.dist).join(','));
  const fxFrankBundle = takeOut(fxFrank, fxDmId + '/keybundle')[0];
  await fxEve.ctx.E2EE.ingressKeyBundle(fxFrankBundle.obj, 'mqtt');
  await fxEve.app.flush();
  // The keydist arrives at Eve — foreground, with NO manual retry
  // and NO retryStoredUndecryptable call after it: the arrival
  // itself must heal the stub (this is the fix; pre-fix the stub
  // stays dead here).
  for (const k of fxKd) await fxEve.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  await fxEve.app.flush();
  const fxStored = JSON.parse(fxEve.app.ls('gc_msgs_v1:' + fxDmId) || '[]');
  check('fx1 the late key heals the first message on arrival (no tap, no reload)',
    fxStored.some((m) => m.text === 'first dm — late key' && m._e2ee === true),
    JSON.stringify(fxStored));
  // Scoping: a key from ANOTHER sender must not retry this stub —
  // otherwise every key arrival would re-ask for the permanently
  // dead 1 Dec stubs whose keys are gone for good. Fresh pair, so
  // the receiver holds no key from the stub's sender yet.
  const fxIvy = makeMember();
  const fxJack = makeMember();
  const fxGrace2 = makeMember();
  check('fx2a the scoping trio boots E2EE',
    (await bootMember(fxIvy)) === true && (await bootMember(fxJack)) === true && (await bootMember(fxGrace2)) === true);
  const fxDmId2 = fxIvy.ctx.dmRoomId(fxIvy.pub, fxJack.pub);
  fxJack.ctx.switchDM(fxIvy.pub);
  fxJack.ctx.sendMessage({ type: 'text', text: 'first dm — scoping' });
  fxJack.app.tick(10); await fxJack.app.flush();
  const fxJackEnv = takeOut(fxJack, fxDmId2 + '/messages').pop().obj;
  const fxJackDist = fxJackEnv.dist;
  const fxJackHello = { v: 1, from: fxJack.pub, fromId: fxJack.ctx.myId, name: fxJack.ctx.myName, code: 'JCK1', country: 'in', room: fxDmId2, ts: fxIvy.ctx.Date.now() };
  await fxIvy.ctx.handleNostrEvent(nostrEvFor(fxIvy.ctx, 'dm-inbox-' + fxIvy.pub.slice(0, 24), 'dmhello', fxJackHello, fxJack.sk));
  await fxIvy.app.flush();
  await fxIvy.ctx.handleNostrEvent(nostrEvFor(fxIvy.ctx, fxDmId2, 'messages', fxJackEnv, fxJack.sk));
  await fxIvy.app.flush();
  fxIvy.ctx.switchDM(fxJack.pub);
  await fxIvy.app.flush();
  for (let i = 0; i < 4; i++) { fxIvy.app.tick(15000); await fxIvy.app.flush(); }
  const fxStubDead2 = JSON.parse(fxIvy.app.ls('gc_msgs_v1:' + fxDmId2) || '[]');
  check('fx2b Jack’s first message is filed dead after its window expired',
    fxIvy.ctx.E2EE._debug.pendingRetry().length === 0 &&
    fxStubDead2.some((m) => m._undecryptable === true && m.text === ''),
    JSON.stringify(fxStubDead2));
  // Grace's key arrives at Ivy (foreground): Jack's stub must not move.
  const fxIvyBundle2 = takeOut(fxIvy, fxDmId2 + '/keybundle')[0];
  await fxGrace2.ctx.E2EE.ingressKeyBundleBackground(fxIvyBundle2.obj, 'mqtt');
  // Grace never opened the DM: her bundle and keydist ride her
  // current room's topics (group X), not the DM's — the crypto is
  // room-agnostic, so the objects are the same either way.
  const fxGrace2Bundle = takeOut(fxGrace2, TOPIC + '/keybundle')[0];
  await fxIvy.ctx.E2EE.ingressKeyBundleBackground(fxGrace2Bundle.obj, 'mqtt');
  await fxGrace2.ctx.E2EE.ingressKeyBundle(fxIvyBundle2.obj, 'mqtt');
  await fxGrace2.app.flush();
  const fxGrace2Kd = takeOut(fxGrace2, TOPIC + '/keydist').filter((k) => k.obj && k.obj.to === fxIvy.pub);
  check('fx2c Grace distributes her key to Ivy (refresh branch)',
    fxGrace2Kd.length >= 1, 'keydists=' + fxGrace2Kd.length);
  for (const k of fxGrace2Kd) await fxIvy.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  await fxIvy.app.flush();
  const fxStored2 = JSON.parse(fxIvy.app.ls('gc_msgs_v1:' + fxDmId2) || '[]');
  check('fx2 a key from another sender does NOT heal Jack’s stub',
    fxStored2.some((m) => m._undecryptable === true),
    JSON.stringify(fxStored2));
  // And Jack's own key still heals it (the fix is not sender-blind).
  // (takeOut consumes every matching publish, so re-publish Ivy's
  // bundle fresh instead of relying on a leftover copy.)
  await fxIvy.ctx.E2EE.publishMyBundle();
  await fxIvy.app.flush();
  const fxIvyBundle3 = takeOut(fxIvy, fxDmId2 + '/keybundle')[0];
  await fxJack.ctx.E2EE.ingressKeyBundle(fxIvyBundle3.obj, 'mqtt');
  await fxJack.app.flush();
  const fxJackKd = takeOut(fxJack, fxDmId2 + '/keydist').filter((k) => k.obj && k.obj.to === fxIvy.pub);
  check('fx2d Jack distributes the first message’s distribution (not a rotation)',
    fxJackKd.length >= 1 && fxJackKd.some((k) => k.obj.dist === fxJackDist),
    'firstDist=' + fxJackDist + ' sent=' + fxJackKd.map((k) => k.obj.dist).join(','));
  const fxJackBundle = takeOut(fxJack, fxDmId2 + '/keybundle')[0];
  await fxIvy.ctx.E2EE.ingressKeyBundle(fxJackBundle.obj, 'mqtt');
  await fxIvy.app.flush();
  for (const k of fxJackKd) await fxIvy.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  await fxIvy.app.flush();
  const fxStored3 = JSON.parse(fxIvy.app.ls('gc_msgs_v1:' + fxDmId2) || '[]');
  check('fx2e Jack’s own key heals his stub on arrival',
    fxStored3.some((m) => m.text === 'first dm — scoping' && m._e2ee === true),
    JSON.stringify(fxStored3));

  // ------------------------------------------------ same-tab #d= navigation (live 3 Dec 2026)
  // B's first attempt at A's link landed on home: navigating from
  // the app's own URL to a #d= link changes only the fragment — no
  // page load, so bootSwitch never re-runs, and nothing listened
  // for hashchange (only popstate). A reload opened the DM. The fix
  // is a hashchange listener that opens the hash target when it
  // names a room that is not already open.
  const fxGina = makeMember();
  const fxHank = makeMember();
  check('fx3a the hashchange pair boots E2EE', (await bootMember(fxGina)) === true && (await bootMember(fxHank)) === true);
  const fxDmId3 = fxGina.ctx.dmRoomId(fxGina.pub, fxHank.pub);
  fxGina.ctx.location.hash = '#d=' + fxHank.pub;
  fxGina.ctx.dispatchEvent({ type: 'hashchange' });
  await fxGina.app.flush();
  check('fx3 a #d= link opened in the same tab (hashchange, no reload) opens the DM',
    fxGina.ctx.currentGroupId === fxDmId3, 'room=' + fxGina.ctx.currentGroupId);
  fxGina.ctx.dispatchEvent({ type: 'hashchange' });
  await fxGina.app.flush();
  check('fx4a a hashchange for the room already open is a no-op',
    fxGina.ctx.currentGroupId === fxDmId3, 'room=' + fxGina.ctx.currentGroupId);
  fxGina.ctx.location.hash = '';
  fxGina.ctx.dispatchEvent({ type: 'hashchange' });
  await fxGina.app.flush();
  check('fx4b a hashchange with no deep link does nothing',
    fxGina.ctx.currentGroupId === fxDmId3, 'room=' + fxGina.ctx.currentGroupId);

  // ------------------------------------------------ DM first message: the DESTROYED key (live 3 Dec 2026)
  // Round 2's fix assumed the first message's key was merely LATE.
  // Live it is GONE: a fresh client receives a GROUP member's bundle
  // while sitting in group X, so ingressKeyBundle's isNew branch
  // schedules a join rotation (5s); the client then opens a DM and
  // sends its first message under the pre-rotation key; the rotation
  // fires and DESTROYS that key (remove_sender_key + the persisted
  // copy is deleted) before the peer ever receives a distribution
  // of it. The second message (under the new key) decrypts; the
  // first never can — "Try again" cannot help, because there is no
  // key left to retry with. The fix: a DM message sent while the
  // peer is unknown is marked (persisted), and once the peer's
  // bundle is learned the sender re-sends it under the CURRENT key
  // with the SAME id, so the placeholder is replaced in place.
  const grAlice = makeMember();
  const grBob = makeMember();
  check('gr0 the destroyed-key pair boots E2EE', (await bootMember(grAlice)) === true && (await bootMember(grBob)) === true);
  const grDmId = grAlice.ctx.dmRoomId(grAlice.pub, grBob.pub);
  // Bob sits in group X and receives Alice's X-bundle (foreground):
  // isNew, current room is X (not a DM) — the join rotation is scheduled.
  await grAlice.ctx.E2EE.publishMyBundle();
  await grAlice.app.flush();
  const grAliceXBundle = takeOut(grAlice, TOPIC + '/keybundle')[0];
  await grBob.ctx.E2EE.ingressKeyBundle(grAliceXBundle.obj, 'mqtt');
  await grBob.app.flush();
  const grDist0 = grBob.ctx.E2EE._debug.distId();
  // Bob opens the DM and sends the first message BEFORE the rotation fires.
  grBob.ctx.switchDM(grAlice.pub);
  grBob.ctx.sendMessage({ type: 'text', text: 'first dm — destroyed key' });
  grBob.app.tick(10); await grBob.app.flush();
  const grFirstEnv = takeOut(grBob, grDmId + '/messages').pop().obj;
  const grFirstId = grFirstEnv.id, grFirstDist = grFirstEnv.dist;
  check('gr1a the first DM message uses the DM room\'s own key (per-room keys: not the group key)',
    !!grFirstDist && grFirstDist !== grDist0, 'dist0=' + grDist0 + ' firstDist=' + grFirstDist);
  /* Round 5: the peer's bundle now survives the DM switch (see
     E2EE.onRoomSwitch), so the first message's distribution goes out
     WITH it — the peer is not "unknown" at send time any more, and
     no pending mark is needed. The re-send is still covered by the
     true-first-contact check gr5b below. */
  const grKdAtSend = grBob.out.filter((it) => it.topic === grDmId + '/keydist' && it.obj && it.obj.to === grAlice.pub && it.obj.dist === grFirstDist);
  check('gr1b the first message is distributed to the peer at send time (bundle survived the DM switch)',
    grKdAtSend.length >= 1,
    'keydists=' + JSON.stringify(grBob.out.filter((it) => it.topic === grDmId + '/keydist').map((it) => ({ to: (it.obj.to || '').slice(0, 8), dist: it.obj.dist }))));
  // The rotation fires (~5s after the bundle): the key is destroyed.
  grBob.app.tick(5000); await grBob.app.flush();
  check('gr1c the group join rotation does NOT destroy the DM key (per-room rotation)',
    grBob.ctx.E2EE._debug.distId() === grFirstDist && grBob.ctx.E2EE._debug.distId(TOPIC) !== grDist0,
    'firstDist=' + grFirstDist + ' now=' + grBob.ctx.E2EE._debug.distId());
  // Alice receives Bob's hello + the first message, then opens the DM.
  const grHello = { v: 1, from: grBob.pub, fromId: grBob.ctx.myId, name: grBob.ctx.myName, code: 'BOB1', country: 'in', room: grDmId, ts: grAlice.ctx.Date.now() };
  await grAlice.ctx.handleNostrEvent(nostrEvFor(grAlice.ctx, 'dm-inbox-' + grAlice.pub.slice(0, 24), 'dmhello', grHello, grBob.sk));
  await grAlice.app.flush();
  await grAlice.ctx.handleNostrEvent(nostrEvFor(grAlice.ctx, grDmId, 'messages', grFirstEnv, grBob.sk));
  await grAlice.app.flush();
  grAlice.ctx.switchDM(grBob.pub);
  await grAlice.app.flush();
  // Expire the retry window (4x15s) so the stub is filed, as live.
  for (let i = 0; i < 4; i++) { grAlice.app.tick(15000); await grAlice.app.flush(); }
  const grStub = JSON.parse(grAlice.app.ls('gc_msgs_v1:' + grDmId) || '[]');
  check('gr1d the first message is a filed placeholder at Alice (its key is gone, not late)',
    grStub.some((m) => m.id === grFirstId && m._undecryptable === true && m.text === ''),
    JSON.stringify(grStub));
  // Alice's bundle reaches Bob (foreground, DM room): he learns the peer.
  const grAliceDmBundle = takeOut(grAlice, grDmId + '/keybundle')[0];
  await grBob.ctx.E2EE.ingressKeyBundle(grAliceDmBundle.obj, 'mqtt');
  await grBob.app.flush();
  // Bob distributes the CURRENT key to Alice AND re-sends message 1 under it (same id).
  const grKd = takeOut(grBob, grDmId + '/keydist').filter((k) => k.obj && k.obj.to === grAlice.pub);
  const grResent = takeOut(grBob, grDmId + '/messages').filter((it) => it.obj && it.obj.id === grFirstId);
  const grPendingAfter = JSON.parse(grBob.app.ls('gc_dm_pending_v1') || '{}');
  check('gr1e learning the peer distributes the current key (not the destroyed one)',
    grKd.length >= 1 && grKd.some((k) => k.obj.dist === grBob.ctx.E2EE._debug.distId()),
    'sent=' + grKd.map((k) => k.obj.dist).join(',') + ' current=' + grBob.ctx.E2EE._debug.distId());
  check('gr1f the first message needed no re-send — its original distribution (gr1b) healed it',
    grResent.length === 0,
    'resent=' + JSON.stringify(grResent.map((it) => ({ id: it.obj.id, dist: it.obj.dist }))));
  check('gr1g no pending mark remains for the first message (none was needed — see gr1b)',
    !grPendingAfter[grDmId] || grPendingAfter[grDmId].length === 0,
    JSON.stringify(grPendingAfter));
  // The keydist arrives at Alice first, then the re-sent message: the placeholder heals.
  // Bob's bundle must reach Alice first — a keydist cannot be
  // imported without the sender's bundle (no session yet), and
  // Alice's onRoomSwitch wiped it. Live, Bob publishes his bundle
  // on entering the DM and every 60s; here it is delivered by hand.
  const grBobDmBundle = takeOut(grBob, grDmId + '/keybundle')[0];
  await grAlice.ctx.E2EE.ingressKeyBundle(grBobDmBundle.obj, 'mqtt');
  await grAlice.app.flush();
  for (const k of grKd) await grAlice.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  await grAlice.app.flush();
  for (const r of grResent) await grAlice.ctx.handleNostrEvent(nostrEvFor(grAlice.ctx, grDmId, 'messages', r.obj, grBob.sk));
  await grAlice.app.flush();
  const grStored = JSON.parse(grAlice.app.ls('gc_msgs_v1:' + grDmId) || '[]');
  check('gr1 the destroyed-key first message reads at Alice after the re-send (no tap, no reload)',
    grStored.some((m) => m.id === grFirstId && m.text === 'first dm — destroyed key' && m._e2ee === true) &&
    !grStored.some((m) => m.id === grFirstId && m._undecryptable === true),
    JSON.stringify(grStored));
  // Round 5 (a): the healed message must RENDER in the chat view, not
  // just land in storage. The stub was filed with the envelope's ts
  // and the healed message carries the original send time, so the
  // replace re-inserts at a new position — the old code dropped
  // windowEnd by one and never restored it, leaving a one-message
  // room rendering EMPTY (live 3 Dec 18:02-18:10: the placeholder
  // vanished and the chat stayed empty ~8 min while the home preview
  // showed the real text). NOTE: no renderAll() here on purpose — it
  // re-syncs windowEnd and would mask the bug; the heal path itself
  // must leave the DOM right.
  const grBubble = bubble(grAlice.ctx, grFirstId);
  check('gr5a the healed first message renders in the chat view (not just in storage)',
    !!grBubble && grBubble.textContent.includes('first dm — destroyed key'),
    'bubble=' + (grBubble ? grBubble.textContent.slice(0, 80) : 'NONE') + ' windowEnd=' + grAlice.ctx.windowEnd + ' msgs=' + grAlice.ctx.messages.length);
  // And a second message after the exchange reads as before.
  grBob.ctx.sendMessage({ type: 'text', text: 'second dm — after the exchange' });
  grBob.app.tick(10); await grBob.app.flush();
  const grSecondEnv = takeOut(grBob, grDmId + '/messages').pop().obj;
  await grAlice.ctx.handleNostrEvent(nostrEvFor(grAlice.ctx, grDmId, 'messages', grSecondEnv, grBob.sk));
  await grAlice.app.flush();
  const grStored2 = JSON.parse(grAlice.app.ls('gc_msgs_v1:' + grDmId) || '[]');
  check('gr1h the second message still reads (no regression)',
    grStored2.some((m) => m.text === 'second dm — after the exchange' && m._e2ee === true),
    JSON.stringify(grStored2));

  // ------------------------------------------------ Round 5 (gr5b): the re-send still covers TRUE first contact
  // gr1's destroyed-key flow no longer needs the re-send (F2: the
  // peer's bundle survives the DM switch, so the distribution goes
  // out with the first message). But when the peer's bundle genuinely
  // never arrived before the send, the message is still marked
  // pending and re-sent once the bundle is learned — that is the
  // round-3 mechanism, and this is its coverage.
  const fcAlice = makeMember();
  const fcBob = makeMember();
  check('gr5b0 the first-contact pair boots E2EE', (await bootMember(fcAlice)) === true && (await bootMember(fcBob)) === true);
  const fcDmId = fcAlice.ctx.dmRoomId(fcAlice.pub, fcBob.pub);
  // Bob has NEVER seen Alice's bundle. He opens the DM and sends.
  fcBob.ctx.switchDM(fcAlice.pub);
  fcBob.ctx.sendMessage({ type: 'text', text: 'first contact dm' });
  fcBob.app.tick(10); await fcBob.app.flush();
  const fcFirstEnv = takeOut(fcBob, fcDmId + '/messages').pop().obj;
  const fcFirstId = fcFirstEnv.id;
  const fcPending = JSON.parse(fcBob.app.ls('gc_dm_pending_v1') || '{}');
  check('gr5b1 a DM sent with the peer genuinely unknown is marked for re-send',
    Array.isArray(fcPending[fcDmId]) && fcPending[fcDmId].indexOf(fcFirstId) >= 0,
    JSON.stringify(fcPending));
  // Alice receives the hello + the message, opens the DM, files a placeholder.
  const fcHello = { v: 1, from: fcBob.pub, fromId: fcBob.ctx.myId, name: fcBob.ctx.myName, code: 'BOB1', country: 'in', room: fcDmId, ts: fcAlice.ctx.Date.now() };
  await fcAlice.ctx.handleNostrEvent(nostrEvFor(fcAlice.ctx, 'dm-inbox-' + fcAlice.pub.slice(0, 24), 'dmhello', fcHello, fcBob.sk));
  await fcAlice.app.flush();
  await fcAlice.ctx.handleNostrEvent(nostrEvFor(fcAlice.ctx, fcDmId, 'messages', fcFirstEnv, fcBob.sk));
  await fcAlice.app.flush();
  fcAlice.ctx.switchDM(fcBob.pub);
  await fcAlice.app.flush();
  for (let i = 0; i < 4; i++) { fcAlice.app.tick(15000); await fcAlice.app.flush(); }
  const fcStub = JSON.parse(fcAlice.app.ls('gc_msgs_v1:' + fcDmId) || '[]');
  check('gr5b2 the first-contact message is a filed placeholder at Alice',
    fcStub.some((m) => m.id === fcFirstId && m._undecryptable === true && m.text === ''),
    JSON.stringify(fcStub));
  // Alice's bundle reaches Bob (foreground, DM room): he learns the peer and re-sends.
  const fcAliceDmBundle = takeOut(fcAlice, fcDmId + '/keybundle')[0];
  await fcBob.ctx.E2EE.ingressKeyBundle(fcAliceDmBundle.obj, 'mqtt');
  await fcBob.app.flush();
  const fcResent = takeOut(fcBob, fcDmId + '/messages').filter((it) => it.obj && it.obj.id === fcFirstId);
  check('gr5b3 the first-contact message is re-sent under the current key with the same id',
    fcResent.length >= 1,
    'resent=' + JSON.stringify(fcResent.map((it) => it.obj.id)));
  // The keydist + re-sent message arrive at Alice: the placeholder heals in the chat view.
  const fcBobDmBundle = takeOut(fcBob, fcDmId + '/keybundle')[0];
  await fcAlice.ctx.E2EE.ingressKeyBundle(fcBobDmBundle.obj, 'mqtt');
  await fcAlice.app.flush();
  const fcKd = takeOut(fcBob, fcDmId + '/keydist').filter((k) => k.obj && k.obj.to === fcAlice.pub);
  for (const k of fcKd) await fcAlice.ctx.E2EE.ingressKeyDist(k.obj, 'mqtt');
  await fcAlice.app.flush();
  for (const r of fcResent) await fcAlice.ctx.handleNostrEvent(nostrEvFor(fcAlice.ctx, fcDmId, 'messages', r.obj, fcBob.sk));
  await fcAlice.app.flush();
  const fcBubble = bubble(fcAlice.ctx, fcFirstId);
  check('gr5b4 the first-contact message renders readable in the chat view after the re-send',
    !!fcBubble && fcBubble.textContent.includes('first contact dm'),
    'bubble=' + (fcBubble ? fcBubble.textContent.slice(0, 80) : 'NONE'));

  // ------------------------------------------------ DM code: provisional vs reserved (live 3 Dec 2026)
  // B's own header showed its code as PKYL; A's DM entry for the
  // same peer showed XBV8 — a hello built before the free counter
  // answered carries the PROVISIONAL code, and handleDmHello only
  // ever filled an EMPTY code, so the provisional code froze. The
  // fix: the hello carries a prov flag, and a non-provisional hello
  // overwrites a provisional code. The hello also now records the
  // pubkey<->device-id mapping, so the peer's profile resolves.
  const grCarol = makeMember();
  const grDave = makeMember();
  check('gr2a the code pair boots E2EE', (await bootMember(grCarol)) === true && (await bootMember(grDave)) === true);
  const grDmId2 = grCarol.ctx.dmRoomId(grCarol.pub, grDave.pub);
  const grProvCode = grDave.ctx.UserCode.code();
  check('gr2b Dave starts on a provisional code', grDave.ctx.UserCode.isProvisional() === true, 'code=' + grProvCode);
  // Dave's hello (provisional) reaches Carol.
  const grHelloProv = { v: 1, from: grDave.pub, fromId: grDave.ctx.myId, name: grDave.ctx.myName, code: grProvCode, prov: true, country: 'in', room: grDmId2, ts: grCarol.ctx.Date.now() };
  await grCarol.ctx.handleNostrEvent(nostrEvFor(grCarol.ctx, 'dm-inbox-' + grCarol.pub.slice(0, 24), 'dmhello', grHelloProv, grDave.sk));
  await grCarol.app.flush();
  check('gr2c Carol’s entry takes Dave’s provisional code',
    grCarol.ctx.dmEntryByRoom(grDmId2) && grCarol.ctx.dmEntryByRoom(grDmId2).code === grProvCode,
    JSON.stringify(grCarol.ctx.dmEntryByRoom(grDmId2)));
  // The counter answers: Dave's code upgrades to a reserved one.
  grDave.ctx.UserCode._state = { seq: 12345, code: 'PKYL', provisional: false };
  grDave.ctx.UserCode._save();
  check('gr2d Dave’s code is now reserved', grDave.ctx.UserCode.code() === 'PKYL' && grDave.ctx.UserCode.isProvisional() === false);
  // Dave re-announces (a fresh hello with the reserved code).
  const grHelloRes = { v: 1, from: grDave.pub, fromId: grDave.ctx.myId, name: grDave.ctx.myName, code: 'PKYL', prov: false, country: 'in', room: grDmId2, ts: grCarol.ctx.Date.now() };
  await grCarol.ctx.handleNostrEvent(nostrEvFor(grCarol.ctx, 'dm-inbox-' + grCarol.pub.slice(0, 24), 'dmhello', grHelloRes, grDave.sk));
  await grCarol.app.flush();
  check('gr2 the reserved code overwrites the provisional code in Carol’s entry',
    grCarol.ctx.dmEntryByRoom(grDmId2) && grCarol.ctx.dmEntryByRoom(grDmId2).code === 'PKYL',
    JSON.stringify(grCarol.ctx.dmEntryByRoom(grDmId2)));
  // And the hello recorded the pubkey<->device-id mapping, so the peer's profile resolves.
  check('gr2e the hello maps Dave’s pubkey to his device id',
    grCarol.ctx.E2EE.idForPub(grDave.pub) === grDave.ctx.myId,
    'idForPub=' + grCarol.ctx.E2EE.idForPub(grDave.pub) + ' myId=' + grDave.ctx.myId);

  // ------------------------------------------------ placeholder attribution (live 3 Dec 2026)
  // The placeholder showed sender "Someone" and preview "New
  // message" even though the DM entry knew the peer's name: the
  // stub is filed with an empty sender (the message raced ahead of
  // the hello), so no pubkey was ever looked up. The fix resolves
  // the sender live from the DM room's peer at render time, and
  // carries the undecryptable flag through groupLastMessage so the
  // home preview reads "Encrypted message".
  const grErin = makeMember();
  const grFrank2 = makeMember();
  check('gr3a the attribution pair boots E2EE', (await bootMember(grErin)) === true && (await bootMember(grFrank2)) === true);
  const grDmId3 = grErin.ctx.dmRoomId(grErin.pub, grFrank2.pub);
  // Frank's first message reaches Erin BEFORE his hello (the race).
  grFrank2.ctx.switchDM(grErin.pub);
  grFrank2.ctx.sendMessage({ type: 'text', text: 'first dm — attribution' });
  grFrank2.app.tick(10); await grFrank2.app.flush();
  const grAttrEnv = takeOut(grFrank2, grDmId3 + '/messages').pop().obj;
  await grErin.ctx.handleNostrEvent(nostrEvFor(grErin.ctx, grDmId3, 'messages', grAttrEnv, grFrank2.sk));
  await grErin.app.flush();
  // Expire the retry window so the stub is filed as "Someone" (no hello yet).
  for (let i = 0; i < 4; i++) { grErin.app.tick(15000); await grErin.app.flush(); }
  const grAttrStub = JSON.parse(grErin.app.ls('gc_msgs_v1:' + grDmId3) || '[]');
  check('gr3b the stub is filed nameless when the message races ahead of the hello',
    grAttrStub.some((m) => m.id === grAttrEnv.id && m._undecryptable === true && (!m.name || m.name === 'Someone')),
    JSON.stringify(grAttrStub));
  // Now Frank's hello arrives and names the entry.
  const grAttrHello = { v: 1, from: grFrank2.pub, fromId: grFrank2.ctx.myId, name: grFrank2.ctx.myName, code: 'FRK2', country: 'in', room: grDmId3, ts: grErin.ctx.Date.now() };
  await grErin.ctx.handleNostrEvent(nostrEvFor(grErin.ctx, 'dm-inbox-' + grErin.pub.slice(0, 24), 'dmhello', grAttrHello, grFrank2.sk));
  await grErin.app.flush();
  grErin.ctx.switchDM(grFrank2.pub);
  await grErin.app.flush();
  grErin.ctx.renderAll();
  const grAttrBubble = bubble(grErin.ctx, grAttrEnv.id);
  const grSender = grAttrBubble ? grAttrBubble.querySelector('.sender') : null;
  check('gr3 the placeholder names the DM peer (not "Someone")',
    !!grSender && grSender.textContent.indexOf(grFrank2.ctx.myName) >= 0 && grSender.textContent.indexOf('Someone') < 0,
    grSender ? grSender.textContent : 'no bubble');
  // And the home preview is truthful about the locked message.
  const grLm = grErin.ctx.groupLastMessage(grDmId3);
  check('gr3c the home preview reads "Encrypted message" for the locked first message',
    !!grLm && grLm._undecryptable === true && grErin.ctx.chatPreviewText(grLm) === 'Encrypted message',
    JSON.stringify(grLm));

  // ------------------------------------------------ #d= boot: what actually fails, and what does not
  // The earlier analysis (3 Dec 15:28) said the deep-link open is a
  // single synchronous attempt and myNostrPub() must be non-null.
  // Re-derived, with evidence: with the CDN library loaded the key
  // is minted synchronously at boot, so myNostrPub() is never null
  // at bootSwitch; it is null ONLY when the library failed to load
  // — and then the whole app (not just DMs) has no Nostr, no E2EE
  // and no MQTT either. And even then the boot block keys the view
  // off the HASH, not off switchDM's result — so a failed switchDM
  // lands in the X chat, never on home. A "landed on home" report
  // therefore means the hash itself was gone at boot (the link's
  // fragment did not survive the navigation in that window), not a
  // code failure in the DM open.
  const blNoLib = loadApp({ locationHash: '#d=' + 'ee'.repeat(32) });
  delete blNoLib.ctx.NostrTools;
  check('bl1 with the CDN library missing, myNostrPub() is null at boot',
    blNoLib.ctx.myNostrPub() === null);
  check('bl2 with the library missing, switchDM fails (the single boot attempt has no retry)',
    blNoLib.ctx.switchDM('ee'.repeat(32)) === false);
  const blBoot = loadApp({ locationHash: '#d=' + 'ee'.repeat(32) });
  delete blBoot.ctx.NostrTools;
  blBoot.ctx.currentGroupId = ''; // as if switchDM had failed (phase 1: no fallback room)
  blBoot.ctx.navReplace({ v: 'home' });
  if (blBoot.ctx.groupIdFromHash() || blBoot.ctx.dmPubFromHash()) blBoot.ctx.showChatView();
  else blBoot.ctx.showHome();
  check('bl3 with switchDM failed, boot lands on Home with no room bound (phase 1: no fallback group chat)',
    blBoot.ctx.currentGroupId === '' && blBoot.ctx.currentView === 'home',
    'view=' + blBoot.ctx.currentView + ' room=' + blBoot.ctx.currentGroupId);
  const blFresh = loadApp({ locationHash: '#d=' + 'ee'.repeat(32) });
  check('bl4 with the library loaded, a fresh identity mints its key at boot — myNostrPub() is non-null',
    typeof blFresh.ctx.myNostrPub() === 'string' && /^[0-9a-f]{64}$/.test(blFresh.ctx.myNostrPub()));
  check('bl5 DMing your own pubkey is refused (both windows share one identity)',
    blFresh.ctx.switchDM(blFresh.ctx.myNostrPub()) === false);

  // ------------------------------------------------ home list: H1/H2/H3 + cross-window sync (2 Dec 2026)
  // H1: a stored DM listed twice (same peer, duplicated store entry)
  // shows once in the home list; same for a duplicated group entry.
  const PEER_C = 'c'.repeat(64);
  const dupApp = loadApp({
    seedLocalStorage: {
      gc_dms_v1: [
        { peerPub: PEER_C, roomId: 'dm-' + 'c'.repeat(24) + '-' + 'd'.repeat(24), name: 'Carol', logo: '', code: 'CROL', country: 'in', joinedAt: 0 },
        { peerPub: PEER_C, roomId: 'dm-' + 'c'.repeat(24) + '-' + 'd'.repeat(24), name: 'Carol', logo: '', code: 'CROL', country: 'in', joinedAt: 0 },
      ],
      gc_groups_v1: [
        { id: 'gc-testgroup1', name: 'Test Group', logo: '', joinedAt: 0 },
        { id: 'gc-testgroup1', name: 'Test Group', logo: '', joinedAt: 0 },
      ],
    },
  });
  check('h1b a duplicated DM store entry lists once',
    dupApp.ctx.homeChats().filter((c) => c.kind === 'dm').length === 1);
  check('h1c a duplicated group store entry lists once',
    dupApp.ctx.homeChats().filter((c) => c.id === 'gc-testgroup1').length === 1);
  // H2: the home list shows a group's real name from its saved meta,
  // not the stale registry name, without opening the room.
  const h2App = loadApp({
    seedLocalStorage: {
      gc_groups_v1: [{ id: 'gc-testgroup1', name: 'X', logo: '', joinedAt: 0 }],
      'gc_meta_v1:gc-testgroup1': { name: 'Logo Test', logo: '', ts: 1793000000000, nameTs: 1793000000000, logoTs: 1793000000000 },
    },
  });
  check('h2b the home list shows the saved-meta name, not the stale registry name',
    h2App.ctx.homeChats().find((c) => c.id === 'gc-testgroup1').name === 'Logo Test');
  // H3: a row pressed before a re-sort still opens the pressed chat.
  const h3App = loadApp({
    seedLocalStorage: {
      'gc_msgs_v1:gc-aaaaaaaaaa': [textMsg(null, 'hx1', 'hello in Alpha', 'peer1', { ts: 1793000002000, name: 'PeerOne' })],
      'gc_msgs_v1:gc-testgroup1': [textMsg(null, 'hg1', 'hello in Test Group', 'peer2', { ts: 1793000001000, name: 'PeerTwo' })],
      gc_groups_v1: [{ id: 'gc-aaaaaaaaaa', name: 'Alpha', logo: '', joinedAt: 0 }, { id: 'gc-testgroup1', name: 'Test Group', logo: '', joinedAt: 0 }],
    },
  });
  const h3ctx = h3App.ctx;
  const rowsBefore = homeRows(h3App);
  check('h3a Alpha sorts first (newer message) before the press',
    rowsBefore[0].textContent.includes('Saved messages') && rowsBefore[1].textContent.includes('Alpha') && rowsBefore[2].textContent.includes('Test Group'));
  h3ctx.$('homeList').dispatch('pointerdown', { target: rowsBefore[1] });
  h3ctx.storeMessageInRoom('gc-testgroup1', textMsg(null, 'hg2', 'newer test group message', 'peer2', { ts: 1793000003000, name: 'PeerTwo' }));
  const rowsDuring = homeRows(h3App);
  check('h3b while the press is active the list does not re-sort under the finger',
    rowsDuring[1].textContent.includes('Alpha') && rowsDuring[2].textContent.includes('Test Group'));
  h3ctx.$('homeList').dispatch('pointerup', {});
  const rowsAfter = homeRows(h3App);
  check('h3c after release the list re-sorts (Test Group first)',
    rowsAfter[0].textContent.includes('Saved messages') && rowsAfter[1].textContent.includes('Test Group') && rowsAfter[2].textContent.includes('Alpha'));
  // Click the NEW first row (Test Group) WITHOUT ticking the fake
  // timers — the setTimeout(0) that clears the press capture must
  // not run first, or the click would resolve by position.
  h3ctx.$('homeList').dispatch('click', { target: rowsAfter[1] });
  check('h3d the click opens the pressed row (Alpha), not the row that slid under the pointer',
    h3ctx.currentGroupId === 'gc-aaaaaaaaaa');
  // C2 (2 Dec 2026): the profile-photo flow must toast, never block
  // on alert() (a blocking dialog freezes the whole tab on mobile).
  check('c2b the profile-photo flow toasts instead of blocking on alert()', (() => {
    const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const handler = src.slice(src.indexOf("$('myPhotoInput').addEventListener('change'"));
    const block = handler.slice(0, handler.indexOf("this.value='';"));
    return block.includes("showToast(L('toastPhotoTooBig'))") && block.includes("showToast(L('toastPhotoUnusable'))") && !block.includes('alert(');
  })());
  // Cross-window sync: a group added in another window appears in
  // this window's home list via the storage event (no reload).
  const stApp = loadApp({ withWindowEvents: true });
  const stctx = stApp.ctx;
  const groupsNow = JSON.parse(stApp.ls('gc_groups_v1') || '[]');
  groupsNow.push({ id: 'gc-testgroup1', name: 'Storage Group', logo: '', joinedAt: 0 });
  stctx.localStorage.setItem('gc_groups_v1', JSON.stringify(groupsNow));
  stApp.ctx.dispatchEvent({ type: 'storage', key: 'gc_groups_v1' });
  check('h3e a group added in another window appears in the home list',
    stctx.homeChats().some((c) => c.id === 'gc-testgroup1' && c.name === 'Storage Group'));

  // ------------------------------------------------ admin: creator first, assign/remove, stale publish
  const admApp = loadApp();
  const actx = admApp.ctx;
  const newId = actx.createGroup('Admin Test', '');
  check('a1 the creator of a group is its first admin automatically',
    actx.admins.some((a) => a.id === actx.myId) && actx.currentGroupId === newId);
  check('a2 the admin list travels in the meta (published on create)',
    actx.admins.length === 1 && actx.lastAdminsBy === actx.myId);
  // A seen member to promote: presence peer + pubkey mapping.
  const PEER_PUB = 'cc'.repeat(32);
  actx.peers['peer-dev-1'] = { name: 'PeerOne', lastSeen: actx.Date.now(), code: 'PEER', country: 'in', photo: '' };
  actx.E2EE.noteMemberPub('peer-dev-1', PEER_PUB);
  check('a3 an admin can assign another member as admin',
    actx.addAdmin('peer-dev-1', 'PeerOne') === true && actx.isAdminById('peer-dev-1'));
  actx.renderMemberList();
  check('a4 the member list shows no "Make admin" button for a member who already is one',
    !actx.$('memberList').innerHTML.includes('data-make-admin="peer-dev-1"'));
  // Add a second non-admin member and check the button shows for them.
  actx.peers['peer-dev-2'] = { name: 'PeerTwo', lastSeen: actx.Date.now(), code: 'PEE2', country: 'de', photo: '' };
  actx.renderMemberList();
  check('a5 the member list shows "Make admin" for a member who is not an admin yet',
    actx.$('memberList').innerHTML.includes('data-make-admin="peer-dev-2"'));
  /* Dec 2026 redesign: Group info no longer lists per-member safety
     numbers (Copy/Confirm live in a 1-to-1 chat's info instead), and
     the member list is WhatsApp-density with photo + name per row. */
  actx.openMeta();
  check('hr2a Group info shows the encryption state but no per-member safety numbers',
    (() => {
      const html = actx.$('e2eeSection').innerHTML;
      return html.indexOf('Copy number') === -1 && html.indexOf('I confirm this number') === -1 &&
        html.indexOf('Confirmed') === -1 && /ncrypt/.test(html);
    })());
  check('hr2b no "Copy number" / "I confirm this number" control exists anywhere in the app',
    (() => {
      const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
      return !src.includes('Copy number') && !src.includes('I confirm this number') &&
        !src.includes('data-copy-sn') && !src.includes('data-confirm-id');
    })());
  check('hr3a member rows stay 56px/40px avatars and home rows are 66px cards (own identity, 12 Dec)',
    (() => {
      const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
      return /\.member-row\{[^}]*min-height:\s*56px/.test(src) &&
        /\.member-row\s\.avatar[^{]*\{[^}]*width:\s*40px/.test(src) &&
        /\.chat-row\{[^}]*min-height:\s*66px/.test(src) &&
        /\.chat-row\s\.chat-avatar\{[^}]*width:\s*48px/.test(src);
    })());
  check('hr3b every member row shows the member\'s photo and name',
    (() => {
      const rows = Array.from(actx.$('memberList').querySelectorAll('.member-row'));
      return rows.some((r) => r.textContent.includes('PeerOne') && r.querySelector('.avatar')) &&
        rows.some((r) => r.textContent.includes('PeerTwo') && r.querySelector('.avatar'));
    })());
  check('a6 an admin can remove another admin',
    actx.removeAdmin('peer-dev-1') === true && !actx.isAdminById('peer-dev-1'));
  // Non-admin gate: demote myself, then I cannot assign anyone.
  check('a7 an admin can remove themselves', actx.removeAdmin(actx.myId) === true);
  check('a8 once the room has admins, a non-admin cannot change the list',
    actx.addAdmin('peer-dev-1', 'PeerOne') === false && !actx.isAdminById('peer-dev-1'));
  // Stale publish: an older adminsTs carrying a different list is ignored.
  const before = JSON.stringify(actx.admins);
  actx.applyMeta({
    v: 1, name: 'Admin Test', ts: actx.Date.now(), admins: [{ id: 'peer-dev-1', name: 'PeerOne' }],
    adminsTs: (actx.lastAdminsTs || 0) - 1000, adminsBy: 'peer-dev-1',
  }, actx.Date.now());
  check('a9 a stale admin-list publish (older adminsTs) never wipes the list',
    JSON.stringify(actx.admins) === before);
  // Claim path: an empty list lets the first member claim it.
  const claimApp = loadApp();
  const cctx = claimApp.ctx;
  check('a10 with no admins, the first member can claim admin (legacy X behaviour)',
    cctx.admins.length === 0 && cctx.claimAdmin() === true && cctx.isAdminById(cctx.myId));

  // ------------------------------------------------ add people: invite via DM
  /* First-chat setup (9 Dec 2026): the invite flow sends a DM
     message — a fresh member has no name and cannot send, so the
     harness seeds one here. The setup sheet itself is covered by
     test-login. */
  const addApp = loadApp({ seedLocalStorage: { gc_display_name: 'AddUser' } });
  const pctx = addApp.ctx;
  const gid = pctx.createGroup('Invite Test', '');
  pctx.peers['peer-dev-9'] = { name: 'Invitee', lastSeen: pctx.Date.now(), code: 'INV1', country: 'in', photo: '' };
  const INV_PUB = 'dd'.repeat(32);
  pctx.E2EE.noteMemberPub('peer-dev-9', INV_PUB);
  pctx.renderAddPeople();
  check('p1 the Add people section shows the group invite link',
    pctx.$('addPeopleSection').innerHTML.includes('#g=' + gid));
  /* Declutter (Dec 2026): the Add people essay is gone — the section
     shows the invite link + picker, and the single short line lives
     in the static Group info markup next to it. */
  check('p2 the Add people section carries no essay; the one short line is in the Group info markup',
    !pctx.$('addPeopleSection').innerHTML.includes('no global directory') &&
    !pctx.$('addPeopleSection').innerHTML.includes('They have to tap the link to join') &&
    readFileSync(new URL('../index.html', import.meta.url), 'utf8')
      .includes('Admins can add people by ID. Anyone can share the invite link.'));
  const invited = await settleInvites(addApp, pctx.inviteMemberToGroup('peer-dev-9', INV_PUB), 1);
  check('p3 inviting a seen member opens a 1-to-1 DM with them',
    invited === true && pctx.currentGroupId === pctx.dmRoomId(pctx.myNostrPub(), INV_PUB));
  check('p4 the invite link is sent as a DM message (not into the group)',
    pctx.messages.some((m) => m.type === 'text' && String(m.text || '').includes('#g=' + gid)));
  pctx.switchGroup(gid);
  check('p5 the invite text does not appear in the group itself',
    !pctx.messages.some((m) => m.type === 'text' && String(m.text || '').includes('#g=' + gid) && m.fromId === pctx.myId));

  // ------------------------------------------------ join validation
  const jApp = loadApp();
  const jctx = jApp.ctx;
  const groupsBefore = JSON.stringify(jctx.groups);
  check('j1 the Join box rejects any hyphenated string ("not-a-real-link")',
    jctx.joinGroupById('not-a-real-link') === false && jctx.currentGroupId === ''); /* phase 1 */
  check('j2 a rejected join creates no phantom group in the registry',
    JSON.stringify(jctx.groups) === groupsBefore);
  check('j3 extractGroupId rejects malformed ids and links',
    jctx.extractGroupId('not-a-real-link') === null &&
    jctx.extractGroupId('gc-abc') === null &&
    jctx.extractGroupId('https://x-group.is-a.dev/#g=not-a-real-link') === null &&
    jctx.extractGroupId('') === null);
  check('j4 extractGroupId accepts a real invite link and a bare real id',
    jctx.extractGroupId('https://x-group.is-a.dev/#g=gc-abcdefghij') === 'gc-abcdefghij' &&
    jctx.extractGroupId('gc-abcdefghij') === 'gc-abcdefghij');
  check('j5 joining with a real id works',
    jctx.joinGroupById('gc-abcdefghij') === true && jctx.currentGroupId === 'gc-abcdefghij');
  const badBoot = loadApp({ locationHash: '#g=not-a-real-link' });
  check('j6 booting with a malformed #g= link lands on home, not a phantom group',
    badBoot.ctx.currentGroupId === '' && badBoot.ctx.currentView === 'home' &&
    !badBoot.ctx.groups.some((g) => g.id === 'not-a-real-link'));
  check('j7 the removed group id is still recognised for removed-screen routing',
    jctx.extractGroupId('https://x-group.is-a.dev/#g=max-global-chat-v1') === 'max-global-chat-v1' &&
    jctx.extractGroupId('https://x-group.is-a.dev/#g=gc-abcdefghij') === 'gc-abcdefghij');
  const xBoot = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=max-global-chat-v1' });
  check('j8 booting with the removed group link shows the removed screen on Home, never joins',
    xBoot.ctx.currentGroupId === '' && xBoot.ctx.currentView === 'home' &&
    xBoot.ctx.$('removedGroupBg').classList.contains('open') && xBoot.ctx.groups.length === 0); /* phase 1 */
  check('j9 the per-group preview link (go.php?g=...) parses back to its group, and a malformed one is rejected',
    jctx.extractGroupId('https://spry-lightseagreen-eel-67.hostingersite.com/go.php?g=gc-abcdefghij') === 'gc-abcdefghij' &&
    jctx.extractGroupId('https://spry-lightseagreen-eel-67.hostingersite.com/go.php?g=max-global-chat-v1') === 'max-global-chat-v1' &&
    jctx.extractGroupId('https://spry-lightseagreen-eel-67.hostingersite.com/go.php?g=not-a-real-link') === null);

  // ------------------------------------------------ flag in chat
  const fApp = loadApp();
  const fctx = fApp.ctx;
  // A new message carrying its country inline shows the flag.
  fctx.addMessage(textMsg(fctx, 'f1', 'hello from India', 'peer-in', { name: 'Indi', country: 'in' }));
  fctx.renderAll();
  const b1 = bubble(fctx, 'f1');
  check('f1 a new message from a profile WITH country data shows the flag in the chat',
    !!b1 && b1.innerHTML.includes('flags.svg#flag-in'));
  // A message with no inline country, but a known profile country, shows the flag too.
  fctx.peers['peer-de'] = { name: 'Deut', lastSeen: fctx.Date.now(), code: 'DEU1', country: 'de', photo: '' };
  fctx.addMessage(textMsg(fctx, 'f2', 'hello from Germany', 'peer-de', { name: 'Deut' }));
  fctx.renderAll();
  const b2 = bubble(fctx, 'f2');
  check('f2 a message without an inline country falls back to the sender’s known profile country',
    !!b2 && b2.innerHTML.includes('flags.svg#flag-de'));
  // No country anywhere: no flag.
  fctx.addMessage(textMsg(fctx, 'f3', 'hello from nowhere', 'peer-xx', { name: 'NoOne' }));
  fctx.renderAll();
  const b3 = bubble(fctx, 'f3');
  check('f3 a message whose sender has no country shows no flag',
    !!b3 && !b3.innerHTML.includes('flags.svg#flag-'));

  // ------------------------------------------------ Round 5 (3 Dec 2026): DM regression + picker re-render
  // Live 18:02-18:10 on the round-4 build: a first DM arrived as a
  // placeholder, VANISHED, and only rendered ~8 min later; an invite
  // DM sent after a room switch never arrived at all; and the Add
  // members picker re-offered a current member after every send.
  // (b) a DM publish that fails on BOTH legs is queued, not ticked.
  const obAlice = makeMember();
  check('r5b0 the outbox pair boots E2EE', (await bootMember(obAlice)) === true);
  const obDmId = obAlice.ctx.dmRoomId(obAlice.pub, 'ee'.repeat(32));
  obAlice.ctx.switchDM('ee'.repeat(32));
  await obAlice.app.flush();
  // Both legs down: MQTT disconnected AND a Nostr pool that exists but never ACKs.
  takeTransportsDown(obAlice);
  obAlice.ctx.nostrPool = {};
  obAlice.ctx.nostrPublish = (chan, obj) => { obAlice.out.push({ via: 'nostr', chan, obj }); return Promise.resolve(false); };
  obAlice.out.length = 0;
  obAlice.ctx.sendMessage({ type: 'text', text: 'outbox test dm' });
  obAlice.app.tick(10); await obAlice.app.flush();
  const obMsg = obAlice.ctx.messages.find((m) => m.text === 'outbox test dm');
  check('r5b1 a DM sent with MQTT down and Nostr failing is NOT ticked sent (no false ✓✓)',
    !!obMsg && obMsg.pending === true,
    'pending=' + (obMsg && obMsg.pending) + ' outbox=' + obAlice.ctx.outbox.length);
  check('r5b2 the failed DM is queued in the outbox (not silently lost)',
    obAlice.ctx.outbox.some((m) => m.text === 'outbox test dm'),
    'outbox=' + JSON.stringify(obAlice.ctx.outbox.map((m) => m.text)));
  check('r5b3 nothing left the device on the MQTT leg while it was down',
    !obAlice.out.some((it) => it.via === 'mqtt'),
    'out=' + JSON.stringify(obAlice.out.map((it) => it.topic || it.chan)));
  // The Nostr leg alone still counts: MQTT down, Nostr ACKs.
  obAlice.ctx.nostrPublish = (chan, obj) => { obAlice.out.push({ via: 'nostr', chan, obj }); return Promise.resolve(true); };
  obAlice.ctx.sendMessage({ type: 'text', text: 'nostr-only test dm' });
  obAlice.app.tick(1100); await obAlice.app.flush();
  const obMsg2 = obAlice.ctx.messages.find((m) => m.text === 'nostr-only test dm');
  check('r5b4 MQTT down but Nostr ACKing still sends (the Nostr leg counts)',
    !!obMsg2 && obMsg2.pending === false, 'pending=' + (obMsg2 && obMsg2.pending));
  // The transport comes back: the queued message goes out.
  bringMqttUp(obAlice);
  obAlice.ctx.flushOutbox();
  await obAlice.app.flush();
  check('r5b5 the queued DM leaves on the MQTT leg once the transport is back',
    obAlice.out.some((it) => it.via === 'mqtt' && it.topic === obDmId + '/messages'),
    'out=' + JSON.stringify(obAlice.out.map((it) => it.topic || it.chan)));
  check('r5b6 the outbox is empty after the flush',
    !obAlice.ctx.outbox.some((m) => m.text === 'outbox test dm'),
    'outbox=' + JSON.stringify(obAlice.ctx.outbox.map((m) => m.text)));

  // (c) the picker never re-offers a current member after an invite send.
  /* First-chat setup (9 Dec 2026): the invite flow sends a DM
     message — a fresh member has no name and cannot send, so the
     harness seeds one here. The setup sheet itself is covered by
     test-login. */
  const r5cApp = loadApp({ seedLocalStorage: { gc_display_name: 'InviteUser' } });
  const r5cctx = r5cApp.ctx;
  const r5cgid = r5cctx.createGroup('Add Test', '');
  const P_ID = 'peer-dev-9', P_PUB = 'dd'.repeat(32), P_SK = generateSecretKey();
  const Q_ID = 'peer-dev-8', Q_PUB = 'cc'.repeat(32);
  // P is a DM contact AND a member of this group (presence heartbeat).
  // The hello carries P's name/code into the DM entry — without it the
  // picker row would read "Someone" and the check below could not tell
  // an offered member from an absent one (live, B had sent a hello).
  r5cctx.switchDM(P_PUB);
  await r5cApp.flush();
  await r5cctx.handleNostrEvent(nostrEvFor(r5cctx, 'dm-inbox-' + r5cctx.myNostrPub().slice(0, 24), 'dmhello',
    { v: 1, from: P_PUB, fromId: P_ID, name: 'BrightHeron', code: 'LQE9', country: 'in', room: r5cctx.dmRoomId(r5cctx.myNostrPub(), P_PUB), ts: r5cctx.Date.now() }, P_SK));
  await r5cApp.flush();
  r5cctx.switchGroup(r5cgid);
  await r5cApp.flush();
  await r5cctx.handleNostrEvent(nostrEvFor(r5cctx, r5cgid, 'presence',
    { id: P_ID, name: 'BrightHeron', code: 'LQE9', country: 'in', pub: P_PUB, ts: r5cctx.Date.now() }, P_SK));
  await r5cApp.flush();
  check('r5c0 the presence heartbeat records the member in the persisted seen set',
    (function () { try { const o = JSON.parse(r5cApp.ls('gc_members_seen_v1') || '{}'); return Array.isArray(o[r5cgid]) && o[r5cgid].indexOf(P_ID) >= 0; } catch (e) { return false; } })(),
    'seen=' + (r5cApp.ls('gc_members_seen_v1') || 'NONE'));
  r5cctx.renderAddPeople();
  check('r5c1 the picker does not offer a current member (before any send)',
    !r5cctx.$('addPeopleSection').innerHTML.includes('BrightHeron'));
  // Invite a different, DM-only contact — the flow switches rooms and back.
  r5cctx.peers[Q_ID] = { name: 'QuietFox', lastSeen: r5cctx.Date.now(), code: 'QFOX', country: 'us', photo: '' };
  r5cctx.E2EE.noteMemberPub(Q_ID, Q_PUB);
  /* Round 6: the Re-invite is async now — drive the pump so the
     publish settles before the switch back. */
  await settleInvites(r5cApp, r5cctx.inviteMemberToGroup(Q_ID, Q_PUB), 1);
  r5cctx.switchGroup(r5cgid);
  await r5cApp.flush();
  r5cctx.renderAddPeople();
  check('r5c2 the picker still does not offer the member after an invite send (post-send re-render)',
    !r5cctx.$('addPeopleSection').innerHTML.includes('BrightHeron'),
    r5cctx.$('addPeopleSection').innerHTML.slice(0, 300));
  check('r5c3 the invited contact is still listed as invited after the switch back',
    r5cctx.$('addPeopleSection').innerHTML.includes('QuietFox'),
    r5cctx.$('addPeopleSection').innerHTML.slice(0, 300));

  // (d) sendGroupInvite publishes to the DM room only (live 3 Dec:
  // the recipient reported seeing the invite text inside the group;
  // the sender saw no such message — verify the publish targets).
  const dAlice = makeMember();
  check('r5d0 the invite-target pair boots E2EE', (await bootMember(dAlice)) === true);
  const dgid = dAlice.ctx.createGroup('Add Test', '');
  const D_PUB = 'dd'.repeat(32);
  dAlice.ctx.peers['peer-dev-9'] = { name: 'Invitee', lastSeen: dAlice.ctx.Date.now(), code: 'INV1', country: 'in', photo: '' };
  dAlice.ctx.E2EE.noteMemberPub('peer-dev-9', D_PUB);
  dAlice.out.length = 0;
  /* Round 6: sendGroupInvite is async now — drive the pump so the
     publish settles while the DM is current. */
  const dInvited = await settleInvites(dAlice.app, dAlice.ctx.sendGroupInvite('peer-dev-9', D_PUB, dgid, true), 1);
  const dDmId = dAlice.ctx.dmRoomId(dAlice.pub, D_PUB);
  check('r5d1 sendGroupInvite opens the DM and sends the invite there',
    dInvited === true && dAlice.ctx.currentGroupId === dDmId,
    'invited=' + dInvited + ' room=' + dAlice.ctx.currentGroupId);
  check('r5d2 the invite is published to the DM room (MQTT topic carries the DM id)',
    dAlice.out.some((it) => it.via === 'mqtt' && it.topic === dDmId + '/messages'),
    'out=' + JSON.stringify(dAlice.out.map((it) => it.topic || it.chan)));
  check('r5d3 the invite is NEVER published to the group room',
    !dAlice.out.some((it) => it.via === 'mqtt' && it.topic && it.topic.indexOf(dgid + '/') === 0),
    'out=' + JSON.stringify(dAlice.out.map((it) => it.topic || it.chan)));
  dAlice.ctx.switchGroup(dgid);
  check('r5d4 the invite text is in the DM thread, not the group thread',
    (function () {
      const dmMsgs = JSON.parse(dAlice.app.ls('gc_msgs_v1:' + dDmId) || '[]');
      const gMsgs = dAlice.ctx.messages;
      return dmMsgs.some((m) => m.type === 'text' && String(m.text || '').includes('#g=' + dgid)) &&
        !gMsgs.some((m) => m.type === 'text' && String(m.text || '').includes('#g=' + dgid) && m.fromId === dAlice.ctx.myId);
    })());

  // (e) Round 6 (r6a): the FIRST invite — sent from the group via
  // the picker flow — must publish to the DM room, never the group.
  // Live 3 Dec 2026: the first invite leaked into the group (the
  // recipient saw it there, never in the DM) because the picker
  // switched back to the group before the rate-limited publish ran.
  // r5d covers only the Re-invite, which never switches back.
  const r6aAlice = makeMember();
  check('r6a0 the first-invite pair boots E2EE', (await bootMember(r6aAlice)) === true);
  const r6aGid = r6aAlice.ctx.createGroup('Add Test', '');
  const R6A_PUB = 'ee'.repeat(32);
  r6aAlice.ctx.peers['peer-r6a-1'] = { name: 'Invitee', lastSeen: r6aAlice.ctx.Date.now(), code: 'INV1', country: 'in', photo: '' };
  r6aAlice.ctx.E2EE.noteMemberPub('peer-r6a-1', R6A_PUB);
  r6aAlice.out.length = 0;
  const r6aSent = await settleInvites(r6aAlice.app, r6aAlice.ctx.inviteMembersToGroup([{ peerId: 'peer-r6a-1', peerPub: R6A_PUB }], r6aGid), 1);
  const r6aDmId = r6aAlice.ctx.dmRoomId(r6aAlice.pub, R6A_PUB);
  check('r6a1 the first invite (picker flow) sends one invite and returns to the group',
    r6aSent === 1 && r6aAlice.ctx.currentGroupId === r6aGid,
    'sent=' + r6aSent + ' room=' + r6aAlice.ctx.currentGroupId);
  check('r6a2 the first invite is published to the DM room (MQTT topic carries the DM id)',
    r6aAlice.out.some((it) => it.via === 'mqtt' && it.topic === r6aDmId + '/messages'),
    'out=' + JSON.stringify(r6aAlice.out.map((it) => it.topic || it.chan)));
  /* Scoped to the group's /messages topic: switching back to the
     group legitimately publishes its keybundle / presence / profile
     on the group topics — only a message publish there is a leak. */
  check('r6a3 the first invite is NEVER published to the group room',
    !r6aAlice.out.some((it) => it.via === 'mqtt' && it.topic === r6aGid + '/messages'),
    'out=' + JSON.stringify(r6aAlice.out.map((it) => it.topic || it.chan)));

  // (f) Round 6 (r6b): URLs in message text render as real links.
  // Live 3 Dec 2026: the recipient tapped the invite link in the
  // DM bubble twice — nothing happened; the URL was plain text.
  const r6bApp = loadApp();
  const r6bCtx = r6bApp.ctx;
  r6bCtx.addMessage(textMsg(r6bCtx, 'r6b-m1', 'Join the "Add Test" group on X Group: https://x-group.is-a.dev/#g=gc-abc123', 'peer1'));
  r6bCtx.renderAll();
  const r6bBub = bubble(r6bCtx, 'r6b-m1');
  const r6bLinks = r6bBub ? r6bBub.querySelectorAll('a') : [];
  check('r6b0 an invite link in a message bubble renders as a link element',
    r6bLinks.length === 1 && r6bLinks[0].getAttribute('href') === '#g=gc-abc123' /* own-domain invite rewritten to in-app fragment (old-domain rescue) */,
    'bubble=' + (r6bBub ? r6bBub.innerHTML.slice(0, 300) : 'NONE'));
  check('r6b1 our own invite link has no target=_blank (it opens in-app, same tab)',
    r6bLinks.length === 1 && r6bLinks[0].getAttribute('target') === null,
    'target=' + (r6bLinks[0] ? r6bLinks[0].getAttribute('target') : 'NONE'));
  const r6bExt = r6bCtx.formatHtml('see https://example.com/page?a=1&b=2 ok');
  check('r6b2 an external URL renders as a link opening in a new tab',
    r6bExt.includes('<a href="https://example.com/page?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">'),
    r6bExt.slice(0, 200));
  check('r6b3 a URL inside a code span is not linkified',
    !r6bCtx.formatHtml('run `https://example.com/x` first').includes('<a href'),
    r6bCtx.formatHtml('run `https://example.com/x` first').slice(0, 200));
  check('r6b4 trailing punctuation stays outside the link',
    r6bCtx.formatHtml('see https://example.com/x.').includes('<a href="https://example.com/x" target="_blank" rel="noopener noreferrer">https://example.com/x</a>.'),
    r6bCtx.formatHtml('see https://example.com/x.').slice(0, 200));
  check('r6b5 bold markers around a link still format, and the link survives',
    r6bCtx.formatHtml('*see https://example.com/x*').includes('<b>see <a href="https://example.com/x" target="_blank" rel="noopener noreferrer">https://example.com/x</a></b>'),
    r6bCtx.formatHtml('*see https://example.com/x*').slice(0, 200));

  // (g) Round 6 (r6c): a peer's real code is never overwritten by a
  // provisional one. Live 3 Dec 2026: after a reload the home list
  // showed E's provisional code, then flipped to the real code on
  // DM open — a backfilled early profile overwrote the live
  // heartbeat in memberInfo, and the DM entry stamped it as real.
  const r6cApp = loadApp();
  const r6cCtx = r6cApp.ctx;
  r6cCtx.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); r6cCtx.switchGroup('gc-aaaaaaaaaa'); /* phase 1 */
  const R6C_ID = 'peer-r6c-1', R6C_PUB = 'cc'.repeat(32), R6C_SK = generateSecretKey();
  /* The peer's deterministic provisional code (the same mapping the
     app uses for its own provisional code) — the stale value a
     backfill replays. 'REAL' is the counter-assigned code. */
  function r6cProvCode(id) {
    let seq = r6cCtx.provisionalSeqFor(id), guard = 0;
    while (r6cCtx.isRudeCode(r6cCtx.seqToCode(seq)) && guard < 100) { seq = (seq % (r6cCtx.CODE_MOD - 1)) + 1; guard++; }
    return r6cCtx.seqToCode(seq);
  }
  const R6C_PROV = r6cProvCode(R6C_ID);
  // 1) A backfilled early profile carries the provisional code, then
  //    the live heartbeat carries the real code: memberInfo must
  //    show the real one.
  r6cCtx.Profiles.ingress({ v: 1, id: R6C_ID, name: 'Coder', code: R6C_PROV, prov: true, country: 'in', photo: '', ts: r6cCtx.Date.now() }, 'nostr');
  await r6cCtx.handleNostrEvent(nostrEvFor(r6cCtx, 'gc-aaaaaaaaaa', 'presence',
    { id: R6C_ID, name: 'Coder', code: 'REAL', prov: false, country: 'in', pub: R6C_PUB, ts: r6cCtx.Date.now() }, R6C_SK));
  await r6cApp.flush();
  check('r6c0 a live heartbeat with the real code beats a backfilled provisional profile',
    r6cCtx.memberInfo(R6C_ID).code === 'REAL' && r6cCtx.memberInfo(R6C_ID).codeProv === false,
    'code=' + r6cCtx.memberInfo(R6C_ID).code + ' prov=' + r6cCtx.memberInfo(R6C_ID).codeProv);
  // 2) A later provisional heartbeat must not knock the real code out.
  await r6cCtx.handleNostrEvent(nostrEvFor(r6cCtx, 'gc-aaaaaaaaaa', 'presence',
    { id: R6C_ID, name: 'Coder', code: R6C_PROV, prov: true, country: 'in', pub: R6C_PUB, ts: r6cCtx.Date.now() }, R6C_SK));
  await r6cApp.flush();
  check('r6c1 a provisional heartbeat never overwrites a known real code',
    r6cCtx.memberInfo(R6C_ID).code === 'REAL',
    'code=' + r6cCtx.memberInfo(R6C_ID).code);
  // 3) A real profile, then a newer provisional profile: the stored
  //    real code must survive the ingress.
  r6cCtx.Profiles.ingress({ v: 1, id: R6C_ID, name: 'Coder', code: 'REAL', prov: false, country: 'in', photo: '', ts: r6cCtx.Date.now() + 2000 }, 'nostr');
  r6cCtx.Profiles.ingress({ v: 1, id: R6C_ID, name: 'Coder', code: R6C_PROV, prov: true, country: 'in', photo: '', ts: r6cCtx.Date.now() + 3000 }, 'nostr');
  check('r6c2 a newer provisional profile never overwrites a stored real code',
    r6cCtx.Profiles._map[R6C_ID].code === 'REAL' && r6cCtx.memberInfo(R6C_ID).code === 'REAL',
    'stored=' + r6cCtx.Profiles._map[R6C_ID].code + ' shown=' + r6cCtx.memberInfo(R6C_ID).code);
  // 4) The DM entry follows the real code (the home list reads it).
  r6cCtx.E2EE.noteMemberPub(R6C_ID, R6C_PUB);
  const r6cEnt = r6cCtx.ensureDM(R6C_PUB);
  check('r6c3 the DM entry keeps the real code after a refresh',
    r6cEnt && r6cEnt.code === 'REAL' && r6cEnt.codeProv === false,
    'code=' + (r6cEnt && r6cEnt.code) + ' prov=' + (r6cEnt && r6cEnt.codeProv));

  // ------------------------------------------------ Round 7 (r7a/r7b): the first invite must DECRYPT at the peer.
  // Live 3 Dec 2026, 19:20-19:30: the first invite ARRIVED in F's DM
  // (routing fixed in round 6) but stayed a permanent locked
  // placeholder — never healed in 90s+ and "Try again" did not help —
  // while A's plain DMs to F arrived readable. Root causes, verified
  // in code: (1) the invite is never marked for the round-3 re-send
  // (markDmPending only fires when the peer's bundle is unknown —
  // the invite flow's peer IS known); (2) switching back to the
  // group re-fires isNew bundles (onRoomSwitch wipes the map) and
  // the join rotation 5s later DESTROYS the invite's key, so no
  // later keydist can ever open it; (3) "Try again" could not work
  // either — a keyreq from a room the sender is not sitting in was
  // never subscribed (no 'keyreq' in the background topics) and
  // never routed (no branch in handleBackgroundEvent), and the
  // answer would have gone out on the sender's current room's
  // topics anyway. H1 (encrypted under the group key) is wrong:
  // there is one global sender key; the invite was encrypted under
  // the DM's current key — the key was destroyed and never re-sent.
  // Scenario A: Alice invites Bob (first invite, picker flow) with
  // a third member Carol already known, so the switch-back
  // re-delivers a KNOWN bundle.
  const r7aAlice = makeMember(), r7aBob = makeMember(), r7aCarol = makeMember();
  check('r7a0 the invite pair boots E2EE', (await bootMember(r7aAlice)) === true && (await bootMember(r7aBob)) === true && (await bootMember(r7aCarol)) === true);
  const r7aGid = r7aAlice.ctx.createGroup('Add Test', '');
  const r7aDmId = r7aAlice.ctx.dmRoomId(r7aAlice.pub, r7aBob.pub);
  // Carol's bundle arrives in the group (genuinely new — the first
  // rotation is legitimate); settle it before the invite.
  await r7aCarol.ctx.E2EE.publishMyBundle();
  await r7aCarol.app.flush();
  const r7aCarolBundleEv = takeOut(r7aCarol, TOPIC + '/keybundle')[0].obj;
  await r7aAlice.ctx.E2EE.ingressKeyBundle(r7aCarolBundleEv, 'mqtt');
  await r7aAlice.app.flush();
  r7aAlice.app.tick(5000); await r7aAlice.app.flush();
  const r7aDistBase = r7aAlice.ctx.E2EE._debug.distId();
  // Bob's hello creates Alice's DM entry; Bob's bundle arrives on
  // the DM topic while Alice sits in the group (background path —
  // recorded, no rotation, no distribution, exactly as live).
  await r7aAlice.ctx.handleNostrEvent(nostrEvFor(r7aAlice.ctx, 'dm-inbox-' + r7aAlice.pub.slice(0, 24), 'dmhello',
    { v: 1, from: r7aBob.pub, fromId: r7aBob.ctx.myId, name: r7aBob.ctx.myName, code: 'BOB1', country: 'in', room: r7aDmId, ts: r7aAlice.ctx.Date.now() }, r7aBob.sk));
  await r7aAlice.app.flush();
  await r7aBob.ctx.E2EE.publishMyBundle();
  await r7aBob.app.flush();
  const r7aBobBundle = JSON.parse(takeOut(r7aBob, TOPIC + '/keybundle')[0].obj.content);
  await r7aAlice.ctx.handleNostrEvent(nostrEvFor(r7aAlice.ctx, r7aDmId, 'keybundle', r7aBobBundle, r7aBob.sk));
  await r7aAlice.app.flush();
  // The first invite, picker flow, from the group.
  r7aAlice.out.length = 0;
  const r7aSent = await settleInvites(r7aAlice.app, r7aAlice.ctx.inviteMembersToGroup([{ peerId: r7aBob.ctx.myId, peerPub: r7aBob.pub }], r7aGid), 1);
  const r7aDmStored = JSON.parse(r7aAlice.app.ls('gc_msgs_v1:' + r7aDmId) || '[]');
  const r7aInvite = r7aDmStored.find((m) => m.type === 'text' && String(m.text || '').includes('#g=' + r7aGid));
  const r7aInviteId = r7aInvite && r7aInvite.id;
  const r7aInviteEnv = r7aAlice.out.find((it) => it.via === 'mqtt' && it.topic === r7aDmId + '/messages' && it.obj && it.obj.id === r7aInviteId);
  check('r7a1 the first invite sends and returns to the group',
    r7aSent === 1 && r7aAlice.ctx.currentGroupId === r7aGid && !!r7aInviteEnv,
    'sent=' + r7aSent + ' room=' + r7aAlice.ctx.currentGroupId + ' env=' + !!r7aInviteEnv);
  const r7aPending = JSON.parse(r7aAlice.app.ls('gc_dm_pending_v1') || '{}');
  check('r7a2 the invite is marked for the re-send backstop (it is a DM message whose key may not have reached the peer)',
    !!r7aInviteId && Array.isArray(r7aPending[r7aDmId]) && r7aPending[r7aDmId].indexOf(r7aInviteId) >= 0,
    'pending=' + JSON.stringify(r7aPending));
  // Carol's bundle re-arrives after the switch-back (a KNOWN member,
  // re-delivered after the wipe) — this must NOT rotate the key.
  await r7aAlice.ctx.E2EE.ingressKeyBundle(r7aCarolBundleEv, 'mqtt');
  await r7aAlice.app.flush();
  r7aAlice.app.tick(5000); await r7aAlice.app.flush();
  check('r7a3 a re-arriving KNOWN bundle does not rotate the sender key (the invite’s DM key survives the switch-back)',
    !!r7aInviteEnv && r7aAlice.ctx.E2EE._debug.distId(r7aDmId) === r7aInviteEnv.obj.dist && r7aAlice.ctx.E2EE._debug.distId() === r7aDistBase,
    'inviteDist=' + (r7aInviteEnv && r7aInviteEnv.obj.dist) + ' now=' + r7aAlice.ctx.E2EE._debug.distId() + ' base=' + r7aDistBase);
  // The invite envelope reaches Bob WITHOUT any keydist (the live
  // loss: envelope arrived, distribution did not) — a placeholder.
  // (Guarded: on a build where the invite never reaches the DM room
  // at all, there is no envelope to deliver — the check below then
  // fails on the empty history instead of throwing.)
  if (r7aInviteEnv) {
    await r7aBob.ctx.handleNostrEvent(nostrEvFor(r7aBob.ctx, r7aDmId, 'messages', r7aInviteEnv.obj, r7aAlice.sk));
    await r7aBob.app.flush();
  }
  for (let i = 0; i < 4; i++) { r7aBob.app.tick(15000); await r7aBob.app.flush(); }
  const r7aBobStored0 = JSON.parse(r7aBob.app.ls('gc_msgs_v1:' + r7aDmId) || '[]');
  check('r7a4 (control) the invite with no keydist files as a placeholder at the peer',
    r7aBobStored0.some((m) => m.id === r7aInviteId && m._undecryptable === true && m.text === ''),
    JSON.stringify(r7aBobStored0));

  // (r7b) "Try again": Bob asks for Alice's key by name from the DM
  // while Alice sits in the group. The request must be routed (it
  // was never subscribed/routed for background rooms) and answered
  // on the DM room's topics (not the group Alice is looking at).
  // Bob's bundle re-arrives at Alice first (his 60s republish), so
  // she holds it and can encrypt the answer to him.
  await r7aAlice.ctx.handleNostrEvent(nostrEvFor(r7aAlice.ctx, r7aDmId, 'keybundle', r7aBobBundle, r7aBob.sk));
  await r7aAlice.app.flush();
  r7aAlice.out.length = 0;
  // Hardening: the keyreq is a signed event naming the DM room + dist.
  r7aBob.ctx.E2EE.requestKeys(r7aAlice.pub, r7aInviteEnv && r7aInviteEnv.obj.dist, r7aDmId);
  await r7aBob.app.flush();
  const r7bReqEv = takeOut(r7aBob, r7aDmId + '/keyreq').pop().obj;
  await r7aAlice.ctx.handleNostrEvent(nostrEvFor(r7aAlice.ctx, r7aDmId, 'keyreq', r7bReqEv, r7aBob.sk));
  await r7aAlice.app.flush();
  const r7bAnswerKd = r7aAlice.out.find((it) => it.via === 'mqtt' && it.topic === r7aDmId + '/keydist' && it.obj && it.obj.to === r7aBob.pub);
  const r7bAnswerBundle = r7aAlice.out.find((it) => it.via === 'mqtt' && it.topic === r7aDmId + '/keybundle');
  check('r7b0 the keyreq from a background room is answered on the DM room’s topics (keydist + bundle), never the group’s',
    !!r7bAnswerKd && !!r7bAnswerBundle && !r7aAlice.out.some((it) => it.via === 'mqtt' && it.topic && it.topic.indexOf(r7aGid + '/keydist') === 0),
    'out=' + JSON.stringify(r7aAlice.out.map((it) => it.topic)));
  // Deliver the answer to Bob (bundle first, then keydist — the
  // order the answer publishes in) and the placeholder must heal.
  if (r7bAnswerBundle) {
    await r7aBob.ctx.handleNostrEvent(nostrEvFor(r7aBob.ctx, r7aDmId, 'keybundle', JSON.parse(r7bAnswerBundle.obj.content), r7aAlice.sk));
    await r7aBob.app.flush();
  }
  if (r7bAnswerKd) {
    await r7aBob.ctx.handleNostrEvent(nostrEvFor(r7aBob.ctx, r7aDmId, 'keydist', r7bAnswerKd.obj, r7aAlice.sk));
    await r7aBob.app.flush();
  }
  const r7aBobStored1 = JSON.parse(r7aBob.app.ls('gc_msgs_v1:' + r7aDmId) || '[]');
  check('r7b1 "Try again" heals the invite placeholder (the key survived, so the current distribution opens it)',
    r7aBobStored1.some((m) => m.id === r7aInviteId && m.text && m.text.includes('#g=' + r7aGid) && m._e2ee === true) &&
    !r7aBobStored1.some((m) => m.id === r7aInviteId && m._undecryptable === true),
    JSON.stringify(r7aBobStored1));

  // (r7b, second path) The re-send: a fresh pair, the invite
  // envelope delivered without a keydist, then Alice re-enters the
  // DM and Bob's bundle arrives — the marked invite must go out
  // again under the current key, same id, and read at Bob.
  const r7bAlice = makeMember(), r7bBob = makeMember();
  check('r7b2 the re-send pair boots E2EE', (await bootMember(r7bAlice)) === true && (await bootMember(r7bBob)) === true);
  const r7bGid = r7bAlice.ctx.createGroup('Add Test', '');
  const r7bDmId = r7bAlice.ctx.dmRoomId(r7bAlice.pub, r7bBob.pub);
  await r7bAlice.ctx.handleNostrEvent(nostrEvFor(r7bAlice.ctx, 'dm-inbox-' + r7bAlice.pub.slice(0, 24), 'dmhello',
    { v: 1, from: r7bBob.pub, fromId: r7bBob.ctx.myId, name: r7bBob.ctx.myName, code: 'BOB1', country: 'in', room: r7bDmId, ts: r7bAlice.ctx.Date.now() }, r7bBob.sk));
  await r7bAlice.app.flush();
  await r7bBob.ctx.E2EE.publishMyBundle();
  await r7bBob.app.flush();
  const r7bBobBundle = JSON.parse(takeOut(r7bBob, TOPIC + '/keybundle')[0].obj.content);
  await r7bAlice.ctx.handleNostrEvent(nostrEvFor(r7bAlice.ctx, r7bDmId, 'keybundle', r7bBobBundle, r7bBob.sk));
  await r7bAlice.app.flush();
  r7bAlice.out.length = 0;
  await settleInvites(r7bAlice.app, r7bAlice.ctx.inviteMembersToGroup([{ peerId: r7bBob.ctx.myId, peerPub: r7bBob.pub }], r7bGid), 1);
  const r7bDmStored = JSON.parse(r7bAlice.app.ls('gc_msgs_v1:' + r7bDmId) || '[]');
  const r7bInvite = r7bDmStored.find((m) => m.type === 'text' && String(m.text || '').includes('#g=' + r7bGid));
  const r7bInviteId = r7bInvite && r7bInvite.id;
  const r7bInviteEnv = r7bAlice.out.find((it) => it.via === 'mqtt' && it.topic === r7bDmId + '/messages' && it.obj && it.obj.id === r7bInviteId);
  if (r7bInviteEnv) {
    await r7bBob.ctx.handleNostrEvent(nostrEvFor(r7bBob.ctx, r7bDmId, 'messages', r7bInviteEnv.obj, r7bAlice.sk));
    await r7bBob.app.flush();
  }
  for (let i = 0; i < 4; i++) { r7bBob.app.tick(15000); await r7bBob.app.flush(); }
  // Alice re-enters the DM; Bob's bundle arrives (foreground now).
  r7bAlice.ctx.switchDM(r7bBob.pub);
  await r7bAlice.app.flush();
  r7bAlice.out.length = 0;
  await r7bAlice.ctx.handleNostrEvent(nostrEvFor(r7bAlice.ctx, r7bDmId, 'keybundle', r7bBobBundle, r7bBob.sk));
  await r7bAlice.app.flush();
  const r7bResent = r7bAlice.out.find((it) => it.via === 'mqtt' && it.topic === r7bDmId + '/messages' && it.obj && it.obj.id === r7bInviteId);
  check('r7b3 the marked invite is re-sent under the current key (same id) when the peer’s bundle arrives in the DM',
    !!r7bResent,
    'out=' + JSON.stringify(r7bAlice.out.map((it) => (it.topic || it.chan) + ':' + (it.obj && it.obj.id))));
  // Deliver the re-send to Bob (Alice's bundle + keydist first, so
  // he can open it) and it must read.
  const r7bAliceBundleEv = r7bAlice.out.find((it) => it.via === 'mqtt' && it.topic === r7bDmId + '/keybundle');
  const r7bKd = r7bAlice.out.filter((it) => it.via === 'mqtt' && it.topic === r7bDmId + '/keydist' && it.obj && it.obj.to === r7bBob.pub);
  if (r7bAliceBundleEv) {
    await r7bBob.ctx.handleNostrEvent(nostrEvFor(r7bBob.ctx, r7bDmId, 'keybundle', JSON.parse(r7bAliceBundleEv.obj.content), r7bAlice.sk));
    await r7bBob.app.flush();
  }
  for (const kd of r7bKd) {
    await r7bBob.ctx.handleNostrEvent(nostrEvFor(r7bBob.ctx, r7bDmId, 'keydist', kd.obj, r7bAlice.sk));
    await r7bBob.app.flush();
  }
  if (r7bResent) {
    await r7bBob.ctx.handleNostrEvent(nostrEvFor(r7bBob.ctx, r7bDmId, 'messages', r7bResent.obj, r7bAlice.sk));
    await r7bBob.app.flush();
  }
  const r7bBobStored = JSON.parse(r7bBob.app.ls('gc_msgs_v1:' + r7bDmId) || '[]');
  check('r7b4 the re-sent invite reads at the peer (no duplicate, same id)',
    r7bBobStored.filter((m) => m.id === r7bInviteId).length === 1 &&
    r7bBobStored.some((m) => m.id === r7bInviteId && m.text && m.text.includes('#g=' + r7bGid) && m._e2ee === true),
    JSON.stringify(r7bBobStored));

  // ------------------------------------------------ Round 7 (r7c): a peer’s code upgrade must reach the other side.
  // Live 3 Dec 2026: F's own header showed PUJZ, but A's home list
  // and picker kept BCID (F's provisional code) even after a full
  // reload. Root causes, verified in code: (1) UserCode._announce
  // on upgrade re-sends presence + profile but NOT the DM hello —
  // the only channel that writes the DM entry directly — and no
  // hello is ever re-sent once the peer has spoken (dmHelloNeeded);
  // (2) background presence is never subscribed/handled, so the
  // upgraded heartbeat never reaches a client in another room;
  // (3) refreshDmProfile updates the entry in memory but ensureDM
  // never persists it for an existing entry, so a reload restores
  // the hello-time provisional code.
  const r7cFrank = makeMember(), r7cAlice = makeMember();
  check('r7c0 the code pair boots E2EE', (await bootMember(r7cFrank)) === true && (await bootMember(r7cAlice)) === true);
  const r7cDmId = r7cFrank.ctx.dmRoomId(r7cFrank.pub, r7cAlice.pub);
  function r7cProvCode(id) {
    let seq = r7cFrank.ctx.provisionalSeqFor(id), guard = 0;
    while (r7cFrank.ctx.isRudeCode(r7cFrank.ctx.seqToCode(seq)) && guard < 100) { seq = (seq % (r7cFrank.ctx.CODE_MOD - 1)) + 1; guard++; }
    return r7cFrank.ctx.seqToCode(seq);
  }
  const R7C_PROV = r7cProvCode(r7cFrank.ctx.myId);
  // Frank's entry at Alice starts on the provisional code (his early
  // hello, built before the counter answered).
  await r7cAlice.ctx.handleNostrEvent(nostrEvFor(r7cAlice.ctx, 'dm-inbox-' + r7cAlice.pub.slice(0, 24), 'dmhello',
    { v: 1, from: r7cFrank.pub, fromId: r7cFrank.ctx.myId, name: r7cFrank.ctx.myName, code: R7C_PROV, prov: true, country: 'in', room: r7cDmId, ts: r7cAlice.ctx.Date.now() }, r7cFrank.sk));
  await r7cAlice.app.flush();
  check('r7c1 (setup) Alice’s entry starts on Frank’s provisional code',
    r7cAlice.ctx.dmEntry(r7cFrank.pub) && r7cAlice.ctx.dmEntry(r7cFrank.pub).code === R7C_PROV,
    'code=' + (r7cAlice.ctx.dmEntry(r7cFrank.pub) && r7cAlice.ctx.dmEntry(r7cFrank.pub).code));
  // Frank opens the DM with Alice (so he has an entry to re-hello
  // to), then his code upgrades and he announces it.
  r7cFrank.ctx.ensureDM(r7cAlice.pub);
  await r7cFrank.app.flush();
  r7cFrank.out.length = 0;
  r7cFrank.ctx.UserCode._state = { seq: 12345, code: 'REAL', provisional: false };
  r7cFrank.ctx.UserCode._announce();
  await r7cFrank.app.flush();
  const r7cHellos = hellosOut(r7cFrank);
  check('r7c2 the code upgrade re-sends Frank’s DM hello with the real code (prov:false)',
    r7cHellos.some((h) => {
      const o = h.obj || (h.ev && JSON.parse(h.ev.content));
      return o && o.code === 'REAL' && o.prov === false;
    }),
    'hellos=' + JSON.stringify(r7cHellos.map((h) => h.obj || (h.ev && h.ev.content))));
  // (control) The receiver already accepted a prov:false hello over
  // a stored provisional code (round 3) — deliver it and the entry
  // follows, persisted.
  const r7cReHello = r7cHellos.map((h) => h.obj || (h.ev && JSON.parse(h.ev.content))).find((o) => o && o.code === 'REAL');
  if (r7cReHello) {
    await r7cAlice.ctx.handleNostrEvent(nostrEvFor(r7cAlice.ctx, 'dm-inbox-' + r7cAlice.pub.slice(0, 24), 'dmhello', r7cReHello, r7cFrank.sk));
    await r7cAlice.app.flush();
  }
  const r7cSaved1 = JSON.parse(r7cAlice.app.ls('gc_dms_v1') || '[]');
  check('r7c3 (control) a prov:false re-hello upgrades the receiver’s entry, persisted',
    !!r7cReHello && r7cAlice.ctx.dmEntry(r7cFrank.pub).code === 'REAL' &&
    r7cSaved1.some((d) => d.peerPub === r7cFrank.pub && d.code === 'REAL'),
    'entry=' + (r7cAlice.ctx.dmEntry(r7cFrank.pub) && r7cAlice.ctx.dmEntry(r7cFrank.pub).code) + ' saved=' + JSON.stringify(r7cSaved1));
  // The refresh path: reset Alice's entry to provisional, then a
  // REAL profile arrives (background) and Alice opens the DM — the
  // refreshed code must be PERSISTED, so a reload keeps it.
  const r7cEnt2 = r7cAlice.ctx.dmEntry(r7cFrank.pub);
  r7cEnt2.code = R7C_PROV; r7cEnt2.codeProv = true;
  r7cAlice.ctx.saveDMs();
  r7cAlice.ctx.Profiles.ingress({ v: 1, id: r7cFrank.ctx.myId, name: r7cFrank.ctx.myName, code: 'REAL', prov: false, country: 'in', photo: '', ts: r7cAlice.ctx.Date.now() + 5000 }, 'nostr');
  r7cAlice.ctx.switchDM(r7cFrank.pub);
  await r7cAlice.app.flush();
  const r7cSaved2 = JSON.parse(r7cAlice.app.ls('gc_dms_v1') || '[]');
  check('r7c4 opening the DM persists the refreshed real code (a reload keeps it)',
    r7cSaved2.some((d) => d.peerPub === r7cFrank.pub && d.code === 'REAL'),
    'saved=' + JSON.stringify(r7cSaved2));
  // The sync path: reset to provisional again, a REAL profile
  // arrives — the entry must follow at once, without opening the DM.
  const r7cEnt3 = r7cAlice.ctx.dmEntry(r7cFrank.pub);
  r7cEnt3.code = R7C_PROV; r7cEnt3.codeProv = true;
  r7cAlice.ctx.saveDMs();
  r7cAlice.ctx.Profiles.ingress({ v: 1, id: r7cFrank.ctx.myId, name: r7cFrank.ctx.myName, code: 'REAL', prov: false, country: 'in', photo: '', ts: r7cAlice.ctx.Date.now() + 9000 }, 'nostr');
  await r7cAlice.app.flush();
  const r7cSaved3 = JSON.parse(r7cAlice.app.ls('gc_dms_v1') || '[]');
  check('r7c5 a newer real profile syncs the DM entry at once (no DM open needed), persisted',
    r7cAlice.ctx.dmEntry(r7cFrank.pub).code === 'REAL' &&
    r7cSaved3.some((d) => d.peerPub === r7cFrank.pub && d.code === 'REAL'),
    'entry=' + r7cAlice.ctx.dmEntry(r7cFrank.pub).code + ' saved=' + JSON.stringify(r7cSaved3));

  // ------------------------------------------------ Stream 1: DM info safety number (B-6/B-7) + phantom groups (B-13)
  {
    const tim = makeMember();
    const tom = makeMember();
    check('r8a Tim and Tom boot E2EE', (await bootMember(tim)) === true && (await bootMember(tom)) === true);
    const timDmId = tim.ctx.dmRoomId(tim.pub, tom.pub);
    tim.ctx.switchDM(tom.pub);
    tim.ctx.renderDmInfo();
    check('r8b before keys arrive the DM info says the safety number appears once keys are exchanged',
      tim.ctx.$('dmE2eeSection').textContent.includes('appears once keys have been exchanged'));
    /* Tom's bundle arrives while the dialog is open: the dialog must
       re-render with the safety number instead of staying stale. */
    tim.ctx.$('dmInfoModalBg').classList.add('open');
    const bundleEv = (tom.out.find((o) => o.topic && o.topic.endsWith('/keybundle')) || {}).obj;
    check('r8c Tom published a signed key bundle', !!bundleEv && typeof bundleEv.content === 'string');
    await tim.ctx.E2EE.ingressKeyBundle(bundleEv, 'mqtt');
    await tim.app.flush();
    const sn = tim.ctx.E2EE.safetyNumber(tom.pub);
    check('r8d the DM info refreshes when keys arrive (safety number appears with the dialog open)',
      typeof sn === 'string' && sn.length > 20 &&
      tim.ctx.$('dmE2eeSection').textContent.includes(sn));
    /* B-7: the peer's identity key changes — the dialog surfaces it
       with a Confirm button wired to E2EE.confirmIdentity(). */
    tim.ctx.E2EE.changedIdentity()[tom.pub] = true;
    tim.ctx.renderDmInfo();
    check('r8e an identity change surfaces in the DM info with a Confirm button',
      tim.ctx.$('dmE2eeSection').textContent.includes('Safety number changed') &&
      !!tim.ctx.$('dmConfirmIdentityBtn'));
    tim.ctx.$('dmConfirmIdentityBtn').click();
    check('r8f confirming the new identity clears the warning (safety number shown again)',
      !tim.ctx.$('dmE2eeSection').textContent.includes('Safety number changed') &&
      tim.ctx.$('dmE2eeSection').textContent.includes(sn));
    /* B-6 error state: encryption failed to start. */
    const tim2 = makeMember();
    await bootMember(tim2);
    tim2.ctx.switchDM(tom.pub);
    tim2.ctx.E2EE.onWasmFailed();
    tim2.ctx.renderDmInfo();
    check('r8g when encryption failed to start the DM info shows a distinct error state',
      tim2.ctx.$('dmE2eeSection').textContent.includes('Encryption failed to start'));
  }
  {
    const app = loadApp();
    const ctx = app.ctx;
    const PH = 'gc-phantom001';
    check('r8h joining a well-formed id with no group behind it still opens (nothing is known yet)',
      ctx.joinGroupById(PH) === true && ctx.currentGroupId === PH);
    ctx.showChatView(); /* the banner belongs to the visible room */
    check('r8i the phantom group shows the join-checking waiting panel in the chat',
      typeof ctx.phantomGroupState === 'function' && ctx.phantomGroupState(PH) === 'waiting' &&
      ctx.isJoinWaiting(PH) === true &&
      ctx.$('app').getAttribute('data-join-waiting') === '1' &&
      ctx.$('joinWaitingText').textContent.includes('Checking this group') &&
      ctx.$('phantomBanner').style.display === 'none');
    check('r8j a group with a saved meta is known, not a phantom',
      (() => {
        ctx.localStorage.setItem('gc_meta_v1:' + PH, JSON.stringify({ name: 'Real', ts: 100 }));
        return typeof ctx.phantomGroupState === 'function' && ctx.phantomGroupState(PH) === 'known';
      })());
    ctx.localStorage.removeItem('gc_meta_v1:' + PH);
    app.tick(31000);
    ctx.renderJoinWaiting();
    check('r8k after 30 seconds with no group info the waiting panel flips to timed-out with a Leave button',
      typeof ctx.phantomGroupState === 'function' && ctx.phantomGroupState(PH, ctx.Date.now()) === 'timed-out' &&
      ctx.$('joinWaitingText').textContent.includes('No group found') &&
      ctx.$('joinWaitingLeaveBtn').style.display !== 'none');
    ctx.$('joinWaitingLeaveBtn').click();
    ctx.$('confirmSheetBg').querySelector('[data-confirm-yes]').click();
    check('r8l Leave drops the phantom entry and returns home',
      !ctx.groupEntry(PH) && ctx.currentGroupId === ''); /* phase 1: leaving falls back Home */
  }

  console.log(`\n${pass} passed, ${fail} failed (of ${pass + fail})`);
  if (failures.length) console.log('Failures:\n - ' + failures.join('\n - '));
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
