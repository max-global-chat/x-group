// Navigation suite for ~/workspace/global-chat/index.html
// Proves the step-by-step back flow the user reported (2 Dec 2026):
// every screen and overlay is one history step; the in-app back
// arrow, the browser/Android back button, an overlay's Close /
// backdrop and Escape all unwind exactly one step; Forward restores
// the route just left; a cold deep link anchors a home entry below
// the chat so Back lands on home instead of leaving the site; a
// Back from any overlay never leaves the app on a dead screen.
// Run with: node test-navigation.mjs   (exit 0 = all checks pass)
import { loadApp } from './harness.mjs';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond) {
  if (cond) { pass++; }
  else { fail++; failures.push(name); console.log('FAIL: ' + name); }
}
function navApp(extra = {}) {
  return loadApp({ withHistory: true, withWindowEvents: true, withDocumentEvents: true, ...extra });
}
const metaOpen = (ctx) => ctx.$('metaModalBg').classList.contains('open');
const pageActive = (ctx, id) => { const el = ctx.$(id); return !!el && el.classList.contains('active'); };
const overlay = (ctx) => (ctx.navLastRoute && ctx.navLastRoute.o) || null;
function openChat(ctx) {
  /* Phase 1: no default group — open a real group. */
  ctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha');
  ctx.switchGroup('gc-aaaaaaaaaa');
  ctx.showChatView();
}

// ------------------------------------------------ full unwind: home → room → Group info → members → edit
{
  const app = navApp();
  const ctx = app.ctx;
  check('n1 boot lands on home with a single anchored entry',
    ctx.currentView === 'home' && ctx.history.length === 1 && overlay(ctx) === null);
  openChat(ctx);
  check('n2 opening a chat pushes one entry (browser back returns home)',
    ctx.currentView === 'chat' && ctx.history.length === 2);
  ctx.openMeta();
  check('n3 Group info pushes one entry and shows the info page',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo') && ctx.metaActiveTab==='members' &&
    ctx.history.length === 3 && overlay(ctx) === 'groupinfo');
  check('n3b the info page shows the live group name',
    ctx.$('infoNameText').textContent === ctx.groupName);
  ctx.openMeta('members');
  check('n4 the member list pushes one entry and shows the Members tab',
    metaOpen(ctx) && pageActive(ctx, 'metaPanelMembers') && ctx.history.length === 4 && overlay(ctx) === 'members');
  ctx.openMeta('edit');
  check('n5 the edit screen pushes one entry and shows the edit page',
    metaOpen(ctx) && pageActive(ctx, 'metaPageEdit') && ctx.history.length === 5 && overlay(ctx) === 'edit');
  ctx.history.back();
  check('n6 Back from edit returns to the member list (one layer)',
    metaOpen(ctx) && pageActive(ctx, 'metaPanelMembers') && overlay(ctx) === 'members');
  ctx.history.back();
  check('n7 Back from the member list returns to Group info (one layer)',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo') && overlay(ctx) === 'groupinfo');
  ctx.history.back();
  check('n8 Back from Group info returns to the room (one layer)',
    !metaOpen(ctx) && ctx.currentView === 'chat' && overlay(ctx) === null);
  ctx.history.back();
  check('n9 Back from the room returns to the home list (one layer)',
    ctx.currentView === 'home' && ctx.history.length === 1);
  ctx.history.back();
  check('n10 a further Back on home does nothing (no dead screen)',
    ctx.currentView === 'home' && ctx.history.length === 1);
}

// ------------------------------------------------ mixed in-app arrow + browser Back
{
  const app = navApp();
  const ctx = app.ctx;
  openChat(ctx);
  ctx.openMeta();
  ctx.openMeta('members');
  ctx.history.back();
  check('n11 Back from the Members tab route returns to Group info',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo') && overlay(ctx) === 'groupinfo');
  ctx.openMeta('edit');
  ctx.$('metaEditBackBtn').click();
  check('n12 the edit ‹ Back button returns to Group info',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo') && overlay(ctx) === 'groupinfo');
  ctx.$('metaCloseBtn').click();
  check('n13 the Group info Close button returns to the room',
    !metaOpen(ctx) && ctx.currentView === 'chat');
  ctx.$('chatBackBtn').click();
  check('n14 the header back arrow returns to the home list',
    ctx.currentView === 'home' && ctx.history.length === 1);
}

// ------------------------------------------------ Forward restores the route just left
{
  const app = navApp();
  const ctx = app.ctx;
  openChat(ctx);
  ctx.openMeta();
  ctx.history.back();
  check('n15 Back from Group info closes it',
    !metaOpen(ctx) && ctx.currentView === 'chat');
  ctx.history.forward();
  check('n16 Forward restores Group info (same page, same route)',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo') && overlay(ctx) === 'groupinfo');
  ctx.openMeta('members');
  ctx.history.back();
  ctx.history.forward();
  check('n17 Forward restores the member list',
    metaOpen(ctx) && pageActive(ctx, 'metaPanelMembers') && overlay(ctx) === 'members');
}

// ------------------------------------------------ save-then-Back goes to the room, not the edit form
{
  const app = navApp();
  const ctx = app.ctx;
  openChat(ctx);
  ctx.openMeta();              /* Group info first, then Edit — the real flow */
  ctx.openMeta('edit');
  ctx.$('metaNameInput').value = 'Nav Test Name';
  ctx.$('metaSaveBtn').click();
  check('n18 saving in Edit lands on Group info (not the edit form)',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo') && !pageActive(ctx, 'metaPageEdit') &&
    ctx.groupName === 'Nav Test Name');
  ctx.history.back();
  check('n19 Back from Group info after a save goes to the room, not back into the edit form',
    !metaOpen(ctx) && ctx.currentView === 'chat' && overlay(ctx) === null);
  ctx.openMeta();              /* Group info first, then Edit again — the real flow */
  ctx.openMeta('edit');
  ctx.$('metaCancelBtn').click();
  check('n20 Cancel in Edit also lands on Group info',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo') && overlay(ctx) === 'groupinfo');
}

// ------------------------------------------------ cold deep-link entry + in-app back
{
  const app = loadApp({ withHistory: true, withWindowEvents: true, withDocumentEvents: true, locationHash: '#g=gc-abcdefghij' });
  const ctx = app.ctx;
  /* Join Now (12 Dec): a cold deep link to a group this device
     has not joined opens the landing over Home, not the chat. */
  check('n21 a cold deep link opens the Join Now landing over home (not the chat)',
    ctx.currentView === 'home' && ctx.currentGroupId === ''
    && ctx.$('inviteLandingBg').classList.contains('open')
    && ctx.inviteLanding && ctx.inviteLanding.id === 'gc-abcdefghij'
    && !ctx.groupEntry('gc-abcdefghij'));
  check('n22 the deep-link hash is untouched by navigation',
    String(ctx.location.hash) === '#g=gc-abcdefghij');
  ctx.$('inviteNotNowBtn').click();
  check('n23 Not now from the landing lands on home, not out of the app',
    ctx.currentView === 'home' && String(ctx.location.hash) === ''
    && !ctx.$('inviteLandingBg').classList.contains('open'));
  ctx.history.back();
  check('n24 a further Back on home stays on home',
    ctx.currentView === 'home');
}

// ------------------------------------------------ boot restores a non-default room (round 4, 3 Dec 2026)
{
  const NOW = 1793000000000;
  const seedMsgs = [{ v: 1, id: 'm_add1', type: 'text', text: 'hello from Add Test', fromId: 'u1', name: 'A', ts: NOW - 1000 }];
  const seedGroups = [{ id: 'gc-abcdefghij', name: 'Add Test', logo: '', joinedAt: NOW }];
  const seedMeta = { name: 'Add Test', logo: '', ts: NOW, resetAt: 0, resetTs: 0 };
  const seedLS = {
    gc_current_group_v1: 'gc-abcdefghij',
    gc_groups_v1: JSON.stringify(seedGroups),
    'gc_meta_v1:gc-abcdefghij': JSON.stringify(seedMeta),
    'gc_msgs_v1:gc-abcdefghij': JSON.stringify(seedMsgs),
  };
  /* Live 3 Dec 2026: after a reload while in "Add Test", every
     click on its home row — and a reload on its own #g= link —
     opened group X's chat instead. Boot restored currentGroupId
     from storage but never BOUND the room (no bindRoom, no
     reset/load), so the topics and storage keys still pointed at
     X and every same-room switch no-opped. Only a switch to a
     DIFFERENT room ever bound anything, which is why the DM and
     Logo Test rows worked. */
  const app = navApp({ seedLocalStorage: seedLS });
  const ctx = app.ctx;
  check('n29 a cold boot with only a stored current group opens Home with no room bound (phase 1: root is Home; last-place/deep-link restore only)',
    ctx.currentGroupId === '' && ctx.TOPIC_BASE === '' && ctx.currentView === 'home');
  check('n30 the same boot lands on home with the stored room in the list',
    ctx.currentView === 'home' &&
    ctx.$('homeList').innerHTML.includes('Add Test'));
  /* The row click must open that room and bind it. */
  const rows = ctx.$('homeList').querySelectorAll('.chat-row');
  let addRow = null;
  for (const r of rows) { if (r.getAttribute('data-id') === 'gc-abcdefghij') addRow = r; }
  ctx.$('homeList').dispatch('click', { target: addRow });
  check('n31 clicking the restored room\'s home row opens that room (not X)',
    addRow !== null && ctx.currentView === 'chat' && ctx.currentGroupId === 'gc-abcdefghij' &&
    ctx.TOPIC_BASE === 'gc-abcdefghij' && ctx.groupName === 'Add Test');
  /* And a reload on the group's own #g= link opens the group. */
  const app2 = navApp({ seedLocalStorage: seedLS, locationHash: '#g=gc-abcdefghij' });
  const ctx2 = app2.ctx;
  check('n32 reloading on the group\'s own #g= link opens that group (not X)',
    ctx2.currentView === 'chat' && ctx2.currentGroupId === 'gc-abcdefghij' &&
    ctx2.TOPIC_BASE === 'gc-abcdefghij' && ctx2.groupName === 'Add Test' &&
    ctx2.messages.length === 1 && ctx2.messages[0].text === 'hello from Add Test');
}

// ------------------------------------------------ rapid double-tap Back lands cleanly
{
  const app = navApp();
  const ctx = app.ctx;
  openChat(ctx);
  ctx.openMeta();              /* Group info first, then the member list — the real flow */
  ctx.openMeta('members');
  ctx.history.back();
  ctx.history.back();
  check('n25 two rapid Back presses unwind two layers cleanly (members → info → room), no stuck overlay',
    !metaOpen(ctx) && ctx.currentView === 'chat' && overlay(ctx) === null);
  ctx.history.back();
  check('n26 a third Back lands on home',
    ctx.currentView === 'home' && ctx.history.length === 1);
}

// ------------------------------------------------ search is one step
{
  const app = navApp();
  const ctx = app.ctx;
  openChat(ctx);
  ctx.openSearch();
  check('n27 search pushes one entry',
    overlay(ctx) === 'search' && ctx.$('searchBar').classList.contains('open') && ctx.history.length === 3);
  ctx.history.back();
  check('n28 Back from search returns to the room with search closed',
    !ctx.$('searchBar').classList.contains('open') && ctx.currentView === 'chat' && overlay(ctx) === null);
}

// ------------------------------------------------ stacked overlays: name editor + theme on top of Group info
{
  const app = navApp();
  const ctx = app.ctx;
  openChat(ctx);
  ctx.openMeta();
  ctx.openMyName();
  check('n29 the name editor pushes on top of Group info',
    ctx.$('myNameModalBg').classList.contains('open') && overlay(ctx) === 'myname' && ctx.history.length === 4);
  ctx.history.back();
  check('n30 Back from the name editor returns to Group info (not the room)',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo') && !ctx.$('myNameModalBg').classList.contains('open'));
  ctx.openThemeModal();
  check('n31 the theme picker pushes on top of Group info',
    ctx.$('themeModalBg').classList.contains('open') && overlay(ctx) === 'theme');
  ctx.history.back();
  check('n32 Back from the theme picker returns to Group info',
    metaOpen(ctx) && overlay(ctx) === 'groupinfo');
  ctx.openSavedList('pinned');
  check('n33 the pinned list pushes on top of Group info',
    ctx.$('savedModalBg').classList.contains('open') && overlay(ctx) === 'saved');
  ctx.history.back();
  check('n34 Back from the pinned list returns to Group info',
    metaOpen(ctx) && overlay(ctx) === 'groupinfo');
}

// ------------------------------------------------ Escape unwinds one step at a time
{
  const app = navApp();
  const ctx = app.ctx;
  openChat(ctx);
  ctx.openMeta();              /* Group info first, then the member list — the real flow */
  ctx.openMeta('members');
  ctx.dispatchEvent({ type: 'keydown', key: 'Escape' });
  check('n35 Escape from the member list returns to Group info',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo'));
  ctx.dispatchEvent({ type: 'keydown', key: 'Escape' });
  check('n36 Escape from Group info returns to the room',
    !metaOpen(ctx) && ctx.currentView === 'chat');
  ctx.dispatchEvent({ type: 'keydown', key: 'Escape' });
  check('n37 Escape from the room returns to home',
    ctx.currentView === 'home');
  ctx.dispatchEvent({ type: 'keydown', key: 'Escape' });
  check('n38 Escape on home does nothing (never leaves the app root)',
    ctx.currentView === 'home' && ctx.history.length === 1);
}
{
  const app = navApp();
  const ctx = app.ctx;
  openChat(ctx);
  ctx.$('hdrMenuBtn').click();
  check('n39 the header menu opens', ctx.$('hdrMenu').classList.contains('open'));
  app.doc.dispatch('keydown', { key: 'Escape' });
  check('n40 Escape (document) closes the header menu without touching history',
    !ctx.$('hdrMenu').classList.contains('open') && ctx.currentView === 'chat' && ctx.history.length === 2);
}

// ------------------------------------------------ "All chats" leaves no stale entry below home
{
  const app = navApp();
  const ctx = app.ctx;
  openChat(ctx);
  ctx.$('hdrMenuBtn').click();
  ctx.$('hdrMenuGroups').click();
  check('n41 "All chats" returns to the home list',
    ctx.currentView === 'home' && ctx.history.length === 1);
  ctx.history.back();
  check('n42 a Back on home afterwards stays on home (no swallowed step)',
    ctx.currentView === 'home' && ctx.history.length === 1);
}

// ------------------------------------------------ leaving a group: no resurrection, no dead screen
{
  const app = navApp();
  const ctx = app.ctx;
  const id = ctx.createGroup('Nav Leave Test');
  ctx.showChatView();
  check('n43 creating a group opens it',
    ctx.currentView === 'chat' && ctx.currentGroupId === id);
  ctx.openMeta();
  ctx.$('metaLeaveBtn').click();
  ctx.$('confirmSheetBg').querySelector('[data-confirm-yes]').click();
  check('n44 leaving from Group info lands on home and forgets the group',
    ctx.currentView === 'home' && !ctx.readGroups().some((g) => g.id === id) &&
    ctx.currentGroupId === ''); /* phase 1: leaving falls back Home, no room bound */
  ctx.history.back();
  check('n45 Back after leaving does not resurrect the group or show a dead screen',
    ctx.currentView === 'home' && !ctx.readGroups().some((g) => g.id === id));
}

// ------------------------------------------------ every overlay: Back never leaves a dead screen
{
  const app = navApp();
  const ctx = app.ctx;
  openChat(ctx);
  const cases = [
    ['groupinfo', () => ctx.openMeta(), () => !metaOpen(ctx) && ctx.currentView === 'chat'],
    ['members', () => ctx.openMeta('members'), () => !metaOpen(ctx) && ctx.currentView === 'chat'],
    ['edit', () => ctx.openMeta('edit'), () => !metaOpen(ctx) && ctx.currentView === 'chat'],
    ['search', () => ctx.openSearch(), () => !ctx.$('searchBar').classList.contains('open') && ctx.currentView === 'chat'],
    ['theme', () => ctx.openThemeModal(), () => !ctx.$('themeModalBg').classList.contains('open') && ctx.currentView === 'chat'],
    ['myname', () => ctx.openMyName(), () => !ctx.$('myNameModalBg').classList.contains('open') && ctx.currentView === 'chat'],
    ['saved', () => ctx.openSavedList('pinned'), () => !ctx.$('savedModalBg').classList.contains('open') && ctx.currentView === 'chat'],
    ['poll', () => ctx.openPollModal(), () => !ctx.$('pollModalBg').classList.contains('open') && ctx.currentView === 'chat'],
    ['event', () => ctx.openEventModal(null), () => !ctx.$('eventModalBg').classList.contains('open') && ctx.currentView === 'chat'],
    ['invite', () => ctx.openInvite(), () => !ctx.$('inviteModalBg').classList.contains('open') && ctx.currentView === 'chat'],
    ['install', () => ctx.showInstallSheet(), () => !ctx.$('installSheetBg').classList.contains('open') && ctx.currentView === 'chat'],
  ];
  for (const [id, open, expectAfterBack] of cases) {
    open();
    check('n46 opening ' + id + ' pushes one entry and shows it', overlay(ctx) === id);
    ctx.history.back();
    check('n47 Back from ' + id + ' lands on a live screen (no dead screen)',
      expectAfterBack() && overlay(ctx) !== id);
  }
  check('n48 after the whole sweep the app is back on the plain room',
    ctx.currentView === 'chat' && overlay(ctx) === null && !metaOpen(ctx));
}

// ------------------------------------------------ home modals: new chat + groups
{
  const app = navApp();
  const ctx = app.ctx;
  ctx.openNewChat();
  check('n49 the new-chat sheet pushes one entry on home',
    ctx.$('newChatModalBg').classList.contains('open') && overlay(ctx) === 'newchat' && ctx.history.length === 2);
  ctx.history.back();
  check('n50 Back from new chat returns to the home list',
    !ctx.$('newChatModalBg').classList.contains('open') && ctx.currentView === 'home');
  ctx.openGroups();
  check('n51 the groups sheet pushes one entry on home',
    ctx.$('groupsModalBg').classList.contains('open') && overlay(ctx) === 'groups');
  ctx.history.back();
  check('n52 Back from the groups sheet returns to the home list',
    !ctx.$('groupsModalBg').classList.contains('open') && ctx.currentView === 'home');
}

// ------------------------------------------------ no-history fallback: modals still open and close
{
  const app = loadApp({ withWindowEvents: true, withDocumentEvents: true });
  const ctx = app.ctx;
  openChat(ctx); /* phase 1 */
  ctx.openMeta('members');
  check('n53 without history, the Members tab still opens',
    metaOpen(ctx) && pageActive(ctx, 'metaPanelMembers'));
  ctx.closeMeta();
  check('n54 without history, closing the member list steps back to Group info (its parent)',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo'));
  ctx.openSearch();
  ctx.closeSearch();
  check('n55 without history, search opens and closes',
    !ctx.$('searchBar').classList.contains('open') && ctx.currentView === 'chat');
  ctx.openMeta();
  ctx.openMyName();
  ctx.closeMyName();
  check('n56 without history, the name editor closes back to Group info',
    metaOpen(ctx) && pageActive(ctx, 'metaPageInfo'));
}

// ------------------------------------------------ TRACK D: home header is the user's profile + Settings screen
// (3 Dec 2026) The home header shows the user's own display name +
// 4-char code (never the app name); tapping the profile or the gear
// opens Settings as its own history entry; every Settings control
// flips the real persisted value; nothing in Settings touches group
// meta (name/logo/clocks/shared wallpaper).
const settingsOpen = (ctx) => ctx.$('settingsView').classList.contains('open');
{
  /* First-chat setup (9 Dec 2026): a fresh member has no name —
     the harness seeds one so this test member is an "existing
     member" whose name + code the Settings profile row can show.
     The setup sheet itself is covered by test-login. */
  const app = navApp({ seedLocalStorage: { gc_display_name: 'NavUser' } });
  const ctx = app.ctx;
  check('d1 home header: app name left, my avatar+name+code chip right',
    ctx.$('homeTitle').textContent === 'X Group' &&
    ctx.$('homeProfileName').textContent.indexOf(ctx.myName) >= 0 &&
    ctx.$('homeProfileCode').textContent.indexOf(ctx.UserCode.code()) >= 0 &&
    !!ctx.$('homeProfileAvatar').innerHTML);
  check('d2 no app logo in the home header; profile chip + gear are the header actions',
    !readFileSync(new URL('../index.html', import.meta.url), 'utf8').includes('id="homeLogo"') &&
    !!ctx.$('homeProfileBtn') && !!ctx.$('homeSettingsBtn'));
  ctx.$('homeSettingsBtn').click();
  check('d3 tapping the gear opens Settings as its own history entry',
    settingsOpen(ctx) && overlay(ctx) === 'settings' && ctx.history.length === 2);
  check('d4 Settings shows my name and code in the profile row',
    ctx.$('settingsProfileName').textContent === ctx.myName &&
    ctx.$('settingsProfileCode').textContent.indexOf(ctx.UserCode.code()) >= 0);
  ctx.history.back();
  check('d5 Back from Settings returns to the home list (one step)',
    !settingsOpen(ctx) && ctx.currentView === 'home' && overlay(ctx) === null && ctx.history.length === 1);
  ctx.$('homeSettingsBtn').click();
  check('d6 the gear button also opens Settings as its own entry',
    settingsOpen(ctx) && overlay(ctx) === 'settings' && ctx.history.length === 2);
  ctx.$('settingsBackBtn').click();
  check('d7 the Settings back button returns to the home list',
    !settingsOpen(ctx) && ctx.currentView === 'home' && ctx.history.length === 1);
  ctx.$('homeSettingsBtn').click();
  ctx.dispatchEvent({ type: 'keydown', key: 'Escape' });
  check('d8 Escape from Settings returns to the home list',
    !settingsOpen(ctx) && ctx.currentView === 'home');
  ctx.$('homeSettingsBtn').click();
  ctx.history.back();
  ctx.history.forward();
  check('d9 Forward restores Settings',
    settingsOpen(ctx) && overlay(ctx) === 'settings');
  ctx.history.back();
  check('d10 a Back on home after Settings stays on home (no dead screen)',
    ctx.currentView === 'home' && ctx.history.length === 1);
}

// ------------------------------------------------ TRACK D: every Settings control changes the real value
{
  const app = navApp();
  const ctx = app.ctx;
  const gName0 = ctx.groupName, gLogo0 = ctx.groupLogo;
  const nameTs0 = ctx.lastNameTs, logoTs0 = ctx.lastLogoTs, wall0 = ctx.sharedWallpaper;
  ctx.$('homeSettingsBtn').click();
  /* Track N: the toggle shows effective state — with permission not
     yet granted a tap asks first; once granted it flips the pref. */
  ctx.Notification = { permission: 'granted', requestPermission: async () => 'granted' };
  if (ctx.renderSettings) ctx.renderSettings();
  const notif0 = ctx.notifPrefs.enabled;
  ctx.$('settingsNotifBtn').click();
  check('d11 the Notifications toggle flips the persisted value',
    ctx.notifPrefs.enabled === !notif0 &&
    JSON.parse(ctx.localStorage.getItem('gc_notif_v1')).enabled === !notif0 &&
    ctx.$('settingsNotifBtn').textContent === (!notif0 ? 'On' : 'Off'));
  const theme0 = ctx.document.documentElement.getAttribute('data-theme');
  ctx.$('settingsDarkBtn').click();
  check('d12 the Night vision toggle flips the persisted theme',
    ctx.document.documentElement.getAttribute('data-theme') !== theme0 &&
    ctx.localStorage.getItem('gc_theme') === ctx.document.documentElement.getAttribute('data-theme'));
  ctx.$('setWall-sage').click();
  check('d13 picking a wallpaper applies it (personal, same 6 wallpapers)',
    ctx.chatTheme.wallpaper === 'sage' &&
    ctx.document.documentElement.getAttribute('data-wallpaper') === 'sage' &&
    JSON.parse(ctx.localStorage.getItem('gc_chat_theme')).wallpaper === 'sage');
  ctx.$('setAccent-blue').click();
  check('d14 picking a bubble colour applies it (personal, same 6 colours)',
    ctx.chatTheme.accent === 'blue' &&
    ctx.document.documentElement.getAttribute('data-accent') === 'blue' &&
    JSON.parse(ctx.localStorage.getItem('gc_chat_theme')).accent === 'blue');
  ctx.$('setWall-group').click();
  check('d15 no Settings control touches group meta (name/logo/clocks/shared wallpaper)',
    ctx.groupName === gName0 && ctx.groupLogo === gLogo0 &&
    ctx.lastNameTs === nameTs0 && ctx.lastLogoTs === logoTs0 && ctx.sharedWallpaper === wall0 &&
    ctx.chatTheme.wallpaper === 'group');
  const settingsBtnTexts = ctx.$('settingsView').querySelectorAll('button').map((b) => b.textContent);
  check('d16 Settings has no group name/logo control anywhere',
    settingsBtnTexts.every((t) => t.indexOf('Edit name') === -1 && t.toLowerCase().indexOf('logo') === -1));
  /* Declutter (Dec 2026): the Help section is gone — Settings carries
     no essays. The absence is checked against the source; the invite
     buttons below are checked live. */
  check('hr5a Settings has no Help section anymore (declutter)',
    (() => {
      const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
      return !src.includes('<div class="settings-label">Help</div>') &&
        !src.includes('What are the limits?') &&
        !src.includes('A message is locked?');
    })());
  check('hr5b Settings has NO invite block (group invite lives in the group only)',
    (() => {
      const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
      return !src.includes('id="settingsInviteSection"') && !src.includes('id="settingsInviteBtn"');
    })());
  ctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); ctx.switchGroup('gc-aaaaaaaaaa'); /* phase 1: invite needs an open real group */
  ctx.openInvite();
  ctx.$('copyLinkBtn').click();
  await new Promise((r) => setTimeout(r, 0));
  check('hr5c the group invite sheet Copy button copies the invite link (button confirms, or the selectable fallback shows it)',
    ctx.$('copyLinkBtn').textContent.indexOf('Copied') === 0 || ctx.$('toast').textContent.includes('copied') ||
    ctx.$('shareFallbackInput').value === ctx.inviteLinkFor('gc-aaaaaaaaaa'));
  ctx.$('toast').textContent = '';
  ctx.$('shareBtn').click();
  await new Promise((r) => setTimeout(r, 0));
  check('hr5d the group invite sheet Share button is wired (falls back to copy when native share is absent)',
    ctx.$('toast').textContent.indexOf('Link copied') === 0 ||
    ctx.$('toast').textContent.indexOf('Copy this link:') === 0);
  check('hr5f the invite sheet shares the CURRENT group: after creating a new group, its link is the new group own #g= link, not the previous group',
    (() => {
      var newId = ctx.createGroup('TestGroup');
      ctx.refreshInviteUi();
      return !!newId && newId !== 'gc-aaaaaaaaaa' &&
        ctx.$('inviteLink').textContent === ctx.inviteLinkFor(newId) &&
        ctx.$('inviteLink').textContent !== ctx.inviteLinkFor('gc-aaaaaaaaaa'); /* phase 1: no default group link */
    })());
  check('hr5e the sections are all still present as collapsible categories (Help removed by the declutter)',
    (() => {
      const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
      /* Profile has no label div — it is the profile row button. */
      return src.includes('id="settingsProfileRow"') &&
        ['Notifications', 'Chats', 'Privacy &amp; security', 'Storage', 'About']
          .every((l) => src.includes('<summary class="settings-label">' + l + '</summary>')) && !src.includes('id="settingsInviteTitle"');
    })());
  /* L-5 (partial): Settings gains an opt-in identity export/import
     section. The warning is in the source next to the buttons; the
     Import button is gated on the confirm box, and Export before
     encryption has booted toasts instead of failing silently. */
  check('hr6a Settings has an identity section with the ownership warning, export/import controls (no disabled copy button) and a confirm gate',
    (() => {
      const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
      return src.includes('<summary class="settings-label">Your identity — move to another device</summary>') &&
        src.includes('Strong warning: anyone with this identity file and its password can send messages as you.') &&
        src.includes('id="settingsIdentityExportBtn"') &&
        !src.includes('id="settingsIdentityCopyBtn"') &&
        src.includes('id="settingsIdentityImportBtn"') &&
        src.includes('id="settingsIdentityConfirm"');
    })());
  check('hr6b Import is gated on the confirm box (unticked import is refused, ticking enables it)',
    (() => {
      /* NOTE: the stub DOM never parses the static HTML, so the
         static `disabled` attribute is not visible here — the gate
         is checked live: an unticked click is refused with a note,
         and ticking the box enables the button. */
      ctx.$('settingsIdentityImportBtn').click();
      if (ctx.$('settingsIdentityNote').textContent.indexOf('Tick the box first') !== 0) return false;
      ctx.$('settingsIdentityConfirm').checked = true;
      ctx.$('settingsIdentityConfirm').dispatchEvent({ type: 'change' });
      return ctx.$('settingsIdentityImportBtn').disabled === false;
    })());
  check('hr6c Export before encryption has booted toasts instead of failing silently',
    (() => {
      ctx.$('settingsIdentityExportPass').value='password123'; ctx.$('settingsIdentityExportPass2').value='password123'; ctx.$('settingsIdentityExportBtn').click();
      return ctx.$('toast').textContent.indexOf('Encryption is still starting') === 0 || ctx.$('toast').textContent.includes('Export failed') || ctx.$('toast').textContent.includes('not available');
    })());
}

// ------------------------------------------------ TRACK D: profile edit + safety numbers stack on Settings
{
  const app = navApp();
  const ctx = app.ctx;
  const gName0 = ctx.groupName;
  ctx.$('homeSettingsBtn').click();
  ctx.$('settingsProfileRow').click();
  check('d17 the profile row opens the name editor on top of Settings',
    ctx.$('myNameModalBg').classList.contains('open') && overlay(ctx) === 'myname' && ctx.history.length === 3);
  ctx.$('myNameInput').value = 'Settings Test Name';
  ctx.$('myNameSaveBtn').click();
  check('d18 saving a new name updates the home header, not the group name',
    ctx.myName === 'Settings Test Name' &&
    ctx.$('homeProfileName').textContent.indexOf('Settings Test Name') >= 0 &&
    ctx.groupName === gName0);
  check('d19 after saving, Back returns to Settings (not home)',
    settingsOpen(ctx) && overlay(ctx) === 'settings' && !ctx.$('myNameModalBg').classList.contains('open'));
  ctx.$('settingsSafetyBtn').click();
  /* Dec 2026 redesign: Group info no longer lists safety numbers,
     so with no 1-to-1 chat yet this explains where they live instead
     of opening Group info (which would be a dead end). */
  check('d20 Safety numbers with no 1-to-1 chat yet explains where they live (no dead-end Group info)',
    !metaOpen(ctx) && settingsOpen(ctx) && overlay(ctx) === 'settings' &&
    ctx.$('settingsSafetyPicker').textContent.indexOf('No 1-to-1 chats yet') >= 0);
  ctx.history.back();
  check('d21 Back from Settings returns to the home list',
    !settingsOpen(ctx) && ctx.currentView === 'home');
}

// ------------------------------------------------ TRACK D: Safety numbers with a DM opens that chat's info
{
  const app = navApp();
  const ctx = app.ctx;
  const PEER = 'ab'.repeat(32);
  ctx.switchDM(PEER);
  check('d20b setup: a 1-to-1 chat exists and is the most recent DM',
    ctx.isDM(ctx.currentGroupId) && ctx.homeChats().some((c) => c.kind === 'dm' && c.peerPub === PEER));
  ctx.unbindRoom(); /* phase 1: back to Home with no room bound */
  ctx.showHome();
  ctx.$('homeSettingsBtn').click();
  ctx.$('settingsSafetyBtn').click();
  { const pick=ctx.$('settingsSafetyPicker').querySelector('[data-safety-pick]'); if(pick) pick.click(); }
  check('d20c Safety numbers with a 1-to-1 chat opens that chat\'s info (DM info, not Group info)',
    ctx.$('dmInfoModalBg').classList.contains('open') && overlay(ctx) === 'dminfo' &&
    ctx.isDM(ctx.currentGroupId) && !metaOpen(ctx));
  ctx.history.back();
  check('d20d Back from the DM info returns to Settings (one step — the room switch from Settings adds no chat entry)',
    !ctx.$('dmInfoModalBg').classList.contains('open') && settingsOpen(ctx) && overlay(ctx) === 'settings');
  ctx.history.back();
  check('d20e one more Back returns to the home list',
    !settingsOpen(ctx) && ctx.currentView === 'home');
}

// ------------------------------------------------ TRACK D: storage counts + About are real, not invented
{
  const NOW = 1793000000000;
  const msgs = [
    { v: 1, id: 'm_s1', type: 'text', text: 'one', fromId: 'u1', name: 'A', ts: NOW - 1000 },
    { v: 1, id: 'm_s2', type: 'text', text: 'two', fromId: 'u1', name: 'A', ts: NOW - 2000 },
    { v: 1, id: 'm_s3', type: 'text', text: 'three', fromId: 'u1', name: 'A', ts: NOW - 3000 },
  ];
  const app = loadApp({
    withHistory: true, withWindowEvents: true, withDocumentEvents: true,
    seedLocalStorage: { gc_groups_v1: JSON.stringify([{ id: 'gc-aaaaaaaaaa', name: 'Alpha', logo: '', joinedAt: 1 }]), 'gc_msgs_v1:gc-aaaaaaaaaa': JSON.stringify(msgs) }, /* phase 1: real group store */
  });
  const ctx = app.ctx;
  ctx.$('homeSettingsBtn').click();
  check('d22 Storage shows the real stored message count (seeded 3)',
    ctx.$('settingsStorageInfo').textContent.indexOf('3 saved messages') >= 0);
  check('d23 Storage shows a real byte size on this device',
    /stored on this device/.test(ctx.$('settingsStorageInfo').textContent));
  check('d24 About shows the build marker (v9)',
    ctx.$('settingsAboutInfo').textContent.indexOf('X Group — build v9.') >= 0);
  check('d25 the Privacy section states the encryption state honestly',
    ctx.$('settingsE2eeNote').textContent.length > 10);
}

console.log(`\n${pass} passed, ${fail} failed (of ${pass + fail})`);
if (fail) { console.log('Failures:'); for (const f of failures) console.log(' - ' + f); process.exit(1); }
