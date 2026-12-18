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
var CACHE = 'x-group-v46';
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

/* Precache is BEST-EFFORT, per file, with a timeout: one slow or
   failing shell file must never strand the previous worker (the
   old all-or-nothing critical precache could leave a phone on a
   stale worker — with stale push behaviour — indefinitely).
   Navigation is network-first and shell assets runtime-cache on
   first use, so a file missed here heals on the next open; taking
   over promptly matters more than a complete precache. */
function precacheOne(c, url) {
  var add;
  try { add = Promise.resolve(c.add(url)); }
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
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return Promise.allSettled(SHELL.map(function (url) { return precacheOne(c, url); }));
    }).catch(function () { return null; })
      .then(function () { return self.skipWaiting(); })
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
    caches.open(CACHE).then(function (c) {
      return Promise.all([c.match('/index.html'), c.match('/')]);
    }).then(function (hits) {
      if (!hits[0] && !hits[1]) return null;
      return caches.keys().then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE && k !== PUSH_ROOMS_CACHE && k !== SHARE_CACHE; })
          .map(function (k) { return caches.delete(k); }));
      });
    }).catch(function () { return null; })
      .then(function () { return self.clients.claim(); })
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
    function shellFallback() {
      return caches.match('/index.html').then(function (hit) {
        if (hit) return hit;
        return new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html' } });
      });
    }
    /* Network-first with a timeout: a hung or 5xx origin must not
       strand the user on a spinner/error page when a good shell
       is already cached. */
    var navFetch = Promise.race([
      fetch(e.request),
      new Promise(function (resolve, reject) {
        setTimeout(function () { reject(new Error('nav timeout')); }, 4000);
      })
    ]);
    e.respondWith(
      navFetch.then(function (r) {
        if (r && r.status >= 500) {
          return caches.match('/index.html').then(function (hit) { return hit || r; });
        }
        if (isShellPage && cacheable(r)) {
          var copy = r.clone();
          var putP = caches.open(CACHE).then(function (c) { return c.put('/index.html', copy); }).catch(function(){});
          if (e.waitUntil) e.waitUntil(putP);   /* H7: no floating cache write */
        }
        return r;
      }).catch(function () { return shellFallback(); })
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

   Track N (H2): subscriptions are userVisibleOnly, so this
   worker NEVER silently drops a push. Quiet hours and mutes are
   suppressed SERVER-side (registered window/offset + muted
   markers — the cron does not send). If a push still arrives:
   muted = generic, no badge; quiet = generic WITH badge (the
   message is real, only the preview is held back); malformed /
   foreign-shaped = generic, no badge. A well-formed DM/group
   room this worker does not know (stale persisted room list or
   pubkey after an identity change) still shows its preview and
   badges: the payload is encrypted to this subscription and the
   server party-checked the DM / registered the group interest
   before sending, so the room list is not re-litigated here —
   gating on it is what ate previews and badges on real phones.
   The ONE suppression left is H3: a client focused on and
   viewing that exact room already sees the message arrive. */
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
var pushAlerts = {words:[],quietEnabled:false,quietStart:'22:00',quietEnd:'07:00',quietExceptions:true,name:'',blockedIds:[],blockedNames:[],preview:true,lang:'en'};
function cleanPushAlerts(v){
  var out={words:[],quietEnabled:false,quietStart:'22:00',quietEnd:'07:00',quietExceptions:true,name:'',blockedIds:[],blockedNames:[],preview:true,lang:'en'};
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
  out.preview=v.preview!==false;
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
    if (m && m[1] === g) return u;
    m = /^\/#d=([0-9a-f]{64})$/.exec(u);
    if (m) {
      var dm = /^dm-([0-9a-f]{24})-([0-9a-f]{24})$/.exec(String(g || ''));
      var peer = m[1].slice(0, 24), mine = pushMyPubTrunc();
      /* Peer must be a party to the room; my half need not match
         the persisted pubkey (stale after an identity change) —
         tapping opens the DM with that peer under the current
         identity, which is exactly where the message belongs. */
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
      counts:pushRoomCounts, ts:Date.now()});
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
  try{
    return Promise.resolve(self.registration.showNotification(title, opts)).catch(function(){
      /* Last resort: a bare generic notification still honours
         userVisibleOnly better than silence. */
      try{ return self.registration.showNotification('X Group', {body:'New message', tag:'gc-generic',
        icon:'/icons/icon-192.png', badge:'/icons/favicon-32.png', renotify:true, vibrate:[120,60,120],
        data:{url:'/', g:''}}); }catch(e){ return null; }
    });
  }catch(e){ return Promise.resolve(null); }
}
function genericPushFallback(){
  return showPushNotification('X Group', {
    body: 'New message', tag: 'gc-generic',
    icon: '/icons/icon-192.png', badge: '/icons/favicon-32.png',
    renotify: true, vibrate: [120, 60, 120],
    data: { url: '/', g: '' }
  });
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
  try { if (e.data) data = e.data.json(); } catch (err) { data = null; }
  /* Server test push (Settings > Send test push): g is empty by
     design. Show it as sent — title/body from the declarative
     twin, else the classic fields (the server body is an explicit
     preview sample, so the user can see whether previews show) —
     and increment the badge under the gc-test count, so the badge
     can be verified too. Tapping it (data.g 'gc-test') clears
     only that count; opening the app syncs it away the same way. */
  if (data && data.test === true) {
    var twin = (data.notification && typeof data.notification === 'object') ? data.notification : {};
    var clean = function (v, max) {
      return (typeof v === 'string' && v.trim())
        ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : '';
    };
    var testTitle = clean(twin.title, 60) || clean(data.t, 60) || 'X Group';
    var testBody = clean(twin.body, 120) || clean(data.preview, 120) || clean(data.body, 120) || 'Test notification';
    var rawTag = (typeof data.tag === 'string' && data.tag) ? data.tag : twin.tag;
    var testTag = /^gc-[a-z0-9-]{1,40}$/.test(String(rawTag || '')) ? rawTag : 'gc-test';
    var testWork = pushRoomsEnsure().then(function () {
      pushRoomCounts['gc-test'] = (pushRoomCounts['gc-test'] || 0) + 1;
      return Promise.all([
        showPushNotification(testTitle, {
          body: testBody, tag: testTag,
          icon: '/icons/icon-192.png', badge: '/icons/favicon-32.png',
          renotify: true, vibrate: [120, 60, 120],
          data: { url: '/', g: 'gc-test' }
        }),
        setSwBadge(pushBadgeTotal()),
        pushStateSave()
      ]);
    });
    if (e.waitUntil) e.waitUntil(testWork);
    return;
  }
  var work = pushRoomsEnsure().then(function (rooms) {
    /* Declarative twin: derive g/u/t from notification.navigate
       when the classic fields are absent. Done after the room
       state loads, because a DM navigate (#d=<peer pubkey>) can
       only become a room id once this device's own pubkey is
       known: dm-<sorted 24-char truncs>, as the page builds it. */
    if(data && typeof data.g!=='string' && data.notification && typeof data.notification.navigate==='string'){
      var nav=data.notification.navigate;
      var gm=/#g=(gc-[a-z0-9]{10})/.exec(nav);
      if(gm){ data.g=gm[1]; data.u='/#g='+gm[1]; }
      else{
        var dmNav=/#d=([0-9a-f]{64})/.exec(nav);
        var mine=pushMyPubTrunc();
        if(dmNav && mine && dmNav[1].slice(0,24)!==mine){
          var pair=[mine,dmNav[1].slice(0,24)].sort();
          data.g='dm-'+pair[0]+'-'+pair[1];
          data.u='/#d='+dmNav[1];
        }
      }
      if(typeof data.t!=='string' && typeof data.notification.title==='string') data.t=data.notification.title;
    }
    var g=(data && typeof data.g==='string') ? data.g : '';
    var validRoom=/^gc-[a-z0-9]{10}$/.test(g) || /^dm-[0-9a-f]{24}-[0-9a-f]{24}$/.test(g);
    if(!validRoom) return genericPushFallback();          /* H2: malformed/foreign-shaped, generic, no badge */
    var known=(rooms && rooms.indexOf(g)>=0) || isMyDmRoom(g);
    /* Unknown-but-valid room: NOT gated (see the H2 note above) —
       a stale room list/pubkey must not eat the preview or the
       badge. It is learned into the list below and persisted. */
    if(pushMutedRooms.indexOf(g)>=0) return genericPushFallback();  /* muted: generic, no badge (server should not have sent; race) */
    var quiet=pushQuietActive();                          /* quiet: generic WITH badge, below */
    var url=pushUrlFor(g, data.u);
    var clientsP = Promise.resolve([]);
    try{
      if (self.clients && typeof self.clients.matchAll === 'function') clientsP = self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    }catch(err){ clientsP = Promise.resolve([]); }
    return clientsP.then(function (list) {
      list = list || [];
      for (var i = 0; i < list.length; i++) {
        if (clientViewingRoom(list[i], g, url)) return null;   /* H3: the one suppression */
      }
      var add=(typeof data.n==='number' && isFinite(data.n) && data.n>0) ? Math.min(999,Math.floor(data.n)) : 1;
      pushRoomCounts[g]=(pushRoomCounts[g]||0)+add;
      var n=pushRoomCounts[g];
      if(!known){
        if(!pushRooms) pushRooms=[];
        if(pushRooms.indexOf(g)<0 && pushRooms.length<200) pushRooms.push(g);
      }
      var text;
      if(quiet){
        var L=PUSH_LABELS[pushAlerts.lang==='hi'?'hi':'en'];
        text={title:'X Group', body:n>1?L.newMessages.replace('{n}',n):L.newMessage};
      }else text=composePushText(data, g, n);
      return Promise.all([
        showPushNotification(text.title, {
          body: text.body,
          tag: 'gc-' + g,
          icon: '/icons/icon-192.png', badge: '/icons/favicon-32.png',
          renotify: true, vibrate: [120, 60, 120],
          data: { url: url, g: g }
        }),
        setSwBadge(pushBadgeTotal()),   /* awaited under waitUntil */
        pushStateSave()   /* M6/H7: counts survive a worker restart */
      ]);
    });
  }).catch(function(){ return genericPushFallback(); });
  if (e.waitUntil) e.waitUntil(work);
});

self.addEventListener('message', function (e) {
  if (e && e.data && e.data.type === 'gc-version'){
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
  if (e.notification && e.notification.close) e.notification.close();
  var d = (e.notification && e.notification.data) || {};
  var url = pushUrlFor(d.g, d.url);
  var target = self.location.origin + url;
  var open = pushRoomsEnsure().then(function(){
    /* M6: tapping clears only that room's count; other rooms'
       badges stay. */
    if(d.g) delete pushRoomCounts[d.g]; else pushRoomCounts={};   /* legacy data-less tap clears all */
    return Promise.all([setSwBadge(pushBadgeTotal()), pushStateSave()]);
  }).then(function(){
    return self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  }).then(function (list) {
    list = list || [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c && c.url && c.url.indexOf(self.location.origin) === 0) {
        /* Existing client: postMessage the room and focus — never
           navigate/reload it (drafts and in-memory state survive).
           Navigate only if postMessage is unavailable/throws. */
        var posted=false;
        try{
          if (c.postMessage) { c.postMessage({ type: 'gc-open-room', url: url, g: d.g || '' }); posted=true; }
        }catch(err){ posted=false; }
        if (posted) {
          if (c.focus) return c.focus();
          return undefined;
        }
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

/* H6: the push service rotated/expired the subscription.
   Re-subscribe (event's newSubscription, else the old key, else
   the persisted server VAPID key) and POST the new endpoint +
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
self.addEventListener('pushsubscriptionchange', function (e) {
  var work=pushRoomsEnsure().then(function(){
    var sub=(e && e.newSubscription) || null;
    if(sub) return sub;
    var key=e && e.oldSubscription && e.oldSubscription.options
      ? e.oldSubscription.options.applicationServerKey : null;
    if(!key && pushVapidPub){ try{ key=b64urlToBytes(pushVapidPub); }catch(err){ key=null; } }
    if(key && self.registration && self.registration.pushManager){
      return self.registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:key})
        .catch(function(){ return null; });
    }
    return null;
  }).then(function(sub){
    var jobs=[];
    try{
      if(sub && pushApiBase && typeof fetch==='function'){
        var js=null; try{ js=sub.toJSON(); }catch(err){}
        if(js && js.endpoint && js.keys && js.keys.p256dh && js.keys.auth){
          var rooms=(pushRooms||[]).filter(function(r){ return pushMutedRooms.indexOf(r)<0; });
          var body={v:3, endpoint:js.endpoint,
            keys:{p256dh:js.keys.p256dh, auth:js.keys.auth},
            rooms:rooms, muted:pushMutedRooms, preview:pushAlerts.preview!==false,
            quiet:{enabled:!!pushAlerts.quietEnabled, start:pushAlerts.quietStart,
              end:pushAlerts.quietEnd, offsetMin:-new Date().getTimezoneOffset()}};
          var oldEp=e && e.oldSubscription ? String(e.oldSubscription.endpoint||'') : '';
          if(oldEp && oldEp!==js.endpoint) body.oldEndpoint=oldEp;
          /* A non-OK answer is a failed registration, not a
             success: retry the POST once before giving up (the
             next page open re-registers with the signed proof
             either way). */
          var postSub=function(){
            return fetch(pushApiBase+'/push/subscribe', {method:'POST',
              headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})
              .then(function(r){ return (r && r.ok) ? r : null; })
              .catch(function(){ return null; });
          };
          jobs.push(postSub().then(function(r){ return r || postSub(); }));
        }
      }
    }catch(err){}
    if(self.clients && typeof self.clients.matchAll==='function'){
      jobs.push(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(function(list){
        (list||[]).forEach(function(c){ try{ c.postMessage({type:'gc-push-resubscribe'}); }catch(err){} });
      }).catch(function(){}));
    }
    return Promise.all(jobs);
  }).catch(function(){});
  if(e && e.waitUntil) e.waitUntil(work);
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
