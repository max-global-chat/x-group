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
var CACHE = 'x-group-v12';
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
        var payload = {
          title: String(fd.get('title') || ''),
          text: String(fd.get('text') || ''),
          url: String(fd.get('url') || ''),
          fileName: '', fileType: ''
        };
        var cache = await caches.open(SHARE_CACHE);
        var file = fd.get('file');
        if (file && typeof file === 'object' && file.size > 0) {
          payload.fileName = String(file.name || 'shared-file');
          payload.fileType = String(file.type || '');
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
  if (url.origin !== self.location.origin) return;     /* cross-origin (Nostr/MQTT/Blossom): network-only, never cached */
  if (e.request.mode === 'navigate') {
    /* HTML shell: network-first, cached copy only as a fallback. */
    e.respondWith(
      fetch(e.request).then(function (r) {
        if (r && r.ok) {
          var copy = r.clone();
          caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        }
        return r;
      }).catch(function () {
        /* P-3: offline fallback — the cached shell when this is a
           repeat visit; a small built-in offline page when even the
           shell was never cached (e.g. a first visit that never
           completed), so an offline open never shows a bare browser
           error. */
        return caches.match('/index.html').then(function (hit) {
          if (hit) return hit;
          return new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html' } });
        });
      })
    );
    return;
  }
  /* Versioned same-origin static assets (icons, manifest, flags, wasm): cache-first. */
  e.respondWith(
    caches.match(e.request).then(function (hit) {
      if (hit) return hit;
      return fetch(e.request).then(function (r) {
        if (r && r.ok) {
          var copy = r.clone();
          caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        }
        return r;
      });
    })
  );
});

/* Web Push (see the Notifications section in index.html): a push
   event carries a payload the push service already decrypted for
   this device (the sender encrypted it to this subscription's
   p256dh key). Only a payload that validates for a room this device
   belongs to (g is one of the room ids the page posted — see the
   gc-rooms message below — string from/preview) shows a
   notification; anything else — data-less, foreign room, malformed
   — is ignored silently: no notification, no error. A first-contact
   DM is the one exception to the room list (3 Dec 2026): the page
   also posts this device's Nostr pubkey, and a push whose g is a DM
   room id containing this device's key is accepted even before the
   DM is in the list — the room id is derived from the two sorted
   pubkeys, so the worker can check it without knowing the peer
   (see isMyDmRoom). A forged push still needs the recipient's
   endpoint and the shared VAPID key, exactly as for a known room,
   and the worker only ever shows text. The tag collapses repeats
   so a flood shows the latest with a count, same as the in-page
   notifications. When the worker has never been told the room list
   (a fresh worker, or an older page that never posts), no group
   push is accepted — there is no default group any more (the
   former default room was removed 12 Dec 2026, and its legacy
   fallback went with it); only a first-contact DM addressed to
   this device's key still shows. The page posts its room list on
   boot, so a real group's pushes work from then on. */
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
var pushMutedRooms = [];     /* Stream 3: room ids muted on this device — pushes for them are dropped, unless a keyword alert breaks through */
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
function pushAlertWord(preview){
  if(!preview || preview==='Hidden by group filter') return '';
  for(var i=0;i<pushAlerts.words.length;i++){
    var w=String(pushAlerts.words[i]).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    if(w && new RegExp('(^|[^A-Za-z0-9_])'+w+'(?=$|[^A-Za-z0-9_])','i').test(preview)) return pushAlerts.words[i];
  }
  return '';
}
function pushMention(preview){
  if(!preview || preview.indexOf('@')<0) return false;
  var names=[]; if(pushAlerts.name) names.push(pushAlerts.name); names.push('all');
  for(var i=0;i<names.length;i++){
    var n=String(names[i]).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    if(new RegExp('(^|[^\\w@])@'+n+'(?![\\w-])','i').test(preview)) return true;
  }
  return false;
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
var pushGenericCount = 0;
self.addEventListener('push', function (e) {
  var data = null;
  try { if (e.data) data = e.data.json(); } catch (err) { data = null; }
  if (!data || typeof data.from !== 'string' || typeof data.preview !== 'string') return;
  /* The room gate is async (the list may need restoring from the
     cache first), so the whole decision — gate, then visible-client
     check, then notification — is one promise chain. */
  var show = pushRoomsEnsure().then(function (rooms) {
    /* Room-list gate, with the first-contact DM exception (see
       isMyDmRoom): a DM addressed to me is accepted even before
       the DM is in the list. With no room list known there is no
       default group to fall back to — group pushes are dropped
       until the page posts its rooms; a first-contact DM still
       shows. */
    if (rooms && rooms.length) { if (rooms.indexOf(data.g) < 0 && !isMyDmRoom(data.g)) return; }
    else if (!isMyDmRoom(data.g)) return;
    /* Smart alerts: judge the push preview on this device. A keyword
       alert breaks a mute; quiet hours silence everything except
       keyword alerts and mentions (unless that exception is off).
       The preview is truncated and an encrypted server preview may
       carry no text, so a word beyond the preview cannot match
       closed-app — the in-app rules always see the full message. */
    if (typeof data.fromId === 'string' && data.fromId && pushAlerts.blockedIds.indexOf(data.fromId) >= 0) return;
    var keyword = pushAlertWord(data.preview);
    var mention = pushMention(data.preview);
    if (pushAlerts.blockedNames.indexOf(data.from) >= 0) { keyword = ''; mention = false; }
    if (pushMutedRooms.indexOf(data.g) >= 0 && !keyword) return;
    if (pushQuietActive() && !(pushAlerts.quietExceptions && (keyword || mention))) return;
    /* If the user is looking at the chat in an open tab, the page
       shows the message itself — the worker must not also pop a
       notification (and must not double-count the badge). If every
       open tab is hidden, the push still shows: the page may not
       have received the message over MQTT/Nostr yet. */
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
      var title = (typeof data.t === 'string' && data.t) ? data.t : 'X Group';
      if (keyword) {
        return self.registration.showNotification(title, {
          body: 'Keyword alert: ' + data.from + ': ' + data.preview, tag: 'gc-keyword-alert',
          icon: '/icons/icon-192.png', badge: '/icons/favicon-32.png'
        });
      }
      pushGenericCount++;
      var body = pushGenericCount > 1
        ? (pushGenericCount + ' new messages · ' + data.from + ': ' + data.preview)
        : (data.from + ': ' + data.preview);
      return self.registration.showNotification(title, {
        body: body, tag: 'gc-group',
        icon: '/icons/icon-192.png', badge: '/icons/favicon-32.png'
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
  if (e && e.data && e.data.type === 'gc-badge-reset'){ pushCount = 0; pushGenericCount = 0; setSwBadge(0); }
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

/* Tapping a notification focuses the app if it is open, or opens
   it if it is not — same behaviour for Layer 1 (in-page) and
   Layer 2 (push) notifications, since both use the same tag. */
self.addEventListener('notificationclick', function (e) {
  if (e.notification && e.notification.close) e.notification.close();
  pushCount = 0; pushGenericCount = 0;
  setSwBadge(0);   /* opening the chat from a notification clears the icon badge too */
  var open = self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].url && list[i].url.indexOf(self.location.origin) === 0) {
        if (list[i].focus) return list[i].focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow('/');
  });
  if (e.waitUntil) e.waitUntil(open);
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
