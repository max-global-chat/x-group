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
var OFFLINE_HTML = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>X Group — offline</title><style>body{font-family:system-ui,sans-serif;text-align:center;padding:48px 20px;color:#21152e;background:#fffbf2}img{width:112px;height:112px;border-radius:28px}button{min-height:48px;padding:12px 28px;border:0;border-radius:999px;background:#b93308;color:#fff;font-size:17px;font-weight:700}@media(prefers-color-scheme:dark){body{background:#17101f;color:#fffbf2}}</style></head><body><img src="/icons/icon-192.png" alt="X Group"><h1>X Group</h1><p>You are offline, and this device has not opened X Group before.</p><p>Reconnect and try again — your chats will be there.</p><button type="button" onclick="location.reload()">Retry</button></body></html>';
var CACHE = 'x-group-v48';
var SHARE_CACHE = 'gc-share-v1';
/* Critical precache only what first paint + boot need. Manifest,
   large icons, flags and WASM are runtime/idle-cached (below), so
   install stays small and fast on a slow phone connection. */
var SHELL_CRITICAL = [
  '/index.html',
  '/icons/icon-192.png',
  '/icons/favicon-32.png',
  '/mqtt.min.js',
  '/nostr.bundle.js'
];
var SHELL_OPTIONAL = [
  '/manifest.webmanifest',
  '/icons/icon-512.png',
  '/icons/icon-512-maskable.png',
  '/icons/apple-touch-icon-180.png',
  '/flags.svg',
  '/signal_wasm.js',
  '/signal_wasm_bg.wasm'
];
var SHELL = SHELL_CRITICAL.concat(SHELL_OPTIONAL);
var SHELL_CONTENT_TYPES = {
  '/index.html': ['text/html'],
  '/manifest.webmanifest': ['application/manifest+json','application/json'],
  '/icons/icon-192.png': ['image/png'],
  '/icons/icon-512.png': ['image/png'],
  '/icons/icon-512-maskable.png': ['image/png'],
  '/icons/apple-touch-icon-180.png': ['image/png'],
  '/icons/favicon-32.png': ['image/png'],
  '/mqtt.min.js': ['text/javascript','application/javascript'],
  '/nostr.bundle.js': ['text/javascript','application/javascript'],
  '/flags.svg': ['image/svg+xml'],
  '/signal_wasm.js': ['text/javascript','application/javascript'],
  '/signal_wasm_bg.wasm': ['application/wasm','application/octet-stream']
};
function shellContentTypeOk(url, r) {
  /* A captive-portal / error page must never be cached as a shell
     asset (HTML cached as mqtt.min.js would break every offline
     open). Only checked when the response carries headers. */
  try {
    if (!r || !r.headers || typeof r.headers.get !== 'function') return true;
    var ct = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ct) return true;
    var want = SHELL_CONTENT_TYPES[url];
    return !want || want.indexOf(ct) >= 0;
  } catch (err) { return true; }
}

/* Precache is BEST-EFFORT, per file, with a timeout: one slow or
   failing shell file must never strand the previous worker (the
   old all-or-nothing critical precache could leave a phone on a
   stale worker — with stale push behaviour — indefinitely).
   Navigation is network-first and shell assets runtime-cache on
   first use, so a file missed here heals on the next open; taking
   over promptly matters more than a complete precache. */
/* Bounded waits: a hung Cache Storage / badge / fetch promise must
   never strand install, activation, a push notification, or a
   notification tap. settleWithin resolves (null) on rejection or
   timeout; the underlying work may still finish in the background. */
function swDelay(ms) {
  return new Promise(function (resolve) {
    try { setTimeout(resolve, ms); } catch (err) { resolve(); }
  });
}
function settleWithin(p, ms) {
  return Promise.race([
    Promise.resolve(p).catch(function () { return null; }),
    swDelay(ms)
  ]);
}
function precacheOne(c, url) {
  var add;
  try {
    if (typeof fetch === 'function') {
      add = Promise.resolve(fetch(url)).then(function (r) {
        if (!r || r.status !== 200 || (r.type && r.type !== 'basic' && r.type !== 'default')) throw new Error('precache bad response');
        if (!shellContentTypeOk(url, r)) throw new Error('precache content-type mismatch');
        return c.put(url, r);
      });
    } else {
      add = Promise.resolve(c.add(url));
    }
  }
  catch (err) { return Promise.reject(err); }
  if (typeof setTimeout !== 'function') return add;
  return Promise.race([
    add,
    new Promise(function (resolve, reject) {
      setTimeout(function () { reject(new Error('precache timeout')); }, 4000);
    })
  ]);
}
self.addEventListener('install', function (e) {
  /* Precache stays best-effort AND time-bounded as a whole:
     caches.open() itself hanging must not strand this worker in
     "installing" (leaving the old worker's push behaviour live).
     skipWaiting runs whatever happened above. */
  e.waitUntil(
    settleWithin(
      caches.open(CACHE).then(function (c) {
        return Promise.allSettled(SHELL_CRITICAL.map(function (url) { return precacheOne(c, url); }));
      }),
      6000
    ).then(function () {
      try { return Promise.resolve(self.skipWaiting()).catch(function () { return null; }); }
      catch (err) { return null; }
    })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    /* Delete old caches once the new cache holds the shell page
       itself ('/' or '/index.html' — precache is best-effort now,
       so requiring every critical file could keep stale caches
       serving forever); with no shell page at all, keep the old
       caches as the offline fallback. clients.claim() runs
       either way, so open pages move to this worker at once and
       get the controllerchange re-post (rooms/badge/push). */
    settleWithin(
      caches.open(CACHE).then(function (c) {
        return Promise.all(SHELL_CRITICAL.map(function (u) { return c.match(u); }));
      }).then(function (hits) {
        /* Old caches are deleted only once EVERY critical file is
           in the new cache; a partial precache keeps the old shell
           as the offline fallback instead of stranding the phone. */
        if (hits.some(function (h) { return !h; })) return null;
        return caches.keys().then(function (keys) {
          return Promise.all(keys.filter(function (k) { return k !== CACHE && k !== PUSH_ROOMS_CACHE && k !== SHARE_CACHE; })
            .map(function (k) { return caches.delete(k); }));
        });
      }),
      5000
    ).then(function () {
      /* Navigation preload: the browser starts the shell fetch in
         parallel with worker boot. */
      try {
        if (self.registration && self.registration.navigationPreload) {
          return Promise.resolve(self.registration.navigationPreload.enable()).catch(function () { return null; });
        }
      } catch (err) {}
      return null;
    }).then(function () {
      /* Idle-cache the optional shell (flags/WASM/large icons) so
         they are there offline without slowing install. */
      try {
        return settleWithin(caches.open(CACHE).then(function (c) {
          return Promise.allSettled(SHELL_OPTIONAL.map(function (url) { return precacheOne(c, url); }));
        }), 8000);
      } catch (err) { return null; }
    }).then(function () {
      /* clients.claim() even if cleanup failed or timed out, so
         open pages move to this worker (and re-post rooms/badge/
         push state via controllerchange) without a reload. */
      try { return Promise.resolve(self.clients.claim()).catch(function () { return null; }); }
      catch (err) { return null; }
    })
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
      var shareId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      try {
        var fd = await e.request.formData();
        /* Bounded: a share payload is untrusted input from another
           app — cap every field, the file count and each file size
           so it cannot fill the cache quota (which would evict the
           app shell). Oversized files are FLAGGED, not silently
           dropped, so the app can tell the user. */
        var payload = {
          id: shareId, ts: Date.now(),
          title: String(fd.get('title') || '').slice(0, 200),
          text: String(fd.get('text') || '').slice(0, 4000),
          url: String(fd.get('url') || '').slice(0, 2048),
          files: [], tooLarge: false
        };
        var cache = await caches.open(SHARE_CACHE);
        var shared = [];
        try { shared = (typeof fd.getAll === 'function') ? fd.getAll('file') : [fd.get('file')]; } catch (err) { shared = []; }
        var kept = 0;
        for (var i = 0; i < shared.length && payload.files.length < 10; i++) {
          var file = shared[i];
          if (!file || typeof file !== 'object' || !(file.size > 0)) continue;
          var entry = {
            name: String(file.name || 'shared-file').slice(0, 255),
            type: String(file.type || '').slice(0, 100),
            size: file.size, key: '', tooLarge: file.size > 25 * 1024 * 1024
          };
          if (entry.tooLarge) payload.tooLarge = true;
          else {
            entry.key = '/__gc_share_file__/' + shareId + '/' + kept;
            await cache.put(entry.key, new Response(file));
            kept++;
          }
          payload.files.push(entry);
        }
        await cache.put('/__gc_share__/' + shareId, new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } }));
        /* Stale-share cleanup: shares older than a day (never
           picked up) and their files are removed. */
        try {
          var keys = await cache.keys();
          for (var k = 0; k < keys.length; k++) {
            var path = new URL(keys[k].url).pathname;
            var mm = /^\/__gc_share__\/([a-z0-9-]+)$/.exec(path);
            if (!mm || mm[1] === shareId) continue;
            var old = await cache.match(keys[k]);
            var meta = null;
            try { meta = old ? await old.json() : null; } catch (err2) { meta = null; }
            if (!meta || !(meta.ts > Date.now() - 86400000)) {
              await cache.delete(keys[k]);
              var prefix = '/__gc_share_file__/' + mm[1] + '/';
              for (var j = 0; j < keys.length; j++) {
                if (new URL(keys[j].url).pathname.indexOf(prefix) === 0) await cache.delete(keys[j]);
              }
            }
          }
        } catch (err3) { /* cleanup is best-effort */ }
      } catch (err) { /* a failed stash still lands in the app */ }
      return Response.redirect('/?share=' + encodeURIComponent(shareId), 303);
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
    function cachedShell() {
      return caches.match('/index.html').then(function (hit) {
        return hit || caches.match('/');
      }).catch(function () { return null; });
    }
    function shellFallback() {
      return cachedShell().then(function (hit) {
        if (hit) return hit;
        return new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html' } });
      });
    }
    /* Navigation preload response when the browser started one,
       else a plain fetch; either way bounded by the nav timeout. */
    var preloadP = null;
    try { preloadP = e.preloadResponse ? Promise.resolve(e.preloadResponse) : null; } catch (err) { preloadP = null; }
    var navFetch = Promise.race([
      preloadP ? preloadP.then(function (r) { return r || fetch(e.request); }) : fetch(e.request),
      new Promise(function (resolve, reject) {
        setTimeout(function () { reject(new Error('nav timeout')); }, 4000);
      })
    ]);
    function handleNav(r) {
      if (r && r.status >= 500) {
        return cachedShell().then(function (hit) { return hit || r; });
      }
      if (isShellPage && cacheable(r) && shellContentTypeOk('/index.html', r)) {
        var copy = r.clone();
        var putP = caches.open(CACHE).then(function (c) { return c.put('/index.html', copy); }).catch(function(){});
        if (e.waitUntil) e.waitUntil(putP);   /* H7: no floating cache write */
      }
      return r;
    }
    /* Cached-shell fast fallback: if a shell is cached and the
       network has not answered in ~800ms, open the cached shell
       at once (the network copy still refreshes the cache in the
       background). With NO cache, never show the offline page
       while the fetch is still pending — wait for it. */
    e.respondWith(
      cachedShell().then(function (hit) {
        if (!hit) return navFetch.then(handleNav).catch(function () { return shellFallback(); });
        var settled = null;
        var tracked = navFetch.then(function (r) { settled = { r: r }; return r; },
          function (err) { settled = { err: err }; throw err; });
        return Promise.race([
          tracked.then(handleNav).catch(function () { return hit; }),
          swDelay(800).then(function () {
            if (settled && settled.r) return handleNav(settled.r);
            if (e.waitUntil) e.waitUntil(tracked.then(handleNav).catch(function () { return null; }));
            return hit;
          })
        ]);
      }).catch(function () { return navFetch.then(handleNav).catch(function () { return shellFallback(); }); })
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
        if (cacheable(r) && shellContentTypeOk(url.pathname, r)) {
          var copy = r.clone();
          var putP = caches.open(CACHE).then(function (c) { return c.put(url.pathname, copy); }).catch(function(){});
          if (e.waitUntil) e.waitUntil(putP);
        }
        return r;
      });
    })
  );
});


/* Web Push (single server VAPID — see serverEnsurePushSub in
   index.html): one subscription per device for ALL rooms; the
   server sends {v:2, g:<room>, t:<chat title>, from:<sender>,
   preview:<snippet>, kind:<text|photo|...>, u:'/#g=<id>'|
   '/#d=<peer pubkey>', n:<coalesced count>} plus a Declarative
   Web Push twin {web_push:8030, notification:{...}} for browsers
   that show it when a worker cannot. The snippet is
   sender-generated, capped/sanitised server-side, carried only
   inside the per-recipient encrypted payload, and stripped
   server-side for recipients who turned previews off (this
   worker honours the same local pref as a second gate).
   View-once/disappearing/system pushes arrive generic/label-only.

   Track N (H2, hardened v47): subscriptions are userVisibleOnly,
   so EVERY push event calls showNotification — no exceptions, no
   early return. A push that shows nothing breaks that contract:
   Chrome may substitute its own generic notice, throttle, or
   revoke the subscription/permission, after which messages only
   surface when the user next opens Chrome/the app. So:
   malformed / empty / foreign-shaped = generic at once;
   muted = generic silent no badge; quiet = generic silent badged (the
   server should have suppressed these — a race must not eat the
   notification or the unread count); a client focused on and
   viewing that exact room = shown silent, no badge increment
   (the old H3 suppression showed NOTHING here — removed);
   unknown-but-valid room = preview + badge as before (stale
   room list/pubkey must not eat it). Showing is never gated on
   an unbounded async read: persisted state (mutes/quiet/preview
   prefs/counts) is raced against a short timeout, and on
   timeout a generic notification shows while badge/state catch
   up in the background under the same waitUntil. */
var PUSH_ROOMS_CACHE = 'gc-push-rooms-v1';
var pushRooms = null;        /* null = no list known yet in this worker lifetime */
var pushRoomsReady = false;  /* persisted state has been read (H7: only after the read settles) */
var pushAlertsFromPage = false;  /* a gc-rooms post this lifetime wins over persisted alerts */
var pushRoomsLoadPromise = null;
var pushMyPub = '';
var pushMutedRooms = [];
var pushApiBase = '';        /* H6: for direct re-register on subscription rotation */
var pushVapidPub = '';       /* H6: fallback applicationServerKey */
var pushRoomCounts = {};     /* M6: per-room badge counts, persisted with the room list */
var pushAlerts = {words:[],quietEnabled:false,quietStart:'22:00',quietEnd:'07:00',quietExceptions:true,name:'',blockedIds:[],blockedNames:[],blockedPubs:[],preview:true,enabled:true,lang:'en'};
var pushSeenMids = [];   /* v48: message ids already badged/shown, for dedupe */
function cleanPushAlerts(v){
  var out={words:[],quietEnabled:false,quietStart:'22:00',quietEnd:'07:00',quietExceptions:true,name:'',blockedIds:[],blockedNames:[],blockedPubs:[],preview:true,enabled:true,lang:'en'};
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
  if(Array.isArray(v.blockedPubs)) out.blockedPubs=v.blockedPubs.filter(function(x){return typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);}).slice(0,200);
  out.preview=v.preview!==false;
  out.enabled=v.enabled!==false;
  out.lang=(v.lang==='hi')?'hi':'en';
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
function pushSenderBlocked(data){
  /* Blocked sender: match the payload's sender pubkey / device id
     / display name against the lists the page stored. */
  try{
    var pub=String((data && (data.sp || data.senderPub)) || '').toLowerCase();
    if(pub && pushAlerts.blockedPubs.indexOf(pub)>=0) return true;
    var sid=String((data && (data.sd || data.senderId)) || '');
    if(sid && pushAlerts.blockedIds.indexOf(sid)>=0) return true;
    var nm=pushClean(data && data.from,60);
    if(nm && pushAlerts.blockedNames.indexOf(nm)>=0) return true;
  }catch(e){}
  return false;
}
function pushMidKey(data, g){
  var mid=(data && typeof data.mid==='string') ? data.mid.slice(0,128) : '';
  return mid ? (String(g||'')+'|'+mid) : '';
}
function pushMidSeen(data, g){
  var k=pushMidKey(data,g);
  return !!k && pushSeenMids.indexOf(k)>=0;
}
function pushMidRemember(data, g){
  var k=pushMidKey(data,g);
  if(k && pushSeenMids.indexOf(k)<0){ pushSeenMids.push(k); if(pushSeenMids.length>200) pushSeenMids=pushSeenMids.slice(-200); }
}
function pushStale(data){
  var ts=(data && typeof data.ts==='number' && isFinite(data.ts)) ? data.ts : 0;
  if(!ts) return false;
  var age=Date.now()-ts;
  return age>4*3600000 || age<-5*60000;   /* older than the 4h push TTL, or from the future */
}
function normalizePushInterest(rooms, muted){
  /* Identical normalisation client/server/SW: valid rooms only,
     deduped, capped at 100 each, muted excludes interest rooms. */
  function valid(r){ return typeof r==='string' && (/^gc-[a-z0-9]{10}$/.test(r) || /^dm-[0-9a-f]{24}-[0-9a-f]{24}$/.test(r)); }
  var outRooms=[], seen={};
  (Array.isArray(rooms)?rooms:[]).forEach(function(r){ if(valid(r) && !seen[r] && outRooms.length<100){ seen[r]=1; outRooms.push(r); } });
  var outMuted=[], seenM={};
  (Array.isArray(muted)?muted:[]).forEach(function(r){ if(valid(r) && !seen[r] && !seenM[r] && outMuted.length<100){ seenM[r]=1; outMuted.push(r); } });
  return {rooms:outRooms, muted:outMuted};
}
function pushMyPubTrunc(){
  return (typeof pushMyPub === 'string' && /^[0-9a-f]{64}$/.test(pushMyPub)) ? pushMyPub.slice(0, 24) : '';
}
function isMyDmRoom(g){
  var t = pushMyPubTrunc();
  if (!t) return false;
  var m = /^dm-([0-9a-f]{24})-([0-9a-f]{24})$/.exec(String(g || ''));
  return !!m && (m[1] === t || m[2] === t);
}
function pushUrlFor(g, u){
  var m;
  if (typeof u === 'string') {
    m = /^\/#g=(gc-[a-z0-9]{10})$/.exec(u);
    if (m && (m[1] === g || !g)) return u;
    m = /^\/#d=([0-9a-f]{64})$/.exec(u);
    if (m) {
      var dm = /^dm-([0-9a-f]{24})-([0-9a-f]{24})$/.exec(String(g || ''));
      var peer = m[1].slice(0, 24), mine = pushMyPubTrunc();
      /* Peer must be a party to the room; my half need not match
         the persisted pubkey (stale after an identity change) —
         tapping opens the DM with that peer under the current
         identity, which is exactly where the message belongs.
         With no room id at all (generic/declarative-only tap) a
         strictly-shaped DM link is still trusted, so the tap
         opens the exact chat instead of Home. */
      if (!g && peer !== mine) return u;
      if (dm && (dm[1] === peer || dm[2] === peer) && peer !== mine) return u;
    }
  }
  if (/^gc-[a-z0-9]{10}$/.test(String(g || ''))) return '/#g=' + g;
  return '/';
}
function cleanRoomCounts(v){
  var out={};
  if(!v || typeof v!=='object' || Array.isArray(v)) return out;
  var keys=Object.keys(v).slice(0,200);
  for(var i=0;i<keys.length;i++){
    var k=keys[i], n=Math.floor(Number(v[k]));
    if((k==='gc-test' || /^gc-[a-z0-9]{10}$/.test(k) || /^dm-[0-9a-f]{24}-[0-9a-f]{24}$/.test(k)) && isFinite(n) && n>0) out[k]=Math.min(n,9999);
  }
  return out;
}
function pushBadgeTotal(){
  var t=0; for(var k in pushRoomCounts) t+=pushRoomCounts[k]||0; return t;
}
/* H7: persistence returns its promise and every handler
   waitUntil()s it — a worker stopped mid-write must not lose
   the room list, the badge counts, or the re-register POST. */
function pushStateSave(){
  try{
    if(typeof caches==='undefined' || typeof Response==='undefined') return Promise.resolve(false);
    var body=JSON.stringify({rooms:pushRooms||[], pub:pushMyPub, muted:pushMutedRooms,
      alerts:pushAlerts, apiBase:pushApiBase, vapid:pushVapidPub,
      counts:pushRoomCounts, seenMids:pushSeenMids.slice(-200), ts:Date.now()});
    return caches.open(PUSH_ROOMS_CACHE).then(function(c){
      return c.put('/__gc_rooms__', new Response(body));
    }).then(function(){ return true; }).catch(function(){ return false; });
  }catch(e){ return Promise.resolve(false); }
}
function pushRoomsLoad(){
  try{
    if(typeof caches==='undefined'){ pushRoomsReady=true; return Promise.resolve(null); }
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
        /* A gc-rooms message that landed while loading wins. */
        if(!pushRooms) pushRooms=list;
        if(!pushMyPub && typeof o.pub==='string' && /^[0-9a-f]{64}$/.test(o.pub)) pushMyPub=o.pub;
        if(!pushMutedRooms.length && Array.isArray(o.muted)) pushMutedRooms=o.muted.filter(function(r){ return typeof r==='string' && r; });
        if(o.alerts && !pushAlertsFromPage) pushAlerts=cleanPushAlerts(o.alerts);
        if(!pushApiBase && typeof o.apiBase==='string') pushApiBase=o.apiBase;
        if(!pushVapidPub && typeof o.vapid==='string') pushVapidPub=o.vapid;
        if(!Object.keys(pushRoomCounts).length) pushRoomCounts=cleanRoomCounts(o.counts);
        if(!pushSeenMids.length && Array.isArray(o.seenMids)) pushSeenMids=o.seenMids.filter(function(x){ return typeof x==='string' && x; }).slice(-200);
      }
      pushRoomsReady=true;
      return pushRooms;
    }).catch(function(){ pushRoomsReady=true; return pushRooms; });
  }catch(e){ pushRoomsReady=true; return Promise.resolve(pushRooms); }
}
function pushRoomsEnsure(){
  if(pushRoomsReady) return Promise.resolve(pushRooms);
  if(pushRoomsLoadPromise) return pushRoomsLoadPromise;
  pushRoomsLoadPromise=pushRoomsLoad();
  return pushRoomsLoadPromise;
}
function setSwBadge(n){
  /* ROOT-CAUSE FIX: setAppBadge returns a promise; firing it
     without waitUntil let the worker be killed before the badge
     landed. Always return the promise so handlers await it.
     Honest limit: some Android launchers / non-installed PWAs
     ignore the Badging API; in-app unread counts still show. */
  try{
    if (typeof navigator !== 'undefined' && typeof navigator.setAppBadge === 'function'){
      var r=(n > 0) ? navigator.setAppBadge(n)
        : (typeof navigator.clearAppBadge === 'function' ? navigator.clearAppBadge() : null);
      return Promise.resolve(r).catch(function(){});
    }
  }catch(e){}
  return Promise.resolve();
}
var PUSH_LABELS={
  en:{photo:'Photo',video:'Video',voice:'Voice note',file:'File',poll:'Poll',sticker:'Sticker',location:'Location',event:'Event',
      'view-once-photo':'View once photo','view-once-video':'View once video',newMessage:'New message',newMessages:'{n} new messages'},
  hi:{photo:'फ़ोटो',video:'वीडियो',voice:'वॉइस नोट',file:'फ़ाइल',poll:'पोल',sticker:'स्टिकर',location:'जगह',event:'इवेंट',
      'view-once-photo':'एक बार दिखने वाली फ़ोटो','view-once-video':'एक बार दिखने वाली वीडियो',newMessage:'नया मैसेज',newMessages:'{n} नए मैसेज'}
};
function pushClean(v,max){
  return (typeof v==='string') ? v.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max) : '';
}
/* WhatsApp-style title/body from a validated server payload.
   DM: title=sender, body=snippet. Group: title=group, body=
   "Sender: snippet". Count>1 prefixes "{n} new messages · ".
   Preview pref off, or no snippet: fully generic. */
function composePushText(data, g, roomCount){
  var L=PUSH_LABELS[pushAlerts.lang==='hi'?'hi':'en'];
  /* Generic = generic BODY; the chat title (group name, or the
     sender for a DM) still shows, WhatsApp hide-preview style. */
  var gFrom=pushClean(data && data.from,60); if(gFrom==='X Group') gFrom='';
  var gTitle=pushClean(data && data.t,60);
  var generic={title:(/^dm-/.test(String(g||'')) ? (gFrom||gTitle) : (gTitle||pushClean(data && data.group,60))) || 'X Group',
    body:roomCount>1?L.newMessages.replace('{n}',roomCount):L.newMessage};
  if(pushAlerts.preview===false) return generic;
  var from=pushClean(data && data.from,60);
  if(from==='X Group') from='';
  var preview=pushClean(data && data.preview,120);
  var kind=pushClean(data && data.kind,24) || 'text';
  var label=L[kind]||'';
  var snippet='';
  if(kind==='view-once-photo'||kind==='view-once-video') snippet=label;
  else if(kind==='text') snippet=(preview && preview!=='New message')?preview:'';
  else if(label) snippet=label+((preview && preview!==label)?((kind==='file'||kind==='poll'||kind==='event')?': '+preview:': '+preview):'');
  else snippet=(preview && preview!=='New message')?preview:'';
  if(!snippet && !from) return generic;
  if(!snippet) snippet=L.newMessage;
  var isDm=/^dm-/.test(String(g||''));
  var chatTitle=pushClean(data && data.t,60);
  var title=isDm ? (from||chatTitle||'X Group') : (chatTitle && chatTitle!=='X Group' ? chatTitle : (pushClean(data && data.group,60)||'X Group'));
  var base=isDm ? snippet : ((from?from+': ':'')+snippet);
  var body=roomCount>1 ? (L.newMessages.replace('{n}',roomCount)+' · '+base) : base;
  return {title:title, body:body.slice(0,180)};
}
function showPushNotification(title, opts){
  title=(typeof title==='string' && title.trim()) ? title.slice(0,120) : 'X Group';
  function bare(){
    /* Last resort: a bare generic notification still honours
       userVisibleOnly better than silence. Its own rejection is
       swallowed too — a failed show must never reject waitUntil
       into a second, duplicate fallback attempt. */
    try{
      return Promise.resolve(self.registration.showNotification('X Group', {body:'New message', tag:'gc-generic',
        icon:'/icons/icon-192.png', badge:'/icons/favicon-32.png', renotify:true, vibrate:[120,60,120],
        data:{url:'/', g:''}})).catch(function(){ return null; });
    }catch(e){ return Promise.resolve(null); }
  }
  try{
    return Promise.resolve(self.registration.showNotification(title, opts)).catch(bare);
  }catch(e){ return bare(); }
}
function genericPushFallback(url, g, silent, renotify){
  var opts={
    body: 'New message', tag: g ? ('gc-' + g) : 'gc-generic',
    icon: '/icons/icon-192.png', badge: '/icons/favicon-32.png',
    renotify: renotify!==false, timestamp: Date.now(),
    data: { url: url || '/', g: g || '' }
  };
  if(silent) opts.silent=true; else opts.vibrate=[120,60,120];
  return showPushNotification('X Group', opts);
}
/* Persisted push state, raced: resolves true if the state is
   loaded (now or within ms), false on timeout. Callers show a
   generic notification on false instead of waiting on a hung
   Cache Storage read while Chrome's push lifetime runs out. */
function pushStateTimed(ms){
  if(pushRoomsReady) return Promise.resolve(true);
  return Promise.race([
    pushRoomsEnsure().then(function(){ return true; }),
    swDelay(ms).then(function(){ return false; })
  ]);
}
/* Strictly-shaped chat link from a declarative twin's navigate,
   for generic taps that must still open the exact chat. */
function safePushNavUrl(data){
  var nav=(data && data.notification && typeof data.notification.navigate==='string')
    ? data.notification.navigate : '';
  var m=/#g=(gc-[a-z0-9]{10})/.exec(nav);
  if(m) return '/#g=' + m[1];
  m=/#d=([0-9a-f]{64})/.exec(nav);
  if(m) return '/#d=' + m[1];
  return '/';
}
/* H3: is some client focused on and viewing exactly this room? */
function clientViewingRoom(c, g, url){
  try{
    if(!c || c.visibilityState!=='visible' || c.focused!==true) return false;
    var u=String(c.url||'');
    var hash=u.indexOf('#')>=0 ? u.slice(u.indexOf('#')) : '';
    if(hash==='#g='+g) return true;
    var dm=/^dm-([0-9a-f]{24})-([0-9a-f]{24})$/.exec(String(g||''));
    var m=/^#d=([0-9a-f]{64})$/.exec(hash);
    if(dm && m){
      var peer=m[1].slice(0,24), mine=pushMyPubTrunc();
      return (dm[1]===peer || dm[2]===peer) && peer!==mine;
    }
    return false;
  }catch(e){ return false; }
}
self.addEventListener('push', function (e) {
  var data = null;
  try { if (e.data) data = e.data.json(); } catch (err) {
    try {
      var txt = (e.data && typeof e.data.text === 'function') ? e.data.text() : '';
      data = txt ? JSON.parse(txt) : null;
    } catch (err2) { data = null; }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = null;

  /* userVisibleOnly contract: showNotification is called on EVERY
     push — malformed, empty, muted, quiet, unknown-room, and
     already-viewing alike (silent where an alert would be wrong).
     `shown` guards the final catch so a late failure can never
     stack a second generic on top of a notification that did show,
     while a failure before showing still falls back to generic. */
  var shown = false;
  function showOnce(title, opts) { shown = true; return showPushNotification(title, opts); }
  function genericOnce(url, g, silent, renotify) { shown = true; return genericPushFallback(url, g, silent, renotify); }
  function badgeAndSave() {
    return Promise.all([
      settleWithin(setSwBadge(pushBadgeTotal()), 3000),
      settleWithin(pushStateSave(), 3000)
    ]);
  }
  /* Declarative twin fields fill gaps in the classic fields. A
     group room derives synchronously; a DM room needs this
     device's pubkey, so it derives only once state has loaded. */
  function deriveTwin() {
    if (!data || !data.notification || typeof data.notification !== 'object') return;
    if (typeof data.g !== 'string' && typeof data.notification.navigate === 'string') {
      var nav = data.notification.navigate;
      var gm = /#g=(gc-[a-z0-9]{10})/.exec(nav);
      if (gm) { data.g = gm[1]; if (typeof data.u !== 'string') data.u = '/#g=' + gm[1]; }
      else {
        var dmNav = /#d=([0-9a-f]{64})/.exec(nav);
        var mine = pushMyPubTrunc();
        if (dmNav && mine && dmNav[1].slice(0, 24) !== mine) {
          var pair = [mine, dmNav[1].slice(0, 24)].sort();
          data.g = 'dm-' + pair[0] + '-' + pair[1];
          if (typeof data.u !== 'string') data.u = '/#d=' + dmNav[1];
        }
      }
    }
    if (typeof data.t !== 'string' && typeof data.notification.title === 'string') data.t = data.notification.title;
    if (typeof data.preview !== 'string' && typeof data.notification.body === 'string') data.preview = data.notification.body;
  }
  function validRoomId(g) {
    return /^gc-[a-z0-9]{10}$/.test(g) || /^dm-[0-9a-f]{24}-[0-9a-f]{24}$/.test(g);
  }
  function learnRoom(g) {
    if (!pushRooms) pushRooms = [];
    if (pushRooms.indexOf(g) < 0 && pushRooms.length < 200) pushRooms.push(g);
  }
  function countAdd() {
    return (data && typeof data.n === 'number' && isFinite(data.n) && data.n > 0)
      ? Math.min(999, Math.floor(data.n)) : 1;
  }

  var work;
  try {
    deriveTwin();
    if (data && data.test === true) {
      /* Server test push (Settings > Send test push): show it at
         once, exactly as sent — never gated on persisted state —
         then badge under the gc-test count once state is known,
         so the badge can be verified too. Tapping it (data.g
         'gc-test') clears only that count. */
      var twin = (data.notification && typeof data.notification === 'object') ? data.notification : {};
      var clean = function (v, max) {
        return (typeof v === 'string' && v.trim())
          ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : '';
      };
      var testTitle = clean(twin.title, 60) || clean(data.t, 60) || 'X Group';
      var testBody = clean(twin.body, 120) || clean(data.preview, 120) || clean(data.body, 120) || 'Test notification';
      var rawTag = (typeof data.tag === 'string' && data.tag) ? data.tag : twin.tag;
      var testTag = /^gc-[a-z0-9-]{1,40}$/.test(String(rawTag || '')) ? rawTag : 'gc-test';
      var testShown = showOnce(testTitle, {
        body: testBody, tag: testTag,
        icon: '/icons/icon-192.png', badge: '/icons/favicon-32.png',
        renotify: true, vibrate: [120, 60, 120], timestamp: Date.now(),
        data: { url: '/', g: 'gc-test' }
      });
      var testBadge = settleWithin(pushRoomsEnsure().then(function () {
        pushRoomCounts['gc-test'] = (pushRoomCounts['gc-test'] || 0) + 1;
        return badgeAndSave();
      }), 5000);
      work = Promise.all([testShown, testBadge]);
    } else if (!validRoomId((data && typeof data.g === 'string') ? data.g : '')) {
      /* Malformed / empty / foreign-shaped, or a declarative DM
         whose room needs the persisted pubkey: generic NOW (tap
         still opens the exact chat via the navigate link), then
         badge/state catch up in the background. If the room
         derives once state loads, its count is recorded even
         though the visible notification stays generic. */
      var navUrl = safePushNavUrl(data);
      var knownSilent = pushRoomsReady && (pushAlerts.enabled===false || pushSenderBlocked(data));
      var genericShown = genericOnce(navUrl, '', knownSilent, !knownSilent);
      var bg = settleWithin(pushRoomsEnsure().then(function () {
        deriveTwin();
        var g2 = (data && typeof data.g === 'string') ? data.g : '';
        if (validRoomId(g2)) {
          if (pushAlerts.enabled===false || pushSenderBlocked(data) || pushMidSeen(data, g2)) return pushStateSave();
          pushMidRemember(data, g2);
          pushRoomCounts[g2] = (pushRoomCounts[g2] || 0) + countAdd();
          learnRoom(g2);
          return badgeAndSave();
        }
        return null; /* malformed: no badge change */
      }), 5000);
      work = Promise.all([genericShown, bg]);
    } else {
      var g = data.g;
      /* State (muted/quiet/preview/counts) and the viewing check
         run in parallel, each time-bounded. On a state timeout a
         generic shows instead of nothing; counts/badge/save then
         catch up in the background. Nothing here may return
         without showing. */
      var clientsP = Promise.resolve(null);
      try {
        if (self.clients && typeof self.clients.matchAll === 'function') {
          clientsP = settleWithin(
            self.clients.matchAll({ type: 'window', includeUncontrolled: true }), 700);
        }
      } catch (err3) { clientsP = Promise.resolve(null); }
      work = Promise.all([pushStateTimed(1500), clientsP]).then(function (res) {
        var stateReady = res[0], list = res[1] || [];
        var url = pushUrlFor(g, data.u);
        if (url === '/') url = pushUrlFor(g, safePushNavUrl(data));
        if (!stateReady) {
          var timedOutShown = genericOnce(url, g, false);
          var catchUp = settleWithin(pushRoomsEnsure().then(function () {
            if (pushAlerts.enabled===false || pushSenderBlocked(data) || pushMidSeen(data, g)) return pushStateSave();
            pushMidRemember(data, g);
            pushRoomCounts[g] = (pushRoomCounts[g] || 0) + countAdd();
            learnRoom(g);
            return badgeAndSave();
          }), 2000);
          return Promise.all([timedOutShown, catchUp]);
        }
        deriveTwin();
        var muted = pushMutedRooms.indexOf(g) >= 0;
        var quiet = pushQuietActive();
        var off = pushAlerts.enabled === false;
        var blocked = pushSenderBlocked(data);
        var duplicate = pushMidSeen(data, g);
        var stale = pushStale(data);
        if (!duplicate) pushMidRemember(data, g);
        var viewing = false;
        for (var i = 0; i < list.length; i++) {
          if (clientViewingRoom(list[i], g, url)) { viewing = true; break; }
        }
        /* Badge: real rooms count (quiet included), except muted
           (user asked for no alert) or one already being read. */
        if (!viewing && !muted && !off && !blocked && !duplicate) pushRoomCounts[g] = (pushRoomCounts[g] || 0) + countAdd();
        var n = pushRoomCounts[g] || 0;
        learnRoom(g);
        var text;
        if (muted || quiet || off || blocked || duplicate || stale) {
          var L = PUSH_LABELS[pushAlerts.lang === 'hi' ? 'hi' : 'en'];
          text = { title: 'X Group', body: n > 1 ? L.newMessages.replace('{n}', n) : L.newMessage };
        } else {
          text = composePushText(data, g, Math.max(n, 1));
        }
        var opts = {
          body: text.body,
          tag: (muted || off || blocked || duplicate) ? 'gc-generic' : 'gc-' + g,
          icon: '/icons/icon-192.png', badge: '/icons/favicon-32.png',
          renotify: !(duplicate || off || blocked), timestamp: Date.now(),
          data: { url: url, g: g }
        };
        /* Silent, never suppressed: muted/quiet must not buzz,
           and a room already on screen must not buzz either —
           but the notification still lands in the shade. */
        if (muted || quiet || viewing || off || blocked || duplicate || stale) opts.silent = true;
        else opts.vibrate = [120, 60, 120];
        return Promise.all([showOnce(text.title, opts), (muted || off || blocked || duplicate) ? settleWithin(pushStateSave(), 3000) : badgeAndSave()]);
      });
    }
  } catch (err4) {
    work = shown ? Promise.resolve(null) : genericOnce(safePushNavUrl(data), '', false);
  }
  /* waitUntil is registered synchronously and covers
     showNotification + badge + state save (each internally
     time-bounded; the outer bound only guards a hung show). */
  e.waitUntil(settleWithin(
    Promise.resolve(work).catch(function () {
      return shown ? null : genericOnce(safePushNavUrl(data), '', false);
    }),
    8000
  ));
});

self.addEventListener('message', function (e) {
  if (e && e.data && e.data.type === 'gc-skip-waiting'){
    try { self.skipWaiting(); } catch (err) {}
  }
  else if (e && e.data && e.data.type === 'gc-version'){
    /* Diagnostics: which worker is actually controlling the page
       (a stranded old worker is otherwise invisible). */
    var vport=(e.ports && e.ports[0]) || null;
    try{ if(vport) vport.postMessage({type:'gc-version', version:CACHE, cache:CACHE}); }catch(err){}
  }
  else if (e && e.data && e.data.type === 'gc-badge-reset'){
    var room=(typeof e.data.room==='string') ? e.data.room : '';
    var resetWork=pushRoomsEnsure().then(function(){
      if(room) delete pushRoomCounts[room]; else pushRoomCounts={};
      return Promise.all([setSwBadge(pushBadgeTotal()), pushStateSave()]);
    });
    if(e.waitUntil) e.waitUntil(resetWork);
  }
  else if (e && e.data && e.data.type === 'gc-badge-sync'){
    /* Page is authoritative after merging unread+persisted; take
       its per-room counts wholesale so the two sides cannot
       diverge (the old reset-at-zero-only sync let the worker's
       smaller total overwrite the real badge). */
    var syncCounts=cleanRoomCounts(e.data.counts);
    var syncWork=pushRoomsEnsure().then(function(){
      pushRoomCounts=syncCounts;
      return Promise.all([setSwBadge(pushBadgeTotal()), pushStateSave()]);
    });
    if(e.waitUntil) e.waitUntil(syncWork);
  }
  else if (e && e.data && e.data.type === 'gc-badge-query'){
    var port=(e.ports && e.ports[0]) || null;
    var queryWork=pushRoomsEnsure().then(function(){
      var counts={}; for(var k in pushRoomCounts) counts[k]=pushRoomCounts[k];
      try{ if(port) port.postMessage({type:'gc-badge-counts', counts:counts}); }catch(err){}
      return setSwBadge(pushBadgeTotal());
    });
    if(e.waitUntil) e.waitUntil(queryWork);
  }
  else if (e && e.data && e.data.type === 'gc-rooms' && Array.isArray(e.data.rooms)){
    var list=[];
    for (var i = 0; i < e.data.rooms.length && list.length < 200; i++){
      var r = e.data.rooms[i];
      if (typeof r === 'string' && r && list.indexOf(r) < 0) list.push(r);
    }
    if (typeof e.data.pub === 'string' && /^[0-9a-f]{64}$/.test(e.data.pub)) pushMyPub = e.data.pub;
    if (Array.isArray(e.data.muted)) pushMutedRooms = e.data.muted.filter(function (r) { return typeof r === 'string' && r; });
    if (e.data.alerts){ pushAlerts = cleanPushAlerts(e.data.alerts); pushAlertsFromPage = true; }
    if (typeof e.data.apiBase === 'string' && /^https:\/\/[^\s'"]+$/.test(e.data.apiBase)) pushApiBase = e.data.apiBase.replace(/\/+$/,'');
    if (typeof e.data.vapid === 'string' && /^[A-Za-z0-9_-]{80,120}$/.test(e.data.vapid)) pushVapidPub = e.data.vapid;
    pushRooms = list;
    /* H7: the page's post is persisted under waitUntil, and any
       badge counts already loaded are kept (load first if the
       worker just woke for this message). Page counts merge by
       max — never shrink a closed-app push count the page has
       not seen yet. */
    var pageCounts=cleanRoomCounts(e.data.badgeCounts);
    var saveWork=pushRoomsEnsure().then(function(){
      for(var k in pageCounts){ if(!pushRoomCounts[k] || pageCounts[k]>pushRoomCounts[k]) pushRoomCounts[k]=pageCounts[k]; }
      var total=pushBadgeTotal();
      return Promise.all([total>0?setSwBadge(total):Promise.resolve(), pushStateSave()]);
    });
    if(e.waitUntil) e.waitUntil(saveWork);
  }
});

self.addEventListener('notificationclick', function (e) {
  try { if (e.notification && e.notification.close) e.notification.close(); } catch (err) {}
  var d = (e.notification && e.notification.data) || {};
  var url = pushUrlFor(d.g, d.url);
  var target = self.location.origin + url;
  /* Badge clearing runs in parallel — opening the exact chat is
     never gated on persisted state loading. */
  var badgeWork = settleWithin(pushRoomsEnsure().then(function () {
    /* Tapping clears only that room's count; other rooms' badges
       stay. A legacy data-less tap clears all. */
    if (d.g) delete pushRoomCounts[d.g]; else pushRoomCounts = {};
    return Promise.all([
      settleWithin(setSwBadge(pushBadgeTotal()), 3000),
      settleWithin(pushStateSave(), 3000)
    ]);
  }), 5000);
  function openExact() {
    try {
      if (self.clients && typeof self.clients.openWindow === 'function') {
        return Promise.resolve(self.clients.openWindow(target)).catch(function () { return null; });
      }
    } catch (err) {}
    return Promise.resolve(null);
  }
  var clientsP = Promise.resolve(null);
  try {
    if (self.clients && typeof self.clients.matchAll === 'function') {
      clientsP = settleWithin(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }), 1500);
    }
  } catch (err2) { clientsP = Promise.resolve(null); }
  var openWork = clientsP.then(function (list) {
    if (!list) return openExact();   /* lookup hung/failed: open, don't strand the tap */
    var sameOrigin = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      try {
        if (c && c.url && (c.url === self.location.origin || c.url.indexOf(self.location.origin + '/') === 0)) sameOrigin.push(c);
      } catch (err3) {}
    }
    if (!sameOrigin.length) return openExact();
    /* Prefer a client already on the exact chat, else the first
       app client: postMessage the room and focus — never
       navigate/reload it when that works (drafts and in-memory
       state survive). Any failure falls through to opening the
       exact chat in a window rather than doing nothing. */
    var chosen = sameOrigin[0];
    for (var j = 0; j < sameOrigin.length; j++) {
      if (sameOrigin[j].url === target) { chosen = sameOrigin[j]; break; }
    }
    var posted = false;
    try {
      if (chosen.postMessage) {
        chosen.postMessage({ type: 'gc-open-room', url: url, g: d.g || '' });
        posted = true;
      }
    } catch (err4) { posted = false; }
    if (posted) {
      if (!chosen.focus) return null;
      return Promise.resolve(chosen.focus()).catch(function () { return openExact(); });
    }
    if (chosen.navigate && chosen.url !== target) {
      return Promise.resolve(chosen.navigate(target)).then(function (win) {
        var w = win || chosen;
        if (w && w.focus) return Promise.resolve(w.focus()).catch(function () { return null; });
        return null;
      }).catch(function () { return openExact(); });
    }
    if (chosen.focus) {
      return Promise.resolve(chosen.focus()).catch(function () { return openExact(); });
    }
    return openExact();
  }).catch(function () { return openExact(); });
  e.waitUntil(settleWithin(Promise.all([openWork, badgeWork]), 8000));
});

/* H6: the push service rotated/expired the subscription.
   Re-subscribe (event's newSubscription, else the old key, else
   the persisted server VAPID key, else discover the API base
   from same-origin transports.json and fetch GET /vapid) and
   POST the new endpoint +
   room interest DIRECTLY to the API — no page needs to be open.
   The POST is unsigned (a worker holds no identity key), so the
   server registers room interest without a pubkey claim; the
   next page open re-registers with the signed proof and
   restores first-contact DM matching. Open clients are also
   nudged to re-register at once. */
function b64urlToBytes(s){
  var b=String(s||'').replace(/-/g,'+').replace(/_/g,'/');
  while(b.length%4) b+='=';
  var bin=atob(b), out=new Uint8Array(bin.length);
  for(var i=0;i<bin.length;i++) out[i]=bin.charCodeAt(i);
  return out;
}
function fetchTimed(url, opts, ms) {
  if (typeof fetch !== 'function') return Promise.resolve(null);
  opts = opts || {};
  var ctl = null;
  try {
    if (typeof AbortController !== 'undefined') {
      ctl = new AbortController();
      opts.signal = ctl.signal;
    }
  } catch (err) { ctl = null; }
  var p;
  try { p = fetch(url, opts); } catch (err2) { return Promise.resolve(null); }
  if (ctl) {
    try { setTimeout(function () { try { ctl.abort(); } catch (err3) {} }, ms || 8000); } catch (err4) {}
  }
  return Promise.resolve(p).catch(function () { return null; });
}
/* API base discovery fallback: if no page ever posted it (or the
   persisted copy is gone), read it from the same-origin
   transports.json the page itself uses, so a subscription
   rotation can still re-register with no app open. Only a strict
   https URL is accepted, exactly as for page-posted values. */
function discoverApiBase() {
  if (pushApiBase) return Promise.resolve(pushApiBase);
  return fetchTimed(self.location.origin + '/transports.json', { cache: 'no-store' }, 5000)
    .then(function (r) {
      if (!r || !r.ok || typeof r.json !== 'function') return null;
      return r.json().catch(function () { return null; });
    }).then(function (j) {
      var api = (j && typeof j.api === 'string') ? j.api.replace(/\/+$/, '') : '';
      if (/^https:\/\/[^\s'"]+$/.test(api)) { pushApiBase = api; return api; }
      return '';
    }).catch(function () { return ''; });
}
function subscribeWithKey(key) {
  if (!key || !self.registration || !self.registration.pushManager) return Promise.resolve(null);
  var attempt = function () {
    try {
      return Promise.resolve(self.registration.pushManager.subscribe(
        { userVisibleOnly: true, applicationServerKey: key }))
        .catch(function () { return null; });
    } catch (err) { return Promise.resolve(null); }
  };
  return attempt().then(function (sub) {
    if (sub) return sub;
    return swDelay(800).then(attempt);   /* one retry: rotation races are transient */
  });
}
self.addEventListener('pushsubscriptionchange', function (e) {
  var work = pushStateTimed(5000).then(function () {
    var sub = (e && e.newSubscription) || null;
    if (sub) return sub;
    var key = (e && e.oldSubscription && e.oldSubscription.options)
      ? e.oldSubscription.options.applicationServerKey : null;
    if (key) return subscribeWithKey(key);
    if (pushVapidPub) {
      try { return subscribeWithKey(b64urlToBytes(pushVapidPub)); } catch (err) {}
    }
    /* No key anywhere: discover the API, fetch the server VAPID
       public key, and subscribe with it — a rotation with no app
       open must not silently end push until the next open. */
    return discoverApiBase().then(function (api) {
      if (!api) return null;
      return fetchTimed(api + '/vapid', {}, 5000).then(function (r) {
        if (!r || !r.ok || typeof r.json !== 'function') return null;
        return r.json().catch(function () { return null; });
      }).then(function (j) {
        var pub = (j && typeof j.vapidPublicKey === 'string') ? j.vapidPublicKey : '';
        if (!/^[A-Za-z0-9_-]{80,120}$/.test(pub)) return null;
        pushVapidPub = pub;
        try { return subscribeWithKey(b64urlToBytes(pub)); } catch (err2) { return null; }
      });
    });
  }).then(function (sub) {
    var jobs = [];
    if (sub) {
      jobs.push(discoverApiBase().then(function (api) {
        if (!api) return null;
        var js = null;
        try { js = sub.toJSON(); } catch (err) {}
        if (!js || !js.endpoint || !js.keys || !js.keys.p256dh || !js.keys.auth) return null;
        var interest = normalizePushInterest(
          (pushRooms || []).filter(function (r) { return pushMutedRooms.indexOf(r) < 0; }),
          pushMutedRooms);
        var enabled = pushAlerts.enabled !== false;
        var body = { v: 3, endpoint: js.endpoint,
          keys: { p256dh: js.keys.p256dh, auth: js.keys.auth },
          rooms: enabled ? interest.rooms : [], muted: enabled ? interest.muted : [],
          enabled: enabled, preview: pushAlerts.preview !== false,
          quiet: { enabled: !!pushAlerts.quietEnabled, start: pushAlerts.quietStart,
            end: pushAlerts.quietEnd, offsetMin: -new Date().getTimezoneOffset() } };
        var oldEp = (e && e.oldSubscription) ? String(e.oldSubscription.endpoint || '') : '';
        if (oldEp && oldEp !== js.endpoint) body.oldEndpoint = oldEp;
        /* A non-OK answer is a failed registration, not a
           success: up to three bounded attempts. The next page
           open re-registers with the signed proof either way. */
        var postSub = function () {
          return fetchTimed(api + '/push/subscribe', { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 5000)
            .then(function (r) { return (r && r.ok) ? r : null; });
        };
        return postSub().then(function (r) {
          return r || swDelay(800).then(postSub);
        }).then(function (r) {
          return r || swDelay(2000).then(postSub);
        });
      }).catch(function () { return null; }));
    }
    /* Nudge any open client to re-register at once (signed proof
       restores first-contact DM matching), and persist anything
       learned here (apiBase/VAPID) for the next rotation. State
       is only saved once the persisted copy has loaded, so a
       hung read can never be overwritten with defaults. */
    if (self.clients && typeof self.clients.matchAll === 'function') {
      jobs.push(settleWithin(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }), 1500
      ).then(function (list) {
        (list || []).forEach(function (c) {
          try { c.postMessage({ type: 'gc-push-resubscribe' }); } catch (err) {}
        });
      }));
    }
    jobs.push(settleWithin(pushRoomsEnsure().then(function () {
      return settleWithin(pushStateSave(), 3000);
    }), 6000));
    return Promise.all(jobs);
  }).catch(function () { return null; });
  if (e && e.waitUntil) e.waitUntil(settleWithin(work, 30000));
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
