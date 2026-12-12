// Stream 3 harness tests — per-chat mute, drafts (P-2 verification),
// group description, QR-code invite, local block, poll upgrades
// (anonymous voting + end time, which was already built), chat
// export/backup.
// Run: node test-features-f3.mjs   (exit 0 = all checks pass)
import { loadApp as loadAppRaw } from './harness.mjs';
/* Phase 1: no default group — open a real group (Alpha); map old
   un-suffixed room seed keys to its suffixed keys. */
function loadApp(opts = {}) {
  const seed = { ...(opts.seedLocalStorage || {}) };
  for (const base of ['gc_msgs_v1','gc_meta_v1','gc_draft_v1','gc_scroll_v1','gc_reactions_v1','gc_pins_v1','gc_starred_v1']) {
    if (base in seed && !(base + ':gc-aaaaaaaaaa' in seed)) seed[base + ':gc-aaaaaaaaaa'] = seed[base];
    delete seed[base];
  }
  if (!seed.gc_groups_v1) seed.gc_groups_v1 = JSON.stringify([{ id: 'gc-aaaaaaaaaa', name: 'Alpha', logo: '', joinedAt: 1 }]);
  const { noOpenRoom, ...rawOpts } = opts; const app = loadAppRaw({ ...rawOpts, seedLocalStorage: seed });
  if (!opts.locationHash && !opts.noOpenRoom) {
    app.ctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha');
    app.ctx.switchGroup('gc-aaaaaaaaaa');
    if (opts.withHistory) app.ctx.showChatView();
  }
  return app;
}
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0; const failures = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS: ' + name); }
  else { fail++; failures.push(name); console.log('FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}

class FakeNotification {
  constructor(title, opts) { FakeNotification.instances.push({ title, opts }); }
  static requestPermission() { return Promise.resolve(FakeNotification.permission); }
}
FakeNotification.instances = [];
FakeNotification.permission = 'granted';

function fakeSub(endpoint) {
  return {
    endpoint,
    options: { applicationServerKey: null },
    keys: { p256dh: 'BP_test_p256dh', auth: 'test_auth' },
    toJSON() { return { endpoint: this.endpoint, keys: this.keys }; },
  };
}

function makeApp(opts = {}) {
  /* First-chat setup (9 Dec 2026): a fresh member has no name and
     cannot send until they pick one — seed one so every test member
     is an "existing member". The setup sheet itself is covered by
     test-login. */
  const seeds = { ...(opts.seedLS || {}) };
  if (!seeds.gc_display_name) seeds.gc_display_name = 'F3User';
  const app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: seeds });
  const ctx = app.ctx;
  ctx.groupName = 'X';
  FakeNotification.instances = [];
  FakeNotification.permission = 'granted';
  ctx.Notification = FakeNotification;
  const swShown = [];
  const reg = {
    showNotification: (t, o) => { swShown.push({ title: t, opts: o }); return Promise.resolve(); },
    getNotifications: async () => [],
    pushManager: {
      _sub: opts.existingSub || null,
      getSubscription: async function () { return this._sub; },
      subscribe: async function () { this._sub = opts.newSub || fakeSub('https://push.example/me'); return this._sub; },
    },
  };
  const swMessages = [];
  ctx.navigator.serviceWorker = {
    ready: Promise.resolve(reg),
    register: () => Promise.resolve(reg),
    controller: { postMessage: (m) => { swMessages.push(m); } },
  };
  const published = [];
  ctx.publish = (topic, obj, pubOpts) => { published.push({ topic, obj, opts: pubOpts || null }); return true; };
  ctx.nostrPublish = (chan, obj) => { published.push({ chan, obj }); return Promise.resolve(true); };
  const fetchCalls = [];
  ctx.fetch = async (url, o) => { fetchCalls.push({ url, opts: o }); return { status: 201, ok: true }; };
  return { app, ctx, swShown, reg, published, fetchCalls, swMessages };
}
function otherMsg(ctx, over = {}) {
  return Object.assign({ id: 'm_' + Math.random().toString(36).slice(2), type: 'text', text: 'hello', fromId: 'other1', name: 'Alice', ts: ctx.Date.now() }, over);
}
async function addOther(t, over) {
  t.ctx.addMessage(otherMsg(t.ctx, over));
  await t.app.flush();
  t.app.tick(500);
  await t.app.flush();
}
function captureMeta(t) {
  return t.published.filter((p) => p.topic === t.ctx.T_META).map((p) => p.obj);
}

// ------------------------------------------------ one identity per device (idl)
// makeIdlApp: an app with the fake IndexedDB on (the 'gc_e2ee_v1' / 'kv'
// store), a counting Nostr key generator, and a controllable counter
// fetch. The generator is shared across apps (idlKeyN) so every
// freshly minted Nostr key is unique — the harness stub's
// generateSecretKey always returns the same bytes, which would make
// "same key" checks meaningless. A FakePool lets the real
// nostrConnect() path run at boot. seedLS / seedIDB carry one store
// across a simulated reload, the way a real browser keeps them.
let idlKeyN = 0;
function makeIdlApp(opts = {}) {
  /* First-chat setup (9 Dec 2026): a fresh member has no name —
     the harness seeds one so a fresh boot is an "existing member"
     whose name the mirror/restore checks can track. The seed goes
     in ONLY on a truly fresh boot (nothing seeded): a reload member
     whose localStorage was wiped must boot with EMPTY localStorage,
     or the injected name would win over the mirror and hide the
     restore. The fresh-boot-no-name behaviour itself is covered by
     test-login. */
  const seeds = { ...(opts.seedLS || {}) };
  if (opts.seedLS === undefined && opts.seedIDB === undefined && !seeds.gc_display_name) seeds.gc_display_name = 'IdlUser';
  const app = loadApp({
    noOpenRoom: true, /* identity checks: no room switch side effects */
    withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true,
    withIndexedDB: true,
    seedLocalStorage: seeds,
    seedIndexedDB: opts.seedIDB || undefined,
  });
  const ctx = app.ctx;
  let genCalls = 0;
  ctx.NostrTools = {
    generateSecretKey: () => {
      genCalls++;
      idlKeyN++;
      const a = new Uint8Array(32);
      a.fill(idlKeyN & 0xff);
      a[0] = (idlKeyN >> 8) & 0xff;
      a[1] = (idlKeyN >> 16) & 0xff;
      return a;
    },
    getPublicKey: ctx.NostrTools.getPublicKey,
    finalizeEvent: ctx.NostrTools.finalizeEvent,
    SimplePool: class FakePool { subscribeMany() { return { unsub() {} }; } },
  };
  const fetchCalls = [];
  ctx.fetch = async (url) => {
    fetchCalls.push(String(url));
    if (String(url).includes('counter.test')) return { ok: true, status: 200, json: async () => ({ seq: opts.counterSeq ?? 42 }) };
    throw new Error('no route for ' + url);
  };
  /* The counter lives on the server API now (POST /codes): the
     stub answers as that endpoint, under a fake API base. */
  ctx.serverApiBase = 'https://counter.test/api';
  const published = [];
  ctx.publish = (topic, obj) => { published.push({ topic, obj }); return true; };
  ctx.nostrPublish = (chan, obj) => { published.push({ chan, obj }); return Promise.resolve(true); };
  ctx.nostrPublishEventToRelays = (ev) => { published.push({ ev }); return Promise.resolve([true]); };
  return { app, ctx, published, fetchCalls, genCalls: () => genCalls };
}
function skHex(ctx) {
  if (!ctx.nostrSk) return null;
  return Array.from(ctx.nostrSk).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function main() {
  // ------------------------------------------------ f3a mute: toggle + persistence
  {
    const t = makeApp();
    const room = t.ctx.currentGroupId;
    check('f3a muting a chat records it per room', typeof t.ctx.setRoomMuted === 'function' && t.ctx.setRoomMuted(room, true) === true && t.ctx.isRoomMuted(room) === true);
    check('f3a muting again is a no-op (no duplicate work)', typeof t.ctx.setRoomMuted === 'function' && t.ctx.setRoomMuted(room, true) === false);
    check('f3a the Group info mute button says Muted', t.ctx.$('muteToggleBtn').textContent === 'Muted');
    check('f3a the mute survives in localStorage', JSON.parse(t.app.ls('gc_muted_v1') || '{}')[room] === true);
    t.ctx.$('muteToggleBtn').click();
    check('f3a clicking the mute button unmutes', typeof t.ctx.isRoomMuted === 'function' && t.ctx.isRoomMuted(room) === false && t.ctx.$('muteToggleBtn').textContent === 'Unmuted');
    if (typeof t.ctx.setRoomMuted === 'function') t.ctx.setRoomMuted(room, true);
    const app2 = loadApp({ seedLocalStorage: { gc_muted_v1: t.app.ls('gc_muted_v1') } });
    check('f3a a muted room is still muted after a reload', typeof app2.ctx.isRoomMuted === 'function' && app2.ctx.isRoomMuted(room) === true);
    check('f3a another room is not muted by muting this one', typeof app2.ctx.isRoomMuted === 'function' && app2.ctx.isRoomMuted('gc-bbbbbbbbbb') === false);
  }

  // ------------------------------------------------ f3b mute suppresses local notifications
  {
    const t = makeApp();
    t.app.doc.hidden = true;
    await addOther(t, { id: 'f3b-1' });
    check('f3b an unmuted chat notifies while hidden', t.swShown.length === 1);
    if (typeof t.ctx.setRoomMuted === 'function') t.ctx.setRoomMuted(t.ctx.currentGroupId, true);
    await addOther(t, { id: 'f3b-2' });
    check('f3b a muted chat never notifies (local)', t.swShown.length === 1);
    const before = t.ctx.notifCount;
    t.ctx.maybeNotifyBackground(t.ctx.currentGroupId, otherMsg(t.ctx, { id: 'f3b-3' }));
    check('f3b a muted chat never notifies (background room path)', t.swShown.length === 1 && t.ctx.notifCount === before);
    if (typeof t.ctx.setRoomMuted === 'function') t.ctx.setRoomMuted(t.ctx.currentGroupId, false);
    await addOther(t, { id: 'f3b-4' });
    check('f3b unmuting restores notifications', t.swShown.length === 2);
  }

  // ------------------------------------------------ f3c mute: push subscription + fan-out + SW list
  {
    const t = makeApp({ newSub: fakeSub('https://push.example/me') });
    t.ctx.vapid.pub = 'testpub'; t.ctx.vapid.priv = 'testpriv'; t.ctx.vapid.ts = t.ctx.Date.now();
    await t.ctx.Push.ensureSubscription(true);
    await t.app.flush();
    const subs = t.published.filter((p) => p.topic === t.ctx.T_PUSHSUB);
    check('f3c the published subscription carries muted:false when unmuted',
      subs.length >= 1 && subs[subs.length - 1].obj.muted === false);
    if (typeof t.ctx.setRoomMuted === 'function') t.ctx.setRoomMuted(t.ctx.currentGroupId, true);
    await t.app.flush(); await t.app.flush();
    const subs2 = t.published.filter((p) => p.topic === t.ctx.T_PUSHSUB);
    check('f3c muting re-publishes the subscription with muted:true',
      subs2.length > subs.length && subs2[subs2.length - 1].obj.muted === true);
    const roomsMsg = t.swMessages.filter((m) => m.type === 'gc-rooms').pop();
    check('f3c the service worker is told the muted-room list',
      !!roomsMsg && Array.isArray(roomsMsg.muted) && roomsMsg.muted.indexOf(t.ctx.currentGroupId) >= 0);
    // Fan-out: a muted subscription is skipped, an unmuted one is POSTed to.
    t.ctx.Push.encryptPayload = async () => new Uint8Array([1, 2, 3]);
    t.ctx.Push.vapidAuthWith = async () => 'vapid t=x, k=y';
    t.ctx.pushSubs = { devA: { endpoint: 'https://push.example/a', p256dh: 'p', auth: 'a', vk: 'testpub', ts: t.ctx.Date.now() } };
    await t.ctx.Push.fanout({ name: 'Alice', type: 'text', text: 'hi' });
    check('f3c fan-out POSTs to an unmuted subscription', t.fetchCalls.length === 1);
    t.ctx.pushSubs.devA.muted = true;
    await t.ctx.Push.fanout({ name: 'Alice', type: 'text', text: 'hi' });
    check('f3c fan-out skips a muted subscription', t.fetchCalls.length === 1);
    const store = {};
    const ok = t.ctx.ingressSubInto(store, { id: 'devB', sub: { endpoint: 'https://push.example/b', keys: { p256dh: 'p', auth: 'a' } }, vk: 'testpub', ts: t.ctx.Date.now(), muted: true });
    check('f3c a learned subscription keeps its muted flag', ok === true && store.devB && store.devB.muted === true);
    const swSrc = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
    check('f3c the service worker drops pushes for muted rooms before showing or badging',
      swSrc.includes('pushMutedRooms') && swSrc.includes('pushMutedRooms.indexOf(data.g) >= 0'));
  }

  // ------------------------------------------------ f3d drafts: P-2 per-room, restored on entry
  {
    const t = makeApp();
    const roomA = t.ctx.currentGroupId;
    const roomB = 'gc-bbbbbbbbbb'; /* phase 1: room A is Alpha */
    t.ctx.$('msgInput').value = 'draft A';
    if (typeof t.ctx.saveComposerDraft === 'function') t.ctx.saveComposerDraft();
    check('f3d draft A is stored under room A only',
      t.ctx.localStorage.getItem('gc_draft_v1:' + roomA) === 'draft A' &&
      t.ctx.localStorage.getItem('gc_draft_v1:' + roomB) === null);
    t.ctx.switchGroup(roomB);
    check('f3d entering room B restores an empty composer (its own draft)', t.ctx.$('msgInput').value === '');
    t.ctx.$('msgInput').value = 'draft B';
    if (typeof t.ctx.saveComposerDraft === 'function') t.ctx.saveComposerDraft();
    t.ctx.switchGroup(roomA);
    check('f3d returning to room A restores draft A', t.ctx.$('msgInput').value === 'draft A');
    t.ctx.switchGroup(roomB);
    check('f3d returning to room B restores draft B', t.ctx.$('msgInput').value === 'draft B');
    if (typeof t.ctx.clearComposerDraft === 'function') t.ctx.clearComposerDraft();
    check('f3d clearing the draft removes it for this room only', t.ctx.localStorage.getItem('gc_draft_v1:' + roomB) === null);
  }

  // ------------------------------------------------ f3e group description
  {
    const t = makeApp();
    const before = t.ctx.Date.now();
    const ok = typeof t.ctx.setGroupDescription === 'function' ? t.ctx.setGroupDescription('Rules: be kind. Links: https://example.org') : false;
    check('f3e setting a description stores it with a fresh clock',
      ok === true && t.ctx.groupDescription && t.ctx.groupDescription.text === 'Rules: be kind. Links: https://example.org' &&
      t.ctx.lastDescTs === t.ctx.Date.now() && t.ctx.lastDescTs >= before);
    const metas = captureMeta(t);
    check('f3e the published meta carries description + descriptionTs',
      metas.length >= 1 && metas[metas.length - 1].description && metas[metas.length - 1].description.text.indexOf('be kind') >= 0 &&
      metas[metas.length - 1].descriptionTs === t.ctx.lastDescTs);
    t.ctx.renderHeader();
    check('f3e the description shows under the group name in the header',
      t.ctx.$('groupDesc').style.display === 'block' && t.ctx.$('groupDesc').textContent.indexOf('be kind') >= 0);
    check('f3e the Group info section shows it', (() => { if (typeof t.ctx.renderDescSection !== 'function') return false; t.ctx.renderDescSection(); return t.ctx.$('descNow').style.display === 'block'; })());
    // Stale publish must not wipe it; newer wins; a meta without the field never clears it.
    t.ctx.applyMeta({ name: 'X', description: { text: 'Old rules', by: 'x', byName: 'X', at: 1, ts: 1 }, descriptionTs: 100, ts: 2000 });
    check('f3e a stale publish (old descriptionTs) does NOT wipe the newer description',
      t.ctx.groupDescription && t.ctx.groupDescription.text.indexOf('be kind') >= 0);
    t.ctx.applyMeta({ name: 'X', ts: 3000 });
    check('f3e a meta with no description field is never read as a clear',
      t.ctx.groupDescription && t.ctx.groupDescription.text.indexOf('be kind') >= 0);
    t.ctx.applyMeta({ name: 'X', description: { text: 'New rules', by: 'y', byName: 'Y', at: t.ctx.Date.now(), ts: t.ctx.Date.now() }, descriptionTs: t.ctx.Date.now() + 1000, ts: t.ctx.Date.now() + 1000 });
    check('f3e a newer descriptionTs wins', !!t.ctx.groupDescription && t.ctx.groupDescription.text === 'New rules');
    // No expiry: 25 hours later it is still there (the status would be gone).
    t.app.tick(25 * 3600 * 1000);
    t.ctx.renderHeader();
    check('f3e the description does NOT expire after 24 hours (unlike Status)',
      t.ctx.$('groupDesc').style.display === 'block' && !!t.ctx.groupDescription && t.ctx.groupDescription.text === 'New rules');
    // Clear propagates with a fresh clock; a stale republish cannot resurrect it.
    if (typeof t.ctx.setGroupDescription === 'function') t.ctx.setGroupDescription('');
    check('f3e clearing stores null with a fresh clock',
      t.ctx.groupDescription === null && t.ctx.lastDescTs === t.ctx.Date.now());
    t.ctx.applyMeta({ name: 'X', description: { text: 'New rules', by: 'y', byName: 'Y', at: 1, ts: 1 }, descriptionTs: 100, ts: t.ctx.Date.now() + 2000 });
    check('f3e a stale republish does NOT resurrect a cleared description', t.ctx.groupDescription === null);
    // Persistence across a restart.
    if (typeof t.ctx.setGroupDescription === 'function') t.ctx.setGroupDescription('Persistent rules');
    t.ctx.saveMetaLocal();
    const app2 = loadApp({ seedLocalStorage: { gc_meta_v1: t.app.ls('gc_meta_v1:gc-aaaaaaaaaa') } });
    check('f3e the description + clock restore at boot from the saved meta',
      app2.ctx.groupDescription && app2.ctx.groupDescription.text === 'Persistent rules' && app2.ctx.lastDescTs <= t.ctx.lastDescTs);
    // Background merge for a room that is not open.
    const grp = 'gc-testgroup1';
    t.ctx.mergeSavedMeta(grp, { name: 'G', description: { text: 'Bg rules', by: 'z', byName: 'Z', at: 2000, ts: 2000 }, descriptionTs: 2000, ts: 2000 });
    const sm = JSON.parse(t.ctx.localStorage.getItem('gc_meta_v1:' + grp) || 'null');
    check('f3e mergeSavedMeta merges a background description on its clock',
      !!sm && sm.description && sm.description.text === 'Bg rules' && sm.descriptionTs === 2000);
    t.ctx.mergeSavedMeta(grp, { description: { text: 'Stale', by: 'z', byName: 'Z', at: 1, ts: 1 }, descriptionTs: 1000, ts: 3000 });
    const sm2 = JSON.parse(t.ctx.localStorage.getItem('gc_meta_v1:' + grp) || 'null');
    check('f3e a stale background description does NOT overwrite the newer one',
      !!sm2 && sm2.description && sm2.description.text === 'Bg rules');
  }

  // ------------------------------------------------ f3f QR-code invite
  {
    const t = makeApp();
    const link = 'https://x-group.is-a.dev/#g=gc-abcdefghij';
    const q = typeof t.ctx.qrEncode === 'function' ? t.ctx.qrEncode(link) : null;
    check('f3f an invite link encodes as version 3 (29x29)', !!q && q.version === 3 && q.size === 29 && q.modules.length === 29);
    const finder = (r, c) => q.modules[r][c];
    check('f3f the finder patterns are in all three corners',
      !!q && finder(0, 0) === 1 && finder(0, 6) === 1 && finder(6, 0) === 1 && finder(6, 6) === 1 &&
      finder(1, 1) === 0 && finder(1, 5) === 0 && finder(0, q.size - 1) === 1 && finder(q.size - 1, 0) === 1);
    check('f3f the timing pattern alternates (row 6, col 8 dark, col 9 light)',
      !!q && q.modules[6][8] === 1 && q.modules[6][9] === 0);
    check('f3f the dark module sits at row size-8, column 8', !!q && q.modules[q.size - 8][8] === 1);
    check('f3f encoding is deterministic', typeof t.ctx.qrEncode === 'function' && !!q && JSON.stringify(t.ctx.qrEncode(link).modules) === JSON.stringify(q.modules));
    const dm = typeof t.ctx.qrEncode === 'function' ? t.ctx.qrEncode('https://x-group.is-a.dev/#d=' + 'a'.repeat(64)) : null;
    check('f3f a personal chat link (~96 bytes) encodes as version 5 (37x37)', !!dm && dm.version === 5 && dm.size === 37);
    check('f3f a 200-byte text is too long for version 5 and returns null', typeof t.ctx.qrEncode === 'function' && t.ctx.qrEncode('x'.repeat(200)) === null);
    check('f3f an empty text still encodes (version 1)', (() => { if (typeof t.ctx.qrEncode !== 'function') return false; const e = t.ctx.qrEncode(''); return !!e && e.version === 1; })());
    t.ctx.openInvite();
    const want = typeof t.ctx.qrEncode === 'function' ? t.ctx.qrEncode(t.ctx.inviteUrl()) : null;
    check('f3f opening the invite view draws the QR for the invite link',
      !!want && t.ctx.$('inviteLink').textContent === t.ctx.inviteUrl() &&
      t.ctx.$('inviteQrCanvas').getAttribute('data-qr-version') === String(want.version) &&
      t.ctx.$('inviteQrCanvas').getAttribute('data-qr-size') === String(want.size) &&
      t.ctx.lastInviteQr && t.ctx.lastInviteQr.version === want.version);
  }

  // ------------------------------------------------ f3g local block
  {
    const t = makeApp();
    t.app.doc.hidden = true;
    t.ctx.addMessage(otherMsg(t.ctx, { id: 'f3g-1', fromId: 'bully1', name: 'Bully', text: 'first' }));
    t.ctx.renderAll();
    check('f3g a message from a not-yet-blocked member shows',
      t.ctx.messages.some((m) => m.id === 'f3g-1'));
    // The member list needs the member visible: presence puts them there.
    t.ctx.peers['bully1'] = { name: 'Bully', lastSeen: t.ctx.Date.now() };
    const blocked = typeof t.ctx.blockMember === 'function' ? t.ctx.blockMember('bully1', 'Bully') : false;
    check('f3g blocking removes their messages already on screen', blocked === true &&
      !t.ctx.messages.some((m) => m.id === 'f3g-1'));
    check('f3g blocking yourself is refused', typeof t.ctx.blockMember === 'function' && t.ctx.blockMember(t.ctx.myId, 'Me') === false);
    t.ctx.renderMemberList();
    check('f3g the member list marks a blocked member with an Unblock button',
      t.ctx.$('memberList').innerHTML.indexOf('Blocked') >= 0 &&
      t.ctx.$('memberList').querySelector('[data-unblock="bully1"]') !== null);
    const shownBefore = t.swShown.length;
    t.ctx.addMessage(otherMsg(t.ctx, { id: 'f3g-2', fromId: 'bully1', name: 'Bully', text: 'second' }));
    check('f3g a new message from a blocked member is dropped (not rendered, not notified)',
      !t.ctx.messages.some((m) => m.id === 'f3g-2') && t.swShown.length === shownBefore);
    check('f3g a blocked message is never stored on this device',
      t.ctx.storeMessageInRoom(t.ctx.currentGroupId, otherMsg(t.ctx, { id: 'f3g-3', fromId: 'bully1', name: 'Bully', text: 'third' })) === false);
    check('f3g the Settings blocked list shows them', (() => { t.ctx.renderSettings(); return t.ctx.$('settingsBlockedList').innerHTML.indexOf('Bully') >= 0; })());
    if (typeof t.ctx.unblockMember === 'function') t.ctx.unblockMember('bully1');
    t.ctx.addMessage(otherMsg(t.ctx, { id: 'f3g-4', fromId: 'bully1', name: 'Bully', text: 'back' }));
    check('f3g unblocking lets their new messages through again',
      t.ctx.messages.some((m) => m.id === 'f3g-4'));
    check('f3g a member blocked by pubkey (DM peer, id unknown) is recognised',
      typeof t.ctx.blockMember === 'function' && typeof t.ctx.isBlockedId === 'function' && t.ctx.blockMember('', 'Peer', 'a'.repeat(64)) === true &&
      t.ctx.isBlockedId('pub:' + 'a'.repeat(64)) === true);
    const app2 = loadApp({ seedLocalStorage: { gc_blocked_v1: t.app.ls('gc_blocked_v1') } });
    check('f3g the blocklist persists across a reload',
      typeof app2.ctx.isBlockedId === 'function' && app2.ctx.isBlockedId('pub:' + 'a'.repeat(64)) === true);
  }

  // ------------------------------------------------ f3h poll: anonymous voting
  {
    const t = makeApp();
    const show = (m) => { t.ctx.messages.push(m); t.ctx.renderAll(); return t.ctx.$('messages').querySelector('.msg[data-mid="' + m.id + '"]'); };
    const bubble = (id) => t.ctx.$('messages').querySelector('.msg[data-mid="' + id + '"]');
    const pollMsg = (id, over = {}) => Object.assign({
      type: 'poll', v: 1, id, fromId: 'peer1', name: 'PeerOne', ts: t.ctx.Date.now(),
      question: 'Lunch?', options: ['Pizza', 'Sushi'], allowMultiple: true, hideVoters: false, anonymous: false, endAt: 0,
    }, over);
    // Via the creator UI: "Nobody (anonymous)" in the one visibility choice.
    t.ctx.openPollModal();
    t.ctx.$('pollQuestionInput').value = 'Anon?';
    t.ctx.$('pollQuestionInput').dispatch('input', {});
    const inputs = t.ctx.pollOptionInputs();
    inputs[0].value = 'Yes'; inputs[0].dispatch('input', {});
    inputs[1].value = 'No'; inputs[1].dispatch('input', {});
    t.ctx.$('pollVoterVisSelect').value = 'nobody';
    t.ctx.$('pollCreateBtn').click();
    const created = t.ctx.messages.find((m) => m.type === 'poll' && m.question === 'Anon?');
    check('f3h creating a poll with "Nobody (anonymous)" marks it anonymous (legacy fields mirrored)',
      !!created && created.anonymous === true && created.voterVis === 'nobody' && created.hideVoters === true);
    // Voting on it: keyed by a token, never by my device id, name never stored.
    const anon = pollMsg('poll-anon', { anonymous: true });
    show(anon);
    t.ctx.toggleVote('poll-anon', 0);
    const agg = t.ctx.pollAgg('poll-anon');
    const stored = t.ctx.pollVotes['poll-anon'] || {};
    const keys = Object.keys(stored);
    check('f3h my anonymous vote is keyed by a per-poll token, not my device id',
      agg.myVotes.indexOf(0) >= 0 && keys.length === 1 && keys[0] !== t.ctx.myId && keys[0].indexOf('anon-') === 0);
    check('f3h an anonymous vote stores no name', stored[keys[0]].name === 'Anonymous');
    check('f3h the token is stable for this poll on this device',
      typeof t.ctx.pollAnonTokenFor === 'function' && t.ctx.pollAnonTokenFor('poll-anon') === keys[0]);
    const html = bubble('poll-anon').innerHTML;
    check('f3h an anonymous poll shows "Anonymous poll" and no View votes button',
      html.indexOf('Anonymous poll') >= 0 && bubble('poll-anon').querySelector('[data-poll-view]') === null);
    t.ctx.openVotePanel('poll-anon', 'All');
    check('f3h the vote panel cannot be opened for an anonymous poll', t.ctx.votePanelPollId === null);
    // A vote arriving from someone else: their name is forced to Anonymous too.
    t.ctx.applyVoteEvent({ kind: 'vote', pollId: 'poll-anon', optionIdx: 1, byId: 'anon-other', byName: 'Mallory', ts: t.ctx.Date.now() });
    const agg2 = t.ctx.pollAgg('poll-anon');
    const stored2 = t.ctx.pollVotes['poll-anon'];
    check('f3h another voter’s name is forced to Anonymous and counts still tally',
      agg2.totalVoters === 2 && agg2.counts[1] === 1 && stored2['anon-other'].name === 'Anonymous');
    // Un-vote works on the token.
    t.ctx.toggleVote('poll-anon', 0);
    check('f3h un-voting an anonymous vote removes it', t.ctx.pollAgg('poll-anon').totalVoters === 1);
    // Control: a normal poll still keys my vote by my device id.
    const normal = pollMsg('poll-normal', { anonymous: false });
    show(normal);
    t.ctx.toggleVote('poll-normal', 0);
    check('f3h a non-anonymous poll still keys my vote by my device id',
      !!((t.ctx.pollVotes['poll-normal'] || {})[t.ctx.myId]));
  }

  // ------------------------------------------------ f3i poll: end time (already built — verify)
  {
    const t = makeApp();
    t.ctx.openPollModal();
    t.ctx.$('pollQuestionInput').value = 'Timed?';
    t.ctx.$('pollQuestionInput').dispatch('input', {});
    const inputs = t.ctx.pollOptionInputs();
    inputs[0].value = 'A'; inputs[0].dispatch('input', {});
    inputs[1].value = 'B'; inputs[1].dispatch('input', {});
    t.ctx.$('pollEndSelect').value = '3600000';
    t.ctx.$('pollCreateBtn').click();
    const created = t.ctx.messages.find((m) => m.type === 'poll' && m.question === 'Timed?');
    check('f3i a poll created with "In 1 hour" ends 1 hour from now',
      !!created && created.endAt === t.ctx.Date.now() + 3600000 && t.ctx.pollEnded(created) === false);
    t.app.tick(2 * 3600 * 1000);
    check('f3i the poll is ended once its end time passes', t.ctx.pollEnded(created) === true);
    t.ctx.toggleVote(created.id, 0);
    check('f3i voting after the end time is refused', t.ctx.pollAgg(created.id).totalVotes === 0);
  }

  // ------------------------------------------------ f3j chat export / backup
  {
    const t = makeApp();
    t.ctx.addMessage(otherMsg(t.ctx, { id: 'f3j-1', fromId: 'other1', name: 'Alice', text: 'hello' }));
    t.ctx.addMessage({ id: 'f3j-2', type: 'text', text: 'hi back', fromId: t.ctx.myId, name: t.ctx.myName, ts: t.ctx.Date.now() });
    const backup = typeof t.ctx.buildChatBackup === 'function' ? t.ctx.buildChatBackup() : null;
    check('f3j export builds a chat-backup with kind, room and messages',
      !!backup && backup.app === 'X Group' && backup.kind === 'chat-backup' && backup.v === 1 &&
      backup.roomId === t.ctx.currentGroupId && backup.messages.length === 2 &&
      backup.messages.some((m) => m.text === 'hello'));
    const text = typeof t.ctx.chatBackupText === 'function' ? t.ctx.chatBackupText() : null;
    check('f3j the backup text parses back to the same backup', (() => { try { return JSON.parse(text).kind === 'chat-backup'; } catch (e) { return false; } })());
    // Import into a fresh device: merges, then duplicates are skipped.
    const t2 = makeApp();
    const res = typeof t2.ctx.importChatBackupText === 'function' ? t2.ctx.importChatBackupText(text) : { imported: -1, skipped: 0, error: 'missing' };
    check('f3j importing a backup into a fresh chat adds its messages',
      res.imported === 2 && res.error === null && t2.ctx.messages.length === 2);
    const res2 = typeof t2.ctx.importChatBackupText === 'function' ? t2.ctx.importChatBackupText(text) : { imported: -1, skipped: 0, error: 'missing' };
    check('f3j importing the same backup again adds nothing (duplicates skipped)',
      res2.imported === 0 && res2.skipped === 2 && t2.ctx.messages.length === 2);
    const bad = typeof t2.ctx.importChatBackupText === 'function' ? t2.ctx.importChatBackupText('not json at all') : { imported: -1, skipped: 0, error: 'missing' };
    check('f3j importing garbage is rejected and changes nothing',
      bad.imported === 0 && !!bad.error && t2.ctx.messages.length === 2);
    const wrong = typeof t2.ctx.importChatBackupText === 'function' ? t2.ctx.importChatBackupText(JSON.stringify({ app: 'X Group', kind: 'identity', v: 1, messages: [] })) : { imported: -1, skipped: 0, error: 'missing' };
    check('f3j importing a non-backup (wrong kind) is rejected',
      wrong.imported === 0 && !!wrong.error);
    // A backup written by the old app (app "Global Chat") still imports.
    const oldBackup = JSON.stringify({ app: 'Global Chat', kind: 'chat-backup', v: 1, roomId: t.ctx.currentGroupId, messages: [{ id: 'f3j-old-1', type: 'text', text: 'from the old app', fromId: 'other1', name: 'Alice', ts: t2.ctx.Date.now() }] });
    const resOld = typeof t2.ctx.importChatBackupText === 'function' ? t2.ctx.importChatBackupText(oldBackup) : { imported: -1, skipped: 0, error: 'missing' };
    check('f3j a backup written by the old app (app "Global Chat") still imports',
      resOld.imported === 1 && !resOld.error);
    // A blocked sender's message in a backup is skipped on import.
    const t3 = makeApp();
    if (typeof t3.ctx.blockMember === 'function') t3.ctx.blockMember('other1', 'Alice');
    const res3 = typeof t3.ctx.importChatBackupText === 'function' ? t3.ctx.importChatBackupText(text) : { imported: -1, skipped: 0, error: 'missing' };
    check('f3j a blocked sender’s message is skipped on import',
      res3.imported === 1 && t3.ctx.messages.every((m) => m.fromId !== 'other1'));
    // UI: Export downloads a .json file; Import via the paste box works.
    t.ctx.renderSettings();
    const before = t.app.doc.createdAnchors.length;
    t.ctx.$('settingsBackupExportBtn').click();
    const anchor = t.app.doc.createdAnchors[t.app.doc.createdAnchors.length - 1];
    check('f3j Export this chat downloads a .json backup file',
      t.app.doc.createdAnchors.length === before + 1 && anchor && /\.json$/.test(anchor.download || ''));
    await new Promise((r) => setTimeout(r, 10)); /* round 4a: gzip export settles async */
    check('f3j the export toast confirms it', t.ctx.$('toast').textContent.indexOf('exported') >= 0);
    const t4 = makeApp();
    t4.ctx.renderSettings();
    t4.ctx.$('settingsBackupPaste').value = text;
    t4.ctx.$('settingsBackupImportBtn').click();
    check('f3j Import via the Settings paste box imports and says so',
      t4.ctx.messages.length === 2 && t4.ctx.$('settingsBackupNote').textContent.indexOf('Imported 2') >= 0);
  }

  // --------------------------------- Declutter (Dec 2026): Settings + Group info carry no essays
  // The Help section, the diagnostics block and the long Group info
  // paragraphs are gone. The removed text is static HTML / source (the
  // harness stub DOM does not parse it), so these checks read
  // index.html itself; live behaviour is checked where the stub can see it.
  {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    check('dcl1a Settings has no Help section',
      !html.includes('<div class="settings-label">Help</div>') &&
      !html.includes('What are the limits?') &&
      !html.includes('A message is locked?') &&
      !html.includes('How do I add someone to a group?'));
    check('dcl1b Group info has no diagnostics block',
      !html.includes('id="diagSection"') &&
      !html.includes('Diagnostics — this device') &&
      !html.includes('renderDiag') &&
      !html.includes('Honest limit: the free setup'));
    check('dcl1c Group info has no padlock section, just the one E2EE line',
      !html.includes('Messages are encrypted on your device before they are sent') &&
      html.includes('<div class="small">Messages are end-to-end encrypted.</div>') &&
      !html.includes('Only the group name, logo, disappearing-messages timer'));
    check('dcl1d About is exactly the three short lines (build v9, free stack, 5,000 cap)',
      html.includes("var APP_BUILD='v9'") &&
      html.includes('<p class="small">Free group chats and direct messages on the web: no account needed, no ads.</p>') /* phase 1 copy */ &&
      html.includes('<p class="small">Groups hold about 5,000 known members.</p>') &&
      !html.includes('Free, no account, no ads: messages travel over public Nostr relays'));
    check('dcl1e Add people shows the single short line, not the three paragraphs',
      html.includes('Admins can add people by ID. Anyone can share the invite link.') &&
      !html.includes('Tick the people to invite') &&
      !html.includes('You can only invite people this device has already seen') &&
      html.includes('No one seen yet — share the invite link instead.'));
    check('dcl1f the invite sheet states no-login and the 5,000 cap; Settings carries no invite block',
      html.includes('Share this link with anyone — groups hold up to 5,000 members, and there is <b>no login</b>.') &&
      html.indexOf('no member limit') < 0 &&
      html.indexOf('up to 5,000 members') >= 0 &&
      !html.includes('id="settingsInviteSection"'));
    check('dcl1g Settings keeps every control (no dead controls after the declutter)',
      ['settingsNotifBtn', 'settingsDarkBtn', 'settingsSafetyBtn',
       'settingsBackupExportBtn', 'settingsIdentityExportBtn']
        .every((id) => html.includes('id="' + id + '"')) &&
      html.includes('id="settingsProfileRow"') &&
      html.includes('Tap to change your photo, name or country.'));
  }

  // --------------------------------- dcl live checks: About line + Add people empty state
  {
    const t = makeApp();
    t.ctx.renderSettings();
    check('dcl1d (live) About shows the build v9 line',
      t.ctx.$('settingsAboutInfo').textContent.indexOf('X Group — build v9')===0);
    check('dcl1d (live) Privacy shows one short line, not the honest-limits essay',
      t.ctx.$('settingsE2eeNote').textContent.length > 0 &&
      t.ctx.$('settingsE2eeNote').textContent.length < 60 &&
      !t.ctx.$('settingsE2eeNote').textContent.includes('relays can still see') &&
      !t.ctx.$('settingsE2eeNote').textContent.includes('Honest limits'));
    check('dcl1d (live) the Privacy "on" state maps to exactly the one E2EE line',
      readFileSync(new URL('../index.html', import.meta.url), 'utf8')
        .includes("encState==='on' ? 'Messages are end-to-end encrypted.'"));
    t.ctx.admins = [{ id: t.ctx.myId, name: t.ctx.myName }]; /* phase 2: picker is admin-only */
    t.ctx.renderAddPeople();
    check('dcl1e (live) Add people renders no invite essay and keeps the empty-state line',
      !t.ctx.$('addPeopleSection').innerHTML.includes('Tick the people') &&
      t.ctx.$('apMemberList').innerHTML.includes('No one seen yet'));
    t.ctx.renderE2EESection();
    check('dcl1c (live) the E2EE section is one short line with no padlock graphic',
      t.ctx.$('e2eeSection').innerHTML.indexOf('<svg') < 0 &&
      t.ctx.$('e2eeSection').textContent.length > 0 &&
      t.ctx.$('e2eeSection').textContent.length < 160 &&
      !t.ctx.$('e2eeSection').textContent.includes('Messages are encrypted on your device'));
  }

  // ---------------------------------------------------------- Stream 4: share preview (Help is gone — see dcl1a)
  {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    check('s4k the share preview is image + name + link with the plain one-liner description (phase 1)',
      /<meta property="og:description" content="Group chats and direct messages\. No account, no phone number\./.test(html) &&
      /<meta name="twitter:description" content="Group chats and direct messages\. No account, no phone number\./.test(html));
    check('f3k the header menu has an Invite people item wired to openInvite',
      html.indexOf('id="hdrMenuInvite"') >= 0 &&
      html.indexOf("hdrMenuInvite').addEventListener('click'") >= 0 &&
      html.indexOf('closeHdrMenu(); openInvite();') >= 0);
    check('f3l the invite text states the 5,000 cap, not "no member limit"',
      html.indexOf('no member limit') < 0 &&
      html.indexOf('up to 5,000 members') >= 0);
  }

  // ------------------------------------------------ f3m the invite modal opens from the menu and renders a QR
  {
    const t = makeApp();
    t.ctx.$('hdrMenuInvite').click();
    check('f3m tapping Invite people in the header menu opens the invite modal',
      t.ctx.$('inviteModalBg').classList.contains('open'));
    check('f3m the invite modal renders a QR matrix for the invite link',
      !!t.ctx.lastInviteQr && typeof t.ctx.lastInviteQr.version === 'number');
  }

  // --------------------------------- idl one identity per device (Stream 2)
  {
    // idl1a: a localStorage-only wipe restores the identity from the mirror
    const a = makeIdlApp({ counterSeq: 42 });
    await a.app.flush(); await a.app.flush();
    const id1 = a.ctx.myId, name1 = a.ctx.myName, code1 = a.ctx.UserCode.code(), sk1 = a.app.ls('gc_nostr_sk');
    const pub1 = a.ctx.NostrTools.getPublicKey(a.ctx.nostrSk);
    const idb1 = a.app.idbDump();
    check('idl1a fresh boot with the mirror on creates one identity (id, name, real code, Nostr key)',
      !!id1 && !!name1 && code1 === a.ctx.seqToCode(42) && !a.ctx.UserCode.isProvisional() && !!sk1 && a.genCalls() === 1);
    check('idl1a the mirror holds the same identity (uid, name, code, Nostr key)',
      idb1['id:uid'] === id1 && idb1['id:name'] === name1 && JSON.parse(idb1['id:code']).code === code1 && idb1['id:nostrSk'] === sk1);
    // wipe localStorage only — the counter would hand out a different seq if asked
    const b = makeIdlApp({ seedIDB: idb1, counterSeq: 999 });
    await b.app.flush(); await b.app.flush();
    check('idl1a localStorage wiped: the same id is restored from the mirror', b.ctx.myId === id1);
    check('idl1a localStorage wiped: same name, same code, same Nostr key (no new key minted)',
      b.ctx.myName === name1 && b.ctx.UserCode.code() === code1 && b.app.ls('gc_nostr_sk') === sk1 && b.genCalls() === 0);
    check('idl1a localStorage wiped: the restored identity did not ask the counter for a new code',
      b.fetchCalls.filter((u) => u.includes('counter.test')).length === 0);
    check('idl1a localStorage wiped: the restored identity is written back to localStorage',
      b.app.ls('gc_uid') === id1 && b.app.ls('gc_display_name') === name1 && b.app.ls('gc_user_code_v1') === a.app.ls('gc_user_code_v1'));
    check('idl1a localStorage wiped: the restored Nostr pubkey matches',
      !!b.ctx.nostrSk && a.ctx.NostrTools.getPublicKey(b.ctx.nostrSk) === pub1);
  }
  {
    // idl1b: an IndexedDB-only wipe restores from localStorage and heals the mirror
    const a = makeIdlApp({ counterSeq: 43 });
    await a.app.flush(); await a.app.flush();
    const id1 = a.ctx.myId, code1 = a.ctx.UserCode.code(), sk1 = a.app.ls('gc_nostr_sk');
    const ls1 = a.app.lsDump();
    const b = makeIdlApp({ seedLS: ls1, counterSeq: 999 });
    await b.app.flush(); await b.app.flush();
    check('idl1b IndexedDB wiped: the identity survives from localStorage (same id)', b.ctx.myId === id1);
    check('idl1b IndexedDB wiped: same code and same Nostr key', b.ctx.UserCode.code() === code1 && b.app.ls('gc_nostr_sk') === sk1);
    check('idl1b IndexedDB wiped: the mirror is healed from localStorage',
      b.app.idbDump()['id:uid'] === id1 && b.app.idbDump()['id:nostrSk'] === sk1 && JSON.parse(b.app.idbDump()['id:code']).code === code1);
    check('idl1b IndexedDB wiped: no new Nostr key was minted', b.genCalls() === 0);
  }
  {
    // idl1c: a second boot reuses the same identity — exactly one, same pubkey + same code
    const a = makeIdlApp({ counterSeq: 44 });
    await a.app.flush(); await a.app.flush();
    const id1 = a.ctx.myId, code1 = a.ctx.UserCode.code(), sk1 = a.app.ls('gc_nostr_sk');
    const pub1 = a.ctx.NostrTools.getPublicKey(a.ctx.nostrSk);
    const b = makeIdlApp({ seedLS: a.app.lsDump(), seedIDB: a.app.idbDump(), counterSeq: 999 });
    await b.app.flush(); await b.app.flush();
    b.ctx.nostrConnect(); await b.app.flush();
    check('idl1c a second boot reuses the same identity (same id, same code)', b.ctx.myId === id1 && b.ctx.UserCode.code() === code1);
    check('idl1c a second boot reuses the same Nostr key (same pubkey, no new key minted)',
      b.app.ls('gc_nostr_sk') === sk1 && skHex(b.ctx) === sk1 && b.ctx.NostrTools.getPublicKey(b.ctx.nostrSk) === pub1 && b.genCalls() === 0 &&
      b.app.idbDump()['id:uid'] === id1 && b.app.idbDump()['id:nostrSk'] === sk1);
  }
  {
    // idl1d: no second identity while one exists — re-running the mint paths reuses it
    const a = makeIdlApp({ counterSeq: 45 });
    await a.app.flush(); await a.app.flush();
    const id1 = a.ctx.myId, code1 = a.ctx.UserCode.code(), sk1 = a.app.ls('gc_nostr_sk');
    a.ctx.nostrConnect(); await a.app.flush();
    a.ctx.blossomSigningKey(); await a.app.flush();
    check('idl1d re-running nostrConnect / blossomSigningKey reuses the key (no second identity)',
      a.app.ls('gc_nostr_sk') === sk1 && a.ctx.myId === id1 && a.ctx.UserCode.code() === code1 && a.genCalls() === 1 &&
      a.app.idbDump()['id:nostrSk'] === sk1);
    check('idl1d the mirror still agrees with localStorage after re-entry',
      a.app.idbDump()['id:uid'] === id1 && a.app.idbDump()['id:nostrSk'] === sk1);
    // a stale mirror must never overwrite the live localStorage identity (primary wins)
    const stale = { ...a.app.idbDump(), 'id:uid': 'u_stale0001', 'id:name': 'StaleName-0001', 'id:nostrSk': '11'.repeat(32) };
    const b = makeIdlApp({ seedLS: a.app.lsDump(), seedIDB: stale, counterSeq: 999 });
    await b.app.flush(); await b.app.flush();
    check('idl1d a stale mirror never overwrites the live identity (localStorage wins, mirror healed)',
      b.ctx.myId === id1 && b.app.ls('gc_uid') === id1 && b.app.idbDump()['id:uid'] === id1 && b.app.idbDump()['id:nostrSk'] === sk1);
  }
  {
    // idl1f: no IndexedDB at all — boot still works, localStorage-only, no crash
    /* First-chat setup (9 Dec 2026): the harness seeds a name so
       this test member is an "existing member". */
    const app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'IdlUser' } });
    check('idl1f with no IndexedDB the app still boots and creates one identity',
      !!app.ctx.myId && !!app.ctx.myName && /^[0-9A-Z]{4}$/.test(app.ctx.UserCode.code()));
    await app.flush();
    check('idl1f with no IndexedDB the identity is in localStorage only and stable',
      app.ls('gc_uid') === app.ctx.myId && app.ctx.identityPending === false);
  }
  {
    // idl1h: only the code wiped — the real code is restored from the mirror, not re-requested
    const a = makeIdlApp({ counterSeq: 47 });
    await a.app.flush(); await a.app.flush();
    const code1 = a.ctx.UserCode.code();
    const ls1 = a.app.lsDump(); delete ls1['gc_user_code_v1'];
    const b = makeIdlApp({ seedLS: ls1, seedIDB: a.app.idbDump(), counterSeq: 999 });
    await b.app.flush(); await b.app.flush();
    check('idl1h only the code wiped: the real code is restored from the mirror',
      b.ctx.UserCode.code() === code1 && !b.ctx.UserCode.isProvisional());
    check('idl1h only the code wiped: the counter was not asked for a new code',
      b.fetchCalls.filter((u) => u.includes('counter.test')).length === 0);
  }
  {
    // idl1i: wiping BOTH stores creates a new identity (honest limit — nothing survives a full clear)
    const a = makeIdlApp({ counterSeq: 48 });
    await a.app.flush(); await a.app.flush();
    const id1 = a.ctx.myId, sk1 = a.app.ls('gc_nostr_sk');
    const b = makeIdlApp({ counterSeq: 999 });
    await b.app.flush(); await b.app.flush();
    check('idl1i wiping both stores creates a new identity (honest limit: a full clear cannot be survived)',
      b.ctx.myId !== id1 && b.app.ls('gc_nostr_sk') !== sk1 && b.genCalls() === 1);
  }
  {
    // idl1j: photo + country restore from the mirror too
    const photo = 'data:image/png;base64,iVBORw0KGgo=';
    const a = makeIdlApp({ counterSeq: 49, seedLS: { gc_photo_v1: photo, gc_country_v1: JSON.stringify({ code: 'in', source: 'manual', manual: true }) } });
    await a.app.flush(); await a.app.flush();
    check('idl1j photo and country are mirrored',
      a.app.idbDump()['id:photo'] === photo && JSON.parse(a.app.idbDump()['id:country']).code === 'in');
    const b = makeIdlApp({ seedIDB: a.app.idbDump(), counterSeq: 999 });
    await b.app.flush(); await b.app.flush();
    check('idl1j localStorage wiped: photo and country are restored from the mirror',
      b.ctx.myPhoto === photo && b.ctx.myCountry === 'in' && b.app.ls('gc_photo_v1') === photo);
  }
  {
    // idl1k: renaming mirrors the new name (a later wipe restores the RENAMED identity)
    const a = makeIdlApp({ counterSeq: 50 });
    await a.app.flush(); await a.app.flush();
    a.ctx.setMyName('RenamedOne');
    await a.app.flush(); await a.app.flush();
    check('idl1k renaming writes the new name to the mirror',
      a.app.idbDump()['id:name'] === 'RenamedOne' && a.app.ls('gc_display_name') === 'RenamedOne');
    const b = makeIdlApp({ seedIDB: a.app.idbDump(), counterSeq: 999 });
    await b.app.flush(); await b.app.flush();
    check('idl1k localStorage wiped: the renamed identity is restored',
      b.ctx.myName === 'RenamedOne' && b.ctx.myId === a.ctx.myId);
  }

  console.log(`\n${pass} passed, ${fail} failed (of ${pass + fail})`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log(' - ' + f)); }
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
