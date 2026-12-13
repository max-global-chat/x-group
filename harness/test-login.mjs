// First-chat identity setup harness tests (9 Dec 2026, rewritten 10 Dec 2026).
//
// The user request: new members join with NO username; when they
// first try to send, a setup sheet asks them to choose a username
// (their 4-char ID shown with it). The username is 4-5 characters
// (maxlength 5 on the setup field, enforced in submitSetupForm),
// and the setup suggestion is at most 5 characters too. That
// username is DIFFERENT from the display name a member can change
// afterwards in Settings ("Change my display name") — that one
// keeps its 30-character limit and is never capped at 5. Existing
// members' longer names stay exactly as they are.
//
// There is no password and no lock any more (removed 10 Dec 2026):
// the setup sheet is username-only, nothing asks for a password,
// and sending, exporting and copying never gate on one. A password
// hash / lock flag stored by an older build is left untouched in
// storage and must never lock anyone out. The optional server
// account in Settings (for moving devices) is a separate feature
// and stays.
//
// Single-ID rule: the setup attaches to the EXISTING device
// identity and never mints a new code or device id.
//
// Run: node test-login.mjs   (exit 0 = all checks pass)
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
// pattern as test-dm-offline. App state/functions live on ctx;
// harness controls (tick/flush/ls/lsDump) live on app.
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
  ctx.nostrPool = {};   // Nostr legs run; publishes land in the fake relay
  ctx.client = { connected: true };
  const out = [];
  const relay = { events: [], ids: new Set() };
  ctx.publish = (topic, obj) => { out.push({ via: 'mqtt', topic, obj }); return true; };
  ctx.nostrPublishEventToRelays = (ev, relays) => { if (!ev || !ev.id) return Promise.resolve([false]); relay.events.push(ev); relay.ids.add(ev.id); out.push({ via: 'nostr-ev', ev }); return Promise.resolve([true]); };
  ctx.switchGroup('gc-testroom01');   /* join/open a group (no boot default any more) */
  const send = async (m) => { const r = ctx.sendMessage(m); app.tick(1100); await app.flush(); await app.flush(); return r; };
  const msgWithText = (t) => (ctx.messages || []).find((m) => m && m.text === t);
  const drain = async () => { await app.flush(); await app.flush(); await app.flush(); };
  /* Wait for a condition that depends on a real async op. Polls with
     real yields until the condition holds (or the bound is hit); the
     caller still ticks the fake clock afterwards for the app's own
     timers. */
  const waitFor = async (cond, tries = 60) => {
    for (let i = 0; i < tries; i++) { if (cond()) return true; await app.flush(); }
    return cond();
  };
  return { app, ctx, out, relay, send, msgWithText, drain, waitFor };
}

async function main() {

  // ---- static checks: the form, the 5-char username, no lock -----
  check('lg0 setup form is a real <form> with a username field', tag(/<form id="setupForm"/));
  check('lg0 setup username field has autocomplete="username"', tag(/id="setupName"[^>]*autocomplete="username"/));
  check('lg0 setup username is capped at 5 characters (maxlength="5")', tag(/id="setupName"[^>]*maxlength="5"/));
  check('lg0 submitSetupForm enforces the 5-char username cap', tag(/function submitSetupForm[\s\S]*?slice\(0,5\)/) && tag(/setMyName\(name, 5\)/));
  check('lg0 setup suggestion is at most 5 characters', tag(/function suggestDisplayName[\s\S]*?slice\(0,5\)/));
  check('lg0 there is no password field in the setup sheet', !tag(/id="setupPass"/));
  check('lg0 there is no sign-in screen anywhere', !tag(/id="signinBg"/) && !tag(/id="signinForm"/) && !tag(/function showSignin/) && !tag(/function submitSigninForm/));
  check('lg0 there is no identity lock anywhere (no toggle, no lock flag, no lock gate)', !tag(/id="settingsIdLockBtn"/) && !tag(/identityLocked/) && !tag(/function lockIsOn/) && !tag(/function hashPassword/));
  check('lg0 setup sheet and Settings card both have an ID element', tag(/id="setupIdCode"/) && tag(/id="settingsIdLine"/));
  check('lg0 setup submit button is a submit button labelled Save & send', tag(/type="submit"[^>]*>Save &amp; send</));
  check('lg0 the display-name change in Settings is NOT capped at 5 (maxlength="30")', tag(/id="myNameInput"[^>]*maxlength="30"/));
  check('lg0 the profile carries only id/name/code/country/photo (no password field)', tag(/id:myId, name:myName, code:UserCode\.code\(\)/));

  // ---- (a) a new profile has no adopted name at join --------------
  const A = makeMember();
  await A.drain();
  check('lga fresh member has no adopted name (myName is empty)', A.ctx.myName === '');
  check('lga fresh member is still identified by a code + device id', typeof A.ctx.UserCode.code() === 'string' && A.ctx.UserCode.code().length >= 4 && typeof A.ctx.myId === 'string' && A.ctx.myId.indexOf('u_') === 0);
  check('lga fresh member home profile chip shows the Someone fallback', String(A.ctx.$('homeProfileName').textContent || '').indexOf('Someone') === 0);
  check('lga fresh member home profile chip carries their code', String(A.ctx.$('homeProfileCode').textContent || '').indexOf(A.ctx.UserCode.code()) !== -1);

  // ---- (b) a first send opens the setup sheet and sends NOTHING ---
  const codeA = A.ctx.UserCode.code(), idA = A.ctx.myId;
  const outBefore = A.out.length, msgsBefore = (A.ctx.messages || []).length;
  const gated = A.ctx.sendMessage({ type: 'text', text: 'first hello' });
  A.app.tick(1100); await A.drain();
  check('lgb first send opens the setup sheet', A.ctx.$('setupSheetBg').classList.contains('open'));
  check('lgb first send sends nothing (no publish)', A.out.length === outBefore);
  check('lgb first send sends nothing (no message stored)', (A.ctx.messages || []).length === msgsBefore);
  check('lgb first send leaves the gated promise pending until the user answers', typeof gated.then === 'function');
  const sug = A.ctx.$('setupName').value || '';
  check('lgb setup sheet pre-fills a suggested username of at most 5 characters', sug.length > 0 && sug.length <= 5);
  check('lgb setup sheet shows the member ID', A.ctx.$('setupIdCode').textContent === codeA);

  // ---- (c) saving adopts the name and sends the queued message ----
  A.ctx.$('setupName').value = 'Kiran';
  A.ctx.$('setupForm').dispatch('submit', { preventDefault: function() {} });
  A.app.tick(1100); await A.drain();
  A.app.tick(1100); await A.drain();   /* the queued send is flushed after the save; its publish timer needs a tick after that */
  check('lgc saving adopts the chosen name in memory', A.ctx.myName === 'Kiran');
  check('lgc saving stores the name in localStorage (same store as renames)', A.app.ls('gc_display_name') === 'Kiran');
  check('lgc saving closes the setup sheet', !A.ctx.$('setupSheetBg').classList.contains('open'));
  check('lgc saving publishes the adopted name in the profile', A.out.some((e) => e.obj && e.obj.name === 'Kiran' && e.obj.id === idA));
  check('lgc saving publishes the code with the name in the profile', A.out.some((e) => e.obj && e.obj.name === 'Kiran' && e.obj.code === codeA));
  check('lgc saving sends the queued message after the setup', !!A.msgWithText('first hello'));
  check('lgc saving stores no password hash (there is no password any more)', A.app.ls('gc_pw_hash') == null);

  // ---- (c2) a username over 5 characters is capped at 5 ----------
  const C2 = makeMember();
  await C2.drain();
  C2.ctx.sendMessage({ type: 'text', text: 'long name hello' });
  C2.app.tick(1100); await C2.drain();
  C2.ctx.$('setupName').value = 'TooLongName';
  C2.ctx.$('setupForm').dispatch('submit', { preventDefault: function() {} });
  C2.app.tick(1100); await C2.drain();
  C2.app.tick(1100); await C2.drain();
  check('lgc a username over 5 chars is capped to 5 in setup', C2.ctx.myName === 'TooLo' && C2.ctx.myName.length === 5);
  check('lgc the capped name still sends the queued message', !!C2.msgWithText('long name hello'));

  // ---- (d) cancel saves nothing, sends nothing, prompts again -----
  const B = makeMember();
  await B.drain();
  const codeB = B.ctx.UserCode.code(), idB = B.ctx.myId;
  const outB = B.out.length;
  B.ctx.sendMessage({ type: 'text', text: 'cancelled hello' });
  B.app.tick(1100); await B.drain();
  check('lgd cancel: the setup sheet opens for a fresh member', B.ctx.$('setupSheetBg').classList.contains('open'));
  B.ctx.$('setupName').value = 'ShouldNotSave';
  B.ctx.$('setupCancelBtn').dispatch('click');
  await B.drain();
  check('lgd cancel closes the sheet', !B.ctx.$('setupSheetBg').classList.contains('open'));
  check('lgd cancel saves no name', B.ctx.myName === '' && B.app.ls('gc_display_name') == null);
  check('lgd cancel sends nothing', !B.msgWithText('cancelled hello') && B.out.length === outB);
  B.ctx.sendMessage({ type: 'text', text: 'second try' });
  B.app.tick(1100); await B.drain();
  check('lgd cancel: the next send prompts again', B.ctx.$('setupSheetBg').classList.contains('open'));
  check('lgd cancel: the member still has the same code + device id', B.ctx.UserCode.code() === codeB && B.ctx.myId === idB);

  // ---- (e) the ID is shown with the username; display name is not capped at 5 ----
  const E = makeMember();
  await E.drain();
  const codeE = E.ctx.UserCode.code();
  E.ctx.sendMessage({ type: 'text', text: 'id check' });
  E.app.tick(1100); await E.drain();
  check('lge setup sheet shows the ID with the username', E.ctx.$('setupIdCode').textContent === codeE && codeE.length >= 4);
  E.ctx.$('setupName').value = 'IdPer';
  E.ctx.$('setupForm').dispatch('submit', { preventDefault: function() {} });
  await E.waitFor(() => !E.ctx.$('setupSheetBg').classList.contains('open'));
  E.app.tick(1100); await E.drain();
  E.app.tick(1100); await E.drain();
  E.ctx.renderSettings();
  const idLine = String(E.ctx.$('settingsIdLine').textContent || '');
  check('lge Settings identity card shows the username', idLine.indexOf('IdPer') !== -1);
  check('lge Settings identity card shows the ID', idLine.indexOf(codeE) !== -1);
  check('lge Settings identity card has no password state and no lock button', !tag(/id="settingsIdPwState"/) && !tag(/id="settingsIdLockBtn"/));
  // The display name changed afterwards in Settings is a different,
  // longer name — it is NOT capped at 5.
  E.ctx.openMyName();
  await E.drain();
  E.ctx.$('myNameInput').value = 'A Very Long Display Name';
  E.ctx.$('myNameSaveBtn').dispatch('click');
  await E.drain();
  check('lge the display-name change in Settings is not capped at 5', E.ctx.myName === 'A Very Long Display Name' && E.ctx.myName.length > 5);

  // ---- (f) legacy lock data from an older build locks nobody out ---
  const seedF = {
    gc_display_name: 'OldLock',
    gc_uid: 'u_locktest1',
    gc_user_code_v1: JSON.stringify({ seq: 1, code: '1NTP', provisional: false }),
    gc_pw_hash: 'a'.repeat(64),
    gc_id_lock: '1',
  };
  const F = makeMember({ seedLocalStorage: seedF });
  await F.drain();
  check('lgf legacy lock data: there is no sign-in function to call', typeof F.ctx.showSignin === 'undefined');
  check('lgf legacy lock data: the stored hash and lock flag are left untouched', F.app.ls('gc_pw_hash') === 'a'.repeat(64) && F.app.ls('gc_id_lock') === '1');
  const rF = F.send({ type: 'text', text: 'legacy lock hello' });
  await rF;
  check('lgf legacy lock data: sending works immediately, nothing gates it', !!F.msgWithText('legacy lock hello') && !F.ctx.$('setupSheetBg').classList.contains('open'));
  // Export and copy work with legacy lock data in storage: the
  // handlers run (export asks for its export password; copy is
  // disabled for identity safety) instead of gating on a lock that
  // no longer exists.
  F.ctx.$('settingsIdentityExportBtn').dispatch('click');
  await F.drain();
  check('lgf legacy lock data: exporting the identity is not gated by a lock (the handler runs, no sign-in)', (F.ctx.$('toast').textContent || '').indexOf('password of at least 8 characters') !== -1);
  F.ctx.$('settingsIdentityCopyBtn').dispatch('click');
  await F.drain();
  check('lgf legacy lock data: copying the identity is not gated by a lock (the handler runs, no sign-in)', (F.ctx.$('toast').textContent || '').indexOf('Copy is disabled for identity safety') !== -1);

  // ---- (g) existing members with a name are never prompted --------
  const H = makeMember({ seedLocalStorage: { gc_display_name: 'OldHand', gc_uid: 'u_oldhand1', gc_user_code_v1: JSON.stringify({ seq: 1, code: '1NTP', provisional: false }) } });
  await H.drain();
  check('lgg existing member keeps their name', H.ctx.myName === 'OldHand');
  const rH = H.send({ type: 'text', text: 'no prompt needed' });
  await rH;
  check('lgg existing member is never shown the setup sheet', !H.ctx.$('setupSheetBg').classList.contains('open'));
  check('lgg existing member sends immediately', !!H.msgWithText('no prompt needed'));
  check('lgg existing member keeps the same code', H.ctx.UserCode.code() === '1NTP');

  // ---- (g2) an existing long name is never truncated --------------
  const H2 = makeMember({ seedLocalStorage: { gc_display_name: 'A Very Long Existing Name', gc_uid: 'u_longname1', gc_user_code_v1: JSON.stringify({ seq: 1, code: '1NTP', provisional: false }) } });
  await H2.drain();
  check('lgg an existing name longer than 5 stays exactly as it is', H2.ctx.myName === 'A Very Long Existing Name');
  const rH2 = H2.send({ type: 'text', text: 'long name still works' });
  await rH2;
  check('lgg an existing long name still sends without a prompt', !!H2.msgWithText('long name still works') && H2.ctx.myName === 'A Very Long Existing Name');

  // ---- (h) the setup never mints a new code/device id ------------
  const I = makeMember();
  await I.drain();
  const codeI = I.ctx.UserCode.code(), seqI = I.ctx.UserCode.seq(), idI = I.ctx.myId;
  I.ctx.sendMessage({ type: 'text', text: 'keep my id' });
  I.app.tick(1100); await I.drain();
  I.ctx.$('setupName').value = 'SameI';
  I.ctx.$('setupForm').dispatch('submit', { preventDefault: function() {} });
  await I.waitFor(() => !I.ctx.$('setupSheetBg').classList.contains('open'));
  I.app.tick(1100); await I.drain();
  I.app.tick(1100); await I.drain();
  check('lgh setup keeps the same device id', I.ctx.myId === idI);
  check('lgh setup keeps the same code', I.ctx.UserCode.code() === codeI);
  check('lgh setup keeps the same code sequence', I.ctx.UserCode.seq() === seqI);
  check('lgh setup keeps the same code in localStorage', String(I.app.ls('gc_user_code_v1') || '').includes(codeI));
}

main().then(() => {
  console.log('LOGIN SUITE: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { console.log('FAILURES: ' + failures.join(' | ')); process.exit(1); }
}).catch((e) => { console.error(e); process.exit(1); });
