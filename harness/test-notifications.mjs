// Notifications harness tests — Layer 1 local notifications, Layer 2
// Web Push (ONE subscription under the single server VAPID key for
// all rooms + generic payload + exact-chat tap), and Share location.
//
// Run: node test-notifications.mjs   (exit 0 = all checks pass)
import { loadApp } from './harness.mjs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0; const failures = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS: ' + name); }
  else { fail++; failures.push(name); console.log('FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}
const b64url = (u8) => Buffer.from(u8).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlDec = (s) => new Uint8Array(Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64'));

// --- fakes ---------------------------------------------------------------
class FakeNotification {
  constructor(title, opts) { FakeNotification.instances.push({ title, opts }); }
  static requestPermission() {
    FakeNotification.requested = (FakeNotification.requested || 0) + 1;
    FakeNotification.permission = FakeNotification._next || 'granted';
    return Promise.resolve(FakeNotification.permission);
  }
}
FakeNotification.instances = [];
FakeNotification.permission = 'granted';
FakeNotification._next = 'granted';

function fakeSub(endpoint, p256dh, auth, keyBytes) {
  return {
    endpoint,
    options: { applicationServerKey: keyBytes || null },
    keys: { p256dh: p256dh || 'BP_test_p256dh', auth: auth || 'test_auth' },
    unsubscribed: false,
    async unsubscribe() { this.unsubscribed = true; return true; },
    toJSON() { return { endpoint: this.endpoint, keys: this.keys }; },
  };
}

function makeApp(opts = {}) {
  /* First-chat setup (9 Dec 2026): a fresh member has no name and
     cannot send until they pick one — seed one so every test member
     is an "existing member". The setup sheet itself is covered by
     test-login. */
  const seeds = { ...(opts.seedLS || {}) };
  if (!seeds.gc_display_name) seeds.gc_display_name = 'NotifUser';
  const app = loadApp({ withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: seeds });
  const ctx = app.ctx;
  ctx.crypto.subtle = webcrypto.subtle;   // the harness fake has digest only; push crypto needs the real one
  ctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); ctx.switchGroup('gc-aaaaaaaaaa'); /* phase 1: open a real group */
  ctx.groupName = 'Alpha';
  FakeNotification.instances = [];
  FakeNotification.requested = 0;
  FakeNotification.permission = opts.permission || 'granted';
  FakeNotification._next = opts.requestResult || 'granted';
  ctx.Notification = FakeNotification;
  const swShown = [];
  const reg = {
    showNotification: (t, o) => { swShown.push({ title: t, opts: o }); return Promise.resolve(); },
    getNotifications: async () => [],
    pushManager: {
      _sub: opts.existingSub || null,
      subscribeOpts: null,
      subscribeCalls: 0,
      getSubscription: async function () { return this._sub; },
      subscribe: async function (subOpts) {
        this.subscribeOpts = subOpts; this.subscribeCalls++;
        this._sub = opts.newSub || fakeSub('https://fcm.googleapis.com/fcm/send/ep-new');
        this._sub.options.applicationServerKey = subOpts.applicationServerKey;
        return this._sub;
      },
    },
  };
  const badgeCalls = [];
  ctx.navigator.setAppBadge = (n) => { badgeCalls.push({ type: 'set', n }); };
  ctx.navigator.clearAppBadge = () => { badgeCalls.push({ type: 'clear' }); };
  const swMessages = [];
  ctx.navigator.serviceWorker = {
    ready: Promise.resolve(reg),
    register: () => Promise.resolve(reg),
    controller: { postMessage: (m) => { swMessages.push(m); } },
  };
  const published = [];
  ctx.publish = (topic, obj, pubOpts) => { published.push({ topic, obj, opts: pubOpts || null }); return true; };
  ctx.nostrPublish = (chan, obj) => { published.push({ chan, obj }); return Promise.resolve(true); };
  const rawPublishes = [];
  ctx.client = null;   /* tests that need the raw MQTT client (retained clears) set this to a fake */
  const fetchCalls = [];
  let fetchStatus = opts.fetchStatus || 201;
  ctx.serverApiBase = 'https://api.example/api';
  ctx.fetch = async (url, o) => {
    fetchCalls.push({ url: String(url), opts: o });
    const ok = fetchStatus >= 200 && fetchStatus < 300;
    return { status: fetchStatus, ok, json: async () => (String(url).endsWith('/vapid') ? { ok: true, vapidPublicKey: opts.serverVapidPub || null } : { ok: true }) };
  };
  let geoMode = opts.geoMode || 'ok';
  ctx.navigator.geolocation = {
    getCurrentPosition: (ok, err) => {
      if (geoMode === 'ok') ok({ coords: { latitude: 1.234567, longitude: 2.345678, accuracy: 12 } });
      else if (geoMode === 'denied') err({ code: 1, message: 'denied' });
      else err({ code: 2, message: 'unavailable' });
    },
  };
  return {
    app, ctx, swShown, reg, published, fetchCalls, badgeCalls, swMessages, rawPublishes,
    setFetchStatus: (s) => { fetchStatus = s; },
    setGeoMode: (m) => { geoMode = m; },
  };
}
function otherMsg(ctx, over = {}) {
  return Object.assign({ id: 'm_' + Math.random().toString(36).slice(2), type: 'text', text: 'hello', fromId: 'other1', name: 'Alice', ts: ctx.Date.now() }, over);
}
async function addOther(t, over) {
  t.ctx.addMessage(otherMsg(t.ctx, over));
  await t.app.flush();
}

// --- Layer 1: local notifications ---------------------------------------
{
  const t = makeApp();
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n1a-own', fromId: t.ctx.myId, name: t.ctx.myName });
  check('n1a No notification for my own message', t.swShown.length === 0);
}
{
  const t = makeApp();
  t.app.doc.hidden = false;
  t.ctx.currentView = 'chat'; t.app.doc.hasFocus = () => true;
  await addOther(t, { id: 'n1b-vis' });
  check('n1b No notification while focused on and viewing the chat (H3)', t.swShown.length === 0);
  t.ctx.currentView = 'home';
  await addOther(t, { id: 'n1b-home', text: 'while on home' });
  check('n1b2 Visible on Home still notifies (H3: not viewing the room)', t.swShown.length === 1);
  t.ctx.currentView = 'chat'; t.app.doc.hasFocus = () => false;
  await addOther(t, { id: 'n1b-unfocused', text: 'unfocused' });
  check('n1b3 Visible but unfocused still notifies (H3)', t.swShown.length === 2);
}
{
  const t = makeApp();
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n1c-text', text: 'hello there' });
  check('n1c Notification shown while hidden, group name as title', t.swShown.length === 1 && t.swShown[0].title === 'Alpha');
  check('n1d Notification body is sender + text', t.swShown[0].opts.body === 'Alice: hello there');
  check('n1e Notification uses the per-room tag + exact-chat url (collapses with push)', t.swShown[0].opts.tag === 'gc-gc-aaaaaaaaaa' && t.swShown[0].opts.data.url === '/#g=gc-aaaaaaaaaa');
}
{
  const t = makeApp();
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n1f-stale', ts: t.ctx.Date.now() - 130000 });
  check('n1f Stale / backfilled message never notifies', t.swShown.length === 0);
}
{
  const t = makeApp();
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n1g-photo', type: 'image', text: '' });
  await addOther(t, { id: 'n1g-video', type: 'video', text: '' });
  await addOther(t, { id: 'n1g-voice', type: 'audio', text: '' });
  await addOther(t, { id: 'n1g-file', type: 'file', fileName: 'report.pdf', text: '' });
  await addOther(t, { id: 'n1g-poll', type: 'poll', question: 'Lunch?', options: ['a', 'b'] });
  await addOther(t, { id: 'n1g-sticker', type: 'sticker', stickerId: 'rocket' });
  await addOther(t, { id: 'n1g-loc', type: 'location', lat: 1.1, lng: 2.2 });
  const bodies = t.swShown.map((s) => s.opts.body);
  check('n1g Previews: Photo / Video / Voice note / File / Poll / Sticker / Location',
    bodies[0] === 'Alice: Photo' && bodies[1] === '2 new messages · Alice: Video' && bodies[2] === '3 new messages · Alice: Voice note' &&
    bodies[3] === '4 new messages · Alice: File: report.pdf' && bodies[4] === '5 new messages · Alice: Poll: Lunch?' &&
    bodies[5] === '6 new messages · Alice: Sticker' && bodies[6] === '7 new messages · Alice: Location', JSON.stringify(bodies));
}
{
  const t = makeApp();
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n1h-undec', _undecryptable: true, text: 'secret text' });
  check('n1h Undecryptable message never leaks its preview', t.swShown.length === 1 && t.swShown[0].opts.body === 'Alice: New message');
}
{
  const t = makeApp();
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n1i-long', text: 'x'.repeat(150) });
  check('n1i Long text is truncated in the preview', t.swShown.length === 1 && t.swShown[0].opts.body === 'Alice: ' + 'x'.repeat(120));
}
{
  const t = makeApp();
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n1j-1', text: 'first' });
  await addOther(t, { id: 'n1j-2', text: 'second' });
  check('n1j Flood collapses: second body carries the count', t.swShown.length === 2 && t.swShown[1].opts.body === '2 new messages · Alice: second');
}
{
  const t = makeApp();
  t.app.doc.hidden = true;
  t.ctx.Notif.setEnabled(false);
  await addOther(t, { id: 'n1k-off' });
  check('n1k Toggle off suppresses notifications', t.swShown.length === 0);
  check('n1k2 Toggle persists per device', JSON.parse(t.app.ls('gc_notif_v1')).enabled === false);
}
{
  const t = makeApp({ permission: 'denied' });
  t.ctx.Notif.maybeShowPrompt();
  check('n1l Denied permission never re-prompts', !t.ctx.$('notifPrompt').classList.contains('show') && (FakeNotification.requested || 0) === 0);
  check('n1l2 Denied permission disables notifications', t.ctx.Notif.enabled() === false);
}
{
  const t = makeApp({ permission: 'default' });
  t.ctx.$('notifLaterBtn').click();
  check('n1m "Not now" records the dismissal', JSON.parse(t.app.ls('gc_notif_v1')).dismissedAt > 0);
  t.ctx.Notif.maybeShowPrompt();
  check('n1m2 Prompt stays quiet the rest of the day', !t.ctx.$('notifPrompt').classList.contains('show'));
  t.ctx.notifPrefs.dismissedAt = t.ctx.Date.now() - 25 * 3600 * 1000;
  t.ctx.Notif.maybeShowPrompt();
  check('n1m3 Prompt may ask again after a day', t.ctx.$('notifPrompt').classList.contains('show'));
}
{
  const t = makeApp({ permission: 'default' });
  t.ctx.$('notifAllowBtn').click();
  await t.app.flush();
  check('n1n "Allow" asks the browser once', (FakeNotification.requested || 0) === 1);
  check('n1n2 Granted permission enables notifications', FakeNotification.permission === 'granted' && t.ctx.Notif.enabled() === true);
}
{
  const t = makeApp();
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n1o-1', text: 'first' });
  await addOther(t, { id: 'n1o-2', text: 'second' });
  t.app.doc.hidden = false;
  t.ctx.currentView = 'chat'; t.app.doc.hasFocus = () => true;
  t.app.doc.dispatch('visibilitychange');
  t.app.doc.hidden = true;   /* hidden again: the next message notifies, with the count reset */
  await addOther(t, { id: 'n1o-3', text: 'third' });
  check('n1o Coming back resets the count', t.swShown.length === 3 && t.swShown[2].opts.body === 'Alice: third');
}

// --- Layer 2: Web Push (single server VAPID, all rooms) -------------------
async function makeVapid() {
  const kp = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pubRaw = new Uint8Array(await webcrypto.subtle.exportKey('raw', kp.publicKey));
  const privJwk = await webcrypto.subtle.exportKey('jwk', kp.privateKey);
  return { kp, pub: b64url(pubRaw), priv: JSON.stringify(privJwk), pubRaw };
}
const pushPosts = (t) => t.fetchCalls.filter((c) => c.url.endsWith('/push/subscribe'));
{
  /* One subscription under the SERVER key, registered for every
     unmuted room (group + second group + DM), pubkey for
     first-contact DMs, nothing published to any room. */
  const srv = await makeVapid();
  const t = makeApp({ serverVapidPub: srv.pub });
  t.ctx.ensureGroup('gc-bbbbbbbbbb', 'Beta');
  const peer = 'a'.repeat(64); t.ctx.ensureDM(peer);
  const dmId = t.ctx.dmRoomId(t.ctx.myNostrPub(), peer);
  t.ctx.setRoomMuted('gc-bbbbbbbbbb', true);
  await t.app.flush(); t.published.length = 0;   /* room/mute changes already triggered registration */
  const sub = await t.ctx.Push.ensureSubscription(true);
  const posts = pushPosts(t);
  const body = posts.length ? JSON.parse(posts[posts.length - 1].opts.body) : {};
  check('n2a Subscribes once under the server VAPID key', !!sub && t.reg.pushManager.subscribeCalls === 1 &&
    b64url(new Uint8Array(t.reg.pushManager.subscribeOpts.applicationServerKey)) === srv.pub);
  check('n2b Registers all unmuted rooms + pubkey + quiet + signed proof with the server (muted excluded)',
    posts.length >= 1 && body.v === 3 && body.rooms.includes('gc-aaaaaaaaaa') && body.rooms.includes(dmId) &&
    !body.rooms.includes('gc-bbbbbbbbbb') && body.muted.includes('gc-bbbbbbbbbb') && body.pub === t.ctx.myNostrPub() &&
    body.quiet && typeof body.quiet.offsetMin === 'number' &&
    body.proof && body.proof.tags.some((x) => x[0] === 'c' && x[1] === 'pushsub') &&
    JSON.parse(body.proof.content).type === 'push-subscribe' &&
    /^[0-9a-f]{64}$/.test(JSON.parse(body.proof.content).endpointHash) &&
    /^[0-9a-f]{64}$/.test(JSON.parse(body.proof.content).interestHash), JSON.stringify(body));
  check('n2c Nothing is published to the room (no pushsub channel)', !t.published.some((x) => String(x.topic || '').includes('pushsub') || x.chan === 'pushsub'));
  check('n2d Registration marker is v3 with the room count', (() => { const m = JSON.parse(t.app.ls('gc_server_sub_v1')); return m.v === 3 && m.rooms === body.rooms.length; })());
  /* H5: concurrent ensures share one round; force ALWAYS
     re-POSTs; a non-force repeat is deduped. */
  await t.ctx.Push.ensureSubscription(false); await t.app.flush();   /* settle any in-flight registration */
  const postsBefore = pushPosts(t).length;
  await Promise.all([t.ctx.Push.ensureSubscription(true), t.ctx.Push.ensureSubscription(true)]);
  const afterForce = pushPosts(t).length;
  await t.ctx.Push.ensureSubscription(false);
  check('n2e Force re-registers (concurrent share one POST), non-force deduped, one subscribe',
    t.reg.pushManager.subscribeCalls === 1 && afterForce === postsBefore + 1 && pushPosts(t).length === afterForce);
  /* Interest change (unmute) re-registers the same subscription. */
  t.ctx.setRoomMuted('gc-bbbbbbbbbb', false);
  await t.app.flush();
  const posts2 = pushPosts(t);
  check('n2f Unmuting re-registers interest incl. that room, same subscription',
    posts2.length === afterForce + 1 && JSON.parse(posts2[posts2.length - 1].opts.body).rooms.includes('gc-bbbbbbbbbb') &&
    t.reg.pushManager.subscribeCalls === 1, JSON.stringify(posts2.map((c) => c.url)));
}
{
  /* Migration: a legacy per-room-key subscription is unsubscribed
     and replaced under the server key; oldEndpoint tells the
     server to delete its stale rows; legacy LS keys are deleted. */
  const srv = await makeVapid(); const legacy = await makeVapid();
  const old = fakeSub('https://fcm.googleapis.com/fcm/send/ep-legacy', 'BP_old', 'auth_old', legacy.pubRaw);
  const t = makeApp({ serverVapidPub: srv.pub, existingSub: old,
    seedLS: { 'gc_vapid_v1:gc-aaaaaaaaaa': '{"pub":"x","priv":"y"}', 'gc_pushsubs_v1:gc-aaaaaaaaaa': '{}', 'gc_pushsub_last_v1:gc-aaaaaaaaaa': '{}' } });
  await t.app.flush(); t.fetchCalls.length = 0;
  const sub = await t.ctx.Push.ensureSubscription(true);
  const body = JSON.parse(pushPosts(t)[0].opts.body);
  check('n2g Legacy subscription migrated: old unsubscribed, new under server key',
    old.unsubscribed === true && !!sub && sub !== old && t.reg.pushManager.subscribeCalls === 1);
  check('n2h Migration sends oldEndpoint for server-side dedupe', body.oldEndpoint === 'https://fcm.googleapis.com/fcm/send/ep-legacy');
  check('n2i Legacy per-room VAPID/subscription storage is deleted',
    !t.app.ls('gc_vapid_v1:gc-aaaaaaaaaa') && !t.app.ls('gc_pushsubs_v1:gc-aaaaaaaaaa') && !t.app.ls('gc_pushsub_last_v1:gc-aaaaaaaaaa'));
}
{
  /* Server key unavailable: the existing subscription is NOT
     dropped (migration only happens with the server key in hand). */
  const legacy = await makeVapid();
  const old = fakeSub('https://fcm.googleapis.com/fcm/send/ep-legacy', 'BP_old', 'auth_old', legacy.pubRaw);
  const t = makeApp({ serverVapidPub: null, existingSub: old });
  const sub = await t.ctx.Push.ensureSubscription(true);
  check('n2j No server key: old subscription kept, nothing subscribed', sub === null && old.unsubscribed === false && t.reg.pushManager.subscribeCalls === 0);
}
{
  /* No per-room key machinery remains: meta VAPID fields are
     ignored, publishMeta carries none, fan-out/ingress are no-ops,
     no pushsub topic/filter is subscribed. */
  const t = makeApp();
  const v = await makeVapid();
  const ts = t.ctx.Date.now() + 1000;
  t.ctx.applyMeta({ name: 'Alpha', logo: '', ts, vapidPub: v.pub, vapidPriv: v.priv, vapidTs: ts }, ts);
  t.ctx.lastMetaTs = ts; t.published.length = 0; t.ctx.publishMeta(true);
  const metas = t.published.filter((x) => x.topic === 'gc-aaaaaaaaaa/meta' || x.chan === 'meta');
  check('n2k Group-meta VAPID keys are ignored and never republished',
    !t.ctx.vapid.pub && metas.length >= 1 && metas.every((m) => !('vapidPub' in m.obj) && !('vapidPriv' in m.obj)));
  check('n2l ensureVapid mints nothing', (await t.ctx.Push.ensureVapid()) === false && !t.ctx.vapid.pub);
  t.fetchCalls.length = 0;
  t.ctx.Push.ingressSub({ v: 1, id: 'devB', sub: { endpoint: 'https://push.example.com/epB', keys: { p256dh: 'x', auth: 'y' } }, ts: t.ctx.Date.now() });
  const fanned = await t.ctx.Push.fanout({ type: 'text', text: 'secret preview', name: 'Alice' });
  check('n2m Peer fan-out/ingress are gone (no endpoint POST, no stored subs)',
    fanned === false && t.fetchCalls.length === 0 && Object.keys(t.ctx.pushSubs).length === 0);
  check('n2m2 No pushsub MQTT topic or Nostr filter is subscribed',
    !t.ctx.MQTT_TOPICS.some((x) => String(x).includes('pushsub')) &&
    !t.ctx.nostrFilters().some((f) => f['#c'] && f['#c'][0] === 'pushsub'));
}
{
  /* Notifications off: server rows deleted + browser unsubscribed. */
  const srv = await makeVapid();
  const t = makeApp({ serverVapidPub: srv.pub });
  await t.ctx.Push.ensureSubscription(true);
  const ep = t.reg.pushManager._sub.endpoint;
  t.fetchCalls.length = 0;
  t.ctx.Notif.setEnabled(false);
  await t.app.flush();
  const un = t.fetchCalls.filter((c) => c.url.endsWith('/push/unsubscribe'));
  check('n2m3 Turning notifications off deletes server rows and unsubscribes',
    un.length === 1 && JSON.parse(un[0].opts.body).endpoint === ep && t.reg.pushManager._sub.unsubscribed === true && !t.app.ls('gc_server_sub_v1'));
}

// --- Service worker: push + notificationclick ---------------------------
/* Minimal Response for the SW Cache API stub (the real SW has one;
   the SW code guards on it when persisting the room list). */
class FakeSWResponse {
  constructor(body) { this._body = String(body == null ? '' : body); }
  async json() { return JSON.parse(this._body); }
  async text() { return this._body; }
}
/* A2 (2 Dec 2026): the SW persists the room list in the Cache API
   so it survives a worker restart. This shared store lets two
   makeSW instances stand in for "the worker before/after a
   restart" — sw1 writes the rooms, sw2 reads them back with no
   gc-rooms message of its own. */
const sharedCacheStore = new Map();
function sharedCaches() {
  return {
    open: async (name) => {
      if (!sharedCacheStore.has(name)) sharedCacheStore.set(name, new Map());
      const store = sharedCacheStore.get(name);
      return {
        addAll: async () => {},
        put: async (req, res) => { store.set(String(req), res); },
        match: async (req) => store.get(String(req)) || null,
      };
    },
    keys: async () => [...sharedCacheStore.keys()],
    delete: async (name) => sharedCacheStore.delete(name),
  };
}
function makeSW(opts = {}) {
  const listeners = {};
  const shown = [];
  const badgeCalls = [];
  const clients = {
    _list: [],
    _opened: null,
    _focused: null,
    matchAll: async () => clients._list,
    openWindow: async (u) => { clients._opened = u; return {}; },
  };
  const self = {
    location: { origin: 'https://x-group.is-a.dev' },
    registration: { showNotification: (t, o) => { shown.push({ title: t, opts: o }); return Promise.resolve(); } },
    clients,
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
  };
  const ctxObj = { self, Response: FakeSWResponse, caches: opts.sharedCache ? sharedCaches() : { open: async () => ({ addAll: async () => {}, put: async () => {}, match: async () => null }), keys: async () => [], delete: async () => true } };
  if (!opts.noNavigator) {
    ctxObj.navigator = {
      setAppBadge: (n) => { badgeCalls.push({ type: 'set', n }); },
      clearAppBadge: () => { badgeCalls.push({ type: 'clear' }); },
    };
  }
  const ctx = vm.createContext(ctxObj);
  vm.runInContext(readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), ctx);
  return { self, listeners, shown, clients, badgeCalls };
}
/* The push handler is async now (it checks for a visible client
   first), so firing an event needs a tick before asserting. */
async function fireSW(sw, type, ev) {
  for (const fn of (sw.listeners[type] || [])) fn(ev);
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
}
{
  const sw = makeSW();
  await fireSW(sw, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'] } }); /* phase 1: page posts its own rooms */
  await fireSW(sw, 'push', { data: { json: () => ({ v: 2, g: 'gc-aaaaaaaaaa', t: 'Alpha', u: '/#g=gc-aaaaaaaaaa', from: 'Alice', preview: 'hello secret' }) }, waitUntil: () => {} });
  check('n2n SW shows a GENERIC notification (sender/preview never shown) with exact-chat data',
    sw.shown.length === 1 && sw.shown[0].title === 'Alpha' && sw.shown[0].opts.body === 'New message' &&
    sw.shown[0].opts.tag === 'gc-gc-aaaaaaaaaa' && sw.shown[0].opts.data.url === '/#g=gc-aaaaaaaaaa');
  await fireSW(sw, 'push', { data: { json: () => ({ v: 2, g: 'gc-aaaaaaaaaa', t: 'Alpha', u: '/#g=gc-aaaaaaaaaa' }) }, waitUntil: () => {} });
  check('n2n2 SW collapses repeat pushes per room with a generic count', sw.shown.length === 2 && sw.shown[1].opts.body === '2 new messages');
  await fireSW(sw, 'push', { data: null, waitUntil: () => {} });
  await fireSW(sw, 'push', { data: { json: () => ({ g: 'other-group', t: 'Alpha', from: 'Mallory', preview: 'spam' }) }, waitUntil: () => {} });
  await fireSW(sw, 'push', { data: { json: () => ({ g: 'not-a-room', from: 42 }) }, waitUntil: () => {} });
  await fireSW(sw, 'push', { data: { json: () => { throw new Error('bad json'); } }, waitUntil: () => {} });
  check('n2n3 SW never drops silently: data-less / wrong-group / malformed pushes show the generic fallback (H2)',
    sw.shown.length === 6 && sw.shown.slice(2).every((x) => x.title === 'X Group' && x.opts.body === 'New message' && x.opts.tag === 'gc-generic' && x.opts.data.url === '/'));
}

// --- A2: closed-app push for non-X rooms + DMs (2 Dec 2026) -------------
// The SW used to hardcode a single group and drop
// every other room's push — a DM or non-X group message sent while
// the app was fully closed produced no push and no badge. The page
// now posts its room list (gc-rooms), the SW gates on it, and the
// list persists across worker restarts in the Cache API.
{
  sharedCacheStore.clear();
  const DM_ROOM = 'dm-' + 'a'.repeat(24) + '-' + 'b'.repeat(24);
  const OTHER_GROUP = 'gc-abcdefghij';
  const pushFor = (g) => ({ data: { json: () => ({ v: 2, g, t: 'Chat' }) }, waitUntil: () => {} });
  const sw = makeSW({ sharedCache: true });
  await fireSW(sw, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa', OTHER_GROUP, DM_ROOM] } });
  await fireSW(sw, 'push', pushFor(OTHER_GROUP));
  check('n5a SW shows a push for a non-X group once the page posted its rooms', sw.shown.length === 1 && sw.shown[0].opts.body === 'New message' && sw.shown[0].opts.data.url === '/#g=' + OTHER_GROUP);
  await fireSW(sw, 'push', pushFor(DM_ROOM));
  check('n5a2 SW shows a push for a DM room once the page posted its rooms (own count/tag)', sw.shown.length === 2 && sw.shown[1].opts.body === 'New message' && sw.shown[1].opts.tag === 'gc-' + DM_ROOM);
  await fireSW(sw, 'push', pushFor('gc-zzzzzzzzzz'));
  check('n5b SW shows only the generic fallback for a room the device is not in (H2, no title/badge leak)',
    sw.shown.length === 3 && sw.shown[2].title === 'X Group' && sw.shown[2].opts.tag === 'gc-generic');
}
{
  /* Phase 2: the legacy sw.js fallback is gone. A fresh worker
     never told the room list accepts NO group push — not the
     former default room, not any other group. (A first-contact DM
     addressed to this device's key is still accepted; see the DM
     checks.) */
  sharedCacheStore.clear();
  const sw = makeSW({ sharedCache: true });
  await fireSW(sw, 'push', { data: { json: () => ({ g: 'max-global-chat-v1', t: 'Alpha', from: 'Alice', preview: 'hello' }) }, waitUntil: () => {} });
  check('n5c No legacy room: former default id gets only the generic fallback', sw.shown.length === 1 && sw.shown[0].opts.tag === 'gc-generic');
  await fireSW(sw, 'push', { data: { json: () => ({ g: 'gc-someother', t: 'Alpha', from: 'Bob', preview: 'nope' }) }, waitUntil: () => {} });
  check('n5c2 With no room list known, another group also gets only the generic fallback', sw.shown.length === 2 && sw.shown[1].opts.tag === 'gc-generic');
}
{
  /* Persistence across a worker restart: sw1 is told the rooms,
     sw2 is a fresh worker sharing only the Cache API — it must
     accept a DM push with NO gc-rooms message of its own. */
  sharedCacheStore.clear();
  const DM_ROOM = 'dm-' + 'a'.repeat(24) + '-' + 'b'.repeat(24);
  const sw1 = makeSW({ sharedCache: true });
  await fireSW(sw1, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa', DM_ROOM] } });
  await new Promise((r) => setImmediate(r));   /* let the async Cache API put land */
  const sw2 = makeSW({ sharedCache: true });
  await fireSW(sw2, 'push', { data: { json: () => ({ g: DM_ROOM, t: 'Chat', from: 'Alice', preview: 'hello after restart' }) }, waitUntil: () => {} });
  check('n5d A restarted worker still accepts a DM push from the persisted room list', sw2.shown.length === 1 && sw2.shown[0].opts.body === 'New message');
}
{
  /* Page side: syncPushRoomsToSW posts the current room list to the
     SW controller (wired into saveGroups/saveDMs, so creating a DM
     posts), and posts nothing when the list is unchanged. */
  const t = makeApp();
  const peer = 'a'.repeat(64);
  t.ctx.ensureDM(peer);
  const dmId = t.ctx.dmRoomId(t.ctx.myNostrPub(), peer);
  await t.app.flush();
  const posted = t.swMessages.filter((m) => m && m.type === 'gc-rooms');
  check('n5e Page posts its rooms (own group + DM) to the SW on a DM change', posted.length >= 1 && posted[posted.length - 1].rooms.includes('gc-aaaaaaaaaa') && posted[posted.length - 1].rooms.includes(dmId), JSON.stringify(t.swMessages));
  const n = t.swMessages.length;
  t.ctx.syncPushRoomsToSW();
  t.ctx.syncPushRoomsToSW();
  await t.app.flush();
  check('n5e2 No duplicate post when the room list is unchanged', t.swMessages.length === n);
}
{
  const sw = makeSW();
  const fire = (type, ev) => { for (const fn of (sw.listeners[type] || [])) fn(ev); };
  let focused = false, navigated = null;
  sw.clients._list = [{ url: 'https://x-group.is-a.dev/', focus: async () => { focused = true; },
    navigate: async (u) => { navigated = u; return sw.clients._list[0]; } }];
  fire('notificationclick', { notification: { close: () => {}, data: { g: 'gc-aaaaaaaaaa', url: '/#g=gc-aaaaaaaaaa' } }, waitUntil: () => {} });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  check('n2o Tapping focuses the open tab AND navigates it to the exact group',
    focused === true && navigated === 'https://x-group.is-a.dev/#g=gc-aaaaaaaaaa' && sw.clients._opened === null);
  sw.clients._list = [];
  const peer = 'b'.repeat(64);
  const dmRoom = 'dm-' + 'a'.repeat(24) + '-' + 'b'.repeat(24);
  fire('notificationclick', { notification: { close: () => {}, data: { g: dmRoom, url: '/#d=' + peer } }, waitUntil: () => {} });
  await new Promise((r) => setImmediate(r));
  check('n2o2 With no open tab, tapping a DM push opens that exact DM', sw.clients._opened === '/#d=' + peer);
  sw.clients._opened = null;
  fire('notificationclick', { notification: { close: () => {}, data: { g: 'gc-aaaaaaaaaa', url: 'https://evil.example/phish' } }, waitUntil: () => {} });
  await new Promise((r) => setImmediate(r));
  check('n2o3 A foreign url in notification data is never opened (falls back to the room link)',
    sw.clients._opened === '/#g=gc-aaaaaaaaaa');
}

// --- §4: migration + muted/quiet SW gates --------------------------------
{
  const sw = makeSW();
  await fireSW(sw, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa', 'gc-bbbbbbbbbb'], muted: ['gc-bbbbbbbbbb'],
    alerts: { words: ['urgent'], quietEnabled: false, quietStart: '22:00', quietEnd: '07:00', quietExceptions: true, name: 'Me', blockedIds: [], blockedNames: [] } } });
  await fireSW(sw, 'push', { data: { json: () => ({ v: 2, g: 'gc-bbbbbbbbbb', t: 'Beta', u: '/#g=gc-bbbbbbbbbb' }) }, waitUntil: () => {} });
  check('n4a SW shows only the generic fallback for a muted room race (server suppresses; H2 never silent)',
    sw.shown.length === 1 && sw.shown[0].title === 'X Group' && sw.shown[0].opts.tag === 'gc-generic');
  await fireSW(sw, 'push', { data: { json: () => ({ v: 2, g: 'gc-aaaaaaaaaa', t: 'Alpha', u: '/#g=gc-aaaaaaaaaa' }) }, waitUntil: () => {} });
  check('n4b SW still shows an unmuted room push with its title', sw.shown.length === 2 && sw.shown[1].title === 'Alpha');
}

// --- §5: App-icon badge ----------------------------------------------------
{
  const t = makeApp();
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n5a-1', text: 'first' });
  check('n5a Background message sets the badge to 1', t.badgeCalls.some((c) => c.type === 'set' && c.n === 1) && t.app.ls('gc_unread_badge') === '1', JSON.stringify(t.badgeCalls));
  await addOther(t, { id: 'n5a-2', text: 'second' });
  check('n5b Second background message raises the badge to 2', t.badgeCalls.some((c) => c.type === 'set' && c.n === 2) && t.app.ls('gc_unread_badge') === '2');
  t.app.doc.hidden = false;
  t.ctx.currentView = 'chat'; t.app.doc.hasFocus = () => true;
  t.app.doc.dispatch('visibilitychange');
  check('n5c Opening the chat clears the badge', t.badgeCalls.some((c) => c.type === 'clear') && t.app.ls('gc_unread_badge') === '0', JSON.stringify(t.badgeCalls));
  check('n5c2 Opening the chat tells the worker to reset that room (M6)', t.swMessages.some((m) => m.type === 'gc-badge-reset' && m.room === 'gc-aaaaaaaaaa'));
}
{
  const t = makeApp();
  t.app.doc.hidden = true;
  t.ctx.Notif.setEnabled(false);
  await addOther(t, { id: 'n5d-off' });
  check('n5d No badge when notifications are switched off', !t.badgeCalls.some((c) => c.type === 'set'));
}
{
  const t = makeApp({ permission: 'denied' });
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n5d-den' });
  check('n5d2 No badge when permission is denied', !t.badgeCalls.some((c) => c.type === 'set'));
}
{
  const t = makeApp();
  delete t.ctx.navigator.setAppBadge;
  delete t.ctx.navigator.clearAppBadge;
  t.app.doc.hidden = true;
  await addOther(t, { id: 'n5e-noapi' });
  check('n5e No badge API, no crash, count still tracked', t.app.ls('gc_unread_badge') === '1');
}
{
  const sw = makeSW();
  await fireSW(sw, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'] } });
  await fireSW(sw, 'push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha', from: 'Alice', preview: 'hello' }) }, waitUntil: () => {} });
  check('n5f SW push sets the badge to 1', sw.badgeCalls.some((c) => c.type === 'set' && c.n === 1), JSON.stringify(sw.badgeCalls));
  await fireSW(sw, 'push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha', from: 'Bob', preview: 'second' }) }, waitUntil: () => {} });
  check('n5f2 Second SW push raises the badge to 2', sw.badgeCalls.some((c) => c.type === 'set' && c.n === 2));
  await fireSW(sw, 'notificationclick', { notification: { close: () => {} }, waitUntil: () => {} });
  check('n5g Tapping the notification clears the badge', sw.badgeCalls.some((c) => c.type === 'clear'));
  await fireSW(sw, 'push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha', from: 'Carol', preview: 'third' }) }, waitUntil: () => {} });
  check('n5g2 After the tap, the next push badges from 1 again', sw.badgeCalls.filter((c) => c.type === 'set' && c.n === 1).length === 2);
  await fireSW(sw, 'message', { data: { type: 'gc-badge-reset' }, waitUntil: () => {} });
  check('n5h A gc-badge-reset message clears the badge', sw.badgeCalls.filter((c) => c.type === 'clear').length === 2);
}
{
  const sw = makeSW();
  await fireSW(sw, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'] } });
  sw.clients._list = [{ url: 'https://x-group.is-a.dev/#g=gc-aaaaaaaaaa', visibilityState: 'visible', focused: true, focus: async () => {} }];
  await fireSW(sw, 'push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha', from: 'Alice', preview: 'hello' }) }, waitUntil: () => {} });
  check('n5i SW suppresses only when focused on and viewing that exact room (H3)', sw.shown.length === 0 && !sw.badgeCalls.some((c) => c.type === 'set'));
  sw.clients._list = [{ url: 'https://x-group.is-a.dev/', visibilityState: 'visible', focused: true, focus: async () => {} }];
  await fireSW(sw, 'push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha' }) }, waitUntil: () => {} });
  check('n5i2 Visible on Home still shows the push (H3)', sw.shown.length === 1 && sw.shown[0].title === 'Alpha');
}
{
  const sw = makeSW({ noNavigator: true });
  await fireSW(sw, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'] } });
  await fireSW(sw, 'push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha', from: 'Alice', preview: 'hello' }) }, waitUntil: () => {} });
  check('n5j SW push works with no Badging API (banner only)', sw.shown.length === 1);
}

// --- Share location -------------------------------------------------------
{
  const t = makeApp();
  t.ctx.$('attachLocBtn').click(); t.ctx.$('ctxPermAllowBtn').click();
  const m = t.ctx.messages.find((x) => x.type === 'location');
  check('n3a Share location sends a location message with coordinates', !!m && m.lat === 1.234567 && m.lng === 2.345678);
  const { frag } = t.ctx.buildMessageWrap(m, '');
  let html = '';
  for (const ch of frag.children) html += (ch.innerHTML || '') + (ch.textContent || '');
  check('n3b Location bubble renders an OpenStreetMap link', html.includes('openstreetmap.org') && html.includes('mlat=1.234567') && html.includes('1.23457'));
  check('n3c Location is searchable by coordinates', t.ctx.searchTextOf(m).includes('1.234567') && t.ctx.searchTextOf(m).includes('2.345678'));
  const fwd = t.ctx.forwardMessage(m);
  check('n3d Location forwards as coordinates', !!fwd && fwd.type === 'location' && fwd.lat === 1.234567 && fwd.lng === 2.345678);
  check('n3e Location reply snippet', t.ctx.replySnippet(m) === 'Location');
}
{
  const t = makeApp();
  t.setGeoMode('denied');
  t.ctx.$('attachLocBtn').click(); t.ctx.$('ctxPermAllowBtn').click();
  check('n3f Denied location sends nothing', !t.ctx.messages.some((x) => x.type === 'location'));
  check('n3g Denied location shows a plain error toast', t.ctx.$('toast').textContent.includes('Could not get your location'));
}
{
  const t = makeApp();
  delete t.ctx.navigator.geolocation;
  t.ctx.$('attachLocBtn').click(); t.ctx.$('ctxPermAllowBtn').click();
  check('n3h Unavailable geolocation sends nothing, just a toast', !t.ctx.messages.some((x) => x.type === 'location') && t.ctx.$('toast').textContent.includes('not available'));
}

// --- §6: DM push (single subscription + pubkey interest) -----------------
{
  /* Registration carries the device pubkey even with no DM open,
     so the server can match a first-contact DM job to this device;
     pushUrlForRoom gives the exact DM deep link. */
  const srv = await makeVapid();
  const t = makeApp({ serverVapidPub: srv.pub });
  await t.ctx.Push.ensureSubscription(true);
  const body = JSON.parse(pushPosts(t)[0].opts.body);
  check('n6a Registration carries my Nostr pubkey for first-contact DM matching', body.pub === t.ctx.myNostrPub());
  const peer = 'b'.repeat(64); t.ctx.ensureDM(peer);
  const dmId = t.ctx.dmRoomId(t.ctx.myNostrPub(), peer);
  check('n6b pushUrlForRoom: DM opens by peer pubkey, group by id',
    t.ctx.pushUrlForRoom(dmId) === '/#d=' + peer && t.ctx.pushUrlForRoom('gc-aaaaaaaaaa') === '/#g=gc-aaaaaaaaaa' &&
    t.ctx.pushUrlForRoom('dm-' + 'a'.repeat(24) + '-' + 'c'.repeat(24)) === '');
  await t.app.flush();
  const posted = t.swMessages.filter((m) => m && m.type === 'gc-rooms');
  check('n6j Page posts its Nostr pubkey with the room list', posted.length >= 1 && posted[posted.length - 1].pub === t.ctx.myNostrPub(), JSON.stringify(t.swMessages));
}
{
  const t = makeApp();
  const peerPub = 'b'.repeat(64);
  t.ctx.ensureDM(peerPub); t.ctx.switchDM(peerPub); await t.app.flush();
  check('n6f MQTT/Nostr never subscribe to removed-group or pushsub topics while in a DM',
    !JSON.stringify(t.ctx.desiredMqttTopics()).includes('max-global-chat-v1') &&
    !JSON.stringify(t.ctx.desiredMqttTopics()).includes('pushsub') &&
    !JSON.stringify(t.ctx.nostrFilters()).includes('pushsub'));
  t.ctx.handleBackgroundEvent('max-global-chat-v1', 'pushsub', { v: 1, id: 'devR', sub: { endpoint: 'https://push.example.com/epR', keys: { p256dh: 'x', auth: 'y' } }, ts: t.ctx.Date.now() });
  check('n6f3 A background legacy pushsub is dropped, not stored anywhere',
    Object.keys(t.ctx.pushSubs).length === 0 && t.ctx.pushSubsGlobal === undefined);
}

// --- §6 (SW): the worker accepts a push for a DM addressed to me ------
{
  sharedCacheStore.clear();
  const MY_PUB = 'c'.repeat(64);
  const MY_DM = 'dm-' + 'c'.repeat(24) + '-' + 'd'.repeat(24);
  const OTHER_DM = 'dm-' + 'd'.repeat(24) + '-' + 'e'.repeat(24);
  const pushFor = (g) => ({ data: { json: () => ({ v: 2, g, t: 'Chat' }) }, waitUntil: () => {} });
  const sw = makeSW({ sharedCache: true });
  await fireSW(sw, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'], pub: MY_PUB } });
  await fireSW(sw, 'push', pushFor(MY_DM));
  check('n6g SW shows a generic push for a first-contact DM addressed to me', sw.shown.length === 1 && sw.shown[0].opts.body === 'New message');
  await fireSW(sw, 'push', pushFor(OTHER_DM));
  check('n6g2 SW gives a DM between two other people only the generic fallback', sw.shown.length === 2 && sw.shown[1].opts.tag === 'gc-generic');
  await fireSW(sw, 'push', pushFor('gc-zzzzzzzzzz'));
  check('n6g3 SW gives a group I am not in only the generic fallback', sw.shown.length === 3 && sw.shown[2].opts.tag === 'gc-generic');
}
{
  sharedCacheStore.clear();
  const MY_PUB = 'c'.repeat(64);
  const MY_DM = 'dm-' + 'c'.repeat(24) + '-' + 'd'.repeat(24);
  const sw1 = makeSW({ sharedCache: true });
  await fireSW(sw1, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'], pub: MY_PUB } });
  await new Promise((r) => setImmediate(r));   /* let the async Cache API put land */
  const sw2 = makeSW({ sharedCache: true });
  await fireSW(sw2, 'push', { data: { json: () => ({ v: 2, g: MY_DM, t: 'X Group', u: '/#d=' + 'd'.repeat(64) }) }, waitUntil: () => {} });
  check('n6h A restarted worker still accepts a first-contact DM push, exact DM url kept',
    sw2.shown.length === 1 && sw2.shown[0].opts.body === 'New message' && sw2.shown[0].opts.data.url === '/#d=' + 'd'.repeat(64));
}
{
  sharedCacheStore.clear();
  const MY_DM = 'dm-' + 'c'.repeat(24) + '-' + 'd'.repeat(24);
  const sw = makeSW({ sharedCache: true });
  await fireSW(sw, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'], pub: 'not-a-key' } });
  await fireSW(sw, 'push', { data: { json: () => ({ v: 2, g: MY_DM, t: 'Chat' }) }, waitUntil: () => {} });
  check('n6i A malformed pubkey is ignored (DM push gets only the generic fallback, no crash)', sw.shown.length === 1 && sw.shown[0].opts.tag === 'gc-generic');
}

// --- B-3: granting permission actually enables notifications ------
{
  const t = makeApp({ permission: 'default', requestResult: 'granted' });
  t.ctx.notifPrefs.enabled = false;
  t.ctx.renderNotifSection();
  let subCalls = 0;
  const origSub = t.ctx.Push.ensureSubscription;
  t.ctx.Push.ensureSubscription = function (...a) { subCalls++; return origSub.apply(this, a); };
  check('n7a the toggle shows Off while permission is still default (real state, not the stored pref)',
    t.ctx.$('notifToggleBtn').textContent === 'Off');
  t.ctx.$('notifToggleBtn').click();
  await t.app.flush();
  check('n7b granting permission via the toggle actually enables notifications and calls the subscribe path',
    t.ctx.notifPrefs.enabled === true && t.ctx.Notif.enabled() === true && subCalls >= 1);
  check('n7c the toggle now reads On (real permission state)',
    t.ctx.$('notifToggleBtn').textContent === 'On');
}
{
  const t = makeApp({ permission: 'denied' });
  const requestedBefore = FakeNotification.requested;
  t.ctx.$('notifToggleBtn').click();
  check('n7d a denied permission is never re-asked from the toggle, and the toggle stays Off',
    FakeNotification.requested === requestedBefore && t.ctx.$('notifToggleBtn').textContent === 'Off');
}
{
  const t = makeApp({ permission: 'granted' });
  t.ctx.Notif.setEnabled(false);
  check('n7e turning notifications off via setEnabled shows Off',
    t.ctx.$('notifToggleBtn').textContent === 'Off');
  t.ctx.$('notifToggleBtn').click();
  check('n7f turning them back on via the toggle re-enables (subscribe path runs)',
    t.ctx.notifPrefs.enabled === true && t.ctx.$('notifToggleBtn').textContent === 'On');
}

// --- §8: Permissions section (Settings) ---------------------------
// The app asks the browser directly for notifications and location,
// instead of leaving it to chance. Location is asked with a one-shot
// read that sends nothing — the browser only prompts when a site
// actually reads the location.
{
  const t = makeApp();
  t.ctx.renderPermSection();
  check('n8a the Permissions section has both buttons', !!t.ctx.$('permNotifBtn') && !!t.ctx.$('permLocBtn'));
  t.ctx.$('permLocBtn').click();
  check('n8b Allow location asks the browser (one-shot read, sends no message) and shows allowed', t.ctx.localStorage.getItem('gc_loc_perm') === 'granted' && String(t.ctx.$('permLocState').textContent || '').includes('allowed') && !t.ctx.messages.some((x) => x.type === 'location'));
}
{
  const t = makeApp();
  // Opening Settings renders the Permissions section (it lives in
  // Settings, not Group info — a live check found it missing from
  // Settings because it had been placed in Group info).
  t.ctx.renderSettings();
  // Audit fix round: the duplicate "Allow notifications" permission
  // button was removed — one Notifications toggle only. Its leftover
  // unguarded listener killed boot live (12 Dec); ax20 guards the
  // class. Permissions now renders the location row only.
  const markup = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  check('n8d opening Settings renders the Permissions section (location label filled; no duplicate Allow-notifications button)', String(t.ctx.$('permLocState').textContent || '').length > 0 && !!t.ctx.$('permLocBtn') && !/id="permNotifBtn"/.test(markup) && !/id="permNotifState"/.test(markup));
}
{
  const t = makeApp({ permission: 'default' });
  const requestedBefore = FakeNotification.requested;
  t.ctx.renderSettings();
  t.ctx.$('notifToggleBtn').click();
  check('n8c the single Notifications toggle asks the browser for permission', FakeNotification.requested === requestedBefore + 1);
}

console.log(`\n${pass} passed, ${fail} failed${fail ? ' — FAILURES: ' + failures.join('; ') : ''}`);
process.exit(fail ? 1 : 0);
