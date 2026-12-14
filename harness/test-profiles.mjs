// WhatsApp-style profiles harness tests (10 Dec 2026).
//
// What this covers:
// - A Profile modal (photo, name, 4-char code, flag, public-key
//   fingerprint when the key is known) opened from a sender's name
//   in a group bubble, a member row in Group info > Members, and
//   the DM header in a 1-to-1 chat.
// - Member rows in Group info > Members are clean two-line rows
//   (name / code + flag) with no fingerprint line on the row.
// - The setup username is 4-5 characters (maxlength 5); the
//   display-name change in Settings keeps its 30-char limit.
// - There is no chat lock and no password anywhere.
// - The website logo (owner photo) is still the fixed site logo.
//
// Run: node test-profiles.mjs   (exit 0 = all checks pass)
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

// One member: an app instance with real crypto, a Nostr key, and
// stubbed transports that record everything it publishes — the same
// pattern as test-login / test-dm-offline.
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
  const send = async (m) => { const r = ctx.sendMessage(m); app.tick(1100); await app.flush(); await app.flush(); return r; };
  const msgWithText = (t) => (ctx.messages || []).find((m) => m && m.text === t);
  const drain = async () => { await app.flush(); await app.flush(); await app.flush(); };
  return { app, ctx, out, relay, send, msgWithText, drain };
}

function textMsg(ctx, id, text, fromId, over = {}) {
  return { type: 'text', v: 1, id, fromId, name: (over && over.name) || 'Someone', code: (over && over.code) || '', country: (over && over.country) || '', ts: ctx.Date.now(), text };
}
function show(ctx, m) {
  ctx.messages.push(m);
  ctx.renderAll();
  return ctx.$('messages').querySelector('.msg[data-mid="' + m.id + '"]');
}

async function main() {

  // ---- static checks: the modal, the wiring, the caps, no lock ---
  check('pf0 the profile modal exists with DP, name, code, fingerprint and Message/Close buttons',
    tag(/id="profileModalBg"/) && tag(/id="profileAvatar"/) && tag(/id="profileName"/) && tag(/id="profileCodeLine"/) && tag(/id="profileFpLine"/) && tag(/id="profileMsgBtn"/) && tag(/id="profileCloseBtn"/));
  check('pf0 the sender name in a group bubble carries data-profile', tag(/data-profile="[^"]*m\.fromId/));
  check('pf0 member rows are two-line (member-main with name + sub) and clickable (data-profile on the row)',
    tag(/class="member-main"/) && tag(/class="member-sub"/) && tag(/class="member-row" data-profile=/));
  check('pf0 no fingerprint line lives on member rows any more', !tag(/member-fp/));
  check('pf0 profileForId merges the directory, the DM entry and the message fallback', tag(/function profileForId/) && tag(/memberInfo\(id\)/) && tag(/dmEntry\(profilePeerPub\)|dms\[i\]\.peerPub/));
  check('pf0 the setup username is capped at 5 (maxlength="5") and the display name is not (maxlength="30")',
    tag(/id="setupName"[^>]*maxlength="5"/) && tag(/id="myNameInput"[^>]*maxlength="30"/));
  check('pf0 there is no chat lock and no password anywhere', !tag(/id="settingsIdLockBtn"/) && !tag(/id="signinBg"/) && !tag(/identityLocked/) && !tag(/id="setupPass"/) && !tag(/function hashPassword/));
  check('pf0 app icon fixed in About; home header is the user profile chip (no homeLogo)', !tag(/id="homeLogo"/) && tag(/id="homeProfileBtn"/) && tag(/<img class="about-logo" src="\/icons\/icon-192\.png"/));
  check('pf0 the profile Message button opens a 1-to-1 chat', tag(/profileMsgBtn[\s\S]*?switchDM\(pub\)/));
  check('pf0 the DM header opens the peer profile (not the DM info screen)', tag(/function openHeaderInfo/) && tag(/isDM\(currentGroupId\)[\s\S]*?openProfileModal/));
  check('pf0 "Try again" on an undecryptable message shows a toast when the retry still cannot open it', tag(/toastLockedKeys/));
  check('pf0 Group info says the timer and the download-to-keep wording together', tag(/Messages stay in the downloaded app until you delete them/) && !tag(/30 days|30-day|30 दिन/));
  check('pf0 the Members entry reads "N online" and the total reads "total members seen"', tag(/online ·/) && tag(/seen/));
  check('pf0 home search groups results under "Chats" and "People" headers', tag(/search-sec">Chats/) && tag(/search-sec">People/));

  // ---- (a) profileForId: known peer vs never-seen sender ---------
  const A = makeMember();
  await A.drain();
  A.ctx.addMessage(textMsg(A.ctx, 'p1', 'hello', 'alice-id', { name: 'Alice', code: 'ABCD', country: 'IN' }));
  const alice = A.ctx.profileForId('alice-id');
  check('pfa profileForId returns the known peer name, code, country', alice.name === 'Alice' && alice.code === 'ABCD' && alice.country === 'in');
  const ghost = A.ctx.profileForId('never-seen-id');
  check('pfa a never-seen sender shows Someone with no code, no flag, no photo', ghost.name === 'Someone' && !ghost.code && !ghost.country && !ghost.photo);
  const ghostMsg = A.ctx.profileForId('never-seen-id', { name: 'Ghost', code: 'GH05', country: 'FR' });
  check('pfa the message fallback fills a never-seen sender from the message itself', ghostMsg.name === 'Ghost' && ghostMsg.code === 'GH05' && ghostMsg.country === 'fr');

  // ---- (b) the profile modal renders, fingerprint only if known ---
  A.ctx.openProfileModal('alice-id');
  check('pfb the profile modal opens', A.ctx.$('profileModalBg').classList.contains('open'));
  check('pfb the profile modal shows the name', String(A.ctx.$('profileName').textContent || '').indexOf('Alice') !== -1);
  check('pfb the profile modal shows the code', String(A.ctx.$('profileCodeLine').innerHTML || '').indexOf('ABCD') !== -1);
  check('pfb the profile modal shows the flag', String(A.ctx.$('profileCodeLine').innerHTML || '').indexOf('flags.svg#flag-in') !== -1);
  check('pfb the profile modal hides the fingerprint when the key is unknown', (A.ctx.$('profileFpLine').textContent || '') === '' && A.ctx.$('profileFpLine').style.display === 'none');
  check('pfb the profile modal shows the Message button for another member', A.ctx.$('profileMsgBtn').style.display !== 'none');
  A.ctx.closeProfileModal();
  check('pfb the profile modal closes with its Close button', (function(){ A.ctx.openProfileModal('alice-id'); A.ctx.$('profileCloseBtn').dispatch('click'); return !A.ctx.$('profileModalBg').classList.contains('open'); })());
  check('pfi tapping the profile picture opens it full-screen (name shown), and tapping the viewer closes it', (function(){
    A.ctx.openProfileModal('alice-id');
    A.ctx.$('profileAvatar').dispatch('click');
    var shown = A.ctx.$('dpViewer').style.display === 'flex' && String(A.ctx.$('dpViewerName').textContent || '').indexOf('Alice') !== -1 && A.ctx.$('dpViewerAvatar').innerHTML.length > 0;
    A.ctx.$('dpViewer').dispatch('click');
    var closed = A.ctx.$('dpViewer').style.display === 'none';
    A.ctx.closeProfileModal();
    return shown && closed;
  })());
  // A known key shows the fingerprint line in the modal.
  A.ctx.E2EE.noteMemberPub('alice-id', 'aa'.repeat(32));
  A.ctx.openProfileModal('alice-id');
  check('pfb the profile modal shows the fingerprint when the key is known',
    (A.ctx.$('profileFpLine').textContent || '').includes('Key ' + A.ctx.E2EE.fingerprint('aa'.repeat(32))) && A.ctx.$('profileFpLine').style.display !== 'none');
  A.ctx.closeProfileModal();
  // My own row: "(you)", no Message button.
  A.ctx.openProfileModal(A.ctx.myId);
  check('pfb my own profile shows "(you)" and no Message button',
    String(A.ctx.$('profileName').textContent || '').indexOf('(you)') !== -1 && A.ctx.$('profileMsgBtn').style.display === 'none');
  A.ctx.closeProfileModal();

  // ---- (c) tapping a sender name in a group bubble opens the profile ----
  const B = makeMember();
  await B.drain();
  const b1 = show(B.ctx, textMsg(B.ctx, 'b1', 'hey group', 'bob-id', { name: 'Bob', code: 'WXYZ', country: 'DE' }));
  const senderBtn = b1 ? b1.querySelector('[data-profile]') : null;
  check('pfc a group bubble sender carries data-profile for the sender', !!senderBtn && senderBtn.getAttribute('data-profile') === 'bob-id');
  if (senderBtn) senderBtn.dispatch('click');
  await B.drain();
  check('pfc tapping the sender name opens their profile', B.ctx.$('profileModalBg').classList.contains('open') && String(B.ctx.$('profileName').textContent || '').indexOf('Bob') !== -1);
  B.ctx.closeProfileModal();
  // In a 1-to-1 chat the sender name is plain text (the DM header opens the profile).
  const peerPub = 'cc'.repeat(32);
  B.ctx.switchDM(peerPub);
  await B.drain();
  const b2 = show(B.ctx, textMsg(B.ctx, 'b2', 'hey dm', 'peer-dm-id', { name: 'DmPeer', code: 'DM01', country: 'IN' }));
  check('pfc a DM bubble sender has no data-profile (the DM header opens the profile)', !!b2 && !b2.querySelector('[data-profile]'));

  // ---- (d) member rows: two-line, clickable, no fingerprint -------
  const C = makeMember();
  await C.drain();
  C.ctx.addMessage(textMsg(C.ctx, 'c1', 'hi', 'carol-id', { name: 'Carol', code: 'CROL', country: 'FR' }));
  C.ctx.addMessage(textMsg(C.ctx, 'c2', 'yo', 'dave-id', { name: 'Dave', code: 'DAVE', country: 'GB' }));
  C.ctx.memberSearchQuery = '';
  C.ctx.renderMemberList();
  const listHtml = C.ctx.$('memberList').innerHTML;
  check('pfd member rows are two-line (name on line 1, code + flag on line 2)',
    listHtml.includes('member-main') && listHtml.includes('member-name') && listHtml.includes('member-sub') && listHtml.includes('CROL') && listHtml.includes('flags.svg#flag-fr'));
  check('pfd member rows carry no fingerprint line', !listHtml.includes('member-fp') && !listHtml.includes('Key '));
  check('pfd member rows are clickable (data-profile)', listHtml.includes('data-profile="carol-id"') && listHtml.includes('data-profile="dave-id"'));
  const row = C.ctx.$('memberList').querySelector('[data-profile="carol-id"]');
  check('pfd tapping a member row opens their profile', (function(){
    if (!row) return false;
    C.ctx.$('memberList').dispatch('click', { target: row });
    return C.ctx.$('profileModalBg').classList.contains('open') && String(C.ctx.$('profileName').textContent || '').indexOf('Carol') !== -1;
  })());
  C.ctx.closeProfileModal();

  // ---- (e) the DM header opens the peer profile --------------------
  const D = makeMember();
  await D.drain();
  const dmPub = 'dd'.repeat(32);
  D.ctx.switchDM(dmPub);
  await D.drain();
  const de = D.ctx.dmEntryByRoom(D.ctx.currentGroupId);
  if (de) { de.name = 'DmPeer'; de.code = 'DM01'; de.country = 'IN'; }
  D.ctx.openHeaderInfo();
  await D.drain();
  check('pfe tapping the DM header opens Chat info (WhatsApp-like), not the profile', D.ctx.$('dmInfoModalBg').classList.contains('open') && !D.ctx.$('profileModalBg').classList.contains('open'));
  check('pfe the DM header title says Chat info', D.ctx.$('groupInfo').title === 'Chat info');
  D.ctx.closeProfileModal();

  // ---- (f) the Message button opens a 1-to-1 chat ------------------
  const E = makeMember();
  await E.drain();
  E.ctx.E2EE.noteMemberPub('erin-id', 'ee'.repeat(32));
  E.ctx.addMessage(textMsg(E.ctx, 'e1', 'hi', 'erin-id', { name: 'Erin', code: 'ERIN', country: 'US' }));
  E.ctx.openProfileModal('erin-id');
  E.ctx.$('profileMsgBtn').dispatch('click');
  await E.drain();
  check('pff the profile Message button opens a 1-to-1 chat with that member', typeof E.ctx.currentGroupId === 'string' && E.ctx.currentGroupId.indexOf('dm-') === 0);
  check('pff the profile modal closes when the chat opens', !E.ctx.$('profileModalBg').classList.contains('open'));

  // ---- (g) home search groups results under Chats / People --------
  const G = makeMember();
  await G.drain();
  /* No default group: Gina must be seen IN a real group for home
     search to know her (a message added with no room bound records
     no member). Open one first; the assertion is unchanged. */
  G.ctx.switchGroup('gc-testroom01');
  await G.drain();
  G.ctx.addMessage(textMsg(G.ctx, 'g1', 'hi', 'gina-id', { name: 'Gina', code: 'GINA', country: 'IT' }));
  G.ctx.$('homeSearchInput').value = 'gina';
  G.ctx.renderHomeList();
  await G.drain();
  const homeHtml = G.ctx.$('homeList').innerHTML;
  check('pfg home search shows a People header above people results', homeHtml.includes('search-sec') && homeHtml.includes('People') && homeHtml.includes('Gina'));

  // ---- (h) Group info has an Invite button that opens the QR modal --
  check('pfh Group info has an Invite people button that opens the invite modal (QR + link)', tag(/id="metaInviteBtn"[^>]*>Invite people</) && tag(/\$\('metaInviteBtn'\)\.addEventListener\('click', function\(\)\{ openInvite\(\); \}\)/));
}

main().then(() => {
  console.log('PROFILES SUITE: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { console.log('FAILURES: ' + failures.join(' | ')); process.exit(1); }
}).catch((e) => { console.error(e); process.exit(1); });
