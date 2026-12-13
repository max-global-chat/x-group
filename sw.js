/* X Group service worker.
   What it does: precache the app SHELL (the single HTML page, manifest
   and icons) so the app opens instantly on repeat visits, even with a
   slow or absent connection. The shell is the only thing cached.
   What it NEVER caches: live chat data. Nostr relays, MQTT brokers and
   Blossom are all cross-origin and are passed through untouched, and
   non-GET requests are never intercepted. The HTML shell itself is
   network-first (never cache-first), so a new deploy reaches everyone
   on their next visit instead of serving a stale copy forever.
   Bump CACHE when the shell changes; activate() deletes every older
   cache, and skipWaiting + clients.claim() make the new worker take
   over without waiting for all tabs to close. */
var OFFLINE_HTML = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>X Group — offline</title></head><body style="font-family:sans-serif;text-align:center;padding:40px 20px;color:#111b21"><h1>X Group</h1><p>You are offline, and this device has not opened X Group before.</p><p>Reconnect and reload — your chats will be there.</p></body></html>';
var CACHE = 'x-group-v15';
var SHARE_CACHE = 'gc-share-v1';
var SHELL_CRITICAL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-512-maskable.png',
  '/icons/apple-touch-icon-180.png',
  '/icons/favicon-32.png',
  '/mqtt.min.js',
  '/nostr.bundle.js'
];
var SHELL_OPTIONAL = [
  '/flags.svg',
  '/signal_wasm.js',
  '/signal_wasm_bg.wasm'
];
var SHELL = SHELL_CRITICAL.concat(SHELL_OPTIONAL);

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      /* Resilient precache: one missing optional file must not kill
         the whole shell. Critical files are attempted individually
         too; runtime fetch fills any gap on first use. */
      return Promise.allSettled(SHELL.map(function (url) { return c.add(url); }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE && k !== PUSH_ROOMS_CACHE && k !== SHARE_CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  /* Share Target (round 4a): another app shares text/a link/a photo
     INTO X Group. The multipart POST is stashed in a cache and the
     browser is redirected to the app, which shows a chat picker —
     nothing is sent until the user picks a chat and taps Send. */
  var _u;
  try { _u = new URL(e.request.url); } catch (err) { _u = null; }
  if (e.request.method === 'POST' && _u && _u.origin === self.location.origin && _u.pathname === '/share-target') {
    e.respondWith((async function () {
      try {
        var fd = await e.request.formData();
        /* Bounded: a share payload is untrusted input from another
           app — cap every field and the file size so it cannot fill
           the cache quota (which would evict the app shell). */
        var payload = {
          title: String(fd.get('title') || '').slice(0, 200),
          text: String(fd.get('text') || '').slice(0, 4000),
          url: String(fd.get('url') || '').slice(0, 2048),
          fileName: '', fileType: ''
        };
        var cache = await caches.open(SHARE_CACHE);
        var file = fd.get('file');
        if (file && typeof file === 'object' && file.size > 0 && file.size <= 25 * 1024 * 1024) {
          payload.fileName = String(file.name || 'shared-file').slice(0, 255);
          payload.fileType = String(file.type || '').slice(0, 100);
          await cache.put('/__gc_share_file__', new Response(file));
        }
        await cache.put('/__gc_share__', new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } }));
      } catch (err) { /* a failed stash still lands in the app */ }
      return Response.redirect('/?share=1', 303);
    })());
    return;
  }
  if (e.request.method !== 'GET') return;              /* POST etc: network-only */
  var url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;     /* cross-origin (Nostr/MQTT/Blossom/API): network-only, never cached */
  /* Cache-poisoning guard (secA audit): ONLY the known app-shell
     paths are ever stored, only a plain 200 same-origin response,
     never a Range/partial answer, and query strings never create
     new cache entries. Everything else same-origin (transports.json,
     preview pages, share-target, anything added later) is
     network-only, so a crafted link cannot plant a stale/poisoned
     copy of a file the app later trusts, and a deploy is never
     masked by a cache-first copy of a non-shell file. */
  function cacheable(r) {
    return r && r.status === 200 && (r.type === 'basic' || r.type === 'default');
  }
  if (e.request.mode === 'navigate') {
    /* HTML shell: network-first, cached copy only as a fallback.
       Only the canonical shell paths are stored (a navigation to
       /?anything or /preview... must not become the offline shell). */
    var isShellPage = (url.pathname === '/' || url.pathname === '/index.html');
    e.respondWith(
      fetch(e.request).then(function (r) {
        if (isShellPage && cacheable(r)) {
          var copy = r.clone();
          caches.open(CACHE).then(function (c) { c.put('/index.html', copy); });
        }
        return r;
      }).catch(function () {
        return caches.match('/index.html').then(function (hit) {
          if (hit) return hit;
          return new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html' } });
        });
      })
    );
    return;
  }
  if (SHELL.indexOf(url.pathname) < 0 || url.search) return;  /* not shell: network-only */
  if (e.request.headers && e.request.headers.get && e.request.headers.get('range')) return;
  /* Versioned same-origin shell assets (icons, manifest, flags, wasm,
     vendored libs): cache-first, filled only from a clean 200. */
  e.respondWith(
    caches.match(url.pathname).then(function (hit) {
      if (hit) return hit;
      return fetch(e.request).then(function (r) {
        if (cacheable(r)) {
          var copy = r.clone();
          caches.open(CACHE).then(function (c) { c.put(url.pathname, copy); });
        }
        return r;
      });
    })
  );
});

/* Web Push (single server VAPID — see serverEnsurePushSub in
   index.html): one subscription per device for ALL rooms; the
   server cron sends a GENERIC payload {v:2, g:<room>, t:<title>,
   u:'/#g=<id>'|'/#d=<peer pubkey>'} — no sender name, no message
   text, ever. Any from/preview fields an old client still sends
   are ignored here, never shown. The worker gates on the room
   list the page posted (gc-rooms below), with the first-contact
   DM exception (isMyDmRoom), drops muted rooms and quiet-hours
   pushes, and stores the validated exact-chat url in the
   notification data so a tap opens that chat. Anything malformed
   or for a foreign room is ignored silently. */
/* The page posts its room list (every group + DM room this device
   belongs to) on boot and whenever rooms change. The list is kept in
   memory AND persisted in its own cache (PUSH_ROOMS_CACHE — exempt
   from the activate() cleanup above), because a service worker is
   stopped when idle: a push that wakes a freshly started worker
   must still have the list, or every DM / non-X group push would be
   dropped exactly when the app is closed — the case push exists for.
   The list is only ever a set of room ids (no names, no content).
   The same message may carry the device's Nostr pubkey (see
   isMyDmRoom): it is persisted alongside the list so a first-contact
   DM push is still recognised after a worker restart. */
var PUSH_ROOMS_CACHE = 'gc-push-rooms-v1';
var pushRooms = null;        /* null = no list known yet in this worker lifetime */
var pushRoomsReady = false;  /* the persisted list has been read at least once */
var pushRoomsLoadPromise = null;
var pushMyPub = '';          /* my Nostr pubkey (64 hex), posted by the page with the room list — see isMyDmRoom */
var pushMutedRooms = [];     /* room ids muted on this device — pushes for them are dropped */
var pushAlerts = {words:[],quietEnabled:false,quietStart:'22:00',quietEnd:'07:00',quietExceptions:true,name:'',blockedIds:[],blockedNames:[]};
function cleanPushAlerts(v){
  var out={words:[],quietEnabled:false,quietStart:'22:00',quietEnd:'07:00',quietExceptions:true,name:'',blockedIds:[],blockedNames:[]};
  if(!v || typeof v!=='object' || Array.isArray(v)) return out;
  if(Array.isArray(v.words)){
    var seen={};
    for(var i=0;i<v.words.length && out.words.length<10;i++){
      var w=String(v.words[i]==null?'':v.words[i]).trim().replace(/\s+/g,' ').slice(0,40);
      if(w.length<2 || seen[w.toLowerCase()]) continue;
      seen[w.toLowerCase()]=true; out.words.push(w);
    }
  }
  out.quietEnabled=v.quietEnabled===true;
  if(/^([01]\d|2[0-3]):[0-5]\d$/.test(v.quietStart||'')) out.quietStart=v.quietStart;
  if(/^([01]\d|2[0-3]):[0-5]\d$/.test(v.quietEnd||'')) out.quietEnd=v.quietEnd;
  out.quietExceptions=v.quietExceptions!==false;
  out.name=String(v.name||'').slice(0,30);
  if(Array.isArray(v.blockedIds)) out.blockedIds=v.blockedIds.filter(function(x){return typeof x==='string'&&x;}).slice(0,200).map(function(x){return x.slice(0,128);});
  if(Array.isArray(v.blockedNames)) out.blockedNames=v.blockedNames.filter(function(x){return typeof x==='string'&&x;}).slice(0,200).map(function(x){return x.slice(0,60);});
  return out;
}
function pushQuietActive(now){
  if(!pushAlerts.quietEnabled) return false;
  var d=now instanceof Date ? now : new Date();
  var mins=d.getHours()*60+d.getMinutes();
  function q(t){ var p=String(t||'').split(':'); return (Number(p[0])||0)*60+(Number(p[1])||0); }
  var start=q(pushAlerts.quietStart), end=q(pushAlerts.quietEnd);
  if(start===end) return false;
  return start<end ? (mins>=start&&mins<end) : (mins>=start||mins<end);
}
function pushMyPubTrunc(){
  return (typeof pushMyPub === 'string' && /^[0-9a-f]{64}$/.test(pushMyPub)) ? pushMyPub.slice(0, 24) : '';
}
/* First-contact DM (3 Dec 2026): is this push for a 1-to-1 room
   involving me? A DM room id is 'dm-' + the first 24 hex of each
   of the two sorted pubkeys (see dmRoomId in index.html), so either
   half may be mine — the worker needs only my own key to check it,
   never the peer's in advance. Anything else (a group I am not in,
   a DM between two other people, a malformed id) is not mine. */
function isMyDmRoom(g){
  var t = pushMyPubTrunc();
  if (!t) return false;
  var m = /^dm-([0-9a-f]{24})-([0-9a-f]{24})$/.exec(String(g || ''));
  return !!m && (m[1] === t || m[2] === t);
}
/* Exact-chat url for a push: only our own deep-link shapes are
   ever trusted — '/#g=<group id>' naming the payload's room, or
   '/#d=<peer pubkey>' whose truncated key is one half of the DM
   room (and, when my key is known, the other half is mine).
   Anything else falls back to the group link derived from g, or
   '/' for a DM with no usable peer key. No open redirects. */
function pushUrlFor(g, u){
  var m;
  if (typeof u === 'string') {
    m = /^\/#g=(gc-[a-z0-9]{10})$/.exec(u);
    if (m && m[1] === g) return u;
    m = /^\/#d=([0-9a-f]{64})$/.exec(u);
    if (m) {
      var dm = /^dm-([0-9a-f]{24})-([0-9a-f]{24})$/.exec(String(g || ''));
      var peer = m[1].slice(0, 24), mine = pushMyPubTrunc();
      if (dm && (dm[1] === peer || dm[2] === peer) && (!mine || dm[1] === mine || dm[2] === mine) && peer !== mine) return u;
    }
  }
  if (/^gc-[a-z0-9]{10}$/.test(String(g || ''))) return '/#g=' + g;
  return '/';
}
function pushRoomsSave(list){
  try{
    if(typeof caches==='undefined' || typeof Response==='undefined') return;
    var body=null;
    try{ body=JSON.stringify({rooms:list, pub:pushMyPub, muted:pushMutedRooms, alerts:pushAlerts, ts:Date.now()}); }catch(e){ return; }
    caches.open(PUSH_ROOMS_CACHE).then(function(c){
      try{ return c.put('/__gc_rooms__', new Response(body)); }catch(e){}
    }).catch(function(){});
  }catch(e){}
}
function pushRoomsLoad(){
  pushRoomsReady=true;
  try{
    if(typeof caches==='undefined') return Promise.resolve(null);
    return caches.open(PUSH_ROOMS_CACHE).then(function(c){
      try{ return c.match('/__gc_rooms__'); }catch(e){ return null; }
    }).then(function(r){
      if(!r || typeof r.json!=='function') return null;
      return r.json().catch(function(){ return null; });
    }).then(function(o){
      if(o && Array.isArray(o.rooms)){
        var list=[];
        for(var i=0;i<o.rooms.length && list.length<200;i++){
          var r=o.rooms[i];
          if(typeof r==='string' && r && list.indexOf(r)<0) list.push(r);
        }
        pushRooms=list;
        /* The pubkey rides in the same persisted object (see
           pushRoomsSave); a cache written by an older worker has
           no pub field, and that simply means no DM exception
           until the page posts again — the room-list gate is
           unchanged. A malformed pub is never trusted. */
        if(typeof o.pub==='string' && /^[0-9a-f]{64}$/.test(o.pub)) pushMyPub=o.pub;
        /* The muted list rides in the same persisted object (see
           pushRoomsSave); a cache written by an older worker has
           no muted field, and that simply means nothing muted
           until the page posts again. */
        if(Array.isArray(o.muted)) pushMutedRooms=o.muted.filter(function(r){ return typeof r==='string' && r; });
        if(o.alerts) pushAlerts=cleanPushAlerts(o.alerts);
        return pushRooms;
      }
      return null;
    }).catch(function(){ return null; });
  }catch(e){ return Promise.resolve(null); }
}
function pushRoomsEnsure(){
  if(pushRoomsReady) return Promise.resolve(pushRooms);
  if(pushRoomsLoadPromise) return pushRoomsLoadPromise;
  pushRoomsLoadPromise=pushRoomsLoad();
  return pushRoomsLoadPromise;
}
/* App-icon badge from the worker (closed-app pushes): the Badging
   API is available in the service-worker scope in Chrome
   (navigator.setAppBadge); Safari does not support it for web apps,
   so this is guarded and a missing API simply means no badge. The
   count is the worker's own push counter — it resets if the worker
   restarts, and opening the app clears the badge and resets the
   counter via the gc-badge-reset message from the page. The raw
   count is passed; browsers render counts above 99 as "99+". */
function setSwBadge(n){
  try{
    if (typeof navigator !== 'undefined' && typeof navigator.setAppBadge === 'function'){
      if (n > 0) navigator.setAppBadge(n);
      else if (typeof navigator.clearAppBadge === 'function') navigator.clearAppBadge();
    }
  }catch(e){}
}
var pushCount = 0;
var pushRoomCounts = {};   /* per-room collapse counts (tag is per room, so each chat's tap stays exact) */
self.addEventListener('push', function (e) {
  var data = null;
  try { if (e.data) data = e.data.json(); } catch (err) { data = null; }
  /* Generic payload only: a valid room hint is required; sender /
     preview fields are never read, let alone shown. */
  if (!data || typeof data.g !== 'string' ||
      !(/^gc-[a-z0-9]{10}$/.test(data.g) || /^dm-[0-9a-f]{24}-[0-9a-f]{24}$/.test(data.g))) return;
  var show = pushRoomsEnsure().then(function (rooms) {
    if (rooms && rooms.length) { if (rooms.indexOf(data.g) < 0 && !isMyDmRoom(data.g)) return; }
    else if (!isMyDmRoom(data.g)) return;
    if (pushMutedRooms.indexOf(data.g) >= 0) return;
    if (pushQuietActive()) return;   /* generic payload: no keyword/mention exception can be judged */
    var clientsP = Promise.resolve([]);
    try{
      if (self.clients && typeof self.clients.matchAll === 'function') clientsP = self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    }catch(err){ clientsP = Promise.resolve([]); }
    return clientsP.then(function (list) {
      list = list || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].visibilityState === 'visible') return;
      }
      pushCount++;
      setSwBadge(pushCount);
      pushRoomCounts[data.g] = (pushRoomCounts[data.g] || 0) + 1;
      var n = pushRoomCounts[data.g];
      var title = (typeof data.t === 'string' && data.t.trim())
        ? data.t.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 60) : 'X Group';
      return self.registration.showNotification(title, {
        body: n > 1 ? (n + ' new messages') : 'New message',
        tag: 'gc-' + data.g,
        icon: '/icons/icon-192.png', badge: '/icons/favicon-32.png',
        data: { url: pushUrlFor(data.g, data.u), g: data.g }
      });
    });
  }).catch(function () {});
  if (e.waitUntil) e.waitUntil(show);
});

/* The page clears the badge when the chat is opened (see Badge in
   index.html) and tells the worker to reset its push counter too,
   so a badge set by a closed-app push does not come back. The page
   also posts its room list here (see above): validated, capped at
   200 rooms, de-duplicated, kept in memory and persisted. */
self.addEventListener('message', function (e) {
  if (e && e.data && e.data.type === 'gc-badge-reset'){ pushCount = 0; pushRoomCounts = {}; setSwBadge(0); }
  else if (e && e.data && e.data.type === 'gc-rooms' && Array.isArray(e.data.rooms)){
    var list=[];
    for (var i = 0; i < e.data.rooms.length && list.length < 200; i++){
      var r = e.data.rooms[i];
      if (typeof r === 'string' && r && list.indexOf(r) < 0) list.push(r);
    }
    /* The page may post its Nostr pubkey with the room list (see
       isMyDmRoom). A missing or malformed pub never clears a
       stored one — an early boot-time post may not know the key
       yet, and the good key must survive it. */
    if (typeof e.data.pub === 'string' && /^[0-9a-f]{64}$/.test(e.data.pub)) pushMyPub = e.data.pub;
    /* Stream 3: the muted-room list rides the same message. A
       message without it (an older page) keeps the stored list —
       a mute is never cleared by a post that does not mention it. */
    if (Array.isArray(e.data.muted)) pushMutedRooms = e.data.muted.filter(function (r) { return typeof r === 'string' && r; });
    if (e.data.alerts) pushAlerts = cleanPushAlerts(e.data.alerts);
    pushRooms = list; pushRoomsReady = true;
    pushRoomsSave(list);
  }
});

/* Tapping a notification opens the EXACT chat it came from
   (data.url, validated by pushUrlFor — a group #g= or DM #d=
   deep link): focus an existing app tab and navigate it there
   (the hashchange handler opens the room), or open a new window
   at that url. A notification with no usable url opens Home. */
self.addEventListener('notificationclick', function (e) {
  if (e.notification && e.notification.close) e.notification.close();
  pushCount = 0; pushRoomCounts = {};
  setSwBadge(0);
  var d = (e.notification && e.notification.data) || {};
  var url = pushUrlFor(d.g, d.url);
  var target = self.location.origin + url;
  var open = self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    list = list || [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c && c.url && c.url.indexOf(self.location.origin) === 0) {
        var nav = (c.url === target || !c.navigate)
          ? Promise.resolve(c)
          : c.navigate(target).catch(function () { return c; });
        return nav.then(function (win) {
          var w = win || c;
          if (w && w.focus) return w.focus();
          if (c.focus) return c.focus();
        });
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
  });
  if (e.waitUntil) e.waitUntil(open);
});

/* The push service rotated/expired the subscription: re-subscribe
   under the SAME (server) applicationServerKey and tell open
   clients to re-register endpoint + room interest with the server.
   With no client open, the next app open re-registers (the marker
   endpoint will differ). */
self.addEventListener('pushsubscriptionchange', function (e) {
  var key = e && e.oldSubscription && e.oldSubscription.options
    ? e.oldSubscription.options.applicationServerKey : null;
  var work = Promise.resolve(null);
  try {
    if (key && self.registration && self.registration.pushManager) {
      work = self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
        .catch(function () { return null; });
    }
  } catch (err) { work = Promise.resolve(null); }
  var done = work.then(function () {
    if (!self.clients || typeof self.clients.matchAll !== 'function') return;
    return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      (list || []).forEach(function (c) { try { c.postMessage({ type: 'gc-push-resubscribe' }); } catch (err) {} });
    });
  }).catch(function () {});
  if (e && e.waitUntil) e.waitUntil(done);
});

/* Background Sync (round 4a): the page registers 'gc-outbox' when a
   send is queued offline. On reconnect Chromium wakes us; we nudge
   every open client to flush its outbox through the normal
   idempotent path. With no client open there is nothing to flush
   with (E2EE keys live in the page) — the next open flushes. */
self.addEventListener('sync', function (e) {
  if (e.tag !== 'gc-outbox') return;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      list.forEach(function (c) { try { c.postMessage({ type: 'gc-outbox-sync' }); } catch (err) {} });
    })
  );
});
