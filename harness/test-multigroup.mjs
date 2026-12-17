// Multi-group suite for ~/workspace/global-chat/index.html
// Covers: code encoding/permutation + rude-word skip, counter fallback
// + upgrade path, flag detection fallback chain, multi-group room
// isolation, profile auto-creation, member search, diagnostics.
// Run with: node test-multigroup.mjs
import { loadApp } from './harness.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond) {
  if (cond) { pass++; }
  else { fail++; failures.push(name); console.log('FAIL: ' + name); }
}

function textMsg(ctx, id, text, fromId, over = {}) {
  return {
    type: 'text', v: 1, id, fromId, name: fromId === ctx.myId ? ctx.myName : 'PeerOne',
    ts: ctx.Date.now(), text, ...over,
  };
}
/* A fetch stub that answers JSON. `routes` maps a URL substring to a
   value (object → {ok:true, json}), an Error (reject), or a response
   object used as-is. Calls are recorded on stub.calls. */
function jsonFetch(routes) {
  const calls = [];
  const stub = async (url) => {
    calls.push(String(url));
    for (const [sub, val] of Object.entries(routes)) {
      if (String(url).includes(sub)) {
        if (val instanceof Error) throw val;
        if (val && typeof val === 'object' && ('ok' in val || 'status' in val)) return val;
        return { ok: true, status: 200, json: async () => val };
      }
    }
    throw new Error('no route for ' + url);
  };
  stub.calls = calls;
  return stub;
}
/* A fetch stub that answers a queue of values in order (for the
   counter: first a rude seq, then a clean one). */
function queueFetch(values) {
  const calls = [];
  let i = 0;
  const stub = async (url) => {
    calls.push(String(url));
    const v = values[Math.min(i++, values.length - 1)];
    if (v instanceof Error) throw v;
    return { ok: true, status: 200, json: async () => v };
  };
  stub.calls = calls;
  return stub;
}

async function main() {
  // ------------------------------------------------ code encoding / permutation
  const app = loadApp();
  const ctx = app.ctx;

  check('c1 seq 1 maps to exactly "1NTP" (the user\'s example)', ctx.seqToCode(1) === '1NTP');
  check('c2 seq 2 is scrambled, not "0002"', ctx.seqToCode(2) !== '0002' && ctx.seqToCode(2).length === 4);
  let bijective = true;
  for (const n of [1, 2, 3, 42, 100, 1000, 50000, 123456, 1000000, 1679615]) {
    if (ctx.codeToSeq(ctx.seqToCode(n)) !== n) { bijective = false; break; }
  }
  check('c3 permutation is bijective (codeToSeq(seqToCode(n)) === n)', bijective);
  let allFour = true;
  for (let n = 1; n <= 500; n++) {
    const c = ctx.seqToCode(n);
    if (c.length !== 4 || !/^[0-9A-Z]{4}$/.test(c)) { allFour = false; break; }
  }
  check('c4 every code is exactly 4 chars from 0-9A-Z (seqs 1..500)', allFour);
  const first500 = new Set();
  for (let n = 1; n <= 500; n++) first500.add(ctx.seqToCode(n));
  check('c5 first 500 codes are all distinct', first500.size === 500);
  check('c6 seqToCode(1679615) is a valid last code', /^[0-9A-Z]{4}$/.test(ctx.seqToCode(1679615)));
  let threwLow = false, threwHigh = false;
  try { ctx.seqToCode(0); } catch (e) { threwLow = true; }
  try { ctx.seqToCode(1679616); } catch (e) { threwHigh = true; }
  check('c7 seqToCode throws out of range (0 and 1679616)', threwLow && threwHigh);
  check('c8 rude words are recognised, clean codes are not',
    ctx.isRudeCode('SHIT') && ctx.isRudeCode('FUCK') && !ctx.isRudeCode('1NTP') && !ctx.isRudeCode('ABCD'));
  /* C7 (2 Dec 2026): seq 1,214,832 maps to the all-zero code "0000"
     — in the issuable range, not a rude word, but it reads as a
     missing/unset code. It must be blocked in BOTH blocklists
     (client + counter worker), which must stay in sync. */
  check('c8b seq 1214832 maps to "0000" and the client blocklist rejects it',
    ctx.seqToCode(1214832) === '0000' && ctx.isRudeCode('0000'));
  check('c8c the counter worker blocklist also rejects "0000" (client + server in sync)', (() => {
    const workerSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'counter-worker', 'worker.js'), 'utf8');
    return workerSrc.includes("'0000'");
  })());

  // ------------------------------------------------ rude-word skip (counter)
  const rudeSeq = ctx.codeToSeq('SHIT');
  check('c9 "SHIT" maps to a real sequence number', Number.isInteger(rudeSeq) && rudeSeq >= 1 && rudeSeq <= 1679615);
  const rudeApp = loadApp();
  const rctx = rudeApp.ctx;
  rctx.serverApiBase = 'https://counter.test/api';
  const rudeFetch = queueFetch([{ seq: rudeSeq }, { seq: 42 }]);
  rctx.fetch = rudeFetch;
  await rctx.UserCode.requestFromCounter();
  await rudeApp.flush();
  check('c10 counter returning a rude seq first is skipped for the next seq',
    rudeFetch.calls.length === 2 && rctx.UserCode.code() === rctx.seqToCode(42) && !rctx.UserCode.isProvisional());

  // ------------------------------------------------ counter fallback + upgrade
  const fbApp = loadApp();
  const fctx = fbApp.ctx;
  check('f1 fresh device gets a provisional code with no counter configured',
    /^[0-9A-Z]{4}$/.test(fctx.UserCode.code()) && fctx.UserCode.isProvisional());
  check('f2 provisional code is stable across a reload of the same device', (() => {
    const code = fctx.UserCode.code();
    const again = loadApp({ seedLocalStorage: { gc_user_code_v1: fbApp.ls('gc_user_code_v1') } });
    return again.ctx.UserCode.code() === code;
  })());
  fctx.serverApiBase = 'https://counter.test/api';
  fctx.fetch = jsonFetch({ 'counter.test': { seq: 42 } });
  await fctx.UserCode.requestFromCounter();
  await fbApp.flush();
  check('f3 when the counter answers, the provisional code is replaced by the reserved one',
    fctx.UserCode.code() === fctx.seqToCode(42) && !fctx.UserCode.isProvisional());

  // Counter unreachable -> stays provisional, retry fires in the background.
  const rtApp = loadApp();
  const rtctx = rtApp.ctx;
  rtctx.serverApiBase = 'https://counter.test/api';
  let fetchCalls = 0;
  rtctx.fetch = async () => { fetchCalls++; if (fetchCalls === 1) throw new Error('offline'); return { ok: true, status: 200, json: async () => ({ seq: 7 }) }; };
  await rtctx.UserCode.requestFromCounter();
  await rtApp.flush();
  check('f4 counter failure keeps the provisional code (joining is never blocked)',
    rtctx.UserCode.isProvisional() && fetchCalls === 1);
  rtApp.tick(60000);   /* the background retry */
  await rtApp.flush();
  check('f5 the background retry upgrades the code once the counter answers',
    fetchCalls === 2 && rtctx.UserCode.code() === rtctx.seqToCode(7) && !rtctx.UserCode.isProvisional());

  // Counter exhausted (409) -> the provisional code stays, flagged.
  const exApp = loadApp();
  const ectx = exApp.ctx;
  ectx.serverApiBase = 'https://counter.test/api';
  ectx.fetch = async () => ({ ok: false, status: 409, json: async () => ({ error: 'exhausted' }) });
  await ectx.UserCode.requestFromCounter();
  await exApp.flush();
  check('f6 a 409 (counter exhausted) marks the code exhausted and keeps the provisional one',
    ectx.UserCode.isExhausted() && ectx.UserCode.isProvisional());

  // ------------------------------------------------ flag detection fallback chain
  const flagApp = loadApp();
  const flctx = flagApp.ctx;
  flctx.myCountry = ''; flctx.countryManual = false; flctx.countrySource = '';
  flctx.Intl = { DateTimeFormat: function () { return { resolvedOptions: function () { return { timeZone: 'Asia/Kolkata' }; } }; } };
  await flctx.detectCountry();
  await flagApp.flush();
  check('g1 timezone-only country detection, no IP lookup (in)', flctx.myCountry === 'in' && flctx.countrySource === 'tz');

  const flagApp2 = loadApp();
  const fl2 = flagApp2.ctx;
  fl2.myCountry = ''; fl2.countryManual = false; fl2.countrySource = '';
  fl2.fetch = jsonFetch({ 'ipwho.is': new Error('down'), 'ipapi.co': { country_code: 'DE' } });
  await fl2.detectCountry();
  await flagApp2.flush();
  check('g2 no IP lookup fallback; timezone country only', fl2.countrySource !== 'ip');

  const flagApp3 = loadApp();
  const fl3 = flagApp3.ctx;
  fl3.myCountry = ''; fl3.countryManual = false; fl3.countrySource = '';
  fl3.fetch = jsonFetch({ 'ipwho.is': new Error('down'), 'ipapi.co': new Error('down') });
  fl3.Intl = { DateTimeFormat: function () { return { resolvedOptions: function () { return { timeZone: 'Asia/Kolkata' }; } }; } };
  await fl3.detectCountry();
  await flagApp3.flush();
  check('g3 both lookups failing falls back to the timezone map (Asia/Kolkata -> in)',
    fl3.myCountry === 'in' && fl3.countrySource === 'tz');

  const flagApp4 = loadApp();
  const fl4 = flagApp4.ctx;
  fl4.myCountry = ''; fl4.countryManual = false; fl4.countrySource = '';
  fl4.fetch = jsonFetch({ 'ipwho.is': new Error('down'), 'ipapi.co': new Error('down') });
  fl4.Intl = { DateTimeFormat: function () { return { resolvedOptions: function () { return { timeZone: 'Mars/Olympus' }; } }; } };
  await fl4.detectCountry();
  await flagApp4.flush();
  check('g4 an unknown timezone leaves the country unset (no wrong flag)', fl4.myCountry === '');

  check('g5 flags render as SVG pictures, never emoji',
    flctx.flagHtml('IN').includes('flags.svg#flag-in') && flctx.flagHtml('IN').includes('<svg') && !/[\u{1F1E6}-\u{1F1FF}]/u.test(flctx.flagHtml('IN')));
  check('g6 an unknown country code falls back to the globe symbol', flctx.flagHtml('ZZ').includes('flag-xx'));
  const noFetchApp = loadApp();
  const nfctx = noFetchApp.ctx;
  nfctx.myCountry = ''; nfctx.countryManual = false; nfctx.countrySource = '';
  let noFetchOk = false;
  try { await nfctx.detectCountry(); await noFetchApp.flush(); noFetchOk = typeof nfctx.myCountry === 'string'; } catch (e) { noFetchOk = false; }
  check('g7 no fetch at all still falls back to the timezone without throwing', noFetchOk);
  // The transparency line is static HTML (the harness does not parse the
  // page markup), so it is asserted against the source file.
  const htmlSrc = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
  check('g8 the profile sheet states the IP lookup is never stored',
    htmlSrc.includes('Your country flag is detected from your connection (IP lookup) — we never store your address.'));

  // ------------------------------------------------ profile auto-creation
  /* First-chat setup (9 Dec 2026): a fresh member has no name —
     the harness seeds one so this test member is an "existing
     member". The setup sheet itself is covered by test-login. */
  const profApp = loadApp({ seedLocalStorage: { gc_display_name: 'ProfUser' } });
  const pctx = profApp.ctx;
  const prof = pctx.Profiles.myProfile();
  check('p1 a profile exists on join with no manual setup',
    prof && prof.name === pctx.myName && prof.code === pctx.UserCode.code() && /^[0-9A-Z]{4}$/.test(prof.code));
  check('p2 the avatar is initials on a deterministic colour (no external service)',
    pctx.avatarHtml(pctx.myId, pctx.myName, '').includes('avatar') && pctx.avatarHtml(pctx.myId, 'Alice', '').includes('A'));
  check('p3 the same device always gets the same avatar colour', pctx.avatarColorFor('peer1') === pctx.avatarColorFor('peer1'));
  check('p4 memberInfo for myself carries code + country', (() => {
    const me = pctx.memberInfo(pctx.myId);
    return me.code === pctx.UserCode.code() && me.name === pctx.myName;
  })());

  // ------------------------------------------------ multi-group room isolation
  const msgA = textMsg(ctx, 'mA1', 'hello from A', 'peer1');
  const msgB = textMsg(ctx, 'mB1', 'hello from B', 'peer2');
  const grpApp = loadApp({ seedLocalStorage: { gc_display_name: 'GroupUser', gc_groups_v1: JSON.stringify([{ id: 'gc-aaaaaaaaaa', name: 'A', logo: '', joinedAt: 1 }, { id: 'gc-test200001', name: 'B', logo: '', joinedAt: 2 }]), 'gc_msgs_v1:gc-aaaaaaaaaa': [msgA], 'gc_msgs_v1:gc-test200001': [msgB] } }); /* phase 1: two real groups, no default */
  const gctx = grpApp.ctx;
  check('r1 boot opens Home with no room bound; opening group A loads only A history', gctx.currentGroupId === '' && gctx.switchGroup('gc-aaaaaaaaaa') && gctx.messages.length === 1 && gctx.messages[0].id === 'mA1');
  check('r2 the open room keeps its tag', gctx.TOPIC_BASE === 'gc-aaaaaaaaaa');
  const switched = gctx.switchGroup('gc-test200001');
  check('r3 switching groups loads only the other room\'s history',
    switched && gctx.messages.length === 1 && gctx.messages[0].id === 'mB1');
  /* r4 (updated 2 Dec 2026, background subscription): the CURRENT
     room's filters all follow the new tag; the extra filters are
     background rooms (every #g value a room this device belongs
     to) and the DM inbox — never a foreign room. */
  check('r4 the Nostr filter follows the new room tag',
    (() => {
      const fs = gctx.nostrFilters();
      const chans = ['messages', 'meta', 'signal', 'keybundle', 'keydist', 'keyreq', 'presence', 'reaction', 'edit', 'delete', 'vote', 'pin', 'rsvp', 'chunk', 'profile'];
      const mine = gctx.myRoomIds();
      if (!chans.every((c) => fs.some((f) => f['#c'][0] === c && f['#g'].length === 1 && f['#g'][0] === 'gc-test200001'))) return false;
      return fs.every((f) => (f['#g'].length === 1 && f['#g'][0] === 'gc-test200001') ||
        (f['#c'][0] === 'dmhello' && f['#g'][0].indexOf('dm-inbox-') === 0) ||
        f['#g'].every((g) => mine.includes(g)));
    })());
  check('r5 the MQTT topics follow the new room', gctx.TOPIC_BASE === 'gc-test200001' && String(gctx.MQTT_TOPICS[0]).includes('gc-test200001'));
  gctx.$('msgInput').value = 'sent in B'; gctx.sendText();
  const back = gctx.switchGroup('gc-aaaaaaaaaa');
  check('r6 switching back restores the first room\'s history (message from B is not there)',
    back && gctx.messages.length === 1 && gctx.messages[0].id === 'mA1');
  gctx.$('msgInput').value = 'sent in A'; gctx.sendText();
  gctx.switchGroup('gc-test200001');
  check('r7 a message sent in A never appears in B',
    !gctx.messages.some((m) => m.text === 'sent in A') && gctx.messages.some((m) => m.text === 'sent in B'));
  gctx.switchGroup('gc-aaaaaaaaaa');
  check('r8 the message sent in A survived the round trip (per-room storage)',
    gctx.messages.some((m) => m.text === 'sent in A'));

  // Create / join / leave.
  const newId = gctx.createGroup('Test Group', '');
  check('r9 createGroup switches to the new group with its name',
    /^gc-/.test(newId) && gctx.currentGroupId === newId && gctx.groupName === 'Test Group');
  check('r10 the removed group is not a room (cannot be left/joined)', gctx.leaveGroup('max-global-chat-v1') === false && gctx.switchGroup('max-global-chat-v1') === false);
  check('r11 leaving a group returns Home with no room bound and forgets it', gctx.leaveGroup(newId) === true && gctx.currentGroupId === '' && !gctx.readGroups().some((g) => g.id === newId)); /* phase 1 */
  check('r12 joinGroupById rejects a bad id', gctx.joinGroupById('not a valid id!!') === false);
  check('r13 invite links carry the group id — every real group has its own distinct #g= link, removed group shares plain root', gctx.inviteLinkFor('gc-aaaaaaaaaa').includes('#g=gc-aaaaaaaaaa') && gctx.inviteLinkFor('gc-bbbbbbbbbb').includes('#g=gc-bbbbbbbbbb') && gctx.inviteLinkFor('gc-aaaaaaaaaa') !== gctx.inviteLinkFor('gc-bbbbbbbbbb') && !gctx.inviteLinkFor('max-global-chat-v1').includes('#g='));

  // Invite-link boot: Join Now landing first (12 Dec); Join opens it.
  const invApp = loadApp({ locationHash: '#g=gc-invite1234' });
  const ictx = invApp.ctx;
  const landed = ictx.currentGroupId === '' && ictx.inviteLanding
    && ictx.inviteLanding.id === 'gc-invite1234' && !ictx.groupEntry('gc-invite1234');
  (typeof ictx.applyInvitePreviewMeta==='function'?ictx.applyInvitePreviewMeta:function(){})('gc-invite1234', { name: 'Invited', memberCount: 5 });
  ictx.$('inviteJoinBtn').click();
  if (ictx.inviteLanding && ictx.inviteLanding.step === 'id') {
    ictx.$('inviteIdName').value = 'Invit';
    ictx.$('inviteIdForm').dispatch('submit', { preventDefault() {} });
  }
  check('r14 booting with #g= shows Join Now landing; joining opens that group',
    landed && ictx.currentGroupId === 'gc-invite1234' && !!ictx.groupEntry('gc-invite1234'));

  // ------------------------------------------------ member search
  const memApp = loadApp();
  const mctx = memApp.ctx;
  mctx.addMessage(textMsg(mctx, 's1', 'hi', 'alice-id', { name: 'Alice', code: 'ABCD', country: 'IN' }));
  mctx.addMessage(textMsg(mctx, 's2', 'yo', 'bob-id', { name: 'Bob', code: 'WXYZ', country: 'DE' }));
  mctx.memberSearchQuery = '';
  mctx.renderMemberList();
  const allHtml = mctx.$('memberList').innerHTML;
  check('s1 the member directory lists recent participants with flag + code',
    allHtml.includes('Alice') && allHtml.includes('Bob') && allHtml.includes('flags.svg#flag-in') && allHtml.includes('ABCD'));
  mctx.memberSearchQuery = 'alice';
  mctx.renderMemberList();
  const aliceHtml = mctx.$('memberList').innerHTML;
  check('s2 searching by name finds Alice, not Bob', aliceHtml.includes('Alice') && !aliceHtml.includes('Bob'));
  mctx.memberSearchQuery = 'wxyz';
  mctx.renderMemberList();
  const codeHtml = mctx.$('memberList').innerHTML;
  check('s3 searching by code finds Bob, not Alice', codeHtml.includes('Bob') && !aliceHtml.includes('WXYZ') && codeHtml.includes('WXYZ') && !codeHtml.includes('Alice'));
  // The input listener drives the same search.
  const input = mctx.$('memberSearchInput');
  input.value = 'bob';
  input.dispatchEvent({ type: 'input' });
  check('s4 typing in the search box filters the directory',
    mctx.memberSearchQuery === 'bob' && mctx.$('memberList').innerHTML.includes('Bob'));
  // The fingerprint moved OUT of member rows into the profile modal
  // (10 Dec 2026): rows stay clean, the profile shows the key.
  mctx.E2EE.noteMemberPub('alice-id', 'aa'.repeat(32));
  mctx.E2EE.noteMemberPub('bob-id', 'bb'.repeat(32));
  mctx.addMessage(textMsg(mctx, 's3', 'hey', 'carol-id', { name: 'Carol', code: 'CROL', country: 'FR' }));
  mctx.memberSearchQuery = '';
  mctx.renderMemberList();
  const fpHtml = mctx.$('memberList').innerHTML;
  check('s5 member rows carry no fingerprint line any more (it lives in the profile modal, not on the row)',
    !fpHtml.includes('member-fp') && !fpHtml.includes('Key ') && fpHtml.includes('Alice') && fpHtml.includes('Bob') && fpHtml.includes('Carol'));
  mctx.openProfileModal('alice-id');
  check('s5 the profile modal shows the fingerprint for a member whose key is known',
    (mctx.$('profileFpLine').textContent || '').includes('Key ' + mctx.E2EE.fingerprint('aa'.repeat(32))) && mctx.$('profileFpLine').style.display !== 'none');
  check('s6 a member whose key was never seen shows no fingerprint line in their profile (never a wrong one)',
    (function(){ mctx.openProfileModal('carol-id'); var fp=mctx.$('profileFpLine'); return (fp.textContent || '') === '' && fp.style.display === 'none'; })());

  // ------------------------------------------------ add members: invite via DM (Track C, Dec 2026)
  /* Stored history of one DM room (room-scoped key), for asserting
     the invite actually landed in the DM and nowhere else. */
  function dmHist(app, c, peerPub) {
    try { return JSON.parse(app.ls('gc_msgs_v1:' + c.dmRoomId(c.myNostrPub(), peerPub)) || '[]'); } catch (e) { return []; }
  }
  function countInvites(hist, gid) {
    return hist.filter((m) => m.type === 'text' && String(m.text || '').includes('#g=' + gid)).length;
  }
  /* Round 6: the invite flow is async — each pick's publish is
     awaited while its DM is current, and the publish itself runs
     on the rate-limited pump (a fake timer). One tick+flush round
     settles one pick (the timer fires, then the microtasks resume
     the flow to the next pick), so drive one round per pick plus
     one, then await the result. */
  async function settleInvites(app, p, picks) {
    for (let i = 0; i < picks + 1; i++) { app.tick(2000); await app.flush(); }
    return await p;
  }
  /* First-chat setup (9 Dec 2026): the invite flow sends DM
     messages — a fresh member has no name and cannot send, so the
     harness seeds one here. The setup sheet itself is covered by
     test-login. */
  const amApp = loadApp({ seedLocalStorage: { gc_display_name: 'AddUser' } });
  const actx = amApp.ctx;
  const amGid = actx.createGroup('Add Members Test', '');
  /* Round 4: Amy/Ben are DM-only contacts (never seen in this
     group) — the picker offers them. People in the room's
     presence are members already and are never offered (am23). */
  const AM_PUB1 = 'aa'.repeat(32);
  const AM_PUB2 = 'bb'.repeat(32);
  actx.ensureDM(AM_PUB1);
  actx.dmEntry(AM_PUB1).name = 'Amy'; actx.dmEntry(AM_PUB1).code = 'AMY1'; actx.dmEntry(AM_PUB1).country = 'in';
  actx.ensureDM(AM_PUB2);
  actx.dmEntry(AM_PUB2).name = 'Ben'; actx.dmEntry(AM_PUB2).code = 'BEN2'; actx.dmEntry(AM_PUB2).country = 'de';
  actx.E2EE.noteMemberPub('peer-am-1', AM_PUB1);
  actx.E2EE.noteMemberPub('peer-am-2', AM_PUB2);
  actx.renderAddPeople();
  const apHtml = actx.$('addPeopleSection').innerHTML;
  check('am1 the Add members picker lists only people this device has seen, with a tick box each',
    apHtml.includes('Amy') && apHtml.includes('Ben') && !apHtml.includes('Zed') &&
    apHtml.includes('data-pick-pub="' + AM_PUB1 + '"') && apHtml.includes('data-pick-pub="' + AM_PUB2 + '"'));
  /* Declutter (Dec 2026): the "They have to tap the link to join"
     essay is gone — the picker lists seen people only, and the one
     short Add people line lives in the static Group info markup. */
  check('am2 the picker never lists me, and carries no invite essay',
    !apHtml.includes('data-pick-id="' + actx.myId + '"') &&
    !apHtml.includes('They have to tap the link to join') &&
    !apHtml.includes('no global directory'));
  const sent2 = await settleInvites(amApp, actx.inviteMembersToGroup([{ peerId: 'peer-am-1', peerPub: AM_PUB1 }, { peerId: 'peer-am-2', peerPub: AM_PUB2 }], amGid), 2);
  check('am3 inviting two people sends two invites and returns to the group',
    sent2 === 2 && actx.currentGroupId === amGid);
  check('am4 each invite is a DM message carrying the group name and the join link',
    (() => {
      const h1 = dmHist(amApp, actx, AM_PUB1), h2 = dmHist(amApp, actx, AM_PUB2);
      return h1.some((m) => String(m.text || '').includes('Add Members Test') && String(m.text || '').includes('#g=' + amGid)) &&
        h2.some((m) => String(m.text || '').includes('Add Members Test') && String(m.text || '').includes('#g=' + amGid));
    })());
  check('am5 the invite text never appears in the group itself',
    !actx.messages.some((m) => m.type === 'text' && String(m.text || '').includes('#g=' + amGid) && m.fromId === actx.myId));
  check('am6 the invited list records both people (this device only), with the name captured at invite time',
    actx.isInvited('peer-am-1', AM_PUB1, amGid) && actx.isInvited('peer-am-2', AM_PUB2, amGid) && actx.invitedList(amGid).length === 2 &&
    actx.invitedList(amGid).some((iv) => iv.peerPub === AM_PUB1 && iv.name === 'Amy'));
  actx.renderAddPeople();
  const apHtml2 = actx.$('addPeopleSection').innerHTML;
  check('am7 an invited person shows as Invited with a Re-invite button, not a tick box',
    apHtml2.includes('Invited ✓') && apHtml2.includes('data-reinvite-pub="' + AM_PUB1 + '"') && !apHtml2.includes('data-pick-pub="' + AM_PUB1 + '"'));
  check('am8 the invited list survives a reload of the same device',
    (() => {
      const again = loadApp({ seedLocalStorage: { ['gc_invited_v1:' + amGid]: amApp.ls('gc_invited_v1:' + amGid) } });
      return again.ctx.isInvited('peer-am-1', AM_PUB1, amGid) && again.ctx.invitedList(amGid).length === 2;
    })());
  const beforeDup = countInvites(dmHist(amApp, actx, AM_PUB1), amGid);
  const sentDup = await settleInvites(amApp, actx.inviteMembersToGroup([{ peerId: 'peer-am-1', peerPub: AM_PUB1 }, { peerId: 'peer-am-2', peerPub: AM_PUB2 }], amGid), 2);
  check('am9 inviting the same people again sends nothing (de-dupe, no duplicate invites)',
    sentDup === 0 && countInvites(dmHist(amApp, actx, AM_PUB1), amGid) === beforeDup);
  const reSent = await settleInvites(amApp, actx.inviteMemberToGroup('peer-am-1', AM_PUB1, amGid), 1);
  check('am10 Re-invite sends the invite again and opens the DM (the single-invite path is kept)',
    reSent === true && actx.currentGroupId === actx.dmRoomId(actx.myNostrPub(), AM_PUB1) &&
    countInvites(dmHist(amApp, actx, AM_PUB1), amGid) === beforeDup + 1);
  actx.switchGroup(amGid);
  actx.addMessage(textMsg(actx, 'am-j1', 'hi everyone', 'peer-am-1', { name: 'Amy', code: 'AMY1', country: 'in' }));
  check('am11 an invited member\'s first message in the group posts one "joined" note',
    actx.messages.some((m) => m.type === 'notice' && m.text === 'Amy joined the group'));
  actx.addMessage(textMsg(actx, 'am-j2', 'still here', 'peer-am-1', { name: 'Amy', code: 'AMY1', country: 'in' }));
  check('am12 a second message from the same member posts no second join note',
    actx.messages.filter((m) => m.type === 'notice' && m.text === 'Amy joined the group').length === 1);
  /* Already a member: chatted before the invite, so no note. */
  actx.addMessage(textMsg(actx, 'am-c0', 'i was already here', 'peer-am-3', { name: 'Carol', code: 'CAR3', country: 'fr', ts: actx.Date.now() - 60000 }));
  actx.peers['peer-am-3'] = { name: 'Carol', lastSeen: actx.Date.now(), code: 'CAR3', country: 'fr', photo: '' };
  const AM_PUB3 = 'cc'.repeat(32);
  actx.E2EE.noteMemberPub('peer-am-3', AM_PUB3);
  const sentCarol = await settleInvites(amApp, actx.inviteMembersToGroup([{ peerId: 'peer-am-3', peerPub: AM_PUB3 }], amGid), 1);
  actx.addMessage(textMsg(actx, 'am-c1', 'hello again', 'peer-am-3', { name: 'Carol', code: 'CAR3', country: 'fr' }));
  check('am13 inviting someone who already chatted in the group posts no join note when they speak',
    sentCarol === 1 && !actx.messages.some((m) => m.type === 'notice' && String(m.text || '').includes('Carol joined')));
  check('am14 an invite to an unknown key, or to myself, sends nothing',
    (await actx.sendGroupInvite('peer-nope', '', amGid)) === false &&
    (await actx.inviteMembersToGroup([{ peerId: 'peer-nope', peerPub: '' }], amGid)) === 0 &&
    (await actx.sendGroupInvite(actx.myId, actx.myNostrPub(), amGid)) === false);
  check('am15 leaving the group forgets its invited list',
    actx.leaveGroup(amGid) === true && amApp.ls('gc_invited_v1:' + amGid) === undefined);
  /* The Send button reads the ticked boxes from the DOM. (Round 4:
     a peer in the room's presence is a member, so the picker no
     longer offers them — the wiring test uses a DM-only peer.) */
  /* First-chat setup (9 Dec 2026): the Send button fires the async
     invite flow (a DM send) — a fresh member has no name and cannot
     send, so the harness seeds one here. The setup sheet itself is
     covered by test-login. */
  const uiApp = loadApp({ seedLocalStorage: { gc_display_name: 'PickerUser' } });
  const uctx = uiApp.ctx;
  const uiGid = uctx.createGroup('Picker UI Test', '');
  const UI_PUB = 'ee'.repeat(32);
  uctx.ensureDM(UI_PUB);
  const uiEnt = uctx.dmEntry(UI_PUB);
  uiEnt.name = 'Uma'; uiEnt.code = 'UMA1'; uiEnt.country = 'in';
  uctx.renderAddPeople();
  const uiBoxes = uctx.$('apMemberList').querySelectorAll('input[data-pick-pub]');
  check('am16 the picker renders a tick box per person with a known chat link',
    uiBoxes.length === 1 && uiBoxes[0].getAttribute('data-pick-pub') === UI_PUB);
  uiBoxes[0].checked = true;
  uctx.$('addPeopleSection').dispatch('click', { target: uctx.$('apSendBtn') });
  /* Round 6: the button handler fires the async invite flow and
     returns at once — drive the pump, then the invite is recorded. */
  uiApp.tick(2000); await uiApp.flush();
  uiApp.tick(2000); await uiApp.flush();
  check('am17 ticking a person and tapping Send invites them (button wiring)',
    uctx.isInvited('', UI_PUB, uiGid) && countInvites(dmHist(uiApp, uctx, UI_PUB), uiGid) === 1);

  // ------------------------------------------------ add members: DM-only contacts (Dec 2026)
  /* Live 3 Dec 2026: the picker was empty in a fresh group even
     though the device had three live DM threads — seenMembers()
     only looks at this room's presence/messages, so DM-only peers
     were invisible. The picker now merges the DM registry. */
  /* First-chat setup (9 Dec 2026): the Send button fires the async
     invite flow (a DM send) — a fresh member has no name and cannot
     send, so the harness seeds one here. The setup sheet itself is
     covered by test-login. */
  const dmApp = loadApp({ seedLocalStorage: { gc_display_name: 'PickerUser' } });
  const dpctx = dmApp.ctx;
  const dmGid = dpctx.createGroup('DM Picker Test', '');
  const DM_PUB = 'dd'.repeat(32);
  const DM_PUB2 = 'de'.repeat(32);
  dpctx.ensureDM(DM_PUB);
  const dmEnt = dpctx.dmEntry(DM_PUB);
  dmEnt.name = 'Dana'; dmEnt.code = 'DAN4'; dmEnt.country = 'in';
  dpctx.ensureDM(DM_PUB2);
  const dmEnt2 = dpctx.dmEntry(DM_PUB2);
  dmEnt2.name = 'Eli'; dmEnt2.code = 'ELI5'; dmEnt2.country = 'de';
  dpctx.renderAddPeople();
  const dmHtml = dpctx.$('addPeopleSection').innerHTML;
  check('am18 a peer known only via a DM (never seen in any group) appears in the picker with a tick box',
    dmHtml.includes('Dana') && dmHtml.includes('DAN4') && dmHtml.includes('data-pick-pub="' + DM_PUB + '"') &&
    dmHtml.includes('Eli') && !dmHtml.includes('No one seen yet'));
  const dmBoxes = dpctx.$('apMemberList').querySelectorAll('input[data-pick-pub]');
  check('am19 the DM-only peers each get exactly one tick box (no duplicates from the DM merge)',
    dmBoxes.length === 2);
  let danaBox = null;
  for (let i = 0; i < dmBoxes.length; i++) { if (dmBoxes[i].getAttribute('data-pick-pub') === DM_PUB) danaBox = dmBoxes[i]; }
  if (danaBox) danaBox.checked = true;
  dpctx.$('addPeopleSection').dispatch('click', { target: dpctx.$('apSendBtn') });
  /* Round 6: the Send handler fires the async invite flow — drive
     the pump, then the invite is recorded (same as am17). */
  dmApp.tick(2000); await dmApp.flush();
  dmApp.tick(2000); await dmApp.flush();
  check('am20 ticking a DM-only peer and tapping Send invites them, and the stored invite keeps their name',
    danaBox !== null && dpctx.isInvited('', DM_PUB, dmGid) && countInvites(dmHist(dmApp, dpctx, DM_PUB), dmGid) === 1 &&
    dpctx.invitedList(dmGid).some((iv) => iv.peerPub === DM_PUB && iv.name === 'Dana'));
  /* Round 4: the same peer seen in the group too (presence + pub
     mapping) is a member now, so the picker must NOT offer them —
     while the already-invited DM-only peer keeps her single
     "Invited ✓" row and is not duplicated. */
  dpctx.peers['peer-eli'] = { name: 'Eli', lastSeen: dpctx.Date.now(), code: 'ELI5', country: 'de', photo: '' };
  dpctx.E2EE.noteMemberPub('peer-eli', DM_PUB2);
  dpctx.renderAddPeople();
  const dmHtml2 = dpctx.$('addPeopleSection').innerHTML;
  check('am21 a peer who joined the group is not offered an invite even though they also have a DM thread',
    !dmHtml2.includes('data-pick-pub="' + DM_PUB2 + '"') && !dmHtml2.includes('Eli') &&
    (dmHtml2.match(/Invited ✓/g) || []).length === 1);
  /* Round 4 (a): a DM peer whose bundle IS held is still listed.
     The old code skipped anyone in E2EE.members() — but that map
     holds bundle holders from EVERY room (DM bundles included),
     so the live DM contacts were hidden. Membership is now tested
     against this room's member ids, so a held bundle alone hides
     nobody. The members() stub stands in for a held bundle. */
  const memApp2 = loadApp();
  const xctx = memApp2.ctx;
  const xGid = xctx.createGroup('Member Exclusion Test', '');
  const X_PUB = 'df'.repeat(32);
  xctx.ensureDM(X_PUB);
  const xEnt = xctx.dmEntry(X_PUB);
  xEnt.name = 'Fay'; xEnt.code = 'FAY6'; xEnt.country = 'fr';
  const realMembers = xctx.E2EE.members;
  xctx.E2EE.members = function () { const o = {}; o[X_PUB] = { lastSeen: 1 }; return o; };
  xctx.renderAddPeople();
  const xHtml = xctx.$('addPeopleSection').innerHTML;
  check('am22 a DM peer whose bundle is held is still offered an invite (bundle-holding is not membership)',
    xHtml.includes('Fay') && xHtml.includes('data-pick-pub="' + X_PUB + '"'));
  xctx.E2EE.members = realMembers;

  /* Round 4 (b): the seenMembers() path offers nobody — everyone
     in the room's presence is already a member. A peer in the
     room's peers with no DM thread and no invite must not appear
     at all, and the picker falls back to "No one seen yet". */
  const memApp3 = loadApp();
  const yctx = memApp3.ctx;
  const yGid = yctx.createGroup('Seen Path Test', '');
  yctx.peers['peer-yara'] = { name: 'Yara', lastSeen: yctx.Date.now(), code: 'YAR7', country: 'gb', photo: '' };
  yctx.renderAddPeople();
  const yHtml = yctx.$('addPeopleSection').innerHTML;
  check('am23 a current member from the room presence is not offered an invite (seenMembers path)',
    !yHtml.includes('Yara') && !yHtml.includes('data-pick-pub') && yHtml.includes('No one seen yet'));
  /* An invited person who has since joined (presence + pub
     mapping) is a member now and is not offered a Re-invite. */
  /* First-chat setup (9 Dec 2026): the Send button fires the async
     invite flow (a DM send) — a fresh member has no name and cannot
     send, so the harness seeds one here. The setup sheet itself is
     covered by test-login. */
  const memApp4 = loadApp({ seedLocalStorage: { gc_display_name: 'PickerUser' } });
  const zctx = memApp4.ctx;
  const zGid = zctx.createGroup('Invited Then Joined Test', '');
  const Z_PUB = 'd0'.repeat(32);
  zctx.ensureDM(Z_PUB);
  const zEnt = zctx.dmEntry(Z_PUB);
  zEnt.name = 'Zed'; zEnt.code = 'ZED8'; zEnt.country = 'us';
  zctx.renderAddPeople();
  const zBoxes = zctx.$('apMemberList').querySelectorAll('input[data-pick-pub]');
  if (zBoxes.length) zBoxes[0].checked = true;
  zctx.$('addPeopleSection').dispatch('click', { target: zctx.$('apSendBtn') });
  /* Round 6: the Send handler fires the async invite flow — drive
     the pump, then the invite is recorded (same as am17/am20). */
  memApp4.tick(2000); await memApp4.flush();
  memApp4.tick(2000); await memApp4.flush();
  /* Zed joins via the link: presence now shows him, and his pub
     maps to his device id. */
  zctx.peers['peer-zed'] = { name: 'Zed', lastSeen: zctx.Date.now(), code: 'ZED8', country: 'us', photo: '' };
  zctx.E2EE.noteMemberPub('peer-zed', Z_PUB);
  zctx.renderAddPeople();
  const zHtml = zctx.$('addPeopleSection').innerHTML;
  check('am24 an invited person who has since joined is not offered a Re-invite',
    zBoxes.length === 1 && zctx.isInvited('', Z_PUB, zGid) &&
    !zHtml.includes('Zed') && !zHtml.includes('Re-invite') && zHtml.includes('No one seen yet'));

  /* Round 4 (d): a link-join (no invite record) still gets its
     "joined the group" note — posted once, by the group's creator
     (first admin) only, so two members cannot race and post it
     twice. */
  const ljApp = loadApp();
  const lctx = ljApp.ctx;
  const ljGid = lctx.createGroup('Link Join Note Test', '');
  lctx.peers['peer-ned'] = { name: 'Ned', lastSeen: lctx.Date.now(), code: 'NED9', country: 'ca', photo: '' };
  const noted = lctx.maybeNoteJoin('peer-ned', ljGid);
  check('am25 the group creator posts the joined note for a link-joiner (no invite record)',
    noted === true && lctx.messages.some((m) => m.type === 'notice' && String(m.text || '').includes('Ned joined the group')));
  check('am26 the note is posted once — a second first-seen event for the same person posts nothing',
    lctx.maybeNoteJoin('peer-ned', ljGid) === false &&
    lctx.messages.filter((m) => m.type === 'notice' && String(m.text || '').includes('Ned joined')).length === 1);
  /* A non-creator member posts no link-join note. */
  const ljApp2 = loadApp();
  const l2ctx = ljApp2.ctx;
  const l2Gid = l2ctx.createGroup('Link Join Note Test 2', '');
  l2ctx.admins = [{ id: 'someone-else', name: 'Other' }];
  l2ctx.peers['peer-ned'] = { name: 'Ned', lastSeen: l2ctx.Date.now(), code: 'NED9', country: 'ca', photo: '' };
  check('am27 a non-creator member posts no link-join note',
    l2ctx.maybeNoteJoin('peer-ned', l2Gid) === false &&
    !l2ctx.messages.some((m) => m.type === 'notice' && String(m.text || '').includes('Ned joined')));

  // ------------------------------------------------ diagnostics computation (no UI any more)
  const dgApp = loadApp();
  const dctx = dgApp.ctx;
  dctx.Diag.noteRx({ type: 'text', text: 'x'.repeat(100) });
  dctx.Diag.noteTx({});
  const snap = dctx.Diag.snapshot();
  check('d1 diagnostics count received/sent traffic and estimate fan-out',
    snap.rx === 1 && snap.tx === 1 && snap.perSec > 0 && snap.avg > 100 && typeof snap.fanoutKBs === 'number' && snap.store >= 0);
  /* Declutter (Dec 2026): the Diag computation is kept, but Group info
     has no diagnostics block any more — no renderDiag, no diagSection. */
  check('d2 Group info has no diagnostics block (declutter)',
    (() => {
      const html = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
      return !html.includes('id="diagSection"') &&
        !html.includes('Diagnostics — this device') &&
        !html.includes('renderDiag');
    })());

  // ------------------------------------------------ 5,000-member cap per group
  // Soft cap enforced by honest clients (no server on this stack):
  // new joins and invites are refused at 5,000, existing members
  // are never locked out, and the meta memberCount is monotonic
  // (max-wins, own clock).
  const FULL_ID = 'gc-fullgroup1';   // 10 base-36 chars after gc-
  const ROOMY_ID = 'gc-almostfull';  // 10 base-36 chars after gc-
  function seedMetaCount(ctx, id, n, ts = 100) {
    ctx.localStorage.setItem('gc_meta_v1:' + id, JSON.stringify({ name: 'Group', ts, memberCount: n, memberCountTs: ts }));
  }
  {
    const app = loadApp();
    const ctx = app.ctx;
    seedMetaCount(ctx, FULL_ID, 5000);
    check('cap1 join refused at exactly 5,000 (no room entry created, clear message)',
      ctx.joinGroupById(FULL_ID) === false && !ctx.groupEntry(FULL_ID) &&
      ctx.$('toast').textContent.includes('This group is full'));
  }
  {
    const app = loadApp();
    const ctx = app.ctx;
    seedMetaCount(ctx, ROOMY_ID, 4999);
    check('cap2 join allowed at 4,999',
      ctx.joinGroupById(ROOMY_ID) === true && !!ctx.groupEntry(ROOMY_ID) && ctx.currentGroupId === ROOMY_ID);
  }
  {
    const app = loadApp();
    const ctx = app.ctx;
    const gid = ctx.createGroup('Cap Invite Test', '');
    seedMetaCount(ctx, gid, 5000);
    const sent = typeof ctx.groupIsFull === 'function' ? await ctx.inviteMembersToGroup([{ peerId: 'peer-cap-1', peerPub: 'cc'.repeat(32) }], gid) : -1;
    check('cap3 invites into a full group are refused (none sent, clear message)',
      sent === 0 && ctx.$('toast').textContent.includes('This group is full'));
    const one = typeof ctx.groupIsFull === 'function' ? await ctx.inviteMemberToGroup('peer-cap-1', 'cc'.repeat(32), gid) : false;
    check('cap3b the single-invite flow is refused the same way',
      one === false && ctx.$('toast').textContent.includes('This group is full'));
  }
  {
    const app = loadApp({ seedLocalStorage: {
      /* First-chat setup (9 Dec 2026): cap4b sends as an existing
         member — the harness seeds a name so the send is not gated.
         The setup sheet itself is covered by test-login. */
      gc_display_name: 'CapUser',
      gc_groups_v1: JSON.stringify([{ id: FULL_ID, name: 'Full Group', logo: '', joinedAt: 1 }]),
      ['gc_meta_v1:' + FULL_ID]: JSON.stringify({ name: 'Full Group', ts: 100, memberCount: 6000, memberCountTs: 100 }),
    } });
    const ctx = app.ctx;
    check('cap4 an existing member can rejoin a group at/above the cap',
      ctx.joinGroupById(FULL_ID) === true && ctx.currentGroupId === FULL_ID);
    ctx.sendMessage({ type: 'text', text: 'still chatting' });
    check('cap4b an existing member can still send in a group above the cap',
      ctx.messages.some((m) => m.text === 'still chatting'));
    if (typeof ctx.renderGroupCapNote === 'function') ctx.renderGroupCapNote();
    check('cap4c Group info shows the Full state at the cap',
      ctx.$('groupCapNote').style.display !== 'none' && ctx.$('groupCapNote').textContent.includes('full'));
    seedMetaCount(ctx, ROOMY_ID, 4600);
    ctx.switchGroup(ROOMY_ID);
    if (typeof ctx.renderGroupCapNote === 'function') ctx.renderGroupCapNote();
    check('cap4d Group info shows Almost full from 4,500',
      ctx.$('groupCapNote').textContent.includes('Almost full'));
  }
  {
    const app = loadApp();
    const ctx = app.ctx;
    ctx.groupMemberCount = 100;
    ctx.lastMemberCountTs = 1000;
    ctx.applyMeta({ name: 'X', memberCount: 50, memberCountTs: 2000, ts: 2000 });
    check('cap5 a smaller meta count never lowers the stored count',
      ctx.groupMemberCount === 100);
    ctx.applyMeta({ name: 'X', memberCount: 150, memberCountTs: 2500, ts: 2500 });
    check('cap5b an unproven larger count above seen is rejected (poisoning guard)',
      ctx.groupMemberCount === 100);
    ctx.currentGroupId = 'gc-aaaaaaaaaa';
    for (let i = 0; i < 150; i++) ctx.noteMemberSeen('gc-aaaaaaaaaa', 'cap5-seen-' + i);
    ctx.applyMeta({ name: 'X', memberCount: 150, memberCountTs: 2500, ts: 2500 });
    check('cap5b2 a seen-corroborated larger count with a newer clock is adopted',
      ctx.groupMemberCount >= 150);
    ctx.groupMemberCount = 150; ctx.lastMemberCountTs = 2500; ctx.currentGroupId = ''; ctx.saveMetaLocal();
    ctx.applyMeta({ name: 'X', memberCount: 200, memberCountTs: 500, ts: 500 });
    check('cap5c a larger count with a stale clock is ignored',
      ctx.groupMemberCount === 150);
    const saved = JSON.parse(app.ls('gc_meta_v1:')); /* phase 1: no room bound at boot — scratch meta key */
    check('cap5d the count persists in the saved meta with its clock',
      saved.memberCount === 150 && saved.memberCountTs === 2500);
    const out = [];
    ctx.publish = (topic, obj) => { out.push({ topic, obj }); return true; };
    ctx.nostrPublish = (chan, obj) => { out.push({ chan, obj }); return Promise.resolve(true); };
    ctx.publishMeta(true);
    const meta = out.find((o) => o.topic === ctx.T_META);
    check('cap5e publishMeta carries the member count',
      !!meta && meta.obj.memberCount === 150 && meta.obj.memberCountTs === 2500);
  }
  {
    const app = loadApp();
    const ctx = app.ctx;
    for (let i = 0; i < 5100; i++) ctx.noteMemberSeen('gc-aaaaaaaaaa', 'seen-' + i); /* phase 1: real room */
    const kept = JSON.parse(app.ls('gc_members_seen_v1'))['gc-aaaaaaaaaa'];
    check('cap6 the persisted seen-member set holds 5,000 ids (raised from 500) so counting to the cap is possible',
      Array.isArray(kept) && kept.length === 5000);
    check('cap6b the live presence peer cap is unchanged (PEER_CAP stays 500)',
      ctx.PEER_CAP === 500);
  }

  console.log(`\n${pass} passed, ${fail} failed (of ${pass + fail})`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log(' - ' + f)); }
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
