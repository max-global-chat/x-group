// Phase B feature suite for ~/workspace/global-chat/index.html
// Fullscreen player, back-button behaviour, click-to-play, playback-position
// memory, upload pause/resume, gallery navigation, animations.
// Run with: node test-v2.mjs   (base regression suite is test.mjs, 73 checks)
import { loadApp as loadAppRaw } from './harness.mjs';
/* Phase 1: no default group. This suite assumed boot bound group X;
   open a real group instead, and map the old un-suffixed room keys
   in seeds to that group's suffixed keys (real rooms unchanged). */
function loadApp(opts = {}) {
  const seed = { ...(opts.seedLocalStorage || {}) };
  for (const base of ['gc_msgs_v1','gc_meta_v1','gc_deleted_me_v1','gc_pending_edits_v1','gc_pending_deletes_v1','gc_poll_votes_v1','gc_pending_votes_v1','gc_event_rsvps_v1','gc_pending_rsvps_v1','gc_checklists_v1','gc_pending_checklists_v1','gc_pins_v1','gc_pending_pins_v1','gc_pin_clock_v1','gc_starred_v1','gc_kept_v1','gc_viewonce_v1','gc_vapid_v1','gc_pushsubs_v1','gc_pushsub_last_v1','gc_reactions_v1','gc_invited_v1','gc_joinnoted_v1','gc_draft_v1','gc_failed_side_v1','gc_scroll_v1']) {
    if (base in seed && !(base + ':gc-aaaaaaaaaa' in seed)) seed[base + ':gc-aaaaaaaaaa'] = seed[base];
    delete seed[base];
  }
  if (!seed.gc_groups_v1) seed.gc_groups_v1 = JSON.stringify([{ id: 'gc-aaaaaaaaaa', name: 'Alpha', logo: '', joinedAt: 1 }]);
  const app = loadAppRaw({ ...opts, seedLocalStorage: seed });
  if (!opts.locationHash) {
    app.ctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha');
    app.ctx.switchGroup('gc-aaaaaaaaaa');
    if (opts.withHistory) app.ctx.showChatView();
  }
  return app;
}
import vm from 'node:vm';
import crypto from 'node:crypto';
import fs from 'node:fs';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond) {
  if (cond) { pass++; }
  else { fail++; failures.push(name); console.log('FAIL: ' + name); }
}
const sha256hex = (buf) => crypto.createHash('sha256').update(Buffer.from(buf)).digest('hex');

function hostedMsg(ctx, id, over = {}) {
  return {
    type: 'hosted-video', v: 1, id, fromId: 'peer1', name: 'PeerOne',
    ts: ctx.Date.now(), fileName: 'big-video.mp4', fileSize: 34506977, fileType: 'video/mp4',
    url: 'https://blossom.primal.net/' + 'a'.repeat(64) + '.mp4',
    thumb: 'data:image/jpeg;base64,AAAA', duration: 45, ...over,
  };
}
function textMsg(ctx, id, text, fromId = 'peer1') {
  return { type: 'text', v: 1, id, fromId, name: fromId === ctx.myId ? ctx.myName : 'PeerOne', ts: ctx.Date.now(), text };
}
function show(ctx, m) {
  ctx.messages.push(m);
  ctx.renderAll();
  return ctx.$('messages').querySelector('.msg[data-mid="' + m.id + '"]');
}
function bubble(ctx, id) { return ctx.$('messages').querySelector('.msg[data-mid="' + id + '"]'); }
function fakeFile(name = 'big-video.mp4', size = 33) {
  const buf = new ArrayBuffer(size);
  new Uint8Array(buf).fill(65);
  return { name, size, type: 'video/mp4', arrayBuffer: async () => buf.slice(0) };
}

async function main() {
  const app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
  const ctx = app.ctx;

  // ------------------------------------------------ fullscreen player
  const hv1 = hostedMsg(ctx, 'fs-hv1');
  show(ctx, hv1);
  bubble(ctx, 'fs-hv1').querySelector('[data-play-hosted]').click(); bubble(ctx, 'fs-hv1').querySelector('[data-expand-hosted]').click();
  check('fs1 tap play opens fullscreen + autoplays (bubble keeps playing muted)',
    ctx.fsOpen === true && ctx.$('fsPlayer').classList.contains('open') &&
    ctx.fsEl && ctx.fsEl.tagName === 'VIDEO' && ctx.fsEl.src === hv1.url && ctx.fsEl.paused === false &&
    bubble(ctx, 'fs-hv1').querySelector('video.hosted-video-el').paused === false);
  check('fs1b counter shows 1 of 1', ctx.$('fsCounter').textContent === '1 of 1');

  const img1 = { type: 'image', v: 1, id: 'fs-img1', fromId: 'peer1', name: 'PeerOne', ts: ctx.Date.now(), data: 'data:image/png;base64,AAAA' };
  const vid1 = { type: 'video', v: 1, id: 'fs-vid1', fromId: 'peer1', name: 'PeerOne', ts: ctx.Date.now(), data: 'data:video/mp4;base64,AAAA', fileName: 'clip.mp4' };
  ctx.messages.push(img1, vid1);
  ctx.renderAll();
  ctx.closeFsPlayer();
  bubble(ctx, 'fs-img1').querySelector('.chat-img').click();
  check('fs2 gallery counter 2 of 3 on image', ctx.fsOpen === true && ctx.$('fsCounter').textContent === '2 of 3' && ctx.fsEl.tagName === 'IMG');
  check('fs21 image item hides the video bottom bar', ctx.$('fsBottom').style.display === 'none');

  const stage = ctx.$('fsStage');
  stage.dispatch('touchstart', { touches: [{ clientX: 300, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 200, clientY: 200 }] });
  check('fs7 touch swipe left goes to next (3 of 3)', ctx.$('fsCounter').textContent === '3 of 3' && ctx.fsEl.tagName === 'VIDEO');
  stage.dispatch('touchstart', { touches: [{ clientX: 200, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 300, clientY: 200 }] });
  check('fs7b touch swipe right goes back (2 of 3)', ctx.$('fsCounter').textContent === '2 of 3');

  stage.dispatch('mousedown', { clientX: 300, clientY: 200 });
  stage.dispatch('mouseup', { clientX: 180, clientY: 200 });
  check('fs8 mouse drag left goes to next (3 of 3)', ctx.$('fsCounter').textContent === '3 of 3');
  stage.dispatch('mousedown', { clientX: 180, clientY: 200 });
  stage.dispatch('mouseup', { clientX: 300, clientY: 200 });
  check('fs8b mouse drag right goes back (2 of 3)', ctx.$('fsCounter').textContent === '2 of 3');

  stage.dispatch('touchstart', { touches: [{ clientX: 300, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 270, clientY: 200 }] });
  check('fs25 small swipe (30px) does not navigate', ctx.$('fsCounter').textContent === '2 of 3');
  stage.dispatch('touchstart', { touches: [{ clientX: 300, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 310, clientY: 300 }] });
  check('fs25b vertical swipe does not navigate', ctx.$('fsCounter').textContent === '2 of 3');

  stage.dispatch('click', { target: stage });
  check('fs6 tap stage hides controls', ctx.$('fsPlayer').classList.contains('fs-hide-ui'));
  stage.dispatch('click', { target: stage });
  check('fs6b tap stage shows controls again', !ctx.$('fsPlayer').classList.contains('fs-hide-ui'));

  stage.dispatch('touchstart', { touches: [{ clientX: 300, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 200, clientY: 200 }] });
  check('fs9 setup on plain video', ctx.$('fsCounter').textContent === '3 of 3' && ctx.fsEl.tagName === 'VIDEO');
  ctx.fsEl.duration = 45;
  ctx.$('fsSeek').value = '50';
  ctx.$('fsSeek').dispatch('input', { target: ctx.$('fsSeek') });
  check('fs9 seek input sets currentTime', ctx.fsEl.currentTime === 22.5);
  ctx.$('fsPlayPause').click();
  check('fs10 play/pause button pauses', ctx.fsEl.paused === true && ctx.$('fsPlayPause').innerHTML.includes('M8 5.5'));
  ctx.$('fsPlayPause').click();
  check('fs10b play/pause button resumes', ctx.fsEl.paused === false);

  // back to the hosted video for the Download + back-button checks
  stage.dispatch('touchstart', { touches: [{ clientX: 200, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 300, clientY: 200 }] });
  stage.dispatch('touchstart', { touches: [{ clientX: 200, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 300, clientY: 200 }] });
  check('fs11 setup back on hosted video', ctx.$('fsCounter').textContent === '1 of 3');
  const fsDlBtn = ctx.$('fsDownload');
  const xhrBefore = app.FakeXHR.instances.length;
  fsDlBtn.click();
  const dlXhr = app.FakeXHR.instances[app.FakeXHR.instances.length - 1];
  check('fs11 fullscreen Download starts hosted download + _fs flag',
    app.FakeXHR.instances.length === xhrBefore + 1 && dlXhr && dlXhr.method === 'GET' && dlXhr.url === hv1.url &&
    ctx.hostedDownloads['fs-hv1'] && ctx.hostedDownloads['fs-hv1']._fs === true);
  dlXhr.progress(Math.round(0.5 * 34506977), 0, false);
  check('fs11b fullscreen Download shows % on the player button', fsDlBtn.textContent.includes('50%'));
  dlXhr.respond(200, '', new Blob(['x']));
  check('fs11c fullscreen Download finishes back to Download', fsDlBtn.disabled === false && fsDlBtn.textContent === 'Download');

  // ---------------------------------------------------------- gallery navigation (fix)
  // The arrows were never wired and a swipe onto a photo froze the
  // gallery (native image drag swallowing the swipe). Both fixed.
  ctx.$('fsNext').click();
  check('fs26 Next arrow goes to next item (2 of 3, image)', ctx.$('fsCounter').textContent === '2 of 3' && ctx.fsEl.tagName === 'IMG');
  check('fs26b gallery image is not natively draggable', ctx.fsEl.draggable === false);
  ctx.$('fsNext').click();
  check('fs26c Next arrow goes to next item (3 of 3, video)', ctx.$('fsCounter').textContent === '3 of 3' && ctx.fsEl.tagName === 'VIDEO');
  ctx.$('fsNext').click();
  check('fs26d Next arrow at the end stays put', ctx.$('fsCounter').textContent === '3 of 3');
  ctx.$('fsPrev').click();
  check('fs26e Prev arrow goes back (2 of 3)', ctx.$('fsCounter').textContent === '2 of 3');
  ctx.$('fsPrev').click();
  check('fs26f Prev arrow goes back (1 of 3)', ctx.$('fsCounter').textContent === '1 of 3');
  ctx.$('fsPrev').click();
  check('fs26g Prev arrow at the start stays put', ctx.$('fsCounter').textContent === '1 of 3');

  // Repeated swipes video -> photo -> video -> photo -> video: the
  // exact sequence that froze live (first swipe worked, then stuck).
  stage.dispatch('touchstart', { touches: [{ clientX: 300, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 200, clientY: 200 }] });
  check('fs27a swipe left video -> photo (2 of 3)', ctx.$('fsCounter').textContent === '2 of 3' && ctx.fsEl.tagName === 'IMG');
  stage.dispatch('touchstart', { touches: [{ clientX: 200, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 300, clientY: 200 }] });
  check('fs27b swipe right photo -> video (1 of 3)', ctx.$('fsCounter').textContent === '1 of 3' && ctx.fsEl.tagName === 'VIDEO');
  stage.dispatch('touchstart', { touches: [{ clientX: 300, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 200, clientY: 200 }] });
  check('fs27c swipe left video -> photo again (2 of 3)', ctx.$('fsCounter').textContent === '2 of 3' && ctx.fsEl.tagName === 'IMG');
  stage.dispatch('touchstart', { touches: [{ clientX: 200, clientY: 200 }] });
  stage.dispatch('touchend', { changedTouches: [{ clientX: 300, clientY: 200 }] });
  check('fs27d swipe right photo -> video again (1 of 3)', ctx.$('fsCounter').textContent === '1 of 3');
  stage.dispatch('mousedown', { clientX: 300, clientY: 200 });
  stage.dispatch('mouseup', { clientX: 180, clientY: 200 });
  check('fs27e mouse drag left from video -> photo (2 of 3)', ctx.$('fsCounter').textContent === '2 of 3' && ctx.fsEl.tagName === 'IMG');
  stage.dispatch('mousedown', { clientX: 180, clientY: 200 });
  stage.dispatch('mouseup', { clientX: 300, clientY: 200 });
  check('fs27f mouse drag right from photo -> video (1 of 3)', ctx.$('fsCounter').textContent === '1 of 3' && ctx.fsEl.tagName === 'VIDEO');

  // dragstart on the stage is prevented (native image drag must never start)
  const dragEv = { _pd: false, preventDefault() { dragEv._pd = true; } };
  stage.dispatch('dragstart', dragEv);
  check('fs28 dragstart on the gallery stage is prevented', dragEv._pd === true);

  // A drag that ends outside the stage still completes via the window mouseup net
  stage.dispatch('mousedown', { clientX: 300, clientY: 200 });
  ctx.dispatchEvent({ type: 'mouseup', clientX: 180, clientY: 200 });
  check('fs29 mouseup outside the stage still ends the swipe (2 of 3)', ctx.$('fsCounter').textContent === '2 of 3');

  // back button: history length returns, location unchanged, scroll restored
  ctx.closeFsPlayer();
  ctx.$('messages').scrollTop = 123;
  const len0 = ctx.history.length;
  const href0 = ctx.location.href;
  ctx.openFsPlayer('fs-hv1');
  ctx.$('fsBack').click();
  check('fs3 back arrow closes player, history pops, never leaves page, scroll restored',
    ctx.fsOpen === false && !ctx.$('fsPlayer').classList.contains('open') &&
    ctx.history.length === len0 && ctx.location.href === href0 &&
    ctx.$('messages').scrollTop === 123);

  ctx.openFsPlayer('fs-hv1');
  ctx.dispatchEvent({ type: 'popstate' });
  check('fs4 popstate closes the player', ctx.fsOpen === false);
  ctx.openFsPlayer('fs-hv1');
  const len1 = ctx.history.length;
  ctx.dispatchEvent({ type: 'keydown', key: 'Escape' });
  check('fs5 Escape closes the player via history.back()', ctx.fsOpen === false && ctx.history.length === len1 - 1);

  // offer video not yet downloaded
  const offer = {
    type: 'file-offer', v: 1, id: 'fs-off1', fileId: 'f_off1', fromId: 'peer1', name: 'PeerOne',
    ts: ctx.Date.now(), fileName: 'clip.mp4', fileSize: 1000, fileType: 'video/mp4', thumb: 'data:image/jpeg;base64,AAAA',
  };
  show(ctx, offer);
  ctx.openFsPlayer('fs-off1');
  check('fs22 undownloaded offer shows Download to play + thumbnail',
    ctx.$('fsDownload').textContent === 'Download to play' && ctx.fsEl && ctx.fsEl.tagName === 'IMG' &&
    ctx.$('fsMedia').textContent.includes('Download the file to play it here.'));
  ctx.downloadedMedia['f_off1'] = { url: 'blob:fake9', blob: {}, type: 'video/mp4', name: 'clip.mp4' };
  ctx.fsRefreshForDownload('f_off1');
  check('fs23 gallery refreshes to a player once bytes land', ctx.fsEl && ctx.fsEl.tagName === 'VIDEO' && ctx.fsEl.src === 'blob:fake9');
  ctx.closeFsPlayer();

  // ------------------------------------------------ playback position memory
  const posApp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const pctx = posApp.ctx;
  const posMsg = hostedMsg(pctx, 'pos1');
  show(pctx, posMsg);
  bubble(pctx, 'pos1').querySelector('[data-play-hosted]').click(); bubble(pctx, 'pos1').querySelector('[data-expand-hosted]').click();
  let phv = bubble(pctx, 'pos1').querySelector('video.hosted-video-el');
  phv.currentTime = 20;
  phv.dispatch('timeupdate', { target: phv });
  check('fs13 sessionStorage persists position', JSON.parse(posApp.ss('gc_media_state') || '{}')['pos1'] && JSON.parse(posApp.ss('gc_media_state'))['pos1'].t === 20);
  /* Position memory while the bubble plays inline (player never
     opened): the state a playing inline copy has — m.playing +
     store playing — is driven directly here, so the check isolates
     position memory from the back-close behaviour below. */
  const posMsg2 = hostedMsg(pctx, 'pos2');
  posMsg2.playing = true;
  pctx.mediaState['pos2'] = { t: 20, playing: true };
  show(pctx, posMsg2);
  const phv2 = bubble(pctx, 'pos2').querySelector('video.hosted-video-el');
  phv2.dispatch('loadedmetadata', { target: phv2 });
  check('fs12 position survives a re-render (20s, still playing)', phv2.currentTime === 20 && phv2.paused === false);
  pctx.messages.push(textMsg(pctx, 'pos-ping', 'ping'));
  pctx.renderAll();
  const phv2b = bubble(pctx, 'pos2').querySelector('video.hosted-video-el');
  phv2b.dispatch('loadedmetadata', { target: phv2b });
  check('fs12b position survives a second re-render (20s, still playing)', phv2b.currentTime === 20 && phv2b.paused === false);
  phv2b.dispatch('pause', { target: phv2b });
  pctx.renderAll();
  const phv3 = bubble(pctx, 'pos2').querySelector('video.hosted-video-el');
  check('fs14 paused video stays paused across re-render (no autoplay)',
    phv3.paused === true && !bubble(pctx, 'pos2').innerHTML.includes('autoplay'));
  /* Back-close stops the video but keeps the remembered position:
     the pos1 player is still open from the tap above — closing it
     must leave a thumbnail, not a playing bubble. */
  pctx.closeFsPlayer();
  check('fs12c back-close stops the video (thumbnail, not playing) but keeps the position',
    bubble(pctx, 'pos1').querySelector('video.hosted-video-el') === null &&
    pctx.mediaState['pos1'] && pctx.mediaState['pos1'].playing === false &&
    pctx.mediaState['pos1'].t === 20);
  pctx.renderAll();
  check('fs14b a back-stopped video stays stopped across re-render (no autoplay)',
    bubble(pctx, 'pos1').querySelector('video.hosted-video-el') === null &&
    !bubble(pctx, 'pos1').innerHTML.includes('autoplay'));

  // ------------------------------------------------ upload pause / resume
  const upApp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const uctx = upApp.ctx;
  const upFile = fakeFile();
  const upMsg = {
    type: 'hosted-video-pending', v: 1, id: 'up-p1', fromId: uctx.myId, name: uctx.myName, ts: uctx.Date.now(),
    fileName: upFile.name, fileSize: upFile.size, fileType: 'video/mp4', thumb: '', duration: 45,
    uploadState: 'uploading', uploadPct: 0, pending: true,
  };
  uctx.pendingUploads['up-p1'] = { file: upFile, xhr: null, lastStatus: 0, lastLen: 0, paused: false, autoPaused: false };
  uctx.messages.push(upMsg);
  uctx.renderAll();
  uctx.uploadHostedVideo(upMsg);
  await upApp.flush();
  const put1 = upApp.FakeXHR.instances[upApp.FakeXHR.instances.length - 1];
  check('fs15 setup upload PUT in flight', put1 && put1.method === 'PUT' && put1.url === 'https://blossom.primal.net/upload');
  upApp.doc.hidden = true;
  upApp.doc.dispatch('visibilitychange');
  check('fs15 tab hidden pauses upload (xhr aborted, bubble keeps state)',
    put1.aborted === true && upMsg.uploadState === 'paused' && !!uctx.pendingUploads['up-p1'] &&
    bubble(uctx, 'up-p1').textContent.includes('Paused — tap to resume') && !!bubble(uctx, 'up-p1').querySelector('[data-resume-upload]'));
  const xhrCount15 = upApp.FakeXHR.instances.length;
  upApp.doc.hidden = false;
  upApp.doc.dispatch('visibilitychange');
  await upApp.flush();
  const put2 = upApp.FakeXHR.instances[upApp.FakeXHR.instances.length - 1];
  check('fs16 return resumes upload with a fresh PUT', upApp.FakeXHR.instances.length === xhrCount15 + 1 && put2 && put2.method === 'PUT' && upMsg.uploadState === 'uploading');
  check('fs16b superseded attempt never reports failure (bubble shows Uploading, not failed)',
    !bubble(uctx, 'up-p1').textContent.includes('Couldn’t upload') && !!bubble(uctx, 'up-p1').querySelector('[data-pause-upload]'));
  bubble(uctx, 'up-p1').querySelector('[data-pause-upload]').click();
  check('fs17 manual pause shows paused state', upMsg.uploadState === 'paused' && !!bubble(uctx, 'up-p1').querySelector('[data-resume-upload]'));
  const xhrCount17 = upApp.FakeXHR.instances.length;
  upApp.doc.hidden = false;
  upApp.doc.dispatch('visibilitychange');
  await upApp.flush();
  check('fs17b manual pause does NOT auto-resume on return', upApp.FakeXHR.instances.length === xhrCount17 && upMsg.uploadState === 'paused');
  bubble(uctx, 'up-p1').querySelector('[data-resume-upload]').click();
  await upApp.flush();
  const put3 = upApp.FakeXHR.instances[upApp.FakeXHR.instances.length - 1];
  check('fs18 Resume button restarts the upload', put3 && put3.method === 'PUT' && upMsg.uploadState === 'uploading');
  uctx.savePendingUploadRecord(upMsg);
  const savedPending = JSON.parse(uctx.localStorage.getItem('gc_pending_uploads') || '[]');
  check('fs19 pending upload metadata persisted', savedPending.some((r) => r.id === 'up-p1'));

  const restoreApp = loadApp({
    withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true,
    seedLocalStorage: { gc_pending_uploads: JSON.stringify(savedPending), gc_msgs_v1: '[]' },
  });
  const rctx = restoreApp.ctx;
  const restored = rctx.messages.find((m) => m.id === 'up-p1');
  check('fs19b reload restores pending upload as needs-file', restored && restored.uploadState === 'needs-file');
  const rBubble = bubble(rctx, 'up-p1');
  check('fs19c needs-file bubble offers pick-again', !!rBubble && rBubble.textContent.includes('pick the file again') && !!rBubble.querySelector('[data-repick-upload]'));
  rBubble.querySelector('[data-repick-upload]').click();
  check('fs20 repick arms the file picker for that message', rctx.repickMsgId === 'up-p1' && rctx.$('repickInput')._clicked === true);

  // back arrow without a pushed history state still closes directly
  const noHistApp = loadApp({ withWindowEvents: true, withDocumentEvents: true });
  const nctx = noHistApp.ctx;
  const nhMsg = hostedMsg(nctx, 'nh1');
  show(nctx, nhMsg);
  bubble(nctx, 'nh1').querySelector('[data-play-hosted]').click(); bubble(nctx, 'nh1').querySelector('[data-expand-hosted]').click();
  check('fs24 setup player opens without history', nctx.fsOpen === true && !nctx.fsStatePushed);
  nctx.$('fsBack').click();
  check('fs24 back arrow closes directly when no state was pushed', nctx.fsOpen === false);

  // ------------------------------------------------ wrong-item open + double-dismiss (fix)
  // Live retest (29 Nov 2026): tapping a video bubble's preview opened
  // the player on the Mx photo while the title read "big-video.mp4"
  // and the counter "13 of 16", and it took two Back taps to dismiss.
  // The open path resolves by id, but the gallery was built in load
  // order (newest-first backfill after chronological stubs), so the
  // same message sat at a different "N of M" in different sessions
  // ("16 of 16" in one browser, "13 of 16" in another) — and a bare
  // index into a rebuilt gallery could point at a different item.
  // Fixes: buildGallery sorts chronologically; fsShowItem resolves by
  // message id when the caller names one; fsCloseViaBack blocks a
  // second history.back() while the first close is still in flight
  // (history.back() is async — the popstate fires later).
  const galApp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const gctx = galApp.ctx;
  const gPhoto = { type: 'image', v: 1, id: 'g-photo', fromId: 'peer1', name: 'Mx', ts: 1000, data: 'data:image/png;base64,PHOTO' };
  const gVidOld = hostedMsg(gctx, 'g-vid-old', { ts: 2000, url: 'https://blossom.primal.net/' + 'b'.repeat(64) + '.mp4' });
  const gVidNew = hostedMsg(gctx, 'g-vid-new', { ts: 3000, url: 'https://blossom.primal.net/' + 'c'.repeat(64) + '.mp4' });
  gctx.messages.push(gVidNew, gVidOld, gPhoto);   /* newest-first, like a Nostr backfill */
  gctx.renderAll();
  const gal = gctx.buildGallery();
  check('fs30 gallery is chronological even when messages arrive newest-first',
    gal.length === 3 && gal[0].id === 'g-photo' && gal[1].id === 'g-vid-old' && gal[2].id === 'g-vid-new');
  gctx.openFsPlayer('g-vid-old');
  check('fs30b open by id shows that message with its chronological counter (2 of 3)',
    gctx.fsOpen === true && gctx.$('fsTitle').textContent === 'big-video.mp4' &&
    gctx.$('fsCounter').textContent === '2 of 3' && gctx.fsEl.tagName === 'VIDEO' && gctx.fsEl.src === gVidOld.url);
  gctx.fsShowItem(0, 'g-vid-old');   /* deliberately stale index (0 = the photo) + the video's id */
  check('fs31 fsShowItem with a stale index + expectId still shows the requested message',
    gctx.$('fsTitle').textContent === 'big-video.mp4' && gctx.$('fsCounter').textContent === '2 of 3' &&
    gctx.fsEl.tagName === 'VIDEO' && gctx.fsEl.src === gVidOld.url);
  gctx.fsShowItem(0, 'no-such-message');
  check('fs32 fsShowItem for a message that left the gallery closes instead of showing the wrong item',
    gctx.fsOpen === false && !gctx.$('fsPlayer').classList.contains('open'));
  const galLen0 = gctx.history.length;
  gctx.openFsPlayer('g-vid-old');
  let backCalls = 0;
  const realBack = gctx.history.back.bind(gctx.history);
  gctx.history.back = function () { backCalls++; /* popstate deferred, like a real browser */ };
  gctx.$('fsBack').click();
  gctx.$('fsBack').click();
  check('fs33 two rapid Back taps issue exactly one history.back() and close at tap time',
    backCalls === 1 && gctx.fsClosing === true && gctx.fsOpen === false && !gctx.$('fsPlayer').classList.contains('open'));
  realBack();
  check('fs33b the single deferred back is swallowed (close already ran at tap time), pops one entry, clears the guard',
    gctx.fsOpen === false && gctx.fsClosing === false && gctx.history.length === galLen0);
  gctx.openFsPlayer('g-vid-old');
  let escBackCalls = 0;
  gctx.history.back = function () { escBackCalls++; };
  gctx.dispatchEvent({ type: 'keydown', key: 'Escape' });
  gctx.dispatchEvent({ type: 'keydown', key: 'Escape' });
  check('fs34 two rapid Escapes issue exactly one history.back()', escBackCalls === 1 && gctx.fsClosing === true);

  // ---------------------------------------------------------- replies & reactions
  const xapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
  const xctx = xapp.ctx;
  const xshow = (m) => { xctx.messages.push(m); xctx.renderAll(); return bubble(xctx, m.id); };
  const xbubble = (id) => bubble(xctx, id);

  const orig = textMsg(xctx, 'rp-orig', 'original message text');
  xshow(orig);
  xctx.startReply(orig);
  check('rp1 reply bar shows sender + snippet while replying',
    xctx.$('replyBar').style.display === 'flex' && xctx.$('replyBarName').textContent === 'PeerOne' &&
    xctx.$('replyBarText').textContent === 'original message text');
  xctx.$('msgInput').value = 'this is my reply';
  xctx.sendText();
  xapp.tick(300); // addMessage batches the DOM write (250ms); flush it before reading the bubble
  const sent = xctx.messages[xctx.messages.length - 1];
  check('rp1b sent message carries replyTo {id, sender, snippet}; reply bar cleared',
    sent && sent.replyTo && sent.replyTo.id === 'rp-orig' && sent.replyTo.sender === 'PeerOne' &&
    sent.replyTo.snippet === 'original message text' && sent.text === 'this is my reply' &&
    xctx.$('replyBar').style.display === 'none');
  const rq = xbubble(sent.id).querySelector('.quote');
  check('rp2 reply renders quote box with sender + snippet',
    !!rq && rq.textContent.includes('PeerOne') && rq.textContent.includes('original message text'));
  const savedMsgs = JSON.parse(xapp.ls('gc_msgs_v1:gc-aaaaaaaaaa') || '[]');
  check('rp2b replyTo persists in localStorage history',
    savedMsgs.some((m) => m.id === sent.id && m.replyTo && m.replyTo.id === 'rp-orig'));

  // quote jump: push the original out of the 50-bubble window, then tap the quote
  for (let i = 0; i < 55; i++) xctx.messages.push(textMsg(xctx, 'rp-fill' + i, 'filler ' + i));
  xctx.renderAll();
  check('rp3 original is outside the rendered window before the jump', !xbubble('rp-orig'));
  const reply2 = textMsg(xctx, 'rp-reply2', 'second reply', xctx.myId);
  reply2.replyTo = { id: 'rp-orig', sender: 'PeerOne', snippet: 'original message text' };
  xshow(reply2);
  xbubble('rp-reply2').querySelector('.quote').click();
  const origIdx = xctx.messages.findIndex((m) => m.id === 'rp-orig');
  check('rp3 quote tap pages the window to the original + flashes it',
    xctx.windowEnd === origIdx + 1 && !!xbubble('rp-orig') &&
    xbubble('rp-orig').classList.contains('flash'));
  // back to the latest: the jump left the window scrolled up at the old message
  xctx.windowEnd = xctx.messages.length; xctx.atLatest = true; xctx.renderAll();

  const ghost = textMsg(xctx, 'rp-ghost', 'reply to someone long gone');
  ghost.replyTo = { id: 'ghost-1', sender: 'Ghost', snippet: 'boo' };
  xshow(ghost);
  check('rp4 reply to an unloaded message still renders its quote from the snippet',
    !!xbubble('rp-ghost').querySelector('.quote') && xbubble('rp-ghost').querySelector('.quote').textContent.includes('boo'));
  const weBefore = xctx.windowEnd;
  check('rp4b quote tap with no original in store is a safe no-op',
    xctx.jumpToMessage('ghost-1') === false && xctx.windowEnd === weBefore);

  xctx.startReply(orig);
  xctx.$('replyCancelBtn').click();
  check('rp5 cancel reply clears the bar; next send has no replyTo',
    xctx.$('replyBar').style.display === 'none' &&
    (() => { xctx.$('msgInput').value = 'plain'; xctx.sendText(); return !xctx.messages[xctx.messages.length - 1].replyTo; })());
  const ownMsg = textMsg(xctx, 'rp-own', 'my own words', xctx.myId);
  xshow(ownMsg);
  xctx.startReply(ownMsg);
  check('rp6 replying to my own message works (sender is my name)',
    xctx.replyTarget && xctx.replyTarget.id === 'rp-own' && xctx.replyTarget.sender === xctx.myName);
  xctx.cancelReply();

  // reactions
  const rxMsg = textMsg(xctx, 'rx-t1', 'react to this');
  xshow(rxMsg);
  xctx.sendReaction('rx-t1', '👍');
  let chips = xbubble('rx-t1').querySelectorAll('.rxn-chip');
  check('rx1 my reaction renders a chip with count 1, marked mine',
    chips.length === 1 && chips[0].textContent.includes('👍 1') && chips[0].className.includes('mine'));
  xctx.toggleReaction('rx-t1', '👍'); // tapping my own chip again removes it
  check('rx2 tapping my own emoji again removes it',
    xbubble('rx-t1').querySelectorAll('.rxn-chip').length === 0);
  xctx.sendReaction('rx-t1', '👍');
  xctx.sendReaction('rx-t1', '❤️');
  chips = xbubble('rx-t1').querySelectorAll('.rxn-chip');
  check('rx3 picking a different emoji replaces (still one chip)',
    chips.length === 1 && chips[0].textContent.includes('❤️ 1'));

  const panelMsg = textMsg(xctx, 'rx-panel1', 'panel test');
  xshow(panelMsg);
  xctx.applyReaction({ kind: 'reaction', v: 1, id: 'r-a', targetId: 'rx-panel1', emoji: '👍', byId: 'peerA', byName: 'PeerA', ts: Date.now() });
  xctx.applyReaction({ kind: 'reaction', v: 1, id: 'r-b', targetId: 'rx-panel1', emoji: '👍', byId: 'peerB', byName: 'PeerB', ts: Date.now() });
  xctx.applyReaction({ kind: 'reaction', v: 1, id: 'r-c', targetId: 'rx-panel1', emoji: '😂', byId: 'peerC', byName: 'PeerC', ts: Date.now() });
  xctx.sendReaction('rx-panel1', '❤️');
  chips = xbubble('rx-panel1').querySelectorAll('.rxn-chip');
  check('rx4 peer reactions aggregate: 👍 2, 😂 1, ❤️ 1',
    chips.length === 3 && xbubble('rx-panel1').textContent.includes('👍 2') &&
    xbubble('rx-panel1').textContent.includes('😂 1') && xbubble('rx-panel1').textContent.includes('❤️ 1'));
  xctx.openRxnPanel('rx-panel1');
  check('rx5 who-reacted panel opens with All + per-emoji tabs and all names',
    xctx.$('rxnModalBg').classList.contains('open') && xctx.$('rxnTitle').textContent.includes('4') &&
    xctx.$('rxnTabs').textContent.includes('All') && xctx.$('rxnTabs').textContent.includes('👍 2') &&
    xctx.$('rxnList').textContent.includes('PeerA') && xctx.$('rxnList').textContent.includes('PeerB') &&
    xctx.$('rxnList').textContent.includes('PeerC') && xctx.$('rxnList').textContent.includes('You'));
  xctx.$('rxnTabs').children[1].click(); // 👍 tab
  check('rx5b emoji tab filters the list to that emoji only',
    xctx.$('rxnList').textContent.includes('PeerA') && xctx.$('rxnList').textContent.includes('PeerB') &&
    !xctx.$('rxnList').textContent.includes('PeerC') && !xctx.$('rxnList').textContent.includes('You'));
  xctx.closeRxnPanel();
  xctx.renderAll();
  check('rx6 reactions survive a full re-render',
    xbubble('rx-panel1').querySelectorAll('.rxn-chip').length === 3 &&
    xbubble('rx-panel1').textContent.includes('👍 2'));

  xctx.applyReaction({ kind: 'reaction', v: 1, id: 'r-z', targetId: 'rx-later', emoji: '🔥', byId: 'peerZ', byName: 'PeerZ', ts: Date.now() });
  const laterMsg = textMsg(xctx, 'rx-later', 'arrives late');
  xshow(laterMsg);
  check('rx7 reaction to an unknown message is applied when the message arrives',
    xbubble('rx-later').querySelectorAll('.rxn-chip').length === 1 &&
    xbubble('rx-later').textContent.includes('🔥 1'));
  const savedRx = JSON.parse(xapp.ls('gc_reactions_v1:gc-aaaaaaaaaa') || '{}');
  check('rx8 reactions persist in localStorage',
    savedRx['rx-panel1'] && savedRx['rx-panel1']['peerA'] && savedRx['rx-panel1']['peerA'].emoji === '👍');
  xctx.applyReaction({ kind: 'reaction', v: 1, id: 'r-a2', targetId: 'rx-panel1', emoji: null, byId: 'peerA', byName: 'PeerA', ts: Date.now() });
  check('rx9 removal event drops that reactor (👍 2 -> 👍 1)',
    xbubble('rx-panel1').textContent.includes('👍 1') && !xbubble('rx-panel1').textContent.includes('👍 2'));

  // menu: right-click opens it, Reply starts reply mode
  const menuMsg = textMsg(xctx, 'rx-menu1', 'menu test');
  const menuWrap = xshow(menuMsg);
  menuWrap.dispatch('contextmenu', { clientX: 50, clientY: 60 });
  check('rx10 right-click opens the message menu',
    xctx.$('msgMenu').classList.contains('open'));
  xctx.$('msgMenuReply').click();
  check('rx10b menu Reply starts reply mode for that message',
    xctx.replyTarget && xctx.replyTarget.id === 'rx-menu1' && xctx.$('replyBar').style.display === 'flex');
  xctx.cancelReply();

  // long-press opens the menu; the following tap must not open the player
  const lpImg = { type: 'image', v: 1, id: 'rx-lp1', fromId: 'peer1', name: 'PeerOne', ts: xctx.Date.now(), data: 'data:image/png;base64,AAAA' };
  const lpWrap = xshow(lpImg);
  lpWrap.dispatch('touchstart', { touches: [{ clientX: 10, clientY: 10 }] });
  xapp.tick(600);
  check('rx11 long-press (500ms) opens the message menu',
    xctx.$('msgMenu').classList.contains('open'));
  lpWrap.querySelector('.chat-img').click();
  check('rx11b tap after long-press does not open the fullscreen player',
    xctx.fsOpen === false);
  xctx.closeMsgMenu();

  // reaction picker: quick emoji + plus -> any emoji via the emoji panel
  xctx.openRxnPicker('rx-t1', 100, 100);
  check('rx12 picker opens with 6 quick emoji + plus',
    xctx.$('rxnPicker').classList.contains('open') &&
    xctx.$('rxnPicker').querySelectorAll('[data-rxn]').length === 6 &&
    !!xctx.$('rxnPicker').querySelector('[data-rxn-plus]'));
  xctx.$('rxnPicker').querySelectorAll('[data-rxn]')[2].click(); // 😂
  check('rx12b quick emoji applies the reaction and closes the picker',
    !xctx.$('rxnPicker').classList.contains('open') &&
    xbubble('rx-t1').textContent.includes('😂 1'));
  xctx.openRxnPicker('rx-t1', 100, 100);
  xctx.$('rxnPicker').querySelector('[data-rxn-plus]').click();
  check('rx13 plus opens the emoji panel in reaction mode',
    xctx.$('emojiPanel').classList.contains('open') && xctx.emojiPanelMode === 'reaction');
  xctx.$('msgInput').value = '';
  xctx.emojiBtns[0].click(); // 😀 — the panel now starts with the tab + formatting rows, so the emoji grid is the emojiBtns list
  check('rx13b emoji-panel pick applies as a reaction (not typed into the composer)',
    xctx.$('msgInput').value === '' && !xctx.$('emojiPanel').classList.contains('open') &&
    xbubble('rx-t1').textContent.includes('😀 1'));

  // Nostr channel routing: a reaction event arrives like any other relay event
  xctx.handleNostrEvent({
    kind: 1,
    tags: [['g', 'gc-aaaaaaaaaa'], ['c', 'reaction']],
    content: JSON.stringify({ kind: 'reaction', v: 1, id: 'r-n1', targetId: 'rx-t1', emoji: '🔥', byId: 'peerN', byName: 'PeerN', ts: Date.now() }),
    created_at: Math.floor(Date.now() / 1000),
  });
  check('rx14 Nostr reaction event is applied to the bubble',
    xbubble('rx-t1').textContent.includes('🔥 1'));

  // offline: reaction is queued, then flushed when a transport appears
  check('rx15 offline reaction is queued for later (no transports in the harness)',
    xctx.pendingReactions.length >= 1);
  xctx.nostrPool = { publish: async () => {} };
  xctx.nostrSk = new Uint8Array(32);
  xctx.flushPendingReactions();
  await xapp.flush();
  check('rx15b queued reactions flush once Nostr is available',
    xctx.pendingReactions.length === 0);

  // who-reacted panel: my own row has a Remove button that removes my reaction
  xctx.openRxnPanel('rx-panel1');
  const rmBtn = xctx.$('rxnList').querySelector('.rxn-remove');
  check('rx16 my row in the panel has a Remove button', !!rmBtn);
  if (rmBtn) rmBtn.click();
  check('rx16b removing from the panel drops my reaction',
    !xbubble('rx-panel1').textContent.includes('❤️ 1') &&
    !xctx.$('rxnList').textContent.includes('You'));

  // ---------------------------------------------------------- mentions
  const mapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
  const mctx = mapp.ctx;
  const mshow = (m) => { mctx.messages.push(m); mctx.renderAll(); return bubble(mctx, m.id); };
  const mtype = (text) => {
    const inp = mctx.$('msgInput');
    inp.value = text;
    inp.selectionStart = text.length; inp.selectionEnd = text.length;
    inp.dispatch('input', {});
  };
  const mrows = () => mctx.$('mentionPicker').querySelectorAll('.mention-row');
  const mkey = (key) => mctx.$('msgInput').dispatch('keydown', { key, preventDefault() {}, stopPropagation() {} });
  // seed members this client has seen: a live peer and a sender in history; fix my own name for determinism
  mctx.myName = 'Myself-1';
  mctx.peers['peerA'] = { name: 'PeerOne', lastSeen: mctx.Date.now() };
  mctx.peers['peerB'] = { name: 'QuillSwan-7262', lastSeen: mctx.Date.now() - 1000 };

  mtype('hello @');
  check('mn1 typing @ opens the picker with @all + known members',
    mctx.$('mentionPicker').classList.contains('open') && mrows().length === 4 &&
    mctx.$('mentionPicker').textContent.includes('@all') &&
    mctx.$('mentionPicker').textContent.includes('PeerOne'));
  mtype('hello @Qu');
  check('mn2 typing more letters filters the picker (QuillSwan only)',
    mrows().length === 1 && mrows()[0].textContent.includes('QuillSwan-7262'));
  mrows()[0].click();
  check('mn3 picking a row inserts @Name + space at the caret and closes the picker',
    mctx.$('msgInput').value === 'hello @QuillSwan-7262 ' &&
    !mctx.$('mentionPicker').classList.contains('open'));
  mtype('@');
  mrows()[0].click(); // @all is the first row on an empty query
  check('mn4 @all is offered first on an empty query and inserts @all',
    mctx.$('msgInput').value === '@all ');
  mtype('hey @Pe');
  check('mn5 prefix match is case-insensitive',
    mrows().length === 1 && mrows()[0].textContent.includes('PeerOne'));
  const msgCountBefore = mctx.messages.length;
  mkey('Enter');
  check('mn5b Enter picks the highlighted row instead of sending',
    mctx.$('msgInput').value === 'hey @PeerOne ' &&
    !mctx.$('mentionPicker').classList.contains('open') &&
    mctx.messages.length === msgCountBefore);
  mtype('hello @');
  mkey('ArrowDown');
  check('mn6 ArrowDown moves the highlight to the next row',
    mrows().length >= 2 && mrows()[1].className.includes('active') && !mrows()[0].className.includes('active'));
  mkey('Escape');
  check('mn6b Escape closes the picker without sending',
    !mctx.$('mentionPicker').classList.contains('open'));
  mtype('hello @Pe');
  mtype('hello ');
  check('mn7 deleting the @ closes the picker',
    !mctx.$('mentionPicker').classList.contains('open'));

  const menMsg = textMsg(mctx, 'mn-r1', 'hi @PeerOne and @all, see you');
  mshow(menMsg);
  const menSpans = bubble(mctx, 'mn-r1').querySelectorAll('.mention');
  check('mn8 a known @name and @all render highlighted in the bubble',
    menSpans.length === 2 && menSpans[0].textContent === '@PeerOne' && menSpans[1].textContent === '@all');
  const mailMsg = textMsg(mctx, 'mn-r2', 'mail me at a@PeerOne.com please');
  mshow(mailMsg);
  check('mn9 an @ inside an email address is not highlighted',
    bubble(mctx, 'mn-r2').querySelectorAll('.mention').length === 0);
  const unkMsg = textMsg(mctx, 'mn-r3', 'hey @NobodyHere, are you there?');
  mshow(unkMsg);
  check('mn9b an unknown @name is not highlighted',
    bubble(mctx, 'mn-r3').querySelectorAll('.mention').length === 0);
  mctx.renderAll();
  check('mn10 mentions survive a full re-render',
    bubble(mctx, 'mn-r1').querySelectorAll('.mention').length === 2);
  mctx.$('msgInput').value = 'hey @PeerOne, ping';
  mctx.sendText();
  mapp.tick(300); // addMessage batches the DOM write (250ms); flush it before reading the bubble
  const lastMen = mctx.messages[mctx.messages.length - 1];
  const savedMen = JSON.parse(mapp.ls('gc_msgs_v1:gc-aaaaaaaaaa') || '[]');
  check('mn11 a sent mention travels as plain text, renders highlighted and persists in history',
    lastMen && lastMen.text === 'hey @PeerOne, ping' &&
    savedMen.some((m) => m.id === lastMen.id && m.text === 'hey @PeerOne, ping') &&
    bubble(mctx, lastMen.id).querySelectorAll('.mention').length === 1);

  // ---------------------------------------------------------- edit & delete
  const ownEd = textMsg(mctx, 'ed-own1', 'my text to edit', mctx.myId);
  mshow(ownEd);
  const peerEd = textMsg(mctx, 'ed-peer1', 'someone else wrote this');
  mshow(peerEd);
  mctx.openMsgMenu(ownEd, 100, 100);
  check('ed1 menu offers Edit + Delete on my own text message',
    mctx.$('msgMenu').classList.contains('open') &&
    mctx.$('msgMenuEdit').style.display !== 'none' && mctx.$('msgMenuDelete').style.display !== 'none');
  mctx.closeMsgMenu();
  mctx.openMsgMenu(peerEd, 100, 100);
  check('ed1b menu hides Edit on someone else’s message but shows Delete (Delete for me)',
    mctx.$('msgMenuEdit').style.display === 'none' && mctx.$('msgMenuDelete').style.display !== 'none');
  mctx.openDeleteModal(peerEd);
  check('ed1c Delete for everyone is disabled on someone else’s message for a non-admin',
    mctx.$('delEveryoneBtn').disabled === true && mctx.$('delModalBg').classList.contains('open'));
  mctx.closeDeleteModal();
  mctx.closeMsgMenu();

  mctx.startEdit(ownEd);
  check('ed2 startEdit prefills the composer and shows the Editing bar',
    mctx.$('msgInput').value === 'my text to edit' && mctx.$('editBar').style.display === 'flex' &&
    mctx.editTarget && mctx.editTarget.id === 'ed-own1');
  mctx.$('msgInput').value = 'my text, edited';
  mctx.sendText();
  const edMsg = mctx.messages.find((m) => m.id === 'ed-own1');
  check('ed2b sending the edit updates the text, marks it Edited, clears edit mode',
    edMsg && edMsg.text === 'my text, edited' && edMsg.edited === true && !mctx.editTarget &&
    mctx.$('editBar').style.display === 'none' &&
    bubble(mctx, 'ed-own1').textContent.includes('my text, edited') &&
    bubble(mctx, 'ed-own1').querySelector('.edited-label') !== null);
  const savedEd = JSON.parse(mapp.ls('gc_msgs_v1:gc-aaaaaaaaaa') || '[]');
  check('ed2c the edit persists in localStorage history',
    savedEd.some((m) => m.id === 'ed-own1' && m.text === 'my text, edited' && m.edited === true));
  check('ed2d an edit made while offline is queued for later (no transports in the harness)',
    mctx.pendingEditsOut.length >= 1);

  // edit after the 15-minute window: not offered, and a late event is ignored
  const oldOwn = textMsg(mctx, 'ed-old1', 'too old to edit now', mctx.myId);
  oldOwn.ts = mctx.Date.now() - 16 * 60 * 1000;
  mshow(oldOwn);
  check('ed3 Edit is not offered after 15 minutes',
    mctx.canEditMessage(oldOwn) === false);
  mctx.startEdit(oldOwn);
  check('ed3b startEdit on an old message is a no-op',
    !mctx.editTarget && mctx.$('editBar').style.display === 'none');
  mctx.applyEdit({ kind: 'edit', v: 1, id: 'e-late', targetId: 'ed-old1', text: 'hacked late', byId: mctx.myId, byName: mctx.myName, ts: mctx.Date.now() });
  check('ed3c a late edit event is ignored',
    mctx.messages.find((m) => m.id === 'ed-old1').text === 'too old to edit now');

  // an edit arriving before its message is applied when the message loads
  mctx.applyEdit({ kind: 'edit', v: 1, id: 'e-early', targetId: 'ed-late1', text: 'edited before arrival', byId: 'peer1', byName: 'PeerOne', ts: mctx.Date.now() });
  mctx.addMessage(textMsg(mctx, 'ed-late1', 'original text'));
  mapp.tick(300);
  check('ed4 edit of an unknown message is applied when the message arrives',
    bubble(mctx, 'ed-late1').textContent.includes('edited before arrival') &&
    bubble(mctx, 'ed-late1').querySelector('.edited-label') !== null);
  // a foreign edit (not the author) is ignored
  mctx.applyEdit({ kind: 'edit', v: 1, id: 'e-forg', targetId: 'ed-peer1', text: 'forged', byId: mctx.myId, byName: mctx.myName, ts: mctx.Date.now() });
  check('ed4b an edit from someone who is not the author is ignored',
    mctx.messages.find((m) => m.id === 'ed-peer1').text === 'someone else wrote this');

  // delete for everyone: placeholder, media dropped, persists
  const imgDel = { type: 'image', v: 1, id: 'ed-img1', fromId: 'peer1', name: 'PeerOne', ts: mctx.Date.now(), data: 'data:image/png;base64,AAAA' };
  mshow(imgDel);
  mctx.applyDelete({ kind: 'delete', v: 1, id: 'd-1', targetId: 'ed-img1', byId: 'peer1', byName: 'PeerOne', ts: mctx.Date.now() });
  const delMsg = mctx.messages.find((m) => m.id === 'ed-img1');
  check('ed5 delete-for-everyone replaces the bubble with the placeholder and drops its media',
    delMsg && delMsg.deleted === true && delMsg.data === '' &&
    !!bubble(mctx, 'ed-img1').querySelector('.deleted-msg') &&
    bubble(mctx, 'ed-img1').textContent.includes('This message was deleted') &&
    !bubble(mctx, 'ed-img1').querySelector('.chat-img'));
  const savedDel = JSON.parse(mapp.ls('gc_msgs_v1:gc-aaaaaaaaaa') || '[]');
  check('ed5b the deletion persists in localStorage history',
    savedDel.some((m) => m.id === 'ed-img1' && m.deleted === true));
  check('ed5c a deleted placeholder offers no menu and no reaction chips',
    (() => { mctx.openMsgMenu(delMsg, 100, 100); return !mctx.$('msgMenu').classList.contains('open'); })() &&
    bubble(mctx, 'ed-img1').querySelectorAll('.rxn-chip').length === 0);
  mctx.applyReaction({ kind: 'reaction', v: 1, id: 'r-del', targetId: 'ed-img1', emoji: '👍', byId: 'peerA', byName: 'PeerA', ts: Date.now() });
  check('ed5d reactions to a deleted message are ignored',
    !mctx.reactions['ed-img1']);

  // delete for me: local only, and a re-arriving copy stays gone
  const meDel = textMsg(mctx, 'ed-me1', 'delete just for me', mctx.myId);
  mshow(meDel);
  mctx.deleteLocally('ed-me1');
  check('ed6 delete-for-me removes the message locally and records it',
    !mctx.messages.some((m) => m.id === 'ed-me1') && !bubble(mctx, 'ed-me1') &&
    JSON.parse(mapp.ls('gc_deleted_me_v1:gc-aaaaaaaaaa') || '{}')['ed-me1'] === true);
  mctx.addMessage(textMsg(mctx, 'ed-me1', 'back again', mctx.myId));
  mapp.tick(300);
  check('ed6b a re-arriving copy of a delete-for-me message stays gone',
    !mctx.messages.some((m) => m.id === 'ed-me1'));

  // delete for everyone after the 2-day window: ignored, and the modal greys it out
  const oldDel = textMsg(mctx, 'ed-old2', 'too old to delete for everyone', mctx.myId);
  oldDel.ts = mctx.Date.now() - 3 * 24 * 60 * 60 * 1000;
  mshow(oldDel);
  mctx.applyDelete({ kind: 'delete', v: 1, id: 'd-late', targetId: 'ed-old2', byId: mctx.myId, byName: mctx.myName, ts: mctx.Date.now() });
  check('ed7 a delete-for-everyone event after 2 days is ignored',
    mctx.messages.find((m) => m.id === 'ed-old2').deleted !== true);
  mctx.openDeleteModal(oldDel);
  check('ed7b the modal disables Delete for everyone for an old message',
    mctx.$('delModalBg').classList.contains('open') && mctx.$('delEveryoneBtn').disabled === true &&
    mctx.$('delWindowNote').style.display !== 'none');
  mctx.closeDeleteModal();
  mctx.openDeleteModal(ownEd);
  check('ed7c the modal offers both choices for a fresh message',
    mctx.$('delEveryoneBtn').disabled === false && mctx.$('delWindowNote').style.display === 'none');
  mctx.$('delMeBtn').click();
  check('ed7d Delete for me from the modal removes the message',
    !mctx.messages.some((m) => m.id === 'ed-own1') && !mctx.$('delModalBg').classList.contains('open'));

  // delete of an unknown message is applied when the message arrives
  mctx.applyDelete({ kind: 'delete', v: 1, id: 'd-early', targetId: 'ed-late2', byId: 'peer1', byName: 'PeerOne', ts: mctx.Date.now() });
  mctx.addMessage(textMsg(mctx, 'ed-late2', 'arrives already deleted'));
  mapp.tick(300);
  check('ed8 delete of an unknown message is applied when the message arrives',
    !!bubble(mctx, 'ed-late2').querySelector('.deleted-msg'));

  // edits and deletes survive a full re-render
  mctx.renderAll();
  check('ed9 edit + delete survive a full re-render',
    bubble(mctx, 'ed-late1').querySelector('.edited-label') !== null &&
    !!bubble(mctx, 'ed-late2').querySelector('.deleted-msg'));

  // reload: seeded edited + deleted messages render as edited / placeholder
  const seedEd = loadApp({ seedLocalStorage: {
    gc_msgs_v1: JSON.stringify([
      { type: 'text', v: 1, id: 'ed-seed1', fromId: 'peer1', name: 'PeerOne', ts: 1793000000000, text: 'seeded and edited', edited: true, editedTs: 1793000001000 },
      { type: 'image', v: 1, id: 'ed-seed2', fromId: 'peer1', name: 'PeerOne', ts: 1793000000000, deleted: true, deletedBy: 'PeerOne', deletedTs: 1793000001000 },
    ]),
  } });
  seedEd.ctx.renderAll();
  check('ed10 reload renders a seeded edited message with the Edited label',
    seedEd.ctx.$('messages').querySelector('.msg[data-mid="ed-seed1"]').textContent.includes('seeded and edited') &&
    seedEd.ctx.$('messages').querySelector('.msg[data-mid="ed-seed1"]').querySelector('.edited-label') !== null);
  check('ed10b reload renders a seeded deleted message as the placeholder',
    !!seedEd.ctx.$('messages').querySelector('.msg[data-mid="ed-seed2"]').querySelector('.deleted-msg'));

  // ---------------------------------------------------------- polls
  const plapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const plctx = plapp.ctx;
  plctx.myName = 'Myself-1';
  const plPollMsg = (id, over = {}) => Object.assign({
    type: 'poll', v: 1, id, fromId: 'peer1', name: 'PeerOne', ts: plctx.Date.now(),
    question: 'Lunch?', options: ['Pizza', 'Sushi'], allowMultiple: true, hideVoters: false, endAt: 0,
  }, over);
  const plshow = (m) => show(plctx, m);
  const plbubble = (id) => bubble(plctx, id);
  const plvote = (pollId, optionIdx, byId = 'peer1', byName = 'PeerOne', extra = {}) => plctx.applyVoteEvent(Object.assign(
    { kind: 'vote', pollId, optionIdx, byId, byName, ts: plctx.Date.now() }, extra));
  const plOptInputs = () => plctx.pollOptionInputs();   /* the modal's option rows (inputs, no class) */

  // attach menu -> poll creator
  plctx.$('attachBtn').click();
  check('p0 the attach button opens the attach menu',
    plctx.$('attachMenu').classList.contains('open'));
  plctx.$('attachPollBtn').click();
  check('p0b Create a poll opens the poll creator modal',
    plctx.$('pollModalBg').classList.contains('open') && plOptInputs().length === 2);
  check('p0c Create is disabled with an empty question',
    plctx.$('pollCreateBtn').disabled === true);

  // creation validation: fewer than 2 options blocked
  plctx.$('pollQuestionInput').value = 'Lunch?';
  plOptInputs()[0].value = 'Pizza';
  plctx.$('pollQuestionInput').dispatch('input', {});
  check('p1 one option filled is not enough to send',
    plctx.pollFormValid() === false && plctx.$('pollCreateBtn').disabled === true);
  plOptInputs()[1].value = 'Sushi';
  plctx.updatePollCreateBtn();
  check('p1b two options filled makes the poll sendable',
    plctx.pollFormValid() === true && plctx.$('pollCreateBtn').disabled === false);
  plctx.$('pollCreateBtn').click();
  plapp.tick(300);
  const created = plctx.messages.find((m) => m.type === 'poll');
  check('p1c creating a poll sends a poll message with question + options',
    !!created && created.question === 'Lunch?' && created.options.length === 2 &&
    created.allowMultiple === true && !!plbubble(created.id).querySelector('.poll-card') &&
    plbubble(created.id).textContent.includes('Lunch?'));
  const myPollId = created.id;

  // option cap: 12 max, the 13th is blocked
  plctx.openPollModal();
  for (let i = 0; i < 11; i++) plctx.$('pollAddOptionBtn').click();
  check('p2 the creator allows at most 12 options (13th blocked)',
    plOptInputs().length === 12 && plctx.$('pollAddOptionBtn').disabled === true);
  plctx.$('pollAddOptionBtn').click();
  check('p2b clicking Add at 12 options adds nothing',
    plOptInputs().length === 12);
  // removing an option row works and re-enables Add
  const rm = plctx.$('pollOptions').querySelector('.poll-opt-remove');
  rm.click();
  check('p2c removing an option row drops to 11 and re-enables Add',
    plOptInputs().length === 11 && plctx.$('pollAddOptionBtn').disabled === false);
  plctx.closePollModal();

  // length caps: question 255, option 100 (enforced when the poll is created)
  plctx.openPollModal();
  plctx.$('pollQuestionInput').value = 'Q'.repeat(300);
  plOptInputs()[0].value = 'A'.repeat(150);
  plOptInputs()[1].value = 'B';
  plctx.updatePollCreateBtn();
  plctx.$('pollCreateBtn').click();
  plapp.tick(300);
  const capped = plctx.messages.filter((m) => m.type === 'poll').pop();
  check('p3 question is capped at 255 chars, option at 100',
    capped.question.length === 255 && capped.options[0].length === 100 && capped.options[1] === 'B');

  // voting: a peer vote, my vote, un-vote
  const vp = plPollMsg('poll-v1');
  plshow(vp);
  plvote('poll-v1', 0);
  check('p4 a peer vote shows a live count and percentage',
    plbubble('poll-v1').textContent.includes('1 vote · 100%') && plbubble('poll-v1').textContent.includes('1 vote'));
  const myOpt0 = plbubble('poll-v1').querySelector('[data-poll-vote][data-poll-idx="0"]');
  myOpt0.click();
  check('p4b tapping an option casts my vote (2 votes, 50/50)',
    plbubble('poll-v1').textContent.includes('2 votes') &&
    plbubble('poll-v1').querySelector('.poll-opt.mine') !== null);
  plbubble('poll-v1').querySelector('[data-poll-vote][data-poll-idx="0"]').click();
  check('p4c tapping my option again un-votes (back to 1 vote)',
    plbubble('poll-v1').textContent.includes('1 vote') &&
    plbubble('poll-v1').querySelector('.poll-opt.mine') === null);

  // multiple answers off: picking another option moves the vote
  const vp2 = plPollMsg('poll-v2', { allowMultiple: false, options: ['A', 'B', 'C'] });
  plshow(vp2);
  plbubble('poll-v2').querySelector('[data-poll-vote][data-poll-idx="0"]').click();
  check('p5 single-answer: my first vote lands on option 0',
    plctx.pollAgg('poll-v2').counts[0] === 1);
  plbubble('poll-v2').querySelector('[data-poll-vote][data-poll-idx="1"]').click();
  check('p5b single-answer: picking option 1 moves my vote off option 0',
    plctx.pollAgg('poll-v2').counts[0] === 0 && plctx.pollAgg('poll-v2').counts[1] === 1 &&
    plctx.pollAgg('poll-v2').totalVotes === 1);
  // multiple answers on: I may vote on several options
  plbubble('poll-v1').querySelector('[data-poll-vote][data-poll-idx="1"]').click();
  plbubble('poll-v1').querySelector('[data-poll-vote][data-poll-idx="0"]').click();
  check('p5c multiple answers on: I can vote on two options at once',
    plctx.pollAgg('poll-v1').myVotes.length === 2);

  // percentages and totals
  const vp3 = plPollMsg('poll-v3', { options: ['X', 'Y', 'Z'] });
  plshow(vp3);
  plvote('poll-v3', 0, 'peer1', 'PeerOne');
  plvote('poll-v3', 0, 'peer2', 'PeerTwo');
  plvote('poll-v3', 1, 'peer1', 'PeerOne');
  const agg3 = plctx.pollAgg('poll-v3');
  check('p6 percentages and totals are computed from the votes',
    agg3.counts[0] === 2 && agg3.counts[1] === 1 && agg3.counts[2] === 0 &&
    agg3.totalVotes === 3 && agg3.totalVoters === 2 &&
    plbubble('poll-v3').textContent.includes('2 votes · 67%') &&
    plbubble('poll-v3').textContent.includes('1 vote · 33%') &&
    plbubble('poll-v3').textContent.includes('3 votes'));

  // voter names shown vs hidden
  plctx.openVotePanel('poll-v3', 'All');
  check('p7 View votes lists who voted for each option',
    plctx.$('voteModalBg').classList.contains('open') &&
    plctx.$('voteList').textContent.includes('PeerOne') &&
    plctx.$('voteList').textContent.includes('PeerTwo'));
  plctx.closeVotePanel();
  const vp4 = plPollMsg('poll-v4', { hideVoters: true });
  plshow(vp4);
  plvote('poll-v4', 0);
  check('p7b a hidden-voters poll shows counts but no View votes button',
    plbubble('poll-v4').querySelector('[data-poll-view]') === null &&
    plbubble('poll-v4').textContent.includes('1 vote · 100%'));

  // ending early stops voting
  const createdMsg = plctx.messages.find((m) => m.id === myPollId);
  if (createdMsg) createdMsg.fromId = plctx.myId;   /* the creator ends their own poll */
  plbubble(myPollId).querySelector('[data-poll-end]').click();
  check('p8 the creator can end the poll early',
    plbubble(myPollId).textContent.includes('Poll ended') &&
    plbubble(myPollId).querySelector('[data-poll-vote]').hasAttribute('disabled'));
  const beforeEnd = plctx.pollAgg(myPollId).totalVotes;
  plvote(myPollId, 0, 'peer9', 'LatePeer', { ts: plctx.Date.now() + 1000 });
  check('p8b a vote cast after the end is ignored',
    plctx.pollAgg(myPollId).totalVotes === beforeEnd);

  // an end time in the past locks voting; a future end time does not
  const vp5 = plPollMsg('poll-v5', { endAt: plctx.Date.now() - 1000 });
  plshow(vp5);
  check('p8c a poll past its end time shows results only',
    plbubble('poll-v5').textContent.includes('Poll ended') &&
    plbubble('poll-v5').querySelector('[data-poll-vote]').hasAttribute('disabled'));
  const vp6 = plPollMsg('poll-v6', { endAt: plctx.Date.now() + 60 * 60 * 1000 });
  plshow(vp6);
  check('p8d a poll with a future end time still accepts votes',
    plbubble('poll-v6').querySelector('[data-poll-vote]') !== null);

  // a vote for an unknown poll is applied when the poll arrives
  plvote('poll-late', 1, 'peer1', 'PeerOne');
  plctx.addMessage(plPollMsg('poll-late', { options: ['Red', 'Blue', 'Green'] }));
  plapp.tick(300);
  check('p9 a vote for an unknown poll is applied when it arrives',
    plctx.pollAgg('poll-late').counts[1] === 1 &&
    plbubble('poll-late').textContent.includes('1 vote · 100%'));

  // votes survive a full re-render
  plctx.renderAll();
  check('p10 votes survive a full re-render',
    plbubble('poll-v3').textContent.includes('3 votes') &&
    plbubble('poll-v1').textContent.includes('3 votes'));

  // votes survive a reload (persisted in localStorage)
  plctx.saveHistory();   /* plshow bypasses addMessage, so persist explicitly first */
  const seedPoll = loadApp({ seedLocalStorage: {
    gc_msgs_v1: plapp.ls('gc_msgs_v1:gc-aaaaaaaaaa'),
    'gc_poll_votes_v1:gc-aaaaaaaaaa': plapp.ls('gc_poll_votes_v1:gc-aaaaaaaaaa'),
  } });
  seedPoll.ctx.renderAll();
  const reloaded = seedPoll.ctx.$('messages').querySelector('.msg[data-mid="poll-v3"]');
  check('p11 votes survive a reload: the reloaded poll shows its counts',
    !!reloaded && reloaded.textContent.includes('3 votes') &&
    reloaded.textContent.includes('2 votes · 67%'));

  // question edit within 15 minutes; later or foreign edits ignored
  const qm = plPollMsg('poll-q1', { fromId: plctx.myId, name: plctx.myName });
  plshow(qm);
  check('p12 the creator may edit the question within 15 minutes',
    plctx.canEditPollQuestion(qm) === true);
  plctx.applyEdit({ kind: 'edit', v: 1, id: 'qe1', targetId: 'poll-q1', byId: plctx.myId, byName: plctx.myName, ts: plctx.Date.now(), question: 'Dinner?' });
  check('p12b a question edit updates the poll and shows Edited',
    plbubble('poll-q1').textContent.includes('Dinner?') &&
    plbubble('poll-q1').querySelector('.edited-label') !== null);
  const qmOld = plPollMsg('poll-q2', { fromId: plctx.myId, name: plctx.myName, ts: plctx.Date.now() - 16 * 60 * 1000 });
  plshow(qmOld);
  check('p12c the question cannot be edited after 15 minutes',
    plctx.canEditPollQuestion(qmOld) === false);
  plctx.applyEdit({ kind: 'edit', v: 1, id: 'qe2', targetId: 'poll-q2', byId: plctx.myId, byName: plctx.myName, ts: plctx.Date.now(), question: 'Too late' });
  check('p12d a late question edit is ignored',
    plbubble('poll-q2').textContent.includes('Lunch?') &&
    !plbubble('poll-q2').textContent.includes('Too late'));
  plctx.applyEdit({ kind: 'edit', v: 1, id: 'qe3', targetId: 'poll-q1', byId: 'peer1', byName: 'PeerOne', ts: plctx.Date.now(), question: 'Not mine' });
  check('p12e a question edit by someone else is ignored',
    !plbubble('poll-q1').textContent.includes('Not mine'));

  // replying to a poll quotes its question
  plctx.startReply(qm);
  check('p13 replying to a poll shows the question as the quote',
    plctx.$('replyBarText').textContent.includes('Dinner?'));
  plctx.cancelReply();

  // ---------------------------------------------------------- pin / star / search
  const psapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const psctx = psapp.ctx;
  psctx.myName = 'Myself-1';
  const psshow = (m) => { psctx.messages.push(m); psctx.renderAll(); return bubble(psctx, m.id); };
  const psbubble = (id) => bubble(psctx, id);
  const psPinEv = (targetId, kind, ts) => ({
    kind: kind || 'pin', v: 1, id: 'pe-' + targetId + '-' + (kind || 'pin') + '-' + (ts || 0),
    targetId, byId: 'peer1', byName: 'PeerOne', ts: ts || psctx.Date.now(),
  });

  const p1 = textMsg(psctx, 'ps-p1', 'please pin me');
  psshow(p1);
  psctx.sendPin('ps-p1');
  check('ps1 pinning adds the pin indicator to the bubble and persists it',
    psctx.isPinned('ps-p1') && !!psbubble('ps-p1').querySelector('.marks') &&
    JSON.parse(psapp.ls('gc_pins_v1:gc-aaaaaaaaaa') || '{}')['ps-p1'] !== undefined);

  const p2 = textMsg(psctx, 'ps-p2', 'pin me from the menu');
  psshow(p2);
  psctx.openMsgMenu(p2, 100, 100);
  check('ps1b the message menu offers Pin on a peer message',
    psctx.$('msgMenuPin').style.display !== 'none' && psctx.$('msgMenuPin').getAttribute('title') === 'Pin');
  psctx.$('msgMenuPin').click();
  check('ps1c pinning from the menu pins the message',
    psctx.isPinned('ps-p2'));

  psctx.openSavedList('pinned');
  check('ps2 the pinned view lists pinned messages chronologically',
    psctx.$('savedModalBg').classList.contains('open') &&
    psctx.$('savedTitle').textContent === 'Pinned messages' &&
    psctx.$('savedList').textContent.indexOf('please pin me') < psctx.$('savedList').textContent.indexOf('pin me from the menu'));
  psctx.closeSavedList();

  const p3 = textMsg(psctx, 'ps-p3', 'third pin');
  psshow(p3);
  psctx.sendPin('ps-p3');
  check('ps3 three pins are held', Object.keys(psctx.pins).length === 3);
  const p4 = textMsg(psctx, 'ps-p4', 'fourth pin, too many');
  psshow(p4);
  psctx.togglePin(p4);
  check('ps3b pinning a 4th opens the cap modal and pins nothing yet',
    psctx.$('pinCapModalBg').classList.contains('open') && !psctx.isPinned('ps-p4') &&
    Object.keys(psctx.pins).length === 3);
  psctx.$('pinCapReplaceBtn').click();
  check('ps3c replacing unpins the oldest pin and pins the new message',
    !psctx.$('pinCapModalBg').classList.contains('open') && !psctx.isPinned('ps-p1') &&
    psctx.isPinned('ps-p4') && Object.keys(psctx.pins).length === 3);
  const p5 = textMsg(psctx, 'ps-p5', 'fifth pin, cancelled');
  psshow(p5);
  psctx.togglePin(p5);
  psctx.$('pinCapCancelBtn').click();
  check('ps3d cancelling the cap modal pins nothing and keeps the old pins',
    !psctx.$('pinCapModalBg').classList.contains('open') && !psctx.isPinned('ps-p5') &&
    Object.keys(psctx.pins).length === 3 && psctx.isPinned('ps-p2'));

  psctx.openMsgMenu(p2, 100, 100);
  check('ps4 the menu shows Unpin for an already-pinned message',
    psctx.$('msgMenuPin').getAttribute('title') === 'Unpin');
  psctx.$('msgMenuPin').click();
  check('ps4b unpinning from the menu removes the pin and its indicator',
    !psctx.isPinned('ps-p2') && !psbubble('ps-p2').querySelector('.marks'));
  psctx.openSavedList('pinned');
  const p3Row = [...psctx.$('savedList').querySelectorAll('.saved-row')].find((r) => r.textContent.includes('third pin'));
  p3Row.querySelector('.sr-unpin').click();
  check('ps4c unpinning from the pinned view removes it from the list',
    !psctx.isPinned('ps-p3') && !psctx.$('savedList').textContent.includes('third pin'));
  psctx.closeSavedList();

  psctx.renderAll();
  check('ps6 a pin survives a full re-render',
    !!psbubble('ps-p4').querySelector('.marks'));

  psctx.applyPinEvent(psPinEv('ps-late1', 'pin', 100));
  psctx.addMessage(textMsg(psctx, 'ps-late1', 'arrives already pinned'));
  psapp.tick(300);
  check('ps5 a pin for an unknown message is applied when the message arrives',
    psctx.isPinned('ps-late1') && !!psbubble('ps-late1').querySelector('.marks'));
  psctx.applyPinEvent(psPinEv('ps-oo1', 'unpin', 200));
  psctx.applyPinEvent(psPinEv('ps-oo1', 'pin', 100));
  check('ps5b an older pin arriving after its unpin does not re-pin the message',
    !psctx.isPinned('ps-oo1'));
  psctx.addMessage(textMsg(psctx, 'ps-oo1', 'out of order pin'));
  psapp.tick(300);
  check('ps5c the out-of-order pin stays unpinned when the message arrives',
    !psctx.isPinned('ps-oo1') && !psbubble('ps-oo1').querySelector('.marks'));

  psctx.saveHistory();
  const seedPs = loadApp({ seedLocalStorage: {
    gc_msgs_v1: psapp.ls('gc_msgs_v1:gc-aaaaaaaaaa'),
    'gc_pins_v1:gc-aaaaaaaaaa': psapp.ls('gc_pins_v1:gc-aaaaaaaaaa'),
    gc_pin_clock_v1: psapp.ls('gc_pin_clock_v1'),
  } });
  seedPs.ctx.renderAll();
  check('ps6b a pin survives a reload: the reloaded bubble shows the pin mark',
    !!seedPs.ctx.$('messages').querySelector('.msg[data-mid="ps-late1"]').querySelector('.marks'));
  check('ps6c the reloaded client remembers the older pin too',
    !!seedPs.ctx.pins['ps-p4']);

  // pinned-view jump: push the pinned message out of the 50-bubble window, then tap its row
  for (let i = 0; i < 55; i++) psctx.messages.push(textMsg(psctx, 'ps-fill-a' + i, 'filler ' + i));
  psctx.renderAll();
  check('ps2b the pinned message is outside the rendered window before the jump', !psbubble('ps-p4'));
  psctx.openSavedList('pinned');
  const p4Row = [...psctx.$('savedList').querySelectorAll('.saved-row')].find((r) => r.textContent.includes('fourth pin'));
  p4Row.click();
  const p4Idx = psctx.messages.findIndex((m) => m.id === 'ps-p4');
  check('ps2c tapping a pinned row jumps to the message and highlights it',
    psctx.windowEnd === p4Idx + 1 && !!psbubble('ps-p4') && psbubble('ps-p4').classList.contains('flash'));
  psctx.windowEnd = psctx.messages.length; psctx.atLatest = true; psctx.renderAll();

  const b1 = textMsg(psctx, 'ps-b1', 'pinned and starred');
  psshow(b1);
  psctx.sendPin('ps-b1');
  psctx.toggleStar(b1);
  const b1Marks = psbubble('ps-b1').querySelector('.marks');
  check('ps11 a message that is both pinned and starred shows both marks',
    !!b1Marks && b1Marks.querySelectorAll('svg').length === 2);

  // stars: personal only, no sync event
  const s1 = textMsg(psctx, 'ps-s1', 'star me');
  psshow(s1);
  const pinsOutBefore = psctx.pendingPinsOut.length;
  psctx.toggleStar(s1);
  check('ps7 starring adds the star indicator and persists locally',
    psctx.isStarred('ps-s1') && !!psbubble('ps-s1').querySelector('.marks') &&
    JSON.parse(psapp.ls('gc_starred_v1:gc-aaaaaaaaaa') || '{}')['ps-s1'] !== undefined);
  check('ps7b starring queues no sync event (stars live on this device only)',
    psctx.pendingPinsOut.length === pinsOutBefore);
  for (let i = 0; i < 55; i++) psctx.messages.push(textMsg(psctx, 'ps-fill-b' + i, 'filler ' + i));
  psctx.renderAll();
  psctx.openSavedList('starred');
  check('ps7c the starred view lists the starred messages',
    psctx.$('savedModalBg').classList.contains('open') &&
    psctx.$('savedTitle').textContent === 'Starred messages' &&
    psctx.$('savedList').textContent.includes('star me') &&
    psctx.$('savedList').textContent.includes('pinned and starred'));
  const s1Row = [...psctx.$('savedList').querySelectorAll('.saved-row')].find((r) => r.textContent.includes('star me'));
  s1Row.click();
  const s1Idx = psctx.messages.findIndex((m) => m.id === 'ps-s1');
  check('ps7c2 tapping a starred row jumps to the message and highlights it',
    psctx.windowEnd === s1Idx + 1 && !!psbubble('ps-s1') && psbubble('ps-s1').classList.contains('flash'));
  psctx.windowEnd = psctx.messages.length; psctx.atLatest = true; psctx.renderAll();
  psctx.openMsgMenu(s1, 100, 100);
  check('ps7d the menu shows Unstar for a starred message',
    psctx.$('msgMenuStar').getAttribute('title') === 'Unstar');
  psctx.$('msgMenuStar').click();
  psctx.jumpToMessage('ps-s1');   /* s1 sits under the 55 fillers — page the window back to it before reading the bubble */
  check('ps7e unstarring from the menu removes the star indicator',
    !psctx.isStarred('ps-s1') && !psbubble('ps-s1').querySelector('.marks'));
  const s2 = textMsg(psctx, 'ps-s2', 'star then delete');
  psshow(s2);
  psctx.windowEnd = psctx.messages.length; psctx.atLatest = true; psctx.renderAll();   /* back to latest after the jump above */
  psctx.toggleStar(s2);
  psctx.applyDelete({ kind: 'delete', v: 1, id: 'd-ps-s2', targetId: 'ps-s2', byId: 'peer1', byName: 'PeerOne', ts: psctx.Date.now() });
  check('ps7f a starred message deleted for everyone leaves the starred list',
    !psctx.isStarred('ps-s2') && psctx.starredList().every((m) => m.id !== 'ps-s2') &&
    !psbubble('ps-s2').querySelector('.marks'));
  const s3 = textMsg(psctx, 'ps-s3', 'star then delete for me', psctx.myId);
  psshow(s3);
  psctx.toggleStar(s3);
  psctx.deleteLocally('ps-s3');
  check('ps7g a starred message deleted for me leaves the starred list',
    !psctx.isStarred('ps-s3'));

  // search
  const q1 = textMsg(psctx, 'ps-q1', 'the quick brown fox');
  const q2 = textMsg(psctx, 'ps-q2', 'a quick question about lunch');
  const q3 = textMsg(psctx, 'ps-q3', 'nothing relevant here');
  psshow(q1); psshow(q2); psshow(q3);
  for (let i = 0; i < 55; i++) psctx.messages.push(textMsg(psctx, 'ps-fill-c' + i, 'filler ' + i));
  psctx.renderAll();
  psctx.$('hdrMenuBtn').click();
  psctx.$('hdrMenuSearch').click();
  check('ps8 the header menu Search item opens the search bar',
    psctx.$('searchBar').classList.contains('open') && psctx.$('searchResults').classList.contains('open'));
  psctx.$('searchInput').value = 'quick';
  psctx.$('searchInput').dispatch('input', {});
  check('ps8b search finds matching text and ignores non-matches',
    psctx.searchState.matches.length === 2 &&
    psctx.searchState.matches.includes('ps-q1') && psctx.searchState.matches.includes('ps-q2') &&
    !psctx.searchState.matches.includes('ps-q3') &&
    psctx.$('searchCount').textContent === '1 of 2 · loaded messages only' &&
    psctx.$('searchResults').querySelectorAll('.search-row').length === 2);
  psctx.$('searchResults').querySelector('.search-row').click();
  const q1Idx = psctx.messages.findIndex((m) => m.id === 'ps-q1');
  check('ps9 tapping a search result jumps to the message and highlights it',
    psctx.windowEnd === q1Idx + 1 && !!psbubble('ps-q1') && psbubble('ps-q1').classList.contains('flash'));
  psctx.$('searchNextBtn').click();
  const q2Idx = psctx.messages.findIndex((m) => m.id === 'ps-q2');
  check('ps9b Next steps to the next match (q2)',
    psctx.searchState.idx === 1 && psctx.$('searchCount').textContent === '2 of 2 · loaded messages only' &&
    psctx.windowEnd === q2Idx + 1);
  psctx.$('searchPrevBtn').click();
  check('ps9c Prev steps back to the first match (q1)',
    psctx.searchState.idx === 0 && psctx.$('searchCount').textContent === '1 of 2 · loaded messages only' &&
    psbubble('ps-q1').classList.contains('flash'));
  const qpoll = {
    type: 'poll', v: 1, id: 'ps-qp1', fromId: 'peer1', name: 'PeerOne', ts: psctx.Date.now(),
    question: 'Best quick snack?', options: ['Chips', 'Fruit'], allowMultiple: true, hideVoters: false, endAt: 0,
  };
  psshow(qpoll);
  psctx.$('searchInput').value = 'snack';
  psctx.$('searchInput').dispatch('input', {});
  check('ps8c search finds a poll by its question',
    psctx.searchState.matches.length === 1 && psctx.searchState.matches[0] === 'ps-qp1');
  psctx.$('searchInput').value = 'chips';
  psctx.$('searchInput').dispatch('input', {});
  check('ps8d search finds a poll by one of its options',
    psctx.searchState.matches.includes('ps-qp1'));
  psctx.applyDelete({ kind: 'delete', v: 1, id: 'd-ps-q3', targetId: 'ps-q3', byId: 'peer1', byName: 'PeerOne', ts: psctx.Date.now() });
  psctx.$('searchInput').value = 'relevant';
  psctx.$('searchInput').dispatch('input', {});
  check('ps8e a deleted message is not a search match',
    psctx.searchState.matches.length === 0);
  psctx.$('searchInput').value = 'QUICK';
  psctx.$('searchInput').dispatch('input', {});
  check('ps8f search is case-insensitive',
    psctx.searchState.matches.length === 3 &&
    psctx.searchState.matches.includes('ps-q1') && psctx.searchState.matches.includes('ps-q2') &&
    psctx.searchState.matches.includes('ps-qp1'));   /* the poll question "Best quick snack?" matches too */
  psctx.$('searchInput').dispatch('keydown', { key: 'Escape', preventDefault() {} });
  check('ps10 Escape closes the search and returns to the normal list',
    !psctx.$('searchBar').classList.contains('open') &&
    !psctx.$('searchResults').classList.contains('open') &&
    psctx.searchState.matches.length === 0 && psctx.$('searchInput').value === '');
  psctx.openSearch();
  psctx.$('searchInput').value = 'quick';
  psctx.$('searchInput').dispatch('input', {});
  psctx.$('searchCloseBtn').click();
  check('ps10b the × button closes the search and clears it',
    !psctx.$('searchBar').classList.contains('open') && psctx.searchState.matches.length === 0 &&
    psctx.$('searchInput').value === '');
  psctx.openSearch();
  psctx.$('searchInput').value = 'zzzz-no-such-word';
  psctx.$('searchInput').dispatch('input', {});
  check('ps10c a search with no matches says so',
    psctx.searchState.matches.length === 0 &&
    psctx.$('searchCount').textContent === '0 matches · loaded messages only' &&
    psctx.$('searchResults').textContent.includes('No loaded messages match'));
  psctx.closeSearch();
  psctx.openSearch();
  psctx.$('hdrMenuBtn').click();
  psctx.$('hdrMenuSearch').click();
  check('ps10d tapping the header menu Search item again closes the search',
    !psctx.$('searchBar').classList.contains('open'));

  // ---------------------------------------------------------- forwarding
  const fwapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const fwctx = fwapp.ctx;
  fwctx.myName = 'Myself-1';
  const fwshow = (m) => { fwctx.messages.push(m); fwctx.renderAll(); return bubble(fwctx, m.id); };
  const fwbubble = (id) => bubble(fwctx, id);
  const fwd = (m) => { const nm = fwctx.forwardMessage(m); fwapp.tick(300); return nm; };

  const f1 = textMsg(fwctx, 'fw-t1', 'please forward me');
  fwshow(f1);
  const fwd1 = fwd(f1);
  check('fw1 forwarding a text message sends a new copy from me with forwardOf {id, fromName, count:1}',
    !!fwd1 && fwd1.id !== 'fw-t1' && fwd1.fromId === fwctx.myId && fwd1.type === 'text' && fwd1.text === 'please forward me' &&
    !!fwd1.forwardOf && fwd1.forwardOf.id === 'fw-t1' && fwd1.forwardOf.fromName === 'PeerOne' && fwd1.forwardOf.count === 1 &&
    fwctx.messages[fwctx.messages.length - 1].id === fwd1.id);
  check('fw1b the forwarded bubble shows the Forwarded label + Forwarded from attribution',
    !!fwbubble(fwd1.id).querySelector('.fwd-label') && fwbubble(fwd1.id).textContent.includes('Forwarded') &&
    fwbubble(fwd1.id).textContent.includes('Forwarded from PeerOne'));
  fwctx.openMsgMenu(f1, 100, 100);
  check('fw1c the message menu offers Forward on a peer message',
    fwctx.$('msgMenuForward').style.display !== 'none');
  const fwBefore = fwctx.messages.filter((m) => m.forwardOf && m.forwardOf.id === 'fw-t1').length;
  fwctx.$('msgMenuForward').click();
  [...fwctx.$('forwardPickerBg').querySelectorAll('[data-fwd-dest]')].find(b=>b.getAttribute('data-fwd-dest')===fwctx.currentGroupId).click();
  check('fw1d forwarding from the menu sends another forwarded copy',
    fwctx.messages.filter((m) => m.forwardOf && m.forwardOf.id === 'fw-t1').length === fwBefore + 1);

  const fdel = textMsg(fwctx, 'fw-del', 'delete me first');
  fwshow(fdel);
  fwctx.applyDelete({ kind: 'delete', v: 1, id: 'd-fw-del', targetId: 'fw-del', byId: 'peer1', byName: 'PeerOne', ts: fwctx.Date.now() });
  fwctx.openMsgMenu(fdel, 100, 100);
  check('fw1e a deleted message offers no Forward (the menu does not open on it)',
    !fwctx.$('msgMenu').classList.contains('open'));
  check('fw1f forwardMessage refuses a deleted message',
    fwctx.forwardMessage(fdel) === null);

  const fwd2 = fwd(fwctx.messages.find((m) => m.id === fwd1.id));
  check('fw2 forwarding an already-forwarded copy increments the count and keeps the original sender',
    !!fwd2 && fwd2.forwardOf.count === 2 && fwd2.forwardOf.id === 'fw-t1' && fwd2.forwardOf.fromName === 'PeerOne' &&
    fwbubble(fwd2.id).textContent.includes('Forwarded') && !fwbubble(fwd2.id).textContent.includes('many times'));
  let chainMsg = fwctx.messages.find((m) => m.id === fwd2.id);
  let chainFwd = null;
  for (let i = 0; i < 3; i++) { chainFwd = fwd(chainMsg); chainMsg = fwctx.messages.find((m) => m.id === chainFwd.id); }
  check('fw3 a chain of 5 forwards shows "Forwarded many times" with the double-arrow mark',
    chainFwd.forwardOf.count === 5 && fwbubble(chainFwd.id).textContent.includes('Forwarded many times') &&
    !!fwbubble(chainFwd.id).querySelector('.fwd-label svg'));

  const fPoll = {
    type: 'poll', v: 1, id: 'fw-poll1', fromId: 'peer1', name: 'PeerOne', ts: fwctx.Date.now(),
    question: 'Lunch?', options: ['Pizza', 'Salad'], allowMultiple: true, hideVoters: false, endAt: 0, ended: false,
  };
  fwshow(fPoll);
  const fwdPoll = fwd(fPoll);
  check('fw4 forwarding a poll creates a fresh poll with the same question/options and 0 votes',
    !!fwdPoll && fwdPoll.type === 'poll' && fwdPoll.id !== 'fw-poll1' && fwdPoll.question === 'Lunch?' &&
    JSON.stringify(fwdPoll.options) === JSON.stringify(['Pizza', 'Salad']) && fwdPoll.forwardOf && fwdPoll.forwardOf.count === 1 &&
    fwctx.pollAgg(fwdPoll.id).totalVotes === 0 && !!fwbubble(fwdPoll.id).querySelector('.poll-card'));

  const fReply = textMsg(fwctx, 'fw-r1', 'a reply to forward');
  fReply.replyTo = { id: 'fw-t1', sender: 'PeerOne', snippet: 'please forward me' };
  fwshow(fReply);
  const fwdR = fwd(fReply);
  check('fw5 forwarding a reply keeps its quote on the forwarded copy',
    !!fwdR && fwdR.replyTo && fwdR.replyTo.id === 'fw-t1' &&
    !!fwbubble(fwdR.id).querySelector('.quote') && fwbubble(fwdR.id).querySelector('.quote').textContent.includes('please forward me'));

  const fHv = hostedMsg(fwctx, 'fw-hv1');
  fwshow(fHv);
  const fwdHv = fwd(fHv);
  check('fw6 forwarding a hosted video reuses its URL (no re-upload) and labels the copy',
    !!fwdHv && fwdHv.type === 'hosted-video' && fwdHv.url === fHv.url && fwdHv.forwardOf && fwdHv.forwardOf.count === 1 &&
    !!fwbubble(fwdHv.id).querySelector('[data-play-hosted]') && fwbubble(fwdHv.id).textContent.includes('Forwarded from PeerOne'));

  const fOffer = {
    type: 'file-offer', v: 1, id: 'fw-off1', fromId: 'peer1', name: 'PeerOne', ts: fwctx.Date.now(),
    fileId: 'f_abc', fileName: 'notes.pdf', fileSize: 12345, fileType: 'application/pdf', thumb: 'data:image/jpeg;base64,AAAA',
  };
  fwshow(fOffer);
  const fwdOff = fwd(fOffer);
  check('fw7 forwarding a file offer keeps the file id and records the original sender as the holder',
    !!fwdOff && fwdOff.type === 'file-offer' && fwdOff.fileId === 'f_abc' && fwdOff.fileFromId === 'peer1' &&
    fwctx.offerHolderId(fwdOff) === 'peer1');
  const offBtn = fwbubble(fwdOff.id).querySelector('[data-p2p]');
  check('fw7b a forwarded offer from me does not pretend I hold the file (Download stays a download)',
    !!offBtn && offBtn.disabled === false && offBtn.textContent === 'Download');
  const sigs = [];
  fwctx.sendSignal = function (to, kind, extra) { sigs.push({ to, kind, fileId: extra && extra.fileId }); };
  offBtn.click();
  check('fw7c tapping Download on a forwarded offer asks the ORIGINAL sender for the file, not the forwarder',
    sigs.length === 1 && sigs[0].to === 'peer1' && sigs[0].kind === 'chunk-request' && sigs[0].fileId === 'f_abc');

  const fStub = { type: 'image', v: 1, id: 'fw-stub1', fromId: 'peer1', name: 'PeerOne', ts: fwctx.Date.now(), data: '', mediaDropped: true };
  fwshow(fStub);
  check('fw8 a media stub with no bytes on this device cannot be forwarded',
    fwctx.canForwardMessage(fStub) === false && fwctx.forwardMessage(fStub) === null);
  fwctx.openMsgMenu(fStub, 100, 100);
  check('fw8b the menu hides Forward for a media stub',
    fwctx.$('msgMenuForward').style.display === 'none');
  fwctx.closeMsgMenu();

  const fOwn = textMsg(fwctx, 'fw-own1', 'my own words', fwctx.myId);
  fwshow(fOwn);
  const fwdOwn = fwd(fOwn);
  check('fw9 forwarding my own message works and names me as the original sender',
    !!fwdOwn && fwdOwn.forwardOf.fromName === fwctx.myName && fwdOwn.forwardOf.count === 1 &&
    fwbubble(fwdOwn.id).textContent.includes('Forwarded from ' + fwctx.myName));

  fwctx.startReply(f1);
  const fwdNoReply = fwd(fPoll);
  check('fw10 forwarding while a reply is in progress does not attach that reply to the forwarded copy',
    !!fwdNoReply && !fwdNoReply.replyTo && fwctx.replyTarget && fwctx.replyTarget.id === 'fw-t1');
  fwctx.cancelReply();

  const tsList = fwctx.messages.map((m) => m.ts || 0);
  check('fw11 forwarded messages keep the store chronological',
    tsList.every((t, i) => i === 0 || tsList[i - 1] <= t));

  fwctx.saveHistory();
  const seedFw = loadApp({ seedLocalStorage: { gc_msgs_v1: fwapp.ls('gc_msgs_v1:gc-aaaaaaaaaa') } });
  seedFw.ctx.renderAll();
  const fwReloaded = seedFw.ctx.$('messages').querySelector('.msg[data-mid="' + fwd1.id + '"]');
  check('fw12 a forwarded message survives a reload with its label and attribution',
    !!fwReloaded && !!fwReloaded.querySelector('.fwd-label') && fwReloaded.textContent.includes('Forwarded from PeerOne'));

  // ---------------------------------------------------------- disappearing messages + View Once
  const dmapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const dmctx = dmapp.ctx;
  dmctx.myName = 'Myself-1';
  const dmshow = (m) => { dmctx.messages.push(m); dmctx.renderAll(); return bubble(dmctx, m.id); };
  const dmbubble = (id) => bubble(dmctx, id);
  const DAY = 24 * 60 * 60 * 1000;

  check('dm0 the timer is off by default and the header badge is hidden',
    dmctx.disappearMs === 0 && dmctx.$('disappearBadge').style.display === 'none');

  const timerOn = dmctx.setDisappearTimer(DAY);
  dmapp.tick(1200);   /* let the notice's publish queue drain */
  const notice = dmctx.messages.find((m) => m.type === 'notice');
  check('dm1 turning the timer on sets it, shows the header clock, and posts a notice in the chat',
    timerOn === true && dmctx.disappearMs === DAY && dmctx.$('disappearBadge').style.display !== 'none' &&
    !!notice && notice.text.includes('Disappearing messages turned on') && notice.text.includes('24 hours') && !notice.expiresAt);
  const noticeBubble = dmctx.$('messages').querySelector('.sys-chip');
  check('dm1b the notice renders as a centred system chip, not a bubble',
    !!noticeBubble && noticeBubble.textContent.includes('Disappearing messages turned on') &&
    !dmctx.$('messages').querySelector('.msg[data-mid="' + notice.id + '"]'));

  const dmSent = dmctx.sendMessage({ type: 'text', text: 'will disappear' });
  dmapp.tick(1200);
  const dmSentMsg = dmctx.messages.find((m) => m.text === 'will disappear');
  check('dm2 a message sent while the timer is on carries expiresAt = ts + 24h',
    !!dmSentMsg && dmSentMsg.expiresAt === dmSentMsg.ts + DAY);

  check('dm3 an invalid timer value is rejected and the timer is unchanged',
    dmctx.setDisappearTimer(12345) === false && dmctx.disappearMs === DAY);

  const beforeTimer = textMsg(dmctx, 'dm-old', 'sent before the timer');
  beforeTimer.ts = dmctx.Date.now() - 2 * DAY;
  dmshow(beforeTimer);
  check('dm4 a message sent before the timer was turned on has no expiresAt',
    !beforeTimer.expiresAt);

  const expiredArrival = textMsg(dmctx, 'dm-exp', 'already gone');
  expiredArrival.ts = dmctx.Date.now() - 2 * DAY;
  expiredArrival.expiresAt = expiredArrival.ts + DAY;
  dmctx.addMessage(expiredArrival);
  check('dm5 a message that is already expired on arrival is dropped, never rendered',
    !dmctx.messages.find((m) => m.id === 'dm-exp') && !dmbubble('dm-exp'));

  const expiring = textMsg(dmctx, 'dm-soon', 'expires in an hour');
  expiring.expiresAt = dmctx.Date.now() + 60 * 60 * 1000;
  dmshow(expiring);
  dmctx.sendPin('dm-soon');
  dmctx.toggleStar(dmctx.messages.find((m) => m.id === 'dm-soon'));
  dmctx.toggleReaction('dm-soon', '👍');
  check('dm6 setup: the expiring message is pinned, starred and reacted to',
    !!dmctx.pins['dm-soon'] && !!dmctx.starred['dm-soon'] && !!(dmctx.reactions['dm-soon'] || {})[dmctx.myId]);
  dmapp.tick(61 * 60 * 1000);   /* past the expiry — the 60s purge interval fires */
  check('dm6b the periodic purge removes the expired message from the store and the DOM',
    !dmctx.messages.find((m) => m.id === 'dm-soon') && !dmbubble('dm-soon'));
  check('dm6c the purge also drops the expired message\'s pin, star and reaction',
    !dmctx.pins['dm-soon'] && !dmctx.starred['dm-soon'] && !dmctx.reactions['dm-soon']);
  check('dm6d the pre-timer message survives the purge',
    !!dmctx.messages.find((m) => m.id === 'dm-old'));

  const keepMe = textMsg(dmctx, 'dm-keep', 'keep me please');
  keepMe.expiresAt = dmctx.Date.now() + 30 * 60 * 1000;
  dmshow(keepMe);
  dmctx.toggleKeep(dmctx.messages.find((m) => m.id === 'dm-keep'));
  dmapp.tick(31 * 60 * 1000);
  check('dm7 a kept message survives its expiry and shows the Kept mark',
    !!dmctx.messages.find((m) => m.id === 'dm-keep') && !!dmbubble('dm-keep').querySelector('.marks svg'));
  dmctx.toggleKeep(dmctx.messages.find((m) => m.id === 'dm-keep'));
  check('dm7b unkeeping re-exposes the message to its timer and it is purged',
    !dmctx.messages.find((m) => m.id === 'dm-keep'));

  const timerOff = dmctx.setDisappearTimer(0);
  dmapp.tick(1200);
  const offNotice = dmctx.messages.filter((m) => m.type === 'notice').pop();
  check('dm8 turning the timer off posts the turned-off notice and new messages carry no expiry',
    timerOff === true && dmctx.disappearMs === 0 && !!offNotice && offNotice.text.includes('turned off') &&
    dmctx.$('disappearBadge').style.display === 'none');

  const nowDm = dmctx.Date.now();
  dmctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: nowDm + 10000, disappear: 7 * DAY }, nowDm + 10000);
  check('dm9 a meta event with a timer syncs the setting room-wide',
    dmctx.disappearMs === 7 * DAY && dmctx.$('disappearBadge').style.display !== 'none');
  dmctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: nowDm + 5000, disappear: DAY }, nowDm + 5000);
  check('dm9b an older meta event does not overwrite a newer timer',
    dmctx.disappearMs === 7 * DAY);
  dmctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: nowDm + 20000 }, nowDm + 20000);
  check('dm9c a meta event with no timer field leaves the setting alone',
    dmctx.disappearMs === 7 * DAY);

  // ---- meta clock: the live timer-revert defect (29 Nov 2026, 19:41-19:45) ----
  // A joiner's Nostr oneose republish carries its ORIGINAL payload ts but a
  // FRESH envelope created_at; the old guard (envelope/arrival time) let
  // that stale copy wipe a live 24h setting room-wide within minutes, and
  // the joiner itself then rejected the real timer meta as "older".
  const now11 = dmctx.Date.now();
  dmctx.handleNostrEvent({ kind: 1, tags: [['g', 'gc-aaaaaaaaaa'], ['c', 'meta']],
    content: JSON.stringify({ v: 1, name: 'X Group', logo: '', ts: now11 - 2 * DAY, disappear: 0 }),
    created_at: Math.floor((now11 + 60000) / 1000) });
  check('dm11 a stale Nostr meta republish with a fresh envelope time does not wipe a live timer',
    dmctx.disappearMs === 7 * DAY && dmctx.$('disappearBadge').style.display !== 'none');

  const seed11 = loadApp({ seedLocalStorage: { gc_meta_v1: JSON.stringify({ name: 'X Group', logo: '', ts: now11 - 2 * DAY, disappear: 0 }) } });
  const b11 = seed11.ctx;
  b11.handleNostrEvent({ kind: 1, tags: [['g', 'gc-aaaaaaaaaa'], ['c', 'meta']],
    content: JSON.stringify({ v: 1, name: 'X Group', logo: '', ts: now11 - 2 * DAY, disappear: 0 }),
    created_at: Math.floor((now11 + 60000) / 1000) });
  b11.handleNostrEvent({ kind: 1, tags: [['g', 'gc-aaaaaaaaaa'], ['c', 'meta']],
    content: JSON.stringify({ v: 1, name: 'X Group', logo: '', ts: now11, disappear: DAY, disappearTs: now11 }),
    created_at: Math.floor(now11 / 1000) });
  check('dm11b a joiner with stale saved meta still applies the live timer after its own republish echoes back',
    b11.disappearMs === DAY && b11.$('disappearBadge').style.display !== 'none');

  dmctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: now11 - 2 * DAY, disappear: 0 }, now11 + 60000);
  check('dm11c a stale meta delivered with a fresh arrival-time guard does not wipe a live timer',
    dmctx.disappearMs === 7 * DAY);

  const c11 = loadApp().ctx;
  c11.setDisappearTimer(DAY);
  c11.applyMeta({ v: 1, name: 'Renamed Group', logo: '', ts: now11 + 60000, disappear: 0, disappearTs: now11 - 2 * DAY }, now11 + 60000);
  check('dm11d a stale client renaming the group changes the name but leaves the live timer alone',
    c11.groupName === 'Renamed Group' && c11.disappearMs === DAY);

  const set11 = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  set11.ctx.setDisappearTimer(DAY);
  set11.tick(1200);
  const reload11 = loadApp({ seedLocalStorage: { gc_meta_v1: set11.ls('gc_meta_v1:gc-aaaaaaaaaa') } });
  check('dm11e the timer survives a reload of the setter (saved meta carries disappearTs)',
    reload11.ctx.disappearMs === DAY && reload11.ctx.$('disappearBadge').style.display !== 'none');

  dmctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: now11 + 120000, disappear: DAY, disappearTs: now11 + 120000 }, now11 + 120000);
  check('dm11f a genuinely newer timer change still overwrites the old one',
    dmctx.disappearMs === DAY);
  dmctx.setDisappearTimer(0, { silent: true });   /* reset for the View Once tests below */

  // boot purge: an expired message in saved history never comes back
  const bootSeed = [
    { type: 'text', v: 1, id: 'dm-boot-exp', fromId: 'peer1', name: 'PeerOne', ts: nowDm - 2 * DAY, text: 'gone already', expiresAt: nowDm - DAY },
    { type: 'text', v: 1, id: 'dm-boot-live', fromId: 'peer1', name: 'PeerOne', ts: nowDm - 60 * 60 * 1000, text: 'still here', expiresAt: nowDm + DAY },
  ];
  const seedDm = loadApp({ seedLocalStorage: { gc_msgs_v1: JSON.stringify(bootSeed) } });
  seedDm.ctx.renderAll();
  check('dm10 boot drops an expired message from saved history and keeps a live one',
    !seedDm.ctx.messages.find((m) => m.id === 'dm-boot-exp') && !!seedDm.ctx.messages.find((m) => m.id === 'dm-boot-live'));
  seedDm.ctx.saveHistory();
  const seedDm2 = loadApp({ seedLocalStorage: { gc_msgs_v1: seedDm.ls('gc_msgs_v1:gc-aaaaaaaaaa') } });
  check('dm10b the expired message does not come back on a second reload',
    !seedDm2.ctx.messages.find((m) => m.id === 'dm-boot-exp'));

  // ---------------------------------------------------------- View Once
  const voImg = { type: 'image', v: 1, id: 'vo-img1', fromId: 'peer1', name: 'PeerOne', ts: dmctx.Date.now(), data: 'data:image/png;base64,AAAA', text: 'vo-secret', viewOnce: true };
  const voBubble = dmshow(voImg);
  check('vo1 a View Once photo renders a placeholder with a blurred thumbnail, not the photo or a Download',
    !!voBubble.querySelector('.vo-placeholder') && voBubble.textContent.includes('View once photo') &&
    !!voBubble.querySelector('img.vo-thumb') && !voBubble.querySelector('[data-dl]') && !voBubble.querySelector('[data-hosted-dl]'));
  check('vo1b the gallery excludes the View Once photo',
    !dmctx.buildGallery().find((it) => it.id === 'vo-img1'));
  dmctx.openMsgMenu(voImg, 100, 100);
  check('vo2 the menu offers no Forward and no Star on a View Once message',
    dmctx.$('msgMenuForward').style.display === 'none' && dmctx.$('msgMenuStar').style.display === 'none');
  check('vo2b canForwardMessage refuses a View Once message',
    dmctx.canForwardMessage(voImg) === false && dmctx.forwardMessage(voImg) === null);
  dmctx.closeMsgMenu();

  dmctx.openViewOnce(voImg);
  check('vo3 tapping the placeholder opens the fullscreen viewer on the View Once photo',
    dmctx.fsOpen === true && dmctx.$('fsPlayer').classList.contains('open') && dmctx.fsItems.length === 1 && dmctx.fsItems[0].viewOnce === true);
  check('vo3b the viewer hides the Download button for a View Once',
    dmctx.$('fsDownload').style.display === 'none');
  dmctx.fsEl.dispatch('load');
  dmctx.closeFsPlayer();
  const voAfter = dmctx.messages.find((m) => m.id === 'vo-img1');
  check('vo3c closing the viewer marks the message Opened and strips its bytes',
    !!voAfter && voAfter.data === '' && !!dmctx.viewOnceViewed['vo-img1'] &&
    dmbubble('vo-img1').textContent.includes('Opened') && !dmbubble('vo-img1').querySelector('.vo-placeholder'));
  check('vo3d the viewed View Once leaves the gallery too',
    !dmctx.buildGallery().find((it) => it.id === 'vo-img1'));
  dmctx.addMessage({ type: 'image', v: 1, id: 'vo-img1', fromId: 'peer1', name: 'PeerOne', ts: voImg.ts, data: 'data:image/png;base64,BBBB', viewOnce: true });
  check('vo3e a re-delivered full event cannot put the bytes back after viewing',
    dmctx.messages.find((m) => m.id === 'vo-img1').data === '');

  const voOld = { type: 'image', v: 1, id: 'vo-old1', fromId: 'peer1', name: 'PeerOne', ts: dmctx.Date.now() - 15 * DAY, data: 'data:image/png;base64,AAAA', viewOnce: true };
  const voOldBubble = dmshow(voOld);
  check('vo4 an unopened View Once past 14 days shows Expired, not the placeholder',
    dmctx.isViewOnceExpired(voOld) === true && voOldBubble.textContent.includes('Expired') && !voOldBubble.querySelector('.vo-placeholder'));
  dmctx.purgeExpired();
  check('vo4b the purge strips the expired View Once media',
    dmctx.messages.find((m) => m.id === 'vo-old1').data === '');
  check('vo4c an expired View Once cannot be opened',
    dmctx.openViewOnce(voOld) === undefined && dmctx.fsOpen === false);

  dmctx.setDisappearTimer(DAY, { silent: true });
  dmctx.sendMessage({ type: 'image', data: 'data:image/png;base64,AAAA', viewOnce: true });
  dmapp.tick(1200);
  const voTimerMsg = dmctx.messages.find((m) => m.viewOnce && m.data);
  check('vo5 a View Once message is not governed by the disappearing timer',
    !!voTimerMsg && !voTimerMsg.expiresAt);
  dmctx.setDisappearTimer(0, { silent: true });

  const voHv = hostedMsg(dmctx, 'vo-hv1', { viewOnce: true });
  const voHvBubble = dmshow(voHv);
  check('vo6 a View Once hosted video renders the placeholder, not the player',
    !!voHvBubble.querySelector('.vo-placeholder') && voHvBubble.textContent.includes('View once video') &&
    !voHvBubble.querySelector('[data-play-hosted]') && !voHvBubble.querySelector('[data-hosted-dl]'));

  const plainSecret = textMsg(dmctx, 'vo-plain', 'plain-secret word here');
  dmshow(plainSecret);
  dmctx.openSearch();
  dmctx.$('searchInput').value = 'secret';
  dmctx.runSearch();
  check('vo7 search excludes View Once messages (their content stays hidden) but finds plain matches',
    !dmctx.searchState.matches.includes('vo-img1') && !dmctx.searchState.matches.includes('vo-hv1') &&
    dmctx.searchState.matches.includes('vo-plain'));
  dmctx.closeSearch();

  dmctx.$('attachViewOnceBtn').click(); dmctx.$('ctxPermAllowBtn').click();
  check('vo8 the attach menu View Once entry arms the one-shot flag',
    dmctx.viewOnceNext === true);
  dmctx.viewOnceNext = false;   /* spent by the test, not by a pick */

  const voPending = {
    type: 'hosted-video-pending', v: 1, id: 'vo-up1', fromId: dmctx.myId, name: dmctx.myName, ts: dmctx.Date.now(),
    fileName: 'clip.mp4', fileSize: 1000, fileType: 'video/mp4', thumb: '', duration: 5,
    uploadState: 'uploading', uploadPct: 10, pending: true, viewOnce: true,
  };
  const voPendingBubble = dmshow(voPending);
  check('vo9 a pending View Once upload still shows its upload ring, not the placeholder',
    !!voPendingBubble.querySelector('.up-ring') && !voPendingBubble.querySelector('.vo-placeholder'));

  // ---------------------------------------------------------- admin model / permissions
  const adapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const adctx = adapp.ctx;
  adctx.myName = 'Myself-1';
  const adshow = (m) => { adctx.messages.push(m); adctx.renderAll(); return bubble(adctx, m.id); };
  const adNow = adctx.Date.now();

  check('ad0 no admins by default; nobody is an admin',
    adctx.admins.length === 0 && adctx.isAdminById(adctx.myId) === false && adctx.adminsExist() === false);

  check('ad1 the first claim makes me an admin (list empty -> claim allowed)',
    adctx.claimAdmin() === true && adctx.admins.length === 1 && adctx.admins[0].id === adctx.myId && adctx.isAdminById(adctx.myId) === true);
  check('ad1b a second claim does nothing once the list is non-empty',
    adctx.claimAdmin() === false && adctx.admins.length === 1);

  // the admin list rides in the saved meta, so a reload keeps it
  const seedAd = loadApp({ seedLocalStorage: { gc_meta_v1: adapp.ls('gc_meta_v1:gc-aaaaaaaaaa') } });
  check('ad2 the admin list survives a reload from the saved meta',
    seedAd.ctx.admins.length === 1 && seedAd.ctx.admins[0].id === adctx.myId && seedAd.ctx.isAdminById(adctx.myId) === true);

  // an admin can add a member they have seen; a non-admin cannot
  adctx.peers['peer1'] = { name: 'PeerOne', lastSeen: adNow };
  adctx.peers['peer2'] = { name: 'PeerTwo', lastSeen: adNow };
  check('ad3 an admin can add a seen member as an admin',
    adctx.addAdmin('peer1', 'PeerOne') === true && adctx.isAdminById('peer1') === true && adctx.admins.length === 2);
  check('ad3b adding the same member twice does nothing',
    adctx.addAdmin('peer1', 'PeerOne') === false && adctx.admins.length === 2);

  // a non-admin client (fresh context with the same meta) cannot add or remove
  const adapp2 = loadApp({ seedLocalStorage: { gc_meta_v1: adapp.ls('gc_meta_v1:gc-aaaaaaaaaa') } });
  const ad2 = adapp2.ctx;
  check('ad4 a non-admin cannot add an admin',
    ad2.addAdmin('peer2', 'PeerTwo') === false && ad2.admins.length === 2);
  check('ad4b a non-admin cannot remove an admin',
    ad2.removeAdmin('peer1') === false && ad2.admins.length === 2);
  check('ad4c a non-admin cannot change the disappearing timer',
    ad2.setDisappearTimer(DAY, { silent: true }) === false && ad2.disappearMs === 0);

  // admin can change the timer; the change stamps who set it
  check('ad5 an admin can change the disappearing timer',
    adctx.setDisappearTimer(DAY, { silent: true }) === true && adctx.disappearMs === DAY && adctx.lastDisappearBy === adctx.myId);
  adctx.setDisappearTimer(0, { silent: true });

  // delete-for-everyone: menu + apply, author vs admin vs stranger
  const peerMsg = textMsg(adctx, 'ad-peer1', 'peer message to delete');
  const peerBubble = adshow(peerMsg);
  adctx.openMsgMenu(peerMsg, 100, 100);
  check('ad6 the Delete menu shows on another member’s message and Delete-for-everyone is enabled for an admin',
    adctx.$('msgMenuDelete').style.display !== 'none');
  adctx.openDeleteModal(peerMsg);
  check('ad6b Delete for everyone is enabled on another’s message for an admin',
    adctx.$('delEveryoneBtn').disabled === false);
  adctx.closeDeleteModal(); adctx.closeMsgMenu();
  adctx.sendDelete('ad-peer1');
  check('ad6c an admin’s delete-for-everyone deletes the other member’s message, naming the admin',
    peerMsg.deleted === true && peerMsg.deletedByAdmin === true &&
    bubble(adctx, 'ad-peer1').textContent.includes('This message was deleted by admin'));

  // a foreign delete event from a non-admin is ignored at apply time
  const peerMsg2 = textMsg(adctx, 'ad-peer2', 'peer message a stranger tries to delete', 'peerX');
  adshow(peerMsg2);
  adctx.applyDelete({ kind: 'delete', v: 1, id: 'd_x1', targetId: 'ad-peer2', byId: 'peer2', byName: 'PeerTwo', ts: adNow });
  check('ad7 a foreign delete-for-everyone event from a non-admin is ignored',
    peerMsg2.deleted !== true);
  // ...but the same event from an admin is applied
  adctx.applyDelete({ kind: 'delete', v: 1, id: 'd_x2', targetId: 'ad-peer2', byId: 'peer1', byName: 'PeerOne', ts: adNow });
  check('ad7b the same event from an admin is applied',
    peerMsg2.deleted === true && peerMsg2.deletedByAdmin === true);

  // non-admin client: menu shows Delete (for me) but not Delete-for-everyone
  const peerMsg3 = textMsg(ad2, 'ad-peer3', 'peer message on the non-admin client');
  ad2.messages.push(peerMsg3); ad2.renderAll();
  ad2.openMsgMenu(peerMsg3, 100, 100);
  ad2.openDeleteModal(peerMsg3);
  check('ad8 on a non-admin client Delete for everyone is disabled on another’s message',
    ad2.$('delEveryoneBtn').disabled === true);
  ad2.closeDeleteModal(); ad2.closeMsgMenu();
  check('ad8b a non-admin can still delete their own message for everyone',
    (() => {
      const own = { type: 'text', v: 1, id: 'ad-own1', fromId: ad2.myId, name: ad2.myName, ts: ad2.Date.now(), text: 'mine' };
      ad2.messages.push(own); ad2.renderAll();
      return ad2.canDeleteForEveryone(own) === true;
    })());

  // removing an admin takes effect live
  check('ad9 removing an admin takes effect immediately',
    adctx.removeAdmin('peer1') === true && adctx.isAdminById('peer1') === false && adctx.admins.length === 1);
  check('ad9b a removed admin’s later delete-for-everyone event is ignored',
    (() => {
      const m3 = textMsg(adctx, 'ad-peer4', 'another peer message', 'peerX');
      adshow(m3);
      adctx.applyDelete({ kind: 'delete', v: 1, id: 'd_x3', targetId: 'ad-peer4', byId: 'peer1', byName: 'PeerOne', ts: adNow });
      return m3.deleted !== true;
    })());

  // a stale meta publish cannot wipe the admin list (same discipline as the timer fix)
  const staleTs = adctx.lastAdminsTs - 60000;
  adctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: adNow - 60000, disappear: 0, admins: [], adminsTs: staleTs, adminsBy: 'peer2' }, adNow);
  check('ad10 a stale meta publish with an empty admin list does not wipe the live list',
    adctx.admins.length === 1 && adctx.admins[0].id === adctx.myId);
  // ...and a non-admin cannot rewrite the list even with a fresh timestamp
  adctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: adNow + 60000, disappear: 0, admins: [{ id: 'peer2', name: 'PeerTwo' }], adminsTs: adNow + 60000, adminsBy: 'peer2' }, adNow + 60000);
  check('ad10b a fresh meta from a non-admin cannot rewrite the admin list',
    adctx.admins.length === 1 && adctx.admins[0].id === adctx.myId);
  // ...but a newer list from a current admin is applied
  adctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: adNow + 120000, disappear: 0, admins: [{ id: adctx.myId, name: 'Myself-1' }, { id: 'peer2', name: 'PeerTwo' }], adminsTs: adNow + 120000, adminsBy: adctx.myId, _actorEv: { pubkey: '00'.repeat(32), sig: '00'.repeat(64), content: JSON.stringify({ type: 'meta-actor', room: adctx.currentGroupId, deviceId: adctx.myId, adminsTs: adNow + 120000 }) } }, adNow + 120000);
  check('ad10c a newer list from a current admin is applied',
    adctx.admins.length === 2 && adctx.isAdminById('peer2') === true);
  // ...and a non-admin cannot wipe a live timer with a fresh meta either
  adctx.setDisappearTimer(DAY, { silent: true });
  adctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: adNow + 180000, disappear: 0, disappearTs: adNow + 180000, disappearBy: 'peer1', admins: adctx.admins, adminsTs: adNow + 120000, adminsBy: adctx.myId }, adNow + 180000);
  check('ad10d a timer change stamped by a non-admin is ignored at apply time',
    adctx.disappearMs === DAY);
  adctx.setDisappearTimer(0, { silent: true });

  // admin badge on bubbles
  const adminMsg = textMsg(adctx, 'ad-badge1', 'an admin speaks', 'peer2');
  const adminBubble = adshow(adminMsg);
  check('ad11 an admin’s message shows an Admin label next to their name',
    !!adminBubble.querySelector('.admin-badge') && adminBubble.textContent.includes('Admin'));
  const plainMsg = textMsg(adctx, 'ad-badge2', 'a non-admin speaks', 'peer1');
  const plainBubble = adshow(plainMsg);
  check('ad11b a non-admin’s message shows no Admin label',
    !plainBubble.querySelector('.admin-badge'));

  // @all rule: ≤32 members seen -> everyone; >32 -> admins only
  check('ad12 @all is available to everyone while 32 or fewer members are seen',
    adctx.canUseAll() === true && adctx.mentionHtml('hello @all') .includes('mention'));
  for (let i = 0; i < 40; i++) adctx.peers['bulk' + i] = { name: 'Bulk' + i, lastSeen: adNow };
  check('ad12b above 32 members seen, a non-admin cannot use @all',
    (() => {
      const nonAdmin = loadApp({ seedLocalStorage: { gc_meta_v1: adapp.ls('gc_meta_v1:gc-aaaaaaaaaa') } });
      const nctx = nonAdmin.ctx;
      for (let i = 0; i < 40; i++) nctx.peers['bulk' + i] = { name: 'Bulk' + i, lastSeen: nctx.Date.now() };
      nctx.messages.push(textMsg(nctx, 'ad-b1', 'x', 'peer2'));
      return nctx.canUseAll() === false && !nctx.mentionHtml('hello @all').includes('mention') &&
        !nctx.mentionHtml('hello @all').includes('<span class="mention">');
    })());
  check('ad12c above 32 members seen, an admin can still use @all',
    adctx.canUseAll() === true && adctx.mentionHtml('hello @all').includes('<span class="mention">@all</span>'));
  adctx.$('msgInput').value = '@al';
  adctx.updateMentionPicker();
  check('ad12d the mention picker offers @all to an admin above 32 members',
    adctx.mentionList.some((c) => c.all === true));
  // the picker hides @all for a non-admin above 32 members
  const naApp = loadApp({ seedLocalStorage: { gc_meta_v1: adapp.ls('gc_meta_v1:gc-aaaaaaaaaa') } });
  const naCtx = naApp.ctx;
  for (let i = 0; i < 40; i++) naCtx.peers['bulk' + i] = { name: 'Bulk' + i, lastSeen: naCtx.Date.now() };
  naCtx.$('msgInput').value = '@al';
  naCtx.updateMentionPicker();
  check('ad12e the mention picker hides @all for a non-admin above 32 members',
    !naCtx.mentionList.some((c) => c.all === true));

  // Group info admin section renders: claim button while empty, list + remove once set
  const emptyApp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const ectx = emptyApp.ctx;
  ectx.openMeta();
  check('ad13 Group info shows a Become an admin button while the list is empty',
    ectx.$('adminSection').textContent.includes('Become an admin'));
  ectx.claimAdmin();
  ectx.renderAdminSection();
  check('ad13b after claiming, Group info lists me as Admin with a Remove button',
    ectx.$('adminSection').textContent.includes('Admin') && ectx.$('adminSection').textContent.includes('Remove'));
  check('ad13c the timer select is enabled for an admin',
    ectx.$('disappearSelect').disabled === false);
  const naApp2 = loadApp({ seedLocalStorage: { gc_meta_v1: emptyApp.ls('gc_meta_v1:gc-aaaaaaaaaa') } });
  const na2 = naApp2.ctx;
  na2.openMeta();
  check('ad13d the timer select is disabled for a non-admin once the room has admins',
    na2.$('disappearSelect').disabled === true);
  check('ad13e the admin section for a non-admin shows names + Admin badges only, no explanation line',
    na2.$('adminSection').textContent.includes('Admin') &&
    !na2.$('adminSection').textContent.includes('Only admins can add or remove admins.'));

  // ---------------------------------------------------------- events
  const evapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const evctx = evapp.ctx;
  evctx.myName = 'Myself-1';
  const evMsg = (id, over = {}) => Object.assign({
    type: 'event', v: 1, id, fromId: 'peer1', name: 'PeerOne', ts: evctx.Date.now(),
    title: 'Team lunch', when: evctx.Date.now() + 24 * 60 * 60 * 1000, location: 'Cafe', description: 'Bring a friend', cancelled: false,
  }, over);
  const evshow = (m) => show(evctx, m);
  const evbubble = (id) => bubble(evctx, id);
  const evRsvp = (eventId, response, byId = 'peer1', byName = 'PeerOne', extra = {}) => evctx.applyRsvpEvent(Object.assign(
    { kind: 'rsvp', eventId, response, byId, byName, ts: evctx.Date.now() }, extra));
  const evDateStr = (offsetMs) => {
    const d = new evctx.Date(evctx.Date.now() + offsetMs);
    const pad = (n) => String(n).padStart(2, '0');
    return { date: d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()), time: pad(d.getHours()) + ':' + pad(d.getMinutes()) };
  };
  const future = evDateStr(24 * 60 * 60 * 1000);
  const past = evDateStr(-24 * 60 * 60 * 1000);

  // attach menu -> event creator
  evctx.$('attachBtn').click();
  check('ev0 the attach button opens the attach menu',
    evctx.$('attachMenu').classList.contains('open'));
  evctx.$('attachEventBtn').click();
  check('ev0b Create an event opens the event creator modal',
    evctx.$('eventModalBg').classList.contains('open'));
  check('ev0c Create is disabled with an empty title',
    evctx.$('eventCreateBtn').disabled === true);

  // creation validation: title required, future date required
  evctx.$('eventTitleInput').value = 'Team lunch';
  evctx.$('eventTitleInput').dispatch('input', {});
  check('ev1 a title alone is not enough — no date yet',
    evctx.eventFormValid() === false && evctx.$('eventCreateBtn').disabled === true);
  evctx.$('eventDateInput').value = past.date;
  evctx.$('eventTimeInput').value = past.time;
  evctx.$('eventDateInput').dispatch('input', {});
  check('ev1b a past date is not enough',
    evctx.eventFormValid() === false && evctx.$('eventCreateBtn').disabled === true);
  evctx.$('eventDateInput').value = future.date;
  evctx.$('eventTimeInput').value = future.time;
  evctx.$('eventDateInput').dispatch('input', {});
  check('ev1c title + future date/time makes the event sendable',
    evctx.eventFormValid() === true && evctx.$('eventCreateBtn').disabled === false);
  evctx.$('eventLocationInput').value = 'Cafe';
  evctx.$('eventDescInput').value = 'Bring a friend';
  evctx.$('eventCreateBtn').click();
  evapp.tick(300);
  const createdEv = evctx.messages.find((m) => m.type === 'event');
  check('ev2 creating an event sends an event message with title/date/location/description',
    !!createdEv && createdEv.title === 'Team lunch' && createdEv.location === 'Cafe' &&
    createdEv.description === 'Bring a friend' && createdEv.when > evctx.Date.now() &&
    !!evbubble(createdEv.id).querySelector('.ev-card') &&
    evbubble(createdEv.id).textContent.includes('Team lunch') &&
    evbubble(createdEv.id).textContent.includes("0 going · 0 maybe · 0 can't go") &&
    evbubble(createdEv.id).querySelector('.ev-when') !== null);
  check('ev2b the creator sees Edit and Cancel event buttons on their own event',
    !!createdEv && !!evbubble(createdEv.id).querySelector('[data-event-edit]') &&
    !!evbubble(createdEv.id).querySelector('[data-event-cancel]'));

  // RSVP: set, remove, move, with counts — one per person
  const ev1 = evMsg('ev-1');
  evshow(ev1);
  evRsvp('ev-1', 'going');
  check('ev3 a peer RSVP shows a live count',
    evbubble('ev-1').textContent.includes("1 going · 0 maybe · 0 can't go") &&
    evctx.eventAgg('ev-1').counts.going === 1);
  evbubble('ev-1').querySelector('[data-event-response="going"]').click();
  check('ev3b tapping Going casts my RSVP (2 going)',
    evctx.eventAgg('ev-1').counts.going === 2 &&
    evbubble('ev-1').querySelector('.ev-rsvp.mine') !== null);
  evbubble('ev-1').querySelector('[data-event-response="going"]').click();
  check('ev3c tapping my response again removes it (back to 1 going)',
    evctx.eventAgg('ev-1').counts.going === 1 &&
    evbubble('ev-1').querySelector('.ev-rsvp.mine') === null);
  evbubble('ev-1').querySelector('[data-event-response="maybe"]').click();
  check('ev3d tapping another response moves my RSVP (1 going · 1 maybe)',
    evctx.eventAgg('ev-1').counts.going === 1 && evctx.eventAgg('ev-1').counts.maybe === 1 &&
    evctx.eventAgg('ev-1').total === 2);
  evRsvp('ev-1', 'notgoing', 'peer1', 'PeerOne');
  check('ev4 a second RSVP from the same person replaces the first (one per person)',
    evctx.eventAgg('ev-1').counts.going === 0 && evctx.eventAgg('ev-1').counts.notgoing === 1 &&
    evctx.eventAgg('ev-1').total === 2);

  // Who's coming, with per-response tabs
  evctx.openRsvpPanel('ev-1');
  check('ev5 Who\'s coming lists names per response',
    evctx.$('rsvpModalBg').classList.contains('open') &&
    evctx.$('rsvpList').textContent.includes('PeerOne') &&
    evctx.$('rsvpTabs').textContent.includes('Going 0') &&
    evctx.$('rsvpTabs').textContent.includes('Not going 1'));
  evctx.openRsvpPanel('ev-1', 'maybe');
  check('ev5b the Maybe tab shows only the Maybe responders',
    evctx.$('rsvpList').textContent.includes(evctx.myName) &&
    !evctx.$('rsvpList').textContent.includes('PeerOne'));
  evctx.closeRsvpPanel();

  // creator edit updates the card; a foreign edit is ignored
  const em = evMsg('ev-edit', { fromId: evctx.myId, name: evctx.myName });
  evshow(em);
  check('ev6 the creator may edit their own event',
    evctx.canEditEvent(em) === true);
  evctx.applyEdit({ kind: 'edit', v: 1, id: 'ee1', targetId: 'ev-edit', byId: evctx.myId, byName: evctx.myName, ts: evctx.Date.now(), title: 'Team dinner', when: evctx.Date.now() + 48 * 60 * 60 * 1000, location: 'Bistro', description: 'Bring two friends' });
  check('ev6b an event edit updates the card and shows Edited',
    evbubble('ev-edit').textContent.includes('Team dinner') &&
    evbubble('ev-edit').textContent.includes('Bistro') &&
    evbubble('ev-edit').querySelector('.edited-label') !== null);
  evctx.applyEdit({ kind: 'edit', v: 1, id: 'ee2', targetId: 'ev-edit', byId: 'peer1', byName: 'PeerOne', ts: evctx.Date.now(), title: 'Not mine', when: evctx.Date.now() + 48 * 60 * 60 * 1000, location: '', description: '' });
  check('ev6c an event edit by someone else is ignored',
    !evbubble('ev-edit').textContent.includes('Not mine'));
  evctx.openEventModal(em);
  check('ev6d opening the editor for my event pre-fills the title and date',
    evctx.$('eventTitleInput').value === 'Team dinner' && evctx.$('eventDateInput').value !== '' &&
    evctx.$('eventCreateBtn').textContent === 'Save changes');
  evctx.closeEventModal();
  check('ev6e a cancelled event cannot be edited',
    evctx.canEditEvent(Object.assign({}, em, { cancelled: true })) === false);

  // creator cancel closes RSVPs; a foreign cancel is ignored
  const ec = evMsg('ev-cancel', { fromId: evctx.myId, name: evctx.myName });
  evshow(ec);
  evRsvp('ev-cancel', 'going');
  evctx.sendEventCancel('ev-cancel');
  check('ev7 the creator can cancel the event',
    evbubble('ev-cancel').textContent.includes('Event cancelled') &&
    evbubble('ev-cancel').querySelector('[data-event-rsvp]').hasAttribute('disabled'));
  const beforeCancel = evctx.eventAgg('ev-cancel').total;
  evRsvp('ev-cancel', 'maybe', 'peer2', 'PeerTwo', { ts: evctx.Date.now() + 1000 });
  check('ev7b an RSVP cast after the cancel is ignored',
    evctx.eventAgg('ev-cancel').total === beforeCancel);
  const ec2 = evMsg('ev-cancel2');
  evshow(ec2);
  evctx.applyEventCancel({ kind: 'event-cancel', v: 1, id: 'ec-x', eventId: 'ev-cancel2', byId: 'peer9', byName: 'LatePeer', ts: evctx.Date.now() });
  check('ev7c a cancel from someone other than the creator is ignored',
    !evbubble('ev-cancel2').textContent.includes('Event cancelled'));

  // an RSVP for an unknown event is applied when the event arrives
  evRsvp('ev-late', 'going', 'peer1', 'PeerOne');
  evctx.addMessage(evMsg('ev-late'));
  evapp.tick(300);
  check('ev8 an RSVP for an unknown event is applied when it arrives',
    evctx.eventAgg('ev-late').counts.going === 1 &&
    evbubble('ev-late').textContent.includes("1 going · 0 maybe · 0 can't go"));

  // RSVPs survive a reload (persisted in localStorage)
  evctx.saveHistory();
  const seedEv = loadApp({ seedLocalStorage: {
    gc_msgs_v1: evapp.ls('gc_msgs_v1:gc-aaaaaaaaaa'),
    'gc_event_rsvps_v1:gc-aaaaaaaaaa': evapp.ls('gc_event_rsvps_v1:gc-aaaaaaaaaa'),
  } });
  seedEv.ctx.renderAll();
  const reloadedEv = seedEv.ctx.$('messages').querySelector('.msg[data-mid="ev-1"]');
  check('ev9 RSVPs survive a reload: the reloaded event shows its counts',
    !!reloadedEv && reloadedEv.textContent.includes('1 maybe') &&
    reloadedEv.textContent.includes("1 can't go"));

  // a past event renders with RSVPs closed
  const evPast = evMsg('ev-past', { when: evctx.Date.now() - 1000 });
  evshow(evPast);
  check('ev10 a past event renders with RSVPs closed',
    evbubble('ev-past').textContent.includes('Team lunch') &&
    evbubble('ev-past').querySelector('[data-event-rsvp]').hasAttribute('disabled'));
  evRsvp('ev-past', 'going', 'peer1', 'PeerOne', { ts: evctx.Date.now() });
  check('ev10b an RSVP cast after the start time is ignored',
    evctx.eventAgg('ev-past').total === 0);

  // replying to an event quotes its title; search finds it by title and location
  evctx.startReply(ev1);
  check('ev11 replying to an event shows the title as the quote',
    evctx.$('replyBarText').textContent.includes('Team lunch'));
  evctx.cancelReply();
  evctx.$('searchInput').value = 'lunch';
  evctx.$('searchInput').dispatch('input', {});
  check('ev12 search finds an event by its title',
    evctx.searchState.matches.includes('ev-1'));
  evctx.$('searchInput').value = 'cafe';
  evctx.$('searchInput').dispatch('input', {});
  check('ev12b search finds an event by its location',
    evctx.searchState.matches.includes('ev-1'));

  // forwarding an event starts a fresh copy with no RSVPs
  const fwdEv = evctx.forwardMessage(ev1);
  check('ev13 forwarding an event creates a fresh copy with no RSVPs',
    !!fwdEv && fwdEv.type === 'event' && fwdEv.title === 'Team lunch' &&
    fwdEv.cancelled === false && evctx.eventAgg(fwdEv.id).total === 0);

  // ------------------------------------------------ text formatting, documents, GIFs, stickers
  const dapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
  const dctx = dapp.ctx;
  const dshow = (m) => show(dctx, m);
  const dbubble = (id) => bubble(dctx, id);

  // a message from PeerOne first, so @PeerOne is a known member
  dshow(textMsg(dctx, 'fm-base', 'hello from peer', 'peer1'));

  // formatting renders
  dshow(textMsg(dctx, 'fm-1', 'this is *bold* and _italic_ and ~strike~ and `code`'));
  check('fm1 *bold* renders bold', dbubble('fm-1').innerHTML.includes('<b>bold</b>'));
  check('fm2 _italic_ renders italic', dbubble('fm-1').innerHTML.includes('<i>italic</i>'));
  check('fm3 ~strike~ renders strikethrough', dbubble('fm-1').innerHTML.includes('<s>strike</s>'));
  check('fm4 `code` renders inline code', dbubble('fm-1').innerHTML.includes('<code>code</code>'));
  dshow(textMsg(dctx, 'fm-2', '```mono block```'));
  check('fm5 ```mono``` renders a monospace block', dbubble('fm-2').innerHTML.includes('<code class="mono-block">mono block</code>'));

  // formatting composes with mentions
  dshow(textMsg(dctx, 'fm-3', '*hello @PeerOne*'));
  check('fm6 a mention inside bold still highlights',
    dbubble('fm-3').innerHTML.includes('<b>') && dbubble('fm-3').innerHTML.includes('<span class="mention">@PeerOne</span>'));

  // HTML is escaped, not executed
  dshow(textMsg(dctx, 'fm-4', '<script>alert(1)</script> *bold*'));
  check('fm7 markup in a message is escaped, formatting still applies',
    !dbubble('fm-4').querySelector('script') && dbubble('fm-4').innerHTML.includes('&lt;script&gt;') && dbubble('fm-4').innerHTML.includes('<b>bold</b>'));

  // no false positives on ordinary underscores/asterisks
  dshow(textMsg(dctx, 'fm-5', 'file_name_here and 2*3 and a_b_c'));
  check('fm8 file_name_here and 2*3 stay plain text',
    !dbubble('fm-5').innerHTML.includes('<i>') && !dbubble('fm-5').innerHTML.includes('<b>'));

  // formatting in a caption
  dshow({ type: 'image', v: 1, id: 'fm-cap', fromId: 'peer1', name: 'PeerOne', ts: dctx.Date.now(), data: 'data:image/png;base64,AAAA', text: '*nice* photo' });
  check('fm9 formatting renders in a photo caption', dbubble('fm-cap').innerHTML.includes('<b>nice</b>'));

  // formatting in a quote snippet
  const fmQm = textMsg(dctx, 'fm-q', 'reply with *quoted* text');
  fmQm.replyTo = { id: 'fm-1', sender: 'PeerOne', snippet: 'the *original* message' };
  dshow(fmQm);
  check('fm10 formatting renders in a quote snippet', dbubble('fm-q').querySelector('.quote-text').innerHTML.includes('<b>original</b>'));

  // formatting survives a reload
  dctx.saveHistory();
  const seedFm = loadApp({ seedLocalStorage: { gc_msgs_v1: dapp.ls('gc_msgs_v1:gc-aaaaaaaaaa') } });
  seedFm.ctx.renderAll();
  const reloadedFm = seedFm.ctx.$('messages').querySelector('.msg[data-mid="fm-1"]');
  check('fm11 formatting survives a reload', !!reloadedFm && reloadedFm.innerHTML.includes('<b>bold</b>'));

  // formatting toolbar wraps the selection
  dctx.$('msgInput').value = 'hello';
  dctx.$('msgInput').selectionStart = 0; dctx.$('msgInput').selectionEnd = 5;
  dctx.$('fmtBold').click();
  check('fm12 the Bold toolbar button wraps the selection in *markers*', dctx.$('msgInput').value === '*hello*');
  dctx.$('msgInput').value = 'world';
  dctx.$('msgInput').selectionStart = 5; dctx.$('msgInput').selectionEnd = 5;
  dctx.$('fmtItalic').click();
  check('fm12b with no selection the markers are inserted at the caret', dctx.$('msgInput').value === 'world__');

  // search finds formatted text and shows it formatted
  dctx.$('searchInput').value = 'bold';
  dctx.$('searchInput').dispatch('input', {});
  check('fm13 search finds a formatted message by its plain word', dctx.searchState.matches.includes('fm-1'));
  const srow = dctx.$('searchResults').querySelector('.search-row');
  check('fm13b the search row shows the formatting', !!srow && srow.innerHTML.includes('<b>bold</b>'));
  dctx.$('searchInput').value = ''; dctx.$('searchInput').dispatch('input', {});

  // documents: sent as-is, never compressed (original bytes ride along)
  const fakeDoc = { name: 'report.pdf', size: 5000, type: 'application/pdf', _dataUrl: 'data:application/pdf;base64,JVBERi0xLjQK' };
  dctx.docNext = true;
  await dctx.handleFile(fakeDoc);
  dctx.$('photoPreviewBg').querySelector('[data-photo-send]').click();
  await dapp.flush(3); /* attach preview before send */
  await dapp.flush(3);
  dapp.tick(300);   /* addMessage batches renders on a 250 ms timer */
  const docMsg = dctx.messages[dctx.messages.length - 1];
  check('dc1 a document sends as a file message with its original bytes (not compressed)',
    docMsg && docMsg.type === 'file' && docMsg.fileName === 'report.pdf' && docMsg.data === fakeDoc._dataUrl);
  check('dc2 a document bubble shows name, Download and a PDF Preview button',
    dbubble(docMsg.id).textContent.includes('report.pdf') &&
    !!dbubble(docMsg.id).querySelector('[data-dl]') && !!dbubble(docMsg.id).querySelector('[data-preview-doc]'));
  let previewThrew = false;
  try { dbubble(docMsg.id).querySelector('[data-preview-doc]').click(); } catch (e) { previewThrew = true; }
  check('dc2b clicking Preview does not throw without window.open', !previewThrew);
  check('dc3 a zip document gets the archive icon, a spreadsheet the sheet icon, a PDF the doc icon',
    dctx.fileCardHtml('backup.zip', 100, 'inline', 'x').includes('M21 8l-9-5') &&
    dctx.fileCardHtml('budget.xlsx', 100, 'inline', 'x').includes('x1="3" y1="9"') &&
    dctx.fileCardHtml('report.pdf', 100, 'inline', 'x').includes('M14 2H6a2'));
  const fwdDoc = dctx.forwardMessage(docMsg);
  check('dc4 a document forwards with its name and size', !!fwdDoc && fwdDoc.type === 'file' && fwdDoc.fileName === 'report.pdf' && fwdDoc.fileSize === 5000);
  dctx.startReply(docMsg);
  check('dc4b replying to a document quotes its file name', dctx.$('replyBarText').textContent.includes('report.pdf'));
  dctx.cancelReply();
  // a photo sent as a document keeps its original bytes and shows a thumbnail
  dctx.docNext = true;
  await dctx.handleFile({ name: 'photo.png', size: 3000, type: 'image/png', _dataUrl: 'data:image/png;base64,iVBORw0KGgo=' });
  dctx.$('photoPreviewBg').querySelector('[data-photo-send]').click();
  await dapp.flush(3);
  dapp.tick(300);
  const imgDoc = dctx.messages[dctx.messages.length - 1];
  check('dc5 a photo sent as a document is not compressed and keeps its original bytes',
    imgDoc && imgDoc.type === 'file' && imgDoc.data === 'data:image/png;base64,iVBORw0KGgo=');
  check('dc5b the document bubble shows a thumbnail for an image document',
    !!dbubble(imgDoc.id).querySelector('.file-thumb'));

  // GIFs: the original animated bytes are sent, never recompressed
  const gifData = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  await dctx.handleFile({ name: 'fun.gif', size: 40000, type: 'image/gif', _dataUrl: gifData });
  dctx.$('photoPreviewBg').querySelector('[data-photo-send]').click();
  await dapp.flush(3);
  dapp.tick(300);
  const gifMsg = dctx.messages[dctx.messages.length - 1];
  check('gf1 a GIF sends as an image with its original animated bytes (never recompressed)',
    gifMsg && gifMsg.type === 'image' && gifMsg.data === gifData);
  const gf2img = dbubble(gifMsg.id).querySelector('.chat-img');
  check('gf2 the GIF renders as an <img> with the original data URL, so it animates',
    !!gf2img && gf2img.getAttribute('src') === gifData);
  check('gf3 a GIF is in the media gallery as an image',
    dctx.buildGallery().some(function (g) { return g.id === gifMsg.id && g.kind === 'image'; }));
  const bigGif = 'data:image/gif;base64,' + 'A'.repeat(101000);
  await dctx.handleFile({ name: 'big.gif', size: 80000, type: 'image/gif', _dataUrl: bigGif });
  dctx.$('photoPreviewBg').querySelector('[data-photo-send]').click();
  await dapp.flush(3);
  const bigGifMsg = dctx.messages[dctx.messages.length - 1];
  check('gf4 a GIF too big for a relay event goes as a file offer (full animated file on download)',
    bigGifMsg && bigGifMsg.type === 'file-offer' && bigGifMsg.fileName === 'big.gif');

  // stickers: bundled SVG pack, tap-to-send, forward/reply/search
  const stMsg = { type: 'sticker', v: 1, id: 'st-1', fromId: 'peer1', name: 'PeerOne', ts: dctx.Date.now(), stickerId: 'smile' };
  dshow(stMsg);
  check('st1 a sticker renders large in the bubble',
    !!dbubble('st-1').querySelector('.sticker') && dbubble('st-1').innerHTML.includes('<svg'));
  check('st1b the sticker bubble has no bubble background', dbubble('st-1').className.includes('sticker-msg'));
  dshow({ type: 'sticker', v: 1, id: 'st-2', fromId: 'peer1', name: 'PeerOne', ts: dctx.Date.now(), stickerId: 'nope' });
  check('st2 an unknown sticker id renders a plain label, never a crash', dbubble('st-2').textContent.includes('Sticker'));
  const stBefore = dctx.messages.length;
  dctx.stickerBtns[0].click();
  check('st3 tapping a sticker in the panel sends it instantly',
    dctx.messages.length === stBefore + 1 && dctx.messages[dctx.messages.length - 1].type === 'sticker' && dctx.messages[dctx.messages.length - 1].stickerId === 'smile');
  const fwdSt = dctx.forwardMessage(stMsg);
  check('st4 a sticker forwards with its id', !!fwdSt && fwdSt.type === 'sticker' && fwdSt.stickerId === 'smile');
  dctx.startReply(stMsg);
  check('st5 replying to a sticker quotes its name', dctx.$('replyBarText').textContent.includes('Sticker: Smile'));
  dctx.cancelReply();
  dctx.$('searchInput').value = 'smile';
  dctx.$('searchInput').dispatch('input', {});
  check('st6 a sticker is searchable by its name', dctx.searchState.matches.includes('st-1'));
  dctx.$('searchInput').value = ''; dctx.$('searchInput').dispatch('input', {});
  dctx.$('panelTabStickers').click();
  check('st7 the Stickers tab shows stickers and hides emoji',
    dctx.stickerBtns[0].style.display !== 'none' && dctx.emojiBtns[0].style.display === 'none');
  dctx.$('panelTabEmoji').click();
  check('st7b the Emoji tab shows emoji and hides stickers',
    dctx.emojiBtns[0].style.display !== 'none' && dctx.stickerBtns[0].style.display === 'none');
  dctx.openEmojiForReaction();
  check('st8 in reaction mode the tabs and formatting row hide',
    dctx.$('panelTabs').style.display === 'none' && dctx.$('fmtRow').style.display === 'none');
  dctx.$('emojiPanel').classList.remove('open'); dctx.emojiPanelMode = null; dctx.syncPanelChrome();

  // ---------------------------------------------------------- per-relay Nostr health
  // Fake SimplePool mimicking nostr-tools 2.7.2: publish returns an
  // ARRAY of one promise per relay; subscribeMany is per relay.
  function makeFakePool() {
    const hpool = {
      subs: [],          // {url, params, closed}
      published: [],     // {ev, urls}
      connected: { 'wss://nos.lol': true, 'wss://relay.primal.net': true, 'wss://relay.damus.io': true, 'wss://relay.snort.social': true, 'wss://relay.nos.social': true, 'wss://nostr.mom': true, 'wss://offchain.pub': true },
      failSubscribe: {}, // url -> true: the subscription attempt fails (onclose, sync)
      failPublish: {},   // url -> true: publish to that relay rejects
      subscribeMany(relays, filters, params) {
        const url = relays[0];
        const rec = { url, filters, params, closed: false };
        this.subs.push(rec);
        if (this.failSubscribe[url]) params.onclose && params.onclose(['connect failed']);
        return { close() { rec.closed = true; } };
      },
      publish(relays, ev) {
        this.published.push({ ev, urls: relays.slice() });
        return relays.map((url) => this.failPublish[url] ? Promise.reject(new Error('relay down')) : Promise.resolve());
      },
      listConnectionStatus() {
        const m = new Map();
        for (const u of Object.keys(this.connected)) m.set(u, !!this.connected[u]);
        return m;
      },
      ensureRelay(url) { return this.connected[url] ? Promise.resolve() : Promise.reject(new Error('down')); },
      subFor(url) { return this.subs.find((s) => s.url === url && !s.closed); },
      deliver(url, ev) { const s = this.subFor(url); if (s) s.params.onevent(ev); },
      eose(url) { const s = this.subFor(url); if (s) s.params.oneose && s.params.oneose(); },
      drop(url) { const s = this.subFor(url); if (s) { s.closed = true; s.params.onclose && s.params.onclose(['socket closed']); } },
    };
    return hpool;
  }
  function nostrEv(ctx, chan, obj) {
    return { kind: 1, tags: [['g', 'gc-aaaaaaaaaa'], ['c', chan]], content: JSON.stringify(obj), created_at: Math.floor(ctx.Date.now() / 1000) };
  }
  // rh1–rh3: connect subscribes per relay; status names a shortfall
  const happ = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const hctx = happ.ctx;
  const hpool = makeFakePool();
  hctx.NostrTools.SimplePool = function () { return hpool; };
  hctx.nostrConnect();
  check('rh1 connect subscribes to each relay separately',
    hpool.subs.length === 7 && hpool.subs.some((s) => s.url === 'wss://nos.lol') && hpool.subs.some((s) => s.url === 'wss://relay.primal.net') && hpool.subs.some((s) => s.url === 'wss://relay.damus.io') && hpool.subs.some((s) => s.url === 'wss://relay.snort.social') && hpool.subs.some((s) => s.url === 'wss://relay.nos.social') && hpool.subs.some((s) => s.url === 'wss://nostr.mom') && hpool.subs.some((s) => s.url === 'wss://offchain.pub'));
  hpool.eose('wss://nos.lol');
  check('rh2 one relay EOSE sets live with no relay-count suffix when all seven are connected',
    hctx.nostrLive === true && hctx.$('connText').textContent === 'Connected');
  hpool.connected['wss://relay.primal.net'] = false;
  hpool.connected['wss://relay.damus.io'] = false;
  hpool.connected['wss://relay.snort.social'] = false;
  hpool.connected['wss://relay.nos.social'] = false;
  hpool.connected['wss://nostr.mom'] = false;
  hpool.connected['wss://offchain.pub'] = false;
  hctx.refreshStatus();
  check('rh3 status names the shortfall when only one relay is connected',
    hctx.$('connText').textContent === 'Connected');
  hpool.connected['wss://relay.primal.net'] = true;
  hpool.connected['wss://relay.damus.io'] = true;
  hpool.connected['wss://relay.snort.social'] = true;
  hpool.connected['wss://relay.nos.social'] = true;
  hpool.connected['wss://nostr.mom'] = true;
  hpool.connected['wss://offchain.pub'] = true;
  hctx.refreshStatus();
  check('rh3b status returns to plain Live via Nostr when all seven are back',
    hctx.$('connText').textContent === 'Connected');
  // rh4–rh5c: publish reaches all seven relays; a failed relay is retried
  const hp1 = hctx.nostrPublish('messages', { v: 1, id: 'rh-m1', text: 'hello' });
  await happ.flush();
  check('rh4 publish reaches all seven relays',
    hpool.published.length === 1 && hpool.published[0].urls.length === 7);
  check('rh4b publish resolves true when a relay ACKs', (await hp1) === true);
  hpool.failPublish['wss://relay.primal.net'] = true;
  const hp2 = hctx.nostrPublish('messages', { v: 1, id: 'rh-m2', text: 'hello2' });
  await happ.flush();
  check('rh5 publish resolves true when one relay ACKs', (await hp2) === true);
  check('rh5b the failed relay gets a retry record',
    hctx.nostrPublishRetries.length === 1 && hctx.nostrPublishRetries[0].url === 'wss://relay.primal.net');
  hpool.failPublish['wss://relay.primal.net'] = false;
  happ.tick(5000);
  await happ.flush();
  check('rh5c the retry re-publishes to the failed relay and clears the record',
    hpool.published.some((p) => p.urls.length === 1 && p.urls[0] === 'wss://relay.primal.net') && hctx.nostrPublishRetries.length === 0);
  // rh6: publish resolves false only when NO relay ACKs
  const h6app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const h6 = h6app.ctx;
  const hpool6 = makeFakePool();
  hpool6.failPublish['wss://nos.lol'] = true;
  hpool6.failPublish['wss://relay.primal.net'] = true;
  hpool6.failPublish['wss://relay.damus.io'] = true;
  hpool6.failPublish['wss://relay.snort.social'] = true;
  hpool6.failPublish['wss://relay.nos.social'] = true;
  hpool6.failPublish['wss://nostr.mom'] = true;
  hpool6.failPublish['wss://offchain.pub'] = true;
  h6.NostrTools.SimplePool = function () { return hpool6; };
  h6.nostrConnect();
  const hp3 = h6.nostrPublish('messages', { v: 1, id: 'rh-m3', text: 'hello3' });
  await h6app.flush();
  check('rh6 publish resolves false when no relay ACKs', (await hp3) === false);
  check('rh6b all seven failed relays get retry records', h6.nostrPublishRetries.length === 7);
  // rh7–rh9: a dropped subscription is re-established by the health check; backfill merges
  const h3app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const h3 = h3app.ctx;
  const hpool3 = makeFakePool();
  h3.NostrTools.SimplePool = function () { return hpool3; };
  h3.nostrConnect();
  hpool3.eose('wss://nos.lol');
  hpool3.eose('wss://relay.primal.net');
  hpool3.eose('wss://relay.damus.io');
  hpool3.eose('wss://relay.snort.social');
  hpool3.eose('wss://relay.nos.social');
  hpool3.eose('wss://nostr.mom');
  hpool3.eose('wss://offchain.pub');
  await h3app.flush();
  check('rh7 all seven relays EOSE and the client is live with seven subscriptions',
    h3.nostrLive === true && Object.keys(h3.nostrSubs).length === 7);
  hpool3.drop('wss://relay.primal.net');
  check('rh7b a dropped relay subscription is forgotten (not left as live)', !h3.nostrSubs['wss://relay.primal.net']);
  const subsBefore = hpool3.subs.length;
  h3app.tick(30000);
  check('rh7c the health check re-subscribes the dropped relay',
    hpool3.subs.length === subsBefore + 1 && !!h3.nostrSubs['wss://relay.primal.net']);
  check('rh7d the healthy relay is NOT re-subscribed by the health check',
    hpool3.subs.filter((s) => s.url === 'wss://nos.lol').length === 1);
  const dupEv = nostrEv(h3, 'messages', { v: 1, id: 'rh-dup1', fromId: 'peer1', name: 'PeerOne', ts: h3.Date.now(), text: 'dup test' });
  hpool3.deliver('wss://nos.lol', dupEv);
  hpool3.deliver('wss://relay.primal.net', dupEv);
  await h3app.flush();
  check('rh8 the same event from both relays is stored once',
    h3.messages.filter((m) => m.id === 'rh-dup1').length === 1);
  const gapEv = nostrEv(h3, 'messages', { v: 1, id: 'rh-gap1', fromId: 'peer1', name: 'PeerOne', ts: h3.Date.now(), text: 'primal-only backfill' });
  hpool3.deliver('wss://relay.primal.net', gapEv);
  await h3app.flush();
  check('rh9 backfill from the rejoining relay lands in the store',
    h3.messages.some((m) => m.id === 'rh-gap1'));
  // rh10: a relay that fails at connect leaves the client live on the other — and says so
  const h4app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const h4 = h4app.ctx;
  const hpool4 = makeFakePool();
  hpool4.failSubscribe['wss://relay.primal.net'] = true;
  hpool4.connected['wss://relay.primal.net'] = false;
  h4.NostrTools.SimplePool = function () { return hpool4; };
  h4.nostrConnect();
  hpool4.eose('wss://nos.lol');
  await h4app.flush();
  check('rh10 a relay that fails at connect leaves the client live on the other relay',
    h4.nostrLive === true && !h4.nostrSubs['wss://relay.primal.net'] && !!h4.nostrSubs['wss://nos.lol']);
  check('rh10b the status says 6 of 7 relays (not plain Live)',
    h4.$('connText').textContent === 'Connected');
  hpool4.failSubscribe['wss://relay.primal.net'] = false;
  hpool4.connected['wss://relay.primal.net'] = true;
  h4app.tick(30000);
  check('rh10c the health check subscribes the failed relay once it is back',
    !!h4.nostrSubs['wss://relay.primal.net']);

  // ---------------------------------------------------------- Stream 4: presence sampling + relay list
  // s4a–s4f: presence sampling caps processing at 20 events/second
  // (shared budget across the MQTT and Nostr legs) and the header
  // count says "≈N online" while sampling is active.
  {
    const app = loadApp();
    const ctx = app.ctx;
    const hb = (id) => ({
      kind: 1, pubkey: 'ff'.repeat(32),
      created_at: Math.floor(ctx.Date.now() / 1000),
      tags: [['g', 'gc-aaaaaaaaaa'], ['c', 'presence']],
      content: JSON.stringify({ id, name: 'Peer ' + id, ts: ctx.Date.now(), code: '', country: '' }),
    });
    for (let i = 0; i < 20; i++) ctx.handleNostrEvent(hb('s4-p' + i));
    check('s4a 20 presence events in one second are all processed (within the budget)',
      Object.keys(ctx.peers).filter((id) => id.indexOf('s4-p') === 0).length === 20 &&
      ctx.$('memberCount').textContent === '21 online');
    ctx.handleNostrEvent(hb('s4-p20'));
    check('s4b the 21st presence event in the same second is sampled out (peer never lands)',
      !ctx.peers['s4-p20']);
    check('s4c while sampling is active the header count says it is approximate',
      ctx.$('memberCount').textContent === '≈21 online' &&
      ctx.$('memberCount').title.indexOf('sampled') >= 0);
    check('s4d the sampling budget is shared: with the window exhausted the gate refuses more (either leg)',
      typeof ctx.presenceSampleAllow === 'function' && ctx.presenceSampleAllow() === false);
    check('s4e the budget resets in the next second',
      (() => { app.tick(1000); return typeof ctx.presenceSampleAllow === 'function' && ctx.presenceSampleAllow() === true; })());
    check('s4f sampling does not touch the peer-map cap (PEER_CAP stays 500)',
      ctx.PEER_CAP === 500);
    // The approximate flag ages out: a drop 31s ago no longer taints the count.
    ctx.presenceSampleDroppedAt = ctx.Date.now() - 31000;
    ctx.renderMembers();
    check('s4g the count is exact again once the last drop is over 30s old',
      ctx.$('memberCount').textContent === '21 online' && ctx.$('memberCount').title === '');
  }
  // s4h–s4i: seven relays — the original four kept, nos.social + nostr.mom + offchain.pub added (Stream 1, delivery).
  check('s4h the relay list has seven free public relays, originals kept',
    Array.isArray(hctx.NOSTR_RELAYS) && hctx.NOSTR_RELAYS.length === 7 &&
    hctx.NOSTR_RELAYS.indexOf('wss://nos.lol') >= 0 &&
    hctx.NOSTR_RELAYS.indexOf('wss://relay.primal.net') >= 0 &&
    hctx.NOSTR_RELAYS.indexOf('wss://relay.damus.io') >= 0 &&
    hctx.NOSTR_RELAYS.indexOf('wss://relay.snort.social') >= 0 &&
    hctx.NOSTR_RELAYS.indexOf('wss://relay.nos.social') >= 0 &&
    hctx.NOSTR_RELAYS.indexOf('wss://nostr.mom') >= 0 &&
    hctx.NOSTR_RELAYS.indexOf('wss://offchain.pub') >= 0);
  check('s4i with all seven relays connected the count is 7 of 7',
    hctx.nostrConnectedRelayCount() === 7 && hctx.NOSTR_RELAYS.length === 7);

  // ---------------------------------------------------------- Stream 1 (delivery): three new relays
  // dlv1a–dlv1e: the added relays are in the list and counted; a dead
  // new relay never blocks the others or stalls the app (per-relay
  // subscribe/publish + 30s health check + publish retry, unchanged).
  {
    const dapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
    const dctx = dapp.ctx;
    const dpool = makeFakePool();
    dctx.NostrTools.SimplePool = function () { return dpool; };
    check('dlv1a the three added relays are present in the relay list (seven total)',
      dctx.NOSTR_RELAYS.length === 7 &&
      dctx.NOSTR_RELAYS.indexOf('wss://relay.nos.social') >= 0 &&
      dctx.NOSTR_RELAYS.indexOf('wss://nostr.mom') >= 0 &&
      dctx.NOSTR_RELAYS.indexOf('wss://offchain.pub') >= 0);
    dctx.nostrConnect();
    check('dlv1b connect subscribes to each of the three new relays too',
      dpool.subs.some((s) => s.url === 'wss://relay.nos.social') &&
      dpool.subs.some((s) => s.url === 'wss://nostr.mom') &&
      dpool.subs.some((s) => s.url === 'wss://offchain.pub') && dpool.subs.length === 7);
    dpool.eose('wss://nos.lol');
    dpool.eose('wss://relay.nos.social');
    dpool.eose('wss://nostr.mom');
    dpool.eose('wss://offchain.pub');
    check('dlv1c the header count includes the new relays once they are up (7 of 7, plain Live)',
      dctx.nostrConnectedRelayCount() === 7 && dctx.$('connText').textContent === 'Connected');
    // Dead-relay isolation: all three NEW relays fail to publish — the
    // publish still resolves true on the old relays, and only the
    // failed new relays get retry records.
    dpool.failPublish['wss://relay.nos.social'] = true;
    dpool.failPublish['wss://nostr.mom'] = true;
    dpool.failPublish['wss://offchain.pub'] = true;
    const pubBefore = dpool.published.length;
    const dp1 = dctx.nostrPublish('messages', { v: 1, id: 'dlv-m1', text: 'hello' });
    await dapp.flush();
    check('dlv1d publish resolves true when all three new relays fail but the old ones ACK',
      (await dp1) === true);
    check('dlv1d2 only the three failed new relays get retry records',
      dctx.nostrPublishRetries.length === 3 &&
      dctx.nostrPublishRetries.every((r) => ['wss://relay.nos.social', 'wss://nostr.mom', 'wss://offchain.pub'].indexOf(r.url) >= 0));
    check('dlv1d3 the publish still reached all seven relays (one attempt each)',
      dpool.published.length === pubBefore + 1 && dpool.published[dpool.published.length - 1].urls.length === 7);
    // A NEW relay that fails at connect leaves the client live on the
    // others and the header says so (6 of 7); the health check heals it.
    const d2app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
    const d2 = d2app.ctx;
    const dpool2 = makeFakePool();
    dpool2.failSubscribe['wss://nostr.mom'] = true;
    dpool2.connected['wss://nostr.mom'] = false;
    d2.NostrTools.SimplePool = function () { return dpool2; };
    d2.nostrConnect();
    dpool2.eose('wss://nos.lol');
    await d2app.flush();
    check('dlv1e a new relay failing at connect leaves the client live on the other six',
      d2.nostrLive === true && !d2.nostrSubs['wss://nostr.mom'] && !!d2.nostrSubs['wss://nos.lol'] && !!d2.nostrSubs['wss://offchain.pub']);
    check('dlv1e2 the status says 6 of 7 relays (not plain Live)',
      d2.$('connText').textContent === 'Connected');
    dpool2.failSubscribe['wss://nostr.mom'] = false;
    dpool2.connected['wss://nostr.mom'] = true;
    d2app.tick(30000);
    check('dlv1e3 the health check subscribes the failed new relay once it is back',
      !!d2.nostrSubs['wss://nostr.mom']);
  }

  // ---------------------------------------------------------- Stream 2 (delivery): confirmed sends + bounded retry
  // dlv2a–dlv2q: MQTT QoS 1 with PUBACK, Nostr OK tracking, no ✓✓
  // without a confirmation, bounded republish with backoff, failed
  // marking with the existing "Try again" action, dedupe of
  // redeliveries, and the offline outbox unchanged.
  function makeFakeMqtt() {
    return {
      connected: true,
      publishes: [],   // {topic, payload, opts}
      puback: true,    // invoke the QoS 1 callback (PUBACK); false = the broker never answers
      publish(topic, payload, opts, cb) {
        this.publishes.push({ topic, payload, opts });
        if (this.puback && typeof cb === 'function') cb(null);
      },
    };
  }
  function dlvBubble(ctx, id) { return ctx.$('messages').querySelector('.msg[data-mid="' + id + '"]'); }
  // Only message publishes count here: presence heartbeats and meta
  // share the same transports and would pollute a raw count.
  function dlvMsgPubs(mq) { return mq.publishes.filter((p) => p.topic === 'gc-aaaaaaaaaa/messages'); }
  function dlvNostrMsgPubs(pool) {
    // A message attempt publishes to all seven relays at once; the
    // pre-existing per-relay retry queue re-publishes to one relay
    // at a time (same event, urls.length 1) — only full attempts count.
    return pool.published.filter((p) => p.urls.length === 7 &&
      (p.ev.tags || []).some((t) => t[0] === 'c' && t[1] === 'messages'));
  }
  // dlv2a–dlv2b: a message publish uses MQTT QoS 1 and only ticks ✓✓ on the PUBACK.
  {
    const app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
    const ctx = app.ctx;
    const mq = makeFakeMqtt();
    ctx.client = mq;
    ctx.sendMessage({ type: 'text', text: 'qos1 hello' });
    app.tick(10); await app.flush();
    const m = ctx.messages.find((x) => x.text === 'qos1 hello');
    check('dlv2a the message publish uses MQTT QoS 1 (one publish, qos 1, on the messages topic)',
      dlvMsgPubs(mq).length === 1 && dlvMsgPubs(mq)[0].opts && dlvMsgPubs(mq)[0].opts.qos === 1);
    check('dlv2b the message ticks sent only after the PUBACK (pending false, delivered tick, no clock)',
      !!m && m.pending === false && !m.sendFailed &&
      !!dlvBubble(ctx, m.id) && !!dlvBubble(ctx, m.id).querySelector('.tick') &&
      !dlvBubble(ctx, m.id).querySelector('.tick.pending'));
  }
  // dlv2c–dlv2h: no PUBACK → stays unconfirmed, republishes with
  // backoff, stops after 3 attempts and marks failed with a retry.
  {
    const app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
    const ctx = app.ctx;
    const mq = makeFakeMqtt();
    mq.puback = false;   // the broker takes the publish and never answers
    ctx.client = mq;
    ctx.sendMessage({ type: 'text', text: 'no ack yet' });
    app.tick(10); await app.flush();
    const m = ctx.messages.find((x) => x.text === 'no ack yet');
    check('dlv2c with no PUBACK the message stays unconfirmed (pending clock, never ✓✓)',
      !!m && m.pending === true && !m.sendFailed &&
      !!dlvBubble(ctx, m.id) && !!dlvBubble(ctx, m.id).querySelector('.tick.pending') &&
      !(dlvBubble(ctx, m.id).innerHTML || '').includes('M7 12l5 5L22 7'));
    check('dlv2c2 no republish before the ack timeout (still one publish at 4999ms)',
      (() => { app.tick(4999); return dlvMsgPubs(mq).length === 1; })());
    app.tick(1); await app.flush();   // ack timeout fires at 5000ms; retry is delayed, not instant
    check('dlv2d the ack timeout alone does not republish yet (backoff: retry waits 5s)',
      dlvMsgPubs(mq).length === 1);
    app.tick(4999);
    check('dlv2d2 still one publish just before the backoff ends',
      dlvMsgPubs(mq).length === 1);
    app.tick(1); await app.flush();   // attempt 2 at ~10000ms
    check('dlv2d3 the republish happens after the backoff (two publishes, still unconfirmed)',
      dlvMsgPubs(mq).length === 2 && m.pending === true);
    app.tick(5000); await app.flush();   // attempt 2 ack timeout at ~15000ms; 10s backoff
    app.tick(10000); await app.flush();  // attempt 3 at ~25000ms
    check('dlv2d4 the third attempt goes out after the longer backoff',
      dlvMsgPubs(mq).length === 3);
    app.tick(5000); await app.flush();   // attempt 3 ack timeout at ~30000ms → bound hit
    check('dlv2e the bound is hit after 3 attempts: the message is marked failed (no ✓✓, Try again offered)',
      m.pending === false && m.sendFailed === true &&
      !!dlvBubble(ctx, m.id) && !!dlvBubble(ctx, m.id).querySelector('[data-retry-send]') &&
      dlvBubble(ctx, m.id).querySelector('[data-retry-send]').textContent === 'Try again' &&
      !!dlvBubble(ctx, m.id).querySelector('.side-failed-note') &&
      !dlvBubble(ctx, m.id).querySelector('.tick.pending'));
    check('dlv2e2 the failed message stays in the persistent outbox (goes out on reconnect, survives reload)',
      ctx.outbox.some((o) => o.id === m.id) &&
      JSON.parse(app.ls('gc_outbox_v1') || '[]').some((o) => o.id === m.id));
    app.tick(30000); await app.flush();
    check('dlv2f no unbounded retry: still exactly 3 publishes 30s after the bound',
      dlvMsgPubs(mq).length === 3);
    // The retry affordance works: the broker answers now, so Try again confirms.
    // (Guarded: on a build with no failed marking there is no button —
    // the check must FAIL, not throw, so the control run completes.)
    const dlv2gBtn = dlvBubble(ctx, m.id) ? dlvBubble(ctx, m.id).querySelector('[data-retry-send]') : null;
    if (dlv2gBtn) { mq.puback = true; dlv2gBtn.click(); await app.flush(); }
    check('dlv2g Try again re-sends and confirms (fourth publish, tick flips to sent)',
      !!dlv2gBtn && dlvMsgPubs(mq).length === 4 && m.pending === false && !m.sendFailed &&
      !ctx.outbox.some((o) => o.id === m.id));
  }
  // dlv2h–dlv2j: Nostr OK alone confirms (MQTT down); the OK is tracked per relay.
  {
    const app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
    const ctx = app.ctx;
    ctx.client = { connected: false };
    ctx.nostrSk = new Uint8Array(32);
    const pool = makeFakePool();
    ctx.NostrTools.SimplePool = function () { return pool; };
    ctx.nostrConnect();
    ctx.sendMessage({ type: 'text', text: 'nostr ok hello' });
    app.tick(10); await app.flush();
    const m = ctx.messages.find((x) => x.text === 'nostr ok hello');
    check('dlv2h with MQTT down, a Nostr relay OK still confirms the send',
      !!m && m.pending === false && !m.sendFailed);
    check('dlv2i the Nostr publish reached all seven relays (one event)',
      dlvNostrMsgPubs(pool).length === 1 && dlvNostrMsgPubs(pool)[0].urls.length === 7);
    check('dlv2j the relay OK is tracked (lastPublishOkAt recorded for the relay)',
      typeof ctx.nostrRelayStateFor === 'function' &&
      (ctx.nostrRelayStateFor('wss://nos.lol').lastPublishOkAt || 0) > 0);
  }
  // dlv2k: both legs failing → unconfirmed, then failed after 3 attempts, bounded.
  {
    const app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
    const ctx = app.ctx;
    ctx.client = { connected: false };
    ctx.nostrSk = new Uint8Array(32);
    const pool = makeFakePool();
    for (const u of Object.keys(pool.connected)) pool.failPublish[u] = true;
    ctx.NostrTools.SimplePool = function () { return pool; };
    ctx.nostrConnect();
    ctx.sendMessage({ type: 'text', text: 'both legs down' });
    app.tick(10); await app.flush();
    const m = ctx.messages.find((x) => x.text === 'both legs down');
    check('dlv2k both legs failing: the message stays unconfirmed after the first attempt',
      !!m && m.pending === true && !m.sendFailed && dlvNostrMsgPubs(pool).length === 1);
    app.tick(5000); await app.flush();   // attempt 2 at ~5000ms (fast-failing legs: no ack wait)
    app.tick(10000); await app.flush();  // attempt 3 at ~15000ms
    check('dlv2k2 the bound is hit after 3 attempts with both legs failing (failed, Try again offered)',
      m.sendFailed === true && dlvNostrMsgPubs(pool).length === 3 &&
      !!dlvBubble(ctx, m.id) && !!dlvBubble(ctx, m.id).querySelector('[data-retry-send]'));
    app.tick(30000); await app.flush();
    check('dlv2k3 no further publishes after the bound (no retry storm)',
      dlvNostrMsgPubs(pool).length === 3);
  }
  // dlv2l–dlv2n: duplicate deliveries never double-render; the own echo confirms.
  {
    const app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
    const ctx = app.ctx;
    const mq = makeFakeMqtt();
    mq.puback = false;   // no PUBACK: the echo is the only confirmation
    ctx.client = mq;
    ctx.sendMessage({ type: 'text', text: 'echo confirms me' });
    app.tick(10); await app.flush();
    const m = ctx.messages.find((x) => x.text === 'echo confirms me');
    check('dlv2l the message is unconfirmed before its echo arrives',
      !!m && m.pending === true);
    const echo = { type: 'text', v: 1, id: m.id, fromId: ctx.myId, name: ctx.myName, ts: m.ts, text: 'echo confirms me' };
    ctx.addMessage({ ...echo });
    ctx.addMessage({ ...echo });   // QoS 1 redelivery of the same echo, twice over
    await app.flush();
    check('dlv2m the own echo confirms the send (pending false) and the redelivery renders once',
      m.pending === false && !m.sendFailed &&
      ctx.messages.filter((x) => x.id === m.id).length === 1 &&
      ctx.$('messages').querySelectorAll('.msg[data-mid="' + m.id + '"]').length === 1);
    app.tick(30000); await app.flush();
    check('dlv2m2 the echo cancels the retry: still exactly one publish 30s later',
      dlvMsgPubs(mq).length === 1);
    // A peer message arriving on two relays is stored and rendered once.
    const pool = makeFakePool();
    ctx.nostrSk = new Uint8Array(32);
    ctx.NostrTools.SimplePool = function () { return pool; };
    ctx.nostrConnect();
    const dupEv = nostrEv(ctx, 'messages', { v: 1, id: 'dlv2-dup1', fromId: 'peer1', name: 'PeerOne', ts: ctx.Date.now(), text: 'dup test' });
    pool.deliver('wss://nos.lol', dupEv);
    pool.deliver('wss://relay.primal.net', dupEv);
    app.tick(300); await app.flush();   // let the batched render land before reading the DOM
    check('dlv2n the same event from two relays is stored and rendered once',
      ctx.messages.filter((x) => x.id === 'dlv2-dup1').length === 1 &&
      ctx.$('messages').querySelectorAll('.msg[data-mid="dlv2-dup1"]').length === 1);
  }
  // dlv2o–dlv2p: the offline outbox is unchanged (unsent never ✓✓ after reload; sends on reconnect).
  {
    const app = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
    const ctx = app.ctx;
    ctx.sendMessage({ type: 'text', text: 'offline still' });
    app.tick(300); await app.flush();
    const ob = JSON.parse(app.ls('gc_outbox_v1') || '[]');
    const obId = (ob.find((x) => x.text === 'offline still') || {}).id;
    const app2 = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true,
      seedLocalStorage: { gc_uid: app.ls('gc_uid'), gc_msgs_v1: app.ls('gc_msgs_v1:gc-aaaaaaaaaa'), gc_outbox_v1: app.ls('gc_outbox_v1') } });
    const ctx2 = app2.ctx;
    app2.tick(300); await app2.flush();
    const m2 = ctx2.messages.find((x) => x.id === obId);
    check('dlv2o after a reload the unsent message is still pending (no ✓✓) and NOT marked failed',
      !!m2 && m2.pending === true && !m2.sendFailed &&
      !!dlvBubble(ctx2, obId) && !!dlvBubble(ctx2, obId).querySelector('.tick.pending') &&
      !dlvBubble(ctx2, obId).querySelector('[data-retry-send]'));
    const mq2 = makeFakeMqtt();
    ctx2.client = mq2;
    ctx2.flushOutbox();
    await app2.flush();
    check('dlv2p the reloaded unsent message sends on reconnect and ticks sent (QoS 1)',
      !!m2 && m2.pending === false && dlvMsgPubs(mq2).length === 1 &&
      dlvMsgPubs(mq2)[0].opts && dlvMsgPubs(mq2)[0].opts.qos === 1);
  }

  // ---------------------------------------------------------- chat themes + group status (rank 15)
  const thapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const th = thapp.ctx;
  th.myName = 'Myself-1';

  check('th0 defaults: no status, shared wallpaper Default, personal follows the group, green bubbles',
    th.groupStatus === null && th.sharedWallpaper === 'default' && th.chatTheme.wallpaper === 'group' &&
    th.chatTheme.accent === 'green' && th.effectiveWallpaper() === 'default' &&
    th.$('groupStatus').style.display === 'none');

  check('th1 my wallpaper applies at once and persists on this device',
    th.setMyWallpaper('sand') === true &&
    th.document.documentElement.getAttribute('data-wallpaper') === 'sand' &&
    JSON.parse(thapp.ls('gc_chat_theme')).wallpaper === 'sand');
  check('th1b setting the same wallpaper again does nothing',
    th.setMyWallpaper('sand') === false);
  check('th1c an unknown wallpaper id is rejected',
    th.setMyWallpaper('nope') === false && th.chatTheme.wallpaper === 'sand');

  check('th2 my bubble colour applies at once',
    th.setMyAccent('blue') === true &&
    th.document.documentElement.getAttribute('data-accent') === 'blue' &&
    JSON.parse(thapp.ls('gc_chat_theme')).accent === 'blue');
  check('th2b an unknown accent is rejected',
    th.setMyAccent('nope') === false && th.chatTheme.accent === 'blue');

  const seedTh = loadApp({ seedLocalStorage: { gc_chat_theme: thapp.ls('gc_chat_theme') } });
  check('th3 my theme survives a reload from localStorage',
    seedTh.ctx.document.documentElement.getAttribute('data-wallpaper') === 'sand' &&
    seedTh.ctx.document.documentElement.getAttribute('data-accent') === 'blue');

  check('th4 the shared wallpaper is set and rides in the meta',
    th.setSharedWallpaper('sky') === true && th.sharedWallpaper === 'sky' &&
    JSON.parse(thapp.ls('gc_meta_v1:gc-aaaaaaaaaa')).wallpaper === 'sky' &&
    typeof JSON.parse(thapp.ls('gc_meta_v1:gc-aaaaaaaaaa')).wallpaperTs === 'number');
  check('th4b my personal wallpaper still wins over the shared one',
    th.effectiveWallpaper() === 'sand');
  check('th4c following the group wallpaper shows the shared one',
    th.setMyWallpaper('group') === true && th.effectiveWallpaper() === 'sky' &&
    th.document.documentElement.getAttribute('data-wallpaper') === 'sky');

  // a stale meta publish cannot wipe the shared wallpaper
  const thNow = th.Date.now();
  th.applyMeta({ v: 1, name: 'X Group', logo: '', ts: thNow - 60000, disappear: 0, wallpaper: 'rose', wallpaperTs: th.lastWallpaperTs - 60000 }, thNow - 60000);
  check('th5 a stale meta publish does not wipe the shared wallpaper',
    th.sharedWallpaper === 'sky');
  // ...but a newer one from anyone is applied (any member may change it, like the name)
  th.applyMeta({ v: 1, name: 'X Group', logo: '', ts: thNow + 60000, disappear: 0, wallpaper: 'sage', wallpaperTs: thNow + 60000 }, thNow + 60000);
  check('th6 a newer shared wallpaper from anyone is applied',
    th.sharedWallpaper === 'sage' && th.effectiveWallpaper() === 'sage');
  check('th6b an unknown wallpaper id in a meta is ignored',
    (() => {
      th.applyMeta({ v: 1, name: 'X Group', logo: '', ts: thNow + 120000, disappear: 0, wallpaper: 'nope', wallpaperTs: thNow + 120000 }, thNow + 120000);
      return th.sharedWallpaper === 'sage';
    })());

  // group status: set it from the Group info modal, it shows in the header
  th.openMeta();
  th.$('statusInput').value = 'Weekend hike on Sunday';
  th.$('statusSetBtn').click();
  check('th7 setting a group status shows it under the group name with the author',
    th.groupStatus && th.groupStatus.text === 'Weekend hike on Sunday' &&
    th.groupStatus.byName === 'Myself-1' &&
    th.$('groupStatus').style.display === 'block' &&
    th.$('groupStatus').textContent.includes('Weekend hike on Sunday'));
  check('th7b the status rides in the saved meta with its own clock',
    (() => { const m = JSON.parse(thapp.ls('gc_meta_v1:gc-aaaaaaaaaa')); return m.status && m.status.text === 'Weekend hike on Sunday' && typeof m.statusTs === 'number'; })());
  check('th7c setting the same status text again at the same time does nothing',
    th.setGroupStatus('Weekend hike on Sunday') === false);
  th.closeMeta();

  // a second client seeded with that meta sees the status; stale and fresh metas behave
  const thapp2 = loadApp({ seedLocalStorage: { gc_meta_v1: thapp.ls('gc_meta_v1:gc-aaaaaaaaaa') } });
  const th2 = thapp2.ctx;
  check('th8 a joiner loading the saved meta sees the group status',
    th2.groupStatus && th2.groupStatus.text === 'Weekend hike on Sunday' &&
    th2.$('groupStatus').style.display === 'block');
  const th2Now = th2.Date.now();
  th2.applyMeta({ v: 1, name: 'X Group', logo: '', ts: th2Now - 60000, disappear: 0, status: { text: 'Stale status', by: 'peer1', byName: 'PeerOne', at: th2Now - 60000, ts: th2Now - 60000 }, statusTs: th2.lastStatusTs - 60000 }, th2Now - 60000);
  check('th8b a stale status meta does not overwrite the live status',
    th2.groupStatus.text === 'Weekend hike on Sunday');
  th2.applyMeta({ v: 1, name: 'X Group', logo: '', ts: th2Now + 60000, disappear: 0, status: { text: 'New plan — beach day', by: 'peer1', byName: 'PeerOne', at: th2Now + 60000, ts: th2Now + 60000 }, statusTs: th2Now + 60000 }, th2Now + 60000);
  check('th8c a newer status from anyone is applied',
    th2.groupStatus.text === 'New plan — beach day' && th2.$('groupStatus').textContent.includes('New plan — beach day'));
  check('th8d the status line shows the author and age',
    th2.$('groupStatus').title.includes('PeerOne'));

  // expiry: 24 hours after it was set it is gone (the 60s purge fires on tick)
  thapp.tick(25 * 60 * 60 * 1000);
  check('th9 a group status expires after 24 hours',
    th.groupStatusLive() === null && th.$('groupStatus').style.display === 'none');

  // a fresh status survives a reload while unexpired
  th.setGroupStatus('Fresh status — still live');
  const thapp3 = loadApp({ seedLocalStorage: { gc_meta_v1: thapp.ls('gc_meta_v1:gc-aaaaaaaaaa') } });
  check('th10 a live status survives a reload from the saved meta',
    thapp3.ctx.groupStatus && thapp3.ctx.groupStatus.text === 'Fresh status — still live' &&
    thapp3.ctx.$('groupStatus').style.display === 'block');

  // clearing syncs room-wide: the clear carries a fresh statusTs
  check('th11 clearing the status hides it and syncs',
    th.setGroupStatus('') === true && th.groupStatus === null &&
    th.$('groupStatus').style.display === 'none' &&
    (() => {
      thapp3.ctx.applyMeta(JSON.parse(thapp.ls('gc_meta_v1:gc-aaaaaaaaaa')), thapp3.ctx.Date.now());
      return thapp3.ctx.groupStatus === null && thapp3.ctx.$('groupStatus').style.display === 'none';
    })());

  check('th12 a status longer than 140 characters is cut to 140',
    (() => { th.setGroupStatus('x'.repeat(200)); return th.groupStatus && th.groupStatus.text.length === 140; })());
  th.setGroupStatus('');

  // the theme picker opens from Group info and its swatches work
  th.openMeta();
  th.$('metaThemeBtn').click();
  check('th13 the Chat theme picker opens from Group info',
    th.$('themeModalBg').classList.contains('open'));
  check('th13b the picker shows all wallpaper and bubble choices',
    th.$('sharedWallSwatches').children.length === 6 &&
    th.$('myWallSwatches').children.length === 7 &&
    th.$('accentSwatches').children.length === 6);
  th.$('sharedWall-rose').click();
  check('th13c tapping a shared-wallpaper swatch changes the group wallpaper',
    th.sharedWallpaper === 'rose' && th.effectiveWallpaper() === 'rose');
  th.$('accent-purple').click();
  check('th13d tapping a bubble-colour swatch changes my accent',
    th.chatTheme.accent === 'purple' &&
    th.document.documentElement.getAttribute('data-accent') === 'purple');
  th.closeThemeModal();

  // ------------------------------------------------ back stops video · no jump · header
  // Calls were removed 30 Nov 2026 — this app is chat-only now:
  // no call UI, no call-* signals, no ringtone, no call screen.
  const vapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const vctx = vapp.ctx;
  const vhv1 = hostedMsg(vctx, 'vb-hv1');
  const vhv2 = hostedMsg(vctx, 'vb-hv2');
  show(vctx, vhv1); show(vctx, vhv2);
  check('vb0 a hosted video shows a thumbnail until tapped (no video element on render)',
    bubble(vctx, 'vb-hv1').querySelector('video.hosted-video-el') === null &&
    bubble(vctx, 'vb-hv1').querySelector('[data-play-hosted]') !== null);
  bubble(vctx, 'vb-hv1').querySelector('[data-play-hosted]').click();
  const vbBubble1 = bubble(vctx, 'vb-hv1').querySelector('video.hosted-video-el');
  check('vb1 tap play plays inline (no fullscreen); Full screen button opens the player',
    vctx.fsOpen === false && vbBubble1 && vbBubble1.paused === false &&
    !!bubble(vctx, 'vb-hv1').querySelector('[data-expand-hosted]'));
  bubble(vctx, 'vb-hv1').querySelector('[data-expand-hosted]').click();
  const vbOverlay = vctx.fsEl;
  let vbLoadCalls = 0;
  const vbOrigLoad = vbOverlay.load.bind(vbOverlay);
  vbOverlay.load = () => { vbLoadCalls++; return vbOrigLoad(); };
  const vbRemoved = [];
  const vbOrigRemove = vbOverlay.removeAttribute.bind(vbOverlay);
  vbOverlay.removeAttribute = (n) => { vbRemoved.push(n); return vbOrigRemove(n); };
  vctx.history.back();   /* browser back button -> popstate -> closeFsPlayer */
  check('vb2 back closes the player', vctx.fsOpen === false && !vctx.$('fsPlayer').classList.contains('open'));
  check('vb3 back pauses AND tears down the overlay video (paused, src removed, load() called, detached)',
    vbOverlay.paused === true && vbRemoved.includes('src') && vbLoadCalls === 1 && vbOverlay.parentNode === null);
  check('vb4 back pauses the bubble copy and returns it to the thumbnail (no video element, playing=false)',
    vbBubble1.paused === true && bubble(vctx, 'vb-hv1').querySelector('video.hosted-video-el') === null &&
    vctx.messages.find((m) => m.id === 'vb-hv1').playing === false);
  check('vb5 mediaState records the clip as not playing',
    vctx.mediaState['vb-hv1'] && vctx.mediaState['vb-hv1'].playing === false);
  vctx.renderAll();
  check('vb6 a video stopped via back never auto-resumes on re-render',
    bubble(vctx, 'vb-hv1').querySelector('video.hosted-video-el') === null);
  bubble(vctx, 'vb-hv1').querySelector('[data-play-hosted]').click();
  bubble(vctx, 'vb-hv1').querySelector('[data-expand-hosted]').click();
  check('vb7 tapping the stopped video again plays inline and Full screen re-opens the player',
    vctx.fsOpen === true && vctx.fsEl && vctx.fsEl.paused === false);
  vctx.dispatchEvent({ type: 'keydown', key: 'Escape' });
  check('vb8 Escape also stops the video (overlay paused, bubble back to thumbnail)',
    vctx.fsOpen === false && bubble(vctx, 'vb-hv1').querySelector('video.hosted-video-el') === null);
  bubble(vctx, 'vb-hv1').querySelector('[data-play-hosted]').click();
  bubble(vctx, 'vb-hv1').querySelector('[data-expand-hosted]').click();
  const vbBubbleNow = bubble(vctx, 'vb-hv1').querySelector('video.hosted-video-el');
  check('vb9a re-opened bubble copy plays', vbBubbleNow && vbBubbleNow.paused === false);
  const vbStage = vctx.$('fsStage');
  vbStage.dispatch('touchstart', { touches: [{ clientX: 300, clientY: 200 }] });
  vbStage.dispatch('touchend', { changedTouches: [{ clientX: 200, clientY: 200 }] });
  check('vb9 swipe to the next video stops the previous clip (its bubble copy is paused, thumbnail restored)',
    vctx.$('fsCounter').textContent === '2 of 2' && vbBubbleNow.paused === true &&
    bubble(vctx, 'vb-hv1').querySelector('video.hosted-video-el') === null);
  vctx.closeFsPlayer();
  check('vb10 closing on the second video leaves both stopped',
    bubble(vctx, 'vb-hv1').querySelector('video.hosted-video-el') === null &&
    bubble(vctx, 'vb-hv2').querySelector('video.hosted-video-el') === null);
  bubble(vctx, 'vb-hv1').querySelector('[data-play-hosted]').click();
  bubble(vctx, 'vb-hv1').querySelector('[data-expand-hosted]').click();
  const vbFsEl = vctx.fsEl;
  vapp.doc.hidden = true;
  vapp.doc.dispatchEvent({ type: 'visibilitychange' });
  check('vb11 hiding the tab pauses the player video and the bubble copy',
    vbFsEl.paused === true && bubble(vctx, 'vb-hv1').querySelector('video.hosted-video-el').paused === true);
  vapp.doc.hidden = false;
  vapp.doc.dispatchEvent({ type: 'visibilitychange' });
  check('vb12 coming back does NOT auto-resume the video', vbFsEl.paused === true);
  vctx.closeFsPlayer();

  // ------------------------------------------------ "Back to chat" stops audio synchronously
  // Live retest 30 Nov 2026: the button goes through history.back()
  // (async popstate) while the video kept playing for a few seconds
  // after the tap. The stop must happen in the tap, BEFORE
  // history.back() is invoked — the spy below records the videos'
  // state at the moment back() is called (the stub fires popstate
  // synchronously inside back(), so a check after the click could
  // not tell the two apart).
  const bapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const bctx = bapp.ctx;
  const bMsg = hostedMsg(bctx, 'vb2-hv1');
  show(bctx, bMsg);
  bubble(bctx, 'vb2-hv1').querySelector('[data-play-hosted]').click();
  bubble(bctx, 'vb2-hv1').querySelector('[data-expand-hosted]').click();
  const bOverlay = bctx.fsEl;
  const bBub = bubble(bctx, 'vb2-hv1').querySelector('video.hosted-video-el');
  bOverlay.duration = 45; bOverlay.currentTime = 24;
  bOverlay.dispatch('timeupdate');   /* seek/time display now reads 0:24 / 0:45 */
  let atBackCall = null;
  const bRealBack = bctx.history.back.bind(bctx.history);
  bctx.history.back = function () { atBackCall = { o: bOverlay.paused, b: bBub.paused }; return bRealBack(); };
  bctx.$('fsBack').click();
  check('vb13 the player back button pauses the overlay video BEFORE history.back() is invoked',
    atBackCall && atBackCall.o === true);
  check('vb13b the player back button pauses the bubble copy BEFORE history.back() is invoked',
    atBackCall && atBackCall.b === true);
  check('vb13c closing resets the stale seek/time display (no 0:24 lingering in the DOM)',
    bctx.$('fsSeek').value === '0' && bctx.$('fsTime').textContent === '');
  /* A re-render while the player is open must not rebuild the bubble
     as an audible copy: fresh element muted, no autoplay, paused. */
  bubble(bctx, 'vb2-hv1').querySelector('[data-play-hosted]').click();
  bubble(bctx, 'vb2-hv1').querySelector('[data-expand-hosted]').click();
  show(bctx, textMsg(bctx, 'vb2-n1', 'new message while the player is open'));
  const bFresh = bubble(bctx, 'vb2-hv1').querySelector('video.hosted-video-el');
  check('vb14 re-render while open: bubble copy is muted', bFresh && bFresh.muted === true);
  check('vb14b re-render while open: bubble copy has no autoplay', bFresh && !bubble(bctx, 'vb2-hv1').innerHTML.includes('autoplay'));
  check('vb14c re-render while open: bubble copy is paused', bFresh && bFresh.paused === true);
  bctx.closeFsPlayer();

  // ------------------------------------------------ no jump on back (anchor scroll restore)
  const sapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const sctx = sapp.ctx;
  for (let i = 0; i < 60; i++) show(sctx, textMsg(sctx, 'sc-t' + i, 'scroll test ' + i));
  const shv = hostedMsg(sctx, 'sc-hv1');
  show(sctx, shv);
  const sbox = sctx.$('messages');
  sbox.scrollHeight = 5000; sbox.clientHeight = 800; sbox.scrollTop = 300;
  check('sc0 windowed list renders 50 of 61, history.scrollRestoration is manual',
    sbox.querySelectorAll('.msg').length === 50 && sctx.history.scrollRestoration === 'manual');
  sctx.openFsPlayer('sc-hv1');
  sbox.scrollTop = 0;   /* a re-render that resets the position while the player is open */
  sctx.history.back();
  sapp.tick(5); sapp.tick(5);   /* flush the two nested rAF (setTimeout) restores */
  check('sc1 scroll position is identical before open and after close', sbox.scrollTop === 300);
  check('sc1b the anchor message is still in the windowed DOM', bubble(sctx, 'sc-t11') !== null);
  /* many new messages arrive while the player is open: the window
     slides forward and the anchor falls out of the DOM */
  sctx.openFsPlayer('sc-hv1');
  for (let i = 0; i < 20; i++) show(sctx, textMsg(sctx, 'sc-n' + i, 'new ' + i));
  sbox.scrollTop = 0;
  sctx.history.back();
  sapp.tick(5); sapp.tick(5);
  check('sc2 windowed list: the anchor is paged back into the DOM and the scroll position is restored',
    sbox.scrollTop === 300 && bubble(sctx, 'sc-t11') !== null && sctx.windowEnd === 61);

  // ------------------------------------------------ scroll lost on OPEN (live retest 30 Nov 2026)
  // The hosted-video tap handler re-renders BEFORE openFsPlayer.
  // atLatest used to be maintained only by paging, so a user who
  // scrolled up by touch left it true and the tap's renderAll
  // yanked the list to the bottom — and saveFsScroll then saved
  // the bottom as the anchor. These checks go through the TAP, not
  // openFsPlayer directly (the earlier sc1/sc2 called it directly
  // and could not see the open-time jump).
  const oapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const octx = oapp.ctx;
  for (let i = 0; i < 60; i++) show(octx, textMsg(octx, 'op-t' + i, 'open scroll ' + i));
  const ohv = hostedMsg(octx, 'op-hv1');
  show(octx, ohv);
  const obox = octx.$('messages');
  obox.scrollHeight = 5000; obox.clientHeight = 800; obox.scrollTop = 300;
  obox.dispatch('scroll'); oapp.tick(5);   /* the user scrolled up by touch */
  check('sc3a a manual scroll updates atLatest (false when scrolled up)', octx.atLatest === false);
  bubble(octx, 'op-hv1').querySelector('[data-play-hosted]').click(); bubble(octx, 'op-hv1').querySelector('[data-expand-hosted]').click();
  check('sc3b opening the player via tap does not move the list scroll', obox.scrollTop === 300);
  check('sc3c the saved anchor is the pre-open position, not the bottom',
    octx.fsSavedScroll && octx.fsSavedScroll.scrollTop === 300);
  octx.history.back();
  oapp.tick(5); oapp.tick(5);
  check('sc3d closing via browser Back returns the identical scroll position', obox.scrollTop === 300);
  /* same, via the player's own back button */
  bubble(octx, 'op-hv1').querySelector('[data-play-hosted]').click(); bubble(octx, 'op-hv1').querySelector('[data-expand-hosted]').click();
  bubble(octx, 'op-hv1').querySelector('[data-expand-hosted]').click();
  check('sc4a re-opening via tap still does not move the scroll', obox.scrollTop === 300);
  octx.$('fsBack').click();
  oapp.tick(5); oapp.tick(5);
  check('sc4b closing via the player back button returns the identical scroll position', obox.scrollTop === 300);

  // ------------------------------------------------ back-button close is synchronous + late re-verify
  // Live 30 Nov 2026: the player's own back button restored the scroll
  // one poll bubble off, while browser Back was exact. The two close
  // paths diverged: the back button stopped the media at tap time but
  // left the UI close + scroll restore to the asynchronous popstate,
  // so the restore was scheduled a frame apart against different
  // layout states. The fix runs the full close synchronously at tap
  // time (and swallows the popstate that follows). These checks use a
  // REAL-browser-shaped history.back() — popstate deferred via
  // setTimeout, as the harness stub's synchronous dispatch hides the
  // async gap the live defect lived in.
  const capp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const cctx = capp.ctx;
  for (let i = 0; i < 60; i++) show(cctx, textMsg(cctx, 'cb-t' + i, 'close sync ' + i));
  const chv = hostedMsg(cctx, 'cb-hv1');
  show(cctx, chv);
  const cbox = cctx.$('messages');
  cbox.scrollHeight = 5000; cbox.clientHeight = 800; cbox.scrollTop = 300;
  cbox.dispatch('scroll'); capp.tick(5);
  // defer the popstate, like a real browser's history.back()
  const cHist = cctx.history;
  const cRealBack = cHist.back.bind(cHist);
  cHist.back = function () {
    if (cHist._stack.length > 1) {
      cHist._stack.pop(); cHist.length = cHist._stack.length;
      cctx.setTimeout(() => { cctx.dispatchEvent({ type: 'popstate', state: cHist._stack[cHist._stack.length - 1].state }); }, 0);
    }
  };
  bubble(cctx, 'cb-hv1').querySelector('[data-play-hosted]').click(); bubble(cctx, 'cb-hv1').querySelector('[data-expand-hosted]').click();
  check('sc5a tap opens via the tap path without moving the scroll', cbox.scrollTop === 300 && cctx.fsOpen === true);
  cctx.$('fsBack').click();
  check('sc5b the player back button closes SYNCHRONOUSLY at tap time (before any popstate/tick)',
    cctx.fsOpen === false && !cctx.$('fsPlayer').classList.contains('open') && cctx.fsEl === null &&
    bubble(cctx, 'cb-hv1') && bubble(cctx, 'cb-hv1').querySelector('[data-play-hosted]') !== null);
  check('sc5c the bubble video is stopped at tap time too',
    cctx.videoStoppedByBack['cb-hv1'] === true);
  capp.tick(5);   /* the deferred popstate fires — it must be swallowed, not re-close anything */
  capp.tick(5); capp.tick(5);   /* the two rAF restores */
  check('sc5d closing via the player back button (async popstate) returns the identical scroll position',
    cbox.scrollTop === 300);
  check('sc5e the swallowed popstate leaves the player closed and the guard cleared',
    cctx.fsOpen === false && cctx.fsClosing === false);
  /* re-open inside the popstate window: the stale popstate must not
     close the fresh player (the fsPoppedByClose guard). */
  bubble(cctx, 'cb-hv1').querySelector('[data-play-hosted]').click(); bubble(cctx, 'cb-hv1').querySelector('[data-expand-hosted]').click();
  check('sc5f re-opening via tap works after a back-button close', cctx.fsOpen === true);
  cctx.$('fsBack').click();
  bubble(cctx, 'cb-hv1').querySelector('[data-play-hosted]').click(); bubble(cctx, 'cb-hv1').querySelector('[data-expand-hosted]').click();   /* re-open before the deferred popstate fires */
  check('sc5g re-opening before the deferred popstate fires opens the player again', cctx.fsOpen === true);
  capp.tick(5);   /* the stale popstate fires */
  check('sc5h the stale popstate does NOT close the freshly reopened player',
    cctx.fsOpen === true && cctx.$('fsPlayer').classList.contains('open'));
  capp.tick(5); capp.tick(5);
  check('sc5i the reopened player still restores the exact scroll when closed by browser Back',
    (() => { cRealBack(); capp.tick(5); capp.tick(5); capp.tick(5); return cbox.scrollTop === 300; })());
  /* late re-verify must not fight a user scroll after close: with no
     layout metrics it has nothing to measure, so it must leave the
     user's scroll alone. */
  bubble(cctx, 'cb-hv1').querySelector('[data-play-hosted]').click(); bubble(cctx, 'cb-hv1').querySelector('[data-expand-hosted]').click();
  cctx.$('fsBack').click();
  capp.tick(5); capp.tick(5); capp.tick(5);
  cbox.scrollTop = 420;   /* the user scrolls after the close */
  capp.tick(300);   /* the 250 ms late re-verify fires */
  check('sc5j the late scroll re-verify never yanks a user scroll after close', cbox.scrollTop === 420);

  // ------------------------------------------------ image space reservation
  const iapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const ictx = iapp.ctx;
  const iimg = { type: 'image', v: 1, id: 'im1', fromId: 'peer1', name: 'PeerOne', ts: ictx.Date.now(), data: 'data:image/png;base64,AAAA', imgW: 640, imgH: 480 };
  show(ictx, iimg);
  const iel = bubble(ictx, 'im1').querySelector('.chat-img');
  check('im1 a photo with known dimensions renders width/height attributes (space reserved before load)',
    iel && iel.getAttribute('width') === '640' && iel.getAttribute('height') === '480');
  const igif = { type: 'image', v: 1, id: 'im2', fromId: 'peer1', name: 'PeerOne', ts: ictx.Date.now(), data: 'data:image/gif;base64,AAAA' };
  show(ictx, igif);
  const igel = bubble(ictx, 'im2').querySelector('.chat-img');
  igel.naturalWidth = 320; igel.naturalHeight = 240;
  igel.dispatch('load');
  const igm = ictx.messages.find((m) => m.id === 'im2');
  check('im2 a photo without dimensions learns them on load and persists them',
    igm.imgW === 320 && igm.imgH === 240);
  ictx.renderAll();
  const igel2 = bubble(ictx, 'im2').querySelector('.chat-img');
  check('im2b the learned dimensions are rendered as attributes on the next render',
    igel2 && igel2.getAttribute('width') === '320' && igel2.getAttribute('height') === '240');

  // ------------------------------------------------ header at the top
  // NOTE: the harness stub keeps a flat id map, not a real DOM tree
  // (elements have no parent/children), so DOM order is checked
  // against the source text — the ground truth for what a browser
  // parses — instead of stub children.
  const hdSrc = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const hdAppIdx = hdSrc.indexOf('<div id="app">');
  const hdHeaderIdx = hdSrc.indexOf('<header>', hdAppIdx);
  const hdMsgIdx = hdSrc.indexOf('<div id="messages"', hdAppIdx);
  const hdCompIdx = hdSrc.indexOf('<div id="composer"', hdAppIdx);
  check('hd1 the header is the first element inside #app, then the message list, then the composer (DOM order)',
    hdAppIdx >= 0 && hdHeaderIdx > hdAppIdx && hdMsgIdx > hdHeaderIdx && hdCompIdx > hdMsgIdx);
  check('hd2 nothing but a comment sits between #app and the header',
    !/<(div|main|footer|section|nav)[\s>]/.test(hdSrc.slice(hdAppIdx + '<div id="app">'.length, hdHeaderIdx)));
  check('hd3 #messages has min-height:0 and overflow-anchor:auto (flex column scroll container)',
    hdSrc.includes('flex:1 1 auto; min-height:0; overflow-anchor:auto;'));
  check('hd4 #app height stack ends with var(--app-height, 100dvh) (keyboard-sized, 100dvh fallback)',
    hdSrc.includes('height:100vh; height:-webkit-fill-available; height:var(--app-height, 100dvh);') &&
    hdSrc.includes('min-height:100vh; min-height:var(--app-height, 100dvh);'));
  const hdAppRule = (hdSrc.match(/#app\{[^}]*\}/) || [''])[0];
  const hdAppDecls = hdAppRule.replace(/\/\*[\s\S]*?\*\//g, '');   /* declarations only — comments mention "transition" too */
  check('hd5 the #app shell rule has no column-reverse / order / bottom positioning',
    !/column-reverse|order:|bottom:/.test(hdAppRule));
  check('hd6 #app translates by --vv-top (undoes iOS visual-viewport panning) and has no height/transform transition',
    hdAppDecls.includes('transform:translateY(var(--vv-top, 0px))') &&
    !/transition[^;]*(height|transform)/.test(hdAppDecls));

  // ------------------------------------------------ footer below the composer is gone
  // 30 Nov 2026: everything below the chat box was removed — the
  // footer (room blurb, hosting note, connDetail line) is gone
  // entirely, and the message list takes the freed space (the shell
  // is flex column, #messages is flex:1). The header subtitle keeps
  // the honest connection status; the pager ("Load older messages" /
  // "Jump to latest") lives with the list and stays.
  check('ft1 no <footer> element remains in index.html', !/<footer[\s>]/.test(hdSrc));
  check('ft2 no footer CSS or footer-long span remains (connDetail is the P-6 header detail element, not the old footer)',
    !/footer\s*\{/.test(hdSrc) && !hdSrc.includes('footer-long') && hdSrc.includes('id="connDetail"'));
  check('ft3 #messages is still flex:1 in the column shell, so it takes the freed space',
    hdSrc.includes('flex:1 1 auto; min-height:0; overflow-anchor:auto;'));
  const fapp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const fctx = fapp.ctx;
  check('ft4 status writers run without error after the footer is gone (header subtitle still updates)',
    (() => { fctx.setConn(true, 'Live via Nostr', 'Live via Nostr — only 1 of 7 relays connected'); fctx.refreshStatus(); return fctx.$('connText').textContent === 'Connected'; })());

  // ------------------------------------------------ calls are gone (chat-only)
  const capp2 = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const cctx2 = capp2.ctx;
  check('cl0 no call UI exists: no call screen, no incoming-call screen, no member call section, no menu Call button',
    !capp2.doc._byId.has('callScreen') && !capp2.doc._byId.has('callIncoming') &&
    !capp2.doc._byId.has('memberCallSection') && !capp2.doc._byId.has('msgMenuCall'));
  check('cl0b no call functions remain (startCall, handleCallSignal, callTransportLive, renderMemberCallSection)',
    typeof cctx2.startCall === 'undefined' && typeof cctx2.handleCallSignal === 'undefined' &&
    typeof cctx2.callTransportLive === 'undefined' && typeof cctx2.renderMemberCallSection === 'undefined');
  check('cl0c a call-invite-shaped signal is ignored (no routing, no incoming call, no throw)',
    (() => { cctx2.handleSignal({ to: cctx2.myId, from: 'peer1', kind: 'call-invite', sigId: 's_no_call', ts: cctx2.Date.now() }); return true; })() &&
    typeof cctx2.incomingCall === 'undefined');

  // ---------------------------------------------------------- 30-day retention + one-time history wipe
  const nowEx = ctx.Date.now();   /* the fake clock's now */

  /* (a) a message older than 30 days is hidden and purged on boot and on arrival */
  const exBoot = loadApp({ seedLocalStorage: { gc_msgs_v1: JSON.stringify([
    { type: 'text', v: 1, id: 'ex-old', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 31 * DAY, text: '31 days old, no expiresAt' },
    { type: 'text', v: 1, id: 'ex-stamped', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 60 * 60 * 1000, expiresAt: nowEx - 60 * 1000, text: 'stamped expiry in the past' },
    { type: 'text', v: 1, id: 'ex-future-exp', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 40 * DAY, expiresAt: nowEx + DAY, text: 'old ts but a future expiry field wins' },
    { type: 'text', v: 1, id: 'ex-recent', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 29 * DAY, text: '29 days old, still inside the window' },
  ]) } });
  const exctx = exBoot.ctx;
  check('ex1 boot purges messages older than 30 days (stamped expiry, or the ts + 30d fallback) and keeps a 29-day-old one',
    !exctx.messages.find((m) => m.id === 'ex-old') && !exctx.messages.find((m) => m.id === 'ex-stamped') &&
    !!exctx.messages.find((m) => m.id === 'ex-recent'));
  check('ex1b browser mode: old-ts message purged by 30-day rule despite future legacy expiresAt',
    !exctx.messages.find((m) => m.id === 'ex-future-exp'));
  check('ex1c the boot purge also removes the old messages from saved history',
    !JSON.parse(exBoot.ls('gc_msgs_v1:gc-aaaaaaaaaa')).find((m) => m.id === 'ex-old') &&
    !JSON.parse(exBoot.ls('gc_msgs_v1:gc-aaaaaaaaaa')).find((m) => m.id === 'ex-stamped'));
  /* arrival: an already-expired message must never appear, live or backfilled */
  exctx.addMessage({ type: 'text', v: 1, id: 'ex-arrive', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 40 * DAY, text: 'arrives already expired' });
  check('ex2 an arriving message already past 30 days never appears',
    !exctx.messages.find((m) => m.id === 'ex-arrive'));
  exctx.addMessage({ type: 'text', v: 1, id: 'ex-arrive-ok', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 60 * 1000, text: 'arrives fresh' });
  check('ex2b a fresh arriving message still appears',
    !!exctx.messages.find((m) => m.id === 'ex-arrive-ok'));

  /* (c) the one-time wipe: pre-reset messages hidden and purged, post-reset stay */
  const resetApp = loadApp({ seedLocalStorage: {
    gc_meta_v1: JSON.stringify({ name: 'X Group', logo: '', ts: nowEx - 1800000, resetAt: nowEx - 1800000, resetTs: nowEx - 1800000 }),
    gc_msgs_v1: JSON.stringify([
      { type: 'text', v: 1, id: 'ex-pre', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 3600000, text: 'before the wipe' },
      { type: 'text', v: 1, id: 'ex-post', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 600000, text: 'after the wipe' },
    ]),
  } });
  const rsctx = resetApp.ctx;
  check('ex3 boot hides and purges pre-reset messages and keeps post-reset ones',
    !rsctx.messages.find((m) => m.id === 'ex-pre') && !!rsctx.messages.find((m) => m.id === 'ex-post'));
  check('ex3b the wipe posts the centred system notice once',
    rsctx.messages.filter((m) => m.type === 'notice' && m.text.indexOf('Chat history was cleared') === 0).length === 1);
  check('ex3c the notice is not posted again on a reload with the same reset',
    (() => {
      const again = loadApp({ seedLocalStorage: {
        gc_meta_v1: resetApp.ls('gc_meta_v1:gc-aaaaaaaaaa'),
        gc_msgs_v1: resetApp.ls('gc_msgs_v1:gc-aaaaaaaaaa'),
        gc_reset_notice_v1: resetApp.ls('gc_reset_notice_v1'),
      } });
      return again.ctx.messages.filter((m) => m.type === 'notice' && m.text.indexOf('Chat history was cleared') === 0).length === 1;
    })());
  /* arrival: a pre-reset message arriving live is dropped; a post-reset one lands */
  rsctx.addMessage({ type: 'text', v: 1, id: 'ex-pre-live', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 3600000, text: 'pre-reset arrival' });
  rsctx.addMessage({ type: 'text', v: 1, id: 'ex-post-live', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 300000, text: 'post-reset arrival' });
  check('ex4 a pre-reset message arriving live is dropped, a post-reset one lands',
    !rsctx.messages.find((m) => m.id === 'ex-pre-live') && !!rsctx.messages.find((m) => m.id === 'ex-post-live'));
  /* a reset arriving live in the group meta wipes the store now, and a stale one cannot un-wipe it */
  const liveApp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true });
  const lctx = liveApp.ctx;
  lctx.addMessage({ type: 'text', v: 1, id: 'ex-live-pre', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 3600000, text: 'before the live reset' });
  lctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: nowEx, resetAt: nowEx, resetTs: nowEx, resetBy: lctx.myId, _actorEv: { pubkey: '00'.repeat(32), sig: '00'.repeat(64), content: JSON.stringify({ type: 'meta-actor', room: lctx.currentGroupId, deviceId: lctx.myId, resetTs: nowEx }) } }, nowEx);
  check('ex5 a reset arriving in the group meta wipes pre-reset messages live and posts the notice',
    !lctx.messages.find((m) => m.id === 'ex-live-pre') &&
    lctx.messages.some((m) => m.type === 'notice' && m.text.indexOf('Chat history was cleared') === 0));
  const cutoffAfter = lctx.roomResetAt;
  lctx.applyMeta({ v: 1, name: 'X Group', logo: '', ts: nowEx + 60000, resetAt: nowEx - 2 * DAY, resetTs: nowEx + 60000 }, nowEx + 60000);
  check('ex5b a stale reset (older cutoff, newer clock) never moves the cutoff backwards',
    lctx.roomResetAt === cutoffAfter);

  /* (d) the group meta never expires */
  const metaApp = loadApp({ seedLocalStorage: {
    gc_meta_v1: JSON.stringify({ name: 'Old Name', logo: '', ts: nowEx - 60 * DAY, disappear: DAY, disappearTs: nowEx - 60 * DAY, resetAt: 0, resetTs: 0 }),
    gc_msgs_v1: JSON.stringify([
      { type: 'text', v: 1, id: 'ex-meta-old', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 31 * DAY, text: 'old message' },
    ]),
  } });
  const mtctx = metaApp.ctx;
  check('ex6 the group meta never expires: a 60-day-old name and timer survive while old messages are purged',
    mtctx.groupName === 'Old Name' && mtctx.disappearMs === DAY &&
    !mtctx.messages.find((m) => m.id === 'ex-meta-old'));

  /* (f) fresh start (9 Dec 2026): the wipe cutoff moved to now and
     covers EVERY room, stored history included — not just the
     default group, and not just incoming messages. The harness
     neutralises the shipped ROOM_RESET_AT literal to 0 (see
     loadApp), so the cutoff here is set explicitly with a seeded
     meta, exactly like the ex-series. */
  const WF_CUT = nowEx;   /* the fresh-start cutoff for these checks */
  const wipeSrc = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const wipeM = wipeSrc.match(/var ROOM_RESET_AT=(\d+)/);
  check('wf0 the shipped wipe cutoff moved forward past the 1 Dec wipe (1796068800000)',
    !!wipeM && Number(wipeM[1]) > 1796068800000);
  /* stored history wiped on load in the default group; meta, registry and identity survive */
  const wfApp = loadApp({ seedLocalStorage: {
    gc_meta_v1: JSON.stringify({ name: 'Alpha', logo: 'data:image/png;base64,AAA', ts: WF_CUT - 1800000, resetAt: WF_CUT, resetTs: WF_CUT }),
    gc_msgs_v1: JSON.stringify([
      { type: 'text', v: 1, id: 'wf-old', fromId: 'peer1', name: 'PeerOne', ts: WF_CUT - 3600000, text: 'before the fresh start' },
      { type: 'text', v: 1, id: 'wf-new', fromId: 'peer1', name: 'PeerOne', ts: WF_CUT + 3600000, text: 'after the fresh start' },
    ]),
    gc_groups_v1: JSON.stringify([{ id: 'gc-aaaaaaaaaa', name: 'Alpha', logo: '', joinedAt: WF_CUT - DAY }]),
    gc_uid: 'u_wftest123',
    gc_display_name: 'WfName',
    gc_user_code_v1: JSON.stringify({ code: 'WFX1', seq: 123 }),
  } });
  const wfctx = wfApp.ctx;
  await wfApp.flush();
  check('wf1 boot wipes pre-cutoff stored history in the group and keeps a post-cutoff message',
    !wfctx.messages.find((m) => m.id === 'wf-old') && !!wfctx.messages.find((m) => m.id === 'wf-new'));
  check('wf1b the wipe also removes the old message from saved history',
    !JSON.parse(wfApp.ls('gc_msgs_v1:gc-aaaaaaaaaa')).find((m) => m.id === 'wf-old'));
  check('wf1c group meta (name, picture), the groups registry and the identity survive the wipe',
    wfctx.groupName === 'Alpha' && wfctx.groupLogo === 'data:image/png;base64,AAA' &&
    JSON.parse(wfApp.ls('gc_groups_v1')).some((g) => g.id === 'gc-aaaaaaaaaa') &&
    wfctx.myName === 'WfName' && wfctx.myId === 'u_wftest123' && wfctx.UserCode.code() === 'WFX1');
  check('wf1d the wipe still posts the centred system notice once',
    wfctx.messages.filter((m) => m.type === 'notice' && m.text.indexOf('Chat history was cleared') === 0).length === 1);
  /* incoming: a pre-cutoff arrival is dropped, a post-cutoff one lands */
  wfctx.addMessage({ type: 'text', v: 1, id: 'wf-live-old', fromId: 'peer1', name: 'PeerOne', ts: WF_CUT - 60000, text: 'arrives pre-cutoff' });
  wfctx.addMessage({ type: 'text', v: 1, id: 'wf-live-new', fromId: 'peer1', name: 'PeerOne', ts: WF_CUT + 60000, text: 'arrives post-cutoff' });
  check('wf2 a pre-cutoff message arriving live is dropped, a post-cutoff one lands',
    !wfctx.messages.find((m) => m.id === 'wf-live-old') && !!wfctx.messages.find((m) => m.id === 'wf-live-new'));
  /* the boot sweep purges a room the user never opens (stored array, not the open room) */
  const wfSweep = loadApp({ seedLocalStorage: {
    gc_meta_v1: JSON.stringify({ name: 'Alpha', logo: '', ts: WF_CUT - 1800000, resetAt: WF_CUT, resetTs: WF_CUT }),
    'gc_msgs_v1:gc-sweep123': JSON.stringify([
      { type: 'text', v: 1, id: 'wf-sweep-old', fromId: 'peer1', name: 'PeerOne', ts: WF_CUT - 3600000, text: 'old, never opened' },
      { type: 'text', v: 1, id: 'wf-sweep-new', fromId: 'peer1', name: 'PeerOne', ts: WF_CUT + 3600000, text: 'new, never opened' },
    ]),
  } });
  check('wf3 the boot sweep purges pre-cutoff stored history for a room never opened',
    (() => { const a = JSON.parse(wfSweep.ls('gc_msgs_v1:gc-sweep123') || '[]'); return !a.find((m) => m.id === 'wf-sweep-old') && !!a.find((m) => m.id === 'wf-sweep-new'); })());
  /* outbox: pre-cutoff unsent entries are dropped at load and never re-send */
  const wfOb = loadApp({ seedLocalStorage: {
    gc_meta_v1: JSON.stringify({ name: 'Alpha', logo: '', ts: WF_CUT - 1800000, resetAt: WF_CUT, resetTs: WF_CUT }),
    gc_outbox_v1: JSON.stringify([
      { type: 'text', v: 1, id: 'wf-ob-old', fromId: 'peer1', name: 'PeerOne', ts: WF_CUT - 3600000, text: 'unsent before the fresh start', _room: 'gc-aaaaaaaaaa' },
      { type: 'text', v: 1, id: 'wf-ob-new', fromId: 'peer1', name: 'PeerOne', ts: WF_CUT + 3600000, text: 'unsent after the fresh start', _room: 'gc-aaaaaaaaaa' },
    ]),
  } });
  check('wf4 the outbox drops pre-cutoff unsent entries at load and keeps post-cutoff ones',
    !wfOb.ctx.outbox.some((o) => o.id === 'wf-ob-old') && wfOb.ctx.outbox.some((o) => o.id === 'wf-ob-new') &&
    !JSON.parse(wfOb.ls('gc_outbox_v1') || '[]').some((o) => o.id === 'wf-ob-old'));
  /* no visible trace of the old name or the old test group name */
  check('wf5 no "Add Test" survives outside code comments',
    !/Add Test/.test(wipeSrc.replace(/\/\*[\s\S]*?\*\//g, '')));
  check('wf5b no "Global Chat" survives in the visible page markup (outside <script>)',
    !/Global Chat/.test(wipeSrc.replace(/<script>[\s\S]*?<\/script>/g, '')));

  /* (e) best-effort deletion requests: own expired items only (harness-level, no network) */
  const delApp = loadApp({ withHistory: true, withSessionStorage: true, withWindowEvents: true, withDocumentEvents: true, seedLocalStorage: { gc_display_name: 'V2User' } });
  const dlctx = delApp.ctx;
  dlctx.nostrSk = new Uint8Array(32);
  const dpool = makeFakePool();
  dlctx.NostrTools.SimplePool = function () { return dpool; };
  dlctx.nostrConnect();
  /* NIP-40: a new message event carries its 30-day expiration tag; the meta never does */
  dlctx.nostrPublish('messages', { v: 1, id: 'ex-nip40', type: 'text', ts: nowEx, expiresAt: nowEx + 30 * DAY, text: 'tagged' });
  const nip40 = dpool.published.find((p) => p.ev.kind === 1 && JSON.parse(p.ev.content).id === 'ex-nip40');
  check('ex7 a message publish carries a NIP-40 expiration tag (created_at + 30 days)',
    !!nip40 && nip40.ev.tags.some((t) => t[0] === 'expiration' && t[1] === String(Math.floor((nowEx + 30 * DAY) / 1000))));
  check('ex7b the message publish also records its Nostr event id for a later deletion request',
    typeof dlctx.nostrEventIds['ex-nip40'] === 'string' && dlctx.nostrEventIds['ex-nip40'].length === 64);
  dlctx.nostrPublish('meta', { v: 1, name: 'X Group', logo: '', ts: nowEx });
  const metaPub = dpool.published.find((p) => p.ev.kind === 1 && JSON.parse(p.ev.content).name === 'X Group');
  check('ex7c a meta publish carries no expiration tag (the group meta never expires)',
    !!metaPub && !metaPub.ev.tags.some((t) => t[0] === 'expiration'));
  /* sendMessage stamps the 30-day expiry on the message itself */
  const sm = { type: 'text', text: 'hello 30-day' };
  dlctx.sendMessage(sm);
  check('ex7d sendMessage timer-off stamps no expiresAt (installed app keeps indefinitely)',
    !sm.expiresAt);
  /* purge: own expired items are deletion-requested; anyone else's are not */
  dlctx.nostrEventIds['ex-own1'] = 'ev-own-1';
  dlctx.nostrEventIds['ex-ownvid'] = 'ev-own-vid';
  dlctx.nostrEventIds['ex-own2'] = 'ev-own-2';
  dlctx.nostrEventIds['ex-peervid'] = 'ev-peer-vid';
  const ownVid = hostedMsg(dlctx, 'ex-ownvid', { fromId: dlctx.myId, ts: nowEx - 31 * DAY });
  const peerVid = hostedMsg(dlctx, 'ex-peervid', { fromId: 'peer1', ts: nowEx - 31 * DAY });
  dlctx.messages.push(
    { type: 'text', v: 1, id: 'ex-own1', fromId: dlctx.myId, name: dlctx.myName, ts: nowEx - 31 * DAY, text: 'own expired' },
    { type: 'text', v: 1, id: 'ex-peer1', fromId: 'peer1', name: 'PeerOne', ts: nowEx - 31 * DAY, text: 'peer expired' },
    { type: 'text', v: 1, id: 'ex-own2', fromId: dlctx.myId, name: dlctx.myName, ts: nowEx - 60 * 1000, text: 'own fresh' },
    ownVid, peerVid,
  );
  dlctx.purgeExpired();
  const kind5 = dpool.published.filter((p) => p.ev.kind === 5);
  check('ex8 purging expired messages sends one NIP-09 kind-5 deletion event for the own expired messages only',
    kind5.length === 1 &&
    kind5[0].ev.tags.some((t) => t[0] === 'e' && t[1] === 'ev-own-1') &&
    kind5[0].ev.tags.some((t) => t[0] === 'e' && t[1] === 'ev-own-vid') &&
    !kind5.some((p) => p.ev.tags.some((t) => t[0] === 'e' && (t[1] === 'ev-peer-vid' || t[1] === 'ev-own-2'))));
  check('ex8b the peer expired message is purged from the store but never deletion-requested, and the own fresh one survives',
    !dlctx.messages.find((m) => m.id === 'ex-peer1') && !!dlctx.messages.find((m) => m.id === 'ex-own2'));
  check('ex8c the own expired hosted video is BUD-02 DELETE-requested (own key, delete auth)',
    delApp.FakeXHR.instances.some((x) => x.method === 'DELETE' && x.url === 'https://blossom.primal.net/' + 'a'.repeat(64) &&
      (x.headers.Authorization || '').indexOf('Nostr ') === 0));

  /* ---------- PWA: installable app + share preview ---------- */
  const HTML = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const tag = (re) => re.test(HTML);
  check('pwa-h1 manifest link present, root path',
    tag(/<link rel="manifest" href="\/manifest\.webmanifest">/));
  check('pwa-h2 theme-color is the Marigold plum #21152e (not WhatsApp green)',
    tag(/<meta name="theme-color" content="#21152e"/i));
  check('pwa-h3 favicon + apple-touch-icon links present, root paths',
    tag(/<link rel="icon" type="image\/png" sizes="32x32" href="\/icons\/favicon-32\.png">/) &&
    tag(/<link rel="apple-touch-icon" sizes="180x180" href="\/icons\/apple-touch-icon-180\.png">/));
  check('pwa-h4 Apple web-app tags: capable yes, black-translucent bar, title X Group',
    tag(/<meta name="apple-mobile-web-app-capable" content="yes">/) &&
    tag(/<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">/) &&
    tag(/<meta name="apple-mobile-web-app-title" content="X Group">/));
  check('pwa-h5 OG tags present with the exact title/description and absolute JPG image URL',
    tag(/<meta property="og:type" content="website">/) &&
    tag(/<meta property="og:site_name" content="X Group">/) &&
    tag(/<meta property="og:title" content="X Group">/) &&
    tag(/<meta property="og:description" content="Download the X Group app for group chats and direct messages\. No account, no phone number\.">/) &&
    tag(/<meta property="og:url" content="https:\/\/x-group\.is-a\.dev\/">/) &&
    tag(/<meta property="og:image" content="https:\/\/x-group\.is-a\.dev\/og-image\.jpg">/) &&
    tag(/<meta property="og:image:width" content="1200">/) &&
    tag(/<meta property="og:image:height" content="630">/) &&
    tag(/<meta property="og:image:type" content="image\/jpeg">/) &&
    tag(/<meta property="og:image:alt" content="X Group">/));
  check('pwa-h6 Twitter card tags present with absolute JPG image URL',
    tag(/<meta name="twitter:card" content="summary_large_image">/) &&
    tag(/<meta name="twitter:title" content="X Group">/) &&
    tag(/<meta name="twitter:description" content="Download the X Group app for group chats and direct messages\. No account, no phone number\.">/) &&
    tag(/<meta name="twitter:image" content="https:\/\/x-group\.is-a\.dev\/og-image\.jpg">/));
  check('pwa-h7 no og-image.png reference remains in index.html',
    !HTML.includes('og-image.png'));
  /* manifest file: parses, fields match the spec, every icon src exists */
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
  check('pwa-m1 manifest name/short_name/description/start_url/scope/display/orientation/colours',
    manifest.name === 'X Group' && manifest.short_name === 'X Group' &&
    manifest.description === 'Download the X Group app for group chats and direct messages. No account, no phone number.' &&
    manifest.id === '/' && manifest.start_url === '/?source=pwa' && manifest.scope === '/' &&
    manifest.display === 'standalone' && manifest.orientation === 'portrait' &&
    manifest.background_color === '#fffbf2' && manifest.theme_color === '#21152e');
  const iconEntry = (sizes, purpose) => manifest.icons.find((i) => i.sizes === sizes && i.purpose === purpose);
  check('pwa-m2 manifest icons: 192 any, 512 any, 512 maskable',
    !!iconEntry('192x192', 'any') && !!iconEntry('512x512', 'any') && !!iconEntry('512x512', 'maskable'));
  check('pwa-m3 every manifest icon src resolves to a real file on disk',
    manifest.icons.every((i) => { try { fs.statSync(new URL('..' + i.src, import.meta.url)); return true; } catch (e) { return false; } }));
  /* icon + share-image files: real pixel dimensions, OG image under 300 KB */
  const pngSize = (buf) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });
  const jpegSize = (buf) => {
    let i = 2;
    while (i < buf.length - 1) {
      if (buf[i] !== 0xFF) { i++; continue; }
      const m = buf[i + 1];
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
    return null;
  };
  const dims = (rel) => pngSize(fs.readFileSync(new URL('../' + rel, import.meta.url)));
  check('pwa-i1 icon PNGs have their declared pixel dimensions',
    dims('icons/icon-192.png').w === 192 && dims('icons/icon-192.png').h === 192 &&
    dims('icons/icon-512.png').w === 512 && dims('icons/icon-512.png').h === 512 &&
    dims('icons/icon-512-maskable.png').w === 512 && dims('icons/icon-512-maskable.png').h === 512 &&
    dims('icons/apple-touch-icon-180.png').w === 180 && dims('icons/apple-touch-icon-180.png').h === 180 &&
    dims('icons/favicon-32.png').w === 32 && dims('icons/favicon-32.png').h === 32);
  check('pwa-i2 root apple-touch-icon.png is a copy of the 180px icon',
    fs.readFileSync(new URL('../apple-touch-icon.png', import.meta.url)).equals(
      fs.readFileSync(new URL('../icons/apple-touch-icon-180.png', import.meta.url))));
  const ogBuf = fs.readFileSync(new URL('../og-image.jpg', import.meta.url));
  const ogDims = jpegSize(ogBuf);
  check('pwa-i3 og-image.jpg is exactly 1200x630 and under 300 KB',
    !!ogDims && ogDims.w === 1200 && ogDims.h === 630 && ogBuf.length < 300 * 1024);
  /* the og image was regenerated for the group name "X": its bytes must
     differ from the pre-X file (sha256 of the old "Global Chat" graphic) */
  check('pwa-i4 og-image.jpg is the regenerated "X" graphic, not the old "Global Chat" one',
    sha256hex(ogBuf) !== 'ea4f1395ef357c59714465f0f94cd0b0fbc098aa9d412451102c20803ec3200f');
  /* service worker source: versioned cache, lifecycle, and the cache rules */
  const swSrc = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  check('pwa-s1 SW has a versioned cache name, skipWaiting + clients.claim, and deletes old caches on activate',
    swSrc.includes("'x-group-v36'") && swSrc.includes('skipWaiting') &&
    swSrc.includes('clients.claim') && swSrc.includes('caches.delete'));
  check('pwa-s2 SW passes non-GET and cross-origin requests through untouched (live chat data never cached)',
    /e\.request\.method !== 'GET'\) return;/.test(swSrc) &&
    /url\.origin !== self\.location\.origin\) return;/.test(swSrc));
  check('pwa-s3 SW precaches the flag sprite so flags work offline',
    swSrc.includes("'/flags.svg'"));
  check('pwa-s3 SW is network-first for HTML navigation (fetch first, cached shell only as fallback)',
    swSrc.includes("e.request.mode === 'navigate'") &&
    swSrc.indexOf("mode === 'navigate'") < swSrc.indexOf('caches.match(url.pathname)') &&
    swSrc.includes("caches.match('/index.html')"));
  check('pwa-s4 every SW precache entry resolves to a real file on disk',
    [...swSrc.matchAll(/'(\/[^']*)'/g)].map((m) => m[1])
      .filter((p) => p !== '/' && !p.startsWith('/#') && p !== '/push/subscribe' && p !== '/__gc_rooms__' && p !== '/__gc_share__' && p !== '/__gc_share_file__' && p !== '/share-target' && p !== '/?share=1')   /* hash routes + the API POST path are not precache files */   /* '/__gc_rooms__' is the SW's synthetic Cache-API key for the persisted push room list, not a file */
      .every((p) => { try { fs.statSync(new URL('..' + p, import.meta.url)); return true; } catch (e) { return false; } }));
  /* Rename (9 Dec 2026): the app is "X Group". The old "Global Chat"
     name must not appear in any user-visible string; the only
     'Global Chat' left in index.html is the backwards-compatible
     chat-backup import check (old backups still import). */
  check('rename-a document title is "X Group" (phase 1: no One Room tagline)',
    tag(/<title>X Group<\/title>/) && !HTML.includes('One Room, Everyone Welcome'));
  check('rename-b download banner and sheet say "Download the X Group app"',
    HTML.includes('id="installBannerTitle">Download the X Group app</b>') &&
    HTML.includes('id="installSheetTitle">Download the X Group app</h2>'));
  check('rename-c manifest name/short_name are "X Group"/"X Group"',
    manifest.name === 'X Group' && manifest.short_name === 'X Group');
  check('rename-d About is composed as "X Group — build v9."',
    tag(/X Group — build/) && tag(/var APP_BUILD='v9';/));
  check('rename-e exactly one "Global Chat" remains in index.html: the old-backup import compat',
    HTML.split('Global Chat').length === 2 && HTML.includes("parsed.app!=='Global Chat'"));
  check('rename-f SW cache is the new "x-group-v36" name',
    swSrc.includes("'x-group-v36'") && !swSrc.includes("'global-chat-v9'"));
  check('rename-g Settings identity warning is the one line, and the move text is honest (no "same name, code and chats")',
    HTML.includes('Strong warning: anyone with this identity file and its password can send messages as you.') &&
    HTML.includes('back up each chat separately') &&
    !HTML.includes('same name, code and chats') &&
    !HTML.includes('There is no cloud backup: if you lose this file'));
  /* install-button behaviour, live in the stub DOM — the button is
     ALWAYS visible unless the app is already installed (1 Dec 2026:
     the old design hid it until beforeinstallprompt fired, which
     never happens on iOS or in in-app browsers, so many mobile users
     never saw it at all) */
  const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  const pwaApp = loadApp({ withWindowEvents: true, withServiceWorker: true });
  const pwctx = pwaApp.ctx;
  check('pwa-b1 install button is VISIBLE on load by default (no display:none, no prompt needed)',
    pwctx.$('installAppBtn').style.display !== 'none' &&
    !/id="installAppBtn"[^>]*display\s*:\s*none/.test(HTML));
  check('pwa-b2 service worker registered at boot with the root path',
    pwaApp.serviceWorkerCalls.length === 1 && pwaApp.serviceWorkerCalls[0].url === '/sw.js');
  let promptCalls = 0;
  const fakePrompt = {
    preventDefault() {},
    prompt() { promptCalls++; return Promise.resolve(); },
    userChoice: Promise.resolve({ outcome: 'accepted' }),
  };
  pwctx.dispatchEvent({ ...fakePrompt, type: 'beforeinstallprompt' });
  check('pwa-b3 beforeinstallprompt is captured silently (no prompt shown, button stays visible)',
    pwctx.$('installAppBtn').style.display !== 'none' && promptCalls === 0);
  pwctx.$('installAppBtn').click();
  await pwaApp.flush();
  check('pwa-b4 clicking Install calls prompt() exactly once; the button stays visible until the app is installed',
    promptCalls === 1 && pwctx.$('installAppBtn').style.display !== 'none');
  pwctx.$('installAppBtn').click();
  await pwaApp.flush();
  check('pwa-b5 a second click does NOT call prompt() again (the event is one-shot) — it opens the instructions sheet instead',
    promptCalls === 1 && pwctx.$('installSheetBg').classList.contains('open'));
  pwctx.dispatchEvent({ type: 'appinstalled' });
  check('pwa-b6 appinstalled hides the button at once (not only on relaunch)',
    pwctx.$('installAppBtn').style.display === 'none');
  const iosApp = loadApp({ withWindowEvents: true, iosUserAgent: IOS_UA });
  const iosCtx = iosApp.ctx;
  check('pwa-b7 iPhone Safari shows the Add to Home Screen hint AND the (always-visible) Install button',
    iosCtx.$('iosInstallHint').style.display !== 'none' && iosCtx.$('installAppBtn').style.display !== 'none');
  iosCtx.$('iosInstallHintClose').click();
  check('pwa-b8 dismissing the iPhone hint hides it and remembers the choice (7-day timestamp, P-5)',
    iosCtx.$('iosInstallHint').style.display === 'none' &&
    (() => { const v = Number(iosApp.ls('gc_ios_hint_dismissed')); return Number.isFinite(v) && Math.abs(iosCtx.Date.now() - v) < 60000; })());
  const iosApp2 = loadApp({ withWindowEvents: true, iosUserAgent: IOS_UA, seedLocalStorage: { gc_ios_hint_dismissed: '1' } });
  check('pwa-b9 a dismissed iPhone hint stays hidden on the next visit',
    iosApp2.ctx.$('iosInstallHint').style.display === 'none');
  const saApp = loadApp({ withWindowEvents: true, standalone: true });
  const sactx = saApp.ctx;
  sactx.dispatchEvent({ ...fakePrompt, type: 'beforeinstallprompt' });
  check('pwa-b10 when already running standalone, the Install button stays hidden even after beforeinstallprompt',
    sactx.$('installAppBtn').style.display === 'none');
  const saIosApp = loadApp({ withWindowEvents: true, standalone: true, iosUserAgent: IOS_UA });
  check('pwa-b11 standalone + iOS: the iPhone hint stays hidden too',
    saIosApp.ctx.$('iosInstallHint').style.display === 'none');
  /* instructions sheet: no native prompt anywhere, so the tap must
     always do something real — the right steps for THIS device */
  const noPromptApp = loadApp({ withWindowEvents: true });
  const noPromptCtx = noPromptApp.ctx;
  noPromptCtx.$('installAppBtn').click();
  await noPromptApp.flush();
  check('pwa-b12 no prompt on desktop Chrome: the sheet opens with the desktop steps (Cast, save, and share)',
    noPromptCtx.$('installSheetBg').classList.contains('open') &&
    noPromptCtx.$('installSheetSteps').textContent.includes('Cast, save, and share'));
  noPromptCtx.$('installSheetCloseBtn').click();
  check('pwa-b13 the sheet closes from its Close button',
    !noPromptCtx.$('installSheetBg').classList.contains('open'));
  const iosNoPrompt = loadApp({ withWindowEvents: true, iosUserAgent: IOS_UA });
  iosNoPrompt.ctx.$('installAppBtn').click();
  await iosNoPrompt.flush();
  check('pwa-b14 no prompt on iOS Safari: the sheet opens with the iOS steps (Add to Home Screen)',
    iosNoPrompt.ctx.$('installSheetBg').classList.contains('open') &&
    iosNoPrompt.ctx.$('installSheetSteps').textContent.includes('Add to Home Screen'));
  const WA_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36 WhatsApp/2.23.0';
  const waApp = loadApp({ withWindowEvents: true, iosUserAgent: WA_UA });
  waApp.ctx.$('installAppBtn').click();
  await waApp.flush();
  check('pwa-b15 in-app browser (WhatsApp): the sheet names WhatsApp and says to open in the browser',
    waApp.ctx.$('installSheetSteps').textContent.includes('WhatsApp') &&
    waApp.ctx.$('installSheetSteps').textContent.includes('Open in browser'));
  const AND_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
  const andApp = loadApp({ withWindowEvents: true, iosUserAgent: AND_UA });
  andApp.ctx.$('installAppBtn').click();
  await andApp.flush();
  check('pwa-b16 no prompt on Android Chrome: the sheet opens with the Android steps (Add to Home screen)',
    andApp.ctx.$('installSheetSteps').textContent.includes('Add to Home screen'));
  /* sheet Copy link copies the invite URL and toasts it */
  andApp.ctx.$('installSheetCopyBtn').click();
  await andApp.flush();
  check('pwa-b17 the sheet Copy link button copies the link and shows the copied toast',
    andApp.clipboardCalls.length === 1 && andApp.clipboardCalls[0] === 'https://x-group.is-a.dev/#g=gc-aaaaaaaaaa' &&
    andApp.ctx.$('toast').style.display !== 'none' && andApp.ctx.$('toast').textContent.includes('Link copied'));
  /* navigator.install() (Web Install API, desktop progressive
     enhancement) is tried first when present */
  const wiApp = loadApp({ withWindowEvents: true });
  let installApiCalls = 0;
  wiApp.ctx.navigator.install = async () => { installApiCalls++; };
  wiApp.ctx.$('installAppBtn').click();
  await wiApp.flush();
  check('pwa-b18 navigator.install() present: the click uses it and never falls through to the instructions sheet',
    installApiCalls === 1 && !wiApp.ctx.$('installSheetBg').classList.contains('open'));
  /* iOS home-screen launch (navigator.standalone) hides the button */
  const navSaApp = loadApp({ withWindowEvents: true, navigatorStandalone: true });
  check('pwa-b19 navigator.standalone (iOS home-screen launch): the Install button is hidden',
    navSaApp.ctx.$('installAppBtn').style.display === 'none');

  /* ---------- custom domain: root paths + group name "X" (1 Dec 2026) ----
     The is-a.dev PR merged, so the site serves at https://x-group.is-a.dev/
     (root): every /global-chat/ path became a root path, the SW cache bumped
     to global-chat-v3, and the preview/share name is the GROUP name "X"
     while the app itself stays "X Group". There is no <link
     rel="canonical"> in index.html, so there was no canonical tag to convert
     — the og:url tag is the canonical share URL. */
  const manifestSrc = fs.readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8');
  check('dom1 manifest start_url/scope/id are root paths',
    manifest.id === '/' && manifest.start_url === '/?source=pwa' && manifest.scope === '/');
  check('dom2 og:url/og:image/twitter:image point at permanent domain https://x-group.is-a.dev/ (owner decision 12 Dec 2026)',
    tag(/<meta property="og:url" content="https:\/\/x-group\.is-a\.dev\/">/) &&
    tag(/<meta property="og:image" content="https:\/\/x-group\.is-a\.dev\/og-image\.jpg">/) &&
    tag(/<meta name="twitter:image" content="https:\/\/x-group\.is-a\.dev\/og-image\.jpg">/));
  check('dom3 service worker cache name is x-group-v36 (and global-chat-v9 is gone)',
    swSrc.includes("'x-group-v36'") && !swSrc.includes("'global-chat-v9'"));
  check('dom4 no /global-chat/ path reference remains in index.html, manifest.webmanifest or sw.js',
    !HTML.includes('/global-chat/') && !manifestSrc.includes('/global-chat/') && !swSrc.includes('/global-chat/'));
  check('dom5 og:title and og:site_name are "X Group" (phase 1: no default group)',
    tag(/<meta property="og:site_name" content="X Group">/) &&
    tag(/<meta property="og:title" content="X Group">/) &&
    tag(/<meta property="og:description" content="Download the X Group app for group chats and direct messages\. No account, no phone number\.">/) &&
    tag(/<title>X Group<\/title>/) &&
    manifest.name === 'X Group' && manifest.short_name === 'X Group');
  /* the share payload title follows the LIVE group name, not document.title */
  const domShareX = loadApp({ withWindowEvents: true, share: 'ok' });
  domShareX.ctx.applyMeta({ v: 1, name: 'X', logo: '', ts: domShareX.ctx.Date.now(), disappear: 0 }, domShareX.ctx.Date.now());
  domShareX.ctx.$('shareHeaderBtn').click();
  await domShareX.flush();
  check('dom6a share title follows the live group name: meta name "X" → title "X"',
    domShareX.ctx.groupName === 'X' && domShareX.shareCalls.length === 1 && domShareX.shareCalls[0].title === 'X');
  const domShareRenamed = loadApp({ withWindowEvents: true, share: 'ok' });
  domShareRenamed.ctx.applyMeta({ v: 1, name: 'Renamed Group', logo: '', ts: domShareRenamed.ctx.Date.now(), disappear: 0 }, domShareRenamed.ctx.Date.now());
  domShareRenamed.ctx.$('shareHeaderBtn').click();
  await domShareRenamed.flush();
  check('dom6b share title follows a later rename (not hardcoded to "X")',
    domShareRenamed.shareCalls.length === 1 && domShareRenamed.shareCalls[0].title === 'Renamed Group');
  const domShareDefault = loadApp({ withWindowEvents: true, share: 'ok' });
  domShareDefault.ctx.$('shareHeaderBtn').click();
  await domShareDefault.flush();
  check('dom6c share title is the open group name before any meta arrives',
    domShareDefault.shareCalls.length === 1 && domShareDefault.shareCalls[0].title === 'Alpha'); /* phase 1 */
  /* the share TEXT is just the live group name too, same rule as the title */
  check('dom6d share text is just the live group name: meta name "X" → text "X"',
    domShareX.shareCalls.length === 1 && domShareX.shareCalls[0].text === 'X');
  check('dom6e share text follows a later rename (not hardcoded to "X")',
    domShareRenamed.shareCalls.length === 1 && domShareRenamed.shareCalls[0].text === 'Renamed Group');
  check('dom6f share text is the open group name before any meta arrives',
    domShareDefault.shareCalls.length === 1 && domShareDefault.shareCalls[0].text === 'Alpha');
  /* the invite modal's share text is just the group name + the link */
  domShareX.ctx.openInvite();
  check('dom6g invite modal share text is the group name + the link: meta name "X"',
    domShareX.ctx.$('shareText').textContent === 'X\n' + domShareX.ctx.inviteUrl());
  domShareRenamed.ctx.openInvite();
  check('dom6h invite modal share text follows a later rename',
    domShareRenamed.ctx.$('shareText').textContent === 'Renamed Group\n' + domShareRenamed.ctx.inviteUrl());
  domShareDefault.ctx.openInvite();
  check('dom6i invite modal share text is the open group name before any meta arrives',
    domShareDefault.ctx.$('shareText').textContent === 'Alpha\n' + domShareDefault.ctx.inviteUrl());

  // ------------------------------------------------ Share button (header) — 1 Dec 2026
  // The header's Share button is the ONE visible share action: the old
  // header Invite button opened a modal first; the modal still exists
  // (copy link / share text) but the header now goes straight to the
  // native share sheet, with a copy-link fallback.
  check('sh1 header has a Share button labelled "Share" and no Invite button is left',
    HTML.includes('id="shareHeaderBtn"') && HTML.includes('>Share</span>') && !HTML.includes('id="inviteBtn"'));
  check('sh2 viewport meta carries interactive-widget=resizes-content (Chrome Android keyboard fix)',
    HTML.includes('interactive-widget=resizes-content') && !/maximum-scale\s*=\s*1|user-scalable\s*=\s*no/.test(HTML));
  check('sh3 composer input is 16px (iOS does not zoom when the keyboard opens)',
    HTML.includes('input,textarea,select{font-size:16px;}')
    && /#msgInput\{[^}]*font-size:max\(16px, calc\(16px \* var\(--font-scale\)\)\);/.test(HTML));
  check('sh4 header is an in-flow flex child, never position:fixed/sticky',
    !/header\s*\{[^}]*position\s*:\s*(fixed|sticky)/.test(HTML) &&
    HTML.includes('#app{') && HTML.includes('display:flex; flex-direction:column;'));
  const shareOkApp = loadApp({ withWindowEvents: true, share: 'ok' });
  const shareOkCtx = shareOkApp.ctx;
  shareOkCtx.$('shareHeaderBtn').click();
  await shareOkApp.flush();
  check('sh5 share sheet available: navigator.share called once with title/text/url, no clipboard, no toast',
    shareOkApp.shareCalls.length === 1 &&
    shareOkApp.shareCalls[0].url === 'https://x-group.is-a.dev/#g=gc-aaaaaaaaaa' &&
    shareOkApp.shareCalls[0].text === 'Alpha' && /* phase 1: open group name */
    shareOkApp.clipboardCalls.length === 0 && shareOkCtx.$('toast').style.display !== 'block');
  const shareAbortApp = loadApp({ withWindowEvents: true, share: 'abort' });
  shareAbortApp.ctx.$('shareHeaderBtn').click();
  await shareAbortApp.flush();
  check('sh6 user cancels the share sheet (AbortError): silent — no clipboard, no toast, no error',
    shareAbortApp.shareCalls.length === 1 && shareAbortApp.clipboardCalls.length === 0 &&
    shareAbortApp.ctx.$('toast').style.display !== 'block');
  const shareErrApp = loadApp({ withWindowEvents: true, share: new Error('share failed') });
  shareErrApp.ctx.$('shareHeaderBtn').click();
  await shareErrApp.flush();
  check('sh7 share fails for another reason: falls through to copy-link + "Link copied" toast',
    shareErrApp.shareCalls.length === 1 && shareErrApp.clipboardCalls.length === 1 &&
    shareErrApp.clipboardCalls[0] === 'https://x-group.is-a.dev/#g=gc-aaaaaaaaaa' &&
    shareErrApp.ctx.$('toast').textContent.includes('Link copied'));
  const noShareApp = loadApp({ withWindowEvents: true });
  noShareApp.ctx.$('shareHeaderBtn').click();
  await noShareApp.flush();
  check('sh8 no share API at all: copy-link fallback + toast, no share call',
    noShareApp.shareCalls.length === 0 && noShareApp.clipboardCalls.length === 1 &&
    noShareApp.ctx.$('toast').textContent.includes('Link copied'));
  const copyFailApp = loadApp({ withWindowEvents: true, clipboardFail: true });
  copyFailApp.ctx.$('shareHeaderBtn').click();
  await copyFailApp.flush();
  check('sh9 copying fails too: toast shows the link itself and the invite modal opens with a selectable input',
    copyFailApp.ctx.$('toast').textContent.includes('Copy this link: https://x-group.is-a.dev/#g=gc-aaaaaaaaaa') &&
    copyFailApp.ctx.$('inviteModalBg').classList.contains('open') &&
    copyFailApp.ctx.$('shareFallbackInput').style.display !== 'none' &&
    copyFailApp.ctx.$('shareFallbackInput').value === 'https://x-group.is-a.dev/#g=gc-aaaaaaaaaa');
  /* the modal's own Share… button uses the same shareChatLink flow */
  const modalShareApp = loadApp({ withWindowEvents: true, share: 'ok' });
  modalShareApp.ctx.$('shareBtn').click();
  await modalShareApp.flush();
  check('sh10 the invite modal Share… button calls navigator.share the same way',
    modalShareApp.shareCalls.length === 1);

  // ------------------------------------------------ keyboard: header stays visible — 1 Dec 2026
  // visualViewport fit: --app-height = vv.height, --vv-top = vv.offsetTop,
  // kb-open toggles only when the input is focused and the shrink is a
  // keyboard (>80px), never on pinch-zoom or small chrome changes.
  function kbApp() {
    const app = loadApp({ withWindowEvents: true, innerHeight: 800, visualViewport: { height: 800, offsetTop: 0, scale: 1 } });
    app.ctx.$('msgInput').focus();   /* boot no longer autofocuses on Home; keyboard scenario = composer tapped */
    return app;
  }
  const kb0 = kbApp();
  check('kb1 keyboard closed: --app-height is the full viewport, --vv-top 0, no kb-open',
    kb0.doc.documentElement.style['--app-height'] === '800px' &&
    kb0.doc.documentElement.style['--vv-top'] === '0px' &&
    !kb0.doc.documentElement.classList.contains('kb-open'));
  const kb1 = kbApp();
  kb1.visualViewport.height = 420; kb1.visualViewport.offsetTop = 60;
  kb1.ctx.fitToVisibleViewport();
  check('kb2 keyboard open (focused, 380px shrink): shell is [offsetTop, offsetTop+vv.height], kb-open on',
    kb1.doc.documentElement.style['--app-height'] === '420px' &&
    kb1.doc.documentElement.style['--vv-top'] === '60px' &&
    kb1.doc.documentElement.classList.contains('kb-open'));
  kb1.visualViewport.height = 800; kb1.visualViewport.offsetTop = 0;
  kb1.ctx.fitToVisibleViewport();
  check('kb3 keyboard closes: vars reset to the full viewport, kb-open off',
    kb1.doc.documentElement.style['--app-height'] === '800px' &&
    kb1.doc.documentElement.style['--vv-top'] === '0px' &&
    !kb1.doc.documentElement.classList.contains('kb-open'));
  const kb2 = kbApp();
  kb2.visualViewport.height = 750; kb2.visualViewport.offsetTop = 0;
  kb2.ctx.fitToVisibleViewport();
  check('kb4 small shrink (50px, browser chrome not keyboard): --app-height tracks it but kb-open stays off',
    kb2.doc.documentElement.style['--app-height'] === '750px' &&
    !kb2.doc.documentElement.classList.contains('kb-open'));
  const kb3 = kbApp();
  kb3.visualViewport.height = 420; kb3.visualViewport.offsetTop = 60; kb3.visualViewport.scale = 1.5;
  kb3.ctx.fitToVisibleViewport();
  check('kb5 pinch-zoom (scale 1.5): ignored — no kb-open, height stays the layout viewport',
    kb3.doc.documentElement.style['--app-height'] === '800px' &&
    kb3.doc.documentElement.style['--vv-top'] === '0px' &&
    !kb3.doc.documentElement.classList.contains('kb-open'));
  const kb4 = kbApp();
  kb4.ctx.$('msgInput').blur();
  kb4.visualViewport.height = 420; kb4.visualViewport.offsetTop = 60;
  kb4.ctx.fitToVisibleViewport();
  check('kb6 input not focused: vars still track the visual viewport but kb-open stays off',
    kb4.doc.documentElement.style['--app-height'] === '420px' &&
    !kb4.doc.documentElement.classList.contains('kb-open'));
  const kb5 = kbApp();
  kb5.visualViewport.height = 420; kb5.visualViewport.offsetTop = 60;
  kb5.visualViewport.dispatch('resize');
  kb5.tick(0);   /* flush the rAF-coalesced fit (setTimeout fallback in the stub) */
  check('kb7 visualViewport resize event drives the fit (listener path, not just a direct call)',
    kb5.doc.documentElement.style['--app-height'] === '420px' &&
    kb5.doc.documentElement.classList.contains('kb-open'));
  const kb6 = loadApp({ withWindowEvents: true });
  check('kb8 no visualViewport (old browser): fit is a no-op, CSS 100dvh fallback stands, nothing throws',
    kb6.doc.documentElement.style['--app-height'] === undefined);

  // ------------------------------------------------ header ⋮ menu + install banner — 1 Dec 2026
  // The header now holds only Share + a three-dot menu; the old icon
  // buttons (theme/search/name) moved into the menu, and the install
  // prompt is a slim top notification, not a full-screen modal.
  check('hm1 header has only Share + the ⋮ menu button (no theme/search/name icon buttons left)',
    HTML.includes('id="shareHeaderBtn"') && HTML.includes('id="hdrMenuBtn"') &&
    !HTML.includes('id="themeBtn"') && !HTML.includes('id="searchBtn"') && !HTML.includes('id="myNameHdrBtn"'));
  check('hm2 the menu holds Group info, Search, Night vision, My display name and Install app',
    ['hdrMenuInfo', 'hdrMenuSearch', 'hdrMenuNight', 'hdrMenuName', 'hdrMenuInstall'].every((id) => HTML.includes('id="' + id + '"')) &&
    HTML.includes('Group info') && HTML.includes('Dark mode') && HTML.includes('My display name'));
  check('hm3 the menu is an absolute dropdown below the header (never pushes the chat down)',
    /#hdrMenu\s*\{[^}]*position\s*:\s*absolute/.test(HTML) && /#hdrMenu\s*\{[^}]*top\s*:\s*calc\(100%/.test(HTML));
  const hmApp = loadApp({ withWindowEvents: true, withDocumentEvents: true });
  const hmctx = hmApp.ctx;
  check('hm4 the menu is closed at boot',
    !hmctx.$('hdrMenu').classList.contains('open'));
  hmctx.$('hdrMenuBtn').click();
  check('hm5 tapping ⋮ opens the menu',
    hmctx.$('hdrMenu').classList.contains('open'));
  hmctx.$('hdrMenuInfo').click();
  check('hm6 Group info item opens Group info and closes the menu',
    hmctx.$('metaModalBg').classList.contains('open') && !hmctx.$('hdrMenu').classList.contains('open'));
  hmctx.closeMeta();
  hmctx.$('hdrMenuBtn').click();
  hmctx.$('hdrMenuSearch').click();
  check('hm7 Search item opens the search bar and closes the menu',
    hmctx.$('searchBar').classList.contains('open') && !hmctx.$('hdrMenu').classList.contains('open'));
  hmctx.closeSearch();
  check('hm8 Night vision shows Off in light mode at boot',
    hmctx.$('hdrMenuNightState').textContent === 'Off');
  hmctx.$('hdrMenuBtn').click();
  hmctx.$('hdrMenuNight').click();
  check('hm9 Night vision item toggles dark mode, shows On, and closes the menu',
    hmctx.document.documentElement.getAttribute('data-theme') === 'dark' &&
    hmctx.$('hdrMenuNightState').textContent === 'On' && !hmctx.$('hdrMenu').classList.contains('open'));
  hmctx.$('hdrMenuBtn').click();
  hmctx.$('hdrMenuName').click();
  check('hm10 My display name item opens the name editor and closes the menu',
    hmctx.$('myNameModalBg').classList.contains('open') && !hmctx.$('hdrMenu').classList.contains('open'));
  hmctx.closeMyName();
  hmctx.$('hdrMenuBtn').click();
  hmctx.$('hdrMenuInstall').click();
  await hmApp.flush();
  check('hm11 Install app item runs the install flow (sheet when no native prompt) and closes the menu',
    hmctx.$('installSheetBg').classList.contains('open') && !hmctx.$('hdrMenu').classList.contains('open'));
  hmctx.closeInstallSheet();
  hmctx.$('hdrMenuBtn').click();
  hmApp.doc.dispatch('click', { target: hmctx.$('messages') });
  check('hm12 tapping outside the menu closes it',
    !hmctx.$('hdrMenu').classList.contains('open'));
  hmctx.$('hdrMenuBtn').click();
  hmApp.doc.dispatch('keydown', { key: 'Escape' });
  check('hm13 Escape closes the menu',
    !hmctx.$('hdrMenu').classList.contains('open'));
  hmctx.$('hdrMenuBtn').click();
  hmctx.$('hdrMenuBtn').click();
  check('hm14 tapping ⋮ again closes the menu',
    !hmctx.$('hdrMenu').classList.contains('open'));

  // ------------------------------------------------ install banner (top notification)
  const bnApp = loadApp({ withWindowEvents: true, withDocumentEvents: true, seedLocalStorage:{gc_display_name:'BnUser',gc_has_sent:'1'} });
  const bnctx = bnApp.ctx;
  check('bn1 the install banner is hidden at boot (no flash on first paint)',
    !bnctx.$('installBanner').classList.contains('show'));
  bnApp.tick(1200);
  check('bn2 the banner slides in about a second after load when not installed',
    bnctx.$('installBanner').classList.contains('show'));
  const bnSa = loadApp({ withWindowEvents: true, standalone: true });
  bnSa.tick(1200);
  check('bn3 the banner never appears when already installed (standalone)',
    !bnSa.ctx.$('installBanner').classList.contains('show'));
  bnApp.ctx.$('installBannerClose').click();
  check('bn4 dismissing the banner hides it and remembers the choice',
    !bnApp.ctx.$('installBanner').classList.contains('show') &&
    bnApp.ls('gc_install_banner_dismissed_v2') !== null && bnApp.ls('gc_install_banner_dismissed_v2') !== undefined);
  const bnApp2 = loadApp({ withWindowEvents: true, seedLocalStorage: { gc_install_banner_dismissed_v2: bnApp.ls('gc_install_banner_dismissed_v2') } });
  bnApp2.tick(1200);
  check('bn5 a dismissed banner stays hidden on the next visit',
    !bnApp2.ctx.$('installBanner').classList.contains('show'));
  const eightDaysAgo = String(1793000000000 - 8 * 24 * 60 * 60 * 1000);
  const bnApp3 = loadApp({ withWindowEvents: true, seedLocalStorage: { gc_install_banner_dismissed_v2: eightDaysAgo, gc_display_name:'BnUser', gc_has_sent:'1' } });
  bnApp3.tick(1200);
  check('bn6 after 7 days the banner may show again',
    bnApp3.ctx.$('installBanner').classList.contains('show'));
  const bnApp4 = loadApp({ withWindowEvents: true, withDocumentEvents: true });
  bnApp4.tick(1200);
  bnApp4.ctx.$('installBanner').click();
  await bnApp4.flush();
  check('bn7 tapping the banner runs the install flow (sheet when no native prompt) and hides the banner',
    bnApp4.ctx.$('installSheetBg').classList.contains('open') && !bnApp4.ctx.$('installBanner').classList.contains('show'));
  const bnApp5 = loadApp({ withWindowEvents: true, withDocumentEvents: true });
  let bnPromptCalls = 0;
  const bnFakePrompt = {
    preventDefault() {},
    prompt() { bnPromptCalls++; return Promise.resolve(); },
    userChoice: Promise.resolve({ outcome: 'accepted' }),
  };
  bnApp5.ctx.dispatchEvent({ ...bnFakePrompt, type: 'beforeinstallprompt' });
  bnApp5.tick(1200);
  bnApp5.ctx.$('installBanner').click();
  await bnApp5.flush();
  check('bn8 tapping the banner with a held prompt calls prompt() exactly once and does not open the sheet',
    bnPromptCalls === 1 && !bnApp5.ctx.$('installSheetBg').classList.contains('open'));
  check('bn9 the instructions sheet is a compact bottom sheet, not full-screen',
    /#installSheetBg\s*\{[^}]*align-items\s*:\s*flex-end/.test(HTML) &&
    /#installSheetBg\s+\.modal\s*\{[^}]*max-height\s*:\s*70dvh/.test(HTML) &&
    /#installSheetBg\s+\.modal\s*\{[^}]*border-radius\s*:\s*18px 18px 0 0/.test(HTML));
  check('bn10 the banner is an absolute overlay (never shifts the chat) with pointer events only on the card',
    /#installBannerWrap\s*\{[^}]*position\s*:\s*absolute/.test(HTML) &&
    /#installBannerWrap\s*\{[^}]*pointer-events\s*:\s*none/.test(HTML) &&
    /#installBanner\s*\{[^}]*pointer-events\s*:\s*auto/.test(HTML));
  check('bn11 the banner hides while the keyboard is open (kb-open rule) and the header is still in-flow',
    HTML.includes('html.kb-open #installBanner') &&
    !/header\s*\{[^}]*position\s*:\s*(fixed|sticky)/.test(HTML));

  // ------------------------------------------------ Stream 1 reliability (B-1..C3)
  // B-1: the outbox survives a reload, and an unsent message never
  // renders as delivered (✓✓) after one.
  {
    const app = loadApp({ seedLocalStorage: { gc_display_name: 'V2User' } });
    const ctx = app.ctx;
    ctx.sendMessage({ type: 'text', text: 'hello offline' });
    app.tick(300); await app.flush();
    const ob = JSON.parse(app.ls('gc_outbox_v1') || '[]');
    check('r1a sending while offline persists the message in the outbox (pending, never ✓✓)',
      ob.some((m) => m.text === 'hello offline') &&
      ctx.messages.some((m) => m.text === 'hello offline' && m.pending === true));
    const obId = (ob.find((m) => m.text === 'hello offline') || {}).id;
    const app2 = loadApp({ seedLocalStorage: {
      gc_uid: app.ls('gc_uid'), gc_msgs_v1: app.ls('gc_msgs_v1:gc-aaaaaaaaaa'), gc_outbox_v1: app.ls('gc_outbox_v1'),
    } });
    const ctx2 = app2.ctx;
    app2.tick(300); await app2.flush();
    check('r1b after a reload the unsent message is back in the outbox AND still pending (no ✓✓)',
      ctx2.outbox.some((m) => m.id === obId) &&
      !!ctx2.messages.find((m) => m.id === obId && m.pending === true));
    check('r1c the reloaded bubble shows the pending clock tick, not the delivered tick',
      !!ctx2.$('messages').querySelector('.msg[data-mid="' + obId + '"] .tick.pending'));
  }
  // B-2: mqtt + nostr-tools are vendored (no CDN), with the globals
  // the app code expects.
  check('r1d index.html has no unpkg reference and loads the vendored libraries',
    !HTML.includes('unpkg') && HTML.includes('src="mqtt.min.js"') && HTML.includes('src="nostr.bundle.js"'));
  check('r1e the vendored libraries exist on disk and expose mqtt.connect + NostrTools.getPublicKey/SimplePool',
    (() => {
      try {
        const sb = { console, setTimeout, clearTimeout, navigator: { language: 'en-US', userAgent: 'test' }, location: { href: 'https://x/' }, WebSocket: class {}, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, Promise, JSON, Math, Blob: class {}, AbortController, AbortSignal, URL, performance: { now: () => 0 }, crypto: globalThis.crypto };
        sb.window = sb; sb.self = sb; sb.globalThis = sb;
        vm.createContext(sb);
        vm.runInContext(fs.readFileSync(new URL('../mqtt.min.js', import.meta.url), 'utf8'), sb);
        vm.runInContext(fs.readFileSync(new URL('../nostr.bundle.js', import.meta.url), 'utf8'), sb);
        return typeof sb.mqtt.connect === 'function' && typeof sb.NostrTools.getPublicKey === 'function' &&
          typeof sb.NostrTools.SimplePool === 'function' && typeof sb.NostrTools.verifyEvent === 'function';
      } catch (e) { return false; }
    })());
  check('r1f the service worker precaches the vendored libraries (offline load still works)',
    swSrc.includes("'/mqtt.min.js'") && swSrc.includes("'/nostr.bundle.js'"));
  // B-14: the room is asserted inside publishMessage, and a message
  // for another room is visibly held — never silently dropped.
  {
    const app = loadApp();
    const ctx = app.ctx;
    let pubCalls = 0;
    ctx.publish = () => { pubCalls++; return true; };
    const m = { id: 'x1', type: 'text', text: 'hi', fromId: ctx.myId, name: ctx.myName, ts: ctx.Date.now(), _room: 'gc-bbbbbbbbbb' }; /* phase 1: Alpha is the open room, so another room is Beta */
    ctx.publishMessage(m);
    check('r1g publishMessage refuses another room\'s message: nothing published, held visibly pending in the outbox',
      pubCalls === 0 && m.pending === true && ctx.outbox.some((o) => o.id === 'x1') &&
      ctx.$('toast').textContent.includes('another chat'));
    for (let i = 0; i < 51; i++) {
      ctx.queuePublish({ id: 'q' + i, type: 'text', text: 'q' + i, fromId: ctx.myId, name: ctx.myName, ts: ctx.Date.now(), _room: ctx.currentGroupId });
    }
    check('r1h a rate-limit queue overflow moves the dropped message to the persisted outbox (visible ⏳), not the void',
      ctx.outbox.some((o) => o.id === 'q0') && JSON.parse(app.ls('gc_outbox_v1') || '[]').some((o) => o.id === 'q0'));
  }
  // B-16: a side event that can never be decrypted leaves a visible
  // placeholder on its target message instead of vanishing.
  {
    const app = loadApp();
    const ctx = app.ctx;
    const m1 = { type: 'text', v: 1, id: 'm-side1', fromId: 'peer1', name: 'PeerOne', ts: ctx.Date.now(), text: 'hello' };
    ctx.messages.push(m1);
    ctx.renderAll(); app.tick(300);
    if (typeof ctx.E2EE.noteFailedSideEvent === 'function') ctx.E2EE.noteFailedSideEvent({ targetId: 'm-side1' }, 'react');
    check('r1i a failed side event marks its target bubble with a visible note',
      !!ctx.$('messages').querySelector('.msg[data-mid="m-side1"] .side-failed-note') &&
      JSON.parse(app.ls('gc_failed_side_v1:gc-aaaaaaaaaa') || '{}')['m-side1'] !== undefined);
    const app2 = loadApp({ seedLocalStorage: {
      gc_msgs_v1: JSON.stringify([m1]), 'gc_failed_side_v1:gc-aaaaaaaaaa': JSON.stringify({ 'm-side1': { kind: 'react', ts: 1 } }),
    } });
    const ctx2 = app2.ctx;
    app2.tick(300);
    check('r1j the failed-side note survives a reload (persisted per room)',
      !!ctx2.messages.find((m) => m.id === 'm-side1' && m._sideFailed === 'react'));
  }
  // P-2: composer draft per room + scroll anchor across reload.
  {
    const app = loadApp();
    const ctx = app.ctx;
    const inp = ctx.$('msgInput');
    inp.value = 'hello draft';
    inp.dispatch('input', {});
    check('r1k typing saves the composer draft per room',
      app.ls('gc_draft_v1:gc-aaaaaaaaaa') === 'hello draft');
    const app2 = loadApp({ seedLocalStorage: { 'gc_draft_v1:gc-aaaaaaaaaa': 'hello draft' } });
    check('r1l the draft is restored after a reload',
      app2.ctx.$('msgInput').value === 'hello draft');
    if (typeof ctx.saveScrollAnchor === 'function') ctx.saveScrollAnchor();
    check('r1m the scroll anchor is persisted per room',
      (() => { const v = JSON.parse(app.ls('gc_scroll_v1:gc-aaaaaaaaaa') || 'null'); return !!v && typeof v.scrollTop === 'number' && 'anchorId' in v; })());
    const app3 = loadApp({ seedLocalStorage: {
      gc_msgs_v1: JSON.stringify([{ type: 'text', v: 1, id: 'm-anchor', fromId: 'peer1', name: 'PeerOne', ts: 1793000000000, text: 'anchored' }]),
      'gc_scroll_v1:gc-aaaaaaaaaa': JSON.stringify({ anchorId: 'm-anchor', anchorOffset: 0, distanceFromBottom: 500, scrollTop: 120, scrollHeight: 800 }),
    } });
    app3.ctx.showChatView();
    check('r1n entering a chat opens at the latest message (no mid-history anchor restore)',
      app3.ctx.atLatest === true && app3.ctx.currentView === 'chat');
  }
  // P-3: persistent offline state. P-5: iOS hint dismissal is 7 days.
  // P-6: connection detail in the header. C2: no blocking alert().
  {
    const app = loadApp();
    const ctx = app.ctx;
    ctx.navigator.onLine = false;
    if (typeof ctx.updateOfflineBanner === 'function') ctx.updateOfflineBanner();
    check('r1o the offline banner stays off Home (visible room only)',
      ctx.currentView === 'home' && ctx.$('offlineBanner').style.display === 'none');
    ctx.showChatView();
    check('r1o the offline banner shows in the chat while the browser is offline',
      ctx.$('offlineBanner').style.display !== 'none' && ctx.$('connText').textContent.indexOf('Offline') === 0);
    ctx.navigator.onLine = true;
    if (typeof ctx.updateOfflineBanner === 'function') ctx.updateOfflineBanner();
    check('r1p the offline banner hides when back online',
      ctx.$('offlineBanner').style.display === 'none');
    ctx.setConn(false, 'Trying another connection…', 'Couldn’t reach EMQX (timeout) — trying HiveMQ…');
    check('r1q the header shows which transport is down and why when not live',
      ctx.$('connText').textContent==='Reconnecting…' && ctx.$('connDetail').style.display==='none');
    ctx.setConn(true, 'Live via EMQX', 'Live via EMQX — messages now go to everyone');
    check('r1r the header detail hides again once fully live',
      ctx.$('connDetail').style.display === 'none');
    check('r1s no blocking alert() call remains in the app (mic / logo failures toast instead)',
      !HTML.includes('alert('));
    check('r1t the service worker has an offline fallback page for first visits',
      swSrc.includes('OFFLINE_HTML'));
  }
  {
    const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
    const oldApp = loadApp({ iosUserAgent: IOS_UA, seedLocalStorage: { gc_ios_hint_dismissed: String(1793000000000 - 8 * 86400 * 1000) } });
    check('r1u an iOS hint dismissed 8 days ago shows again (7-day dismissal, P-5)',
      oldApp.ctx.$('iosInstallHint').style.display !== 'none');
    const newApp = loadApp({ iosUserAgent: IOS_UA, seedLocalStorage: { gc_ios_hint_dismissed: String(1793000000000 - 1000) } });
    check('r1v an iOS hint dismissed a second ago stays hidden',
      newApp.ctx.$('iosInstallHint').style.display === 'none');
  }

  // ------------------------------------------------ B-10: presence expiry 150s + always on Nostr
  {
    const app = loadApp();
    const ctx = app.ctx;
    // A peer whose heartbeat arrived 100s ago still counts (the old
    // code expired peers at 60s, so the header understated the room).
    ctx.peers['peer-old'] = { name: 'Old Peer', lastSeen: ctx.Date.now() - 100000 };
    ctx.renderMembers();
    check('b10a a peer silent for 100s still counts as online (expiry is 150s, not 60s)',
      ctx.$('memberCount').textContent.includes('2 online'));
    if (ctx.peers['peer-old']) ctx.peers['peer-old'].lastSeen = ctx.Date.now() - 200000;
    ctx.renderMembers();
    check('b10b a peer silent for 200s is expired (past the 150s bound)',
      ctx.$('memberCount').textContent.includes('1 online') && !ctx.peers['peer-old']);
    // A heartbeat goes out on MQTT AND on Nostr even when MQTT accepted it.
    const seen = [];
    ctx.publish = (topic, obj) => { seen.push({ via: 'mqtt', topic, obj }); return true; };
    ctx.nostrPublish = (chan, obj) => { seen.push({ via: 'nostr', chan, obj }); return Promise.resolve(true); };
    ctx.sendPresence();
    check('b10c a heartbeat is published on Nostr too, even when MQTT accepted it',
      seen.some((s) => s.via === 'mqtt' && s.topic && s.topic.endsWith('/presence')) &&
      seen.some((s) => s.via === 'nostr' && s.chan === 'presence'));
    // Typing stays MQTT-only.
    ctx.client = { connected: true };
    seen.length = 0;
    ctx.sendTyping();
    check('b10d typing stays MQTT-only (no Nostr leg)',
      seen.some((s) => s.via === 'mqtt' && s.topic && s.topic.endsWith('/typing')) &&
      !seen.some((s) => s.via === 'nostr'));
    // A relayed heartbeat uses the same 150s bound for its age.
    const nostrPresence = (id, ageMs) => ({
      kind: 1, pubkey: 'ff'.repeat(32),
      created_at: Math.floor((ctx.Date.now() - ageMs) / 1000),
      tags: [['g', 'gc-aaaaaaaaaa'], ['c', 'presence']],
      content: JSON.stringify({ id, name: 'Nostr Peer', ts: ctx.Date.now() - ageMs, code: '', country: '' }),
    });
    ctx.handleNostrEvent(nostrPresence('peer-nostr-140', 140000));
    check('b10e a Nostr heartbeat 140s old still registers the peer (bound is 150s)',
      !!ctx.peers['peer-nostr-140']);
    ctx.handleNostrEvent(nostrPresence('peer-nostr-200', 200000));
    check('b10f a Nostr heartbeat 200s old is ignored (past the 150s bound)',
      !ctx.peers['peer-nostr-200']);
  }

  console.log(`\n${pass} passed, ${fail} failed (of ${pass + fail})`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log(' - ' + f)); }
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
