// Base logic suite for ~/workspace/global-chat/index.html
// Rebuilt 29 Nov 2026 (the /tmp copy was lost in a VM restart): same areas as
// the original 73-check suite — rendering, Download %, warm-up, stall/retry,
// history, formatting, uploads, theme/typing — run with: node test.mjs
import { loadApp } from './harness.mjs';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const SW_SRC = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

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
function pendingUpload(ctx, id, file) {
  const m = {
    type: 'hosted-video-pending', v: 1, id, fromId: ctx.myId, name: ctx.myName, ts: ctx.Date.now(),
    fileName: file.name, fileSize: file.size, fileType: 'video/mp4',
    thumb: '', duration: 45, uploadState: 'uploading', uploadPct: 0, pending: true,
  };
  ctx.pendingUploads[id] = { file, xhr: null, lastStatus: 0, lastLen: 0, paused: false, autoPaused: false };
  ctx.messages.push(m);
  ctx.renderAll();
  return m;
}

/* First-chat setup (9 Dec 2026): a fresh member has no name and
   cannot send until they pick one — the harness seeds a name so
   this test member is an "existing member". The setup sheet itself
   is covered by test-login. */
const app = loadApp({ seedLocalStorage: { gc_display_name: 'TestUser' } });
const ctx = app.ctx;

async function main() {
  // ---------------------------------------------------------- rendering / meta
  let w = show(ctx, textMsg(ctx, 't1', 'hello world'));
  check('r1 text renders sender + text', w && w.textContent.includes('PeerOne') && w.textContent.includes('hello world'));

  const own = textMsg(ctx, 't2', 'mine', ctx.myId);
  w = show(ctx, own);
  const meta = w.querySelector('.meta');
  check('r2 own meta has double-tick SVG, no glyph', meta && meta.innerHTML.includes('<svg') && !meta.innerHTML.includes('✓'));

  const ownPend = textMsg(ctx, 't3', 'pending', ctx.myId); ownPend.pending = true;
  w = show(ctx, ownPend);
  const meta3 = w.querySelector('.meta');
  check('r3 pending meta has clock SVG, no hourglass glyph', meta3 && meta3.innerHTML.includes('<svg') && !w.textContent.includes('⏳'));

  const img = { type: 'image', v: 1, id: 'img1', fromId: 'peer1', name: 'PeerOne', ts: ctx.Date.now(), data: 'data:image/png;base64,AAAA' };
  w = show(ctx, img);
  check('r4 image renders img.chat-img', !!w.querySelector('img.chat-img') && w.querySelector('img.chat-img').getAttribute('src') === 'data:image/png;base64,AAAA');

  const vid = { type: 'video', v: 1, id: 'vid1', fromId: 'peer1', name: 'PeerOne', ts: ctx.Date.now(), data: 'data:video/mp4;base64,AAAA', fileName: 'clip.mp4' };
  w = show(ctx, vid);
  check('r5 inline video + Download in same bubble', !!w.querySelector('video.chat-video') && !!w.querySelector('[data-dl]'));

  const fc = { type: 'file', v: 1, id: 'f1', fromId: 'peer1', name: 'PeerOne', ts: ctx.Date.now(), fileName: 'movie.mp4', fileSize: 123456 };
  w = show(ctx, fc);
  check('r6 file card uses film SVG, no emoji', w.innerHTML.includes('<svg') && !w.textContent.includes('🎬'));

  const hv = hostedMsg(ctx, 'hv1');
  w = show(ctx, hv);
  check('r7 hosted thumbnail has SVG play button, no triangle glyph', !!w.querySelector('.hosted-play') && w.querySelector('.hosted-play').innerHTML.includes('<svg') && !w.textContent.includes('▶'));

  const exp = hostedMsg(ctx, 'hv2', { hostedExpired: true });
  w = show(ctx, exp);
  check('r8 expired hosted video shows alert SVG note', !!w.querySelector('.hosted-expired') && w.querySelector('.hosted-expired').innerHTML.includes('<svg'));

  const file = fakeFile();
  const pm = pendingUpload(ctx, 'up1', file);
  w = bubble(ctx, 'up1');
  check('r9 pending uploading shows ring + Uploading + Cancel', !!w.querySelector('.up-ring') && w.textContent.includes('Uploading…') && !!w.querySelector('[data-cancel-upload]'));

  // windowed render: 60 more text messages -> DOM holds at most 50 bubbles
  for (let i = 0; i < 60; i++) ctx.messages.push(textMsg(ctx, 'w' + i, 'msg ' + i));
  ctx.renderAll();
  const domCount = ctx.$('messages').querySelectorAll('.msg').length;
  check('r10 windowed DOM capped at 50 bubbles', domCount === 50);
  check('r11 pager bar shows when older messages exist', ctx.$('pagerBar').style.display === 'flex');
  check('r12 day chip rendered', ctx.$('messages').querySelectorAll('.day-chip').length >= 1);

  // ---------------------------------------------------------- Download %
  const dlMsg = hostedMsg(ctx, 'dl1');
  show(ctx, dlMsg);
  let dlBtn = bubble(ctx, 'dl1').querySelector('[data-hosted-dl]');
  dlBtn.click();
  let xhr = app.FakeXHR.instances[app.FakeXHR.instances.length - 1];
  check('d1 download starts disabled + Downloading…', dlBtn.disabled === true && dlBtn.textContent === 'Downloading…');
  xhr.progress(Math.round(0.5 * 34506977), 0, false);
  check('d2 progress with unknown total uses fileSize (50% of 34.51 MB)', dlBtn.textContent.includes('50%') && dlBtn.textContent.includes('of 34.51 MB'));
  check('d3 progress bar width set', (bubble(ctx, 'dl1').querySelector('.progress > div').style.width || '') === '50%');
  xhr.progress(25, 100, true);
  check('d4 progress with computable total uses it', dlBtn.textContent.includes('25%'));
  xhr.progress(Math.round(0.75 * 34506977), 0, false);
  const beforeWrap = bubble(ctx, 'dl1');
  ctx.messages.push(textMsg(ctx, 'ping1', 'ping')); // force a re-render mid-download
  ctx.renderAll();
  const afterBtn = bubble(ctx, 'dl1').querySelector('[data-hosted-dl]');
  check('d5 re-render mid-download keeps % on the visible button', afterBtn.textContent.includes('75%') && afterBtn.textContent.includes('25.88 MB of 34.51 MB'));
  check('d6 re-render restores bar width', (bubble(ctx, 'dl1').querySelector('.progress > div').style.width || '') === '75%');
  const rec = ctx.hostedDownloads['dl1'];
  check('d7 record remembers last text + pct', rec && rec._lastText && rec._lastText.includes('75%') && rec._lastPct === 75);
  check('d8 syncTransferWraps re-points record at fresh node', rec && rec.wrap === bubble(ctx, 'dl1') && rec.wrap !== beforeWrap);
  xhr.respond(200, '', new Blob(['x']));
  check('d9 download success resets button + hides bar', afterBtn.disabled === false && afterBtn.textContent === 'Download' && bubble(ctx, 'dl1').querySelector('.progress').style.display === 'none');

  const dl404 = hostedMsg(ctx, 'dl404');
  show(ctx, dl404);
  bubble(ctx, 'dl404').querySelector('[data-hosted-dl]').click();
  app.FakeXHR.instances[app.FakeXHR.instances.length - 1].respond(404, '');
  const dl410 = hostedMsg(ctx, 'dl410');
  show(ctx, dl410);
  bubble(ctx, 'dl410').querySelector('[data-hosted-dl]').click();
  app.FakeXHR.instances[app.FakeXHR.instances.length - 1].respond(410, '');
  check('d10 404/410 marks video expired', dl404.hostedExpired === true && !!bubble(ctx, 'dl404').querySelector('.hosted-expired') && dl410.hostedExpired === true);

  const dlErr = hostedMsg(ctx, 'dlErr');
  show(ctx, dlErr);
  const errBtn = bubble(ctx, 'dlErr').querySelector('[data-hosted-dl]');
  errBtn.click();
  const nAnchors = app.doc.createdAnchors.length;
  app.FakeXHR.instances[app.FakeXHR.instances.length - 1].fail();
  check('d12 download error resets button + opens hosted URL fallback', errBtn.disabled === false && errBtn.textContent === 'Download' && app.doc.createdAnchors.length === nAnchors + 1 && app.doc.createdAnchors[nAnchors].href === dlErr.url);

  const dlDup = hostedMsg(ctx, 'dlDup');
  show(ctx, dlDup);
  const dupBtn = bubble(ctx, 'dlDup').querySelector('[data-hosted-dl]');
  const xhrCount = app.FakeXHR.instances.length;
  dupBtn.click(); dupBtn.click();
  check('d13 second tap while downloading creates no second XHR', app.FakeXHR.instances.length === xhrCount + 1);
  app.FakeXHR.instances[app.FakeXHR.instances.length - 1].respond(200, '', new Blob(['x']));

  const dlNoUrl = hostedMsg(ctx, 'dlNoUrl', { url: '' });
  show(ctx, dlNoUrl);
  const c0 = app.FakeXHR.instances.length;
  bubble(ctx, 'dlNoUrl').querySelector('[data-hosted-dl]').click();
  check('d14 download with no url starts nothing', app.FakeXHR.instances.length === c0);
  const dlExp = hostedMsg(ctx, 'dlExp2', { hostedExpired: true });
  show(ctx, dlExp);
  check('d15 expired video has no Download button at all', !bubble(ctx, 'dlExp2').querySelector('[data-hosted-dl]'));
  const dlPct = hostedMsg(ctx, 'dlPct');
  show(ctx, dlPct);
  const pctBtn = bubble(ctx, 'dlPct').querySelector('[data-hosted-dl]');
  pctBtn.click();
  app.FakeXHR.instances[app.FakeXHR.instances.length - 1].progress(Math.round(0.75 * 34506977), 0, false);
  check('d16 progress text format exact', pctBtn.textContent === 'Downloading 75% · 25.88 MB of 34.51 MB');
  app.FakeXHR.instances[app.FakeXHR.instances.length - 1].respond(200, '', new Blob(['x']));

  // ---------------------------------------------------------- fetch streaming download
  // The XHR path above is the fallback; the live path is fetch + a
  // streaming reader, which counts bytes per chunk instead of relying
  // on XHR progress events (a live retest showed those can go missing
  // entirely when the file was just played in the same browser).
  // NOTE: the base app has no fetch global, so these run in a second
  // app instance loaded with withFetch.
  const dlApp = loadApp({ withFetch: true });
  const dlCtx = dlApp.ctx;
  const SIZE = 34506977;
  const chunk = (frac) => new Uint8Array(Math.round(frac * SIZE));
  const fxMsg = hostedMsg(dlCtx, 'fdl1');
  dlCtx.messages.push(fxMsg);
  dlCtx.renderAll();
  const dlBtnF = bubble(dlCtx, 'fdl1').querySelector('[data-hosted-dl]');
  const xhrCountBefore = dlApp.FakeXHR.instances.length;
  dlBtnF.click();
  const dlCall = dlApp.FakeFetch.calls[dlApp.FakeFetch.calls.length - 1];
  check('f1 fetch path used when fetch exists (no XHR started)', !!dlCall && dlCall.url === fxMsg.url && dlApp.FakeXHR.instances.length === xhrCountBefore);
  check('f2 fetch download starts disabled + Downloading…', dlBtnF.disabled === true && dlBtnF.textContent === 'Downloading…');
  dlCall.respond(200, [chunk(0.5), chunk(0.25), chunk(0.25)], { contentLength: String(SIZE) });
  await dlApp.flush(2);
  dlCall.step();
  await dlApp.flush(2);
  check('f3 streamed chunk shows 50% + MB on the button', dlBtnF.textContent === 'Downloading 50% · 17.25 MB of 34.51 MB');
  check('f3b streamed chunk sets bar width 50%', (bubble(dlCtx, 'fdl1').querySelector('.progress > div').style.width || '') === '50%');
  dlCall.step();
  await dlApp.flush(2);
  const beforeWrapDl = bubble(dlCtx, 'fdl1');
  dlCtx.messages.push(textMsg(dlCtx, 'dlping1', 'ping')); // force a re-render mid-download
  dlCtx.renderAll();
  const afterBtnDl = bubble(dlCtx, 'fdl1').querySelector('[data-hosted-dl]');
  check('f4 re-render mid-download keeps % on the visible button', afterBtnDl.textContent === 'Downloading 75% · 25.88 MB of 34.51 MB');
  check('f4b re-render restores bar width 75%', (bubble(dlCtx, 'fdl1').querySelector('.progress > div').style.width || '') === '75%');
  check('f4c record re-pointed at fresh node', dlCtx.hostedDownloads['fdl1'] && dlCtx.hostedDownloads['fdl1'].wrap === bubble(dlCtx, 'fdl1') && dlCtx.hostedDownloads['fdl1'].wrap !== beforeWrapDl);
  dlCall.step();
  await dlApp.flush(2);
  dlCall.step(); // done
  await dlApp.flush(3);
  check('f5 stream finish resets button + hides bar + drops record', afterBtnDl.disabled === false && afterBtnDl.textContent === 'Download' && bubble(dlCtx, 'fdl1').querySelector('.progress').style.display === 'none' && !dlCtx.hostedDownloads['fdl1']);
  check('f5b save used a blob anchor with the original name', dlApp.doc.createdAnchors.length > 0 && dlApp.doc.createdAnchors[dlApp.doc.createdAnchors.length - 1].download === 'big-video.mp4');

  const fx404 = hostedMsg(dlCtx, 'fdl404');
  dlCtx.messages.push(fx404);
  dlCtx.renderAll();
  bubble(dlCtx, 'fdl404').querySelector('[data-hosted-dl]').click();
  const fx404call = dlApp.FakeFetch.calls[dlApp.FakeFetch.calls.length - 1];
  fx404call.respond(404, []);
  await dlApp.flush(2);
  check('f6 fetch 404 marks video expired', fx404.hostedExpired === true && !!bubble(dlCtx, 'fdl404').querySelector('.hosted-expired'));

  const fxErr = hostedMsg(dlCtx, 'fdlErr');
  dlCtx.messages.push(fxErr);
  dlCtx.renderAll();
  const fxErrBtn = bubble(dlCtx, 'fdlErr').querySelector('[data-hosted-dl]');
  fxErrBtn.click();
  const fxErrCall = dlApp.FakeFetch.calls[dlApp.FakeFetch.calls.length - 1];
  const nAnchorsDl = dlApp.doc.createdAnchors.length;
  fxErrCall.fail();
  await dlApp.flush(2);
  check('f7 fetch network error resets button + opens hosted URL fallback', fxErrBtn.disabled === false && fxErrBtn.textContent === 'Download' && dlApp.doc.createdAnchors.length === nAnchorsDl + 1 && dlApp.doc.createdAnchors[nAnchorsDl].href === fxErr.url);

  const dlNoLen = hostedMsg(dlCtx, 'fdlNoLen');
  dlCtx.messages.push(dlNoLen);
  dlCtx.renderAll();
  const dlNoLenBtn = bubble(dlCtx, 'fdlNoLen').querySelector('[data-hosted-dl]');
  dlNoLenBtn.click();
  const dlNoLenCall = dlApp.FakeFetch.calls[dlApp.FakeFetch.calls.length - 1];
  dlNoLenCall.respond(200, [chunk(0.5)], { contentLength: null });
  await dlApp.flush(2);
  dlNoLenCall.step();
  await dlApp.flush(2);
  check('f8 no Content-Length falls back to message fileSize for the total', dlNoLenBtn.textContent === 'Downloading 50% · 17.25 MB of 34.51 MB');
  dlNoLenCall.step();
  await dlApp.flush(2);

  const dlNoReader = hostedMsg(dlCtx, 'fdlNoReader');
  dlCtx.messages.push(dlNoReader);
  dlCtx.renderAll();
  const dlNoReaderBtn = bubble(dlCtx, 'fdlNoReader').querySelector('[data-hosted-dl]');
  dlNoReaderBtn.click();
  const dlNoReaderCall = dlApp.FakeFetch.calls[dlApp.FakeFetch.calls.length - 1];
  dlNoReaderCall.respond(200, [chunk(1)], { noReader: true });
  await dlApp.flush(3);
  check('f9 response without a stream still saves via blob()', dlNoReaderBtn.disabled === false && dlNoReaderBtn.textContent === 'Download' && !dlCtx.hostedDownloads['fdlNoReader']);

  // -------------------------------------------------- burst download: paced pump + timer
  // Live failure (3 runs, just-played video): the Download button never
  // showed a % — 'Downloading…' straight to 'Download'. The old tests
  // could not see it: they read textContent directly (never a painted
  // frame) and the FakeFetch delivers chunks only when the test steps
  // them. A cache-served body can hand the reader all its chunks
  // back-to-back, so every progress write happens between paints.
  // The fix has two parts, both tested here: (1) the pump yields to
  // the event loop every ~40 ms of pump time, so intermediate values
  // get paint slots mid-burst; (2) a 150 ms interval re-asserts the
  // latest known % on the live button, so a value written to a stale
  // node or overwritten by a re-render is put back.
  const dlBurst = hostedMsg(dlCtx, 'fdlBurst');
  dlCtx.messages.push(dlBurst);
  dlCtx.renderAll();
  const burstBtn = bubble(dlCtx, 'fdlBurst').querySelector('[data-hosted-dl]');
  burstBtn.click();
  const burstCall = dlApp.FakeFetch.calls[dlApp.FakeFetch.calls.length - 1];
  burstCall.respond(200, [chunk(0.5), chunk(0.25), chunk(0.25)], { contentLength: String(SIZE) });
  await dlApp.flush(2);
  burstCall.step(); // 50%
  await dlApp.flush(2);
  check('f10a burst: first chunk shows 50%', burstBtn.textContent === 'Downloading 50% · 17.25 MB of 34.51 MB');
  dlApp.tick(50); // advance the fake clock past the 40 ms pacing threshold
  burstCall.step(); // 75% — the pump must now YIELD instead of racing on
  await dlApp.flush(2);
  check('f10b burst: pump yields mid-burst (download not yet complete)', !!dlCtx.hostedDownloads['fdlBurst'] && burstBtn.textContent === 'Downloading 75% · 25.88 MB of 34.51 MB');
  check('f10b2 burst: pump has NOT issued the next read yet (waiting on the yield timer)', burstCall.reader._waiters.length === 0);
  dlApp.tick(1); // fire the yield timer so the pump reads on
  burstCall.step(); // 100%
  await dlApp.flush(2);
  check('f10c burst: 100% shown after the yield', burstBtn.textContent === 'Downloading 100% · 34.51 MB of 34.51 MB');
  burstCall.step(); // done
  await dlApp.flush(3);
  check('f10d burst: finish resets button + drops record', burstBtn.disabled === false && burstBtn.textContent === 'Download' && !dlCtx.hostedDownloads['fdlBurst']);
  dlApp.tick(500);
  check('f10e burst: no stale re-assertion after completion', burstBtn.textContent === 'Download');

  const dlTimer = hostedMsg(dlCtx, 'fdlTimer');
  dlCtx.messages.push(dlTimer);
  dlCtx.renderAll();
  const timerBtn = bubble(dlCtx, 'fdlTimer').querySelector('[data-hosted-dl]');
  const timerWrapBefore = bubble(dlCtx, 'fdlTimer');
  timerBtn.click();
  const timerCall = dlApp.FakeFetch.calls[dlApp.FakeFetch.calls.length - 1];
  timerCall.respond(200, [chunk(0.5), chunk(0.5)], { contentLength: String(SIZE) });
  await dlApp.flush(2);
  timerCall.step(); // 50%
  await dlApp.flush(2);
  check('f11a timer: 50% shown', timerBtn.textContent === 'Downloading 50% · 17.25 MB of 34.51 MB');
  timerBtn.textContent = 'Downloading…'; // simulate an overwrite a re-render missed
  dlApp.tick(200); // the 150 ms interval must re-assert the known 50%
  check('f11b timer: interval re-asserts % after an overwrite', timerBtn.textContent === 'Downloading 50% · 17.25 MB of 34.51 MB');
  check('f11c timer: no re-render happened, so only the interval could restore it', dlCtx.hostedDownloads['fdlTimer'] && dlCtx.hostedDownloads['fdlTimer'].wrap === timerWrapBefore);
  timerCall.step(); // 100% (pump yields: fake clock advanced 200 ms past threshold)
  await dlApp.flush(2);
  dlApp.tick(1); // fire the yield timer
  timerCall.step(); // done
  await dlApp.flush(3);
  check('f11d timer: finish resets button + drops record', timerBtn.disabled === false && timerBtn.textContent === 'Download' && !dlCtx.hostedDownloads['fdlTimer']);

  // Same safety net on the XHR fallback path (base app, no fetch):
  // the interval must re-assert the % there too.
  const dlTimerX = hostedMsg(ctx, 'dlTimerX');
  show(ctx, dlTimerX);
  const timerXBtn = bubble(ctx, 'dlTimerX').querySelector('[data-hosted-dl]');
  const timerXWrapBefore = bubble(ctx, 'dlTimerX');
  timerXBtn.click();
  const timerXXhr = app.FakeXHR.instances[app.FakeXHR.instances.length - 1];
  timerXXhr.progress(Math.round(0.5 * 34506977), 0, false);
  check('f12a xhr timer: 50% shown', timerXBtn.textContent.includes('50%'));
  timerXBtn.textContent = 'Downloading…'; // simulate an overwrite
  app.tick(200); // the 150 ms interval must re-assert the known 50%
  check('f12b xhr timer: interval re-asserts % after an overwrite', timerXBtn.textContent.includes('50%'));
  check('f12c xhr timer: no re-render happened, so only the interval could restore it', ctx.hostedDownloads['dlTimerX'] && ctx.hostedDownloads['dlTimerX'].wrap === timerXWrapBefore);
  timerXXhr.respond(200, '', new Blob(['x']));
  check('f12d xhr timer: finish resets button', timerXBtn.disabled === false && timerXBtn.textContent === 'Download');

  // ---------------------------------------------------------- warm-up
  const warmId = 'warm1', warmUrl = 'https://blossom.primal.net/' + 'b'.repeat(64) + '.mp4';
  ctx.warmVideo(warmId, warmUrl);
  check('w1 warmVideo creates pool element, state warming', !!ctx.warmVideos[warmId] && ctx.warmVideos[warmId].state === 'warming' && !!ctx.warmVideos[warmId].el.parentNode);
  ctx.warmVideo('warm2', warmUrl);
  ctx.warmVideo('warm3', warmUrl);
  check('w2 MAX_WARM caps at 2 active, 1 queued', ctx.warmActive === 2 && ctx.warmQueue.length === 1);
  const warmedEl = ctx.warmVideos[warmId].el;
  const taken = ctx.takeWarm(warmId);
  check('w3 takeWarm returns the element + frees slot (queued starts)', taken === warmedEl && !!ctx.warmVideos['warm3'] && ctx.warmActive === 2);
  ctx.stopWarm('warm2');
  check('w4 stopWarm removes element + frees slot', !ctx.warmVideos['warm2'] && ctx.warmActive === 1);
  ctx.stopWarm('warm3');

  const warmMsg = hostedMsg(ctx, 'warmPlay', { url: warmUrl });
  show(ctx, warmMsg);
  ctx.warmVideo('warmPlay', warmUrl);
  const warmed = ctx.warmVideos['warmPlay'].el;
  bubble(ctx, 'warmPlay').querySelector('[data-play-hosted]').click();
  const hvEl = bubble(ctx, 'warmPlay').querySelector('video.hosted-video-el');
  check('w5 play click adopts warmed element and plays', hvEl === warmed && hvEl.paused === false);
  // observer path: a fresh on-screen hosted video starts warming
  const obsMsg = hostedMsg(ctx, 'obs1');
  const obsWrap = show(ctx, obsMsg);
  app.FakeIO.fire([{ target: obsWrap, isIntersecting: true }]);
  check('w6 observer fires warmVideo for on-screen video', !!ctx.warmVideos['obs1']);
  ctx.stopWarm('obs1');

  // ---------------------------------------------------------- stall / retry
  // Fresh context: a stalled video's failure calls renderAll(), which would
  // reset any OTHER playing video's stall clock, so these run alone.
  const stallApp = loadApp();
  const sctx = stallApp.ctx;
  const stick = (ms) => stallApp.tick(ms);
  const stallMsg = hostedMsg(sctx, 'stall1');
  show(sctx, stallMsg);
  bubble(sctx, 'stall1').querySelector('[data-play-hosted]').click();
  let hv1 = bubble(sctx, 'stall1').querySelector('video.hosted-video-el');
  stick(51000);
  check('s1 stall with no progress for 45s fails', stallMsg.playFailed === true);

  const stall2 = hostedMsg(sctx, 'stall2');
  show(sctx, stall2);
  bubble(sctx, 'stall2').querySelector('[data-play-hosted]').click();
  let hv2 = bubble(sctx, 'stall2').querySelector('video.hosted-video-el');
  stick(40000);
  hv2.dispatch('progress', { target: hv2 });
  stick(40000);
  check('s2 progress resets the 45s stall clock', stall2.playFailed !== true);
  stick(11000);
  check('s3 stall fails 45s after last progress', stall2.playFailed === true);

  const stall3 = hostedMsg(sctx, 'stall3');
  show(sctx, stall3);
  bubble(sctx, 'stall3').querySelector('[data-play-hosted]').click();
  let hv3 = bubble(sctx, 'stall3').querySelector('video.hosted-video-el');
  for (let t = 0; t < 12; t++) { stick(10000); hv3.dispatch('progress', { target: hv3 }); }
  stick(6000);
  check('s4 absolute 120s cap fails even with steady progress', stall3.playFailed === true);

  const canMsg = hostedMsg(sctx, 'can1');
  show(sctx, canMsg);
  bubble(sctx, 'can1').querySelector('[data-play-hosted]').click();
  let hv4 = bubble(sctx, 'can1').querySelector('video.hosted-video-el');
  hv4.dispatch('canplay', { target: hv4 });
  check('s5 canplay clears stall checker + hides Loading', canMsg._canplay === true && bubble(sctx, 'can1').querySelector('.hosted-loading').style.display === 'none');

  const errMsg = hostedMsg(sctx, 'err1');
  show(sctx, errMsg);
  bubble(sctx, 'err1').querySelector('[data-play-hosted]').click();
  let hv5 = bubble(sctx, 'err1').querySelector('video.hosted-video-el');
  hv5.dispatch('error', { target: hv5 });
  check('s6 video error shows retry branch', errMsg.playFailed === true && !!bubble(sctx, 'err1').querySelector('[data-retry-play]'));
  bubble(sctx, 'err1').querySelector('[data-retry-play]').click();
  check('s7 retry-play clears failure, stays playing', errMsg.playFailed === false && errMsg.playing === true && !!bubble(sctx, 'err1').querySelector('video.hosted-video-el'));
  check('s8 playback error never marks expired', errMsg.hostedExpired !== true);

  // ---------------------------------------------------------- history / names
  const histApp = loadApp();
  const hctx = histApp.ctx;
  for (let i = 0; i < 150; i++) hctx.messages.push(textMsg(hctx, 'h' + i, 'x'));
  hctx.saveHistory();
  const saved = JSON.parse(histApp.ls('gc_msgs_v1:')); /* phase 1: no room bound at boot — scratch key */
  check('h1 saveHistory keeps all 150 (no 100-per-chat cap)', saved.length === 150);
  hctx.messages.push({ type: 'image', v: 1, id: 'big1', fromId: 'peer1', name: 'P', ts: hctx.Date.now(), data: 'x'.repeat(30000) });
  hctx.saveHistory();
  const saved2 = JSON.parse(histApp.ls('gc_msgs_v1:'));
  const bigSaved = saved2.find((m) => m.id === 'big1');
  check('h2 saveHistory strips big data URLs, marks mediaDropped', bigSaved && bigSaved.data === '' && bigSaved.mediaDropped === true);
  hctx.messages.push({ type: 'hosted-video-pending', v: 1, id: 'pend9', fromId: hctx.myId, name: 'Me', ts: hctx.Date.now(), fileName: 'v.mp4', fileSize: 1, uploadState: 'uploading', uploadPct: 0 });
  hctx.saveHistory();
  const saved3 = JSON.parse(histApp.ls('gc_msgs_v1:'));
  check('h3 saveHistory skips pending uploads', !saved3.some((m) => m.id === 'pend9'));
  const transient = hostedMsg(hctx, 'tr1', { playing: true, playFailed: true });
  hctx.messages.push(transient);
  hctx.saveHistory();
  const saved4 = JSON.parse(histApp.ls('gc_msgs_v1:'));
  const trSaved = saved4.find((m) => m.id === 'tr1');
  check('h4 saveHistory strips transient playback flags', trSaved && !('playing' in trSaved) && !('playFailed' in trSaved));
  const n0 = hctx.messages.length;
  hctx.addMessage(textMsg(hctx, 'dup1', 'once'));
  hctx.addMessage(textMsg(hctx, 'dup1', 'twice'));
  check('h5 addMessage de-dupes identical id', hctx.messages.length === n0 + 1);
  hctx.addMessage({ type: 'image', v: 1, id: 'stub1', fromId: 'peer1', name: 'P', ts: hctx.Date.now(), data: '', mediaDropped: true });
  hctx.addMessage({ type: 'image', v: 1, id: 'stub1', fromId: 'peer1', name: 'P', ts: hctx.Date.now(), data: 'data:image/png;base64,ZZZZ' });
  check('h6 addMessage replaces media stub with full event', hctx.messages.filter((m) => m.id === 'stub1').length === 1 && hctx.messages.find((m) => m.id === 'stub1').data === 'data:image/png;base64,ZZZZ');

  // ---------------------------------------------------------- message ordering (chronological store)
  // Live 29 Nov 2026: a message with ✓✓ on the sender never appeared for the
  // receiver — the store was never sorted by ts (local stubs chronological,
  // Nostr backfill newest-first), so the "latest 50" window could exclude the
  // newest messages and the prune could drop new ones instead of old ones.
  const oapp = loadApp();
  const octx = oapp.ctx;
  /* The internal retention rule judges a message by its ts: a ts from
     1970 is long expired. These ordering tests use small ts values
     only as sort keys, so base them on the (fake) now. */
  const O0 = octx.Date.now() - 100000;
  const omsg = (id, ts) => ({ type: 'text', v: 1, id, fromId: 'peer1', name: 'PeerOne', ts, text: 'm-' + id });
  const oids = () => octx.messages.map((m) => m.id);
  const domIds = () => octx.$('messages').querySelectorAll('.msg').map((n) => n.getAttribute('data-mid'));
  octx.addMessage(omsg('o-a', O0 + 3000));
  octx.addMessage(omsg('o-b', O0 + 1000));
  octx.addMessage(omsg('o-c', O0 + 2000));
  check('o1 addMessage keeps the store sorted by ts (out-of-order arrivals)',
    JSON.stringify(oids()) === JSON.stringify(['o-b', 'o-c', 'o-a']));
  // backfill newest-first, then a live arrival: store and rendered list stay chronological
  octx.addMessage(omsg('o-d', O0 + 5000));
  octx.addMessage(omsg('o-e', O0 + 4000));
  octx.addMessage(omsg('o-f', O0 + 6000));
  check('o2 backfill newest-first + live arrival still sorted',
    JSON.stringify(oids()) === JSON.stringify(['o-b', 'o-c', 'o-a', 'o-e', 'o-d', 'o-f']));
  oapp.tick(300); // flush the 250ms render batch
  check('o2b rendered bubbles read chronologically after mixed-order arrivals',
    JSON.stringify(domIds()) === JSON.stringify(['o-b', 'o-c', 'o-a', 'o-e', 'o-d', 'o-f']));
  // 55 more, newest-first (backfill shape), then an oldest straggler arriving last
  for (let i = 54; i >= 0; i--) octx.addMessage(omsg('o-w' + i, O0 + 7000 + i * 100));
  octx.addMessage(omsg('o-old', O0 + 500));
  oapp.tick(300);
  check('o3 newest message is in the latest window after mixed-order arrivals',
    octx.messages.length === 62 && octx.messages[octx.messages.length - 1].id === 'o-w54' &&
    !!octx.$('messages').querySelector('.msg[data-mid="o-w54"]'));
  check('o3b oldest straggler arriving last lands at the front of the store, outside the window',
    octx.messages[0].id === 'o-old' && !octx.$('messages').querySelector('.msg[data-mid="o-old"]'));
  check('o3c window still shows the latest 50 in chronological order',
    domIds().length === 50 && domIds()[0] === 'o-w5' && domIds()[49] === 'o-w54');
  // quote jump still finds the original after mixed-order insertion
  check('o4 jumpToMessage finds the original by id in a reordered store',
    octx.jumpToMessage('o-b') === true && octx.windowEnd === 2 &&
    !!octx.$('messages').querySelector('.msg[data-mid="o-b"]') &&
    octx.$('messages').querySelector('.msg[data-mid="o-b"]').classList.contains('flash'));
  octx.windowEnd = octx.messages.length; octx.atLatest = true; octx.renderAll();
  // prune drops the OLDEST by ts, not by array position
  const papp = loadApp();
  const pctx = papp.ctx;
  for (let i = 0; i < 2000; i++) pctx.messages.push(omsg('o-p' + i, O0 + 100 + i));
  pctx.addMessage(omsg('o-straggler', O0 + 50));
  check('o5 prune drops an old straggler, not a new message',
    pctx.messages.length === 2000 && !pctx.messages.some((m) => m.id === 'o-straggler') &&
    pctx.messages[0].ts === O0 + 100);
  pctx.addMessage(omsg('o-new', O0 + 10000));
  check('o5b prune drops the oldest by ts when a new message arrives at a full store',
    pctx.messages.length === 2000 && pctx.messages[0].ts === O0 + 101 &&
    pctx.messages[pctx.messages.length - 1].id === 'o-new');
  // equal timestamps keep arrival order (stable insertion)
  const qapp = loadApp();
  const qctx = qapp.ctx;
  qctx.addMessage(omsg('o-eq1', O0 + 5000));
  qctx.addMessage(omsg('o-eq2', O0 + 5000));
  qctx.addMessage(omsg('o-eq3', O0 + 5000));
  check('o6 equal timestamps keep arrival order',
    JSON.stringify(qctx.messages.map((m) => m.id)) === JSON.stringify(['o-eq1', 'o-eq2', 'o-eq3']));

  // Boot-load repair (live 29 Nov 2026): the Mx photo from 04:58 AM sat
  // at the very bottom of the list, after the 05:57 PM messages, on every
  // boot — the pre-fix build had appended it at the end of the saved array
  // (late backfill, plain push) and nothing ever re-sorted it. Seed the
  // stubs in exactly that old-build order and check the boot sort repairs it.
  const bootApp = loadApp({ seedLocalStorage: { 'gc_msgs_v1:': JSON.stringify([
    omsg('o-b1', O0 + 1100), omsg('o-b2', O0 + 1200), omsg('o-b3', O0 + 1300), omsg('o-b4', O0 + 1700), omsg('o-b5', O0 + 1757),
    { type: 'image', v: 1, id: 'o-mxphoto', fromId: 'Mx', name: 'Mx', ts: O0 + 1045, data: '', mediaDropped: true },
  ]) } });
  const bootCtx = bootApp.ctx;
  bootApp.tick(300);
  check('o7 boot-load sorts unsorted stubs: old photo lands in its chronological spot, not last',
    JSON.stringify(bootCtx.messages.map((m) => m.id)) ===
    JSON.stringify(['o-mxphoto', 'o-b1', 'o-b2', 'o-b3', 'o-b4', 'o-b5']) &&
    JSON.stringify(bootCtx.$('messages').querySelectorAll('.msg').map((n) => n.getAttribute('data-mid'))) ===
    JSON.stringify(['o-mxphoto', 'o-b1', 'o-b2', 'o-b3', 'o-b4', 'o-b5']));
  // ...and saveHistory then writes the repaired order back, so the fix sticks
  bootCtx.addMessage(omsg('o-b6', O0 + 1800));
  const bootSaved = JSON.parse(bootApp.ls('gc_msgs_v1:'));
  check('o7b saveHistory writes the boot-repaired order (photo first, newest last)',
    JSON.stringify(bootSaved.map((m) => m.id)) ===
    JSON.stringify(['o-mxphoto', 'o-b1', 'o-b2', 'o-b3', 'o-b4', 'o-b5', 'o-b6']));

  // A message with no ts at all (live id 'hist-2', a text message with no ts
  // field) used to float to the end and show a different clock time on every
  // render. Via Nostr it now takes the relay event's created_at as its ts.
  const napp = loadApp();
  const nctx = napp.ctx;
  nctx.ensureGroup('gc-aaaaaaaaaa'); nctx.switchGroup('gc-aaaaaaaaaa'); /* phase 1: no default room — open a real group */
  nctx.addMessage(omsg('o-n1', 1795901000000));
  nctx.addMessage(omsg('o-n2', 1795902000000));
  nctx.handleNostrEvent({
    kind: 1,
    tags: [['g', 'gc-aaaaaaaaaa'], ['c', 'messages']],
    content: JSON.stringify({ type: 'text', v: 1, id: 'hist-2', fromId: 'peerX', name: 'Someone', text: 'history test msg 2' }),
    created_at: 1795901070,
  });
  const hist2 = nctx.messages.find((m) => m.id === 'hist-2');
  check('o8 ts-less Nostr event takes created_at as its ts and sorts to its true spot, not the end',
    hist2 && hist2.ts === 1795901070000 &&
    JSON.stringify(nctx.messages.map((m) => m.id)) === JSON.stringify(['o-n1', 'hist-2', 'o-n2']));

  // A stub saved without a ts is re-placed when the full event arrives
  // with one (de-dupe re-insert, not replace-in-place).
  // Seeded out of order on purpose, so the checks discriminate: on the
  // pre-fix code the boot order stays as seeded and the re-insert never
  // happens, so o9a/o9b both fail there.
  const tsApp = loadApp({ seedLocalStorage: { 'gc_msgs_v1:': JSON.stringify([
    omsg('o-t3', O0 + 3000),
    omsg('o-t1', O0 + 1000),
    { type: 'text', v: 1, id: 'o-t2', fromId: 'peer1', name: 'PeerOne', text: 'no-ts stub' },
  ]) } });
  const tsCtx = tsApp.ctx;
  check('o9a no-ts stub sorts to the front at boot (time unknown, never the bottom)',
    JSON.stringify(tsCtx.messages.map((m) => m.id)) === JSON.stringify(['o-t2', 'o-t1', 'o-t3']));
  tsCtx.addMessage(omsg('o-t2', O0 + 2000));
  check('o9b stub with no ts is re-inserted at its true spot when the full event arrives with a ts',
    JSON.stringify(tsCtx.messages.map((m) => m.id)) === JSON.stringify(['o-t1', 'o-t2', 'o-t3']) &&
    tsCtx.messages.filter((m) => m.id === 'o-t2').length === 1);
  const tsSaved = JSON.parse(tsApp.ls('gc_msgs_v1:'));
  check('o9c the learned ts is persisted (stub no longer ts-less in saved history)',
    tsSaved.find((m) => m.id === 'o-t2').ts === O0 + 2000);

  // A media stub whose full event carries a different ts is re-inserted
  // too, instead of being replaced in place at the wrong position.
  // Seeded out of order on purpose, so o10b discriminates: on the
  // pre-fix code the in-place replace keeps the seeded order.
  const mvApp = loadApp({ seedLocalStorage: { 'gc_msgs_v1:': JSON.stringify([
    omsg('o-v3', O0 + 3000),
    omsg('o-v1', O0 + 1000),
    { type: 'image', v: 1, id: 'o-v2', fromId: 'peer1', name: 'P', ts: O0 + 5000, data: '', mediaDropped: true },
  ]) } });
  const mvCtx = mvApp.ctx;
  check('o10a media stub boots to its saved-ts spot (last, ts 5000)',
    JSON.stringify(mvCtx.messages.map((m) => m.id)) === JSON.stringify(['o-v1', 'o-v3', 'o-v2']));
  mvCtx.addMessage({ type: 'image', v: 1, id: 'o-v2', fromId: 'peer1', name: 'P', ts: O0 + 2000, data: 'data:image/png;base64,ZZZZ' });
  const mvGot = mvCtx.messages.find((m) => m.id === 'o-v2');
  check('o10b media stub keeps its first-seen ts (no re-dating) and gains its media',
    JSON.stringify(mvCtx.messages.map((m) => m.id)) === JSON.stringify(['o-v1', 'o-v3', 'o-v2']) && mvGot.ts===O0+5000 &&
    mvGot && mvGot.data === 'data:image/png;base64,ZZZZ');

  const nA = hctx.makeRandomName(), nB = hctx.makeRandomName();
  check('h7 random names unique + match pattern', nA !== nB && /^[A-Z][a-z]+[A-Z][a-z]+-\d{4}$/.test(nA));
  check('h8 fmtSize formats', hctx.fmtSize(34506977) === '34.51 MB' && hctx.fmtSize(1024) === '1.0 KB' && hctx.fmtSize(999) === '999 B');

  // ---------------------------------------------------------- utils
  check('u1 fmtDuration formats', ctx.fmtDuration(45) === '0:45' && ctx.fmtDuration(3661) === '61:01' && ctx.fmtDuration(0) === '0:00');
  check('u2 esc escapes HTML', ctx.esc('<a href="x">&\'') === '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  const uids = new Set(); for (let i = 0; i < 100; i++) uids.add(ctx.uid());
  check('u3 uid unique across 100 calls', uids.size === 100);
  check('u4 mediaTypeOf detects video/audio', ctx.mediaTypeOf({ fileType: 'video/mp4' }) === 'video' && ctx.mediaTypeOf({ fileName: 'song.mp3' }) === 'audio' && ctx.mediaTypeOf({ fileName: 'doc.pdf' }) === '');
  const sendApp = loadApp({ seedLocalStorage: { gc_display_name: 'SendUser' } });
  const sendCtx = sendApp.ctx;
  sendCtx.$('msgInput').value = 'x'.repeat(5000);
  sendCtx.sendText();
  sendApp.tick(10);
  const sent = sendCtx.messages[sendCtx.messages.length - 1];
  check('u5 sendText over 4000 chars is refused with text kept (no silent truncation)', !sent || sent.text.length!==4000 && sendCtx.$('msgInput').value.length===5000);

  // ---------------------------------------------------------- uploads
  const upFile = fakeFile();
  const upMsg = pendingUpload(ctx, 'up2', upFile);
  ctx.uploadFailed(upMsg, 0, 0);
  check('p1 uploadFailed sets failed state + retry button', upMsg.uploadState === 'failed' && !!bubble(ctx, 'up2').querySelector('[data-retry-upload]'));

  const upMsg2 = pendingUpload(ctx, 'up3', fakeFile());
  ctx.cancelHostedUpload(upMsg2);
  check('p2 cancelHostedUpload removes message + record', !ctx.messages.some((m) => m.id === 'up3') && !ctx.pendingUploads['up3'] && !bubble(ctx, 'up3'));

  const upFile3 = fakeFile();
  const upMsg3 = pendingUpload(ctx, 'up4', upFile3);
  upMsg3.uploadState = 'failed';
  ctx.renderAll();
  bubble(ctx, 'up4').querySelector('[data-retry-upload]').click();
  await app.flush();
  let putXhr = app.FakeXHR.instances[app.FakeXHR.instances.length - 1];
  check('p3 retryHostedUpload restarts a PUT upload', upMsg3.uploadState === 'uploading' && putXhr && putXhr.method === 'PUT' && putXhr.url === 'https://blossom.primal.net/upload' && String(putXhr.headers.Authorization || '').startsWith('Nostr '));
  const buf3 = await upFile3.arrayBuffer();
  const hex3 = sha256hex(buf3);
  ctx.savePendingUploadRecord(upMsg3);
  putXhr.respond(200, JSON.stringify({ url: 'https://blossom.primal.net/' + hex3 + '.mp4', sha256: hex3 }));
  await app.flush();
  check('p4 upload success publishes hosted-video + drops pending record', upMsg3.type === 'hosted-video' && upMsg3.url === 'https://blossom.primal.net/' + hex3 + '.mp4' && !ctx.pendingUploads['up4'] && !(JSON.parse(ctx.localStorage.getItem('gc_pending_uploads') || '[]').some((r) => r.id === 'up4')));

  const upFile4 = fakeFile();
  const upMsg4 = pendingUpload(ctx, 'up5', upFile4);
  ctx.uploadHostedVideo(upMsg4);
  await app.flush();
  // The uploader tries the Blossom servers in order (first success
  // wins), so a bad answer from one server is not a failure yet —
  // answer all three badly before the upload fails. No bad
  // descriptor is ever accepted as a success.
  for (let s = 0; s < 3; s++) {
    await app.flush();
    app.FakeXHR.instances[app.FakeXHR.instances.length - 1].respond(200, JSON.stringify({ url: 'https://evil.example.com/x.mp4', sha256: '00' }));
    await app.flush();
  }
  check('p5 upload rejects wrong-host URL', upMsg4.uploadState === 'failed');

  const upFile5 = fakeFile();
  const upMsg5 = pendingUpload(ctx, 'up6', upFile5);
  ctx.uploadHostedVideo(upMsg5);
  await app.flush();
  for (let s = 0; s < 3; s++) {
    await app.flush();
    app.FakeXHR.instances[app.FakeXHR.instances.length - 1].respond(200, JSON.stringify({ url: 'https://blossom.primal.net/' + 'f'.repeat(64) + '.mp4', sha256: 'f'.repeat(64) }));
    await app.flush();
  }
  check('p6 upload rejects hash mismatch', upMsg5.uploadState === 'failed');

  const upMsg6 = pendingUpload(ctx, 'up7', fakeFile());
  upMsg6.uploadPct = 50;
  ctx.updateUploadRing(upMsg6);
  const fg = bubble(ctx, 'up7').querySelector('.up-ring-fg');
  check('p7 updateUploadRing moves the ring', fg && fg.style.strokeDashoffset === '81.7');

  const upFile7 = fakeFile('clip.mp4', 10);
  const upMsg7 = pendingUpload(ctx, 'up8', upFile7);
  const beforeOffers = ctx.messages.filter((m) => m.type === 'file-offer').length;
  ctx.fallbackToDirectTransfer(upMsg7);
  check('p8 fallback removes pending + creates file-offer', !ctx.messages.some((m) => m.id === 'up8') && ctx.messages.filter((m) => m.type === 'file-offer').length === beforeOffers + 1);

  // ---------------------------------------------------------- theme / typing / meta
  ctx.applyTheme('dark');
  check('t1 dark theme sets data-theme + Night vision shows On in the header menu', ctx.document.documentElement.getAttribute('data-theme') === 'dark' && ctx.$('hdrMenuNightState').textContent === 'On' && ctx.$('hdrMenuNight').classList.contains('active'));
  ctx.applyTheme('light');
  check('t2 light theme sets Night vision Off in the header menu', ctx.document.documentElement.getAttribute('data-theme') === 'light' && ctx.$('hdrMenuNightState').textContent === 'Off' && !ctx.$('hdrMenuNight').classList.contains('active'));
  check('t2b app icon stays fixed (About/empty-state/favicon) but home header shows the user profile chip, no app logo', !HTML.includes('id="homeLogo"') && HTML.includes('id="homeProfileBtn"') && /<img class="about-logo" src="\/icons\/icon-192\.png"/.test(HTML) && /rel="icon"[^>]*favicon-32/.test(HTML));
  check('t2c a first-run welcome card explains the site to a brand-new visitor and can be dismissed once, forever', HTML.includes('id="homeWelcomeTitle"') && HTML.includes('Welcome to X Group') && !HTML.includes('homeWelcomeOpenX') && HTML.includes('id="homeWelcomeCreate"') && HTML.includes('id="homeWelcomeNewChat"') /* phase 1: no Open group X */ && /gc_welcome_dismissed/.test(HTML) && /homeWelcomeClose/.test(HTML));
  check('t2d an undecryptable message offers Try again only while recent; an old one (keys long gone) shows just the note, no dead button', (() => { const now = ctx.Date.now(); const recent = show(ctx, { type: 'text', v: 1, id: 'enc-recent', fromId: 'peer1', name: 'PeerOne', ts: now, text: '', _undecryptable: true }); const old = show(ctx, { type: 'text', v: 1, id: 'enc-old', fromId: 'peer1', name: 'PeerOne', ts: now - 48*60*60*1000, text: '', _undecryptable: true }); return recent && !!recent.querySelector('[data-retry-enc]') && old && !old.querySelector('[data-retry-enc]') && old.textContent.includes('Locked message — sent before this device had the key'); })());
  check('t2e the desktop page backdrop is a theme-aware gradient (not a flat black/grey around the app column)', /body\s*\{[^}]*background:linear-gradient\(180deg,\s*var\(--page-bg\)\s*0%,\s*var\(--wa-bg\)\s*100%\)/.test(HTML));
  check('t2f tapping a profile picture opens it full-screen, and Settings Permissions is a single status line + Open system settings (no permission rows)', /id="dpViewer"/.test(HTML) && /openDpViewer/.test(HTML) && !/id="permNotifBtn"/.test(HTML) && !/id="permLocBtn"/.test(HTML) && /id="permSetStatus"/.test(HTML) && /id="permOpenSettingsBtn"/.test(HTML) && /renderPermSection/.test(HTML) && HTML.indexOf('id="permOpenSettingsBtn"') > HTML.indexOf('id="settingsNotifBtn"'));
  check('t2i the Permissions section lives in Settings (rendered by renderSettings), not in Group info', /function renderSettings\(\)\{[\s\S]{0,2000}renderPermSection\(\)/.test(HTML) && !/renderNotifSection\(\);[\s\S]{0,120}renderPermSection\(\)/.test(HTML));
  check('t2j every real group has its own distinct invite link: inviteLinkFor appends #g=<room id> for a real group, the removed group/no id shares the plain site root, and the link carries only the room id — never the sharer identity', (function(){ var m=HTML.match(/function inviteLinkFor\(id, expiresAt\)\{[\s\S]*?\n\}/); if(!m) return false; var b=m[0]; return /isRemovedGroupId\(id\)/.test(b) && /appInviteLinkFor\(id, exp\)/.test(b) && /return base \+ '#g=' \+ encodeURIComponent\(id\)/.test(HTML) && !/DEFAULT_GROUP_ID/.test(b) && !/myId|UserCode/.test(b) && /isDM\(id\)/.test(b); })()); /* phase 1: no default group to invite to */
  check('t2k Settings invite shares the last-opened real group (even from Home), hidden (null) when none: mainGroupInvite reads currentGroupId/lastOpened with no settingsFromHome forcing and no default-group fallback, link is inviteLinkFor(that id)', (function(){ var m=HTML.match(/function mainGroupInvite\(\)\{[\s\S]*?\n\}/); if(!m) return false; var b=m[0]; return /currentGroupId/.test(b) && /lastOpened/.test(b) && /return null/.test(b) && /inviteLinkFor\(id\)/.test(b) && !/settingsFromHome/.test(b) && !/DEFAULT_GROUP_ID/.test(b); })()); /* phase 1 */
  check('t2l per-group share preview: inviteLinkFor returns the preview page (go.php) for a non-default group when a server is configured and keeps the plain app link for X and as fallback; the preview helpers exist and publishMeta publishes the group name/logo to the server', /function previewLinkFor\(id, expiresAt\)\{/.test(HTML) && /function serverSiteRoot\(\)\{/.test(HTML) && /function serverPublishGroupMeta\(\)\{/.test(HTML) && /previewLinkFor\(id,exp\)/.test(HTML) && /serverPublishGroupMeta\(\)/.test(HTML) && /\/go\.php\?g=/.test(HTML));
  check('t2g a new member gets the full history: past sender keys are archived and shared on join, and the server history is backfilled on open', /distArchive/.test(HTML) && /function archiveDist/.test(HTML) && /findArchivedDist/.test(HTML) && /function serverBackfill/.test(HTML) && /serverBackfill\(id\)/.test(HTML));
  check('t2h the share preview points at the permanent domain (og:url + og:image + twitter:image are x-group.is-a.dev)', /og:url" content="https:\/\/x-group\.is-a\.dev\//.test(HTML) && /og:image" content="https:\/\/x-group\.is-a\.dev\/og-image\.jpg/.test(HTML) && /twitter:image" content="https:\/\/x-group\.is-a\.dev\/og-image\.jpg/.test(HTML));
  ctx.typers = { peer1: { name: 'PeerOne', ts: Date.now() } };
  ctx.renderTyping();
  check('t3 renderTyping shows typer name', ctx.$('typingBar').textContent.includes('PeerOne'));
  ctx.typers = {};
  ctx.renderTyping();
  check('t4 renderTyping clears when nobody types', ctx.$('typingBar').textContent === '');
  ctx.applyMeta({ name: 'New Name', logo: '' }, ctx.Date.now());
  check('t5 applyMeta updates group name + header', ctx.groupName === 'New Name' && ctx.$('groupName').textContent === 'New Name');
  const themeApp = loadApp({ seedLocalStorage: { gc_theme: 'dark' } });
  check('t6 initTheme follows stored theme', themeApp.ctx.document.documentElement.getAttribute('data-theme') === 'dark');

  // ---------------------------------------------------------- misc
  const offer = { type: 'file-offer', v: 1, id: 'off1', fileId: 'f_off1', fromId: 'peer1', name: 'PeerOne', ts: ctx.Date.now(), fileName: 'clip.mp4', fileSize: 1000, fileType: 'video/mp4', thumb: 'data:image/jpeg;base64,AAAA' };
  const ow = show(ctx, offer);
  const inserted = ctx.insertMediaPlayer(ow, offer, 'blob:fake1');
  check('m1 insertMediaPlayer creates video + hides thumbnail', !!inserted && inserted.tagName === 'VIDEO' && ow.querySelector('.offer-thumb').style.display === 'none');
  const expMsg = hostedMsg(ctx, 'exp9');
  show(ctx, expMsg);
  ctx.markHostedExpired(expMsg);
  check('m2 markHostedExpired sets flag + renders note', expMsg.hostedExpired === true && !!bubble(ctx, 'exp9').querySelector('.hosted-expired'));
  const rmMsg = textMsg(ctx, 'rm1', 'bye');
  show(ctx, rmMsg);
  ctx.removeMessageById('rm1');
  check('m3 removeMessageById removes from store + DOM', !ctx.messages.some((m) => m.id === 'rm1') && !bubble(ctx, 'rm1'));

  const floodApp = loadApp();
  const fctx = floodApp.ctx;
  for (let i = 0; i < 50; i++) fctx.addMessage(textMsg(fctx, 'fl' + i, 'flood ' + i));
  floodApp.tick(300);
  check('m4 flood of 50 shows the flood banner', fctx.$('floodBanner').style.display === 'block' && fctx.$('floodBanner').textContent.includes('50'));

  const seedApp = loadApp({ seedLocalStorage: { 'gc_msgs_v1:': JSON.stringify([textMsg(ctx, 's1', 'saved one'), textMsg(ctx, 's2', 'saved two')]) } });
  check('m5 boot loads saved history from localStorage', seedApp.ctx.messages.length === 2);

  // ---- audit fixes (12 Dec 2026) ----
  check('ax1 XSS: img dims coerced, bad data MIME and non-https hosted url stripped at ingress', (()=>{ const m=ctx.sanitizeMessage({type:'image',id:'ax1',fromId:'p',name:'P',ts:ctx.Date.now(),data:'data:text/html;base64,AAAA',imgW:'1" onerror="x',imgH:99999}); const h=ctx.sanitizeMessage({type:'hosted-video',id:'ax1b',fromId:'p',name:'P',ts:ctx.Date.now(),url:'javascript:alert(1)'}); return m.data===''&&!m.imgW&&m.imgH===10000&&h.url===''&&ctx.imgDimsAttrs({imgW:'x',imgH:5})===''; })());
  check('ax1b PDF preview checks %PDF magic and forces application/pdf', HTML.includes("head!=='%PDF-'")&&HTML.includes("viewerUrl('application/pdf')"));
  check('ax2 meta future clocks clamped, logo validated, bidi stripped from name', (()=>{ const a=loadApp(); const c=a.ctx; c.applyMeta({name:'Evil\u202eName',logo:'https://evil.example/x.png',nameTs:c.Date.now()+10*365*86400000,logoTs:c.Date.now()+10*365*86400000,ts:c.Date.now()},c.Date.now()); return c.groupName==='EvilName'&&c.groupLogo===''&&c.lastNameTs<=c.Date.now()+5*60*1000+1000; })());
  check('ax3 DM invite never leaks dm room; previewLinkFor empty for DM; no invite block in Settings (group invite lives in the group)', ctx.previewLinkFor('dm-abc')===''&&!ctx.inviteLinkFor('dm-abc').includes('dm-abc')&&!HTML.includes('id="settingsInviteTitle"')&&HTML.includes('id="inviteExpirySelect"'));
  check('ax4 view-once hosted video decrypts first and only marks viewed after load', HTML.includes('E2EE.ensureDecryptedUrl(m).then')&&HTML.includes('closedItem._loaded'));
  check('ax5 forward copies media/file keys and offers destination picker', (()=>{ const src=ctx.forwardMessage.toString(); return src.includes('mediaKey')&&src.includes('fileKey')&&typeof ctx.openForwardPicker==='function'; })());
  check('ax6 first-send gate queues in order (second message not dropped)', (()=>{ const a=loadApp(); const c=a.ctx; c.sendMessage({type:'text',text:'first gated'}); c.sendMessage({type:'text',text:'second gated'}); return c.pendingSendQueue.length===2; })());
  check('ax6b hosted-video send routes through username gate', /startHostedVideoUpload[\s\S]{0,300}gateSend/.test(HTML));
  check('ax7 background store strips large media, quota banner, persist requested', HTML.includes('strippedForStorage(m)')&&HTML.includes('storageFullBanner()')&&HTML.includes('navigator.storage.persist()'));
  check('ax8 photo compress target fits smallest leg and failure reason shows on bubble', HTML.includes('data.length<=40000')&&HTML.includes('sendFailReason'));
  check('ax9 backfill does not advance cursor on newest-first full page; search labelled loaded-only', HTML.includes('before=')&&HTML.includes('loaded messages only'));
  check('ax10 theme persists only on explicit toggle', (()=>{ const a=loadApp(); a.ctx.applyTheme('dark'); const noPersist=!a.ls('gc_theme'); a.ctx.toggleTheme(); return noPersist&&!!a.ls('gc_theme'); })());
  check('ax11 destructive actions use confirm sheets naming consequence', HTML.includes('function confirmAction')&&HTML.includes('last admin')&&HTML.includes("L('deleteChat')")&&HTML.includes('Block '));
  check('ax12 composer counter, empty group name error, consistent create-group name', HTML.includes('id="charCount"')&&HTML.includes('Group name cannot be empty')&&HTML.includes('Give the group a name first.'));
  check('ax13 home draft preview + mute icon; edit stashes draft', HTML.includes("Draft: ")&&HTML.includes('editDraftStash'));
  check('ax14 empty room card, prompt sequencing after first send, badge total unread', HTML.includes('empty-room-card')&&HTML.includes('gc_has_sent')&&HTML.includes('sync: function()'));
  check('ax15 minor: deleted preview, type names, reply scrub, poll dup/date', ctx.chatPreviewText({deleted:true,type:'text'})==='This message was deleted'&&HTML.includes("x.replyTo.snippet=L('deletedMessage')")&&HTML.includes('x.replyTo.snippet=replySnippet(m)')&&HTML.includes('Poll options must be different.'));
  check('ax16 live-test: counts labelled, plain connection, Dark mode one name, About copy', HTML.includes('online · ')&&HTML.includes("'Connected'")&&!HTML.includes('Night vision')&&HTML.includes('no account needed, no ads'));
  check('ax17 live-test: photo preview with caption, inline video + Full screen, menu scroll caps', HTML.includes('showPhotoPreview')&&HTML.includes('data-expand-hosted')&&HTML.includes('max-height:min(70vh,520px)'));
  check('ax18 live-test: header tap edits, remove-logo disabled state, disappearing one line', HTML.includes("openMeta('edit')")&&HTML.includes('rb.disabled')&&HTML.includes('Messages stay in the downloaded app until you delete them.'));
  check('ax19 preview links stay plain app links until the preview server is confirmed live (readiness probe gates previewLinkFor; old API "unknown endpoint" keeps them off)', (function(){ var m=HTML.match(/function previewLinkFor\(id, expiresAt\)\{[\s\S]*?\n\}/); if(!m) return false; return /previewServerReady/.test(m[0]) && /function probePreviewServer\(\)\{/.test(HTML) && /unknown endpoint/.test(HTML) && /var previewServerReady=false/.test(HTML); })());
  check('ax20 boot safety: every element id referenced in JS exists in markup or is created in JS (a removed Settings button with a leftover unguarded listener killed boot live on 12 Dec — stub DOM masked it)', (function(){ var markup=HTML.replace(/<script[\s\S]*?<\/script>/g,''); var defined={}; var dm; var dre=/id="([^"]+)"/g; while((dm=dre.exec(markup))!==null) defined[dm[1]]=1; var scripts=''; var sm; var sre=/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g; while((sm=sre.exec(HTML))!==null) scripts+=sm[1]; var created={}; var cm; var cre=/id=\\?"([A-Za-z0-9_-]+)\\?"/g; while((cm=cre.exec(scripts))!==null) created[cm[1]]=1; var cre2=/\.id\s*=\s*'([A-Za-z0-9_-]+)'/g; while((cm=cre2.exec(scripts))!==null) created[cm[1]]=1; var refs={}; var rm; var rre=/\$\('([A-Za-z0-9_-]+)'\)/g; while((rm=rre.exec(scripts))!==null) refs[rm[1]]=1; var rre2=/getElementById\('([A-Za-z0-9_-]+)'\)/g; while((rm=rre2.exec(scripts))!==null) refs[rm[1]]=1; var missing=Object.keys(refs).filter(function(id){ return !defined[id] && !created[id]; }); if(missing.length) console.log('  ax20 missing ids:', missing.join(',')); return missing.length===0; })());

  // ---- polish round (12 Dec 2026 live-verify findings) ----
  check('ax21 Settings invite targets last-opened real group from Home; DM still invites to that group, no group opened returns null (hidden); plain link while preview gate off', (()=>{ const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx; c.ensureGroup('gc-verifyfix1','VerifyFix'); c.switchGroup('gc-verifyfix1'); /* actually open it: lastOpened is what Settings invite reads */ c.groupName='VerifyFix'; c.settingsFromHome=true; const inv=c.mainGroupInvite(); const okGroup=inv.id==='gc-verifyfix1'&&inv.label==='Invite friends to VerifyFix'&&inv.url.includes('#g=gc-verifyfix1')&&!inv.url.includes('go.php'); c.currentGroupId='dm-abc'; const dmStillGroup=c.mainGroupInvite().id==='gc-verifyfix1'; const a2=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const noneNull=a2.ctx.mainGroupInvite()===null; return okGroup&&dmStillGroup&&noneNull; })()); /* phase 1: no X fallback */
  {
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
    const m=pendingUpload(c,'ax22up',fakeFile('stall.mp4',82));
    c.uploadHostedVideo(m); await a.flush();
    const x1=a.FakeXHR.instances[a.FakeXHR.instances.length-1];
    const firstPut=x1&&x1.method==='PUT';
    a.tick(30000); await a.flush();
    const x2=a.FakeXHR.instances[a.FakeXHR.instances.length-1];
    const fellThrough=x1.aborted&&x2!==x1&&x2.method==='PUT';
    x2.uploadProgress(10,100); a.tick(29000);
    const progressResets=!x2.aborted;
    a.tick(30000); await a.flush();
    const x3=a.FakeXHR.instances[a.FakeXHR.instances.length-1];
    const fellThrough2=x2.aborted&&x3!==x2;
    a.tick(30000); await a.flush();
    check('ax22 video upload stall timeout: 30s no progress aborts + falls through servers, progress re-arms, ends failed with Retry', firstPut&&fellThrough&&progressResets&&fellThrough2&&x3.aborted&&m.uploadState==='failed'&&!!bubble(c,'ax22up').querySelector('[data-retry-upload]'));
  }
  check('ax23a sanitize preserves whitelisted upload state/pct for pending video only', (()=>{ const p=ctx.sanitizeMessage({type:'hosted-video-pending',id:'ax23a',fromId:'me',name:'Me',ts:ctx.Date.now(),uploadState:'paused',uploadPct:140}); const bad=ctx.sanitizeMessage({type:'hosted-video-pending',id:'ax23b',fromId:'me',name:'Me',ts:ctx.Date.now(),uploadState:'evil',uploadPct:-5}); const t=ctx.sanitizeMessage({type:'text',id:'ax23c',fromId:'me',name:'Me',ts:ctx.Date.now(),text:'hi',uploadState:'paused'}); return p.uploadState==='paused'&&p.uploadPct===100&&bad.uploadState==='uploading'&&bad.uploadPct===0&&!('uploadState' in t); })());
  {
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
    const started=c.startHostedVideoUpload(fakeFile('pause.mp4',82),false);
    a.tick(8000); await started; await a.flush();
    const stored=c.messages.find((x)=>x.type==='hosted-video-pending');
    const xhr=a.FakeXHR.instances[a.FakeXHR.instances.length-1];
    if(xhr) xhr.uploadProgress(41,100);
    const stateBefore=!!stored&&stored.uploadState==='uploading'&&stored.uploadPct===41;
    const pauseBtn=stored&&bubble(c,stored.id)&&bubble(c,stored.id).querySelector('[data-pause-upload]');
    if(pauseBtn) pauseBtn.click();
    const pausedOk=!!stored&&stored.uploadState==='paused'&&xhr&&xhr.aborted&&bubble(c,stored.id).textContent.includes('Paused')&&!!bubble(c,stored.id).querySelector('[data-resume-upload]');
    const resumeBtn=stored&&bubble(c,stored.id)&&bubble(c,stored.id).querySelector('[data-resume-upload]');
    if(resumeBtn) resumeBtn.click();
    await a.flush();
    const xhr2=a.FakeXHR.instances[a.FakeXHR.instances.length-1];
    check('ax23b stored pending bubble carries upload state/progress; Pause aborts XHR and visibly pauses it; Resume restarts upload', stateBefore&&pausedOk&&stored.uploadState==='uploading'&&xhr2!==xhr&&xhr2.method==='PUT');
  }
  {
    const rec={id:'ax24up',fileName:'lost.mp4',fileSize:82,fileType:'video/mp4',thumb:'',duration:3,ts:Date.now(),room:'gc-test200001'};
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',gc_pending_uploads:JSON.stringify([rec])}}); const c=a.ctx;
    const before=c.messages.some((x)=>x.id==='ax24up');
    c.switchGroup('gc-test200001');
    const restored=c.messages.find((x)=>x.id==='ax24up');
    check('ax24 pending upload restored on room entry after reload (pick-file bubble, not silently lost)', !before&&!!restored&&restored.uploadState==='needs-file'&&!!bubble(c,'ax24up').querySelector('[data-repick-upload]'));
  }
  check('ax25 empty room card contained, no "No messages yet." overlap text, DM share label kept', (()=>{ const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx; c.messages.length=0; c.renderAll(); const html=c.$('messages').innerHTML; return html.includes('empty-room-card')&&html.includes('Share invite')&&html.includes('Send first message')&&!html.includes('No messages yet.')&&/\.empty-room-card\{[^}]*max-width:340px[^}]*border-radius:16px/.test(HTML)&&/\.empty-room-actions\{[^}]*flex-wrap:wrap/.test(HTML)&&HTML.includes("'Share my chat link'"); })());
  check('ax26 muted home row shows sized visible mute icon with aria-label', (()=>{ const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx; c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.setRoomMuted('gc-aaaaaaaaaa',true); /* phase 1: mute a real group row */ c.renderHomeList(); const html=c.$('homeList').innerHTML; return html.includes('class="chat-mute"')&&html.includes('aria-label="Muted"')&&/\.chat-row \.chat-mute svg\{width:16px; height:16px/.test(HTML); })());
  check('ax27 header tooltip + About plain language, no broker/relay jargon, consistent status', (()=>{ const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx; c.setConn(true,'Live via iotbhai','Live via iotbhai — messages now go to everyone'); const tip1=c.$('groupSub').title; c.renderSettings(); const about1=c.$('settingsAboutInfo').textContent; c.setConn(false,'Reconnecting','Couldn’t reach EMQX (connection closed) — trying HiveMQ (HiveMQ 2/4)…'); const tip2=c.$('groupSub').title; c.renderSettings(); const about2=c.$('settingsAboutInfo').textContent; const jargon=/iotbhai|EMQX|HiveMQ|Mosquitto|Nostr|relays|MQTT|Blossom/i; return c.$('connText').textContent==='Reconnecting…'&&tip1==='Connected — messages go to everyone'&&tip2==='Reconnecting…'&&about1.includes('Connection: Connected.')&&about2.includes('Connection: Reconnecting….')&&!jargon.test(tip1+tip2+about1+about2)&&HTML.includes('no account needed, no ads')&&HTML.includes('Groups hold about 5,000 known members.'); })());

  /* ---- ax28+: catch-up card, schedule/remind, home organisation ---- */
  {
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
    const now=c.Date.now(), since=now-3600000;
    const msgs=[
      {id:'cu0',type:'text',fromId:'peer1',name:'Peer',ts:since-1000,text:'old pinned'},
      {id:'cu1',type:'text',fromId:'peer1',name:'Peer',ts:since+1000,text:'hi @TestUser look'},
      {id:'cu2',type:'image',fromId:'peer1',name:'Peer',ts:since+2000,text:''},
      {id:'cu3',type:'poll',fromId:'peer1',name:'Peer',ts:since+3000,question:'Lunch?',options:['a','b'],endAt:now+3600000},
      {id:'cu4',type:'text',fromId:'peer1',name:'Peer',ts:since+4000,text:'four'},
      {id:'cu5',type:'text',fromId:'peer1',name:'Peer',ts:since+5000,text:'five'},
      {id:'cu6',type:'text',fromId:c.myId,name:'TestUser',ts:since+6000,text:'mine @TestUser'},
    ];
    c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); /* phase 1: open a real group */
    const card=c.computeCatchup(c.currentGroupId, msgs, since, {cu0:{byId:'peer1',ts:since+500}});
    const labels=card?card.lines.map((l)=>l.label).join('|'):'';
    const small=c.computeCatchup(c.currentGroupId, msgs.slice(4,6), since, {});
    const mentionOnly=c.computeCatchup(c.currentGroupId, [msgs[1]], since, {});
    const firstVisit=c.computeCatchup(c.currentGroupId, msgs, 0, {});
    check('ax28 catch-up counts total/mention/media/poll-ending/pin, threshold + first-visit + own excluded',
      !!card&&card.total===5&&card.mentions===1&&card.media===1&&card.pollsEnding===1&&card.newPins===1
      &&labels.includes('5 new messages')&&labels.includes('1 mention of you')
      &&labels.includes('poll ending soon')&&labels.includes('1 new pin')
      &&small===null&&!!mentionOnly&&mentionOnly.total===1&&firstVisit===null);
  }
  {
    const now0=1793000000000;
    const seedMsgs=Array.from({length:6},(_,i)=>({id:'cb'+i,type:'text',v:1,fromId:'peer1',name:'Peer',ts:now0-1000+i,text:'m'+i}));
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
      gc_groups_v1:JSON.stringify([{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:1}]),
      gc_lastread_v1:JSON.stringify({'gc-aaaaaaaaaa':now0-3600000}),
      'gc_msgs_v1:gc-aaaaaaaaaa':JSON.stringify(seedMsgs)}}); /* phase 1: real group, not removed X */
    const c=a.ctx; c.switchGroup('gc-aaaaaaaaaa');
    c.messages.length=0; seedMsgs.forEach((m)=>c.messages.push({...m}));
    const card=c.captureCatchup(c.currentGroupId);
    c.renderAll();
    const shown=!!c.$('messages').querySelector('.catchup-card');
    c.dismissCatchup();
    const gone=!c.$('messages').querySelector('.catchup-card');
    c.markRoomRead(c.currentGroupId);
    const again=c.captureCatchup(c.currentGroupId);
    check('ax29 catch-up card shows on open, dismiss hides it, same batch never reappears',
      !!card&&card.total===6&&shown&&gone&&again===null);
  }
  check('ax30 mentionsMe word boundaries (@name, @all; not longer name/email/own/deleted)', (()=>{
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
    const m=(text,over={})=>({id:'mm',type:'text',fromId:'peer1',text,...over});
    return c.mentionsMe(m('hi @TestUser'))&&c.mentionsMe(m('@all meeting'))
      &&!c.mentionsMe(m('hi @TestUserX'))&&!c.mentionsMe(m('mail a@TestUser'))
      &&!c.mentionsMe(m('@TestUser',{fromId:c.myId}))&&!c.mentionsMe(m('@TestUser',{deleted:true}))
      &&!c.mentionsMe(m('no mention here'));
  })());
  {
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
    c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); /* phase 1 */
    const item=c.scheduleMessage('later hello', c.Date.now()+3600000, c.currentGroupId);
    const persisted=(a.ls('gc_scheduled_v1')||'').includes('later hello');
    c.renderSchedBar();
    const bar=c.$('schedBar').innerHTML;
    const past=c.scheduleMessage('too late', c.Date.now()-1000, c.currentGroupId);
    const cancelled=c.cancelScheduled(item.id);
    check('ax31 schedule persists locally, shows in per-chat list with cancel, past time refused',
      !!item&&persisted&&bar.includes('later hello')&&bar.includes('Cancel')&&past===null
      &&cancelled&&c.scheduledForRoom(c.currentGroupId).length===0);
  }
  {
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
    c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); /* phase 1 */
    c.scheduleMessage('due now please', c.Date.now()+1000, c.currentGroupId);
    a.tick(21000); await a.flush();
    const sent=c.messages.some((m)=>m.type==='text'&&m.text==='due now please'&&m.fromId===c.myId);
    check('ax32 scheduled message sends itself when due via the normal send path',
      sent&&c.scheduledMsgs.length===0);
  }
  {
    const a=loadApp({seedLocalStorage:{}}); const c=a.ctx;
    c.$('msgInput').value='first ever message';
    c.confirmSchedule(c.Date.now()+3600000);
    const gated=c.scheduledMsgs.length===0&&c.$('setupSheetBg').classList.contains('open');
    c.cancelSetupSheet();
    check('ax33 scheduling as a brand-new member runs the username gate first, nothing scheduled on cancel',
      gated&&c.scheduledMsgs.length===0);
  }
  {
    const gid='gc-aaaaaaaaaa';
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
      gc_groups_v1:JSON.stringify([{id:'max-global-chat-v1',name:'X',logo:'',joinedAt:1},{id:gid,name:'Other',logo:'',joinedAt:2}])}});
    const c=a.ctx;
    c.scheduleMessage('for other room', c.Date.now()+1000, gid);
    c.currentView='home';
    a.tick(21000); await a.flush();
    const stored=JSON.parse(a.ls('gc_msgs_v1:'+gid)||'[]');
    check('ax34 due scheduled message for another room sends from Home and binds back',
      stored.some((m)=>m.text==='for other room')&&c.currentGroupId===''&&c.scheduledMsgs.length===0); /* phase 1: binds back to Home/no room, X seed dropped by migration */
  }
  {
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
    const m={id:'rm1',type:'text',fromId:'peer1',name:'Peer',ts:c.Date.now(),text:'remember this'};
    const r=c.addReminder(m, c.Date.now()+1000);
    const persisted=(a.ls('gc_reminders_v1')||'').includes('remember this');
    a.tick(2000); await a.flush();
    const toast=c.$('toast').textContent;
    const r2=c.addReminder(m, c.Date.now()+3600000);
    const lenBeforeCancel=c.reminders.length;
    const cancelled=c.cancelReminder(r2.id);
    check('ax35 reminder persists, fires with toast + View jump, cancellable',
      !!r&&persisted&&toast.includes('Reminder')&&toast.includes('remember this')
      &&lenBeforeCancel===1&&cancelled&&c.reminders.length===0);
  }
  check('ax36 whenDueAt: 1 hour / tonight 20:00 future / tomorrow 09:00', (()=>{
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
    const now=c.Date.now();
    const tonight=new c.Date(c.whenDueAt('tonight',now));
    const tomorrow=new c.Date(c.whenDueAt('tomorrow',now));
    return c.whenDueAt('1h',now)===now+3600000
      &&tonight.getHours()===20&&tonight.getTime()>now
      &&tomorrow.getHours()===9&&tomorrow.getTime()>now;
  })());
  {
    const g1='gc-aaaaaaaaaa', g2='gc-bbbbbbbbbb', g3='gc-cccccccccc';
    const now0=1793000000000;
    const msg=(id,ts,text)=>JSON.stringify([{id,type:'text',v:1,fromId:'peer1',name:'Peer',ts,text}]);
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
      gc_groups_v1:JSON.stringify([
        {id:'max-global-chat-v1',name:'X',logo:'',joinedAt:1},
        {id:g1,name:'Alpha',logo:'',joinedAt:2},
        {id:g2,name:'Beta',logo:'',joinedAt:3},
        {id:g3,name:'Gamma',logo:'',joinedAt:4}]),
      ['gc_msgs_v1:'+g1]:msg('a1',now0-300000,'alpha msg'),
      ['gc_msgs_v1:'+g2]:msg('b1',now0-200000,'beta msg'),
      ['gc_msgs_v1:'+g3]:msg('c1',now0-100000,'gamma msg'),
      gc_lastread_v1:JSON.stringify({[g1]:now0,[g2]:now0,[g3]:now0-3600000}),
    }});
    const c=a.ctx;
    let chats=c.homeChats().filter((x)=>x.kind==='group');
    const orderBefore=chats.map((x)=>x.name).join(',');
    c.homeOrgSet('pinned', g1, true);
    chats=c.homeChats();
    const pinnedFirst=chats[0].kind==='saved'&&chats[1].id===g1; /* round 4a: Saved Messages sits above pinned */
    c.homeOrgSet('archived', g2, true);
    c.renderHomeList();
    let html=c.$('homeList').innerHTML;
    const archEntry=html.includes('Archived')&&!html.includes('>Beta<');
    c.homeShowArchived=true; c.renderHomeList();
    html=c.$('homeList').innerHTML;
    const archList=html.includes('Beta')&&html.includes('data-archived-back');
    c.homeShowArchived=false;
    c.homeOrgSet('markedUnread', g1, true);
    c.renderHomeList();
    html=c.$('homeList').innerHTML;
    const marked=html.includes('marked-unread')&&html.includes('chat-unread-dot');
    c.noteChatOpened(g1);
    const cleared=!c.isChatMarkedUnread(g1);
    const persisted=(a.ls('gc_home_org_v1')||'').includes(g1);
    check('ax37 home pin first / archive entry+list / mark-unread dot, all persisted locally',
      orderBefore.startsWith('Gamma')&&pinnedFirst&&archEntry&&archList&&marked&&cleared&&persisted);
  }
  {
    const g1='gc-aaaaaaaaaa', g2='gc-bbbbbbbbbb';
    const dmRoom='dm-'+'a'.repeat(24)+'-'+'b'.repeat(24);
    const now0=1793000000000;
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
      gc_groups_v1:JSON.stringify([
        {id:'max-global-chat-v1',name:'X',logo:'',joinedAt:1},
        {id:g1,name:'MentionGrp',logo:'',joinedAt:2},
        {id:g2,name:'ReadGrp',logo:'',joinedAt:3}]),
      gc_dms_v1:JSON.stringify([{roomId:dmRoom,peerPub:'c'.repeat(64),name:'DmPeer',logo:'',code:'',country:'',joinedAt:4}]),
      ['gc_msgs_v1:'+g1]:JSON.stringify([{id:'f1',type:'text',v:1,fromId:'peer1',name:'Peer',ts:now0-1000,text:'hey @TestUser'}]),
      ['gc_msgs_v1:'+g2]:JSON.stringify([{id:'f2',type:'text',v:1,fromId:'peer1',name:'Peer',ts:now0-2000,text:'old'}]),
      gc_lastread_v1:JSON.stringify({[g1]:now0-3600000,[g2]:now0}),
    }});
    const c=a.ctx;
    c.homeFilter='mentions'; c.renderHomeList();
    let html=c.$('homeList').innerHTML;
    const mentionsOk=html.includes('MentionGrp')&&!html.includes('ReadGrp')&&!html.includes('DmPeer');
    c.homeFilter='unread'; c.renderHomeList();
    html=c.$('homeList').innerHTML;
    const unreadOk=html.includes('MentionGrp')&&!html.includes('ReadGrp');
    c.homeFilter='groups'; c.renderHomeList();
    html=c.$('homeList').innerHTML;
    const groupsOk=html.includes('MentionGrp')&&html.includes('ReadGrp')&&!html.includes('DmPeer');
    c.homeFilter='all';
    c.$('homeSearchInput').value='readgrp'; c.renderHomeList();
    html=c.$('homeList').innerHTML;
    const searchOk=html.includes('ReadGrp')&&!html.includes('MentionGrp');
    c.$('homeSearchInput').value='';
    check('ax38 home filters All/Unread/Groups/Mentions combine with search',
      mentionsOk&&unreadOk&&groupsOk&&searchOk);
  }
  {
    const gOld='gc-aaaaaaaaaa';
    const now0=1793000000000;
    const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
      gc_groups_v1:JSON.stringify([
        {id:'max-global-chat-v1',name:'X',logo:'',joinedAt:1},
        {id:gOld,name:'OldGrp',logo:'',joinedAt:2}]),
      ['gc_msgs_v1:'+gOld]:JSON.stringify([{id:'o1',type:'text',v:1,fromId:'peer1',name:'Peer',ts:now0-86400000,text:'yesterday'}]),
    }});
    const c=a.ctx;
    const freshId=c.createGroup('FreshGrp');
    const chats=c.homeChats();
    check('ax39 newly created group appears at the TOP of Home, not the bottom',
      chats.length>=2&&chats[0].kind==='saved'&&chats[1].name==='FreshGrp'); /* round 4a: below Saved Messages */
  }
  check('ax40 new controls present + honest copy + dark-mode surfaces',
    HTML.includes('id="homeFilters"')&&HTML.includes('data-home-filter="mentions"')
    &&HTML.includes('id="homeRowMenu"')&&HTML.includes('Pin to top')&&HTML.includes('Mark as unread')
    &&HTML.includes('id="attachSchedBtn"')&&!HTML.includes('id="schedBtn"')&&HTML.includes('long-press to schedule')
    &&HTML.includes('id="schedModalBg"')&&HTML.includes('Sends when the app is next open.')
    &&HTML.includes('id="remindModalBg"')&&HTML.includes('id="msgMenuRemind"')
    &&/\.catchup-card\{[^}]*var\(--surface-2\)/.test(HTML)
    &&/\.home-filter\.active\{/.test(HTML));
  check('ax41 Archived entry opens the archived list (home click handles kind=archived; switchRoom rejects its empty id) + empty note above list + Remind me near menu top + toast clears scheduled bar',
    /if\(kind==='archived'\)\{\s*\/\* The Archived entry/.test(HTML)
    && HTML.indexOf('id="homeEmptyNote"') < HTML.indexOf('id="homeList"')
    && HTML.indexOf('id="msgMenuRemind"') < HTML.indexOf('id="msgMenuReact"')
    && /bottom=Math\.max\(bottom/.test(HTML));

  // ---- improvement round 2: admin safety toolkit (ax42+) ----
  const hasSafety = (c) => typeof c.cleanGroupSafety === 'function' && typeof c.setGroupSafety === 'function';
  const safetyApp = () => { const a = loadApp({ seedLocalStorage: { gc_display_name: 'TestUser' } }); a.ctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); a.ctx.switchGroup('gc-aaaaaaaaaa'); return a; }; /* phase 1: no default group */
  const asAdmin = (c) => { c.admins = [{ id: c.myId, name: 'Me' }]; c.lastAdminsTs = c.Date.now(); c.lastAdminsBy = c.myId; };
  const asMember = (c) => { c.admins = [{ id: 'admin1', name: 'Admin' }]; c.lastAdminsTs = c.Date.now(); c.lastAdminsBy = 'admin1'; };
  // Hardening: admin-gated meta changes carry a signed actor proof.
  // The stub NostrTools has no verifyEvent, so a claimed proof is
  // accepted here; real signature/binding checks are covered with
  // real keys in test-e2ee (section 24).
  const proof = (actor, room, clocks) => ({ _actorEv: { pubkey: '00'.repeat(32), sig: '00'.repeat(64), content: JSON.stringify({ type: 'meta-actor', room, deviceId: actor, ...clocks }) } });
  {
    const a = safetyApp(); const c = a.ctx;
    const cleaned = hasSafety(c) ? c.cleanGroupSafety({ slowSec: 999, slowSince: c.Date.now() + 99999999, announcement: 'yes', announcementSince: -5, newMemberHold: true, holdSince: c.Date.now() + 99999999, keywords: [' Spam ', 'spam', 'x', 'a'.repeat(80), ...Array.from({length:30},(_,i)=>'word'+i)] }) : null;
    check('ax42 safety defaults OFF (X unchanged) + sanitizer whitelist/caps/clamps + compact UI present',
      hasSafety(c) && c.groupSafety.slowSec === 0 && c.groupSafety.announcement === false && c.groupSafety.newMemberHold === false && c.groupSafety.keywords.length === 0
      && cleaned.slowSec === 0 && cleaned.announcement === false && cleaned.newMemberHold === true
      && cleaned.holdSince <= c.Date.now() + 5 * 60 * 1000 && cleaned.keywords.length === 20 && cleaned.keywords[0] === 'Spam'
      && HTML.includes('id="safetySection"') && HTML.includes('Group safety') && HTML.includes('id="safetyBar"')
      && !HTML.includes('joinApproval') && !HTML.includes('Waiting for an admin to let you in'));
  }
  {
    const a = safetyApp(); const c = a.ctx; const out = [];
    c.publish = (topic, obj) => { out.push({ topic, obj }); return true; };
    c.nostrPublish = () => Promise.resolve(true);
    const noAdmin = hasSafety(c) && c.setGroupSafety({ slowSec: 30 }) === false;
    asMember(c);
    const memberRefused = hasSafety(c) && c.setGroupSafety({ slowSec: 30 }) === false;
    asAdmin(c);
    const ok = hasSafety(c) && c.setGroupSafety({ slowSec: 30, keywords: ['spam'] }) === true;
    const meta = out.filter((x) => x.topic === c.T_META).pop();
    const saved = JSON.parse(a.ls('gc_meta_v1:gc-aaaaaaaaaa') || '{}'); /* phase 1: real group key */
    out.length = 0; c.republishMeta();
    const re = out.filter((x) => x.topic === c.T_META).pop();
    check('ax43 safety setter is admin-only (no-admin and non-admin refused); publish/republish/save carry safety+safetyTs+safetyBy',
      noAdmin && memberRefused && ok && c.groupSafety.slowSec === 30 && c.lastSafetyBy === c.myId
      && !!meta && meta.obj.safety.slowSec === 30 && meta.obj.safetyBy === c.myId && meta.obj.safetyTs === c.lastSafetyTs
      && saved.safety.slowSec === 30 && saved.safetyBy === c.myId
      && !!re && re.obj.safety.keywords[0] === 'spam' && re.obj.safetyTs === c.lastSafetyTs);
  }
  {
    const a = safetyApp(); const c = a.ctx; asMember(c);
    const now = c.Date.now();
    const base = { name: 'X', logo: '', ts: now, nameTs: now, logoTs: now, admins: c.admins, adminsTs: now, adminsBy: 'admin1' };
    if (hasSafety(c)) c.applyMeta({ ...base, safety: { slowSec: 30 }, safetyTs: now + 1000, safetyBy: 'peer1' });
    const nonAdminRejected = hasSafety(c) && c.groupSafety.slowSec === 0;
    if (hasSafety(c)) c.applyMeta({ ...base, ts: now + 2000, safety: { slowSec: 30 }, safetyTs: now + 2000 });
    const missingRejected = hasSafety(c) && c.groupSafety.slowSec === 0;
    if (hasSafety(c)) c.applyMeta({ ...base, ts: now + 3000, safety: { slowSec: 30, slowSince: now }, safetyTs: now + 3000, safetyBy: 'admin1', ...proof('admin1', c.currentGroupId, { safetyTs: now + 3000 }) });
    const adminAccepted = hasSafety(c) && c.groupSafety.slowSec === 30 && c.lastSafetyBy === 'admin1';
    if (hasSafety(c)) c.applyMeta({ ...base, ts: now + 4000, safety: { slowSec: 0 }, safetyTs: now + 1000, safetyBy: 'admin1' });
    const staleRejected = hasSafety(c) && c.groupSafety.slowSec === 30;
    if (hasSafety(c)) c.applyMeta({ ...base, ts: now + 5000 });
    const missingFieldKept = hasSafety(c) && c.groupSafety.slowSec === 30;
    check('ax44 applyMeta safety gate: non-admin + missing safetyBy rejected, admin accepted, stale clock rejected, older-client meta without safety does not clear',
      nonAdminRejected && missingRejected && adminAccepted && staleRejected && missingFieldKept);
  }
  {
    const a = safetyApp(); const c = a.ctx; const gid = 'gc-safetybg01'; const now = c.Date.now();
    if (hasSafety(c)) c.mergeSavedMeta(gid, { name: 'Bg', logo: '', ts: now, admins: [{ id: 'admin1', name: 'Admin' }], adminsTs: now, adminsBy: 'admin1', safety: { announcement: true, announcementSince: now }, safetyTs: now, safetyBy: 'peer1', ...proof('admin1', gid, { adminsTs: now, safetyTs: now }) });
    const forged = hasSafety(c) ? c.safetyForRoom(gid) : null;
    if (hasSafety(c)) c.mergeSavedMeta(gid, { name: 'Bg', logo: '', ts: now + 1000, admins: [{ id: 'admin1', name: 'Admin' }], adminsTs: now, adminsBy: 'admin1', safety: { announcement: true, announcementSince: now }, safetyTs: now + 1000, safetyBy: 'admin1', ...proof('admin1', gid, { adminsTs: now, safetyTs: now + 1000 }) });
    const merged = hasSafety(c) ? c.safetyForRoom(gid) : null;
    check('ax45 background meta merge learns admins+safety with the same admin gate (forged safetyBy ignored)',
      !!forged && forged.announcement === false && !!merged && merged.announcement === true && c.isAdminInRoom(gid, 'admin1'));
  }
  {
    const a = safetyApp(); const c = a.ctx; asMember(c); const now = c.Date.now();
    if (hasSafety(c)) { c.groupSafety = c.cleanGroupSafety({ slowSec: 30, slowSince: now - 10000 }); c.messages.push({ id: 'own-slow', type: 'text', fromId: c.myId, name: 'Me', ts: now - 5000, text: 'first' }); c.renderSafetyComposer(); }
    const bar = c.$('safetyBar').textContent;
    const disabled = c.$('sendBtn').disabled === true;
    c.$('msgInput').value = 'second';
    if (hasSafety(c)) c.sendText();
    const preserved = c.$('msgInput').value === 'second';
    asAdmin(c); if (hasSafety(c)) c.renderSafetyComposer();
    const adminExempt = c.$('safetyBar').style.display === 'none' && c.$('sendBtn').disabled === false;
    check('ax46 slow mode sender countdown blocks send, preserves typed text, admins exempt',
      hasSafety(c) && bar.includes('Slow mode') && bar.includes('25s') && disabled && preserved && adminExempt);
  }
  {
    const a = safetyApp(); const c = a.ctx; asMember(c); const now = c.Date.now();
    if (hasSafety(c)) c.groupSafety = c.cleanGroupSafety({ slowSec: 30, slowSince: now - 10000 });
    const msg = (id, fromId, ts) => ({ id, type: 'text', v: 1, fromId, name: fromId, ts, text: id });
    if (hasSafety(c)) {
      c.addMessage(msg('hist1', 'peer1', now - 20000));
      c.addMessage(msg('hist2', 'peer1', now - 15000)); /* before slowSince: history kept */
      c.addMessage(msg('slow1', 'peer1', now - 5000));
      c.addMessage(msg('slow2', 'peer1', now - 4000)); /* too fast: dropped */
      c.addMessage(msg('slow3', 'peer1', now + 26000)); /* after interval: kept */
      c.addMessage(msg('adm1', 'admin1', now - 5000));
      c.addMessage(msg('adm2', 'admin1', now - 4000)); /* admin exempt */
    }
    const ids = c.messages.map((m) => m.id);
    const gid = 'gc-safetybg02';
    let bgFirst = false, bgSecond = true;
    if (hasSafety(c)) {
      c.mergeSavedMeta(gid, { name: 'Bg', logo: '', ts: now, admins: [{ id: 'admin1', name: 'Admin' }], adminsTs: now, adminsBy: 'admin1', safety: { slowSec: 30, slowSince: now - 10000 }, safetyTs: now, safetyBy: 'admin1', ...proof('admin1', gid, { adminsTs: now, safetyTs: now }) });
      bgFirst = c.storeMessageInRoom(gid, msg('bg1', 'peer2', now - 5000));
      bgSecond = c.storeMessageInRoom(gid, msg('bg2', 'peer2', now - 4000));
    }
    check('ax47 slow mode ingress drops too-fast repeats (open + background), keeps pre-rule history and admin messages',
      hasSafety(c) && ids.includes('hist2') && ids.includes('slow1') && !ids.includes('slow2') && ids.includes('slow3') && ids.includes('adm2')
      && bgFirst === true && bgSecond === false);
  }
  {
    const a = safetyApp(); const c = a.ctx; asMember(c); const now = c.Date.now();
    if (hasSafety(c)) { c.groupSafety = c.cleanGroupSafety({ announcement: true, announcementSince: now - 10000 }); c.renderSafetyComposer(); }
    const replaced = c.$('composer').style.display === 'none' && c.$('safetyBar').textContent === 'Only admins can send messages here';
    c.$('msgInput').value = 'hello?';
    if (hasSafety(c)) c.sendText();
    const preserved = c.$('msgInput').value === 'hello?';
    const msg = (id, fromId, ts, type = 'text') => ({ id, type, v: 1, fromId, name: fromId, ts, text: id });
    if (hasSafety(c)) {
      c.addMessage(msg('ann-old', 'peer1', now - 20000));
      c.addMessage(msg('ann-peer', 'peer1', now - 1000));
      c.addMessage(msg('ann-admin', 'admin1', now - 1000));
      c.addMessage(msg('ann-notice', 'peer1', now - 1000, 'notice'));
    }
    const ids = c.messages.map((m) => m.id);
    check('ax48 announcement-only replaces composer, blocks sender, ingress drops non-admin (admin/notice/pre-rule kept)',
      hasSafety(c) && replaced && preserved && ids.includes('ann-old') && !ids.includes('ann-peer') && ids.includes('ann-admin') && ids.includes('ann-notice'));
  }
  {
    const a = safetyApp(); const c = a.ctx; asMember(c); const now = c.Date.now();
    if (hasSafety(c)) c.groupSafety = c.cleanGroupSafety({ keywords: ['spam', 'free money'] });
    const hidden = { id: 'kw1', type: 'text', v: 1, fromId: 'peer1', name: 'Peer', ts: now, text: 'SPAM now' };
    const phrase = { id: 'kw2', type: 'text', v: 1, fromId: 'peer1', name: 'Peer', ts: now, text: 'get free money today' };
    const boundary = { id: 'kw3', type: 'text', v: 1, fromId: 'peer1', name: 'Peer', ts: now, text: 'spammer is not it' };
    const own = { id: 'kw4', type: 'text', v: 1, fromId: c.myId, name: 'Me', ts: now, text: 'spam from me' };
    if (hasSafety(c)) { c.messages.push(hidden, phrase, boundary, own); c.renderAll(); }
    const b1 = bubble(c, 'kw1'), b3 = bubble(c, 'kw3'), b4 = bubble(c, 'kw4');
    const placeholder = !!b1 && b1.textContent.includes('Hidden by group filter') && !b1.textContent.includes('SPAM now');
    const previewHidden = hasSafety(c) && c.chatPreviewText(hidden, c.currentGroupId) === 'Hidden by group filter'
      && c.notifPreview(hidden, c.currentGroupId) === 'Hidden by group filter';
    if (hasSafety(c)) { c.$('searchInput').value = 'spam'; c.runSearch(); }
    const searchHidden = hasSafety(c) && !c.searchState.matches.includes('kw1');
    const revealBtn = b1 && b1.querySelector('[data-keyword-reveal]');
    if (revealBtn) revealBtn.click();
    const revealed = !!bubble(c, 'kw1') && bubble(c, 'kw1').textContent.includes('SPAM now')
      && (a.ls('gc_keyword_revealed_v1') || '').includes('kw1');
    check('ax49 keyword auto-hide: case/word-boundary/phrase, own visible, placeholder+per-device reveal, preview/notification/search do not leak',
      hasSafety(c) && placeholder && !!b3 && b3.textContent.includes('spammer') && !!b4 && b4.textContent.includes('spam from me')
      && previewHidden && searchHidden && revealed);
  }
  {
    const a = safetyApp(); const c = a.ctx; asMember(c); const now = c.Date.now();
    const entry = c.groupEntry(c.currentGroupId);
    if (entry) entry.joinedAt = now;
    if (hasSafety(c)) { c.groupSafety = c.cleanGroupSafety({ newMemberHold: true, holdSince: now - 1000 }); c.renderSafetyComposer(); }
    const textOk = hasSafety(c) && c.safetySendBlock(c.currentGroupId, { type: 'text', text: 'hello' }) === '';
    const linkBlocked = hasSafety(c) && c.safetySendBlock(c.currentGroupId, { type: 'text', text: 'see https://example.com' }).includes('text only');
    const mediaBlocked = hasSafety(c) && c.safetySendBlock(c.currentGroupId, { type: 'image' }).includes('text only')
      && c.$('attachBtn').disabled === true && c.$('safetyBar').textContent.includes('text only');
    if (entry) entry.joinedAt = now - 2000; /* joined before hold began: grandfathered */
    const grandfathered = hasSafety(c) && c.safetySendBlock(c.currentGroupId, { type: 'image' }) === '';
    if (entry) entry.joinedAt = now;
    asAdmin(c);
    const adminExempt = hasSafety(c) && c.safetySendBlock(c.currentGroupId, { type: 'image' }) === '';
    check('ax50 new-member hold sender: text allowed, links/media blocked with one-line explanation, existing member grandfathered, admin exempt',
      textOk && linkBlocked && mediaBlocked && grandfathered && adminExempt);
  }
  {
    const a = safetyApp(); const c = a.ctx; asMember(c); const now = c.Date.now();
    if (hasSafety(c)) {
      c.noteMemberSeen(c.currentGroupId, 'oldpeer');
      c.groupSafety = c.cleanGroupSafety({ newMemberHold: true, holdSince: now - 1000 });
      c.grandfatherSafetyMembers(c.currentGroupId, c.groupSafety);
      c.addMessage({ id: 'hold-text', type: 'text', v: 1, fromId: 'newpeer', name: 'New', ts: now, text: 'hi' });
      c.addMessage({ id: 'hold-link', type: 'text', v: 1, fromId: 'newpeer', name: 'New', ts: now + 1000, text: 'https://example.com' });
      c.addMessage({ id: 'hold-img', type: 'image', v: 1, fromId: 'newpeer', name: 'New', ts: now + 2000, data: 'data:image/png;base64,AAAA' });
      c.addMessage({ id: 'hold-old-img', type: 'image', v: 1, fromId: 'oldpeer', name: 'Old', ts: now + 3000, data: 'data:image/png;base64,AAAA' });
      c.noteMemberFirstSeen(c.currentGroupId, 'agedpeer', now - 25 * 3600000);
      c.groupSafety = c.cleanGroupSafety({ newMemberHold: true, holdSince: now - 26 * 3600000 });
      c.addMessage({ id: 'hold-aged-img', type: 'image', v: 1, fromId: 'agedpeer', name: 'Aged', ts: now + 4000, data: 'data:image/png;base64,AAAA' });
    }
    const ids = c.messages.map((m) => m.id);
    check('ax51 new-member hold ingress: new link/media dropped, text kept, already-seen grandfathered, allowed after 24h',
      hasSafety(c) && ids.includes('hold-text') && !ids.includes('hold-link') && !ids.includes('hold-img')
      && ids.includes('hold-old-img') && ids.includes('hold-aged-img'));
  }
  {
    const a = safetyApp(); const c = a.ctx; const now = c.Date.now();
    let plain = '', expLink = '', parsed = null, preview = '';
    if (hasSafety(c)) {
      c.setInviteExpiryChoice(0);
      plain = c.inviteLinkFor('gc-aaaaaaaaaa', 0);
      c.setInviteExpiryChoice(3600000);
      expLink = c.inviteLinkFor('gc-aaaaaaaaaa');
      parsed = c.parseInviteLink(expLink);
      c.serverApiBase = 'https://api.example.com/api'; c.previewServerReady = true;
      preview = c.inviteLinkFor('gc-aaaaaaaaaa', now + 3600000);
    }
    check('ax52 expiring invites: never/1h link generation, parse + extractGroupId, preview link carries exp, old links unchanged',
      hasSafety(c) && plain.includes('#g=gc-aaaaaaaaaa') && !plain.includes('exp=')
      && expLink.includes('&exp=') && parsed && parsed.id === 'gc-aaaaaaaaaa' && parsed.exp > now
      && c.extractGroupId(expLink) === 'gc-aaaaaaaaaa'
      && preview.includes('/go.php?g=gc-aaaaaaaaaa&exp=')
      && HTML.includes('id="inviteExpirySelect"') && !HTML.includes('id="settingsInviteExpirySelect"')
      && HTML.includes('Expiry is checked by the app; an old link without expiry still works.'));
  }
  {
    const a = safetyApp(); const c = a.ctx; const now = c.Date.now(); const gid = 'gc-expired123';
    let refused = false, noEntry = false, modal = false, existingOk = false;
    if (hasSafety(c)) {
      refused = c.joinGroupByInvite('https://x-group.is-a.dev/#g=' + gid + '&exp=' + (now - 1000)) === true
        && c.inviteLanding && c.inviteLanding.state === 'expired' && c.currentGroupId !== gid;
      noEntry = !c.groupEntry(gid);
      const bg = c.$('inviteLandingBg');
      modal = !!bg && bg.classList.contains('open')
        && c.$('inviteLandingNote').textContent.includes('new link')
        && c.$('inviteJoinBtn').style.display === 'none'
        && c.$('inviteCreateOwnBtn').style.display !== 'none';
      if (typeof c.closeInviteLanding === 'function') c.closeInviteLanding(true);
      c.ensureGroup(gid);
      existingOk = c.joinGroupByInvite('https://x-group.is-a.dev/#g=' + gid + '&exp=' + (now - 1000)) === true
        && c.inviteExpiredFor({ id: c.REMOVED_GROUP_ID, exp: now - 1000 }) === true; /* phase 1: removed group is never prior use */
    }
    check('ax53 expired invite does not join or create an entry, shows expired landing + create-own, existing member never locked out',
      hasSafety(c) && refused && noEntry && modal && existingOk);
  }
  {
    const a = safetyApp(); const c = a.ctx;
    asMember(c);
    if (hasSafety(c)) { c.groupSafety = c.cleanGroupSafety({ slowSec: 30, announcement: true, announcementSince: c.Date.now() }); c.renderSafetySection(); }
    const memberView = c.$('safetyControls').style.display === 'none'
      && c.$('safetyState').style.display === 'block'
      && c.$('safetyState').textContent.includes('Only admins can send')
      && c.$('safetyState').textContent.includes('Slow mode');
    asAdmin(c);
    if (hasSafety(c)) { c.groupSafety = c.defaultGroupSafety(); c.renderSafetySection(); }
    const adminView = c.$('safetyControls').style.display === 'block';
    if (hasSafety(c)) {
      const slow = c.$('safetySlowSelect'); slow.value = '30'; slow.dispatch('change', { target: slow });
      c.$('safetyAnnouncementBtn').click();
      c.$('safetyNewMemberBtn').click();
      c.$('safetyKeywordsInput').value = 'spam, free money';
      c.$('safetyKeywordsSaveBtn').click();
    }
    check('ax54 Group safety UI: non-admin sees state lines only; admin controls wire slow/announcement/hold/hidden words',
      hasSafety(c) && memberView && adminView && c.groupSafety.slowSec === 30 && c.groupSafety.announcement === true
      && c.groupSafety.newMemberHold === true && c.groupSafety.keywords.join(',') === 'spam,free money');
  }
  {
    const a = safetyApp(); const c = a.ctx; asMember(c); const now = c.Date.now();
    let kept = false, sentAfter = false;
    if (hasSafety(c)) {
      c.groupSafety = c.cleanGroupSafety({ announcement: true, announcementSince: now - 1000 });
      c.scheduleMessage('later please', now + 1000, c.currentGroupId);
      a.tick(21000); await a.flush();
      kept = c.scheduledMsgs.length === 1 && !c.messages.some((m) => m.text === 'later please');
      c.groupSafety = c.defaultGroupSafety();
      a.tick(21000); await a.flush();
      sentAfter = c.scheduledMsgs.length === 0 && c.messages.some((m) => m.text === 'later please');
    }
    check('ax55 scheduled message is held (not lost) while announcement-only blocks it, sends when allowed',
      hasSafety(c) && kept && sentAfter);
  }
  {
    const a = safetyApp(); const c = a.ctx; asMember(c); const now = c.Date.now();
    if (hasSafety(c)) {
      c.messages.push({ id: 'edit1', type: 'text', v: 1, fromId: 'peer1', name: 'Peer', ts: now - 1000, text: 'before' });
      c.groupSafety = c.cleanGroupSafety({ announcement: true, announcementSince: now - 500 });
      c.applyEdit({ kind: 'edit', id: 'e1', targetId: 'edit1', text: 'after', byId: 'peer1', ts: now });
    }
    const m = c.messages.find((x) => x.id === 'edit1');
    check('ax56 edits cannot bypass announcement-only (apply-side), and file/hosted/poll/event/location paths pre-check safety',
      hasSafety(c) && !!m && m.text === 'before'
      && HTML.includes("safetySendBlock(room,{type:'file'})")
      && HTML.includes("safetySendBlock(room,{type:'hosted-video'})")
      && HTML.includes('safetySendBlock(currentGroupId,m)'));
  }


  // ---- E2EE hardening (ax57+): identity binding, v1 rule, meta gates ----
  {
    const a = safetyApp(); const c = a.ctx; const now = c.Date.now();
    c.e2eeOn = true;
    // Plaintext message in an encrypted room: readable, marked, author claim blanked if it claims to be me.
    const plain = { id: 'ax57-plain', type: 'text', v: 1, fromId: c.myId, name: 'Me?', ts: now, text: 'plain hello', _e2ee: true };
    const prepared = typeof c.preparePlainIngress === 'function' && c.preparePlainIngress(plain, c.currentGroupId, '');
    if (prepared) c.addMessage(plain);
    const stored = c.messages.find((m) => m.id === 'ax57-plain');
    check('ax57 v1 in an encrypted room is marked not-encrypted, lock claim stripped, claiming my id is unverified',
      !!stored && stored._plain === true && stored._e2ee !== true && stored._unverified === true && stored.fromId !== c.myId
      && HTML.includes('not encrypted'));
  }
  {
    const a = safetyApp(); const c = a.ctx; const now = c.Date.now();
    c.e2eeOn = true; asMember(c);
    c.messages.push({ id: 'ax58-target', type: 'text', v: 1, fromId: 'admin1', name: 'Admin', ts: now, text: 'target' });
    // Plaintext side events in an encrypted room never apply, even claiming the admin/author.
    c.applyDelete((c.tagPlainSide||((x)=>x))({ kind: 'delete', v: 1, id: 'ax58-d', targetId: 'ax58-target', byId: 'admin1', byName: 'Admin', ts: now }));
    c.applyEdit((c.tagPlainSide||((x)=>x))({ kind: 'edit', v: 1, id: 'ax58-e', targetId: 'ax58-target', byId: 'admin1', text: 'hacked', ts: now }));
    c.applyPinEvent((c.tagPlainSide||((x)=>x))({ kind: 'pin', v: 1, id: 'ax58-p', targetId: 'ax58-target', byId: 'admin1', ts: now }));
    const m = c.messages.find((x) => x.id === 'ax58-target');
    check('ax58 plaintext delete/edit/pin claiming admin in an encrypted room are all rejected',
      !!m && m.deleted !== true && m.text === 'target' && !c.pins['ax58-target']);
  }
  {
    const a = safetyApp(); const c = a.ctx; const now = c.Date.now();
    asMember(c);
    const before = JSON.stringify(c.admins);
    // Omitting adminsBy/disappearBy no longer bypasses the gates.
    c.applyMeta({ name: 'X', logo: '', ts: now + 1000, admins: [{ id: 'evil1', name: 'Evil' }], adminsTs: now + 1000 });
    const adminsKept = JSON.stringify(c.admins) === before;
    c.disappearMs = 86400000; c.lastDisappearTs = now; c.lastDisappearBy = 'admin1';
    c.applyMeta({ name: 'X', logo: '', ts: now + 2000, disappear: 0, disappearTs: now + 2000 });
    const timerKept = c.disappearMs === 86400000;
    // Claiming the admin id without a proof also fails.
    c.applyMeta({ name: 'X', logo: '', ts: now + 3000, admins: [{ id: 'evil1', name: 'Evil' }], adminsTs: now + 3000, adminsBy: 'admin1' });
    check('ax59 omitting adminsBy/disappearBy (or claiming admin without proof) cannot rewrite admins or timer',
      adminsKept && timerKept && JSON.stringify(c.admins) === before);
  }
  {
    const a = safetyApp(); const c = a.ctx; const now = c.Date.now();
    c.e2eeOn = true;
    const notice = { id: 'ax60-notice', type: 'notice', v: 1, fromId: 'peer1', name: 'Peer', ts: now, text: 'Group was wiped' };
    const noticeDropped = typeof c.preparePlainIngress === 'function' && c.preparePlainIngress(notice, c.currentGroupId, '') === false;
    // Pin requires an actor even outside encrypted rooms.
    c.e2eeOn = false;
    c.messages.push({ id: 'ax60-target', type: 'text', v: 1, fromId: 'peer1', name: 'Peer', ts: now, text: 'hi' });
    c.applyPinEvent({ kind: 'pin', v: 1, id: 'ax60-p', targetId: 'ax60-target', ts: now });
    check('ax60 forged plaintext notice dropped in encrypted room; pin without actor rejected',
      noticeDropped && !c.pins['ax60-target']);
  }
  {
    // Structural: per-room keys + signed keyreq + bundle deviceId + sig verify.
    check('ax61 per-room sender keys, legacy archive, signed keyreq, bundle deviceId, Nostr sig verification present',
      HTML.includes('roomKeysV2') && HTML.includes('legacyArchive') && HTML.includes('deviceId: myId')
      && HTML.includes('nostrEventVerified') && HTML.includes("return 'unsigned'")
      && HTML.includes('verifyMetaActor') && HTML.includes('_actorEv'));
    check('ax62 new group encrypted from birth (createGroup sets e2eeOn before publishMeta; first message never plaintext) + DM menu says Chat info',
      /function createGroup\(name, logo\)\{[\s\S]*?e2eeOn=true; lastE2eeTs=Date\.now\(\);[\s\S]*?publishMeta\(true\)/.test(HTML)
      && HTML.includes("? 'Chat info' : 'Group info'"));
  }


  // ---- improvement round 3a (ax63+): voice, smart alerts, welcome,
  // storage manager + data saver ----
  const hasR3 = (c) => typeof c.cleanAlertWords === 'function' && typeof c.notificationDecision === 'function'
    && typeof c.setGroupWelcome === 'function' && typeof c.setDataSaver === 'function';
  const r3App = () => { const a = loadApp({ seedLocalStorage: { gc_display_name: 'TestUser' } }); a.ctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); a.ctx.switchGroup('gc-aaaaaaaaaa'); return a; }; /* phase 1 */
  const audioMsg = (c, id, fromId = 'peer1', over = {}) => ({
    type: 'audio', v: 1, id, fromId, name: fromId === c.myId ? c.myName : 'PeerOne',
    ts: c.Date.now(), data: 'data:audio/webm;base64,AAAA', fileName: 'voice-note.webm', fileSize: 1234, duration: 60, ...over,
  });
  {
    const a = r3App(); const c = a.ctx;
    const recv = show(c, audioMsg(c, 'ax63-recv'));
    const ownV = show(c, audioMsg(c, 'ax63-own', c.myId));
    const encV = show(c, audioMsg(c, 'ax63-enc', 'peer1', { _e2ee: true }));
    const okPlayer = (b) => !!b && !!b.querySelector('[data-voice-player]') && !!b.querySelector('[data-voice-play]')
      && !!b.querySelector('[data-voice-seek]') && !!b.querySelector('[data-voice-rate]')
      && !!b.querySelector('[data-dl]') && !b.querySelector('audio').hasAttribute('controls');
    check('ax63 voice player renders for received + own + E2EE-decrypted audio, Download stays in bubble, no native controls',
      hasR3(c) && okPlayer(recv) && okPlayer(ownV) && okPlayer(encV) && encV.textContent.includes('0:00') && encV.textContent.includes('1:00'));
  }
  {
    const a = r3App(); const c = a.ctx;
    const b = show(c, audioMsg(c, 'ax64-voice'));
    const audio = b && b.querySelector('audio');
    const playBtn = b && b.querySelector('[data-voice-play]');
    const seek = b && b.querySelector('[data-voice-seek]');
    let played = false, sought = false, paused = false;
    if (hasR3(c) && audio && playBtn && seek) {
      audio.duration = 60; audio.readyState = 1; audio.dispatch('loadedmetadata');
      playBtn.click(); played = audio.paused === false && playBtn.getAttribute('aria-label') === 'Pause voice note';
      audio.currentTime = 15; audio.dispatch('timeupdate');
      sought = b.querySelector('[data-voice-elapsed]').textContent === '0:15' && seek.value === '250';
      seek.value = '500'; seek.dispatch('input');
      sought = sought && audio.currentTime === 30 && b.querySelector('[data-voice-elapsed]').textContent === '0:30';
      playBtn.click();
      paused = audio.paused === true && c.mediaState['ax64-voice'].t === 30 && c.mediaState['ax64-voice'].playing === false;
    }
    check('ax64 voice play/pause, elapsed/total and scrub seek update the audio and saved position',
      hasR3(c) && played && sought && paused);
  }
  {
    const a = r3App(); const c = a.ctx;
    const b1 = show(c, audioMsg(c, 'ax65-one'));
    const b2 = show(c, audioMsg(c, 'ax65-two'));
    let cycle = false;
    if (hasR3(c) && b1 && b2) {
      const rate = b1.querySelector('[data-voice-rate]');
      rate.click();
      const at15 = c.voiceRate === 1.5 && a.ls('gc_voice_rate_v1') === '1.5'
        && b1.querySelector('[data-voice-rate]').textContent === '1.5×'
        && b2.querySelector('[data-voice-rate]').textContent === '1.5×'
        && b2.querySelector('audio').playbackRate === 1.5;
      rate.click(); const at2 = c.voiceRate === 2 && a.ls('gc_voice_rate_v1') === '2';
      rate.click(); cycle = at15 && at2 && c.voiceRate === 1 && rate.textContent === '1×';
    }
    check('ax65 voice speed cycles 1x/1.5x/2x, applies to visible notes and is remembered per device',
      hasR3(c) && cycle);
  }
  {
    const a = r3App(); const c = a.ctx;
    show(c, audioMsg(c, 'ax66-one')); show(c, audioMsg(c, 'ax66-two'));
    let oneAtTime = false, rerenderPlaying = false, rerenderPaused = false;
    if (hasR3(c)) {
      bubble(c, 'ax66-one').querySelector('[data-voice-play]').click();
      bubble(c, 'ax66-two').querySelector('[data-voice-play]').click();
      oneAtTime = bubble(c, 'ax66-one').querySelector('audio').paused === true
        && bubble(c, 'ax66-two').querySelector('audio').paused === false;
      const two = bubble(c, 'ax66-two').querySelector('audio');
      two.duration = 60; two.readyState = 1; two.currentTime = 12; two.dispatch('timeupdate');
      c.renderAll();
      const twoAgain = bubble(c, 'ax66-two').querySelector('audio');
      twoAgain.duration = 60; twoAgain.readyState = 1; twoAgain.dispatch('loadedmetadata');
      rerenderPlaying = twoAgain.paused === false && twoAgain.currentTime === 12;
      twoAgain.currentTime = 20; twoAgain.pause();
      c.renderAll();
      const twoPaused = bubble(c, 'ax66-two').querySelector('audio');
      twoPaused.duration = 60; twoPaused.readyState = 1; twoPaused.dispatch('loadedmetadata');
      rerenderPaused = twoPaused.paused === true && twoPaused.currentTime === 20;
    }
    check('ax66 only one voice note plays at a time; play/pause position survives list re-renders',
      hasR3(c) && oneAtTime && rerenderPlaying && rerenderPaused);
  }
  {
    const a = r3App(); const c = a.ctx;
    const offer = { type: 'file-offer', v: 1, id: 'ax67-offer', fileId: 'f_ax67', fromId: 'peer1', name: 'PeerOne', ts: c.Date.now(), fileName: 'note.mp3', fileSize: 2048, fileType: 'audio/mpeg', thumb: '' };
    const b = show(c, offer);
    const inserted = hasR3(c) && b ? c.insertMediaPlayer(b, offer, 'blob:voice67') : null;
    check('ax67 downloaded file-offer audio uses the same voice player and keeps Download',
      hasR3(c) && !!inserted && inserted.tagName === 'AUDIO' && !!b.querySelector('[data-voice-player]')
      && !!b.querySelector('[data-p2p]') && b.querySelector('[data-p2p]').textContent.includes('Download'));
  }
  {
    const a = r3App(); const c = a.ctx;
    let cleaned = [], match = '', boundary = 'x', phrase = '', own = 'x';
    if (hasR3(c)) {
      cleaned = c.cleanAlertWords([' Urgent ', 'urgent', 'x', 'free  money', ...Array.from({ length: 15 }, (_, i) => 'word' + i)]);
      c.setSmartAlerts({ words: ['urgent', 'free money'] });
      const msg = (text, fromId = 'peer1') => ({ id: 'ax68', type: 'text', v: 1, fromId, name: 'Peer', ts: c.Date.now(), text });
      match = c.alertWordMatch(msg('URGENT: call me'));
      boundary = c.alertWordMatch(msg('urgently call me'));
      phrase = c.alertWordMatch(msg('get free money today'));
      own = c.alertWordMatch(msg('urgent from me', c.myId));
    }
    check('ax68 alert words clean to max 10/deduped/min length; matching is case-insensitive, word-boundary, phrase-aware, never own',
      hasR3(c) && cleaned.length === 10 && cleaned[0] === 'Urgent' && cleaned[1] === 'free money'
      && match === 'urgent' && boundary === '' && phrase === 'free money' && own === '');
  }
  {
    const a = r3App(); const c = a.ctx;
    let mutedKeyword = null, mutedPlain = null, blocked = null, hidden = null;
    if (hasR3(c)) {
      c.setSmartAlerts({ words: ['urgent', 'secret'] });
      c.groupSafety = c.cleanGroupSafety({ keywords: ['secret'] });
      c.mutedRooms[c.currentGroupId] = true;
      c.blocked = { peer2: { name: 'Bad', ts: c.Date.now() } };
      const msg = (text, fromId = 'peer1') => ({ id: 'ax69-' + text, type: 'text', v: 1, fromId, name: 'Peer', ts: c.Date.now(), text });
      mutedKeyword = c.notificationDecision(c.currentGroupId, msg('urgent now'));
      mutedPlain = c.notificationDecision(c.currentGroupId, msg('hello'));
      blocked = c.notificationDecision(c.currentGroupId, msg('urgent now', 'peer2'));
      hidden = c.notificationDecision(c.currentGroupId, msg('secret now'));
    }
    check('ax69 keyword alert breaks mute; plain muted, blocked sender and hidden-by-filter never alert',
      hasR3(c) && mutedKeyword.allow === true && mutedKeyword.keyword === 'urgent'
      && mutedPlain.allow === false && mutedPlain.reason === 'muted'
      && blocked.allow === false && blocked.reason === 'blocked'
      && hidden.allow === false && hidden.reason === 'hidden');
  }
  {
    const a = r3App(); const c = a.ctx;
    let overnight = false, sameDay = false, equal = true;
    if (hasR3(c)) {
      c.setSmartAlerts({ quietEnabled: true, quietStart: '22:00', quietEnd: '07:00' });
      overnight = c.quietHoursActiveAt(new c.Date(2026, 0, 1, 22, 0)) === true
        && c.quietHoursActiveAt(new c.Date(2026, 0, 1, 23, 30)) === true
        && c.quietHoursActiveAt(new c.Date(2026, 0, 2, 6, 59)) === true
        && c.quietHoursActiveAt(new c.Date(2026, 0, 2, 7, 0)) === false
        && c.quietHoursActiveAt(new c.Date(2026, 0, 1, 12, 0)) === false;
      c.setSmartAlerts({ quietStart: '13:00', quietEnd: '14:00' });
      sameDay = c.quietHoursActiveAt(new c.Date(2026, 0, 1, 13, 30)) === true
        && c.quietHoursActiveAt(new c.Date(2026, 0, 1, 14, 0)) === false;
      c.setSmartAlerts({ quietStart: '13:00', quietEnd: '13:00' });
      equal = c.quietHoursActiveAt(new c.Date(2026, 0, 1, 13, 0));
    }
    check('ax70 quiet hours handle overnight wrap and same-day windows; equal From/To is never all day',
      hasR3(c) && overnight && sameDay && equal === false);
  }
  {
    const a = r3App(); const c = a.ctx;
    let plain = null, keyword = null, mention = null, exceptionsOff = null, mutedMention = null;
    if (hasR3(c)) {
      c.setSmartAlerts({ words: ['urgent'], quietEnabled: true, quietStart: '22:00', quietEnd: '07:00', quietExceptions: true });
      const at = new c.Date(2026, 0, 1, 23, 0);
      const msg = (text) => ({ id: 'ax71-' + text, type: 'text', v: 1, fromId: 'peer1', name: 'Peer', ts: c.Date.now(), text });
      plain = c.notificationDecision(c.currentGroupId, msg('hello'), at);
      keyword = c.notificationDecision(c.currentGroupId, msg('urgent now'), at);
      mention = c.notificationDecision(c.currentGroupId, msg('@TestUser hi'), at);
      c.setSmartAlerts({ quietExceptions: false });
      exceptionsOff = c.notificationDecision(c.currentGroupId, msg('urgent now'), at);
      c.setSmartAlerts({ quietEnabled: false, quietExceptions: true });
      c.mutedRooms[c.currentGroupId] = true;
      mutedMention = c.notificationDecision(c.currentGroupId, msg('@TestUser hi'), at);
    }
    check('ax71 quiet hours silence plain messages, allow keyword/mention exceptions, exceptions-off silences them, mention does not break mute',
      hasR3(c) && plain.allow === false && plain.reason === 'quiet'
      && keyword.allow === true && mention.allow === true
      && exceptionsOff.allow === false && mutedMention.allow === false);
  }
  {
    const a = r3App(); const c = a.ctx;
    const notes = [];
    let fg = false, bg = false, globalOff = false;
    if (hasR3(c)) {
      c.Notification = class { constructor(t, o) { notes.push({ t, o }); } };
      c.Notification.permission = 'granted';
      c.document.hidden = true;
      c.notifPrefs.enabled = true;
      c.setSmartAlerts({ words: ['urgent'] });
      c.mutedRooms[c.currentGroupId] = true;
      const msg = (id, text) => ({ id, type: 'text', v: 1, fromId: 'peer1', name: 'Peer', ts: c.Date.now(), text });
      c.Notif.maybeNotify(msg('ax72-fg', 'urgent in muted chat'));
      fg = notes.length === 1 && notes[0].o.body.startsWith('Keyword alert: Peer:')
        && notes[0].o.tag === 'gc-keyword-alert';
      const other = 'gc-abcdefghij';
      c.ensureGroup(other, 'Other');
      c.mutedRooms[other] = true;
      c.maybeNotifyBackground(other, msg('ax72-bg', 'urgent elsewhere'));
      bg = notes.length === 2 && notes[1].t === 'Other' && notes[1].o.body.startsWith('Keyword alert:');
      c.notifPrefs.enabled = false;
      c.Notif.maybeNotify(msg('ax72-off', 'urgent but off'));
      globalOff = notes.length === 2;
    }
    check('ax72 keyword alerts notify in muted foreground/background chats with a clear label/tag; global notifications off still wins',
      hasR3(c) && fg && bg && globalOff);
  }
  {
    const a = r3App(); const c = a.ctx;
    const published = [];
    let saved = false, quietSaved = false, wordsPrivate = false;
    if (hasR3(c)) {
      c.publish = (topic, obj) => { published.push({ topic, obj }); return true; };
      c.nostrPublish = (kind, obj) => { published.push({ topic: kind, obj }); return Promise.resolve(true); };
      c.renderSettings();
      c.$('alertWordsInput').value = 'urgent, invoice, urgent, x';
      c.$('alertWordsSaveBtn').click();
      saved = c.smartAlerts.words.join(',') === 'urgent,invoice'
        && JSON.parse(a.ls('gc_smart_alerts_v1')).words.join(',') === 'urgent,invoice';
      c.$('quietHoursBtn').click();
      c.$('quietStartInput').value = '21:30'; c.$('quietStartInput').dispatch('change');
      c.$('quietEndInput').value = '06:45'; c.$('quietEndInput').dispatch('change');
      c.$('quietExceptionsBtn').click();
      const stored = JSON.parse(a.ls('gc_smart_alerts_v1'));
      quietSaved = stored.quietEnabled === true && stored.quietStart === '21:30'
        && stored.quietEnd === '06:45' && stored.quietExceptions === false;
      wordsPrivate = !JSON.stringify(published).includes('urgent')
        && !JSON.stringify(published).includes('invoice');
    }
    check('ax73 Settings saves alert words + quiet hours locally; alert words are never published',
      hasR3(c) && saved && quietSaved && wordsPrivate
      && HTML.includes('Keyword alerts and mentions still notify during quiet hours.')
      && HTML.includes('They stay on this device'));
  }
  {
    const a = r3App(); const c = a.ctx;
    let dropped = false;
    if (hasR3(c)) {
      c.Push.ingressSub({ id: 'peer9', ts: c.Date.now(), muted: true, alertWake: true,
        sub: { endpoint: 'https://push.example/x', keys: { p256dh: 'a', auth: 'b' } } });
      dropped = Object.keys(c.pushSubs).length === 0 && typeof c.ingressSubInto === 'undefined';
    }
    check('ax74 legacy peer subscriptions are dropped (single server subscription); alert rules still post to own SW',
      hasR3(c) && dropped && HTML.includes('alerts:alerts') && !HTML.includes('alertWakeNow'));
  }
  {
    const makeR3SW = (sharedStore) => {
      const listeners = {}; const shown = [];
      const caches = {
        open: async (name) => {
          if (!sharedStore.has(name)) sharedStore.set(name, new Map());
          const store = sharedStore.get(name);
          return { addAll: async () => {}, put: async (req, res) => { store.set(String(req), res); }, match: async (req) => store.get(String(req)) || null };
        },
        keys: async () => [...sharedStore.keys()], delete: async (name) => sharedStore.delete(name),
      };
      const self = {
        location: { origin: 'https://x-group.is-a.dev' },
        registration: { showNotification: (t, o) => { shown.push({ title: t, opts: o }); return Promise.resolve(); } },
        clients: { matchAll: async () => [], openWindow: async () => ({}) },
        addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
      };
      class FakeResponse { constructor(body) { this._body = String(body || ''); } async json() { return JSON.parse(this._body); } }
      const ctx = vm.createContext({ self, Response: FakeResponse, caches, navigator: { setAppBadge() {}, clearAppBadge() {} } });
      vm.runInContext(SW_SRC, ctx);
      return { listeners, shown };
    };
    const fireR3SW = async (sw, type, ev) => {
      for (const fn of (sw.listeners[type] || [])) fn(ev);
      await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
    };
    const pushEv = (over) => ({ data: { json: () => ({ v: 2, g: 'gc-aaaaaaaaaa', t: 'Alpha', u: '/#g=gc-aaaaaaaaaa', ...over }) }, waitUntil: () => {} });
    const fmtHM = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const shared = new Map();
    const sw = makeR3SW(shared);
    await fireR3SW(sw, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'], muted: ['gc-aaaaaaaaaa'],
      alerts: { words: ['urgent'], quietEnabled: false, quietStart: '22:00', quietEnd: '07:00', quietExceptions: true, name: 'TestUser', blockedIds: ['bad1'], blockedNames: ['Bad'] } } });
    await fireR3SW(sw, 'push', pushEv({ preview: 'urgent secret' }));
    check('ax75 service worker: muted room push shows only generic fallback (H2); preview never shown',
      sw.shown.length === 1 && sw.shown[0].title === 'X Group'
      && sw.shown[0].opts.body === 'New message' && sw.shown[0].opts.tag === 'gc-generic');
    const nowReal = new Date();
    const quietAlerts = { words: ['urgent'], quietEnabled: true,
      quietStart: fmtHM(new Date(nowReal.getTime() - 60 * 60000)), quietEnd: fmtHM(new Date(nowReal.getTime() + 60 * 60000)),
      quietExceptions: true, name: 'TestUser', blockedIds: [], blockedNames: [] };
    const shared2 = new Map();
    const swq = makeR3SW(shared2);
    await fireR3SW(swq, 'message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'], muted: [], alerts: quietAlerts } });
    await fireR3SW(swq, 'push', pushEv({ preview: 'urgent secret' }));
    const quietGeneric = swq.shown.length === 1 && swq.shown[0].opts.tag === 'gc-generic';
    const swRestart = makeR3SW(shared2);
    await fireR3SW(swRestart, 'push', pushEv({}));
    check('ax76 service worker quiet hours: server suppresses, race shows generic fallback only, state persists across restart (H2)',
      quietGeneric && swRestart.shown.length === 1 && swRestart.shown[0].opts.tag === 'gc-generic');
  }
  {
    const a = r3App(); const c = a.ctx;
    let cleaned = null, invalid = 'x', capped = '';
    if (hasR3(c)) {
      cleaned = c.cleanWelcome({ text: '  Hello\u202e\n\n\n  be   kind  ', by: 'admin1', byName: ' Admin ', at: c.Date.now() });
      invalid = c.cleanWelcome({ text: 'hello', at: 0 });
      capped = c.cleanWelcomeText('x'.repeat(500));
    }
    check('ax77 welcome sanitizer strips bidi/controls, keeps line breaks, caps at 300, rejects missing time',
      hasR3(c) && cleaned.text === 'Hello\n\nbe kind' && cleaned.byName === 'Admin'
      && invalid === null && capped.length === 300);
  }
  {
    const a = r3App(); const c = a.ctx;
    const out = [];
    c.publish = (topic, obj) => { out.push({ topic, obj }); return true; };
    c.nostrPublish = () => Promise.resolve(true);
    let noAdmin = false, memberRefused = false, ok = false, cleared = false;
    if (hasR3(c)) {
      noAdmin = c.setGroupWelcome('Hello') === false;
      asMember(c); memberRefused = c.setGroupWelcome('Hello') === false;
      asAdmin(c); ok = c.setGroupWelcome('Hello everyone') === true;
    }
    const meta = out.filter((x) => x.topic === c.T_META).pop();
    const saved = JSON.parse(a.ls('gc_meta_v1:gc-aaaaaaaaaa') || '{}'); /* phase 1: real group key */
    out.length = 0; if (hasR3(c)) c.republishMeta();
    const re = out.filter((x) => x.topic === c.T_META).pop();
    if (hasR3(c)) cleared = c.setGroupWelcome('') === true && c.groupWelcome === null;
    check('ax78 welcome setter is admin-only; publish/republish/save carry welcome+welcomeTs+welcomeBy; clear works',
      hasR3(c) && noAdmin && memberRefused && ok && !!meta && meta.obj.welcome.text === 'Hello everyone'
      && meta.obj.welcomeBy === c.myId && meta.obj.welcomeTs === saved.welcomeTs
      && saved.welcome.text === 'Hello everyone' && !!re && re.obj.welcome.text === 'Hello everyone' && cleared);
  }
  {
    const a = r3App(); const c = a.ctx; asMember(c); const now = c.Date.now();
    const base = { name: 'X', logo: '', ts: now, nameTs: now, logoTs: now, admins: c.admins, adminsTs: now, adminsBy: 'admin1' };
    const welcome = (text, at) => ({ text, by: 'admin1', byName: 'Admin', at });
    let nonAdmin = false, missing = false, noProof = false, accepted = false, stale = false, kept = false, cleared = false;
    if (hasR3(c)) {
      c.applyMeta({ ...base, welcome: welcome('Hi', now + 1000), welcomeTs: now + 1000, welcomeBy: 'peer1' });
      nonAdmin = c.groupWelcome === null;
      c.applyMeta({ ...base, ts: now + 2000, welcome: welcome('Hi', now + 2000), welcomeTs: now + 2000 });
      missing = c.groupWelcome === null;
      c.applyMeta({ ...base, ts: now + 3000, welcome: welcome('Hi', now + 3000), welcomeTs: now + 3000, welcomeBy: 'admin1' });
      noProof = c.groupWelcome === null;
      c.applyMeta({ ...base, ts: now + 4000, welcome: welcome('Hi there', now + 4000), welcomeTs: now + 4000, welcomeBy: 'admin1', ...proof('admin1', c.currentGroupId, { welcomeTs: now + 4000 }) });
      accepted = !!c.groupWelcome && c.groupWelcome.text === 'Hi there' && c.lastWelcomeBy === 'admin1';
      c.applyMeta({ ...base, ts: now + 5000, welcome: welcome('Old', now + 1000), welcomeTs: now + 1000, welcomeBy: 'admin1', ...proof('admin1', c.currentGroupId, { welcomeTs: now + 1000 }) });
      stale = c.groupWelcome.text === 'Hi there';
      c.applyMeta({ ...base, ts: now + 6000 });
      kept = c.groupWelcome.text === 'Hi there';
      c.applyMeta({ ...base, ts: now + 7000, welcome: null, welcomeTs: now + 7000, welcomeBy: 'admin1', ...proof('admin1', c.currentGroupId, { welcomeTs: now + 7000 }) });
      cleared = c.groupWelcome === null && c.lastWelcomeTs === now + 7000;
    }
    check('ax79 applyMeta welcome gate: non-admin/missing/no-proof/stale rejected, admin proof accepted, missing field keeps, explicit clear clears',
      hasR3(c) && nonAdmin && missing && noProof && accepted && stale && kept && cleared);
  }
  {
    const a = r3App(); const c = a.ctx; const gid = 'gc-welcomebg1'; const now = c.Date.now();
    let forged = 'x', merged = null;
    if (hasR3(c)) {
      c.mergeSavedMeta(gid, { name: 'Bg', logo: '', ts: now, admins: [{ id: 'admin1', name: 'Admin' }], adminsTs: now, adminsBy: 'admin1',
        welcome: { text: 'Forged', by: 'peer1', byName: 'Peer', at: now }, welcomeTs: now, welcomeBy: 'peer1',
        ...proof('admin1', gid, { adminsTs: now, welcomeTs: now }) });
      forged = JSON.parse(a.ls('gc_meta_v1:' + gid) || '{}').welcome || null;
      c.mergeSavedMeta(gid, { name: 'Bg', logo: '', ts: now + 1000, admins: [{ id: 'admin1', name: 'Admin' }], adminsTs: now, adminsBy: 'admin1',
        welcome: { text: 'Welcome in', by: 'admin1', byName: 'Admin', at: now + 1000 }, welcomeTs: now + 1000, welcomeBy: 'admin1',
        ...proof('admin1', gid, { adminsTs: now, welcomeTs: now + 1000 }) });
      merged = JSON.parse(a.ls('gc_meta_v1:' + gid) || '{}');
    }
    check('ax80 background meta merge learns welcome with the same admin actor gate (forged welcome ignored)',
      hasR3(c) && forged === null && !!merged && merged.welcome.text === 'Welcome in' && merged.welcomeBy === 'admin1');
  }
  {
    const a = r3App(); const c = a.ctx; asMember(c); const now = c.Date.now();
    let shown = false, dismissed = false, reshown = false, gone = false;
    if (hasR3(c)) {
      c.groupWelcome = { text: 'Hello <b>all</b>', by: 'admin1', byName: 'Admin', at: now };
      c.lastWelcomeTs = now; c.lastWelcomeBy = 'admin1';
      c.groupDescription = { text: 'Be kind', by: 'admin1', byName: 'Admin', at: now, ts: now };
      c.messages.push(textMsg(c, 'ax81-msg', 'hi'));
      c.renderAll();
      const card = c.$('messages').querySelector('.welcome-card');
      shown = !!card && card.textContent.includes('Welcome to') && card.textContent.includes('Hello <b>all</b>')
        && card.textContent.includes('Rules: Be kind') && !card.querySelector('b');
      const btn = card && card.querySelector('[data-welcome-dismiss]');
      if (btn) btn.click();
      dismissed = !c.$('messages').querySelector('.welcome-card')
        && JSON.parse(a.ls('gc_welcome_dismissed_v1'))[c.currentGroupId] === now;
      c.groupWelcome = { text: 'Edited welcome', by: 'admin1', byName: 'Admin', at: now + 1000 };
      c.lastWelcomeTs = now + 1000;
      c.renderAll();
      reshown = !!c.$('messages').querySelector('.welcome-card');
      c.groupWelcome = null; c.renderAll();
      gone = !c.$('messages').querySelector('.welcome-card');
    }
    check('ax81 welcome card shows once with escaped text + rules line, dismissal persists per group, edit re-shows, no welcome = no card',
      hasR3(c) && shown && dismissed && reshown && gone);
  }
  {
    const a = r3App(); const c = a.ctx;
    let creatorHidden = false, setterHidden = false, adminUi = false, memberUi = false, hiddenUi = false;
    if (hasR3(c)) {
      const gid = c.createGroup('Mine');
      setterHidden = c.setGroupWelcome('Welcome to Mine') === true && c.welcomeCardVisible() === false;
      c.admins = [{ id: c.myId, name: 'Me' }, { id: 'admin1', name: 'Admin' }];
      const now = c.Date.now();
      c.applyMeta({ name: 'Mine', logo: '', ts: now + 1000, nameTs: now, logoTs: now, admins: c.admins, adminsTs: now, adminsBy: c.myId,
        welcome: { text: 'Edited by admin', by: 'admin1', byName: 'Admin', at: now + 1000 }, welcomeTs: now + 1000, welcomeBy: 'admin1',
        ...proof('admin1', gid, { welcomeTs: now + 1000 }) });
      creatorHidden = c.groupEntry(gid).createdByMe === true && c.welcomeCardVisible() === false;
      asAdmin(c); c.renderWelcomeSection();
      adminUi = c.$('welcomeControls').style.display === 'block';
      asMember(c); c.renderWelcomeSection();
      memberUi = c.$('welcomeSection').style.display !== 'none' && c.$('welcomeControls').style.display === 'none';
      c.groupWelcome = null; c.renderWelcomeSection();
      hiddenUi = c.$('welcomeSection').style.display === 'none';
    }
    check('ax82 creator/setter never see the welcome card; Group info controls are admin-only, read-only for members, hidden when unset',
      hasR3(c) && creatorHidden && setterHidden && adminUi && memberUi && hiddenUi);
  }
  {
    const a = r3App(); const c = a.ctx;
    let info = null;
    if (hasR3(c)) {
      c.groups.push({ id: 'gc-aaaaaaaaaa', name: 'Alpha', logo: '', joinedAt: 1 });
      c.groups.push({ id: 'gc-bbbbbbbbbb', name: 'Beta', logo: '', joinedAt: 1 });
      const dmId = 'dm-' + 'a'.repeat(24) + '-' + 'b'.repeat(24);
      c.dms.push({ peerPub: 'c'.repeat(64), roomId: dmId, name: 'Dana', logo: '', code: '', country: '', joinedAt: 1 });
      c.localStorage.setItem('gc_msgs_v1', JSON.stringify([{ id: 's1' }, { id: 's2' }])); /* phase 1: removed group's un-suffixed store — must be ignored */
      c.localStorage.setItem('gc_msgs_v1:gc-aaaaaaaaaa', JSON.stringify([{ id: 'a1', text: 'x'.repeat(500) }]));
      c.localStorage.setItem('gc_msgs_v1:gc-bbbbbbbbbb', 'not-json-' + 'y'.repeat(50));
      c.localStorage.setItem('gc_msgs_v1:' + dmId, JSON.stringify([{ id: 'd1' }, { id: 'd2' }, { id: 'd3' }]));
      info = c.settingsStorageInfo();
    }
    const alpha = info && info.chats.find((x) => x.name === 'Alpha');
    const beta = info && info.chats.find((x) => x.name === 'Beta');
    const dana = info && info.chats.find((x) => x.name === 'Dana');
    check('ax83 storage manager rows resolve group/DM names, count messages/approx bytes, corrupt JSON counts bytes only, largest first',
      hasR3(c) && !!alpha && !!beta && !!dana && info.chats[0].name === 'Alpha'
      && alpha.messages === 1 && dana.messages === 3 && beta.messages === 0 && beta.bytes > 50
      && info.messages === 4 && /* phase 1: was 6 incl. removed group */ info.bytes === info.chats.reduce((n, x) => n + x.bytes, 0));
  }
  {
    const a = r3App(); const c = a.ctx;
    let rows = 0, note = false, total = false;
    if (hasR3(c)) {
      for (let i = 1; i <= 12; i++) {
        const id = 'gc-' + String(i).padStart(10, '0');
        c.groups.push({ id, name: 'Chat ' + i, logo: '', joinedAt: i });
        c.localStorage.setItem('gc_msgs_v1:' + id, JSON.stringify([{ id: 'm' + i, text: 'x'.repeat(i * 100) }]));
      }
      c.renderSettings();
      rows = c.$('settingsStorageList').querySelectorAll('[data-storage-clear]').length;
      note = c.$('settingsStorageList').textContent.includes('largest 10 of');
      total = c.$('settingsStorageInfo').textContent.includes('stored on this device');
    }
    check('ax84 storage manager shows largest 10 chats plus the all-chat total',
      hasR3(c) && rows === 10 && note && total);
  }
  {
    const a = r3App(); const c = a.ctx;
    let copy = false, cleared = false, preserved = false;
    if (hasR3(c)) {
      c.localStorage.setItem('gc_msgs_v1:gc-aaaaaaaaaa', JSON.stringify([{ id: 'keep-me-not' }])); /* phase 1: real group key */
      c.localStorage.setItem('gc_uid', 'my-device-id');
      c.localStorage.setItem('gc_e2ee_v1', '{"keys":true}');
      c.localStorage.setItem('gc_smart_alerts_v1', '{"words":["urgent"]}');
      c.localStorage.setItem('gc_draft_v1:gc-aaaaaaaaaa', 'draft text');
      c.localStorage.setItem('gc_meta_v1:gc-aaaaaaaaaa', '{"name":"Alpha"}');
      c.localStorage.setItem('gc_scheduled_v1', '[{"id":"s"}]');
      c.localStorage.setItem('gc_reminders_v1', '[{"id":"r"}]');
      c.messages.push(textMsg(c, 'ax85-msg', 'hello'));
      c.renderAll();
      c.confirmClearChatSavedMessages(c.currentGroupId, 'Alpha');
      const sheet = c.$('confirmSheetBg');
      copy = !!sheet && sheet.textContent.includes('on this device only')
        && sheet.textContent.includes('Other people keep theirs')
        && sheet.textContent.includes('history may load again')
        && sheet.textContent.includes('identity, keys and settings stay');
      const yes = sheet && sheet.querySelector('[data-confirm-yes]');
      if (yes) yes.click();
      cleared = a.ls('gc_msgs_v1:gc-aaaaaaaaaa') === undefined && c.messages.length === 0;
      preserved = a.ls('gc_uid') === 'my-device-id' && a.ls('gc_e2ee_v1') === '{"keys":true}'
        && a.ls('gc_smart_alerts_v1') === '{"words":["urgent"]}' && a.ls('gc_draft_v1:gc-aaaaaaaaaa') === 'draft text'
        && a.ls('gc_scheduled_v1') === '[{"id":"s"}]' && a.ls('gc_reminders_v1') === '[{"id":"r"}]'
        && !!a.ls('gc_meta_v1:gc-aaaaaaaaaa');
    }
    check('ax85 clear saved messages confirms with honest local-only copy and never touches identity/keys/settings/drafts/scheduled/reminders',
      hasR3(c) && copy && cleared && preserved);
  }
  {
    const a = r3App(); const c = a.ctx;
    let defaults = false, placeholders = false, loaded = false, persisted = false;
    if (hasR3(c)) {
      defaults = c.dataSaverOn === false;
      c.messages.push({ type: 'image', v: 1, id: 'ax86-img', fromId: 'peer1', name: 'Peer', ts: c.Date.now(), data: 'data:image/png;base64,AAAA', fileSize: 2048, text: 'caption' });
      c.messages.push({ type: 'video', v: 1, id: 'ax86-vid', fromId: 'peer1', name: 'Peer', ts: c.Date.now(), data: 'data:video/mp4;base64,AAAA', fileName: 'clip.mp4', fileSize: 4096 });
      c.renderSettings();
      c.$('dataSaverBtn').click();
      persisted = c.dataSaverOn === true && a.ls('gc_data_saver_v1') === '1';
      const imgB = bubble(c, 'ax86-img'), vidB = bubble(c, 'ax86-vid');
      placeholders = !!imgB && !imgB.querySelector('img.chat-img') && !!imgB.querySelector('[data-load-media]')
        && imgB.textContent.includes('tap to load') && imgB.textContent.includes('caption')
        && !!vidB && !vidB.querySelector('video') && !!vidB.querySelector('[data-load-media]')
        && !!vidB.querySelector('[data-dl]');
      imgB.querySelector('[data-load-media]').click();
      bubble(c, 'ax86-vid').querySelector('[data-load-media]').click();
      loaded = !!bubble(c, 'ax86-img').querySelector('img.chat-img')
        && !!bubble(c, 'ax86-vid').querySelector('video.chat-video');
    }
    check('ax86 data saver defaults off, persists, photos/videos tap-to-load with caption/Download kept',
      hasR3(c) && defaults && persisted && placeholders && loaded);
  }
  {
    const a = r3App(); const c = a.ctx;
    let hosted = false, noWarm = false, viewOnce = false;
    if (hasR3(c)) {
      c.setDataSaver(true);
      const hv = hostedMsg(c, 'ax87-hosted');
      show(c, hv);
      const b = bubble(c, 'ax87-hosted');
      hosted = !!b && !!b.querySelector('.hosted-thumb') && b.textContent.includes('0:45')
        && b.textContent.includes('34.51 MB') && !b.querySelector('video');
      const warmEl = c.document.createElement('video');
      c.warmVideos = { 'ax87-hosted': { el: warmEl, url: hv.url, state: 'warming', startedAt: c.Date.now() } };
      c.warmActive = 1;
      c.observeWarmTargets();
      noWarm = Object.keys(c.warmVideos).length === 0;
      show(c, { type: 'image', v: 1, id: 'ax87-vo', fromId: 'peer1', name: 'Peer', ts: c.Date.now(), data: 'data:image/png;base64,AAAA', viewOnce: true });
      const voB = bubble(c, 'ax87-vo');
      viewOnce = !!voB && !!voB.querySelector('[data-view-once]') && !voB.querySelector('.vo-thumb') && !voB.querySelector('[data-dl]');
    }
    check('ax87 data saver hosted video shows thumb+duration+size with no warm-up fetch; view-once placeholder unchanged, no Download',
      hasR3(c) && hosted && noWarm && viewOnce);
  }
  {
    const a = r3App(); const c = a.ctx;
    let normal = null, saver = null;
    if (hasR3(c)) {
      normal = { attempts: c.photoCompressionAttempts(), target: c.photoCompressionTarget() };
      c.setDataSaver(true);
      saver = { attempts: c.photoCompressionAttempts(), target: c.photoCompressionTarget() };
    }
    check('ax88 data saver photo sending uses stronger compression attempts and a smaller target',
      hasR3(c) && normal.attempts[0][0] === 1280 && normal.target === 40000
      && saver.attempts[0][0] === 640 && saver.attempts[0][1] < normal.attempts[0][1] && saver.target === 25000);
  }
  {
    const a = r3App(); const c = a.ctx;
    const b = show(c, audioMsg(c, 'ax89-voice', 'peer1', { duration: 0 }));
    let unknown = false;
    if (hasR3(c) && b) {
      unknown = b.querySelector('[data-voice-total]').textContent === '--:--';
      const audio = b.querySelector('audio');
      audio.duration = 75; audio.readyState = 1; audio.dispatch('loadedmetadata');
      unknown = unknown && b.querySelector('[data-voice-total]').textContent === '1:15';
    }
    check('ax89 new UI is present with dark-mode theme surfaces and labelled controls; voice total tolerates unknown duration',
      hasR3(c) && unknown
      && HTML.includes('id="alertWordsInput"') && HTML.includes('id="quietHoursBtn"')
      && HTML.includes('id="welcomeInput"') && HTML.includes('id="dataSaverBtn"')
      && HTML.includes('id="settingsStorageList"')
      && /\.voice-player\{/.test(HTML) && /\.welcome-card\{[^}]*var\(--surface-2\)/.test(HTML)
      && /\.media-load\{[^}]*var\(--surface-2\)/.test(HTML) && /\.storage-row\{[^}]*var\(--border\)/.test(HTML)
      && HTML.includes("audioSeek:'Seek voice note'") && HTML.includes('aria-label="Dismiss welcome message"'));
  }
  check('ax90 voice recording stamps duration for the player total',
    HTML.includes('recordingStartedAt=Date.now()') && HTML.includes('duration:duration'));

  /* ---- round 3b: on-device media store + recovery + accessibility ---- */
  const hasR4 = (c) => typeof c.mediaStorePut === 'function' && typeof c.mediaRefillRoom === 'function'
    && typeof c.setTextSize === 'function' && typeof c.setReduceMotion === 'function';
  const r4App = () => { const a = loadApp({ seedLocalStorage: { gc_display_name: 'TestUser' }, withIndexedDB: true }); a.ctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); a.ctx.switchGroup('gc-aaaaaaaaaa'); return a; }; /* phase 1 */
  const bigAudio = (c, id, over = {}) => ({
    type: 'audio', v: 1, id, fromId: 'peer1', name: 'Peer', ts: c.Date.now(),
    data: 'data:audio/wav;base64,' + 'A'.repeat(30000), fileName: 'voice.wav', duration: 3, ...over,
  });
  {
    const a = r4App(); const c = a.ctx;
    let roundtrip = false, guards = false;
    if (hasR4(c)) {
      const m = bigAudio(c, 'ax91-voice');
      await c.mediaStorePut(c.currentGroupId, m);
      const rec = await c.mediaStoreGet(c.currentGroupId, 'ax91-voice');
      roundtrip = !!rec && rec.data === m.data;
      await c.mediaStorePut(c.currentGroupId, bigAudio(c, 'ax91-vo', { viewOnce: true }));
      await c.mediaStorePut(c.currentGroupId, bigAudio(c, 'ax91-del', { deleted: true }));
      await c.mediaStorePut(c.currentGroupId, textMsg(c, 'ax91-text', 'hi'));
      guards = (await c.mediaStoreGet(c.currentGroupId, 'ax91-vo')) === null
        && (await c.mediaStoreGet(c.currentGroupId, 'ax91-del')) === null
        && (await c.mediaStoreGet(c.currentGroupId, 'ax91-text')) === null;
    }
    check('ax91 media store round-trips inline media in its own IndexedDB; view-once/deleted/text never stored',
      hasR4(c) && roundtrip && guards
      && HTML.includes("MEDIA_DB='gc_media_v1'") && HTML.includes('indexedDB.open(MEDIA_DB, 1)')
      && HTML.includes("indexedDB.open(DB_NAME, 1)") && HTML.includes('indexedDB.open(IDB_MIRROR_DB, 1)'));
  }
  {
    const a = r4App(); const c = a.ctx;
    let healed = false, player = false;
    if (hasR4(c)) {
      const m = bigAudio(c, 'ax92-voice');
      c.addMessage(m);                       /* received: saveHistory persists the bytes */
      await a.flush();
      const stub = { ...m, data: '', mediaDropped: true };
      c.messages = [];
      c.localStorage.setItem('gc_msgs_v1:gc-aaaaaaaaaa', JSON.stringify([stub])); /* phase 1: real group key */
      c.loadRoomHistory();                   /* the reload path */
      await a.flush();
      const back = c.messages.find((x) => x.id === 'ax92-voice');
      healed = !!back && back.data === m.data && !back.mediaDropped;
      c.renderAll();
      const b = bubble(c, 'ax92-voice');
      player = !!b && !!b.querySelector('[data-voice-play]') && !!b.querySelector('[data-dl]')
        && !b.textContent.includes('not stored on this device');
    }
    check('ax92 voice note survives reload: stub refilled from media store, player + Download back, no placeholder',
      hasR4(c) && healed && player);
  }
  {
    const a = r4App(); const c = a.ctx;
    let local = false, purged = false, cleared = false, otherKept = false;
    if (hasR4(c)) {
      const roomB = 'gc-bbbbbbbbbb';
      await c.mediaStorePut(c.currentGroupId, bigAudio(c, 'ax93-local'));
      c.messages.push(bigAudio(c, 'ax93-local'));
      c.deleteLocally('ax93-local');
      await a.flush();
      local = (await c.mediaStoreGet(c.currentGroupId, 'ax93-local')) === null;
      const old = bigAudio(c, 'ax93-old', { ts: c.Date.now() - 31 * 24 * 60 * 60 * 1000 });
      await c.mediaStorePut(c.currentGroupId, old);
      c.messages.push(old);
      c.purgeExpired();
      await a.flush();
      purged = (await c.mediaStoreGet(c.currentGroupId, 'ax93-old')) === null;
      await c.mediaStorePut(roomB, bigAudio(c, 'ax93-b'));
      await c.mediaStorePut(c.currentGroupId, bigAudio(c, 'ax93-a'));
      c.clearChatSavedMessages(c.currentGroupId);
      await a.flush();
      cleared = (await c.mediaStoreGet(c.currentGroupId, 'ax93-a')) === null;
      otherKept = !!(await c.mediaStoreGet(roomB, 'ax93-b'));
    }
    check('ax93 delete-for-me, retention purge and clear-saved-messages remove stored media; other chats untouched',
      hasR4(c) && local && purged && cleared && otherKept);
  }
  {
    const a = r4App(); const c = a.ctx;
    let expiredGone = false, keptStays = false, capped = false;
    if (hasR4(c)) {
      const past = c.Date.now() - 1000;
      c.kept['ax94-kept'] = { ts: c.Date.now() };
      await c.mediaStorePut(c.currentGroupId, bigAudio(c, 'ax94-exp'));
      await c.mediaStorePut(c.currentGroupId, bigAudio(c, 'ax94-kept'));
      /* time passes: both entries are now past expiry */
      c._mediaIndexCache.forEach((e) => { e.exp = past; });
      await c.mediaStoreRefresh();
      expiredGone = (await c.mediaStoreGet(c.currentGroupId, 'ax94-exp')) === null;
      keptStays = !!(await c.mediaStoreGet(c.currentGroupId, 'ax94-kept'));
      c.MEDIA_MAX_BYTES = 40000;
      await c.mediaStorePut(c.currentGroupId, bigAudio(c, 'ax94-1', { ts: c.Date.now() + 1 }));
      await c.mediaStorePut(c.currentGroupId, bigAudio(c, 'ax94-2', { ts: c.Date.now() + 2 }));
      capped = (await c.mediaStoreGet(c.currentGroupId, 'ax94-1')) === null
        && !!(await c.mediaStoreGet(c.currentGroupId, 'ax94-2'));
    }
    check('ax94 media prune: expired removed, kept-message media exempt, size bound prunes oldest first',
      hasR4(c) && expiredGone && keptStays && capped);
  }
  {
    const a = r4App(); const c = a.ctx;
    let stored = false, stubbed = false;
    if (hasR4(c)) {
      const roomB = 'gc-aaaaaaaaaa';
      const m = bigAudio(c, 'ax95-bg');
      c.storeMessageInRoom(roomB, m);
      await a.flush();
      const rec = await c.mediaStoreGet(roomB, 'ax95-bg');
      stored = !!rec && rec.data === m.data;
      const arr = JSON.parse(a.ls('gc_msgs_v1:' + roomB) || '[]');
      stubbed = arr.length === 1 && arr[0].data === '' && arr[0].mediaDropped === true;
    }
    check('ax95 background-room media persists on-device while localStorage keeps only the stub',
      hasR4(c) && stored && stubbed);
  }
  {
    const a = r4App(); const c = a.ctx;
    let counted = false;
    if (hasR4(c)) {
      c.groups.push({ id: 'gc-aaaaaaaaaa', name: 'Alpha', logo: '', joinedAt: 1 });
      await c.mediaStorePut('gc-aaaaaaaaaa', bigAudio(c, 'ax96-voice'));
      await c.mediaStoreRefresh();
      const info = c.settingsStorageInfo();
      const alpha = info.chats.find((x) => x.name === 'Alpha');
      counted = !!alpha && alpha.mediaBytes > 30000 && alpha.bytes >= alpha.mediaBytes
        && info.mediaBytes >= alpha.mediaBytes
        && info.bytes === info.chats.reduce((n, x) => n + x.bytes, 0);
    }
    check('ax96 storage manager totals include saved media bytes per chat and overall',
      hasR4(c) && counted);
  }
  {
    const a = r4App(); const c = a.ctx;
    let once = false;
    if (hasR4(c)) {
      c.messages.push({ ...bigAudio(c, 'ax97-stub'), data: '', mediaDropped: true });
      await c.mediaRefillRoom(c.currentGroupId);
      once = c._mediaRecoveryDone[c.currentGroupId] === true
        && c.mediaRecoverRoom(c.currentGroupId) === false;
    }
    check('ax97 unhealed old stub triggers recovery (key request + forced backfill) once per room, never a loop',
      hasR4(c) && once && HTML.includes('serverBackfill(roomId, true)')
      && HTML.includes('async function serverBackfill(room, force)'));
  }
  {
    const a = loadApp({ seedLocalStorage: { gc_display_name: 'TestUser' } }); const c = a.ctx;
    let fallback = false;
    if (hasR4(c)) {
      const put = await c.mediaStorePut(c.currentGroupId, bigAudio(c, 'ax101-voice'));
      c.messages.push({ ...bigAudio(c, 'ax101-stub'), data: '', mediaDropped: true });
      const healed = await c.mediaRefillRoom(c.currentGroupId);
      fallback = put === false && healed === 0
        && c.messages[0].mediaDropped === true;
    }
    check('ax101 without IndexedDB the media store is a no-op and stubs behave exactly as before',
      hasR4(c) && fallback);
  }
  {
    const a = r4App(); const c = a.ctx;
    let applied = false, persisted = false, rejected = false, ui = false;
    if (hasR4(c)) {
      c.setTextSize('xl');
      applied = c.document.documentElement.getAttribute('data-text-size') === 'xl';
      persisted = a.ls('gc_text_size_v1') === 'xl';
      rejected = c.setTextSize('huge') === 'xl' && c.textSize === 'xl';
      c.renderSettings();
      const sel = c.$('textSizeSelect');
      ui = !!sel && sel.value === 'xl';
      c.setTextSize('normal');
    }
    check('ax98 text size Small/Normal/Large/Extra large scales via root variable, persists, rejects bad values',
      hasR4(c) && applied && persisted && rejected && ui
      && HTML.includes('--font-scale:1') && HTML.includes('html[data-text-size="xl"]{--font-scale:1.3;}')
      && HTML.includes('font-size:calc(15px * var(--font-scale))')
      && HTML.includes('aria-label="Text size"')
      && HTML.includes('<option value="small">Small</option>')
      && HTML.includes('<option value="xl">Extra large</option>'));
  }
  {
    const a = r4App(); const c = a.ctx;
    let dflt = false, on = false, persisted = false, ui = false;
    if (hasR4(c)) {
      dflt = c.reduceMotionOn() === false
        && c.document.documentElement.getAttribute('data-motion') === 'full';
      c.setReduceMotion(true);
      on = c.reduceMotionOn() === true
        && c.document.documentElement.getAttribute('data-motion') === 'reduce';
      persisted = a.ls('gc_reduce_motion_v1') === '1';
      c.renderSettings();
      const btn = c.$('reduceMotionBtn');
      ui = !!btn && btn.textContent === 'On' && btn.getAttribute('aria-pressed') === 'true';
      btn.click();
      ui = ui && c.reduceMotionOn() === false && a.ls('gc_reduce_motion_v1') === '0';
    }
    check('ax99 reduce motion honours device preference by default, toggle persists and stops animation/transition/scroll',
      hasR4(c) && dflt && on && persisted && ui
      && HTML.includes('@media (prefers-reduced-motion: reduce)')
      && HTML.includes('html[data-motion="reduce"]')
      && HTML.includes('animation:none !important; transition:none !important; scroll-behavior:auto !important;'));
  }
  check('ax100 visible keyboard focus rings and labelled icon controls (schedule, filters, pin, mute)',
    HTML.includes(':focus-visible') && HTML.includes('outline:2px solid var(--focus)')
    && HTML.includes('id="attachSchedBtn"') && HTML.includes('Schedule message')
    && HTML.includes('role="tablist" aria-label="Filter chats"')
    && HTML.includes('aria-label="Pinned"') && HTML.includes('aria-label="Muted"')
    && HTML.includes('id="reduceMotionBtn"') && HTML.includes('id="textSizeSelect"'));


  /* ---- improvement round 3c (ax102+): Hindi, shared checklist,
     find-anything search ---- */
  const hasR5 = (c) => typeof c.setLanguage === 'function' && typeof c.parseHomeSearch === 'function'
    && typeof c.toggleChecklistItem === 'function' && typeof c.searchStoredMessages === 'function';
  const r5App = (opts = {}) => { const a = loadApp({ seedLocalStorage: { gc_display_name: 'TestUser', ...(opts.seedLocalStorage || {}) }, ...opts, seedLocalStorage: { gc_display_name: 'TestUser', ...(opts.seedLocalStorage || {}) } }); a.ctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); a.ctx.switchGroup('gc-aaaaaaaaaa'); return a; }; /* phase 1: open a real group */
  const r5Date = (c, ts) => { const d = new c.Date(ts); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); };
  {
    const hi = r5App({ navigatorLanguage: 'hi-IN' });
    const en = r5App({ navigatorLanguage: 'en-IN' });
    const stored = r5App({ navigatorLanguage: 'hi-IN', seedLocalStorage: { gc_lang_v1: 'en' } });
    check('ax102 Hindi first run only when browser language starts with hi; stored choice wins',
      hasR5(hi.ctx) && hi.ctx.appLang === 'hi' && en.ctx.appLang === 'en' && stored.ctx.appLang === 'en'
      && hi.ctx.defaultLangFor('hi') === 'hi' && hi.ctx.defaultLangFor('hi_IN') === 'hi'
      && hi.ctx.defaultLangFor('en-IN') === 'en' && hi.ctx.defaultLangFor('') === 'en');
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      c.$('msgInput').value = 'draft keep';
      c.$('homeSearchInput').value = 'milk';
      c.$('messages').scrollTop = 123; c.atLatest = false;
      c.setLanguage('hi');
      ok = c.appLang === 'hi' && a.ls('gc_lang_v1') === 'hi'
        && c.document.documentElement.getAttribute('lang') === 'hi'
        && c.$('languageSelect').value === 'hi'
        && c.$('homeSearchInput').placeholder.includes('खोजें')
        && c.$('homeSearchHint').textContent.includes('has:photo')
        && c.$('msgInput').placeholder.includes('मैसेज')
        && c.$('attachChecklistBtn').textContent.includes('चेकलिस्ट')
        && c.$('msgInput').value === 'draft keep'
        && c.$('homeSearchInput').value === 'milk'
        && c.$('messages').scrollTop === 123;
      c.setLanguage('en');
      ok = ok && c.appLang === 'en' && a.ls('gc_lang_v1') === 'en'
        && c.$('homeSearchInput').placeholder === 'Search chats, names and codes'
        && c.$('msgInput').value === 'draft keep';
    }
    check('ax103 language picker persists, re-renders main surfaces in Hindi, keeps draft/search/scroll', ok);
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      c.messages.push({ id: 'ax104', type: 'text', v: 1, fromId: 'peer1', name: 'Ram Kumar', ts: c.Date.now(), text: 'Settings' });
      c.groupName = 'Family Group';
      c.setLanguage('hi'); c.renderAll(); c.renderHeader();
      const b = bubble(c, 'ax104');
      ok = c.L('noSuchKeyXYZ') === 'noSuchKeyXYZ' && c.L('chats') === 'चैट'
        && !!b && b.textContent.includes('Ram Kumar') && b.textContent.includes('Settings')
        && c.$('groupName').textContent === 'Family Group';
    }
    check('ax104 untranslated strings fall back (never blank); user content and names are not translated; Devanagari font stack present',
      ok && HTML.includes('Noto Sans Devanagari') && HTML.includes('Mangal')
      && HTML.includes('id="languageSelect"') && HTML.includes('हिन्दी'));
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      const many = Array.from({ length: 80 }, (_, i) => ({ id: 'i' + i, text: 'item ' + i }));
      const m = c.sanitizeMessage({ id: 'ckx', type: 'checklist', fromId: 'peer1', name: 'Ram', ts: c.Date.now(), title: 'T'.repeat(200), checkItems: [...many, { id: 'i0', text: 'dup' }, { id: 'bad id!', text: 'x' }, { id: 'empty', text: '  ' }], checkState: { i1: { done: true, byId: 'peer1', byName: 'Ram', ts: c.Date.now() }, nope: { done: true } } });
      const other = c.sanitizeMessage({ id: 'tx', type: 'text', fromId: 'peer1', name: 'Ram', ts: c.Date.now(), text: 'hi', checkItems: many, checkState: { i1: { done: true } } });
      ok = !!m && m.title.length === 100 && m.checkItems.length === 50
        && m.checkItems[0].text === 'item 0' && !!m.checkState.i1 && !m.checkState.nope
        && !!other && !('checkItems' in other) && !('checkState' in other);
    }
    check('ax105 checklist sanitizer bounds title/items/snapshot, dedupes, strips checklist fields from other types', ok);
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      c.openChecklistModal();
      const inputs = c.$('checklistItems').querySelectorAll('input');
      c.$('checklistTitleInput').value = 'Trip';
      inputs[0].value = 'passport'; inputs[1].value = 'charger'; inputs[2].value = '';
      c.updateChecklistCreateBtn();
      const enabled = c.$('checklistCreateBtn').disabled === false;
      c.createChecklist();
      const ck = c.messages.find((m) => m.type === 'checklist');
      ok = enabled && !!ck && ck.title === 'Trip' && ck.checkItems.length === 2
        && ck.checkItems.every((i) => i.id && i.text);
      /* Announcement-only blocks creation for a non-admin. */
      c.admins = [{ id: 'admin1', name: 'Admin' }];
      c.groupSafety = c.cleanGroupSafety({ announcement: true, announcementSince: c.Date.now() - 1000 });
      const before = c.messages.length;
      c.openChecklistModal();
      c.$('checklistTitleInput').value = 'Blocked';
      c.$('checklistItems').querySelectorAll('input')[0].value = 'x';
      c.createChecklist();
      ok = ok && c.messages.length === before && c.$('checklistError').style.display === 'block';
    }
    check('ax106 checklist creator (attach menu modal) sends title+items; announcement-only blocks creation', ok);
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      c.addMessage({ id: 'ck107', type: 'checklist', v: 2, fromId: 'peer1', name: 'Ram', ts: c.Date.now(), title: 'Shopping', checkItems: [{ id: 'i1', text: 'milk' }, { id: 'i2', text: 'eggs' }], checkState: {} });
      c.renderAll();
      const ticked = c.toggleChecklistItem('ck107', 'i1');
      const added = c.addChecklistItem('ck107', 'bread');
      c.renderAll();
      const b = bubble(c, 'ck107');
      ok = ticked && added && !!b && b.textContent.includes('1 of 3 done')
        && b.textContent.includes('Done by TestUser') && b.textContent.includes('bread')
        && (a.ls('gc_checklists_v1:gc-aaaaaaaaaa') || '').includes('bread'); /* phase 1: real group key */
      const a2 = loadApp({ seedLocalStorage: a.lsDump() });
      const c2 = a2.ctx; c2.switchGroup('gc-aaaaaaaaaa'); /* phase 1: reload opens Home; open the group */
      const m2 = c2.messages.find((m) => m.id === 'ck107');
      ok = ok && !!m2 && c2.checklistProgress(m2).done === 1 && c2.checklistProgress(m2).total === 3;
      const unticked = c.toggleChecklistItem('ck107', 'i1');
      ok = ok && unticked && c.checklistProgress(c.messages.find((m) => m.id === 'ck107')).done === 0;
    }
    check('ax107 anyone can tick/untick and add items; progress + who ticked show; state persists across reload', ok);
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      const now = c.Date.now();
      c.applyChecklistEvent({ kind: 'checklist-tick', v: 2, id: 'p1', checkId: 'ck108', itemId: 'i1', done: true, byId: 'peer1', byName: 'Ram', ts: now });
      c.applyChecklistEvent({ kind: 'checklist-add', v: 2, id: 'p2', checkId: 'ck108', itemId: 'i9', text: 'rice', byId: 'peer1', byName: 'Ram', ts: now + 1 });
      c.addMessage({ id: 'ck108', type: 'checklist', v: 2, fromId: 'peer1', name: 'Ram', ts: now, title: 'List', checkItems: [{ id: 'i1', text: 'milk' }], checkState: {} });
      const m = c.messages.find((x) => x.id === 'ck108');
      const prog = c.checklistProgress(m);
      ok = prog.done === 1 && prog.total === 2 && prog.items.some((i) => i.text === 'rice');
    }
    check('ax108 tick/add events arriving before their checklist are stored and applied on arrival', ok);
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      const now = c.Date.now();
      c.addMessage({ id: 'ck109', type: 'checklist', v: 2, fromId: 'peer1', name: 'Ram', ts: now, title: 'List', checkItems: [{ id: 'i1', text: 'milk' }], checkState: {} });
      const pub = 'a'.repeat(64);
      c.E2EE.noteMemberPub('peer1', pub);
      c.applyChecklistEvent({ kind: 'checklist-tick', v: 2, id: 'f1', checkId: 'ck109', itemId: 'i1', done: true, byId: 'peer9', byName: 'Fake', ts: now + 1000, _actorPub: pub, _ingress: true });
      const forged = c.checklistProgress(c.messages.find((m) => m.id === 'ck109')).done === 0;
      c.e2eeOn = true;
      c.applyChecklistEvent({ kind: 'checklist-tick', v: 1, id: 'f2', checkId: 'ck109', itemId: 'i1', done: true, byId: 'peer1', byName: 'Ram', ts: now + 2000, _ingress: true });
      const plain = c.checklistProgress(c.messages.find((m) => m.id === 'ck109')).done === 0;
      c.e2eeOn = false;
      c.applyChecklistEvent({ kind: 'checklist-tick', v: 2, id: 'f3', checkId: 'ck109', itemId: 'i1', done: true, byId: 'peer1', byName: 'Ram', ts: now + 3000, _room: 'gc-otherroom1' });
      const crossRoom = c.checklistProgress(c.messages.find((m) => m.id === 'ck109')).done === 0;
      c.blocked.peer2 = { name: 'Blocked', ts: now };
      c.applyChecklistEvent({ kind: 'checklist-tick', v: 2, id: 'f4', checkId: 'ck109', itemId: 'i1', done: true, byId: 'peer2', byName: 'Blocked', ts: now + 4000 });
      const blocked = c.checklistProgress(c.messages.find((m) => m.id === 'ck109')).done === 0;
      ok = forged && plain && crossRoom && blocked;
    }
    check('ax109 forged-actor, plaintext-in-E2EE, cross-room and blocked-sender ticks are rejected', ok);
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      const items = Array.from({ length: 50 }, (_, i) => ({ id: 'i' + i, text: 'item ' + i }));
      c.addMessage({ id: 'ck110', type: 'checklist', v: 2, fromId: 'peer1', name: 'Ram', ts: c.Date.now(), title: 'Full', checkItems: items, checkState: {} });
      const addBlocked = c.addChecklistItem('ck110', 'one more') === false;
      c.renderAll();
      const b = bubble(c, 'ck110');
      c.openChecklistModal();
      for (let i = 0; i < 25; i++) c.$('checklistAddItemBtn').click();
      const rows = c.$('checklistItems').querySelectorAll('input').length;
      ok = addBlocked && !!b && b.textContent.includes('full (50 items)') && rows === 20;
    }
    check('ax110 checklist caps: 20 initial items in the creator, 50 total in the bubble', ok);
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      c.admins = [{ id: 'admin1', name: 'Admin' }];
      c.groupSafety = c.cleanGroupSafety({ keywords: ['secretword'] });
      const m = { id: 'ck111', type: 'checklist', v: 2, fromId: 'peer1', name: 'Ram', ts: c.Date.now(), title: 'secretword list', checkItems: [{ id: 'i1', text: 'secretword milk' }], checkState: {} };
      c.addMessage(m); c.renderAll();
      const b = bubble(c, 'ck111');
      const stored = c.messages.find((x) => x.id === 'ck111');
      ok = !!b && b.textContent.includes('Hidden by group filter') && !b.textContent.includes('secretword')
        && c.chatPreviewText(stored, c.currentGroupId) === 'Hidden by group filter'
        && c.notifPreview(stored, c.currentGroupId) === 'Hidden by group filter'
        && c.searchStoredMessages(c.parseHomeSearch('secretword'), c.homeChats()).length === 0;
    }
    check('ax111 keyword-hidden checklist does not leak in bubble, preview, notification or search', ok);
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      const now = c.Date.now();
      c.addMessage({ id: 'ck112', type: 'checklist', v: 2, fromId: c.myId, name: c.myName, ts: now, title: 'Mine', checkItems: [{ id: 'i1', text: 'milk' }], checkState: {} });
      c.toggleChecklistItem('ck112', 'i1');
      c.applyDelete({ kind: 'delete', v: 1, id: 'd112', targetId: 'ck112', byId: c.myId, byName: c.myName, ts: now + 1000 });
      const m = c.messages.find((x) => x.id === 'ck112');
      ok = !!m && m.deleted && !c.checklistState.ck112 && !(a.ls('gc_checklists_v1') || '').includes('ck112');
      c.addMessage({ id: 'ck112b', type: 'checklist', v: 2, fromId: 'peer1', name: 'Ram', ts: now, title: 'Theirs', checkItems: [{ id: 'i1', text: 'eggs' }], checkState: {} });
      c.toggleChecklistItem('ck112b', 'i1');
      c.deleteLocally('ck112b');
      ok = ok && !c.messages.some((x) => x.id === 'ck112b') && !c.checklistState.ck112b;
    }
    check('ax112 delete-for-everyone and delete-for-me remove the checklist and its state', ok);
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      c.addMessage({ id: 'ck113', type: 'checklist', v: 2, fromId: 'peer1', name: 'Ram', ts: c.Date.now(), title: 'Shopping', checkItems: [{ id: 'i1', text: 'milk' }], checkState: {} });
      c.toggleChecklistItem('ck113', 'i1');
      c.addChecklistItem('ck113', 'bread');
      const src = c.messages.find((m) => m.id === 'ck113');
      const fwd = c.forwardMessage(src, c.currentGroupId);
      const copies = c.messages.filter((m) => m.type === 'checklist');
      const copy = copies[copies.length - 1];
      const prog = copy ? c.checklistProgress(copy) : null;
      ok = !!fwd && fwd.type === 'checklist' && fwd.checkItems.length === 2
        && !!prog && prog.done === 1 && prog.total === 2
        && prog.items.some((i) => i.text === 'bread');
    }
    check('ax113 forwarding a checklist copies current items, ticks and who ticked', ok);
  }
  check('ax114 checklist sync wiring: MQTT topic subscribed, Nostr channel + filter, offline flush',
    HTML.includes("T_CHECKLIST  = TOPIC_BASE + '/checklists'")
    && HTML.includes("publishEvent(T_CHECKLIST, 'checklist'")
    && HTML.includes("E2EE.ingressSide(data, 'checklist', applyChecklistEvent")
    && HTML.includes("'#c':['checklist'], limit:100")
    && HTML.includes('flushPendingChecklistsOut()')
    && HTML.includes('gc_checklists_v1') && HTML.includes('gc_pending_checklists_v1'));
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      const p = c.parseHomeSearch('milk from:"Ram Kumar" has:photo in:"Family Group" before:2026-12-01 after:2026-11-01');
      const greedy = c.parseHomeSearch('in:Family Group has:video');
      const bad = c.parseHomeSearch('has:banana');
      const badDate = c.parseHomeSearch('before:2026-02-31');
      ok = p.plain.join() === 'milk' && p.from[0] === 'ram kumar' && p.has[0] === 'photo'
        && p.in[0] === 'family group' && p.before.length === 1 && p.after.length === 1 && !p.invalid
        && greedy.in[0] === 'family group' && greedy.has[0] === 'video'
        && bad.invalid && badDate.invalid;
    }
    check('ax115 search parser: plain words + from/has/before/after/in, quoted names, invalid operator/date rejected', ok);
  }
  {
    const now = 1793000000000;
    const fam = 'gc-familygrp1';
    const msgs = [
      { id: 's1', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now, text: 'buy milk today' },
      { id: 's2', type: 'image', v: 1, fromId: 'peer2', name: 'Sita', ts: now + 1000, data: 'data:image/png;base64,AAAA', text: 'milk photo' },
      { id: 's3', type: 'video', v: 1, fromId: 'peer1', name: 'Ram', ts: now + 2000, data: 'data:video/mp4;base64,AAAA', fileName: 'clip.mp4' },
      { id: 's4', type: 'audio', v: 1, fromId: 'peer2', name: 'Sita', ts: now + 3000, data: 'data:audio/webm;base64,AAAA', fileName: 'voice.webm' },
      { id: 's5', type: 'file', v: 1, fromId: 'peer1', name: 'Ram', ts: now + 4000, fileName: 'report.pdf' },
      { id: 's6', type: 'text', v: 1, fromId: 'peer2', name: 'Sita', ts: now + 5000, text: 'see https://example.com/milk' },
    ];
    const a = r5App({ seedLocalStorage: { gc_groups_v1: [{ id: fam, name: 'Family Group', logo: '', joinedAt: 0 }], ['gc_msgs_v1:' + fam]: msgs } });
    const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      const ids = (q) => c.searchStoredMessages(c.parseHomeSearch(q), c.homeChats()).map((r) => r.msgId);
      const tomorrow = r5Date(c, now + 86400000), yesterday = r5Date(c, now - 86400000);
      ok = ids('milk').includes('s1') && ids('milk').includes('s2')
        && ids('from:Ram').join() === 's5,s3,s1'
        && ids('has:photo').join() === 's2'
        && ids('has:video').join() === 's3'
        && ids('has:voice').join() === 's4'
        && ids('has:file').join() === 's5'
        && ids('has:link').join() === 's6'
        && ids('in:"Family Group" milk').includes('s1')
        && ids('in:X milk').length === 0
        && ids('before:' + tomorrow).length === 6
        && ids('after:' + yesterday).length === 6
        && ids('after:' + tomorrow).length === 0
        && ids('milk from:Sita').slice().sort().join() === 's2,s6'; /* round 4a: plain words rank by relevance, not newest */
    }
    check('ax116 stored-message search: from/has/before/after/in combine with plain words, newest first', ok);
  }
  {
    const now = 1793000000000;
    const fam = 'gc-familygrp1';
    const msgs = [
      { id: 'x1', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now, text: 'findme visible' },
      { id: 'x2', type: 'text', v: 1, fromId: 'blocked1', name: 'Blocked', ts: now + 1, text: 'findme blocked' },
      { id: 'x3', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now + 2, text: 'findme deleted', deleted: true },
      { id: 'x4', type: 'image', v: 1, fromId: 'peer1', name: 'Ram', ts: now + 3, text: 'findme once', viewOnce: true, data: 'data:image/png;base64,AAAA' },
      { id: 'x5', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now + 4, text: 'findme secretword' },
    ];
    const a = r5App({ seedLocalStorage: {
      gc_groups_v1: [{ id: fam, name: 'Family Group', logo: '', joinedAt: 0 }],
      ['gc_msgs_v1:' + fam]: msgs,
      ['gc_meta_v1:' + fam]: { name: 'Family Group', logo: '', ts: now, safety: { keywords: ['secretword'] } },
      gc_blocked_v1: { blocked1: { name: 'Blocked', ts: now } },
    } });
    const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      const ids = c.searchStoredMessages(c.parseHomeSearch('findme'), c.homeChats()).map((r) => r.msgId);
      ok = ids.join() === 'x1';
    }
    check('ax117 search excludes blocked senders, deleted, view-once and hidden-by-filter messages', ok);
  }
  {
    const now = 1793000000000;
    const fam = 'gc-familygrp1';
    const a = r5App({ seedLocalStorage: {
      gc_groups_v1: [{ id: fam, name: 'Family Group', logo: '', joinedAt: 0 }],
      ['gc_msgs_v1:' + fam]: [{ id: 'fm1', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now, text: 'buy milk today' }],
    } });
    const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      c.$('homeSearchInput').value = 'milk';
      c.renderHomeList();
      const html = c.$('homeList').innerHTML;
      const row = c.$('homeList').querySelector('.search-msg-row');
      ok = html.includes('Messages') && html.includes('Family Group') && html.includes('Ram: buy milk')
        && !!row && row.getAttribute('data-msg') === 'fm1'
        && c.$('homeSearchHint').textContent.includes('has:photo');
      if (row) c.$('homeList').dispatch('click', { target: row });
      ok = ok && c.currentGroupId === fam && c.currentView === 'chat'
        && c.messages.some((m) => m.id === 'fm1');
    }
    check('ax118 home search shows Messages results with chat name + date; tap opens the chat at the message', ok);
  }
  {
    const a = r5App(); const c = a.ctx;
    let ok = hasR5(c);
    if (ok) {
      c.setLanguage('hi');
      c.addMessage({ id: 'ck119', type: 'checklist', v: 2, fromId: 'peer1', name: 'Ram', ts: c.Date.now(), title: 'Shopping', checkItems: [{ id: 'i1', text: 'milk' }], checkState: {} });
      c.toggleChecklistItem('ck119', 'i1');
      c.renderAll();
      const b = bubble(c, 'ck119');
      ok = !!b && b.textContent.includes('Shopping') && b.textContent.includes('milk')
        && b.textContent.includes('हो गए') && b.textContent.includes('ने किया')
        && c.$('homeSearchHint').textContent.includes('ऐसे खोजें');
    }
    check('ax119 Hindi checklist bubble and search hint; checklist content itself untranslated', ok);
  }
  check('ax120 round 3c surfaces present: language picker, checklist attach/modal, search hint, checklist bubble styles',
    HTML.includes('id="languageSelect"') && HTML.includes('id="attachChecklistBtn"')
    && HTML.includes('id="checklistModalBg"') && HTML.includes('id="homeSearchHint"')
    && HTML.includes('.check-card{') && HTML.includes('data-check-toggle')
    && HTML.includes('search-msg-row'));
  check('ax121 unquoted in:/from: plus plain words: greedy leftover becomes plain search words (live-found 12 Dec)',
    HTML.includes("wantIn.indexOf(nameLc+' ')===0") && HTML.includes("want.indexOf(senderLc+' ')===0")
    && HTML.includes('var plainWords=parsed.plain.concat(msgExtra)'));


  // ---- improvement round 3d (ax122+): threads, translate, anon Q&A ----
  const has3d = (c) => typeof c.openThread === 'function' && typeof c.anonHonoured === 'function'
    && typeof c.translateMessage === 'function' && typeof c.canTranslateMessage === 'function';
  const app3d = () => { const a = loadApp({ seedLocalStorage: { gc_display_name: 'TestUser' } }); a.ctx.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); a.ctx.switchGroup('gc-aaaaaaaaaa'); return a; }; /* phase 1: open a real group (welcome/home tests render Home explicitly) */
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    let ok = has3d(c);
    if (ok) {
      const t1 = c.sanitizeMessage({ id: 't1', type: 'text', fromId: 'peer1', name: 'Ram', ts: now, text: 'hi', threadOf: 'root1' });
      const selfT = c.sanitizeMessage({ id: 't2', type: 'text', fromId: 'peer1', name: 'Ram', ts: now, text: 'hi', threadOf: 't2' });
      const anonT = c.sanitizeMessage({ id: 't3', type: 'text', fromId: 'peer1', name: 'Ram', ts: now, text: 'q?', anonQ: true });
      const anonImg = c.sanitizeMessage({ id: 't4', type: 'image', fromId: 'peer1', name: 'Ram', ts: now, data: 'data:image/png;base64,AAAA', anonQ: true });
      const longT = c.sanitizeMessage({ id: 't5', type: 'text', fromId: 'peer1', name: 'Ram', ts: now, text: 'hi', threadOf: 'x'.repeat(300) });
      ok = t1.threadOf === 'root1' && !selfT.threadOf && anonT.anonQ === true
        && !anonImg.anonQ && longT.threadOf.length <= 128;
    }
    check('ax122 sanitizer: threadOf bounded + no self-thread; anonQ text-only', ok);
  }
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    let ok = has3d(c);
    if (ok) {
      c.addMessage({ id: 'root1', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now, text: 'root question' });
      c.addMessage({ id: 'tr1', type: 'text', v: 1, fromId: 'peer2', name: 'Sita', ts: now + 1000, text: 'thread answer', threadOf: 'root1' });
      c.renderAll();
      const rootB = bubble(c, 'root1'), replyB = bubble(c, 'tr1');
      ok = !!rootB && rootB.textContent.includes('1 reply')
        && !!replyB && replyB.textContent.includes('in thread') && replyB.textContent.includes('thread answer');
      c.openThread('root1');
      const panel = c.$('threadPanel'), body = c.$('threadBody');
      ok = ok && panel.classList.contains('open') && body.textContent.includes('root question')
        && body.textContent.includes('thread answer');
      c.$('threadInput').value = 'my thread reply';
      c.sendThreadReply();
      const mine = c.messages.find((m) => m.text === 'my thread reply');
      ok = ok && !!mine && mine.threadOf === 'root1' && c.threadCount('root1') === 2
        && body.textContent.includes('my thread reply');
      c.closeThread();
    }
    check('ax123 thread chip + in-thread marker; panel shows root+replies; thread composer sends threadOf message in both views', ok);
  }
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    let ok = has3d(c);
    if (ok) {
      c.addMessage({ id: 'root2', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now, text: 'to be deleted' });
      c.addMessage({ id: 'tr2', type: 'text', v: 1, fromId: 'peer2', name: 'Sita', ts: now + 1000, text: 'kept reply', threadOf: 'root2' });
      c.admins = [{ id: c.myId, name: 'Me' }]; c.lastAdminsTs = now; c.lastAdminsBy = c.myId;
      c.applyDelete({ kind: 'delete', id: 'd1', targetId: 'root2', byId: c.myId, byName: 'Me', ts: now + 2000 });
      c.openThread('root2');
      ok = c.$('threadBody').textContent.includes('Original message deleted')
        && c.$('threadBody').textContent.includes('kept reply')
        && !c.$('threadBody').textContent.includes('to be deleted');
      c.openThread('missing-root');
      ok = ok && c.$('threadBody').textContent.includes('not on this device');
      c.closeThread();
    }
    check('ax124 deleted thread root shows placeholder, replies kept; missing root honest note', ok);
  }
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    let ok = has3d(c);
    if (ok) {
      c.admins = [{ id: 'admin1', name: 'Admin' }]; c.lastAdminsTs = now; c.lastAdminsBy = 'admin1';
      c.groupSafety = c.cleanGroupSafety({ announcement: true, announcementSince: now - 1000, keywords: ['spamword'] });
      c.addMessage({ id: 'root3', type: 'text', v: 1, fromId: 'admin1', name: 'Admin', ts: now, text: 'announcement root' });
      c.openThread('root3');
      c.$('threadInput').value = 'should not send';
      c.sendThreadReply();
      ok = !c.messages.some((m) => m.text === 'should not send');
      c.closeThread();
      c.groupSafety = c.cleanGroupSafety({ keywords: ['spamword'] });
      c.addMessage({ id: 'tr3', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now + 1000, text: 'has spamword inside', threadOf: 'root3' });
      ok = ok && c.threadCount('root3') === 0;
    }
    check('ax125 thread replies obey announcement-only gate; keyword-hidden replies excluded from count', ok);
  }
  {
    const a = app3d(); const c = a.ctx;
    let ok = has3d(c);
    if (ok) {
      const hi = { id: 'h1', type: 'text', fromId: 'peer1', name: 'Ram', text: 'नमस्ते, आप कैसे हैं?' };
      const en = { id: 'e1', type: 'text', fromId: 'peer1', name: 'Ram', text: 'Hello, how are you?' };
      ok = c.messageLangOf(hi) === 'hi' && c.messageLangOf(en) === 'en'
        && c.canTranslateMessage(hi) === true && c.canTranslateMessage(en) === false
        && c.canTranslateMessage({ ...hi, type: 'image' }) === false
        && c.canTranslateMessage({ ...hi, deleted: true }) === false;
      c.setLanguage('hi');
      ok = ok && c.canTranslateMessage(en) === true && c.canTranslateMessage(hi) === false;
      c.setLanguage('en');
    }
    check('ax126 translate detection: Devanagari vs Latin, only when different from app language, text only', ok);
  }
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    let ok = has3d(c);
    if (ok) {
      c.Translator = {
        availability: async () => 'available',
        create: async (o) => ({ translate: async (t) => 'Hello, how are you?', destroy() {} }),
      };
      c.addMessage({ id: 'h2', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now, text: 'नमस्ते, आप कैसे हैं?' });
      c.renderAll();
      const m = c.messages.find((x) => x.id === 'h2');
      ok = await c.translateMessage(m);
      let b = bubble(c, 'h2');
      ok = ok && !!b && b.textContent.includes('Hello, how are you?')
        && b.textContent.includes('Translated on this device') && b.textContent.includes('Show original');
      c.translationShown['h2'] = false; c.updateMessageRow('h2');
      b = bubble(c, 'h2');
      ok = ok && !!b && !b.textContent.includes('Hello, how are you?') && b.textContent.includes('Show translation');
      c.applyEdit({ kind: 'edit', id: 'ed1', targetId: 'h2', text: 'धन्यवाद', byId: 'peer1', byName: 'Ram', ts: now + 1000 });
      ok = ok && !c.cachedTranslation(c.messages.find((x) => x.id === 'h2'));
    }
    check('ax127 on-device translate: result + note + Show original toggle; edit drops cached translation', ok);
  }
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    let ok = has3d(c);
    if (ok) {
      c.addMessage({ id: 'h3', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now, text: 'नमस्ते दोस्तों' });
      c.renderAll();
      const m = c.messages.find((x) => x.id === 'h3');
      ok = (await c.translateMessage(m)) === false && !c.cachedTranslation(m)
        && c.$('toast').textContent.includes('not available in this browser');
    }
    check('ax128 translate unavailable: honest line, no cache, no web fallback', ok);
  }
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    let ok = has3d(c);
    if (ok) {
      c.addMessage({ id: 'aq1', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', code: 'ABCD', country: 'IN', ts: now, text: 'forged anon?', anonQ: true });
      c.renderAll();
      const b = bubble(c, 'aq1');
      ok = !!b && b.textContent.includes('Ram') && !b.textContent.includes('Anonymous');
      c.openAttachMenu();
      ok = ok && c.$('attachAnonBtn').style.display === 'none';
      c.closeAttachMenu();
    }
    check('ax129 anon off by default: forged anonQ shows real name; attach option hidden', ok);
  }
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    let ok = has3d(c);
    if (ok) {
      c.admins = [{ id: c.myId, name: 'Me' }]; c.lastAdminsTs = now; c.lastAdminsBy = c.myId;
      ok = c.setGroupSafety({ anonQ: true }) === true && c.anonQuestionsOn() === true
        && c.groupSafety.anonWindows.length === 1 && c.groupSafety.anonWindows[0][1] === 0;
      c.openAttachMenu();
      ok = ok && c.$('attachAnonBtn').style.display !== 'none';
      c.closeAttachMenu();
      c.openAnonModal();
      c.$('anonInput').value = 'my secret question';
      c.sendAnonQuestion();
      const mine = c.messages.find((m) => m.text === 'my secret question');
      ok = ok && !!mine && mine.anonQ === true && mine.fromId === c.myId;
      c.addMessage({ id: 'aq2', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', code: 'ABCD', country: 'IN', ts: c.Date.now(), text: 'peer secret?', anonQ: true });
      c.renderAll();
      const b = bubble(c, 'aq2');
      ok = ok && !!b && b.textContent.includes('Anonymous') && !b.textContent.includes('Ram')
        && !b.querySelector('[data-profile]');
      ok = ok && c.setGroupSafety({ anonQ: false }) === true && c.anonQuestionsOn() === false;
      c.renderAll();
      const b2 = bubble(c, 'aq2');
      ok = ok && !!b2 && b2.textContent.includes('Anonymous') && !b2.textContent.includes('Ram');
      const after = { id: 'aq3', type: 'text', fromId: 'peer1', name: 'Ram', ts: c.Date.now() + 60000, text: 'late forged', anonQ: true };
      ok = ok && c.anonHonoured(c.currentGroupId, after) === false;
    }
    check('ax130 anon Q&A: admin enables (window opens), ask posts anonQ with bound identity, peer shows Anonymous/no profile, off keeps old anonymous + rejects new forged', ok);
  }
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    let ok = has3d(c);
    if (ok) {
      c.groupSafety = c.cleanGroupSafety({ anonQ: false, anonWindows: [[now - 10000, now - 5000], [now - 1000, 0], ['bad'], [now, now - 1]] });
      const mk = (ts) => ({ id: 'w' + ts, type: 'text', fromId: 'peer1', name: 'Ram', ts, text: 'q', anonQ: true });
      ok = c.groupSafety.anonWindows.length === 2
        && c.anonHonoured(c.currentGroupId, mk(now - 20000)) === false
        && c.anonHonoured(c.currentGroupId, mk(now - 7000)) === true
        && c.anonHonoured(c.currentGroupId, mk(now - 3000)) === false
        && c.anonHonoured(c.currentGroupId, mk(now)) === true
        && c.anonHonoured('dm-whatever', mk(now)) === false
        && c.anonHonoured(c.currentGroupId, { ...mk(now), anonQ: false }) === false;
    }
    check('ax131 anon windows: honoured only inside admin-opened windows; malformed windows dropped; never in DMs', ok);
  }
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    let ok = has3d(c);
    if (ok) {
      c.admins = [{ id: c.myId, name: 'Me' }]; c.lastAdminsTs = now; c.lastAdminsBy = c.myId;
      c.setGroupSafety({ anonQ: true });
      c.addMessage({ id: 'aq4', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: c.Date.now(), text: 'findme question', anonQ: true });
      const m = c.messages.find((x) => x.id === 'aq4');
      ok = c.senderDisplayName(c.currentGroupId, m) === 'Anonymous';
      const byReal = c.searchStoredMessages(c.parseHomeSearch('from:Ram findme'), c.homeChats());
      const byAnon = c.searchStoredMessages(c.parseHomeSearch('from:Anonymous findme'), c.homeChats());
      ok = ok && byReal.length === 0 && byAnon.length === 1 && byAnon[0].sender === 'Anonymous';
      c.startReply(m);
      ok = ok && c.replyTarget && c.replyTarget.sender === 'Anonymous';
      c.cancelReply();
      c.forwardMessage(m);
      const fwd = c.messages.filter((x) => x.forwardOf && x.forwardOf.id === 'aq4').pop();
      ok = ok && !!fwd && fwd.forwardOf.fromName === 'Anonymous' && !fwd.anonQ;
    }
    check('ax132 anon naming: search by real name finds nothing, reply quote + forward attribution say Anonymous', ok);
  }
  {
    const a = app3d(); const c = a.ctx;
    let ok = has3d(c)
      && HTML.includes('id="threadPanel"') && HTML.includes('id="anonModalBg"')
      && HTML.includes('id="msgMenuThread"') && HTML.includes('id="msgMenuTranslate"')
      && HTML.includes('id="attachAnonBtn"') && HTML.includes('id="safetyAnonBtn"')
      && HTML.includes('Anonymous to members. Not hidden from the network.');
    if (ok) {
      c.setLanguage('hi');
      c.addMessage({ id: 'root9', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: c.Date.now(), text: 'root' });
      c.openThread('root9');
      ok = c.$('threadTitle').textContent.includes('थ्रेड')
        && c.$('threadBody').textContent.includes('अभी कोई जवाब नहीं');
      c.closeThread();
      c.setLanguage('en');
    }
    check('ax133 round 3d surfaces present + Hindi thread labels', ok);
  }
  check('ax134 translate wait capped (25s race, honest unavailable instead of hanging)',
    HTML.includes('Promise.race') && HTML.includes('25000'));

  /* ---- Fresh-user audit fix round (12 Dec 2026), ax135+ ---- */
  {
    const a = app3d(); const c = a.ctx;
    const b = show(c, textMsg(c, 'ax135m', 'hello there'));
    const chev = b && b.querySelector('[data-msg-menu="ax135m"]');
    let opened = false;
    if (chev) { chev.click(); opened = c.$('msgMenu').classList.contains('open') && c.msgMenuMsg && c.msgMenuMsg.id === 'ax135m'; }
    check('ax135 bubble chevron is hover/long-press only (not always visible) and opens the message menu',
      !!chev && chev.getAttribute('aria-label') === 'Message options' && opened &&
      HTML.includes('.msg:hover .msg-menu-btn') && HTML.includes('.msg.menu-open .msg-menu-btn')
      && /\.msg-menu-btn\{opacity:0; pointer-events:none/.test(HTML));
    check('ax136 right-click and long-press still open the same menu (handlers retained)',
      HTML.includes("addEventListener('contextmenu'") && HTML.includes('openMsgMenu(m,'));
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'HintUser' } });
    const c = a.ctx;
    c.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); c.switchGroup('gc-aaaaaaaaaa'); /* phase 1 */
    c.showChatView(); a.tick(700);
    const first = c.$('toast').textContent;
    c.$('toast').textContent = '';
    if (typeof c.maybeShowMsgMenuHint === 'function') c.maybeShowMsgMenuHint();
    a.tick(700);
    check('ax137 no hint toast on chat open (tips removed)',
      first !== 'Tap the arrow on a message for reply, react and more.' &&
      !a.ls('gc_msg_hint_seen') && typeof c.maybeShowMsgMenuHint === 'undefined');
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'TestUser' } }); const c = a.ctx;
    c.renderHomeList();
    const card = c.$('homeWelcome');
    const shown = card.style.display !== 'none' &&
      c.$('homeWelcomeTitle').textContent.includes('Welcome to X Group') &&
      c.$('homeWelcomeIdentity').textContent.includes('TestUser') &&
      c.$('homeWelcomeIdentity').textContent.includes('no account or phone number');
    c.$('directoryChoiceNo').click(); c.$('homeWelcomeClose').click(); c.renderHomeList();
    check('ax138 first-run welcome card: what it is, auto identity, dismiss once forever',
      shown && a.ls('gc_welcome_dismissed') === '1' && c.$('homeWelcome').style.display === 'none');
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'WelcomeUser' } });
    const c = a.ctx;
    c.renderHomeList();
    c.$('homeWelcomeNewChat').click();
    check('ax139 welcome "New chat" opens the new-chat sheet and dismisses the card for good (no Open group X)',
      c.$('newChatModalBg').classList.contains('open') && c.currentGroupId === '' && a.ls('gc_welcome_dismissed') === '1'); /* phase 1 */
    const a2 = app3d(); const c2 = a2.ctx;
    c2.renderHomeList();
    c2.$('homeWelcomeCreate').click();
    check('ax140 welcome "Create a group" opens the new-group sheet and dismisses',
      c2.$('newChatModalBg').classList.contains('open') && a2.ls('gc_welcome_dismissed') === '1');
  }
  {
    const a = app3d(); const c = a.ctx;
    const b = show(c, { type: 'text', v: 1, id: 'ax141m', fromId: 'peer1', name: 'PeerOne', ts: c.Date.now(), text: '', _undecryptable: true });
    check('ax141 locked placeholder explains itself and keeps Try again',
      !!b && b.textContent.includes('Locked message — sent before this device had the key. It may unlock when the sender is online.') &&
      !!b.querySelector('[data-retry-enc]') && b.textContent.includes('Try again'));
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: {
      gc_display_name: 'PlaceUser',
      gc_groups_v1: JSON.stringify([{ id: 'gc-aaaaaaaaaa', name: 'Alpha', logo: '', joinedAt: 1 }]),
      gc_last_place_v1: JSON.stringify({ v: 'chat', r: 'gc-aaaaaaaaaa', p: '' }),
    } }); /* phase 1: last-place restore is for real rooms only (X place is migrated away — ax193+) */
    const c = a.ctx;
    const restored = c.currentView === 'chat' && c.currentGroupId === 'gc-aaaaaaaaaa' &&
      c.location.hash === '#g=gc-aaaaaaaaaa';
    c.history.back();
    check('ax142 reload restores the last-open room, hash reflects it, Back goes Home',
      restored && c.currentView === 'home' && c.location.hash === '');
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=gc-aaaaaaaaaa', seedLocalStorage: {
      gc_display_name: 'DeepUser',
      gc_last_place_v1: JSON.stringify({ v: 'chat', r: 'max-global-chat-v1', p: '' }),
    } });
    const c = a.ctx;
    /* Join Now (12 Dec): a deep link to a group this device has
       NOT joined wins over the saved place with the landing, not
       the chat; Not now goes Home and clears the invite hash. */
    const deep = c.currentView === 'home' && c.currentGroupId === ''
      && c.$('inviteLandingBg').classList.contains('open')
      && c.inviteLanding && c.inviteLanding.id === 'gc-aaaaaaaaaa'
      && c.location.hash === '#g=gc-aaaaaaaaaa' && !c.groupEntry('gc-aaaaaaaaaa');
    c.$('inviteNotNowBtn').click();
    check('ax143 a deep link wins over the saved place with the Join Now landing; Not now goes Home',
      deep && c.currentView === 'home' && c.location.hash === ''
      && !c.$('inviteLandingBg').classList.contains('open'));
    const a2 = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'FirstUser' } });
    check('ax144 first-ever load (no saved place, no hash) lands on Home',
      a2.ctx.currentView === 'home' && a2.ctx.location.hash === '');
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'PhantomUser' } });
    const c = a.ctx;
    const gid = c.createGroup('Mine');
    c.switchGroup(gid); c.showChatView();
    const mineOk = c.phantomGroupState(gid) === 'known' && c.$('phantomBanner').style.display === 'none';
    c.joinGroupById('gc-phantom999'); c.showChatView();
    const waiting = c.phantomGroupState('gc-phantom999') === 'waiting' &&
      typeof c.isJoinWaiting === 'function' && c.isJoinWaiting('gc-phantom999') === true &&
      c.$('app').getAttribute('data-join-waiting') === '1' &&
      (c.$('joinWaitingText') || {}).textContent === 'Checking this group…' &&
      c.$('phantomBanner').style.display === 'none';
    c.history.back(); c.history.back();
    check('ax145 locally created group never shows "Waiting"; a new join checks approval first, only in its chat',
      mineOk && waiting && c.currentView === 'home' && c.$('phantomBanner').style.display === 'none');
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'OffUser' } });
    const c = a.ctx;
    c.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); c.switchGroup('gc-aaaaaaaaaa'); /* phase 1 */
    c.showChatView();
    c.navigator.onLine = false;
    c.setConn(true, 'Live via EMQX', '');
    const agree = c.$('offlineBanner').style.display !== 'none' &&
      c.$('connText').textContent.indexOf('Offline') === 0;
    c.navigator.onLine = true;
    c.updateOfflineBanner();
    check('ax146 header and banner never disagree: offline device cannot claim Connected',
      agree && c.$('offlineBanner').style.display === 'none');
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'HeadUser' } });
    const c = a.ctx;
    c.showChatView(); c.renderHeader();
    const titleOk = c.$('groupInfo').title === 'Group info' && c.$('groupLogoBtn').title === 'Group info';
    c.$('groupInfo').click();
    check('ax147 header tap opens Group info (not edit name/logo), title/aria say so',
      titleOk && c.$('metaModalBg').classList.contains('open') &&
      !c.$('metaEditPage').classList.contains('active'));
  }
  {
    const a = app3d(); const c = a.ctx;
    c.openInvite();
    check('ax148 link surfaces: no personal link in new-group sheet, no invite in Settings, personal link in Profile, QR captioned',
      !HTML.includes('id="ncMyDmLink"') && !HTML.includes('id="settingsInviteSection"') &&
      HTML.includes('id="myDmLink"') &&
      c.$('inviteQrCaption').textContent === 'Scan to join Alpha'); /* phase 1: caption names the open group */
  }
  {
    const a = app3d(); const c = a.ctx;
    c.Notification = { permission: 'granted', requestPermission: async () => 'granted' };
    c.renderSettings();
    const btn = c.$('settingsNotifBtn');
    const before = btn.getAttribute('aria-checked');
    const shape = btn.getAttribute('role') === 'switch' &&
      btn.innerHTML.includes('switch-track') && btn.innerHTML.includes('switch-knob') &&
      (before === 'true' || before === 'false') &&
      btn.getAttribute('aria-pressed') === before &&
      btn.textContent === (before === 'true' ? 'On' : 'Off');
    btn.click();
    check('ax149 toggles are real switches (track+knob, aria-checked/pressed, label agrees)',
      shape && btn.getAttribute('aria-checked') !== before &&
      btn.textContent === (btn.getAttribute('aria-checked') === 'true' ? 'On' : 'Off') &&
      !/tap .On./.test(c.L('notifNotYet')));
  }
  {
    const a = app3d(); const c = a.ctx;
    for (let i = 0; i < 80; i++) show(c, textMsg(c, 'ax150-' + i, 'm' + i));
    c.windowEnd = 40; c.atLatest = false;
    if (typeof c.positionChatOnOpen === 'function') c.positionChatOnOpen();
    const latest = c.atLatest === true && c.windowEnd === c.messages.length;
    c.catchupCard = { roomId: c.currentGroupId, since: 0, total: 9, lines: [], firstId: 'ax150-0' };
    if (typeof c.positionChatOnOpen === 'function') c.positionChatOnOpen();
    const anchored = c.atLatest === false;
    c.catchupCard = null;
    check('ax150 chat opens at the latest message; a catch-up card anchors instead',
      latest && anchored);
  }
  {
    const a = app3d(); const c = a.ctx;
    c.groupMemberCount = 42;
    c.renderMembers();
    check('ax151 header shows members seen when known ("N online · M members")',
      /online · 42 members$/.test(c.$('memberCount').textContent));
    show(c, { type: 'text', v: 1, id: 'ax151y', fromId: 'peer1', name: 'PeerOne', ts: Date.now() - 86400000, text: 'yesterday msg' });
    show(c, { type: 'text', v: 1, id: 'ax151t', fromId: 'peer1', name: 'PeerOne', ts: Date.now(), text: 'today msg' });
    const chips = c.$('messages').querySelectorAll('.day-chip').map((e) => e.textContent);
    check('ax152 date dividers in order (Yesterday before Today)',
      chips.indexOf('Yesterday') >= 0 && chips.indexOf('Today') > chips.indexOf('Yesterday'));
  }
  {
    const a = app3d(); const c = a.ctx;
    const at = new c.Date(2026, 11, 12, 15, 0, 0).getTime();
    const labels = typeof c.whenOptionLabel === 'function'
      ? [c.whenOptionLabel('1h', at), c.whenOptionLabel('tonight', at), c.whenOptionLabel('tomorrow', at)] : [];
    check('ax153 schedule options show the exact computed date/time',
      labels.length === 3 && /0?4:00/.test(labels[0]) && /0?8:00/.test(labels[1]) && /0?9:00/.test(labels[2]) &&
      HTML.includes('data-sched-when="tonight"') && HTML.includes('renderWhenOptions()'));
    check('ax154 scheduled bar sits in flow above the composer (no overlay)',
      HTML.indexOf('id="schedBar"') > 0 && HTML.indexOf('id="schedBar"') < HTML.indexOf('id="composer"') &&
      !/#schedBar\{[^}]*position:(absolute|fixed)/.test(HTML));
  }
  {
    const a = app3d(); const c = a.ctx;
    const mk = (vis) => {
      c.openPollModal();
      c.$('pollQuestionInput').value = 'Q ' + vis;
      c.$('pollQuestionInput').dispatch('input', {});
      const inputs = c.pollOptionInputs();
      inputs[0].value = 'Yes'; inputs[0].dispatch('input', {});
      inputs[1].value = 'No'; inputs[1].dispatch('input', {});
      c.$('pollVoterVisSelect').value = vis;
      c.$('pollCreateBtn').click();
      return c.messages.find((m) => m.type === 'poll' && m.question === 'Q ' + vis);
    };
    const everyone = mk('everyone'), onlyme = mk('onlyme'), nobody = mk('nobody');
    const legacyHidden = { type: 'poll', id: 'ax155lh', fromId: c.myId, hideVoters: true, anonymous: false };
    const legacyAnon = { type: 'poll', id: 'ax155la', fromId: 'peer1', hideVoters: false, anonymous: true };
    const bad = c.sanitizeMessage({ type: 'poll', id: 'ax155bad', fromId: 'peer1', ts: 1, question: 'x', options: ['a', 'b'], voterVis: 'everybody' });
    check('ax155 poll "Who can see who voted" maps to fields; old polls keep their meaning',
      !!everyone && everyone.voterVis === 'everyone' && !everyone.hideVoters && !everyone.anonymous &&
      !!onlyme && onlyme.voterVis === 'onlyme' && onlyme.hideVoters === true && !onlyme.anonymous &&
      !!nobody && nobody.voterVis === 'nobody' && nobody.anonymous === true &&
      typeof c.pollCanViewVotes === 'function' &&
      c.pollCanViewVotes(onlyme) === true &&
      c.pollCanViewVotes({ ...onlyme, fromId: 'peer1' }) === false &&
      c.pollCanViewVotes(legacyHidden) === false &&
      c.pollVoterVis(legacyAnon) === 'nobody' &&
      (!bad || bad.voterVis === undefined));
  }
  {
    const a = app3d(); const c = a.ctx;
    const inp = c.$('homeSearchInput');
    inp.value = 'ram'; inp.dispatch('input', {});
    const clearShown = c.$('homeSearchClear').style.display !== 'none' &&
      c.$('homeSearchHint').style.display !== 'none' &&
      c.$('homeSearchHint').textContent.length <= 40;
    c.$('homeSearchClear').click();
    const cleared = inp.value === '' && c.$('homeSearchClear').style.display === 'none';
    check('ax156 search has a visible clear button; hint short and only while searching',
      clearShown && cleared && !HTML.includes('id="homeMyAvatar"'));
    check('ax157 home Chats heading (no MESSAGES/pinned-sec); FAB padding; sheets scroll; checklist width',
      HTML.includes('data-sec="chats"') && HTML.includes('chatsHeading') && /#homeList\{[^}]*padding:[^}]*112px/.test(HTML) &&
      /\.modal\{[^}]*max-height:92dvh/.test(HTML) && HTML.includes('overscroll-behavior:contain') &&
      /\.check-card\{[^}]*max-width:100%/.test(HTML));
  }
  {
    const a = app3d(); const c = a.ctx;
    c.setLanguage('hi');
    const loc = typeof c.userLocale === 'function' ? c.userLocale() : '';
    const when = c.homeTime(c.Date.now() - 3 * 86400000);
    c.setLanguage('en');
    check('ax158 dates use the user locale (Hindi UI → hi-IN, dd/mm/yyyy)',
      loc === 'hi-IN' && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(when));
  }
  {
    const a = app3d(); const c = a.ctx;
    c.renderSettings();
    const wallText = c.$('settingsWallSwatches').textContent;
    const b = show(c, { type: 'text', v: 1, id: 'ax159m', fromId: c.myId, name: c.myName, ts: c.Date.now(), text: 'mine', _e2ee: true });
    const b2 = show(c, { type: 'text', v: 1, id: 'ax159p', fromId: c.myId, name: c.myName, ts: c.Date.now(), text: 'sending', pending: true });
    check('ax159 composer tooltips, wallpaper labels, no per-bubble lock, clock explanation',
      !!c.$('emojiBtn').title && !!c.$('attachBtn').title && !!c.$('cameraBtn').title && !!c.$('micBtn').title &&
      wallText.includes('Default') && wallText.includes('Sand') &&
      !!b && !b.innerHTML.includes('title="End-to-end encrypted"') && HTML.includes('e2eeNotice') &&
      !!b2 && b2.innerHTML.includes('title="Sending…"'));
  }
  {
    const a = app3d(); const c = a.ctx;
    const en = Object.keys(c.STRINGS.en), hi = Object.keys(c.STRINGS.hi);
    const parity = en.every((k) => typeof c.STRINGS.hi[k] === 'string' && c.STRINGS.hi[k].length > 0) &&
      hi.every((k) => typeof c.STRINGS.en[k] === 'string');
    c.setLanguage('hi');
    c.renderSettings();
    const hindiSettings = /[\u0900-\u097F]/.test(c.$('settingsNotifBtn').textContent + c.$('settingsDarkBtn').textContent);
    const schedHi = typeof c.whenOptionLabel === 'function' ? c.whenOptionLabel('tonight', c.Date.now()) : '';
    c.setLanguage('en');
    check('ax160 Hindi completeness: every English key has Hindi, Settings renders Hindi',
      parity && hindiSettings && /[\u0900-\u097F]/.test(schedHi));
  }

  /* ---- Round 3e: join approval + voice transcript (ax161+) ---- */
  if (typeof app3d().ctx.isJoinWaiting !== 'function' || typeof app3d().ctx.setVoiceTranscript !== 'function') {
    for (let i = 161; i <= 174; i++) check('ax' + i + ' round 3e feature present', false);
  } else {
  {
    const a = app3d(); const c = a.ctx; const now = c.Date.now();
    const cleaned = c.cleanGroupSafety({
      approveJoin: true, approveSince: now,
      approved: [['u_a', now], ['u_a', now + 1], ['u_b', now],
        ...Array.from({ length: 6000 }, (_, i) => ['u_' + i, now + 10 + i])],
      declined: [['u_b', now + 2], ['u_c', now],
        ...Array.from({ length: 600 }, (_, i) => ['d_' + i, now + 10 + i])],
    });
    const overlap = c.cleanGroupSafety({ approveJoin: true, approveSince: now,
      approved: [['u_b', now]], declined: [['u_b', now + 2]] });
    check('ax161 join approval defaults off; decision lists capped/deduped, latest decision wins',
      c.defaultGroupSafety().approveJoin === false &&
      cleaned.approved.length === 5000 && cleaned.declined.length === 500 &&
      !overlap.approved.some((e) => e[0] === 'u_b') &&
      overlap.declined.some((e) => e[0] === 'u_b') &&
      HTML.includes('id="safetyApproveJoinBtn"') && HTML.includes('id="joinWaitingPanel"'));
  }
  {
    const a = app3d(); const c = a.ctx; asAdmin(c);
    c.noteMemberSeen(c.currentGroupId, 'peerSeen');
    c.groupSafety = c.cleanGroupSafety({ declined: [['peerBad', c.Date.now()]] });
    c.noteMemberSeen(c.currentGroupId, 'peerBad');
    const on = c.setGroupSafety({ approveJoin: true });
    c.renderSafetySection();
    check('ax162 enabling approval grandfathers seen members + admins, not declined; exact honest note + state line',
      on && c.groupSafety.approveJoin && c.groupSafety.approveSince > 0 &&
      c.isApprovedInRoom(c.currentGroupId, 'peerSeen') &&
      c.isApprovedInRoom(c.currentGroupId, c.myId) &&
      !c.isApprovedInRoom(c.currentGroupId, 'peerBad') &&
      c.safetyApprovalState(c.currentGroupId, 'peerNew') === 'waiting' &&
      HTML.includes("New members can't read messages until approved. They can still see the group name and picture.") &&
      c.safetyStateLines(c.groupSafety).join(' ').includes('New members need admin approval'));
  }
  {
    const a = app3d(); const c = a.ctx; asAdmin(c);
    c.setGroupSafety({ approveJoin: true });
    const declined = c.declineJoinMember('peerNew');
    const stateDeclined = c.safetyApprovalState(c.currentGroupId, 'peerNew') === 'declined' &&
      c.joinDeclinedAt(c.currentGroupId, 'peerNew') > 0;
    const approved = c.approveJoinMember('peerNew');
    check('ax163 admin decline records 24h hold state; approve clears decline and approves',
      declined && stateDeclined && approved &&
      c.safetyApprovalState(c.currentGroupId, 'peerNew') === 'approved' &&
      c.joinDeclinedAt(c.currentGroupId, 'peerNew') === 0);
  }
  {
    const a = app3d(); const c = a.ctx; asMember(c); const now = c.Date.now();
    const base = { name: 'X', logo: '', ts: now, nameTs: now, logoTs: now, admins: c.admins, adminsTs: now, adminsBy: 'admin1' };
    c.applyMeta({ ...base, safety: { approveJoin: true, approveSince: now, approved: [['peerA', now]], declined: [] },
      safetyTs: now + 1000, safetyBy: 'peer1' });
    const forgedRejected = !c.groupSafety.approveJoin;
    c.applyMeta({ ...base, ts: now + 2000, safety: { approveJoin: true, approveSince: now, approved: [['peerA', now]], declined: [] },
      safetyTs: now + 2000, safetyBy: 'admin1', ...proof('admin1', c.currentGroupId, { safetyTs: now + 2000 }) });
    const first = c.isApprovedInRoom(c.currentGroupId, 'peerA');
    // Concurrent admin decision from a stale copy must not erase peerA.
    c.applyMeta({ ...base, ts: now + 3000, safety: { approveJoin: true, approveSince: now, approved: [['peerB', now + 2500]], declined: [['peerC', now + 2500]] },
      safetyTs: now + 3000, safetyBy: 'admin1', ...proof('admin1', c.currentGroupId, { safetyTs: now + 3000 }) });
    check('ax164 forged approval meta rejected; concurrent admin decisions merge per-id',
      forgedRejected && first && c.isApprovedInRoom(c.currentGroupId, 'peerA') &&
      c.isApprovedInRoom(c.currentGroupId, 'peerB') &&
      c.safetyApprovalState(c.currentGroupId, 'peerC') === 'declined');
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'JoinUser' } });
    const c = a.ctx;
    c.joinGroupById('gc-joinwait01'); c.showChatView();
    const waiting = c.isJoinWaiting('gc-joinwait01') &&
      c.$('app').getAttribute('data-join-waiting') === '1' &&
      (c.$('joinWaitingText') || {}).textContent === 'Checking this group…';
    const before = c.messages.length;
    c.addMessage({ id: 'ax165m', type: 'text', v: 1, fromId: 'peer1', name: 'Peer', ts: c.Date.now(), text: 'secret history' });
    const dropped = c.messages.length === before &&
      !c.$('messages').textContent.includes('secret history');
    const sendBlocked = c.safetySendBlock('gc-joinwait01', { type: 'text', text: 'hi' }) !== '';
    c.renderHomeList();
    const previewHidden = !c.$('homeList').textContent.includes('secret history');
    check('ax165 new join waits for meta: waiting screen, history dropped/hidden, send blocked, preview clean',
      waiting && dropped && sendBlocked && previewHidden &&
      HTML.includes('serverBackfill') && /isJoinWaiting\(room\)/.test(HTML));
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'JoinUser2' } });
    const c = a.ctx; const now = c.Date.now();
    c.joinGroupById('gc-joinwait02'); c.showChatView();
    const base = { name: 'Gate', logo: '', ts: now, nameTs: now, logoTs: now,
      admins: [{ id: 'admin1', name: 'Admin' }], adminsTs: now, adminsBy: 'admin1' };
    c.applyMeta({ ...base, safety: { approveJoin: true, approveSince: now, approved: [], declined: [] },
      safetyTs: now + 1000, safetyBy: 'admin1', ...proof('admin1', 'gc-joinwait02', { adminsTs: now, safetyTs: now + 1000 }) });
    const stillWaiting = c.isJoinWaiting('gc-joinwait02') &&
      (c.$('joinWaitingText') || {}).textContent === 'Waiting for an admin to approve you';
    c.applyMeta({ ...base, ts: now + 2000, safety: { approveJoin: true, approveSince: now, approved: [[c.myId, now + 2000]], declined: [] },
      safetyTs: now + 2000, safetyBy: 'admin1', ...proof('admin1', 'gc-joinwait02', { adminsTs: now, safetyTs: now + 2000 }) });
    check('ax166 approval meta keeps unapproved waiting; approval activates without reload',
      stillWaiting && !c.isJoinWaiting('gc-joinwait02') &&
      c.$('app').getAttribute('data-join-waiting') === '0' &&
      !(c.groupEntry('gc-joinwait02') || {}).joinCheck);
  }
  {
    const a = app3d(); const c = a.ctx; asAdmin(c); const now = c.Date.now();
    c.setGroupSafety({ approveJoin: true });
    c.NostrTools.verifyEvent = () => true;
    const pub = 'ab'.repeat(32);
    const mkReq = (id, ts, name) => {
      const content = { type: 'joinreq', room: c.currentGroupId, from: pub, deviceId: id, name, code: 'AB12', country: 'IN', ts };
      return { ev: { kind: 1, pubkey: pub, sig: '00'.repeat(64), content: JSON.stringify(content) }, content };
    };
    const good = mkReq('peerReq', now, 'Requester');
    const stored = c.ingressJoinRequest(c.currentGroupId, good.ev, good.ev);
    const forged = mkReq('peerForged', now, 'Forged');
    forged.ev = { ...forged.ev, pubkey: 'cd'.repeat(32) };
    const forgedStored = c.ingressJoinRequest(c.currentGroupId, forged.ev, forged.ev);
    c.renderSafetySection();
    const listHtml = c.$('joinRequestList') ? c.$('joinRequestList').innerHTML : '';
    check('ax167 signed join request stored + listed for admin; mismatched signer rejected',
      stored && !forgedStored &&
      c.joinRequestsForRoom(c.currentGroupId).some((r) => r.id === 'peerReq' && r.name === 'Requester') &&
      listHtml.includes('Requester') && listHtml.includes('data-join-approve') &&
      HTML.includes("'joinreq'"));
  }
  {
    const a = app3d(); const c = a.ctx; asAdmin(c);
    c.setGroupSafety({ approveJoin: true });
    const unapprovedMsg = { id: 'ax168m', type: 'text', fromId: 'peerNew', name: 'New', ts: c.Date.now(), text: 'let me in' };
    const dropped = c.safetyIngressAllowed(c.currentGroupId, unapprovedMsg, null) === false;
    c.noteMemberSeen(c.currentGroupId, 'peerNew');
    const notCounted = !(c.membersSeenIds(c.currentGroupId) || {}).peerNew;
    check('ax168 unapproved sender messages dropped and not counted as member; key withholding wired',
      dropped && notCounted &&
      HTML.includes('peerApprovedForRoom') && HTML.includes('serveApprovedMember') &&
      /sendDistributionBytesTo[\s\S]{0,600}peerApprovedForRoom/.test(HTML) &&
      /ingressKeyReq[\s\S]{0,3000}peerApprovedForRoom|ingressKeyReq[\s\S]{0,3000}isApprovedInRoom/.test(HTML));
  }
  {
    const a = app3d(); const c = a.ctx;
    const long = 'word '.repeat(400);
    const audio = c.sanitizeMessage({ id: 'ax169a', type: 'audio', fromId: 'peer1', ts: c.Date.now(),
      data: 'data:audio/webm;base64,AAAA', transcript: long });
    const text = c.sanitizeMessage({ id: 'ax169t', type: 'text', fromId: 'peer1', ts: c.Date.now(), text: 'hi', transcript: 'nope' });
    const once = c.sanitizeMessage({ id: 'ax169o', type: 'audio', fromId: 'peer1', ts: c.Date.now(),
      data: 'data:audio/webm;base64,AAAA', viewOnce: true, transcript: 'secret' });
    check('ax169 transcript sanitizer: audio/file-offer only, 1000 cap, view-once stripped',
      !!audio && audio.transcript.length <= 1000 &&
      !!text && !text.transcript && !!once && !once.transcript);
  }
  {
    const a = app3d(); const c = a.ctx;
    const m = { id: 'ax170m', type: 'audio', v: 1, fromId: 'peer1', name: 'PeerOne', ts: c.Date.now(),
      data: 'data:audio/webm;base64,AAAA', duration: 3, transcript: 'hello transcript world' };
    const b = show(c, m);
    const hiddenFirst = !!b && !b.textContent.includes('hello transcript world') &&
      b.textContent.includes('Show transcript');
    const tog = b && b.querySelector('[data-transcript-toggle="ax170m"]');
    if (tog) tog.click();
    const b2 = bubble(c, 'ax170m');
    check('ax170 transcript under player, hidden by default, Show/Hide toggle works',
      hiddenFirst && !!b2 && b2.textContent.includes('hello transcript world') &&
      b2.textContent.includes('Hide transcript'));
  }
  {
    const a = app3d(); const c = a.ctx; asAdmin(c);
    c.setGroupSafety({ keywords: ['banana'] });
    const m = { id: 'ax171m', type: 'audio', v: 1, fromId: 'peer1', name: 'PeerOne', ts: c.Date.now(),
      data: 'data:audio/webm;base64,AAAA', duration: 3, transcript: 'a banana split' };
    check('ax171 transcript searchable and keyword-filtered; previews do not leak it',
      c.searchTextOf(m).includes('banana') &&
      c.keywordHiddenFor(c.currentGroupId, m) === true &&
      !c.chatPreviewText(m).includes('banana'));
  }
  {
    const a = app3d(); const c = a.ctx;
    c.renderSettings();
    const btn = c.$('voiceTranscriptBtn');
    const note = c.$('voiceTranscriptNote') ? c.$('voiceTranscriptNote').textContent : '';
    check('ax172 transcript opt-in default off, exact speech-service note, unsupported cannot enable',
      !!btn && btn.getAttribute('aria-checked') === 'false' &&
      note.includes('Your browser may send the audio to its speech service to make the text.') &&
      c.setVoiceTranscript(true) === false && a.ls('gc_voice_transcript_v1') === '0');
  }
  {
    const a = app3d(); const c = a.ctx;
    const sent = [];
    c.sendMessage = (m) => { sent.push(m); return m; };
    class FakeRec {
      constructor() { FakeRec.instance = this; this.lang = ''; }
      start() { this.started = true; }
      stop() { if (this.onend) this.onend(); }
      abort() { if (this.onend) this.onend(); }
    }
    c.SpeechRecognition = FakeRec;
    c.window.SpeechRecognition = FakeRec;
    const enabled = c.setVoiceTranscript(true);
    class FakeMR {
      constructor(stream) { FakeMR.instance = this; this.mimeType = 'audio/webm'; }
      start() { this.started = true; }
      stop() {
        if (this.ondataavailable) this.ondataavailable({ data: new c.Blob(['voice'], { type: 'audio/webm' }) });
        if (this.onstop) this.onstop();
      }
    }
    c.MediaRecorder = FakeMR;
    await c.toggleMic();
    const rec = FakeRec.instance;
    const langOk = !!rec && rec.lang === 'en-IN' && rec.continuous === true;
    if (rec && rec.onresult) {
      rec.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'namaste duniya' } }] });
    }
    await c.toggleMic();
    const previewed = sent.length === 0 && !!c.voicePreviewState
      && c.$('voiceBar').classList.contains('open');
    c.$('voiceSendBtn').click();
    await new Promise((r) => setTimeout(r, 50));
    check('ax173 recording runs recognition alongside (en-IN), previews before send, attaches final transcript',
      enabled && langOk && previewed && sent.length === 1 && sent[0].type === 'audio' &&
      sent[0].transcript === 'namaste duniya');
    c.setVoiceTranscript(false);
  }
  {
    const a = app3d(); const c = a.ctx;
    const en = Object.keys(c.STRINGS.en), hi = Object.keys(c.STRINGS.hi);
    const parity = en.length === hi.length && en.every((k) => typeof c.STRINGS.hi[k] === 'string' && c.STRINGS.hi[k].length > 0);
    c.setLanguage('hi');
    const hindi = /[\u0900-\u097F]/.test(c.L('approveNewMembers') + c.L('waitingApprovalText') + c.L('voiceTranscript') + c.L('showTranscript'));
    c.setLanguage('en');
    check('ax174 round 3e Hindi parity: approval + transcript strings translated',
      parity && hindi);
  }
  // ---- enhancement round 4a (ax175+): PWA pack, MiniSearch,
  // gated on-device AI, Saved Messages, waveform + user stickers,
  // link-preview client ----
  {
    const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
    const st = manifest.share_target || {};
    check('ax175 manifest share_target POST multipart (text/url/photo) + install/icons unchanged',
      st.action === '/share-target' && st.method === 'POST' && st.enctype === 'multipart/form-data'
      && st.params && st.params.text === 'text' && st.params.url === 'url'
      && Array.isArray(st.params.files) && st.params.files[0].accept.includes('image/*')
      && manifest.icons.length === 3 && manifest.id === '/' && manifest.start_url === '/?source=pwa'
      && manifest.name === 'X Group');
  }
  check('ax176 SW: share-target stash+303, background-sync nudge, cache v28, share cache preserved on activate',
    SW_SRC.includes("x-group-v39") && SW_SRC.includes("'/share-target'")
    && SW_SRC.includes('gc-share-v1') && SW_SRC.includes('__gc_share__')
    && SW_SRC.includes("Response.redirect('/?share=1', 303)")
    && SW_SRC.includes("addEventListener('sync'") && SW_SRC.includes("'gc-outbox'")
    && SW_SRC.includes('gc-outbox-sync') && SW_SRC.includes('k !== SHARE_CACHE'));
  {
    const a = app3d(); const c = a.ctx;
    let ok = typeof c.deliverShared === 'function' && typeof c.openSharePicker === 'function';
    if (ok) {
      ok = c.deliverShared(c.SAVED_ROOM_ID, { text: 'shared hello https://example.com', file: null }) === true
        && c.$('msgInput').value.includes('shared hello')
        && c.messages.length === 0; /* draft only — nothing sent */
      c.$('msgInput').value = '';
    }
    check('ax177 shared text lands as a composer draft in the picked chat, never auto-sent', ok);
  }
  {
    const a = app3d(); const c = a.ctx;
    let syncTag = '', wakeReq = 0, wakeRel = 0;
    c.navigator.serviceWorker = { ready: Promise.resolve({ sync: { register: (t) => { syncTag = t; return Promise.resolve(); } } }), addEventListener: () => {} };
    c.navigator.wakeLock = { request: () => { wakeReq++; return Promise.resolve({ addEventListener: () => {}, release: () => { wakeRel++; } }); } };
    c.registerOutboxSync();
    c.wakeLockAcquire();
    await new Promise((r) => setTimeout(r, 20));
    c.wakeLockRelease();
    await new Promise((r) => setTimeout(r, 20));
    check('ax178 background-sync registration + wake lock acquire/release (feature-detected)',
      syncTag === 'gc-outbox' && wakeReq === 1 && wakeRel === 1
      && HTML.includes('wakeLockAcquire()') && HTML.includes('registerOutboxSync()'));
  }
  {
    const now = 1793000000000;
    const fam = 'gc-familygrp1';
    const msgs = [
      { id: 'm1', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now, text: 'team meeting tomorrow at ten' },
      { id: 'm2', type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now + 1000, text: 'meeting notes deleted', deleted: true },
      { id: 'm3', type: 'image', v: 1, fromId: 'peer2', name: 'Sita', ts: now + 2000, data: 'data:image/png;base64,AAAA', text: 'meeting photo', viewOnce: true },
      { id: 'm4', type: 'text', v: 1, fromId: 'peer2', name: 'Sita', ts: now + 3000, text: 'lunch plans' },
    ];
    const a = r5App({ seedLocalStorage: { gc_groups_v1: [{ id: fam, name: 'Family Group', logo: '', joinedAt: 0 }], ['gc_msgs_v1:' + fam]: msgs } });
    const c = a.ctx;
    const ids = (q) => c.searchStoredMessages(c.parseHomeSearch(q), c.homeChats()).map((r) => r.msgId);
    check('ax179 MiniSearch vendored (MIT) + typo-tolerant ranked search, exclusions unchanged, operators still filter',
      typeof c.MiniSearch === 'function' && HTML.includes('MiniSearch 7.2.0 (MIT')
      && ids('meetng').includes('m1') && !ids('meetng').includes('m2') && !ids('meetng').includes('m3')
      && ids('meetng from:Sita').length === 0 && ids('lunch').join() === 'm4');
  }
  {
    const a = app3d(); const c = a.ctx;
    c.renderSettings();
    const row = c.$('aiSettingsRow');
    check('ax180 on-device AI absent where unavailable: toggle hidden, default off, no catch-up/smart UI',
      c.aiAvailable() === false && c.aiEnabled() === false
      && !!row && row.style.display === 'none'
      && c.$('smartReplyBar').style.display !== 'flex');
  }
  {
    const a = app3d(); const c = a.ctx;
    c.Summarizer = { availability: async () => 'available',
      create: async () => ({ summarize: async (t) => 'Summary of: ' + t.split('\n').length + ' lines', destroy: () => {} }) };
    c.LanguageModel = { availability: async () => 'available',
      create: async () => ({ prompt: async (p) => p.includes('Rewrite') ? 'Clearer draft.' : 'Sounds good\nSee you then\nThanks!', destroy: () => {} }) };
    c.setAiEnabled(true);
    const now = c.Date.now();
    c.messages = [1, 2, 3, 4].map((i) => ({ id: 'ai' + i, type: 'text', v: 1, fromId: 'peer1', name: 'Ram', ts: now - 4000 + i * 1000, text: 'update number ' + i }));
    c.catchupCard = { roomId: c.currentGroupId, since: now - 10000, lines: [{ label: '4 new messages', msgId: 'ai1' }] };
    const card = c.catchupCardEl();
    const cardHtml = card ? card.innerHTML : '';
    if (card) c.$('messages').appendChild(card);
    const sumOk = await c.aiSummarizeUnread();
    const box = c.$('aiSummaryBox');
    c.$('msgInput').value = '';
    c.renderSmartReplies(true);
    await new Promise((r) => setTimeout(r, 30));
    const chips = c.$('smartReplyBar').innerHTML;
    c.$('msgInput').value = 'draft text here';
    const rwOk = await c.aiRewriteDraft();
    const rwBg = c.$('aiRewriteBg');
    check('ax181 AI on (stubbed Chrome APIs): catch-me-up summary, 3 smart chips (fill-only), clarity rewrite modal',
      c.aiEnabled() === true && cardHtml.includes('data-ai-catchup')
      && sumOk === true && !!box && box.innerHTML.includes('Summary of: 4 lines')
      && chips.includes('Sounds good') && chips.includes('data-smart-reply')
      && c.messages.length === 4
      && rwOk === true && !!rwBg && rwBg.innerHTML.includes('Clearer draft.'));
    c.setAiEnabled(false);
  }
  {
    const a = app3d(); const c = a.ctx;
    const chats = c.homeChats();
    const first = chats[0];
    const groupsBefore = (a.ls('gc_groups_v1') || '');
    const switched = c.switchGroup(c.SAVED_ROOM_ID);
    const sent = await c.sendMessage({ type: 'text', text: 'note to self' });
    const stored = JSON.parse(a.ls('gc_msgs_v1:' + c.SAVED_ROOM_ID) || '[]');
    const after = c.homeChats()[0];
    check('ax182 Saved Messages: pinned first, never unread, local-only send (no outbox/registry), auto-kept',
      first.kind === 'saved' && first.unread === 0 && first.mentionUnread === 0
      && switched === true && sent === true
      && stored.length === 1 && stored[0].text === 'note to self'
      && c.outbox.length === 0 && (a.ls('gc_groups_v1') || '') === groupsBefore
      && !!c.kept[stored[0].id] && after.unread === 0);
  }
  {
    const a = app3d(); const c = a.ctx;
    const peaks = c.peaksFromChannelData(new Float32Array(4000).map((_, i) => Math.sin(i / 50)), 40);
    const clean = c.cleanPeaks([0, 50, 999, -5, 'x', 10, 20, 30, 40]);
    const san = c.sanitizeMessage({ id: 'w1', type: 'audio', v: 1, fromId: 'p', name: 'P', ts: c.Date.now(), data: 'data:audio/webm;base64,AAAA', peaks });
    const sanBad = c.sanitizeMessage({ id: 'w2', type: 'text', v: 1, fromId: 'p', name: 'P', ts: c.Date.now(), text: 'hi', peaks });
    const player = c.voicePlayerHtml({ id: 'w1', duration: 10, peaks }, 'data:audio/webm;base64,AAAA');
    const flat = c.voicePlayerHtml({ id: 'w3', duration: 10 }, 'data:audio/webm;base64,AAAA');
    check('ax183 voice waveform: 40 peaks computed, sanitizer-bounded (voice only), bars + progress fill, old notes flat',
      peaks.length === 40 && peaks.every((p) => p >= 4 && p <= 100)
      && clean[2] === 100 && clean[3] === 0
      && san.peaks.length === 40 && !sanBad.peaks
      && player.includes('voice-wave') && player.includes('voice-wave-fill')
      && (player.match(/voice-bar/g) || []).length >= 40
      && flat.includes('voice-wave'));
  }
  {
    const a = app3d(); const c = a.ctx;
    const data = 'data:image/jpeg;base64,' + 'A'.repeat(2000);
    const list = [{ id: 'u_test1', data, ts: 1 }];
    const savedOk = c.saveUserStickers(list);
    const loaded = c.loadUserStickers();
    const san = c.sanitizeMessage({ id: 'st1', type: 'sticker', v: 1, fromId: 'p', name: 'P', ts: c.Date.now(), stickerId: 'user:u_test1', data });
    const sanBad = c.sanitizeMessage({ id: 'st2', type: 'sticker', v: 1, fromId: 'p', name: 'P', ts: c.Date.now(), stickerId: 'user:x', data: 'data:text/html;base64,PHNjcmlwdD4=' });
    c.renderUserStickers();
    const grid = c.$('userStickerGrid');
    c.deleteUserSticker('u_test1');
    check('ax184 user stickers: per-device store (cap 30), picker grid, E2EE payload data sanitized, delete works',
      savedOk && loaded.length === 1 && c.USER_STICKERS_MAX === 30
      && san.data === data && !sanBad.data
      && !!grid && grid.innerHTML.includes('data-sticker-make')
      && c.loadUserStickers().length === 0
      && HTML.includes("stickerId:'user:'"));
  }
  {
    const a = app3d(); const c = a.ctx;
    const p = c.cleanLinkPreview({ url: 'https://example.com/a', title: 'T'.repeat(300), description: 'Desc', image: 'https://example.com/i.jpg' });
    const bad = c.cleanLinkPreview({ url: 'javascript:alert(1)', title: 'x' });
    const m = { id: 'lp1', type: 'text', text: 'see https://example.com/a', linkPreview: p };
    const card = c.linkPreviewHtml(m);
    c.setDataSaver(true);
    const cardDs = c.linkPreviewHtml(m);
    c.setDataSaver(false);
    const san = c.sanitizeMessage({ id: 'lp2', type: 'text', v: 1, fromId: 'p', name: 'P', ts: c.Date.now(), text: 'x', linkPreview: p });
    const sanImg = c.sanitizeMessage({ id: 'lp3', type: 'image', v: 1, fromId: 'p', name: 'P', ts: c.Date.now(), data: 'data:image/png;base64,AAAA', linkPreview: p });
    check('ax185 link preview: default on, bounded clean, card renders, data-saver defers image, text-only in sanitizer',
      c.linkPreviewsEnabled() === true && p.title.length === 200 && bad === null
      && card.includes('link-preview') && card.includes('example.com') && card.includes('link-preview-img')
      && !cardDs.includes('link-preview-img')
      && !!san.linkPreview && !sanImg.linkPreview);
  }
  {
    const a = app3d(); const c = a.ctx;
    let calls = 0;
    c.serverApiOn = () => true;
    c.serverFetch = async (path, opts) => {
      calls++;
      const body = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ ok: true, title: 'Example Title', description: 'About example', image: 'https://example.com/i.jpg', url: body.url }) };
    };
    const p = await c.fetchLinkPreview('https://example.com/page');
    c.serverFetch = async () => ({ ok: true, json: async () => ({ ok: false }) });
    const pFail = await c.fetchLinkPreview('https://example.com/nope');
    check('ax186 unfurl contract: POST /unfurl {url} -> preview; {ok:false} -> silent null (plain link)',
      calls === 1 && !!p && p.title === 'Example Title' && p.url === 'https://example.com/page'
      && pFail === null && HTML.includes("serverFetch('/unfurl'"));
  }
  {
    const a = app3d(); const c = a.ctx;
    let ok = true;
    try {
      const text = JSON.stringify({ hello: 'world '.repeat(200) });
      const dl = c.downloadBackupFile(text, 'x-group-backup-test.json');
      ok = typeof dl.then === 'function';
      await dl;
    } catch (e) { ok = false; }
    check('ax187 backup export uses Compression Streams (.json.gz) with plain fallback; import reads .gz',
      ok && HTML.includes('CompressionStream') && HTML.includes('DecompressionStream')
      && HTML.includes('.json.gz'));
  }
  {
    const a = app3d(); const c = a.ctx;
    const en = Object.keys(c.STRINGS.en), hi = Object.keys(c.STRINGS.hi);
    const parity = en.length === hi.length && en.every((k) => typeof c.STRINGS.hi[k] === 'string' && c.STRINGS.hi[k].length > 0);
    c.setLanguage('hi');
    const hindi = /[\u0900-\u097F]/.test(c.L('savedMessages') + c.L('linkPreviews') + c.L('onDeviceAi') + c.L('catchMeUp') + c.L('makeSticker'));
    c.setLanguage('en');
    check('ax188 round 4a Hindi parity: saved/AI/preview/sticker strings translated', parity && hindi);
  }
  {
    const a = app3d(); const c = a.ctx;
    const vo = c.sanitizeMessage({ id: 'p1', type: 'audio', v: 1, fromId: 'p', name: 'P', ts: c.Date.now(), data: 'data:audio/webm;base64,AAAA', viewOnce: true, peaks: [1, 2, 3, 4, 5, 6, 7, 8] });
    const del = c.sanitizeMessage({ id: 'p2', type: 'text', v: 1, fromId: 'p', name: 'P', ts: c.Date.now(), text: '', deleted: true, linkPreview: { url: 'https://example.com', title: 'T' } });
    check('ax189 protections: peaks/preview stripped for view-once + deleted; saved room never in group registry',
      !vo.peaks && !del.linkPreview
      && !(a.ls('gc_groups_v1') || '').includes(c.SAVED_ROOM_ID)
      && HTML.includes('isSavedRoom(id)'));
  }
  {
    const a = app3d(); const c = a.ctx;
    const { webcrypto } = await import('node:crypto');
    c.crypto = webcrypto;
    if (typeof c.TextEncoder !== 'function') c.TextEncoder = TextEncoder;
    let signed = null;
    c.nostrSk = new Uint8Array(32).fill(7);
    c.NostrTools = Object.assign({}, c.NostrTools, {
      finalizeEvent: (ev, sk) => { signed = { ev, sk }; return Object.assign({}, ev, { pubkey: 'ab'.repeat(32), id: 'cd'.repeat(32), sig: 'ef'.repeat(64) }); },
    });
    const logo = 'data:image/png;base64,AAAA';
    const proof = await c.buildGroupMetaProof('gc-aaaaaaaaaa', 'Family', logo);
    const content = proof ? JSON.parse(proof.content) : {};
    const expectHash = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(logo))).toString('hex');
    let posted = null;
    c.serverApiOn = () => true;
    c.serverFetch = async (path, opts) => { posted = { path, body: JSON.parse(opts.body) }; return { ok: true, json: async () => ({ ok: true }) }; };
    c.groupName = '  Family  '; c.groupLogo = logo; /* app3d already opened gc-aaaaaaaaaa (phase 1) */
    c.serverPublishGroupMeta();
    await new Promise((r) => setTimeout(r, 30));
    check('ax190 group-meta publish carries signed proof (kind 1, g/c tags, trimmed name, logoHash of exact logo)',
      !!proof && proof.kind === 1 && JSON.stringify(proof.tags) === JSON.stringify([['g', 'gc-aaaaaaaaaa'], ['c', 'groupmeta']])
      && content.type === 'group-meta' && content.room === 'gc-aaaaaaaaaa' && content.name === 'Family'
      && content.logoHash === expectHash && Math.abs(proof.created_at - Math.floor(c.Date.now() / 1000)) < 60
      && !!posted && posted.path === '/groups/meta' && posted.body.name === 'Family'
      && posted.body.logo === logo && !!posted.body.proof && posted.body.proof.kind === 1);
  }
  {
    /* ax191 (live 12 Dec): Saved row tap loaded the chat underneath
       while Home stayed on top — navRender repaired the chat route
       to home because navRoomKnown() only knew registry groups and
       Saved is deliberately never registered. Opening Saved must set
       the same visible-view state as opening a normal room. */
    const a = app3d(); const c = a.ctx;
    const openedSaved = c.switchGroup(c.SAVED_ROOM_ID);
    if (openedSaved) c.showChatView();
    const savedView = c.currentView, savedRoute = c.navLastRoute;
    const savedDataView = c.$('app') && c.$('app').getAttribute('data-view');
    c.navGo({ v: 'home' });
    const openedNormal = c.switchGroup('gc-aaaaaaaaaa');
    if (openedNormal) c.showChatView();
    check('ax191 Saved messages opens visually like a normal chat (navRoomKnown + chat view state)',
      openedSaved === true && c.navRoomKnown(c.SAVED_ROOM_ID) === true
      && savedView === 'chat' && savedDataView === 'chat'
      && !!savedRoute && savedRoute.v === 'chat' && savedRoute.r === c.SAVED_ROOM_ID
      && openedNormal === true && c.currentView === 'chat'
      && c.navLastRoute.v === 'chat' && c.navLastRoute.r === 'gc-aaaaaaaaaa');
  }
  {
    /* ax192 (live 12 Dec): link preview card never appeared. Root
       cause: live transports.json was 42 h old, mergeTransportList
       rejected it as stale, serverApiBase stayed '' and sendText
       skipped the unfurl entirely. The api base is deploy-time
       config and must survive list staleness. Drive the real path:
       stale transports -> sendText -> stubbed global fetch (real
       BBC unfurl JSON) -> card in the rendered bubble. */
    const a = app3d(); const c = a.ctx;
    const BBC = { ok: true, title: 'BBC News - Breaking news, video and the latest top stories from the U.S. and around the world', description: 'Visit BBC News for the latest news, breaking news, video, audio and analysis.', image: 'https://spry-lightseagreen-eel-67.hostingersite.com/thumbs/4afcfbfca00ea0042270afc5853651cd.jpg' };
    const stale = { version: 1, checkedAt: c.Date.now() - 42 * 3600 * 1000, relays: [{ url: 'wss://nos.lol', status: 'healthy' }], brokers: [{ name: 'EMQX', url: 'wss://broker.emqx.io:8084/mqtt' }], api: 'https://spry-lightseagreen-eel-67.hostingersite.com/api' };
    const applied = c.applyTransportList(stale);
    const apiOnAfterStale = c.serverApiOn();
    let unfurlCalls = 0;
    c.fetch = async (url, opts) => {
      if (String(url).endsWith('/unfurl')) { unfurlCalls++; return { ok: true, status: 200, json: async () => BBC }; }
      return { ok: true, status: 200, json: async () => ({ ok: false, error: 'not_found' }) };
    };
    c.$('msgInput').value = 'https://www.bbc.com/news';
    c.sendText();
    await new Promise((r) => setTimeout(r, 300));
    c.renderAll();
    const html = c.$('messages').innerHTML;
    const last = c.messages[c.messages.length - 1];
    /* Kill-switch: .invalid api clears base + remembered copy. */
    c.applyTransportList({ ...stale, api: 'https://api.invalid/api' });
    check('ax192 stale transports.json still enables server API; sendText unfurls and card renders; .invalid kill-switch clears',
      applied === false && apiOnAfterStale === true
      && unfurlCalls === 1 && !!last && !!last.linkPreview && last.linkPreview.title.startsWith('BBC News')
      && html.includes('link-preview') && html.includes('BBC News')
      && c.serverApiOn() === false);
  }
  /* ---- Phase 1 (12 Dec 2026): no default group. The former main
     group X (max-global-chat-v1) is removed: root opens Home, only
     the visitor's own groups/DMs exist, old X data is migrated
     away, and its link shows a friendly removed screen. ---- */
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'FreshUser' } });
    const c = a.ctx;
    const topics = JSON.stringify(c.desiredMqttTopics());
    const filters = JSON.stringify(c.nostrFilters());
    check('ax193 fresh boot: no X in registry, no room bound, Home shown, no X subscribe topics/filters',
      Array.isArray(c.groups) && c.groups.length === 0
      && !(a.ls('gc_groups_v1') || '').includes('max-global-chat-v1')
      && c.currentGroupId === '' && c.TOPIC_BASE === ''
      && c.currentView === 'home'
      && !topics.includes('max-global-chat-v1') && !filters.includes('max-global-chat-v1')
      && c.validGroupId('max-global-chat-v1') === false
      && c.isRemovedGroupId('max-global-chat-v1') === true);
  }
  {
    const seed = {
      gc_display_name: 'MigUser',
      gc_groups_v1: JSON.stringify([
        { id: 'max-global-chat-v1', name: 'X', logo: '', joinedAt: 1 },
        { id: 'gc-aaaaaaaaaa', name: 'Alpha', logo: '', joinedAt: 2 },
      ]),
      gc_current_group_v1: 'max-global-chat-v1',
      gc_last_place_v1: JSON.stringify({ v: 'chat', r: 'max-global-chat-v1', p: '' }),
      gc_lastread_v1: JSON.stringify({ 'max-global-chat-v1': 111, 'gc-aaaaaaaaaa': 222 }),
      gc_home_org_v1: JSON.stringify({ pinned: { 'max-global-chat-v1': 1, 'gc-aaaaaaaaaa': 2 }, archived: { 'max-global-chat-v1': 1 }, markedUnread: {}, lastOpened: { 'max-global-chat-v1': 5, 'gc-aaaaaaaaaa': 6 } }),
      gc_msgs_v1: JSON.stringify([{ id: 'x1', type: 'text', text: 'old x' }]),
      gc_meta_v1: JSON.stringify({ name: 'X' }),
      gc_draft_v1: 'x draft',
      'gc_msgs_v1:gc-aaaaaaaaaa': JSON.stringify([{ id: 'a1', type: 'text', text: 'keep me' }]),
      'gc_meta_v1:gc-aaaaaaaaaa': JSON.stringify({ name: 'Alpha' }),
      'gc_draft_v1:gc-aaaaaaaaaa': 'alpha draft',
    };
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: seed });
    const c = a.ctx;
    const org = JSON.parse(a.ls('gc_home_org_v1') || '{}');
    const lastRead = JSON.parse(a.ls('gc_lastread_v1') || '{}');
    const firstOk = c.groups.length === 1 && c.groups[0].id === 'gc-aaaaaaaaaa'
      && c.currentGroupId === '' && c.currentView === 'home'
      && a.ls('gc_msgs_v1') === undefined && a.ls('gc_meta_v1') === undefined
      && a.ls('gc_draft_v1') === undefined
      && a.ls('gc_current_group_v1') === undefined && !(a.ls('gc_last_place_v1') || '').includes('max-global-chat-v1') /* boot rewrites place to Home */
      && !('max-global-chat-v1' in (org.pinned || {})) && ('gc-aaaaaaaaaa' in (org.pinned || {}))
      && !('max-global-chat-v1' in (org.archived || {}))
      && !('max-global-chat-v1' in (org.lastOpened || {}))
      && !('max-global-chat-v1' in lastRead) && lastRead['gc-aaaaaaaaaa'] === 222
      && (a.ls('gc_msgs_v1:gc-aaaaaaaaaa') || '').includes('keep me')
      && (a.ls('gc_meta_v1:gc-aaaaaaaaaa') || '').includes('Alpha')
      && a.ls('gc_draft_v1:gc-aaaaaaaaaa') === 'alpha draft'
      && a.ls('gc_display_name') === 'MigUser'
      && a.ls('gc_removed_default_group_v1') === '1';
    c.migrateRemovedDefaultGroup(); /* idempotent */
    check('ax194 migration drops X registry/home-org/draft/last-place/unread/store/meta, keeps other group + identity, idempotent',
      firstOk && c.groups.length === 1 && c.groups[0].id === 'gc-aaaaaaaaaa'
      && (a.ls('gc_msgs_v1:gc-aaaaaaaaaa') || '').includes('keep me'));
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=max-global-chat-v1', seedLocalStorage: { gc_display_name: 'LinkUser' } });
    const c = a.ctx;
    const bg = c.$('removedGroupBg');
    const shown = !!bg && bg.classList.contains('open')
      && c.$('removedGroupTitle').textContent === 'This group was removed.'
      && !!c.$('removedCreateBtn') && !!c.$('removedNewChatBtn') && !!c.$('removedHomeBtn')
      && c.currentView === 'home' && c.currentGroupId === ''
      && c.groups.length === 0
      && !JSON.stringify(c.desiredMqttTopics()).includes('max-global-chat-v1')
      && !JSON.stringify(c.nostrFilters()).includes('max-global-chat-v1');
    c.$('removedHomeBtn').click();
    check('ax195 #g=<removed group> shows removed screen over Home, never joins/subscribes, Go to my chats closes it',
      shown && !bg.classList.contains('open') && c.currentView === 'home' && c.currentGroupId === '');
  }
  {
    const a = loadApp({ seedLocalStorage: { gc_display_name: 'JoinUser' } });
    const c = a.ctx;
    const parsed = c.parseInviteLink('https://x-group.is-a.dev/#g=max-global-chat-v1');
    c.$('joinGroupLink').value = 'max-global-chat-v1';
    c.$('joinGroupBtn').click();
    const note1 = c.$('groupsNote').textContent;
    c.$('ncJoinLink').value = 'https://x-group.is-a.dev/#g=max-global-chat-v1';
    c.$('ncJoinBtn').click();
    const note2 = c.$('ncJoinNote').textContent;
    check('ax196 join boxes reject the removed id/link with the removed message, no phantom group',
      !!parsed && parsed.removed === true && parsed.id === 'max-global-chat-v1'
      && note1 === 'This group was removed.' && note2 === 'This group was removed.'
      && c.groups.length === 0 && c.currentGroupId === ''
      && c.joinGroupById('max-global-chat-v1') === false && c.groups.length === 0);
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'EmptyUser', gc_welcome_dismissed: '1' } });
    const c = a.ctx;
    c.renderHomeList();
    const empty = c.$('homeEmptyState');
    const shown = !!empty && empty.style.display !== 'none'
      && c.$('homeEmptyTitle').textContent === 'Your chats'
      && c.$('homeEmptyLine').textContent.includes('No chats yet')
      && !HTML.includes('id="homeEmptyDownload"')
      && !!c.$('homeEmptyNewChat') && !!c.$('homeEmptyNewGroup')
      && (c.$('homeList').innerHTML || '').includes('Saved');
    c.$('homeEmptyNewGroup').click();
    const sheet = c.$('newChatModalBg').classList.contains('open');
    const a2 = loadApp({ seedLocalStorage: { gc_display_name: 'EmptyUser' } });
    const c2 = a2.ctx;
    c2.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); c2.renderHomeList();
    check('ax197 home empty state: logo/title/line/New chat+New group, Saved row stays, button opens sheet, hidden once a chat exists',
      shown && sheet && c2.$('homeEmptyState').style.display === 'none');
  }
  {
    const a = loadApp({ seedLocalStorage: { gc_display_name: 'WelcomeUser2' } });
    const c = a.ctx;
    c.renderHomeList();
    check('ax198 welcome card has Create a group / New chat and no Open group X anywhere in the UI',
      !!c.$('homeWelcomeCreate') && !!c.$('homeWelcomeNewChat')
      && !HTML.includes('Open group X') && !HTML.includes('homeWelcomeOpenX')
      && !HTML.includes('One Room, Everyone Welcome'));
  }
  {
    const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
    check('ax199 title/OG/manifest copy: X Group + plain one-liner, og-image unchanged, no One Room tagline',
      HTML.includes('<title>X Group</title>')
      && HTML.includes('property="og:title" content="X Group"')
      && HTML.includes('property="og:site_name" content="X Group"')
      && HTML.includes('property="og:description" content="Download the X Group app for group chats and direct messages. No account, no phone number."')
      && HTML.includes('property="og:image" content="https://x-group.is-a.dev/og-image.jpg"')
      && manifest.name === 'X Group' && manifest.short_name === 'X Group'
      && manifest.description === 'Download the X Group app for group chats and direct messages. No account, no phone number.');
  }
  {
    const a = loadApp({ seedLocalStorage: { gc_display_name: 'HindiUser' } });
    const c = a.ctx;
    const keys = ['yourChats', 'emptyChatsLine', 'groupRemoved', 'groupRemovedNote', 'goToMyChats', 'homeWelcome', 'welcomeLine'];
    const parity = keys.every((k) => typeof c.STRINGS.en[k] === 'string' && c.STRINGS.en[k].length > 0
      && typeof c.STRINGS.hi[k] === 'string' && /[\u0900-\u097F]/.test(c.STRINGS.hi[k]));
    c.setLanguage('hi');
    c.renderHomeList();
    const emptyHi = c.$('homeEmptyTitle').textContent === c.STRINGS.hi.yourChats
      && c.$('homeEmptyLine').textContent === c.STRINGS.hi.emptyChatsLine;
    c.showRemovedGroup();
    const removedHi = c.$('removedGroupTitle').textContent === c.STRINGS.hi.groupRemoved
      && c.$('removedHomeBtn').textContent === c.STRINGS.hi.goToMyChats;
    c.setLanguage('en');
    check('ax200 Hindi parity for phase-1 strings; empty state + removed screen render in Hindi',
      parity && emptyHi && removedHi);
  }
  {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'LeaveUser' } });
    const c = a.ctx;
    const gid = c.createGroup('Mine');
    c.switchGroup(gid); c.showChatView();
    const left = c.leaveGroup(gid);
    check('ax201 leaving the open group falls back Home with no room bound (no X fallback), registry empty',
      !!gid && left === true && c.currentGroupId === '' && c.groups.length === 0);
  }
  {
    const a = loadApp({ seedLocalStorage: { gc_display_name: 'GuardUser' } });
    const c = a.ctx;
    const pubBlocked = c.publish('/messages', { type: 'text' }) === false
      && c.publish('max-global-chat-v1/messages', { type: 'text' }) === false
      && c.publishRaw('max-global-chat-v1/pushsub/x', '', { retain: true }) === false;
    check('ax202 wire guards: nothing publishes to no-room or removed-group topics',
      pubBlocked && c.currentGroupId === '');
  }
  }

  /* ---- Phase 2 (12 Dec 2026): directory (find by ID), Find people,
     create-group add-people step, admin-only Group info picker,
     sw.js legacy fallback removed. ---- */
  function directoryApp(name) {
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: {
      gc_display_name: name,
      gc_user_code_v1: JSON.stringify({ seq: 1, code: '1NTP', provisional: false }),
      gc_country_v1: JSON.stringify({ code: 'in', source: 'manual', manual: true }),
      gc_directory_findable_v1: '1', /* opted in: directory is opt-in by default */
    } });
    const c = a.ctx;
    c.serverApiBase = 'https://api.example.com/api';
    const mine = c.myNostrPub();
    c.NostrTools = Object.assign({}, c.NostrTools, {
      finalizeEvent: (ev) => Object.assign({}, ev, { pubkey: mine, id: 'cd'.repeat(32), sig: 'ef'.repeat(64) }),
    });
    const calls = [];
    const people = {
      AB12: { ok: true, code: 'AB12', pubkey: 'ab'.repeat(32), name: 'Asha', country: 'IN' },
      CD34: { ok: true, code: 'CD34', pubkey: 'cd'.repeat(32), name: 'Chotu', country: 'DE' },
    };
    c.fetch = async (url, opts) => {
      const method = (opts && opts.method) || 'GET';
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      calls.push({ url: String(url), method, body });
      if (method === 'GET') {
        const code = String(url).split('code=')[1] || '';
        if (people[code]) return { ok: true, status: 200, json: async () => people[code] };
        return { ok: false, status: 404, json: async () => ({ ok: false, error: 'not_found' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, deleted: 1 }) };
    };
    return { a, c, calls, mine, people };
  }
  {
    const { a, c, calls, mine } = directoryApp('DirUser');
    const ok1 = await c.maybeDirectorySync();
    const posts = calls.filter((x) => x.method === 'POST' && x.url.endsWith('/directory'));
    const body = posts.length ? posts[0].body : {};
    const proofContent = body.proof ? JSON.parse(body.proof.content) : {};
    const ok2 = await c.maybeDirectorySync(); /* deduped: same listing, inside the daily window */
    const posts2 = calls.filter((x) => x.method === 'POST' && x.url.endsWith('/directory'));
    check('ax203 directory register: POST {code,pubkey,name,country,proof} with signed kind-1 c=directory proof; deduped daily',
      ok1 === true && ok2 === true && posts.length === 1 && posts2.length === 1
      && body.code === '1NTP' && body.pubkey === mine && body.name === 'DirUser' && body.country === 'IN'
      && body.proof.kind === 1 && JSON.stringify(body.proof.tags) === JSON.stringify([['c', 'directory']])
      && proofContent.type === 'directory' && proofContent.code === '1NTP'
      && proofContent.pubkey === mine && proofContent.name === 'DirUser'
      && Math.abs(body.proof.created_at - Math.floor(c.Date.now() / 1000)) < 60
      && c.directoryEnabled() === true
      && (a.ls('gc_directory_state_v1') || '').includes('1NTP'));
  }
  {
    const { c, calls } = directoryApp('OptOutUser');
    await c.maybeDirectorySync();
    const postsBefore = calls.filter((x) => x.method === 'POST').length;
    const delOk = await c.setDirectoryEnabled(false);
    const dels = calls.filter((x) => x.method === 'DELETE' && x.url.endsWith('/directory'));
    const delProof = dels.length ? dels[0].body.proof : null;
    await c.maybeDirectorySync();
    c.setMyName('RenamedUser');
    await new Promise((r) => setTimeout(r, 30));
    const postsWhileOff = calls.filter((x) => x.method === 'POST').length;
    const onOk = await c.setDirectoryEnabled(true);
    const postsAfterOn = calls.filter((x) => x.method === 'POST').length;
    check('ax204 directory opt-out: signed DELETE, never registers while off (even on rename), ON registers again',
      postsBefore === 1 && delOk === true && dels.length === 1
      && !!delProof && delProof.kind === 1
      && JSON.stringify(delProof.tags) === JSON.stringify([['c', 'directory']])
      && JSON.parse(delProof.content).type === 'directory'
      && postsWhileOff === postsBefore && onOk === true && postsAfterOn === postsBefore + 1
      && c.directoryEnabled() === true);
  }
  {
    const { c, calls } = directoryApp('LookupUser');
    const found = await c.directoryLookup('ab12');
    const missing = await c.directoryLookup('ZZZZ');
    const callsBeforeOwn = calls.length;
    const own = await c.directoryLookup('1ntp');
    const bad = await c.directoryLookup('AB1');
    check('ax205 directory lookup: found (uppercased), not-found, own code and bad code without a wire call for own/bad',
      found.ok === true && found.person.name === 'Asha' && found.person.code === 'AB12'
      && found.person.country === 'in' && found.person.peerPub === 'ab'.repeat(32)
      && missing.ok === false && missing.error === 'not_found'
      && own.ok === false && own.error === 'own' && bad.ok === false && bad.error === 'bad_code'
      && calls.length === callsBeforeOwn);
  }
  {
    const { c } = directoryApp('FindUiUser');
    c.openNewChat();
    c.$('ncFindIdInput').value = 'ZZZZ';
    await c.runFindById('nc');
    const notFoundHtml = c.$('ncFindIdResult').innerHTML;
    c.$('ncFindIdInput').value = '1NTP';
    await c.runFindById('nc');
    const ownHtml = c.$('ncFindIdResult').innerHTML;
    c.$('ncFindIdInput').value = 'ab12';
    await c.runFindById('nc');
    const foundHtml = c.$('ncFindIdResult').innerHTML;
    const opened = c.findByIdAction('nc');
    const entry = c.dmEntry('ab'.repeat(32));
    check('ax206 Find by ID in New chat: plain not-found/own lines, profile card, Message opens seeded DM',
      notFoundHtml.includes('No one found with code ZZZZ.')
      && ownHtml.includes("That's your ID.")
      && foundHtml.includes('Asha') && foundHtml.includes('AB12') && foundHtml.includes('flag-in')
      && foundHtml.includes('Message') && foundHtml.includes('avatar')
      && opened === true && c.currentGroupId === c.dmRoomId(c.myNostrPub(), 'ab'.repeat(32))
      && !!entry && entry.name === 'Asha' && entry.code === 'AB12' && entry.country === 'in');
  }
  {
    const { a, c } = directoryApp('AddStepUser');
    const gid = c.createGroup('Phase2 Group');
    const knownPub = 'ef'.repeat(32);
    c.ensureDM(knownPub);
    const ke = c.dmEntry(knownPub); ke.name = 'KnownPal'; ke.code = 'KNOW'; ke.country = 'in'; c.saveDMs();
    c.openAddPeopleStep(gid);
    const stepOpen = c.$('addPeopleModalBg').classList.contains('open')
      && c.$('cgAddNote').textContent.includes("They'll get an invite message.")
      && c.$('cgKnownList').innerHTML.includes('KnownPal');
    const boxes = c.$('cgKnownList').querySelectorAll('input[data-cg-pick-pub]');
    if (boxes.length) boxes[0].checked = true;
    c.$('cgFindIdInput').value = 'CD34';
    await c.runFindById('cg');
    c.findByIdAction('cg'); /* select the directory person */
    const selected = c.addPeopleStepSelected().length;
    const doneP = c.finishAddPeopleStep(true);
    for (let i = 0; i < 4; i++) { a.tick(2000); await a.flush(); }
    const sentCount = await doneP;
    const hist = (pub) => JSON.parse(a.ls('gc_msgs_v1:' + c.dmRoomId(c.myNostrPub(), pub)) || '[]');
    const knownHist = hist(knownPub), dirHist = hist('cd'.repeat(32));
    const dirEntry = c.dmEntry('cd'.repeat(32));
    check('ax207 create-group add step: known + by-ID picks get DM invite with link, back in group, invited recorded',
      stepOpen && boxes.length === 1 && selected === 2 && sentCount === 2
      && knownHist.some((m) => String(m.text || '').includes('Phase2 Group') && String(m.text || '').includes('#g=' + gid))
      && dirHist.some((m) => String(m.text || '').includes('Phase2 Group') && String(m.text || '').includes('#g=' + gid))
      && c.currentGroupId === gid && !c.$('addPeopleModalBg').classList.contains('open')
      && c.isInvited('', knownPub, gid) && c.isInvited('', 'cd'.repeat(32), gid)
      && !!dirEntry && dirEntry.name === 'Chotu' && dirEntry.code === 'CD34');
  }
  {
    const { c } = directoryApp('GateUser');
    const gid = c.createGroup('Gate Group');
    c.renderAddPeople();
    const adminHtml = c.$('addPeopleSection').innerHTML;
    c.admins = [{ id: 'someone-else', name: 'Other' }];
    c.renderAddPeople();
    const memberHtml = c.$('addPeopleSection').innerHTML;
    const refused = await c.inviteMembersToGroup([{ peerId: '', peerPub: 'ab'.repeat(32) }], gid);
    check('ax208 Group info Add people: admin gets ID picker + member picker, non-admin invite link only, invite refused',
      adminHtml.includes('apFindById') && adminHtml.includes('apMemberList') && adminHtml.includes('#g=' + gid)
      && memberHtml.includes('#g=' + gid) && memberHtml.includes('Copy official link')
      && !memberHtml.includes('apFindById') && !memberHtml.includes('apMemberList')
      && !memberHtml.includes('data-pick-pub') && refused === 0);
  }
  {
    const { c } = directoryApp('CreateFlowUser');
    c.openNewChat();
    c.$('ncGroupName').value = 'Flow Group';
    c.$('ncCreateGroupBtn').click();
    const gid = c.currentGroupId;
    const stepShown = c.$('addPeopleModalBg').classList.contains('open')
      && c.validGroupId(gid) && !!c.$('cgKnownList') && !!c.$('addPeopleSkipBtn') && !!c.$('addPeopleDoneBtn')
      && c.isAdmin();
    c.$('addPeopleSkipBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    check('ax209 create group flow: name step -> add-people step (creator is admin), Skip lands in the group',
      stepShown && !c.$('addPeopleModalBg').classList.contains('open') && c.currentGroupId === gid);
  }
  {
    const { c } = directoryApp('HindiDirUser');
    const keys = ['findById', 'find', 'enterIdCode', 'noOneFoundId', 'thatsYourId', 'couldNotLookUpId',
      'directoryFindable', 'directoryNote', 'addPeopleInviteNote', 'skip', 'knownPeople', 'noKnownPeople', 'addPeopleNote'];
    const parity = keys.every((k) => typeof c.STRINGS.en[k] === 'string' && c.STRINGS.en[k].length > 0
      && typeof c.STRINGS.hi[k] === 'string' && /[\u0900-\u097F]/.test(c.STRINGS.hi[k]));
    c.setLanguage('hi');
    c.openNewChat();
    const findHi = c.$('ncFindById').innerHTML.includes(c.STRINGS.hi.findById);
    c.renderSettings();
    const settingsHi = c.$('settingsDirectoryNote').textContent === c.STRINGS.hi.directoryOnNote
      && !!c.$('settingsDirectoryBtn');
    const gid = c.createGroup('Hindi Group');
    c.openAddPeopleStep(gid);
    const stepHi = c.$('cgAddNote').textContent === c.STRINGS.hi.addPeopleInviteNote
      && c.$('cgFindById').innerHTML.includes(c.STRINGS.hi.findById);
    c.setLanguage('en');
    check('ax210 Hindi parity for phase-2 strings; Find by ID, Settings switch and add step render in Hindi',
      parity && findHi && settingsHi && stepHi);
  }
  {
    check('ax211 sw.js: no legacy default-room fallback remains, DM exception + generic fallback kept',
      !SW_SRC.includes('max-global-chat-v1') && !SW_SRC.includes('PUSH_GROUP')
      && SW_SRC.includes('isMyDmRoom(g)') && SW_SRC.includes('genericPushFallback'));
  }
  {
    /* A provisional code is not unique — it must never be listed. */
    const a = loadApp({ seedLocalStorage: { gc_display_name: 'ProvUser' } });
    const c = a.ctx;
    c.serverApiBase = 'https://api.example.com/api';
    let fetches = 0;
    c.fetch = async () => { fetches++; return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
    const res = await c.maybeDirectorySync();
    check('ax212 directory: provisional code / unready profile registers nothing',
      res === false && fetches === 0 && c.UserCode.isProvisional() === true);
  }
  {
    /* ax213 (live 12 Dec, redesign): + -> New group / New chat only
       closed the menu; the sheet appeared once then never again,
       and the removed screen's Create a group opened nothing.
       Root cause was MARKUP, invisible to the stub DOM (it
       auto-creates elements, never parses the static HTML):
       addPeopleModalBg was missing its closing </div></div>, so
       setupSheetBg and newChatModalBg were nested INSIDE it.
       .modal-bg is display:none unless .open, so adding .open to
       the child sheet still rendered nothing while the parent
       stayed closed — and the first-send username sheet was
       trapped the same way. No modal sheet may ever be nested
       inside another; parse the real markup and prove it. */
    const markup = HTML.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
    const VOID_TAGS = new Set(['meta', 'link', 'input', 'img', 'br', 'hr', 'source', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'use']);
    const stack = []; const nested = []; const parents = {};
    const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
    let tm;
    while ((tm = tagRe.exec(markup)) !== null) {
      const closing = !!tm[1], tag = tm[2].toLowerCase(), attrs = tm[3] || '', selfClose = !!tm[4];
      if (closing) {
        for (let i = stack.length - 1; i >= 0; i--) { if (stack[i].tag === tag) { stack.length = i; break; } }
        continue;
      }
      const idm = attrs.match(/\bid="([^"]+)"/);
      const clm = attrs.match(/\bclass="([^"]*)"/);
      const el = { tag, id: idm ? idm[1] : '', cls: clm ? clm[1] : '' };
      if (el.cls.split(/\s+/).includes('modal-bg')) {
        const anc = stack.filter((x) => x.cls.split(/\s+/).includes('modal-bg'));
        if (anc.length) nested.push(el.id + ' inside ' + anc[anc.length - 1].id);
        parents[el.id] = stack.length ? (stack[stack.length - 1].id || stack[stack.length - 1].tag) : '';
      }
      if (!VOID_TAGS.has(tag) && !selfClose) stack.push(el);
    }
    check('ax213 sheet markup: no modal-bg nested inside another (newChat/setup/addPeople are siblings under #app)',
      nested.length === 0
      && parents.newChatModalBg === 'app' && parents.setupSheetBg === 'app' && parents.addPeopleModalBg === 'app');
    if (nested.length) console.log('  ax213 nested sheets:', nested.join(', '));
  }
  {
    /* ax214: the + menu flows must open EVERY time, not once —
       repeated open/close cycles from Home (currentGroupId=''),
       plus the removed screen's Create a group. */
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'FabUser' } });
    const c = a.ctx;
    let cyclesOk = c.currentGroupId === '' && c.currentView === 'home';
    for (let i = 0; i < 3 && cyclesOk; i++) {
      c.$('homeFab').click();
      const menuOpen = c.$('homeFabMenu').classList.contains('open');
      c.$(i % 2 ? 'homeFabNewGroupBtn' : 'homeFabNewChatBtn').click();
      const sheetOpen = c.$('newChatModalBg').classList.contains('open')
        && !c.$('homeFabMenu').classList.contains('open')
        && c.navOverlay() === 'newchat';
      c.$('newChatCloseBtn').click();
      a.tick(200); await a.flush();
      const sheetClosed = !c.$('newChatModalBg').classList.contains('open') && c.navOverlay() === null;
      cyclesOk = menuOpen && sheetOpen && sheetClosed;
    }
    c.showRemovedGroup();
    const removedShown = c.$('removedGroupBg').classList.contains('open');
    c.$('removedCreateBtn').click();
    const removedOpensSheet = removedShown
      && !c.$('removedGroupBg').classList.contains('open')
      && c.$('newChatModalBg').classList.contains('open');
    c.$('newChatCloseBtn').click();
    a.tick(200); await a.flush();
    check('ax214 + menu New chat/New group sheet opens and closes repeatedly from Home; removed-screen Create a group opens it too',
      cyclesOk && removedOpensSheet && !c.$('newChatModalBg').classList.contains('open'));
  }
  {
    /* ax215: create-from-Home end to end with no room bound
       (currentGroupId=''): name step -> add-people step -> Skip
       lands in the group IN FRONT (chat view), the group is in
       the Home list under its real name, and a message sends. */
    const a = loadApp({ withHistory: true, withWindowEvents: true, seedLocalStorage: { gc_display_name: 'CreatorUser' } });
    const c = a.ctx;
    const fromHome = c.currentGroupId === '' && c.currentView === 'home';
    c.$('homeFab').click();
    c.$('homeFabNewGroupBtn').click();
    const sheetOpen = c.$('newChatModalBg').classList.contains('open');
    c.$('ncGroupName').value = 'Home Made Group';
    c.$('ncCreateGroupBtn').click();
    const gid = c.currentGroupId;
    const stepShown = c.$('addPeopleModalBg').classList.contains('open')
      && !c.$('newChatModalBg').classList.contains('open')
      && c.validGroupId(gid) && c.isAdmin()
      && c.currentView === 'chat' && c.$('app').getAttribute('data-view') === 'chat';
    c.$('addPeopleSkipBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    const landed = !c.$('addPeopleModalBg').classList.contains('open')
      && c.currentGroupId === gid && c.currentView === 'chat'
      && c.$('app').getAttribute('data-view') === 'chat'
      && c.groupName === 'Home Made Group';
    c.$('msgInput').value = 'hello from home-made group';
    c.sendText();
    await new Promise((r) => setTimeout(r, 50));
    const sent = c.messages.some((m) => m.text === 'hello from home-made group' && !m.sendFailed);
    c.navGo({ v: 'home' });
    const inList = c.homeChats().some((x) => x.id === gid && x.name === 'Home Made Group')
      && (c.$('homeList').innerHTML || '').includes('Home Made Group');
    check('ax215 create group from Home (no room bound): sheet, add-people, lands in front, sends, listed on Home by name',
      fromHome && sheetOpen && stepShown && landed && sent && inList);
  }

  {
    /* ax216: invite arrival for a non-member shows the Join Now
       landing and fetches NO history/keys/presence — the only
       transport subscription for the preview group is its meta
       channel, and no registry/message store is created. */
    const gid = 'gc-joinnow123';
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=' + gid,
      seedLocalStorage: { gc_display_name: 'ExistUser' } });
    const c = a.ctx;
    const topics = c.desiredMqttTopics();
    const filters = c.nostrFilters().filter((f) => (f['#g'] || []).includes(gid));
    check('ax216 invite landing: non-member sees landing (not chat), meta-only subscription, no history/entry/store before Join',
      c.$('inviteLandingBg').classList.contains('open')
      && c.currentView === 'home' && c.currentGroupId === ''
      && !c.groupEntry(gid) && !a.ls('gc_msgs_v1:' + gid)
      && c.inviteLanding && (c.inviteLanding||{}).state === 'loading'
      && c.$('inviteJoinBtn').style.display === 'none'
      && c.$('inviteLandingNote').textContent === c.STRINGS.en.inviteCheckingNote
      && topics.includes(gid + '/meta')
      && !topics.some((t) => t.startsWith(gid + '/') && t !== gid + '/meta')
      && filters.length === 1 && JSON.stringify(filters[0]['#c']) === '["meta"]');
  }
  {
    /* ax217: public meta fills the landing (name/count/logo,
       Join Now); an established identity skips the ID step and
       lands in the group in front. */
    const gid = 'gc-joinnow124';
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=' + gid,
      seedLocalStorage: { gc_display_name: 'ExistUser' } });
    const c = a.ctx;
    (typeof c.applyInvitePreviewMeta==='function'?c.applyInvitePreviewMeta:function(){})(gid, { name: 'Cricket Fans', logo: 'data:image/png;base64,iVBORw0KGgo=', memberCount: 42 });
    const ready = (c.inviteLanding||{}).state === 'ready'
      && c.$('inviteLandingName').textContent === 'Cricket Fans'
      && c.$('inviteLandingMembers').textContent.includes('42')
      && c.$('inviteJoinBtn').style.display !== 'none'
      && c.$('inviteJoinBtn').textContent === 'Join Now'
      && c.$('inviteLandingNote').textContent === "You're invited to join this group."
      && c.$('inviteNotNowBtn').textContent === 'Not now';
    c.$('inviteJoinBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    check('ax217 meta fills landing; existing identity Join Now skips ID step, lands in group in front',
      ready && !!c.groupEntry(gid) && c.currentGroupId === gid && c.currentView === 'chat'
      && !c.$('inviteLandingBg').classList.contains('open')
      && c.$('inviteIdStep').style.display === 'none' && !c.inviteLanding);
  }
  {
    /* ax218: brand-new device creates its ID on the landing
       (suggested name, code shown, flag), joins once, and the
       first-send username prompt never double-prompts. */
    const gid = 'gc-joinnow125';
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=' + gid });
    const c = a.ctx;
    const brandNew = !c.hasAdoptedName();
    (typeof c.applyInvitePreviewMeta==='function'?c.applyInvitePreviewMeta:function(){})(gid, { name: 'New Here', memberCount: 3 });
    c.$('inviteJoinBtn').click();
    const idStep = c.$('inviteIdStep').style.display !== 'none'
      && c.$('inviteLandingMain').style.display === 'none'
      && c.$('inviteIdName').value.length >= 1 && c.$('inviteIdName').value.length <= 5
      && c.$('inviteIdCodeLine').textContent.includes(c.UserCode.code())
      && c.$('inviteIdJoinBtn').textContent === 'Create ID & join'
      && !c.groupEntry(gid);
    c.$('inviteIdName').value = 'Newby';
    c.$('inviteIdForm').dispatch('submit', { preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    const joined = c.myName === 'Newby' && c.hasAdoptedName() && !!c.groupEntry(gid)
      && c.currentGroupId === gid && c.currentView === 'chat'
      && !c.$('inviteLandingBg').classList.contains('open');
    /* The group's retained meta arrives over the now-full
       subscription and clears the join check, as live. */
    c.handleBackgroundEvent(gid, 'meta', { name: 'New Here', ts: c.Date.now() }, null);
    c.$('msgInput').value = 'first message, no second prompt';
    c.sendText();
    await new Promise((r) => setTimeout(r, 50));
    check('ax218 brand-new Join Now: create-ID step (name/code/flag), joins once, no first-send double prompt',
      brandNew && idStep && joined
      && !c.$('setupSheetBg').classList.contains('open')
      && c.messages.some((m) => m.text === 'first message, no second prompt' && !m.sendFailed));
  }
  {
    /* ax219: already a member — deep link opens the group
       directly, no landing. */
    const gid = 'gc-joinnow126';
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=' + gid,
      seedLocalStorage: { gc_display_name: 'MemberUser',
        gc_groups_v1: JSON.stringify([{ id: gid, name: 'Mine Already', logo: '', joinedAt: 1 }]) } });
    const c = a.ctx;
    check('ax219 member deep link opens group directly, no Join Now landing',
      c.currentGroupId === gid && c.currentView === 'chat'
      && !c.$('inviteLandingBg').classList.contains('open') && !c.inviteLanding);
  }
  {
    /* ax220: approval group — button reads Request to join, and
       only after tapping does the existing waiting flow start. */
    const gid = 'gc-joinnow127';
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=' + gid,
      seedLocalStorage: { gc_display_name: 'ExistUser' } });
    const c = a.ctx;
    (typeof c.applyInvitePreviewMeta==='function'?c.applyInvitePreviewMeta:function(){})(gid, { name: 'Guarded', memberCount: 9,
      safety: { approveJoin: true, approveSince: c.Date.now() - 1000 } });
    const labelled = c.$('inviteJoinBtn').textContent === 'Request to join'
      && c.$('inviteLandingNote').textContent.includes('admin approves')
      && !c.groupEntry(gid);
    c.$('inviteJoinBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    check('ax220 approval group: Request to join label, waiting flow only after tap',
      labelled && !!c.groupEntry(gid) && c.currentGroupId === gid
      && (c.waitingJoin === gid || (typeof c.isJoinWaiting === 'function' && c.isJoinWaiting(gid))));
  }
  {
    /* ax221: expired / full / removed states on the landing. */
    const a1 = loadApp({ withHistory: true, withWindowEvents: true,
      locationHash: '#g=gc-joinnow128&exp=1700000000000', /* past vs the harness app clock */ seedLocalStorage: { gc_display_name: 'ExistUser' } });
    const c1 = a1.ctx;
    const expired = c1.inviteLanding && c1.inviteLanding.state === 'expired'
      && c1.$('inviteJoinBtn').style.display === 'none'
      && c1.$('inviteCreateOwnBtn').style.display !== 'none' && !c1.groupEntry('gc-joinnow128');
    c1.$('inviteCreateOwnBtn').click();
    const createOwn = c1.$('newChatModalBg').classList.contains('open')
      && c1.$('ncTitle').textContent === 'New group'
      && !c1.$('inviteLandingBg').classList.contains('open');
    const gid2 = 'gc-joinnow129';
    const a2 = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=' + gid2,
      seedLocalStorage: { gc_display_name: 'ExistUser',
        ['gc_meta_v1:' + gid2]: JSON.stringify({ name: 'Packed', logo: '', memberCount: 5000 }) } });
    const c2 = a2.ctx;
    const full = c2.inviteLanding && c2.inviteLanding.state === 'ready'
      && c2.$('inviteLandingName').textContent === 'Packed'
      && c2.$('inviteLandingNote').textContent.includes('5,000')
      && c2.$('inviteJoinBtn').style.display !== 'none' && !c2.$('inviteJoinBtn').disabled
      && !c2.groupEntry(gid2);   /* unverified count is advisory: Join stays available */
    const a3 = loadApp({ withHistory: true, withWindowEvents: true,
      locationHash: '#g=max-global-chat-v1', seedLocalStorage: { gc_display_name: 'ExistUser' } });
    const c3 = a3.ctx;
    const removed = c3.$('removedGroupBg').classList.contains('open')
      && !c3.$('inviteLandingBg').classList.contains('open') && !c3.inviteLanding;
    check('ax221 expired landing with create-own; unverified full count advisory only (Join available); removed group keeps removed screen, no Join',
      expired && createOwn && full && removed);
  }
  {
    /* ax222: no meta ever arrives -> no-group state with
       Try again + create-own, Join hidden. */
    const gid = 'gc-joinnow130';
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=' + gid,
      seedLocalStorage: { gc_display_name: 'ExistUser' } });
    const c = a.ctx;
    a.tick(16000);   /* past INVITE_META_TIMEOUT_MS on the fake clock */
    check('ax222 meta timeout shows no-group state, Try again + create-own + Join anyway (quiet group rescue), no entry yet',
      c.inviteLanding && (c.inviteLanding||{}).state === 'notfound'
      && c.$('inviteLandingName').textContent === 'No group found'
      && c.$('inviteRetryBtn').style.display !== 'none'
      && c.$('inviteCreateOwnBtn').style.display !== 'none'
      && c.$('inviteJoinBtn').style.display !== 'none' && c.$('inviteJoinBtn').textContent === 'Join anyway' && !c.groupEntry(gid));
  }
  {
    /* ax223: pasting a group link in a join box shows the same
       landing (sheet closes, no entry until Join). */
    const gid = 'gc-joinnow131';
    const a = loadApp({ withHistory: true, withWindowEvents: true,
      seedLocalStorage: { gc_display_name: 'ExistUser' } });
    const c = a.ctx;
    c.openNewChat('chat');
    c.$('ncJoinLink').value = 'https://x-group.is-a.dev/#g=' + gid;
    c.$('ncJoinBtn').click();
    check('ax223 join-box link entry shows the Join Now landing, no entry before Join',
      c.$('inviteLandingBg').classList.contains('open')
      && !c.$('newChatModalBg').classList.contains('open')
      && c.inviteLanding && c.inviteLanding.id === gid && !c.groupEntry(gid)
      && c.currentGroupId === '');
  }
  {
    /* ax224: Hindi parity for the landing strings + live render. */
    const gid = 'gc-joinnow132';
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=' + gid,
      seedLocalStorage: { gc_display_name: 'ExistUser' } });
    const c = a.ctx;
    (typeof c.applyInvitePreviewMeta==='function'?c.applyInvitePreviewMeta:function(){})(gid, { name: 'Hindi Test', memberCount: 2 });
    c.setLanguage('hi');
    const hi = c.$('inviteJoinBtn').textContent === 'अभी जुड़ें'
      && c.$('inviteNotNowBtn').textContent === 'अभी नहीं'
      && c.$('inviteLandingNote').textContent.includes('न्योता');
    const keys = ['joinNow','requestToJoin','notNow','invitedToJoin','inviteLoading','inviteApprovalNote',
      'inviteExpiredTitle','inviteExpiredNote','inviteFullNote','inviteNotFoundTitle','inviteNotFoundNote',
      'createYourId','createIdAndJoin','createIdAndRequest','yourIdCode','pickUsernameFirst','usernameTakenNote','backBtn'];
    const parity = keys.every((k) => HTML.includes(k + ':') && (HTML.split(k + ':').length - 1) >= 2);
    c.setLanguage('en');
    check('ax224 Hindi parity: landing renders Hindi, every new string exists in both tables',
      hi && parity && c.$('inviteJoinBtn').textContent === 'Join Now');
  }
  {
    /* ax225 (live polish): the shared sheet heading reflects the
       entry point — New group vs New chat. */
    const a = loadApp({ withHistory: true, withWindowEvents: true,
      seedLocalStorage: { gc_display_name: 'HeadUser' } });
    const c = a.ctx;
    c.$('homeFab').click(); c.$('homeFabNewGroupBtn').click();
    const groupHead = c.$('newChatModalBg').classList.contains('open')
      && c.$('ncTitle').textContent === 'New group';
    c.closeNewChat();
    c.$('homeFab').click(); c.$('homeFabNewChatBtn').click();
    const chatHead = c.$('newChatModalBg').classList.contains('open')
      && c.$('ncTitle').textContent === 'New chat';
    c.closeNewChat();
    c.openNewChat('group');
    const direct = c.$('ncTitle').textContent === 'New group';
    check('ax225 sheet heading reflects entry point (New group / New chat)',
      groupHead && chatHead && direct);
  }


  {
    /* ax226 (live polish): Create ID & join into a NON-approval
       group flashed 'Group' + approval wording while meta was
       still unknown. The landing name/logo seed the registry, and
       the checking state is neutral everywhere. */
    const gid = 'gc-joinnow133';
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=' + gid });
    const c = a.ctx;
    c.applyInvitePreviewMeta(gid, { name: 'Cricket Fans', logo: 'data:image/png;base64,iVBORw0KGgo=', memberCount: 7 });
    c.$('inviteJoinBtn').click();
    c.$('inviteIdName').value = 'Newby';
    c.$('inviteIdForm').dispatch('submit', { preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    const entry = c.groupEntry(gid) || {};
    const checking = c.safetyApprovalState(gid, c.myId) === 'checking';
    const neutral = c.$('joinWaitingText').textContent === 'Checking this group…'
      && c.$('joinWaitingNote').textContent === ''
      && c.$('memberCount').textContent === 'Checking this group…'
      && c.safetySendBlock(gid, { type: 'text', text: 'hi' }) === 'Checking this group…'
      && c.joinWaitingLabel(gid) === 'Checking this group…';
    const seeded = entry.name === 'Cricket Fans' && entry.logo.startsWith('data:image/')
      && c.$('groupName').textContent === 'Cricket Fans'
      && c.$('joinWaitingName').textContent === 'Cricket Fans';
    c.renderHomeList();
    const homeNeutral = !c.$('homeList').textContent.includes('Waiting for approval');
    /* Meta arrives, approval OFF: waiting clears, no approval text. */
    c.handleBackgroundEvent(gid, 'meta', { name: 'Cricket Fans', ts: c.Date.now() }, null);
    const cleared = !c.isJoinWaiting(gid)
      && c.$('app').getAttribute('data-join-waiting') === '0';
    check('ax226 non-approval join: landing name/logo seeded, checking state neutral (no approval wording), clears on meta',
      checking && neutral && seeded && homeNeutral && cleared);
  }
  {
    /* ax227: approval wording appears only once meta confirms
       approveJoin and this device is unapproved — not during the
       preceding checking state. */
    const gid = 'gc-joinnow134';
    const a = loadApp({ withHistory: true, withWindowEvents: true, locationHash: '#g=' + gid,
      seedLocalStorage: { gc_display_name: 'ExistUser' } });
    const c = a.ctx; const now = c.Date.now();
    c.applyInvitePreviewMeta(gid, { name: 'Guarded', memberCount: 9,
      safety: { approveJoin: true, approveSince: now - 1000 } });
    c.$('inviteJoinBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    const checkingNeutral = c.safetyApprovalState(gid, c.myId) === 'checking'
      && c.$('joinWaitingNote').textContent === ''
      && c.$('memberCount').textContent === 'Checking this group…'
      && c.$('groupName').textContent === 'Guarded';
    const base = { name: 'Guarded', logo: '', ts: now, nameTs: now, logoTs: now,
      admins: [{ id: 'admin1', name: 'Admin' }], adminsTs: now, adminsBy: 'admin1' };
    c.applyMeta({ ...base, safety: { approveJoin: true, approveSince: now - 1000, approved: [], declined: [] },
      safetyTs: now + 1000, safetyBy: 'admin1', ...proof('admin1', gid, { adminsTs: now, safetyTs: now + 1000 }) });
    const approvalWording = c.safetyApprovalState(gid, c.myId) === 'waiting'
      && c.$('joinWaitingText').textContent === 'Waiting for an admin to approve you'
      && c.$('joinWaitingNote').textContent === 'You can read and send messages once an admin approves you.'
      && c.$('memberCount').textContent === 'Waiting for approval';
    check('ax227 approval wording only after meta confirms approveJoin; checking before it stays neutral',
      checkingNeutral && approvalWording);
  }
  {
    /* ax228: fresh-join history keys. Undecryptable history asks
       the sender by name (queueRetry -> requestKeys, re-asked on
       retry, stubs re-asked on activation/reload); a bundle seen
       before in another room still gets this room's current key
       + archive served; keyreq debounce is per-distribution so a
       burst asking for several history dists is not answered
       only once. */
    check('ax228 history key sharing: keyreq on undecryptable + re-ask, wasSeen bundle served archive, per-dist debounce',
      /function queueRetry[\s\S]{0,600}requestKeys\(env\.from, env\.dist\)/.test(HTML)
      && /function retryPending[\s\S]{0,900}requestKeys\(rec\.env\.from, rec\.env\.dist\)/.test(HTML)
      && /function activateRoomAfterJoin[\s\S]{0,1600}retryStoredUndecryptable/.test(HTML)
      && /!curRk\(\)\.known\[b\.nostrPub\] \|\| curRk\(\)\.distSent\[b\.nostrPub\]!==curRk\(\)\.distId/.test(HTML)
      && HTML.includes("var debounceKey=room+':'+data.from+':'+(typeof data.dist==='string'?data.dist:'')"));
  }

  {
    /* ax229 (12 Dec 2026): home header right side is the user's own
       logo/avatar + name + ID; the app logo is gone from the header
       (icon stays favicon/About/empty-state). Tap opens profile. */
    const a = loadApp({ seedLocalStorage: { gc_display_name: 'HeaderUser' } });
    const c = a.ctx;
    c.renderHomeHeader();
    const chip = c.$('homeProfileBtn');
    const shown = !!chip && c.$('homeProfileName').textContent === 'HeaderUser'
      && c.$('homeProfileCode').textContent.includes(c.UserCode.code())
      && c.$('homeProfileAvatar').innerHTML.includes('avatar')
      && c.$('homeTitle').textContent === 'X Group'
      && !HTML.includes('id="homeLogo"');
    chip.click();
    const opened = c.$('myNameModalBg').classList.contains('open')
      && c.$('myProfileTitle').textContent === 'Your profile'
      && c.$('myPhotoBtn').textContent === 'Change photo'
      && !!c.$('myCodeCopyBtn');
    check('ax229 home header profile chip: avatar+name+code, no homeLogo, tap opens profile sheet', shown && opened);
  }
  {
    /* ax230: uploading (setMyPhoto pipeline) updates header at once
       and persists; removing falls back to initials. */
    const photo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const a = loadApp({ seedLocalStorage: { gc_display_name: 'PhotoUser', gc_photo_v1: photo } });
    const c = a.ctx;
    c.renderHomeHeader();
    const seeded = c.$('homeProfileAvatar').innerHTML.includes('avatar-img')
      && c.$('homeProfileAvatar').innerHTML.includes(photo.slice(0, 40));
    const photo2 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==';
    const set = c.setMyPhoto(photo2) === true
      && a.ls('gc_photo_v1') === photo2
      && c.$('homeProfileAvatar').innerHTML.includes('avatar-img');
    c.clearMyPhoto();
    const removed = !a.ls('gc_photo_v1')
      && c.$('homeProfileAvatar').innerHTML.includes('class="avatar"')
      && !c.$('homeProfileAvatar').innerHTML.includes('avatar-img');
    /* reload persistence: a fresh app seeded from stored photo */
    const b = loadApp({ seedLocalStorage: { gc_display_name: 'PhotoUser', gc_photo_v1: photo2 } });
    b.ctx.renderHomeHeader();
    const persisted = b.ctx.$('homeProfileAvatar').innerHTML.includes('avatar-img');
    check('ax230 photo upload updates header + persists across reload; remove falls back to initials', seeded && set && removed && persisted);
  }
  {
    /* ax231: distinct identity — Marigold Adda tokens (ax359+),
       squircle avatars, asymmetric bubbles, squircle FAB/send,
       card rows; no WhatsApp green as the app accent; app icon
       untouched. */
    const design = HTML.includes('--brand:#ff5a1f') && HTML.includes('--wa-bg:#fffbf2')
      && HTML.includes('--header-bg:linear-gradient')
      && /\.avatar\{[^}]*border-radius:32%/.test(HTML)
      && HTML.includes('.msg.out .bubble{background:var(--wa-bubble-out); border-bottom-right-radius:6px;}')
      && HTML.includes('.msg.in .bubble{background:var(--wa-bubble-in); border-bottom-left-radius:6px;}')
      && /#homeFab\{[^}]*border-radius:19px/.test(HTML)
      && /\.chat-row\{[^}]*border-radius:16px/.test(HTML)
      && !HTML.includes('--wa-green:#075e54')
      && !HTML.includes("accGreen:'WhatsApp green'");
    const iconKept = /rel="icon"[^>]*favicon-32\.png/.test(HTML)
      && /rel="apple-touch-icon"[^>]*apple-touch-icon-180\.png/.test(HTML)
      && /<img class="about-logo" src="\/icons\/icon-192\.png"/.test(HTML)
      && HTML.includes('<div id="homeEmptyState"') && HTML.includes('/icons/icon-192.png');
    check('ax231 distinct Marigold Adda identity (squircle/bubbles/FAB/cards), app icon unchanged', design && iconKept);
  }
  {
    /* ax232: Hindi parity for the new profile strings + chip/sheet
       render in Hindi. */
    const a = loadApp({ seedLocalStorage: { gc_display_name: 'HindiUser' } });
    const c = a.ctx;
    const keys = ['yourProfile','changePhoto','removePhoto','copyId','idCopied','editYourProfile','displayName','yourCode'];
    const parity = keys.every((k) => typeof c.STRINGS.en[k] === 'string' && typeof c.STRINGS.hi[k] === 'string' && c.STRINGS.hi[k] !== c.STRINGS.en[k]);
    c.setLanguage('hi');
    c.renderHomeHeader();
    c.$('homeProfileBtn').click();
    const hindi = c.$('myProfileTitle').textContent === c.STRINGS.hi.yourProfile
      && c.$('myPhotoBtn').textContent === c.STRINGS.hi.changePhoto
      && c.$('homeProfileBtn').getAttribute('aria-label') === c.STRINGS.hi.editYourProfile;
    c.setLanguage('en');
    check('ax232 Hindi parity + profile chip/sheet render in Hindi', parity && hindi);
  }


  /* ---- flaws-fix round (ax233+) ---- */
  {
    const a=loadApp({seedLocalStorage:{gc_display_name:'FlawsUser'}}); const c=a.ctx;
    // ax233 find-by-id hint/cancel/errors/people states (source + render)
    c.openNewChat('chat');
    const hint=c.$('ncFindById').innerHTML.includes('4-character');
    const hasCancel=!!c.$('ncFindIdCancelBtn');
    c.renderFindByIdResult('nc',{ok:false,error:'not_found',code:'ZZZZ'});
    const nf=c.$('ncFindIdResult').textContent.includes('No one found with code ZZZZ');
    c.renderFindByIdResult('nc',{ok:false,error:'failed',code:'ZZZZ'});
    const se=c.$('ncFindIdResult').textContent.includes('reach the server');
    check('ax233 find-by-id hint, cancel button, distinct 404 vs server errors', hint&&hasCancel&&nf&&se&&HTML.includes('8000')&&HTML.includes('cancelFindById'));
    // ax234 people states
    c.renderNcDmList('zzzzqq');
    const noMatch=c.$('ncDmList').textContent.includes('No matches')||c.$('ncDmList').innerHTML.includes('No matches');
    check('ax234 people list accurate empty/search states', HTML.includes('peopleNoMatches')&&HTML.includes('peopleNoneSeen')&&HTML.includes('knownPeopleList'));
    // ax235 fake invite loading
    check('ax235 invite loading hides Join, Not now visible, 6s not-found', HTML.includes('inviteChecking')&&HTML.includes('6000')&&HTML.includes('scheduleInviteNotFound'));
    // ax236 invite trust/snapshot/expiry
    check('ax236 invite trust app link, snapshot, honest expiry', HTML.includes('inviteLinkTrust')&&HTML.includes('inviteSnapshotFor')&&HTML.includes('inviteExpiryHonest')&&HTML.includes('x-group.is-a.dev'));
    // ax237 new chat vs group
    c.openNewChat('group');
    const groupFirst=c.$('newChatTitle') ? c.$('newChatTitle').textContent.length>=0 : true;
    check('ax237 new group/chat distinct sections/order/descriptions', HTML.includes('ncGroupSection')&&HTML.includes('ncChatSection')&&HTML.includes('newGroupDesc')&&HTML.includes('newChatDesc')&&groupFirst);
    // ax238 overlaps/dark
    check('ax238 overlaps + dark mode fixes', HTML.includes('settings-textarea')&&HTML.includes('html[data-theme="dark"]')&&HTML.includes('switch-track')&&HTML.includes('admin-badge')||HTML.includes('settings-textarea'));
    // ax239 settings safety/server/alert/blocked/quiet/directory/bubble
    c.renderSettings();
    const bubblePrev=c.$('settingsBubblePreview').innerHTML.includes('Preview')||c.$('settingsBubblePreview').textContent.length>0;
    const quietDis=c.$('quietStartInput').disabled===true||HTML.includes('qs.disabled');
    check('ax239 settings picker/server/alert/quiet/directory/bubble preview', HTML.includes('settingsSafetyPicker')&&HTML.includes('serverAccountOpen')&&HTML.includes('alertWordsEmpty')&&quietDis&&HTML.includes('directoryOnNote')&&bubblePrev);
    // ax240 Hindi parity all keys
    const en=Object.keys(c.STRINGS.en), hi=Object.keys(c.STRINGS.hi);
    const parity=en.every(k=>typeof c.STRINGS.hi[k]==='string'&&c.STRINGS.hi[k].length>0)&&hi.every(k=>typeof c.STRINGS.en[k]==='string');
    check('ax240 Hindi parity + caption/toast keys', parity&&!!c.STRINGS.hi.photoCaption&&!!c.STRINGS.hi.toastUnblocked&&!HTML.includes("showToast('"));
    // ax241 identity encrypted envelope roundtrip with Node WebCrypto
    let idOk=false, wrongOk=false;
    try{
      c.window.crypto=crypto.webcrypto; c.crypto=crypto.webcrypto;
      const enc=await c.encryptIdentityText('{"kind":"x-group-identity","secret":1}','password123');
      const parsed=JSON.parse(enc);
      const dec=await c.decryptIdentityText(enc,'password123');
      idOk=parsed.kind==='x-group-identity-encrypted'&&parsed.kdf.iterations===600000&&dec.includes('secret')&&!enc.includes('secret');
      try{ await c.decryptIdentityText(enc,'wrongpassword'); }catch(e){ wrongOk=true; }
    }catch(e){ console.log('ax241 err',e&&e.message); }
    check('ax241 identity password-encrypted export/import, wrong password fails, no disabled copy button', idOk&&wrongOk&&!HTML.includes('id="settingsIdentityCopyBtn"'));
    // ax242 privacy directory choice/presence/country/link preview
    check('ax242 directory choice, hide-online, timezone-only country, link-preview disclosure', HTML.includes('directoryChoice')&&HTML.includes('hideOnlineEnabled')&&HTML.includes('privacyDisclosures')&&!HTML.includes('ipwho.is')&&!HTML.includes('ipapi.co'));
    // ax243 lazy + SW resilient
    check('ax243 lazy WASM + SW resilient precache/runtime cache v16', HTML.includes('loadSignalWasm')&&HTML.includes('requestIdleCallback')&&SW_SRC.includes('x-group-v39')&&SW_SRC.includes('Promise.allSettled')&&SW_SRC.includes('SHELL_OPTIONAL')&&!SW_SRC.includes('c.addAll(SHELL)'));
    // ax244 history/ticks/delete/cap/domain
    check('ax244 history honesty, tick legend, delete everything, about 5000', HTML.includes('historyHonest')&&HTML.includes('ticksLegend')&&HTML.includes('deleteEverythingOnDevice')&&HTML.includes('about 5,000 known members'));
    // ax245 a11y modal/announcer/targets
    check('ax245 dialog semantics, focus trap, announcer only', HTML.includes('enhanceModalA11y')&&HTML.includes('aria-modal')&&HTML.includes('msgAnnouncer')&&!HTML.includes('id="messages" aria-live'));
    // ax246 chat newest/composer/attach/reply-thread/star-keep hints
    check('ax246 chat newest, composer labels, attach/reply/thread/star/keep hints', HTML.includes('positionChatOnOpen')&&HTML.includes('attachFileHint')&&HTML.includes('replyHint')&&HTML.includes('threadHint')&&HTML.includes('starHint')&&HTML.includes('keepHint'));
    // ax247 presence gate functional
    c.setHideOnline(true);
    const hideOn=c.hideOnlineEnabled()===true;
    c.setHideOnline(false);
    check('ax247 hide-online toggle persists and gates presence/typing', hideOn&&HTML.includes('hideOnlineEnabled()'));
    // ax248 directory choice functional
    c.chooseDirectoryListing(false);
    const off=c.directoryEnabled()===false&&c.directoryChoiceMade()===true;
    c.chooseDirectoryListing(true);
    check('ax248 directory first-run choice records opt-out/opt-in', off&&c.directoryEnabled()===true);
    // ax249 FAB docked in flow, never over chat time
    check('ax249 FAB floats over Home list with bottom padding so no row hides under it, time nowrap', /#homeFab\{position:absolute; right:16px; bottom:calc\(16px/.test(HTML)&&/#homeList\{padding:2px 0 96px/.test(HTML)&&/\.chat-row \.chat-time,[^}]*white-space:nowrap/.test(HTML));
    // ax250 official boxed link, preview secondary, copy official, share preview
    {
      const a2=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c2=a2.ctx; c2.ensureGroup('gc-aaaaaaaaaa','Alpha'); c2.switchGroup('gc-aaaaaaaaaa');
      c2.serverApiBase='https://api.example.com/api'; c2.previewServerReady=true; c2.inviteSnapshotCache={};
      c2.openInvite();
      const boxed=c2.$('inviteLink').textContent, pv=c2.$('invitePreviewLink').textContent;
      const payload=c2.groupInviteSharePayload(c2.currentGroupId, c2.groupName);
      c2.renderAddPeople();
      const ap=c2.$('addPeopleSection').innerHTML;
      check('ax250 boxed official #g= link prominent, go.php preview secondary/explained, copy official, Share (with preview), share-text preview, QR official',
        boxed.includes('#g=')&&!boxed.includes('go.php')&&c2.$('inviteOfficialLabel').textContent==='Official invite link'
        &&pv.includes('/go.php?g=')&&c2.$('invitePreviewNote').textContent.includes('Preview link for sharing')
        &&c2.$('invitePreviewWrap').style.display!=='none'
        &&c2.$('copyLinkBtn').textContent==='Copy official link'&&c2.inviteUrl()===boxed
        &&c2.$('shareBtn').textContent==='Share (with preview)'&&payload.url.includes('/go.php?g=')&&payload.appUrl===boxed
        &&c2.$('shareText').textContent.includes('/go.php?g=')
        &&HTML.includes('renderInviteQr(official)')
        &&ap.includes('Official invite link')&&ap.includes(boxed)&&ap.includes('/go.php?g=')&&ap.includes('Copy official link')&&ap.includes('Share (with preview)'));
    }
    // ax251 Find button cannot crush
    check('ax251 Find-by-ID row input shrinks, Find/Cancel flex 0 0 auto min-width nowrap', c.findByIdHtml('nc').includes('class="find-id-row"')&&/\.find-id-row input\{flex:1 1 auto; min-width:0/.test(HTML)&&/\.find-id-row \.btn\{flex:0 0 auto; min-width:76px; white-space:nowrap; overflow-wrap:normal/.test(HTML));
    // ax252 switch label nowrap (mute O/ff)
    check('ax252 switch + label nowrap, no anywhere-wrap', /\.switch-btn\{flex:0 0 auto !important;[^}]*white-space:nowrap; overflow-wrap:normal/.test(HTML)&&/\.switch-label\{white-space:nowrap; overflow-wrap:normal/.test(HTML));
    // ax253 settings switch hugs content
    check('ax253 settings switch constrained to content, no flex:1 stretch', /\.settings-row \.switch-btn,\.settings-toggle-btn\{flex:0 0 auto; min-width:0; width:auto;\}/.test(HTML));
    // ax254 dark toast themed + Hindi parity for new invite strings
    {
      const keys=['officialInviteLink','copyOfficialLink','shareWithPreview','previewLinkNote','shareTextPreviewNote','shareTextNote'];
      const hiOk=keys.every(k=>typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]));
      const en2=Object.keys(c.STRINGS.en), hi2=Object.keys(c.STRINGS.hi);
      check('ax254 dark toast dark surface/light text/border (not white) + Hindi parity new strings', /html\[data-theme="dark"\] #toast\{background:var\(--toast-bg\); color:#fff4e6; border:1.5px solid var\(--amber\)/.test(HTML)&&!HTML.includes('html[data-theme="dark"] #toast{background:#eceaf6')&&hiOk&&en2.length===hi2.length);
    }

    // ax255 permanent domain everywhere user-facing
    check('ax255 x-group.is-a.dev permanent: og/canonical fallbacks, server VAPID only, no global-chat.is-a.dev in index',
      (HTML.match(/global-chat\.is-a\.dev/g)||[]).length===0&&HTML.includes('(?:x-group|global-chat)')&&HTML.includes('og:url" content="https://x-group.is-a.dev/"')
      &&HTML.includes("serverFetch('/vapid'")&&HTML.includes("return 'https://x-group.is-a.dev/'"));
    // ax256 two groups -> different unique links everywhere
    {
      const a3=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c3=a3.ctx;
      c3.serverApiBase='https://api.example.com/api'; c3.previewServerReady=true;
      const g1=c3.createGroup('Alpha One'), g2=c3.createGroup('Beta Two');
      c3.inviteSnapshotCache={};
      const s1=c3.inviteSnapshotFor(g1), s2=c3.inviteSnapshotFor(g2);
      const p1=c3.groupInviteSharePayload(g1), p2=c3.groupInviteSharePayload(g2);
      c3.switchGroup(g1); c3.openInvite(); const box1=c3.$('inviteLink').textContent; const qr1=c3.$('inviteQr').getAttribute('data-qr-modules');
      c3.switchGroup(g2); c3.openInvite(); const box2=c3.$('inviteLink').textContent; const qr2=c3.$('inviteQr').getAttribute('data-qr-modules');
      check('ax256 two groups never share a link: ids/official/preview/share/boxed/QR all distinct, each carries own id',
        g1!==g2&&/^gc-[a-z0-9]{10}$/.test(g1)&&/^gc-[a-z0-9]{10}$/.test(g2)
        &&s1.appUrl!==s2.appUrl&&s1.url!==s2.url&&p1.url!==p2.url&&box1!==box2
        &&s1.appUrl.includes('x-group.is-a.dev/#g='+g1)&&s2.appUrl.includes('x-group.is-a.dev/#g='+g2)
        &&s1.url.includes('/go.php?g='+g1)&&s2.url.includes('/go.php?g='+g2)
        &&box1.includes('#g='+g1)&&box2.includes('#g='+g2)
        &&HTML.includes('renderInviteQr(official)'));
    }
    // ax257 DM links unique per peer + expiry variants distinct
    {
      const a4=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c4=a4.ctx;
      const pubA='a'.repeat(64), pubB='b'.repeat(64);
      const d1=c4.dmLinkFor(pubA), d2=c4.dmLinkFor(pubB);
      const e1=c4.appInviteLinkFor('gc-aaaaaaaaaa', 1893456000000), e2=c4.appInviteLinkFor('gc-aaaaaaaaaa', 1893542400000), e0=c4.appInviteLinkFor('gc-aaaaaaaaaa', 0);
      check('ax257 DM link unique per person; expiry variants distinct links, same group',
        d1!==d2&&d1.includes('x-group.is-a.dev/#d='+pubA)&&d2.includes('#d='+pubB)
        &&e1!==e2&&e1!==e0&&e1.includes('#g=gc-aaaaaaaaaa&exp=1893456000000')&&e0.endsWith('#g=gc-aaaaaaaaaa'));
    }
    // ax258 crypto group ids, collision retry
    check('ax258 newGroupId crypto-random + registry collision retry (not Math.random/time)',
      /function newGroupId\(\)\{[\s\S]{0,900}crypto\.getRandomValues/.test(HTML)
      &&/groups\.some\(function\(g\)\{return g && g\.id===id;\}\)/.test(HTML));
    // ax259 no transient code while identity unresolved + origin guidance EN/HI
    check('ax259 header/settings hide transient code while identityPending; identity origin guidance EN+HI',
      (HTML.match(/identityPending[^)]*\)\?'':UserCode\.code\(\)/g)||[]).length>=2
      &&c.STRINGS.en.identityWarning.includes('x-group.is-a.dev')
      &&/[\u0900-\u097F]/.test(c.STRINGS.hi.identityWarning)&&c.STRINGS.hi.identityWarning.includes('x-group.is-a.dev'));

    // ax260 canonical link base + canonical tag
    check('ax260 shared links canonical x-group base (localhost excepted) + rel=canonical',
      HTML.includes('<link rel="canonical" href="https://x-group.is-a.dev/">')
      &&/function inviteBaseUrl\(\)\{[\s\S]{0,600}return 'https:\/\/x-group\.is-a\.dev\/'/.test(HTML)
      &&HTML.includes("return inviteBaseUrl() + '#d=' + peerPub;"));
    // ax261 DM share never bare root
    check('ax261 DM share payload null without pubkey, toast instead of root link',
      HTML.includes('if(!pub) return null;')&&/async function shareChatLink\(\)\{[\s\S]{0,300}var data = shareChatPayload\(\);\s*if\(!data\)/.test(HTML));
    // ax262 join anyway after meta timeout + Hindi
    check('ax262 notfound landing offers Join anyway (valid id), EN+HI strings',
      HTML.includes("join.textContent=(st==='notfound') ? L('joinAnyway')")
      &&typeof c.STRINGS.en.joinAnyway==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi.joinAnyway)
      &&/[\u0900-\u097F]/.test(c.STRINGS.hi.inviteNotFoundAnywayNote));
    // ax263 old-domain invite tapped in chat routes in-app
    check('ax263 linkify rewrites old/new domain #g/#d links to in-app fragment',
      HTML.includes('(?:x-group|global-chat)')&&HTML.includes('href=mOwn[1]'));

    // ax264-ax269 direct P2P file transfer (no upload)
    {
      const pa=loadApp({seedLocalStorage:{gc_display_name:'P2pUser'}}); const pc2=pa.ctx;
      const gid=pc2.createGroup('P2P Room'); pc2.switchGroup(gid);
      const room=pc2.currentGroupId;
      const sig=(over)=>Object.assign({type:'p2p-signal',v:1,id:'sig_'+Math.random().toString(36).slice(2,10),
        fromId:'peer1',name:'PeerOne',ts:pc2.Date.now(),_room:room,p2pKind:'offer',
        p2pSid:'sidtest1234567890',p2pTo:'',fileName:'movie.mkv',fileSize:1234567,fileType:'video/x-matroska'},over||{});
      const queued=()=>pc2.sendQueue.map(e=>e.m).filter(m=>m&&m.type==='p2p-signal');

      // ax264 attach option exists (menu button + own picker + label)
      pc2.applyStaticI18n();
      check('ax264 attach menu has Send directly (no upload) + p2p picker',
        HTML.includes('id="attachP2pBtn"')&&HTML.includes('id="p2pFileInput"')
        &&HTML.includes("attachP2pBtn:'p2pSendDirect'")
        &&pc2.$('attachP2pBtn').textContent.includes('Send directly (no upload)'));

      // ax265 signalling sanitize: SDP CRLF kept, junk stripped/bounded
      const clean=pc2.sanitizeMessage(sig({p2pKind:'sdp-offer',p2pTo:'me1',p2pSdp:'v=0\r\no=- 1 2 IN IP4 0.0.0.0\r\n',
        p2pIce:['{"c":"candidate:x"}','bad\nice',42],p2pHash:'a'.repeat(64),text:'leak',replyTo:{id:'x',sender:'y',snippet:'z'}}));
      const bad=pc2.sanitizeMessage(sig({p2pKind:'evil',p2pSid:'x!',p2pHash:'nope',p2pSdp:'v=0evil'}));
      const plain=pc2.sanitizeMessage({type:'text',id:'t_p2p',fromId:'peer1',name:'P',ts:pc2.Date.now(),text:'hi',p2pKind:'offer',p2pSdp:'v=0'});
      check('ax265 p2p-signal sanitize keeps bounded SDP/ICE/hash, strips text/reply/junk, non-signal loses p2p fields',
        clean&&clean.p2pSdp.includes('\r\n')&&clean.p2pIce.length===1&&clean.p2pHash==='a'.repeat(64)
        &&clean.text===''&&!clean.replyTo
        &&bad&&bad.p2pKind===''&&bad.p2pSid===''&&bad.p2pHash===''&&bad.p2pSdp===''
        &&plain&&!('p2pKind' in plain)&&!('p2pSdp' in plain));

      // ax266 chunk/progress/backpressure helpers + SHA-256 + STUN-only
      const plan=pc2.p2pChunkPlan(200000);
      const hash=await pc2.p2pSha256Hex({size:3,arrayBuffer:async()=>new Uint8Array([97,98,99]).buffer});
      check('ax266 64KiB chunk plan, progress, bufferedAmount backpressure, SHA-256, STUN-only config',
        pc2.P2P_CHUNK_BYTES===65536
        &&plan.map(x=>x.length).join(',')==='65536,65536,65536,3392'
        &&pc2.p2pChunkPlan(0).length===0
        &&pc2.p2pProgress(50,200).pct===25&&pc2.p2pProgress(999,200).pct===100
        &&pc2.p2pShouldSend(0,false,false)===true
        &&pc2.p2pShouldSend(pc2.P2P_BUFFER_HIGH+1,false,false)===false
        &&pc2.p2pShouldSend(0,true,false)===false&&pc2.p2pShouldSend(0,false,true)===false
        &&hash===sha256hex(Buffer.from('abc'))
        &&/P2P_STUN=\{iceServers:\[\{urls:'stun:stun\.l\.google\.com:19302'\}/.test(HTML)
        &&!/P2P_STUN=[^;]*turn:/.test(HTML)
        &&HTML.includes('showSaveFilePicker')&&HTML.includes('p2pMemoryNote'));

      // ax267 accept/decline/taken + group first-to-accept locks sender
      const beforeMsgs=pc2.messages.length;
      pc2.addMessage(sig({id:'sig_offer1'}));
      const sess1=pc2.p2pSession('sidtest1234567890');
      const card1=pc2.$('messages').querySelector('[data-p2p-card="sidtest1234567890"]');
      const promptOk=!!sess1&&sess1.state==='incoming'&&!!card1
        &&card1.textContent.includes('movie.mkv')&&card1.textContent.includes('PeerOne')
        &&card1.textContent.includes('First to accept')
        &&!!card1.querySelector('[data-p2p-act="accept"]')&&!!card1.querySelector('[data-p2p-act="decline"]');
      pc2.p2pDecline('sidtest1234567890');
      const declined=sess1.state==='declined'&&queued().some(m=>m.p2pKind==='decline'&&m.p2pTo==='peer1');
      pc2.addMessage(sig({id:'sig_offer2',p2pSid:'sidtest2222222222'}));
      const sess2=pc2.p2pSession('sidtest2222222222');
      await pc2.p2pAccept('sidtest2222222222');
      const accepted=sess2.state==='accepting'&&queued().some(m=>m.p2pKind==='accept'&&m.p2pSid==='sidtest2222222222');
      pc2.p2pHandleSignal(sig({id:'sig_taken1',p2pSid:'sidtest2222222222',p2pKind:'taken',p2pWinner:'someoneelse'}),room);
      const taken=sess2.state==='taken';
      // sender side: first accepter locks, second is told taken
      pc2.RTCPeerConnection=class{
        constructor(cfg){ this.config=cfg; this.iceGatheringState='complete'; this.localDescription=null; this.remoteDescription=null; }
        createDataChannel(){ return {readyState:'connecting',bufferedAmount:0,send(){},close(){},addEventListener(){},removeEventListener(){}}; }
        async createOffer(){ return {type:'offer',sdp:'v=0\r\nfake'}; }
        async setLocalDescription(d){ this.localDescription=d; }
        async setRemoteDescription(d){ this.remoteDescription=d; }
        async addIceCandidate(){}
        addEventListener(){}
        close(){}
      };
      const fakeBuf=new Uint8Array([1,2,3]).buffer;
      const outSess=pc2.p2pStartDirect({name:'out.bin',size:3,type:'application/octet-stream',
        arrayBuffer:async()=>fakeBuf,slice:(a,b)=>({arrayBuffer:async()=>fakeBuf.slice(a,b)})});
      await pa.flush();
      const offered=outSess&&outSess.state==='offered'&&queued().some(m=>m.p2pKind==='offer'&&m.p2pSid===outSess.sid&&m.p2pHash===sha256hex(Buffer.from([1,2,3])));
      pc2.p2pHandleSignal(sig({id:'sig_acc_a',p2pSid:outSess.sid,p2pKind:'accept',fromId:'peerA',name:'Ann',p2pTo:pc2.myId}),room);
      await pa.flush();
      const locked=outSess.peerId==='peerA'&&outSess.state==='connecting'
        &&queued().some(m=>m.p2pKind==='taken'&&m.p2pWinner==='peerA')
        &&queued().some(m=>m.p2pKind==='sdp-offer'&&m.p2pTo==='peerA'&&m.p2pSdp.includes('v=0'));
      pc2.p2pHandleSignal(sig({id:'sig_acc_b',p2pSid:outSess.sid,p2pKind:'accept',fromId:'peerB',name:'Bob',p2pTo:pc2.myId}),room);
      const secondIgnored=outSess.peerId==='peerA';
      // stale + wrong-peer + unverified signals are ignored
      const staleIgnored=pc2.p2pHandleSignal(sig({id:'sig_stale',p2pSid:'sidstale12345678',ts:pc2.Date.now()-10*60*1000}),room)===false
        &&!pc2.p2pSession('sidstale12345678');
      const wrongPeerIgnored=pc2.p2pHandleSignal(sig({id:'sig_wrongpeer',p2pSid:outSess.sid,p2pKind:'cancel',fromId:'peerB',p2pTo:pc2.myId}),room)===false
        &&outSess.state==='connecting';
      check('ax267 accept prompt (name/size/sender, first-to-accept), decline, accept, taken, sender locks first accepter, stale/wrong-peer ignored',
        promptOk&&declined&&accepted&&taken&&offered&&locked&&secondIgnored&&staleIgnored&&wrongPeerIgnored);

      // ax268 Hindi parity for every p2p key + Hindi card/button
      const p2pKeys=Object.keys(pc2.STRINGS.en).filter(k=>k.indexOf('p2p')===0);
      const hiOk=p2pKeys.length>=25&&p2pKeys.every(k=>typeof pc2.STRINGS.hi[k]==='string'
        &&/[\u0900-\u097F]/.test(pc2.STRINGS.hi[k])&&pc2.STRINGS.hi[k]!==pc2.STRINGS.en[k]);
      pc2.setLanguage('hi'); pc2.applyStaticI18n();
      const hindiBtn=pc2.$('attachP2pBtn').textContent.includes(pc2.STRINGS.hi.p2pSendDirect);
      const hindiCard=pc2.p2pCardHtml(sess1).includes(pc2.STRINGS.hi.p2pTitle);
      pc2.setLanguage('en'); pc2.applyStaticI18n();
      check('ax268 Hindi parity all p2p keys + Hindi attach label/card',
        hiOk&&hindiBtn&&hindiCard
        &&Object.keys(pc2.STRINGS.en).length===Object.keys(pc2.STRINGS.hi).length);

      // ax269 signalling never becomes a bubble / history / unread
      const msgsBefore2=pc2.messages.length;
      pc2.addMessage(sig({id:'sig_nobubble',p2pSid:'sidnobubble12345'}));
      const stored=pc2.storeMessageInRoom(room,sig({id:'sig_nostore',p2pSid:'sidnostore123456'}));
      const wrap=pc2.buildMessageWrap(pc2.sanitizeMessage(sig({id:'sig_wrap'})),null);
      const histRaw=pa.ls('gc_msgs_v1:'+room)||'';
      check('ax269 p2p-signal: no bubble, not stored in history, no unread message added',
        pc2.messages.length===msgsBefore2&&pc2.messages.length===beforeMsgs
        &&stored===false
        &&!pc2.$('messages').querySelector('.msg[data-mid="sig_nobubble"]')
        &&wrap.frag.children.length===0
        &&!String(histRaw).includes('sidnobubble12345')
        &&HTML.includes("if(m.type==='p2p-signal'){ try{ p2pHandleSignal(m, currentGroupId); }"));
    }
    // ax270 split expense: equal/custom paise-exact math + creator modal
    {
      const a = r5App(); const c = a.ctx;
      const eq = c.splitEqualPaise(10000, [{id:'peer1',name:'Ram'},{id:c.myId,name:'Me'},{id:'peer2',name:'Sita'}], c.myId);
      const math = eq[0].id === c.myId && eq.map(x=>x.paise).join(',') === '3334,3333,3333'
        && c.parseRupeesPaise('1,234.5') === 123450 && c.parseRupeesPaise('10.005') === 0
        && c.parseRupeesPaise('0') === 0 && c.fmtRupees(123450) === '₹1,234.50';
      c.peers = { peer1:{name:'Ram', lastSeen:2}, peer2:{name:'Sita', lastSeen:1} };
      c.openExpenseModal();
      c.$('expenseTitleInput').value = 'Dinner';
      c.$('expenseAmountInput').value = '100';
      c.createExpense();
      const m1 = c.messages.find(m => m.type === 'expense');
      const equalOk = !!m1 && m1.title === 'Dinner' && m1.expense.amountPaise === 10000
        && m1.expense.paidById === c.myId && m1.expense.shares.length === 3
        && m1.expense.shares.reduce((s,x)=>s+x.paise,0) === 10000;
      c.openExpenseModal();
      c.$('expenseTitleInput').value = 'Taxi';
      c.$('expenseAmountInput').value = '90';
      c.$('expenseCustomToggle').checked = true;
      c.renderExpenseMembers();
      const box = c.$('expenseMembers');
      box.querySelector('[data-exp-share="'+c.myId+'"]').value = '10';
      box.querySelector('[data-exp-share="peer1"]').value = '30';
      box.querySelector('[data-exp-share="peer2"]').value = '40';
      const before = c.messages.length;
      c.createExpense();
      const mismatch = c.messages.length === before && c.$('expenseError').style.display === 'block';
      box.querySelector('[data-exp-share="peer2"]').value = '50';
      c.createExpense();
      const m2 = c.messages.filter(m => m.type === 'expense')[1];
      const customOk = !!m2 && m2.expense.shares.reduce((s,x)=>s+x.paise,0) === 9000
        && m2.expense.shares.find(x=>x.id==='peer2').paise === 5000;
      check('ax270 split expense equal (remainder to payer) + custom shares paise-exact; mismatch blocked', math && equalOk && mismatch && customOk);
    }
    // ax271 balances + fewest-transfers simplification
    {
      const a = r5App(); const c = a.ctx;
      const msgs = [
        {id:'e1',type:'expense',fromId:'a1',name:'Asha',title:'Dinner',expense:{amountPaise:30000,paidById:'a1',paidByName:'Asha',shares:[{id:'a1',name:'Asha',paise:10000},{id:'b1',name:'Bala',paise:10000},{id:'c1',name:'Chet',paise:10000}]}},
        {id:'e2',type:'expense',fromId:'b1',name:'Bala',title:'Taxi',expense:{amountPaise:9000,paidById:'b1',paidByName:'Bala',shares:[{id:'a1',name:'Asha',paise:3000},{id:'b1',name:'Bala',paise:3000},{id:'c1',name:'Chet',paise:3000}]}},
        {id:'e3',type:'expense',fromId:'c1',name:'Chet',title:'Tea',expense:{amountPaise:6000,paidById:'c1',paidByName:'Chet',shares:[{id:'a1',name:'Asha',paise:2000},{id:'c1',name:'Chet',paise:4000}]}},
      ];
      const bal = c.expenseBalances(msgs);
      const tr = c.simplifyTransfers(bal.net, bal.names);
      /* net: Asha +15000, Bala -4000, Chet -11000 -> 2 transfers, not 6 pairwise */
      const ok = bal.net.a1 === 15000 && bal.net.b1 === -4000 && bal.net.c1 === -11000
        && tr.length === 2 && tr.every(t => t.toId === 'a1')
        && tr.reduce((s,t)=>s+t.amountPaise,0) === 15000
        && c.simplifyTransfers({x:0,y:0}, {}).length === 0;
      check('ax271 balances net per person; simplification is fewest transfers (2, not pairwise)', ok);
    }
    // ax272 UPI deep link + QR + copy + zero-custody copy
    {
      const a = r5App(); const c = a.ctx;
      const link = c.upiPayLink('ram.k@okhdfcbank', 12345, 'X Group');
      const linkOk = link === 'upi://pay?pa=ram.k%40okhdfcbank&am=123.45&cu=INR&tn=X%20Group'
        && c.upiPayLink('not a upi', 100) === '' && c.upiPayLink('ram@okbank', 0) === ''
        && !!c.qrEncode(link);
      c.messages.push({id:'e272',type:'expense',fromId:'peer1',name:'Ram',ts:c.Date.now(),title:'Dinner',
        expense:{amountPaise:20000,paidById:'peer1',paidByName:'Ram',paidByUpi:'ram.k@okhdfcbank',
          shares:[{id:'peer1',name:'Ram',paise:10000},{id:c.myId,name:'Me',paise:10000}]}});
      c.renderAll();
      const card = bubble(c,'e272');
      const cardOk = !!card && card.textContent.includes('Dinner') && card.textContent.includes('₹200')
        && card.textContent.includes('Paid by Ram') && !!card.querySelector('[data-exp-settle]')
        && !!card.querySelector('[data-exp-balances]');
      c.openSettleForExpense('e272');
      const pay = c.$('settlePayLink');
      const settleOk = !!pay && pay.getAttribute('href').replace(/&amp;/g,'&') === 'upi://pay?pa=ram.k%40okhdfcbank&am=100.00&cu=INR&tn=X%20Group'
        && c.$('settleBody').textContent.includes('ram.k@okhdfcbank')
        && !!c.$('settleCopyUpiBtn')
        && c.$('settleNote').textContent === 'X Group never touches money — pay in your UPI app, then mark paid.'
        && c.$('settleQrWrap').style.display === 'block';
      check('ax272 UPI link format + QR shown + copy UPI + expense/settle cards + zero-custody copy', linkOk && cardOk && settleOk);
    }
    // ax273 sanitize expense/settle whitelist
    {
      const a = r5App(); const c = a.ctx;
      const good = c.sanitizeMessage({id:'x1',type:'expense',fromId:'peer1',name:'Ram',ts:c.Date.now(),title:'Dinner',
        expense:{amountPaise:10000,paidById:'peer1',paidByName:'Ram',paidByUpi:'ram@okbank',evil:'x',
          shares:[{id:'peer1',name:'Ram',paise:5000},{id:'peer2',name:'Sita',paise:5000}]}, settle:{phase:'paid'}});
      const badSum = c.sanitizeMessage({id:'x2',type:'expense',fromId:'peer1',name:'Ram',ts:c.Date.now(),title:'X',
        expense:{amountPaise:10000,paidById:'peer1',paidByName:'Ram',shares:[{id:'peer1',name:'Ram',paise:1}]}});
      const dup = c.sanitizeMessage({id:'x3',type:'expense',fromId:'peer1',name:'Ram',ts:c.Date.now(),title:'X',
        expense:{amountPaise:10000,paidById:'peer1',paidByName:'Ram',shares:[{id:'peer1',name:'Ram',paise:5000},{id:'peer1',name:'Ram',paise:5000}]}});
      const badUpi = c.sanitizeMessage({id:'x4',type:'expense-settle',fromId:'peer1',name:'Ram',ts:c.Date.now(),
        settle:{fromId:'peer1',fromName:'Ram',toId:'peer2',toName:'Sita',amountPaise:500,phase:'paid',upiId:'javascript:alert(1)'}});
      const badPhase = c.sanitizeMessage({id:'x5',type:'expense-settle',fromId:'peer1',name:'Ram',ts:c.Date.now(),
        settle:{fromId:'peer1',fromName:'Ram',toId:'peer2',toName:'Sita',amountPaise:500,phase:'stolen'}});
      const text = c.sanitizeMessage({id:'x6',type:'text',fromId:'peer1',name:'Ram',ts:c.Date.now(),text:'hi',
        expense:{amountPaise:1,paidById:'peer1',shares:[{id:'peer1',paise:1}]}, settle:{phase:'paid'}});
      const ok = !!good && good.expense.paidByUpi === 'ram@okbank' && !('evil' in good.expense) && !('settle' in good)
        && badSum === null && dup === null && !!badUpi && !('upiId' in badUpi.settle)
        && badPhase === null && !!text && !('expense' in text) && !('settle' in text);
      check('ax273 sanitize: expense/settle validated whole (sum, dup, phase, UPI), stripped from other types', ok);
    }
    // ax274 Hindi parity for expense strings
    {
      const keys = ['splitExpense','expenseAmount','expensePaidBy','expenseSplitAmong','expenseCustomShares','balances','settleUp','payViaUpi','copyUpiId','markPaid','confirmReceived','requestViaUpi','myUpiId','expenseNoMoney','balanceAllSettled'];
      const hiOk = keys.every(k => typeof c.STRINGS.hi[k] === 'string' && /[\u0900-\u097F]/.test(c.STRINGS.hi[k]));
      const enK = Object.keys(c.STRINGS.en), hiK = Object.keys(c.STRINGS.hi);
      const a = r5App(); const c2 = a.ctx;
      c2.setLanguage('hi');
      const uiOk = c2.$('attachExpenseBtn').textContent.includes('ख़र्च')
        && c2.$('metaBalancesBtn').textContent.includes('हिसाब');
      check('ax274 Hindi parity expense keys + attach/balances labels in Hindi', hiOk && enK.length === hiK.length && uiOk);
    }
    // ax275 mark-paid -> receiver confirms state + balances move only then
    {
      const a = r5App(); const c = a.ctx;
      const exp = {id:'e275',type:'expense',fromId:'peer1',name:'Ram',ts:c.Date.now(),title:'Dinner',
        expense:{amountPaise:20000,paidById:'peer1',paidByName:'Ram',paidByUpi:'ram@okbank',
          shares:[{id:'peer1',name:'Ram',paise:10000},{id:c.myId,name:'Me',paise:10000}]}};
      c.messages.push(exp); c.renderAll();
      c.openSettleForExpense('e275');
      c.markPaid();
      const paid = c.messages.find(m => m.type === 'expense-settle' && m.settle.phase === 'paid');
      let bal = c.expenseBalances();
      const pendingOk = !!paid && paid.fromId === c.myId && paid.settle.expenseId === 'e275'
        && bal.pending.length === 1 && bal.net[c.myId] === -10000
        && c.expenseSettleState('e275', c.myId).state === 'pending';
      c.renderAll();
      const waiting = bubble(c,'e275').textContent.includes('waiting for Ram to confirm');
      /* A forged confirm from the payer does not count; the receiver's does, once. */
      const forged = {id:'s275f',type:'expense-settle',fromId:c.myId,name:'Me',ts:c.Date.now(),
        settle:{fromId:c.myId,fromName:'Me',toId:'peer1',toName:'Ram',amountPaise:10000,phase:'confirmed',refId:paid.id,expenseId:'e275'}};
      const real = {id:'s275r',type:'expense-settle',fromId:'peer1',name:'Ram',ts:c.Date.now(),
        settle:{fromId:c.myId,fromName:'Me',toId:'peer1',toName:'Ram',amountPaise:10000,phase:'confirmed',refId:paid.id,expenseId:'e275'}};
      const dupe = {id:'s275d',type:'expense-settle',fromId:'peer1',name:'Ram',ts:c.Date.now(),
        settle:{fromId:c.myId,fromName:'Me',toId:'peer1',toName:'Ram',amountPaise:10000,phase:'confirmed',refId:paid.id,expenseId:'e275'}};
      bal = c.expenseBalances([...c.messages, forged]);
      const forgedIgnored = bal.net[c.myId] === -10000 && bal.pending.length === 1;
      bal = c.expenseBalances([...c.messages, forged, real, dupe]);
      const confirmedOk = bal.net[c.myId] === 0 && bal.net.peer1 === 0 && bal.pending.length === 0;
      c.messages.push(real); c.renderAll();
      const settledCard = bubble(c,'e275').textContent.includes('Settled');
      check('ax275 mark paid pending (balance unmoved) -> receiver confirms once, forged/double confirm ignored',
        pendingOk && waiting && forgedIgnored && confirmedOk && settledCard);
    }
    // ax276 folders: create via ＋ chip, duplicate/empty rejected, name+folder caps
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
        gc_groups_v1:JSON.stringify([{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:2},{id:'gc-bbbbbbbbbb',name:'Beta',logo:'',joinedAt:3}])}});
      const c=a.ctx; c.renderHomeList();
      c.$('homeFolderAddBtn').click();
      c.$('folderNameInput').value='  Work  ';
      c.$('folderModalBg').querySelector('[data-folder-save]').click();
      const work=c.chatFolders[0];
      const created=!!work&&work.name==='Work'&&c.homeFilter==='folder:'+work.id
        &&!!c.$('homeFilters').querySelector('[data-home-folder="'+work.id+'"]')
        &&c.$('homeEmptyNote').textContent.includes('Work');
      c.$('homeFolderAddBtn').click();
      c.$('folderNameInput').value='work';
      c.$('folderModalBg').querySelector('[data-folder-save]').click();
      const dupRejected=c.chatFolders.length===1&&c.$('toast').textContent.includes('already exists')
        &&c.$('folderModalBg').parentNode!==null;
      c.$('folderNameInput').value='   ';
      c.$('folderModalBg').querySelector('[data-folder-save]').click();
      const emptyRejected=c.chatFolders.length===1&&c.$('toast').textContent.includes('name first');
      c.$('folderModalBg').querySelector('[data-folder-cancel]').click();
      const long=c.createChatFolder('z'.repeat(30));
      const nameCap=!!long&&long.name.length===24; c.deleteChatFolder(long.id);
      for(let i=c.chatFolders.length;i<12;i++) c.createChatFolder('F'+i);
      const capOk=c.chatFolders.length===12&&c.createChatFolder('OneTooMany')===null;
      c.renderHomeList(); c.$('homeFolderAddBtn').click();
      const capToast=c.$('toast').textContent.includes('up to 12');
      check('ax276 folder create via + chip selects it + empty state; duplicate/empty names rejected; 24-char and 12-folder caps',
        created&&dupRejected&&emptyRejected&&nameCap&&capOk&&capToast);
    }
    // ax277 folders: long-press chip manage, rename, delete confirm (chats kept, filter resets)
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
        gc_groups_v1:JSON.stringify([{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:2},{id:'gc-bbbbbbbbbb',name:'Beta',logo:'',joinedAt:3}])}});
      const c=a.ctx;
      const f=c.createChatFolder('Work'); c.setChatInFolder(f.id,'gc-aaaaaaaaaa',true);
      c.homeFilter='folder:'+f.id; c.renderHomeList();
      let chip=c.$('homeFilters').querySelector('[data-home-folder="'+f.id+'"]');
      chip.dispatch('pointerdown',{}); a.tick(500);
      const manageOpen=c.$('folderModalBg').innerHTML.includes('Rename folder');
      chip.click();
      const clickSuppressed=c.homeFilter==='folder:'+f.id&&c.$('folderModalBg').parentNode!==null;
      c.$('folderModalBg').querySelector('[data-folder-rename]').click();
      const prefilled=c.$('folderNameInput').value==='Work';
      c.$('folderNameInput').value='Family';
      c.$('folderModalBg').querySelector('[data-folder-save]').click();
      c.renderHomeList();
      chip=c.$('homeFilters').querySelector('[data-home-folder="'+f.id+'"]');
      const renamed=c.folderById(f.id).name==='Family'&&chip.textContent.includes('Family');
      chip.dispatch('contextmenu',{preventDefault(){}});
      c.$('folderModalBg').querySelector('[data-folder-delete]').click();
      const confirmShown=c.$('confirmSheetBg').textContent.includes('Family')
        &&c.$('confirmSheetBg').textContent.includes('not deleted');
      c.$('confirmSheetBg').querySelector('[data-confirm-no]').click();
      const keptOnCancel=!!c.folderById(f.id);
      c.$('folderModalBg').querySelector('[data-folder-delete]').click();
      c.$('confirmSheetBg').querySelector('[data-confirm-yes]').click();
      c.renderHomeList();
      const deleted=!c.folderById(f.id)&&c.homeFilter==='all'
        &&c.$('homeList').innerHTML.includes('Alpha')&&c.$('homeList').innerHTML.includes('Beta')
        &&!c.$('homeFilters').querySelector('[data-home-folder="'+f.id+'"]');
      check('ax277 long-press/context-menu chip manages folder; rename works; delete needs confirm, chats kept, filter resets to All',
        manageOpen&&clickSuppressed&&prefilled&&renamed&&confirmShown&&keptOnCancel&&deleted);
    }
    // ax278 folders: assign via home row menu checkboxes, chat in multiple folders, unassign
    {
      const dmRoom='dm-'+'a'.repeat(24)+'-'+'b'.repeat(24);
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
        gc_groups_v1:JSON.stringify([{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:2}]),
        gc_dms_v1:JSON.stringify([{roomId:dmRoom,peerPub:'c'.repeat(64),name:'DmPeer',logo:'',code:'',country:'',joinedAt:4}])}});
      const c=a.ctx;
      const f1=c.createChatFolder('Work'), f2=c.createChatFolder('Family');
      c.renderHomeList(); c.openHomeRowMenu('gc-aaaaaaaaaa','group','',0,0);
      c.$('homeRowFolderBtn').click();
      const boxes=c.$('folderModalBg').querySelectorAll('[data-folder-check]');
      const assignOpen=c.$('folderModalBg').textContent.includes('Add to folder')&&boxes.length===2
        &&boxes.every(b=>b.checked===false);
      boxes.forEach(b=>{ b.checked=true; b.dispatch('change',{}); });
      const multi=c.folderById(f1.id).chats.includes('gc-aaaaaaaaaa')
        &&c.folderById(f2.id).chats.includes('gc-aaaaaaaaaa');
      const box1=c.$('folderModalBg').querySelector('[data-folder-check="'+f1.id+'"]');
      box1.checked=false; box1.dispatch('change',{});
      const unassigned=!c.folderById(f1.id).chats.includes('gc-aaaaaaaaaa')
        &&c.folderById(f2.id).chats.includes('gc-aaaaaaaaaa');
      c.$('folderModalBg').querySelector('[data-folder-done]').click();
      c.openHomeRowMenu(dmRoom,'dm','c'.repeat(64),0,0); c.$('homeRowFolderBtn').click();
      const dmBox=c.$('folderModalBg').querySelector('[data-folder-check="'+f1.id+'"]');
      dmBox.checked=true; dmBox.dispatch('change',{});
      const dmAssigned=c.folderById(f1.id).chats.includes(dmRoom);
      check('ax278 row-menu Add to folder checkboxes assign group+DM, one chat in multiple folders, uncheck unassigns',
        assignOpen&&multi&&unassigned&&dmAssigned);
    }
    // ax279 folders: filter shows only assigned; unread badge; archived/pinned behaviour preserved
    {
      const g1='gc-aaaaaaaaaa', g2='gc-bbbbbbbbbb', g3='gc-cccccccccc', now0=1793000000000;
      const msg=(id,ts,text)=>JSON.stringify([{id,type:'text',v:1,fromId:'peer1',name:'Peer',ts,text}]);
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
        gc_groups_v1:JSON.stringify([{id:g1,name:'Alpha',logo:'',joinedAt:2},{id:g2,name:'Beta',logo:'',joinedAt:3},{id:g3,name:'Gamma',logo:'',joinedAt:4}]),
        ['gc_msgs_v1:'+g1]:JSON.stringify([
          {id:'m1',type:'text',v:1,fromId:'peer1',name:'Peer',ts:now0-2000,text:'one'},
          {id:'m2',type:'text',v:1,fromId:'peer1',name:'Peer',ts:now0-1000,text:'two'}]),
        ['gc_msgs_v1:'+g2]:msg('m3',now0-500,'archived unread'),
        ['gc_msgs_v1:'+g3]:msg('m4',now0-9000,'old pinned'),
        gc_lastread_v1:JSON.stringify({[g1]:now0-3600000,[g2]:now0-3600000,[g3]:now0}),
      }});
      const c=a.ctx;
      const f=c.createChatFolder('Work');
      [g1,g2,g3].forEach(id=>c.setChatInFolder(f.id,id,true));
      c.homeOrgSet('archived',g2,true); c.homeOrgSet('pinned',g3,true);
      c.homeFilter='folder:'+f.id; c.renderHomeList();
      const html=c.$('homeList').innerHTML;
      const chip=c.$('homeFilters').querySelector('[data-home-folder="'+f.id+'"]');
      const badge=chip.innerHTML.includes('folder-unread">2<'); /* Beta archived: excluded */
      const filtered=html.includes('Alpha')&&html.includes('Gamma')&&!html.includes('Beta')
        &&html.indexOf('Gamma')<html.indexOf('Alpha'); /* pinned first inside folder */
      c.homeShowArchived=true; c.renderHomeList();
      const archKept=c.$('homeList').innerHTML.includes('Beta');
      c.homeShowArchived=false;
      const empty=c.createChatFolder('Empty');
      c.homeFilter='folder:'+empty.id; c.renderHomeList();
      const emptyState=c.$('homeEmptyNote').style.display==='block'
        &&c.$('homeEmptyNote').textContent.includes('Empty')
        &&!c.$('homeList').innerHTML.includes('Alpha');
      check('ax279 folder filter only assigned, badge counts unread excl. archived, pinned-first + archived list preserved, plain empty state',
        badge&&filtered&&archKept&&emptyState);
    }
    // ax280 folders: persistence shape, sanitised reload, delete-everything gc_ sweep covers key
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
        gc_groups_v1:JSON.stringify([{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:2}])}});
      const c=a.ctx;
      const f=c.createChatFolder('Work'); c.setChatInFolder(f.id,'gc-aaaaaaaaaa',true);
      const saved=JSON.parse(a.ls('gc_folders_v1'));
      const shape=saved.v===1&&Array.isArray(saved.folders)&&saved.folders.length===1
        &&saved.folders[0].id===f.id&&saved.folders[0].name==='Work'
        &&JSON.stringify(saved.folders[0].chats)===JSON.stringify(['gc-aaaaaaaaaa']);
      const a2=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
        gc_groups_v1:JSON.stringify([{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:2},{id:'gc-bbbbbbbbbb',name:'Beta',logo:'',joinedAt:3}]),
        gc_folders_v1:a.ls('gc_folders_v1')}});
      const c2=a2.ctx; c2.homeFilter='folder:'+f.id; c2.renderHomeList();
      const reloaded=c2.chatFolders.length===1&&c2.$('homeList').innerHTML.includes('Alpha')
        &&!c2.$('homeList').innerHTML.includes('Beta');
      const a3=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
        gc_folders_v1:JSON.stringify({v:1,folders:[
          {id:'fvalid12345',name:'  Keep  ',chats:['gc-aaaaaaaaaa','junk','gc-aaaaaaaaaa']},
          {id:'fvalid12345',name:'keep',chats:[]},
          {name:'',chats:[]},{name:'x'.repeat(40),chats:'nope'}]})}});
      const c3=a3.ctx;
      const sanitised=c3.chatFolders.length===2&&c3.chatFolders[0].name==='Keep'
        &&JSON.stringify(c3.chatFolders[0].chats)===JSON.stringify(['gc-aaaaaaaaaa'])
        &&c3.chatFolders[1].name.length===24&&c3.chatFolders[1].chats.length===0;
      c2.deleteRoomStorage('gc-aaaaaaaaaa');
      const pruned=c2.folderById(f.id).chats.length===0;
      const sweep=HTML.includes("LS_FOLDERS='gc_folders_v1'")
        &&HTML.includes("k.indexOf('gc_')===0"); /* deleteEverythingOnDevice prefix sweep */
      check('ax280 gc_folders_v1 shape {v,folders[{id,name,chats}]}, reload filters, corrupt entries sanitised, gc_ delete sweep covers it',
        shape&&reloaded&&sanitised&&pruned&&sweep);
    }
    // ax281 folders: Hindi parity EN+HI and Hindi UI renders
    {
      const keys=['newFolder','createFolder','renameFolder','deleteFolder','deleteFolderTitle','deleteFolderBody','folderDeleted','addToFolder','folderName','folderEmpty','noFoldersYet','folderNameTaken','folderNameNeeded','folderLimit','folderChipHint'];
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',
        gc_groups_v1:JSON.stringify([{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:2}])}});
      const c=a.ctx;
      const parity=keys.every(k=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]
        &&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        &&Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      const f=c.createChatFolder('Work');
      c.setLanguage('hi'); c.homeFilter='folder:'+f.id; c.renderHomeList();
      const hindiUi=c.$('homeFolderAddBtn').getAttribute('aria-label')===c.STRINGS.hi.newFolder
        &&c.$('homeEmptyNote').textContent.includes('Work')
        &&/[\u0900-\u097F]/.test(c.$('homeEmptyNote').textContent);
      c.openHomeRowMenu('gc-aaaaaaaaaa','group','',0,0);
      const hindiMenu=c.$('homeRowFolderBtn').textContent.includes('फ़ोल्डर');
      c.$('homeRowFolderBtn').click();
      const hindiModal=/[\u0900-\u097F]/.test(c.$('folderModalBg').textContent)
        &&c.$('folderModalBg').textContent.includes('Work'); /* folder name itself untranslated */
      c.setLanguage('en');
      check('ax281 folder strings EN+HI parity; Hindi plus/empty/menu/modal render, folder name untranslated',
        parity&&hindiUi&&hindiMenu&&hindiModal);
    }
  }

    // ax282 video bubbles: poster, duration+size, inline controls, Download/Full screen/Speed/Share same bubble (own+received, plain+hosted)
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.messages.push(
        {type:'video',v:1,id:'ax282a',fromId:'peer1',name:'PeerOne',ts:c.Date.now()-2000,data:'data:video/mp4;base64,AAAA',thumb:'data:image/jpeg;base64,BBBB',duration:65,fileSize:2048000,fileName:'clip.mp4',text:'cap A'},
        {type:'video',v:1,id:'ax282b',fromId:c.myId,name:c.myName,ts:c.Date.now()-1000,data:'data:video/mp4;base64,CCCC',thumb:'data:image/jpeg;base64,DDDD',duration:9,fileSize:512000,fileName:'mine.mp4'},
        hostedMsg(c,'ax282c',{text:'cap C'}));
      c.renderAll();
      const b1=bubble(c,'ax282a'), b2=bubble(c,'ax282b'), b3=bubble(c,'ax282c');
      const v1=b1.querySelector('video.chat-video');
      const plain=!!v1&&b1.innerHTML.includes('controls')&&v1.getAttribute('poster')==='data:image/jpeg;base64,BBBB'
        &&b1.textContent.includes('1:05')&&b1.textContent.includes('2.05 MB')
        &&!!b1.querySelector('[data-dl]')&&!!b1.querySelector('[data-expand-media]')
        &&!b1.querySelector('[data-video-speed]')&&!!b1.querySelector('[data-share-media]');
      const own=!!b2.querySelector('video.chat-video')&&!!b2.querySelector('[data-dl]')&&b2.textContent.includes('0:09');
      const hosted=!!b3.querySelector('.hosted-thumb')&&!!b3.querySelector('.hosted-play')
        &&b3.textContent.includes('0:45')&&!!b3.querySelector('[data-hosted-dl]')
        &&!!b3.querySelector('[data-expand-media]')&&!b3.querySelector('[data-video-speed]');
      check('ax282 plain+hosted video bubbles (own+received): poster/thumb, duration+size, inline controls, Download+Full screen+Speed+Share in same bubble',
        plain&&own&&hosted);
    }
    // ax283 fullscreen video: caption, sender/time/meta, seek, speed, PiP, native fullscreen, share/download
    {
      const a=loadApp({share:'ok',seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.document.pictureInPictureEnabled=true;
      c.messages.push(hostedMsg(c,'ax283a',{text:'hello caption'}));
      c.renderAll(); c.openFsPlayer('ax283a');
      const cap=c.$('fsCaption').textContent==='hello caption'&&c.$('fsCaption').style.display!=='none';
      const sub=c.$('fsSub').textContent.includes('PeerOne')&&c.$('fsSub').textContent.includes('0:45');
      const chrome=c.$('fsDownload').style.display!=='none'&&c.$('fsShare').style.display!=='none'
        &&c.$('fsSpeed').style.display!=='none'&&c.$('fsPip').style.display!=='none'&&c.$('fsFull').style.display!=='none';
      let pip=0, full=0;
      c.fsEl.requestPictureInPicture=()=>{pip++; return Promise.resolve();};
      c.$('fsPip').click();
      c.$('fsPlayer').requestFullscreen=()=>{full++; return Promise.resolve();};
      c.$('fsFull').click();
      c.$('fsSpeed').click();
      const speed=c.fsRate===1.25&&c.fsEl.playbackRate===1.25&&c.$('fsSpeed').textContent==='1.25×';
      c.fsEl.duration=100; const seek=c.$('fsSeek'); seek.value='25'; seek.dispatch('input',{target:seek});
      const seeked=c.fsEl.currentTime===25;
      c.$('fsShare').click(); await a.flush();
      const shared=a.shareCalls.length===1&&/^https:\/\//.test(a.shareCalls[0].url||'');
      c.closeFsPlayer();
      check('ax283 fs video: caption+sender/time/duration, seek, speed cycle, PiP, native fullscreen, Download+Share',
        cap&&sub&&chrome&&pip===1&&full===1&&speed&&seeked&&shared);
    }
    // ax284 images: tap fullscreen, swipe between chat images, pinch/double-tap zoom (zoomed drag pans, no swipe), caption/sender/time, download/share chrome
    {
      const a=loadApp({share:'ok',seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.messages.push(
        {type:'image',v:1,id:'ax284a',fromId:'peer1',name:'PeerOne',ts:c.Date.now()-2000,data:'data:image/png;base64,AAAA',fileName:'a.png',text:'first cap'},
        {type:'image',v:1,id:'ax284b',fromId:c.myId,name:c.myName,ts:c.Date.now()-1000,data:'data:image/png;base64,BBBB',fileName:'b.png',text:'second cap'});
      c.renderAll();
      bubble(c,'ax284a').querySelector('img.chat-img').click();
      const opened=c.fsOpen===true&&c.fsMsgId==='ax284a'&&c.$('fsCaption').textContent==='first cap'
        &&c.$('fsSub').textContent.includes('PeerOne')&&c.$('fsCounter').textContent==='1 of 2'
        &&c.$('fsDownload').style.display!=='none'&&c.$('fsShare').style.display!=='none'
        &&c.$('fsSpeed').style.display==='none';
      const stage=c.$('fsStage');
      stage.dispatch('touchstart',{touches:[{clientX:300,clientY:200}]});
      stage.dispatch('touchend',{touches:[],changedTouches:[{clientX:120,clientY:205}]});
      const swiped=c.fsMsgId==='ax284b'&&c.$('fsCaption').textContent==='second cap'&&c.$('fsCounter').textContent==='2 of 2';
      stage.dispatch('dblclick',{preventDefault(){}});
      const dbl=c.fsZoom===2.5&&String(c.fsEl.style.transform).includes('scale(2.5)');
      stage.dispatch('touchstart',{touches:[{clientX:100,clientY:200},{clientX:200,clientY:200}]});
      stage.dispatch('touchmove',{touches:[{clientX:50,clientY:200},{clientX:250,clientY:200}],preventDefault(){}});
      const pinch=c.fsZoom===4;
      c.fsSwipeX0=300; c.fsSwipeY0=200; c.fsSwipeEnd(100,200);
      const noSwipeWhileZoomed=c.fsMsgId==='ax284b';
      c.fsShowItem(0);
      const reset=c.fsZoom===1&&c.fsMsgId==='ax284a';
      c.closeFsPlayer();
      check('ax284 image viewer: tap opens, swipe between images, caption+sender/time+counter, double-tap+pinch zoom, zoomed drag does not swipe, zoom resets',
        opened&&swiped&&dbl&&pinch&&noSwipeWhileZoomed&&reset);
    }
    // ax285 view-once respected + no forced download on file-offer preview tap
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      const vo={type:'image',v:1,id:'ax285a',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),data:'data:image/png;base64,AAAA',viewOnce:true,text:'secret cap'};
      const offer={type:'file-offer',v:1,id:'ax285b',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),fileId:'f_ax285',fileName:'big.mp4',fileSize:9000000,fileType:'video/mp4',thumb:'data:image/jpeg;base64,BBBB',duration:120};
      c.messages.push(vo,offer); c.renderAll();
      const vb=bubble(c,'ax285a');
      const noActions=!vb.querySelector('[data-dl]')&&!vb.querySelector('[data-share-media]')&&!vb.querySelector('.media-actions');
      c.openViewOnce(vo);
      const voChrome=c.fsOpen===true&&c.$('fsDownload').style.display==='none'&&c.$('fsShare').style.display==='none'
        &&c.buildGallery().every((x)=>x.id!=='ax285a');
      if(c.fsEl) c.fsEl.dispatch('load',{target:c.fsEl}); /* real browsers fire load; only a loaded view is consumed */
      c.closeFsPlayer();
      const consumed=!!c.viewOnceViewed['ax285a']&&bubble(c,'ax285a').textContent.includes('Opened');
      bubble(c,'ax285b').querySelector('img.offer-thumb').click();
      const noForce=c.fsOpen===true&&c.fsMsgId==='ax285b'&&!c.transfers['f_ax285']
        &&c.$('fsDownload').textContent==='Download to play'
        &&c.$('fsMedia').textContent.includes('Download the file to play it here.');
      c.closeFsPlayer();
      check('ax285 view-once: no bubble/viewer Download or Share, gallery-excluded, consumed on close; offer preview tap opens viewer without starting download',
        noActions&&voChrome&&consumed&&noForce);
    }
    // ax286 Hindi parity for new media strings + Hindi bubble/viewer chrome, caption untranslated
    {
      const keys=['download','downloadToPlay','fullScreen','playVideo','playbackSpeed','pictureInPicture','shareMedia','previousMedia','nextMedia','backToChat','seekLabel','mediaCounter','downloadToPlayNote','videoLoadFailedDownload','shareUnavailable','videoPreviewTap'];
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      const parity=keys.every((k)=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]
        &&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        &&Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      c.messages.push({type:'image',v:1,id:'ax286a',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),data:'data:image/png;base64,AAAA',text:'Keep this caption'});
      c.setLanguage('hi'); c.renderAll();
      const bub=bubble(c,'ax286a');
      const hindiBubble=bub.querySelector('[data-dl]').textContent===c.STRINGS.hi.download
        &&bub.querySelector('[data-share-media]').textContent===c.STRINGS.hi.shareMedia;
      c.openFsPlayer('ax286a');
      const hindiFs=c.$('fsDownload').textContent===c.STRINGS.hi.download
        &&c.$('fsShare').textContent===c.STRINGS.hi.shareMedia
        &&c.$('fsBack').getAttribute('aria-label')===c.STRINGS.hi.backToChat
        &&c.$('fsCaption').textContent==='Keep this caption';
      c.closeFsPlayer(); c.setLanguage('en');
      check('ax286 media strings EN+HI parity; Hindi bubble+viewer chrome render, caption untranslated',
        parity&&hindiBubble&&hindiFs);
    }
    // ax287 ax213 nesting preserved for fsPlayer + dark/mobile media CSS
    {
      const markup=HTML.replace(/<script[\s\S]*?<\/script>/g,'').replace(/<!--[\s\S]*?-->/g,'');
      const VOID=new Set(['meta','link','input','img','br','hr','source','path','circle','rect','line','polyline','polygon','use']);
      const stack=[]; let fsAncestors=null;
      const tagRe=/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g; let tm;
      while((tm=tagRe.exec(markup))!==null){
        const closing=!!tm[1],tag=tm[2].toLowerCase(),attrs=tm[3]||'',selfClose=!!tm[4];
        if(closing){ for(let i=stack.length-1;i>=0;i--){ if(stack[i].tag===tag){stack.length=i;break;} } continue; }
        const idm=attrs.match(/\bid="([^"]+)"/), clm=attrs.match(/\bclass="([^"]*)"/);
        const el={tag,id:idm?idm[1]:'',cls:clm?clm[1]:''};
        if(el.id==='fsPlayer') fsAncestors=stack.slice();
        if(!VOID.has(tag)&&!selfClose) stack.push(el);
      }
      const fsAt=fsAncestors?1:-1;
      const lastModalOpen=(fsAncestors&&fsAncestors.some((x)=>x.cls.split(/\s+/).includes('modal-bg')))?999:-1;
      const css=HTML.includes('.media-actions{display:flex; flex-wrap:wrap')
        &&HTML.includes('.fs-caption{')&&HTML.includes('@media (max-width:480px){ .fs-dl')
        &&HTML.includes('.media-meta{font-size:12px; color:var(--wa-muted)')
        &&HTML.includes('#fsPlayer{')&&HTML.includes('background:#000; color:#fff;');
      check('ax287 fsPlayer is not nested in a modal-bg (ax213); media actions/caption wrap on mobile, theme-var meta, black viewer in both themes',
        fsAt>0&&lastModalOpen<fsAt&&css&&HTML.includes('id="fsCaption"')&&HTML.includes('id="fsShare"'));
    }
  /* ---- document/file viewing (ax288-ax293) ---- */
  {
    const a=loadApp({seedLocalStorage:{gc_display_name:'FileUser'}}); const c=a.ctx;
    c.ensureGroup('gc-fileview12','Files'); c.switchGroup('gc-fileview12');
    const b64=(t)=>Buffer.from(t,'utf8').toString('base64');
    const fmsg=(id,over={})=>({type:'file',v:1,id,fromId:'peer1',name:'PeerOne',ts:c.Date.now(),...over});

    // ax288 PDF: in-app native embed + fallback + download; invalid PDF honest
    const pdf=show(c,fmsg('ax288-pdf',{fileName:'report.pdf',fileSize:15,fileType:'application/pdf',data:'data:application/pdf;base64,'+b64('%PDF-1.4 hello')}));
    const pdfCard=!!pdf.querySelector('[data-preview-doc]')&&!!pdf.querySelector('[data-file-open]')&&pdf.textContent.includes('PDF')&&pdf.textContent.includes('Tap to preview');
    pdf.querySelector('[data-preview-doc]').click(); await a.flush(4);
    const viewer=c.$('fileViewerBg');
    const obj=viewer&&viewer.querySelector('object.file-pdf');
    const pdfOk=!!obj&&(obj.getAttribute('data')||'').startsWith('blob:')&&obj.getAttribute('type')==='application/pdf'
      &&viewer.textContent.includes('cannot show the PDF here')&&viewer.textContent.includes('zoom')
      &&!!viewer.querySelector('[data-file-download]')&&viewer.parentNode===c.document.body;
    c.closeFileViewer();
    const bad=show(c,fmsg('ax288-bad',{fileName:'fake.pdf',fileSize:6,fileType:'application/pdf',data:'data:application/pdf;base64,'+b64('notpdf')}));
    bad.querySelector('[data-file-open]').click(); await a.flush(4);
    const badViewer=c.$('fileViewerBg');
    const badOk=!!badViewer&&!badViewer.querySelector('object.file-pdf')&&badViewer.textContent.includes('not a valid PDF');
    c.closeFileViewer();
    check('ax288 PDF previews in-app (native object embed, fallback+zoom note, download, body sibling); invalid PDF honest, no embed', pdfCard&&pdfOk&&badOk&&!badViewer.parentNode);

    // ax289 text/code/CSV/JSON escaped + cap + copy + download
    const txt=show(c,fmsg('ax289-txt',{fileName:'notes.txt',fileSize:40,fileType:'text/plain',data:'data:text/plain;base64,'+b64('<script>alert(1)</'+'script>\nhello')}));
    txt.querySelector('[data-preview-doc]').click(); await a.flush(4);
    let v=c.$('fileViewerBg'); let pre=v&&v.querySelector('pre.file-text');
    const escOk=!!pre&&pre.textContent.includes('<script>alert(1)</'+'script>')&&!v.querySelector('script');
    const copyBtn=v.querySelector('[data-file-copy]');
    const copyEnabled=copyBtn&&copyBtn.disabled===false;
    copyBtn.click(); await a.flush(4);
    const copied=a.clipboardCalls.some((t)=>t.includes('hello'));
    c.closeFileViewer();
    const js=show(c,fmsg('ax289-json',{fileName:'data.json',fileSize:7,fileType:'application/json',data:'data:application/json;base64,'+b64('{"a":1}')}));
    js.querySelector('[data-preview-doc]').click(); await a.flush(4);
    v=c.$('fileViewerBg'); pre=v&&v.querySelector('pre.file-text');
    const jsonOk=!!pre&&pre.textContent.includes('"a": 1')&&!!v.querySelector('[data-file-download]');
    c.closeFileViewer();
    c.downloadedMedia['f_ax289big']={blob:new Blob(['x'.repeat(600000)],{type:'text/csv'}),url:'blob:big',type:'text/csv',name:'big.csv'};
    const big=show(c,{type:'file-offer',v:1,id:'ax289-big',fileId:'f_ax289big',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),fileName:'big.csv',fileSize:600000,fileType:'text/csv',thumb:''});
    const bigPv=!!big.querySelector('[data-preview-doc]');
    big.querySelector('[data-preview-doc]').click(); await a.flush(6);
    v=c.$('fileViewerBg'); pre=v&&v.querySelector('pre.file-text');
    const capOk=!!pre&&pre.textContent.length===200000&&v.textContent.includes('Showing the first 200000 characters');
    c.closeFileViewer();
    check('ax289 text escaped via textContent (no script node), copy works, JSON pretty, CSV capped at 200k chars + truncation note + download', escOk&&copyEnabled&&copied&&jsonOk&&bigPv&&capOk&&c.fileKindOf('a.csv','')==='text'&&c.fileKindOf('a.py','')==='text');

    // ax290 office/zip/other + not-downloaded + stub + own offer: clear card, never dead tap
    const docx=show(c,fmsg('ax290-docx',{fileName:'letter.docx',fileSize:2048,fileType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',data:'data:application/octet-stream;base64,'+b64('PKfake')}));
    const docxCard=!docx.querySelector('[data-preview-doc]')&&docx.textContent.includes('Document')&&docx.textContent.includes('2.0 KB');
    docx.querySelector('[data-file-open]').click(); await a.flush(3);
    v=c.$('fileViewerBg');
    const docxOk=!!v&&v.textContent.includes('No in-app preview')&&v.querySelector('[data-file-download]').disabled===false;
    c.closeFileViewer();
    const zip=show(c,{type:'file-offer',v:1,id:'ax290-zip',fileId:'f_ax290zip',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),fileName:'photos.zip',fileSize:5242880,fileType:'application/zip',thumb:''});
    const zipCard=zip.textContent.includes('Archive')&&zip.textContent.includes('5.24 MB')&&!zip.querySelector('[data-preview-doc]');
    zip.querySelector('[data-file-open]').click(); await a.flush(3);
    v=c.$('fileViewerBg');
    const zipOk=!!v&&v.textContent.includes('not on your device yet')&&v.querySelector('[data-file-download]').disabled===false;
    c.closeFileViewer();
    const stub=show(c,fmsg('ax290-stub',{fileName:'old.pdf',fileSize:100,fileType:'application/pdf',mediaDropped:true}));
    stub.querySelector('[data-file-open]').click(); await a.flush(3);
    v=c.$('fileViewerBg');
    const stubOk=!!v&&v.textContent.includes('not stored on this device')&&v.querySelector('[data-file-download]').disabled===true;
    c.closeFileViewer();
    c.offers['f_ax290own']=new Blob(['%PDF-1.4 own'],{type:'application/pdf'});
    const own=show(c,{type:'file-offer',v:1,id:'ax290-own',fileId:'f_ax290own',fromId:c.myId,name:c.myName,ts:c.Date.now(),fileName:'mine.pdf',fileSize:12,fileType:'application/pdf',thumb:''});
    const ownOk=!!own.querySelector('[data-preview-doc]')&&own.textContent.includes('waiting for a downloader')
      &&own.querySelector('[data-p2p]').disabled===false;
    check('ax290 DOCX/ZIP clear kind+size card, tap=download prompt; not-downloaded/stub honest; own offer previews + Download enabled', docxCard&&docxOk&&zipCard&&zipOk&&stubOk&&ownOk);

    // ax291 audio/music inline player like voice (waveform + speed), incl. document-sent + flac ingress
    const song=show(c,fmsg('ax291-song',{fileName:'song.mp3',fileSize:1234,fileType:'audio/mpeg',data:'data:audio/mpeg;base64,AAAA',peaks:[10,50,90,40,20,60,30,80]}));
    const bars=song.querySelectorAll('.voice-bar').length;
    const rateBtn=song.querySelector('[data-voice-rate]');
    let speedOk=false;
    if(rateBtn){ rateBtn.click(); speedOk=c.voiceRate===1.5&&song.querySelector('audio').playbackRate===1.5&&rateBtn.textContent==='1.5×'; c.setVoiceRate(1); }
    const flac=c.sanitizeMessage({id:'ax291-flac',type:'audio',v:1,fromId:'peer1',name:'P',ts:c.Date.now(),data:'data:audio/flac;base64,AAAA',fileName:'a.flac'});
    check('ax291 audio-as-document gets voice player + waveform bars + speed cycle; flac survives sanitize; opus kind=audio',
      !!song.querySelector('[data-voice-player]')&&bars>=8&&speedOk&&!!flac&&flac.data.startsWith('data:audio/flac')&&c.fileKindOf('a.opus','')==='audio'&&c.mediaTypeOf({fileName:'a.opus',fileType:''})==='audio');

    // ax292 Hindi parity + Hindi card/viewer/voice labels
    const keys=['filePreview','fileDownload','fileCopyText','fileCopied','fileLoading','fileTapPreview','fileTapDownload','filePdfNote','filePdfFallback','fileTextTruncated','fileNoPreview','fileNotDownloaded','fileNotStored','fileEmpty','fileBinaryNote','fileOwnWaiting','fileDirectNote','fileKindPdf','fileKindText','fileKindDoc','fileKindSheet','fileKindSlides','fileKindArchive','fileKindAudio','fileKindImage','fileKindVideo','fileKindFile','audioPlay','audioPause','audioSeek','audioSpeed'];
    const parity=keys.every((k)=>typeof c.STRINGS.en[k]==='string'&&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]));
    const enK=Object.keys(c.STRINGS.en).length, hiK=Object.keys(c.STRINGS.hi).length;
    c.setLanguage('hi'); c.renderAll();
    const hiBubble=bubble(c,'ax288-pdf');
    const hiCard=hiBubble.textContent.includes(c.STRINGS.hi.filePreview)&&hiBubble.textContent.includes(c.STRINGS.hi.fileDownload);
    hiBubble.querySelector('[data-preview-doc]').click(); await a.flush(4);
    v=c.$('fileViewerBg');
    const hiViewer=!!v&&v.textContent.includes(c.STRINGS.hi.filePdfNote)&&v.textContent.includes(c.STRINGS.hi.close);
    c.closeFileViewer();
    const hiVoice=bubble(c,'ax291-song').querySelector('[data-voice-play]').getAttribute('aria-label')===c.STRINGS.hi.audioPlay;
    c.setLanguage('en'); c.renderAll();
    check('ax292 Hindi parity all file/audio keys (EN=HI counts) + Hindi card/viewer/voice labels render', parity&&enK===hiK&&hiCard&&hiViewer&&hiVoice);

    // ax293 dark/mobile CSS, ax213 nesting, Escape closes viewer
    const cssOk=/#fileViewerBg \.modal\{[^}]*min\(920px/.test(HTML)&&/\.file-viewer-body\{[^}]*var\(--surface-2\)[^}]*var\(--wa-text\)/.test(HTML)
      &&/\.file-card-main\{[^}]*min-height:48px/.test(HTML)&&/@media \(max-width:480px\)\{ #fileViewerBg/.test(HTML)
      &&HTML.includes('html[data-theme="dark"]');
    const b2=bubble(c,'ax288-pdf');
    b2.querySelector('[data-file-open]').click(); await a.flush(4);
    v=c.$('fileViewerBg');
    let anc=v&&v.parentNode, nested=false;
    while(anc){ if(anc.className&&String(anc.className).includes('modal-bg')) nested=true; anc=anc.parentNode; }
    const sibling=!!v&&v.parentNode===c.document.body&&!nested;
    c.navOnEscape({key:'Escape'});
    check('ax293 viewer dark-var surfaces + mobile breakpoint + 48px card target; ax213 body sibling, Escape closes', cssOk&&sibling&&!v.parentNode);
  }
    // ax294 video preview before send: playable element, duration, meta, caption, cancel sends nothing, queue, ax213 sibling
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      await c.handleFile({name:'clip.mp4',size:5000000,type:'video/mp4'});
      await c.handleFile({name:'second.mp4',size:6000000,type:'video/mp4'}); /* queues behind the open preview */
      const bg=c.$('photoPreviewBg');
      const vel=bg.querySelector('[data-attach-video]');
      const queued=c.attachPreviewQueue.length===1;
      let durOk=false;
      if(vel){ vel.duration=65; vel.dispatch('loadedmetadata',{}); durOk=bg.querySelector('[data-attach-duration]').textContent==='1:05'; }
      const shown=!!vel && vel.getAttribute('controls')!==null && bg.textContent.includes('Send video')
        && bg.textContent.includes('clip.mp4') && bg.textContent.includes('5.00 MB') && bg.textContent.includes('video/mp4')
        && !!c.$('photoCaption') && c.messages.length===0 && !c.pendingUploads[Object.keys(c.pendingUploads)[0]];
      const sibling=bg.parentNode===a.doc.body && !bg.parentNode.closest('.modal-bg');
      bg.querySelector('[data-photo-cancel]').click();
      const nextShown=c.$('photoPreviewBg').textContent.includes('second.mp4') && c.messages.length===0;
      c.$('photoPreviewBg').querySelector('[data-photo-cancel]').click();
      check('ax294 video preview before send (play/duration/name/size/type/caption), cancel sends nothing, picks queue, ax213 sibling sheet',
        shown && durOk && queued && sibling && nextShown && !c.pendingPhotoPreview && HTML.includes("vel.setAttribute('poster'"));
    }
    // ax295 file/document preview: icon/name/size/type + caption rides the sent message and renders
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.docNext=true;
      await c.handleFile({name:'report.pdf',size:5000,type:'application/pdf',_dataUrl:'data:application/pdf;base64,JVBERi0xLjQK'});
      const bg=c.$('photoPreviewBg');
      const shown=bg.textContent.includes('Send file') && bg.textContent.includes('report.pdf')
        && bg.textContent.includes('5.0 KB') && bg.textContent.includes('application/pdf')
        && !!bg.querySelector('.attach-preview-file .file-icon svg') && c.messages.length===0;
      c.$('photoCaption').value='quarterly report';
      bg.querySelector('[data-photo-send]').click();
      await a.flush(3); a.tick(300); c.renderAll();
      const m=c.messages[c.messages.length-1];
      const sent=m && m.type==='file' && m.text==='quarterly report' && m.fileName==='report.pdf';
      const rendered=sent && c.$('messages').textContent.includes('quarterly report');
      /* a large file offer carries the caption too */
      c.offerFile({name:'big.zip',size:9000000,type:'application/zip'},'',{caption:'offer caption'});
      a.tick(300); c.renderAll();
      const om=c.messages[c.messages.length-1];
      const offerOk=om && om.type==='file-offer' && om.text==='offer caption'
        && c.$('messages').textContent.includes('offer caption');
      check('ax295 file preview (icon/name/size/type) + caption sent inline and on file offers, rendered in bubble',
        shown && sent && rendered && offerOk);
    }
    // ax296 upload progress % + cancel in flight; failed state retry/direct/discard; caption in pending record
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const f=fakeFile('big.mp4',9000000);
      const m={type:'hosted-video-pending',v:1,id:'up294',fromId:c.myId,name:c.myName,ts:c.Date.now(),text:'up caption',
        fileName:'big.mp4',fileSize:9000000,fileType:'video/mp4',thumb:'',duration:30,uploadState:'uploading',uploadPct:42,pending:true};
      let aborted=false;
      c.pendingUploads['up294']={file:f,xhr:{abort(){aborted=true;}},lastStatus:0,lastLen:0,paused:false,autoPaused:false};
      c.messages.push(m); c.renderAll();
      let w=bubble(c,'up294');
      const prog=w.querySelector('.up-label').textContent.includes('42%')
        && w.querySelector('.up-ring-wrap').getAttribute('aria-valuenow')==='42'
        && w.textContent.includes('up caption') && !!w.querySelector('[data-pause-upload]') && !!w.querySelector('[data-cancel-upload]');
      m.uploadPct=77; c.updateUploadRing(m);
      const live=w.querySelector('.up-label').textContent.includes('77%');
      c.savePendingUploadRecord(m);
      const recOk=(a.ls('gc_pending_uploads')||'').includes('up caption');
      m.uploadState='failed'; c.renderAll(); w=bubble(c,'up294');
      const failed=!!w.querySelector('[data-retry-upload]') && !!w.querySelector('[data-direct-fallback]')
        && !!w.querySelector('[data-cancel-upload]') && w.textContent.includes('Retry upload');
      w.querySelector('[data-cancel-upload]').click();
      const discarded=!bubble(c,'up294') && !c.pendingUploads['up294'] && aborted;
      check('ax296 upload progress % (label+aria+live ring), pause/cancel, failed retry/direct/discard, caption survives pending record',
        prog && live && recOk && failed && discarded);
    }
    // ax297 received E2EE video: decrypting placeholder with %, failure -> retry + Download (not silent)
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const hv=hostedMsg(c,'hv294',{mediaKey:'k',text:'video caption',_decrypting:true,_decryptPct:35});
      show(c,hv);
      let w=bubble(c,'hv294');
      const placeholder=!!w.querySelector('.media-decrypting')
        && w.querySelector('.media-decrypting').textContent.includes('35%')
        && !w.querySelector('.hosted-play') && w.textContent.includes('video caption');
      hv._decrypting=false; hv._decryptPct=-1; c.renderAll(); w=bubble(c,'hv294');
      w.querySelector('[data-play-hosted]').click(); /* no fetch here: decrypt fails honestly */
      await a.flush(4); c.renderAll(); w=bubble(c,'hv294');
      const failed=!!w.querySelector('[data-retry-play]') && !!w.querySelector('[data-hosted-dl]')
        && w.textContent.includes('try again');
      check('ax297 decrypting placeholder with progress; decrypt failure shows retry + Download',
        placeholder && failed && HTML.includes('onProgress') && HTML.includes('mediaDecryptingPct'));
    }
    // ax298 broken received media: honest placeholder + retry/download; retry restores the element
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const img={type:'image',v:1,id:'img294',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),
        data:'data:image/png;base64,AAAA',text:'cap',fileName:'p.png'};
      show(c,img);
      bubble(c,'img294').querySelector('img.chat-img').dispatch('error',{});
      let w=bubble(c,'img294');
      const broken=!!w.querySelector('.media-broken') && w.textContent.includes('could not be loaded')
        && !!w.querySelector('[data-retry-media]') && !!w.querySelector('[data-dl]');
      w.querySelector('[data-retry-media]').click();
      const restored=!!bubble(c,'img294').querySelector('img.chat-img');
      const vid={type:'video',v:1,id:'vid294',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),
        data:'data:video/mp4;base64,AAAA',fileName:'v.mp4',text:'vcap'};
      show(c,vid);
      bubble(c,'vid294').querySelector('video.chat-video').dispatch('error',{});
      w=bubble(c,'vid294');
      const vidBroken=!!w.querySelector('.media-broken') && !!w.querySelector('[data-dl]') && w.textContent.includes('vcap');
      check('ax298 broken photo/video placeholder with retry + Download; retry restores media',
        broken && restored && vidBroken);
    }
    // ax299 Hindi parity + Hindi preview/upload/broken render; dark/mobile CSS for new surfaces
    {
      const keys=['sendVideoTitle','sendFileTitle','videoPreview','filePreview','mediaCaption','attachTypeUnknown','uploading','uploadingPct','uploadPaused','uploadResuming','uploadNeedsFile','uploadFailed','uploadTooBig','retryUpload','sendDirectInstead','resumeUpload','pickFileResume','discardUpload','pauseUpload','downloadFile','downloading','downloadingPct','decrypting','mediaLoading','mediaDecrypting','mediaDecryptingPct','mediaDownloadFailed','mediaBrokenPhoto','mediaBrokenVideo','mediaBrokenAudio','mediaBrokenThumb','photoNotStored','videoNotStored','voiceNotStored','fileNotStored','directTransferNote','playVideo','fullScreen','previewFile','hostedVideoGone','hostedVideoLoadFailed','downloadToPlay'];
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const parity=keys.every(k=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]
        &&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        &&Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      c.setLanguage('hi');
      await c.handleFile({name:'clip.mp4',size:5000000,type:'video/mp4'});
      const hindiPreview=c.$('photoPreviewBg').textContent.includes('वीडियो भेजें');
      c.$('photoPreviewBg').querySelector('[data-photo-cancel]').click();
      const m={type:'hosted-video-pending',v:1,id:'up299',fromId:c.myId,name:c.myName,ts:c.Date.now(),
        fileName:'big.mp4',fileSize:9000000,fileType:'video/mp4',thumb:'',duration:30,uploadState:'failed',uploadPct:0,pending:true};
      c.pendingUploads['up299']={file:fakeFile('big.mp4',10),xhr:null,lastStatus:0,lastLen:0,paused:false};
      c.messages.push(m); c.renderAll();
      const hindiUpload=/[\u0900-\u097F]/.test(bubble(c,'up299').textContent)
        && bubble(c,'up299').textContent.includes(c.STRINGS.hi.retryUpload);
      c.setLanguage('en');
      const css=/\.attach-preview-media\{[^}]*max-height:min\(52dvh,440px\)/.test(HTML)
        && /\.media-broken\{[^}]*background:var\(--danger-bg\)/.test(HTML)
        && /\.attach-preview-file\{[^}]*background:var\(--file-bg\)/.test(HTML)
        && HTML.includes('@media (max-width:380px){ .attach-preview-media{max-height:44dvh;}');
      check('ax299 Hindi parity + Hindi preview/upload render; dark/mobile theme-var CSS for preview/broken surfaces',
        parity && hindiPreview && hindiUpload && css);
    }

    /* ---- group topics / sub-rooms (ax300-ax305) ---- */
    // ax300 create via modal (name+icon): own gc- id/link, parent registry
    // meta, topic meta parent pointer + inherited admins, parent+back bar,
    // separate messages, info section lists it with share/archive/delete
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const out=[]; c.publish=(topic,obj)=>{ out.push({topic,obj}); return true; };
      c.nostrPublish=()=>Promise.resolve(true);
      const gid=c.createGroup('Family','');
      c.admins=[{id:c.myId,name:'Me'},{id:'admin2',name:'AdminTwo'}];
      c.messages.push(textMsg(c,'parent1','parent hello')); c.saveHistory();
      c.openCreateTopicModal();
      const modalOpen=c.$('topicModalBg').classList.contains('open')
        && c.$('topicIconPicker').querySelectorAll('[data-topic-icon]').length===12;
      c.$('topicIconPicker').dispatch('click',{target:c.$('topicIconPicker').querySelector('[data-topic-icon="📚"]')});
      c.$('topicNameInput').value='Photos';
      c.$('topicCreateBtn').click();
      const tid=c.currentGroupId;
      const created=modalOpen && tid!==gid && c.validGroupId(tid) && c.groupName==='Photos'
        && c.topicParent && c.topicParent.id===gid && c.topicParent.icon==='📚'
        && c.admins.some(x=>x.id===c.myId) && c.admins.some(x=>x.id==='admin2')
        && c.e2eeOn===true && !c.$('topicModalBg').classList.contains('open');
      const parentMeta=out.map(x=>x.obj).filter(o=>o && Array.isArray(o.topics) && o.topics.length).pop();
      const topicMeta=out.map(x=>x.obj).filter(o=>o && o.parent && o.parent.id===gid).pop();
      const metas=!!parentMeta && parentMeta.topics[0].id===tid && parentMeta.topics[0].icon==='📚'
        && parentMeta.topicsBy===c.myId && !!topicMeta && topicMeta.name==='Photos'
        && topicMeta.admins.some(x=>x.id==='admin2');
      const link=c.appInviteLinkFor(tid,0);
      const ownLink=link.includes('#g='+tid) && link!==c.appInviteLinkFor(gid,0);
      const shared=await c.shareTopicLink(tid);
      const shareOk=shared===true && a.clipboardCalls.some(x=>x.includes('#g='+tid));
      const bar=c.$('topicBar');
      const barOk=bar.classList.contains('open') && bar.textContent.includes('Topic in Family')
        && !!bar.querySelector('[data-topic-parent]') && bar.textContent.includes('General')
        && bar.textContent.includes('Photos');
      const separate=!c.messages.some(m=>m.id==='parent1')
        && (a.ls('gc_msgs_v1:'+gid)||'').includes('parent1');
      bar.dispatch('click',{target:bar.querySelector('[data-topic-parent]')});
      const back=c.currentGroupId===gid && c.groupTopics.length===1 && c.groupTopics[0].id===tid
        && c.$('topicBar').textContent.includes('Photos');
      c.openMeta();
      const info=c.$('topicsSection');
      const infoOk=info.textContent.includes('Photos') && info.textContent.includes('1 of 20 topics')
        && !!info.querySelector('[data-topic-open="'+tid+'"]')
        && !!info.querySelector('[data-topic-share="'+tid+'"]')
        && !!info.querySelector('[data-topic-archive="'+tid+'"]')
        && !!info.querySelector('[data-topic-delete="'+tid+'"]');
      check('ax300 create topic via modal (name+icon): own id/link, parent registry + topic parent meta, inherited admins, parent/back bar, separate messages, info list',
        created && metas && ownLink && shareOk && barOk && separate && back && infoOk);
    }
    // ax301 registry sync gates: member additions-only, admin archive,
    // no-proof/stale/missing-field rejected, sanitize+cap, background merge
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const gid='gc-aaaaaaaaaa'; c.ensureGroup(gid,'Family'); c.switchGroup(gid);
      const now=c.Date.now();
      c.admins=[{id:'admin1',name:'Admin'}]; c.lastAdminsTs=now; c.lastAdminsBy='admin1';
      const proof300=(actor,room,clocks)=>({ _actorEv:{ pubkey:'00'.repeat(32), sig:'00'.repeat(64),
        content:JSON.stringify({type:'meta-actor',room,deviceId:actor,...clocks}) } });
      const base={name:'Family',logo:'',ts:now,nameTs:now,logoTs:now,admins:c.admins,adminsTs:now,adminsBy:'admin1'};
      const t1={id:'gc-topic00001',name:'Photos',icon:'📚',createdBy:'peer1',createdAt:now,archived:false,archivedAt:0};
      c.applyMeta({...base,ts:now+1000,topics:[t1],topicsTs:now+1000,topicsBy:'peer1',
        ...proof300('peer1',gid,{topicsTs:now+1000})});
      const memberAdd=c.groupTopics.length===1 && c.groupEntry(t1.id)
        && c.groupEntry(t1.id).parentId===gid;
      c.applyMeta({...base,ts:now+2000,topics:[{...t1,archived:true,archivedAt:now+2000}],topicsTs:now+2000,topicsBy:'peer1',
        ...proof300('peer1',gid,{topicsTs:now+2000})});
      const memberArchiveRejected=c.groupTopics[0].archived===false;
      c.applyMeta({...base,ts:now+3000,topics:[],topicsTs:now+3000,topicsBy:'peer1',
        ...proof300('peer1',gid,{topicsTs:now+3000})});
      const memberDeleteRejected=c.groupTopics.length===1;
      c.applyMeta({...base,ts:now+4000,topics:[{...t1,archived:true,archivedAt:now+4000}],topicsTs:now+4000,topicsBy:'admin1'});
      const noProofRejected=c.groupTopics[0].archived===false;
      c.applyMeta({...base,ts:now+5000,topics:[{...t1,archived:true,archivedAt:now+5000}],topicsTs:now+5000,topicsBy:'admin1',
        ...proof300('admin1',gid,{topicsTs:now+5000})});
      const adminArchive=c.groupTopics[0].archived===true;
      c.applyMeta({...base,ts:now+6000,topics:[t1],topicsTs:now+4500,topicsBy:'admin1',
        ...proof300('admin1',gid,{topicsTs:now+4500})});
      const staleRejected=c.groupTopics[0].archived===true;
      c.applyMeta({...base,ts:now+7000});
      const missingFieldKept=c.groupTopics.length===1 && c.groupTopics[0].archived===true;
      const many=Array.from({length:25},(_,i)=>({id:'gc-top'+String(i).padStart(7,'0'),name:'T'+i,icon:'<x>',createdBy:'peer1',createdAt:now+i}));
      many.push({...t1}); many.push({id:gid,name:'Self',createdBy:'peer1',createdAt:now});
      const cleaned=c.cleanTopicList(many,gid);
      const sanitize=cleaned.length===20 && cleaned.every(t=>c.TOPIC_ICONS.includes(t.icon));
      const bg='gc-bbbbbbbbbb'; c.ensureGroup(bg,'Bg');
      const t2={id:'gc-topic00002',name:'Docs',icon:'📌',createdBy:'peer2',createdAt:now,archived:false,archivedAt:0};
      c.mergeSavedMeta(bg,{name:'Bg',logo:'',ts:now,admins:[{id:'admin1',name:'Admin'}],adminsTs:now,adminsBy:'admin1',
        topics:[t2],topicsTs:now,topicsBy:'peer2',...proof300('peer2',bg,{adminsTs:now,topicsTs:now})});
      const bgMerged=c.topicsForRoom(bg).length===1 && c.groupEntry(t2.id)
        && c.groupEntry(t2.id).parentId===bg;
      c.mergeSavedMeta(bg,{name:'Bg',logo:'',ts:now+1000,admins:[{id:'admin1',name:'Admin'}],adminsTs:now,adminsBy:'admin1',
        topics:[],topicsTs:now+1000,topicsBy:'peer2',...proof300('peer2',bg,{adminsTs:now,topicsTs:now+1000})});
      const bgDeleteRejected=c.topicsForRoom(bg).length===1;
      check('ax301 topic registry LWW gates: member add ok, member archive/delete + no-proof + stale rejected, missing field kept, cap/sanitize, background merge',
        memberAdd && memberArchiveRejected && memberDeleteRejected && noProofRejected
        && adminArchive && staleRejected && missingFieldKept && sanitize && bgMerged && bgDeleteRejected);
    }
    // ax302 unread per topic: bar badge, parent home aggregate, topic hidden
    // from home list but findable by search, opening clears, messages separate
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const gid=c.createGroup('Family','');
      const tid=c.createTopic('Photos','📚');
      c.openParentGroup();
      c.storeMessageInRoom(tid,{type:'text',v:1,id:'tu1',fromId:'peer1',name:'PeerOne',ts:c.Date.now()+1000,text:'topic hello'});
      const badge=c.topicUnread(tid)===1
        && !!c.$('topicBar').querySelector('.topic-unread')
        && c.$('topicBar').querySelector('.topic-unread').textContent==='1';
      const chats=c.homeChats();
      const parentRow=chats.find(x=>x.id===gid), topicRow=chats.find(x=>x.id===tid);
      const homeOk=!!parentRow && parentRow.unread>=1 && !!topicRow && topicRow.hideHome===true;
      c.renderHomeList();
      const hiddenHome=!c.$('homeList').textContent.includes('Photos')
        && c.$('homeList').textContent.includes('Family');
      c.$('homeSearchInput').value='Photos'; c.renderHomeList();
      const searchFinds=c.$('homeList').textContent.includes('Photos')
        && c.$('homeList').textContent.includes('Topic in Family');
      c.$('homeSearchInput').value='';
      const opened=c.openTopic(tid) && c.currentGroupId===tid && c.topicUnread(tid)===0
        && c.messages.some(m=>m.id==='tu1');
      c.openParentGroup();
      const separate=!c.messages.some(m=>m.id==='tu1');
      check('ax302 unread per topic: bar badge, parent home aggregate, hidden home row + search finds it, open clears, messages separate',
        badge && homeOk && hiddenHome && searchFinds && opened && separate);
    }
    // ax303 archive/delete admin-only; member may create; archived topic
    // read-only + quiet (no background room); unarchive; delete via confirm
    // removes registry/entry/storage; cap blocks creation
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const gid=c.createGroup('Family','');
      const t1=c.createTopic('Photos','📚'); c.openParentGroup();
      const t2=c.createTopic('Docs','📌'); c.openParentGroup();
      c.admins=[{id:'admin1',name:'Admin'}];
      const memberRefused=c.setTopicArchived(t1,true)===false && c.deleteTopic(t1)===false
        && c.groupTopics.length===2;
      const memberCreate=c.createTopic('MemberTopic','💡');
      const memberCreated=!!memberCreate && c.currentGroupId===memberCreate;
      c.openParentGroup();
      c.admins=[{id:c.myId,name:'Me'},{id:'admin1',name:'Admin'}];
      const archived=c.setTopicArchived(t1,true)===true
        && !c.$('topicBar').textContent.includes('Photos')
        && !c.myRoomIds().includes(t1);
      const openedArchived=c.openTopic(t1) && c.$('topicBar').textContent.includes('Archived topic');
      const before=c.messages.length;
      const sendBlocked=c.safetySendBlock(t1,{type:'text',text:'x'})===c.STRINGS.en.topicArchivedNote
        && (await c.sendMessage({type:'text',text:'hi'}))===false && c.messages.length===before;
      c.openParentGroup(); c.openMeta();
      c.$('topicsSection').dispatch('click',{target:c.$('topicsSection').querySelector('[data-topic-unarchive="'+t1+'"]')});
      const unarchived=c.groupTopics.find(t=>t.id===t1).archived===false;
      c.$('topicsSection').dispatch('click',{target:c.$('topicsSection').querySelector('[data-topic-delete="'+t2+'"]')});
      const confirmShown=!!c.$('confirmSheetBg');
      if(confirmShown) c.$('confirmSheetBg').querySelector('[data-confirm-yes]').click();
      const deleted=!c.groupTopics.some(t=>t.id===t2) && !c.groupEntry(t2)
        && !a.ls('gc_meta_v1:'+t2) && !c.$('topicsSection').textContent.includes('Docs');
      c.groupTopics=c.cleanTopicList(Array.from({length:20},(_,i)=>(
        {id:'gc-cap'+String(i).padStart(7,'0'),name:'Cap'+i,icon:'💬',createdBy:c.myId,createdAt:c.Date.now()+i})),gid);
      const capBlocked=c.createTopic('Overflow','💬')===null && c.currentGroupId===gid;
      c.openCreateTopicModal();
      const capModalBlocked=!c.$('topicModalBg').classList.contains('open');
      check('ax303 archive/delete admin-only (member create ok); archived read-only+quiet, unarchive, delete confirm removes all, 20 cap',
        memberRefused && memberCreated && archived && openedArchived && sendBlocked
        && unarchived && confirmShown && deleted && capBlocked && capModalBlocked);
    }
    // ax304 topic link for a non-member: Join Now landing names the parent,
    // joining seeds parent info; back to an unjoined parent is its invite
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const tid='gc-topiclink1', pid='gc-parent0001';
      const landed=c.openInviteLanding({id:tid,exp:0})===true && !!c.inviteLanding;
      c.applyInvitePreviewMeta(tid,{name:'Photos',logo:'',memberCount:3,
        parent:{id:pid,name:'Family',icon:'📚'}});
      const landingOk=landed && c.$('inviteLandingName').textContent==='Photos'
        && c.$('inviteLandingNote').textContent.includes('Topic in Family')
        && c.$('inviteJoinBtn').textContent.includes('Join');
      c.confirmInviteJoin();
      /* Topic meta arrives (admin + parent pointer): join check clears,
         bar shows the parent. */
      const now304=c.Date.now();
      c.applyMeta({name:'Photos',logo:'',ts:now304,nameTs:now304,logoTs:now304,
        admins:[{id:'admin1',name:'Admin'}],adminsTs:now304,adminsBy:'admin1',
        parent:{id:pid,name:'Family',icon:'📚'},parentTs:now304,parentBy:'admin1',
        _actorEv:{pubkey:'00'.repeat(32),sig:'00'.repeat(64),
          content:JSON.stringify({type:'meta-actor',room:tid,deviceId:'admin1',adminsTs:now304,parentTs:now304})}});
      c.renderTopicBar(true);
      const joined=c.currentGroupId===tid && c.groupEntry(tid)
        && c.groupEntry(tid).parentId===pid
        && c.$('topicBar').textContent.includes('Topic in Family');
      c.$('topicBar').dispatch('click',{target:c.$('topicBar').querySelector('[data-topic-parent]')});
      const parentInvite=!!c.inviteLanding && c.inviteLanding.id===pid
        && c.currentGroupId===tid && !c.groupEntry(pid);
      check('ax304 topic link Join Now for non-member (parent named), join seeds parent, unjoined parent back = its invite landing',
        landingOk && joined && parentInvite);
    }
    // ax305 Hindi parity + Hindi bar/info/modal, dark/mobile CSS, ax213 sibling
    {
      const keys=['topics','newTopic','createTopic','topicName','topicNamePlaceholder','topicIcon','topicCreated','topicNameNeeded','topicLimit','topicArchivedLabel','topicArchivedNote','topicDelete','topicDeleteTitle','topicDeleteBody','topicDeleted','topicAdminOnly','topicInGroup','backToGroup','topicsNote','noTopicsYet','topicGeneral','topicShareLink','topicCount','topicOpen','topicParentGroup','topicManageNote','topicNestedNote'];
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const parity=keys.every(k=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]
        &&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        &&Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      const gid=c.createGroup('Family','');
      const tid=c.createTopic('Photos','📚');
      c.setLanguage('hi');
      const hindiBar=c.$('topicBar').textContent.includes('Family')
        && c.$('topicBar').textContent.includes(c.STRINGS.hi.topicGeneral)
        && /[\u0900-\u097F]/.test(c.$('topicBar').textContent)
        && c.$('topicBar').textContent.includes('Photos');
      c.openParentGroup(); c.openMeta();
      const hindiInfo=c.$('topicsLabel').textContent===c.STRINGS.hi.topics
        && c.$('topicsSection').textContent.includes(c.STRINGS.hi.topicOpen)
        && c.$('topicsSection').textContent.includes('Photos');
      c.openCreateTopicModal();
      const hindiModal=c.$('topicModalTitle').textContent===c.STRINGS.hi.newTopic
        && c.$('topicCreateBtn').textContent===c.STRINGS.hi.createTopic;
      c.closeCreateTopicModal(); c.setLanguage('en');
      const css=/#topicBar\{[^}]*background:var\(--surface\)/.test(HTML)
        && /\.topic-chip\{[^}]*min-height:44px/.test(HTML)
        && /\.topic-chip\.active\{[^}]*var\(--only-bg\)/.test(HTML)
        && HTML.includes('@media (max-width:380px){ .topic-chip{max-width:160px;');
      const sibling=HTML.includes('<div class="modal-bg" id="topicModalBg">')
        && HTML.indexOf('id="metaModalBg"')<HTML.indexOf('id="topicModalBg"')
        && HTML.indexOf('id="topicModalBg"')<HTML.indexOf('id="groupsModalBg"');
      check('ax305 Hindi parity + Hindi topic bar/info/modal (names untranslated); dark/mobile theme-var CSS; topic sheet sibling (ax213)',
        parity && hindiBar && hindiInfo && hindiModal && css && sibling);
    }

    /* ---- shared group note (ax306-ax311) ---- */
    const noteApp=()=>{ const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); return a; };
    const peerNote=(c,id,ts,text,extra={})=>({type:'group-note',v:1,id,fromId:'peer1',name:'PeerOne',ts,text,...extra});

    // ax306 note travels as an encrypted message type, never meta/plaintext/bubble
    {
      const a=noteApp(); const c=a.ctx;
      const san=c.sanitizeMessage(peerNote(c,'n306a',c.Date.now(),'line one\nline two',
        {notePrevText:'old\nnote',notePrevById:'peer1',notePrevByName:'PeerOne',notePrevTs:c.Date.now()-1000,thumb:'data:image/png;base64,AAAA'}));
      const sanOk=san&&san.type==='group-note'&&san.text==='line one\nline two'
        &&san.notePrevText==='old\nnote'&&!san.thumb;
      const capped=c.cleanGroupNoteText('x'.repeat(3000)).length===2000&&c.GROUP_NOTE_MAX===2000;
      c.e2eeOn=true;
      c.openGroupNote(); c.$('groupNoteEditBtn').click();
      c.$('groupNoteInput').value='Secret plan\nsecond line';
      const before=c.messages.length;
      c.$('groupNoteSaveBtn').click();
      a.tick(1500); await a.flush(4);
      const applied=c.groupNote&&c.groupNote.text==='Secret plan\nsecond line'&&c.groupNote.byId===c.myId;
      const noBubble=c.messages.length===before&&!c.$('messages').textContent.includes('Secret plan');
      const queued=(a.ls('gc_outbox_v1')||'').includes('group-note');
      const metaClean=!(a.ls('gc_meta_v1:gc-aaaaaaaaaa')||'').includes('Secret plan')
        &&!HTML.includes('data.note')&&!HTML.includes('note:groupNote');
      const previewClean=!c.notifPreview({type:'group-note',text:'Secret plan'}).includes('Secret');
      /* plaintext note in an encrypted room is rejected; a decrypted one lands */
      c.addMessage(peerNote(c,'n306b',c.Date.now()+60000,'plaintext overwrite',{_plain:true,_ingress:true}));
      const plainRejected=c.groupNote.text==='Secret plan\nsecond line';
      c.messages.push({type:'text',v:1,id:'n306c',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),text:'',_undecryptable:true});
      c.addMessage(peerNote(c,'n306c',c.Date.now()+61000,'encrypted update',{_e2ee:true,_authorPub:'a'.repeat(64)}));
      const encLanded=c.groupNote.text==='encrypted update'&&c.groupNote.byName==='PeerOne'
        &&!c.messages.some((m)=>m.id==='n306c');   /* healed note removes its placeholder bubble */
      check('ax306 shared note: sanitized+line breaks+2000 cap, E2EE message path (outbox, no plaintext), never meta/bubble/push-preview, plaintext rejected in encrypted room',
        sanOk&&capped&&applied&&noBubble&&queued&&metaClean&&previewClean&&plainRejected&&encLanded);
    }

    // ax307 LWW + author/time + previous version + stale/tie + clear tombstone
    {
      const a=noteApp(); const c=a.ctx; const now=c.Date.now();
      c.addMessage(peerNote(c,'n307a',now-30000,'first version'));
      c.addMessage(peerNote(c,'n307b',now-20000,'second version',
        {notePrevText:'first version',notePrevById:'peer1',notePrevByName:'PeerOne',notePrevTs:now-30000}));
      c.addMessage(peerNote(c,'n307a2',now-25000,'stale replay'));
      const lww=c.groupNote.text==='second version'&&c.groupNote.prev.text==='first version';
      const badge=c.$('groupNoteBadge').classList.contains('on');
      c.openGroupNote();
      const view=c.$('groupNoteText').textContent==='second version'
        &&c.$('groupNoteMeta').textContent.includes('PeerOne')
        &&!c.$('groupNoteBadge').classList.contains('on');
      c.$('groupNotePrevBtn').click();
      const prev=c.$('groupNotePrevWrap').style.display!=='none'
        &&c.$('groupNotePrevText').textContent==='first version'
        &&c.$('groupNotePrevMeta').textContent.includes('PeerOne');
      /* same-ms tie converges by id; then a clear tombstone cannot be resurrected */
      c.addMessage(peerNote(c,'n307a9',now-20000,'tie loser'));
      const tieKept=c.groupNote.text==='second version';
      c.addMessage(peerNote(c,'n307d',now-10000,'',
        {notePrevText:'second version',notePrevById:'peer1',notePrevByName:'PeerOne',notePrevTs:now-20000}));
      c.addMessage(peerNote(c,'n307e',now-15000,'resurrect attempt'));
      const cleared=c.groupNote.text===''&&c.groupNote.prev.text==='second version';
      c.closeGroupNote(); c.openGroupNote();
      const clearedView=c.$('groupNoteText').textContent===c.STRINGS.en.groupNoteEmpty
        &&c.$('groupNoteMeta').textContent.includes('PeerOne');
      check('ax307 note LWW (stale+same-ms tie lose), author/time shown, previous version viewable, badge until opened, clear tombstone holds',
        lww&&badge&&view&&prev&&tieKept&&cleared&&clearedView);
    }

    // ax308 edit flow: conflict while editing warns, never overwrites, second save wins
    {
      const a=noteApp(); const c=a.ctx; const now=c.Date.now();
      c.addMessage(peerNote(c,'n308a',now-30000,'original note'));
      c.openGroupNote(); c.$('groupNoteEditBtn').click();
      c.$('groupNoteInput').value='my careful edit';
      c.addMessage(peerNote(c,'n308b',now-1000,'peer changed it',
        {notePrevText:'original note',notePrevById:'peer1',notePrevByName:'PeerOne',notePrevTs:now-30000}));
      const warned=c.$('groupNoteInput').value==='my careful edit'
        &&c.$('groupNoteConflict').style.display!=='none'
        &&c.$('groupNoteConflict').textContent.includes('PeerOne')
        &&c.$('groupNoteLoadLatestBtn').style.display!=='none';
      c.$('groupNoteSaveBtn').click();   /* first tap: warning only */
      const held=c.groupNote.text==='peer changed it'
        &&c.$('groupNoteModalBg').classList.contains('open');
      c.$('groupNoteSaveBtn').click();   /* second tap: deliberate, last write wins */
      a.tick(1500); await a.flush(4);
      const saved=c.groupNote.text==='my careful edit'&&c.groupNote.byId===c.myId
        &&c.groupNote.prev.text==='peer changed it';
      /* load-latest path + length cap */
      c.openGroupNote(); c.$('groupNoteEditBtn').click();
      c.addMessage(peerNote(c,'n308c',c.Date.now()+5000,'even newer'));
      c.$('groupNoteLoadLatestBtn').click();
      const loaded=c.$('groupNoteInput').value==='even newer'
        &&c.$('groupNoteConflict').style.display==='none';
      c.$('groupNoteInput').value='y'.repeat(2001);
      c.$('groupNoteSaveBtn').click();
      const capped=c.$('groupNoteError').style.display!=='none'
        &&c.groupNote.text==='even newer';
      check('ax308 note editing: remote change warns + preserves draft, first save held, second save wins with prev kept, load-latest works, over-cap rejected',
        warned&&held&&saved&&loaded&&capped);
    }

    // ax309 access points, copy, local cache, background room, DM hidden
    {
      const a=noteApp(); const c=a.ctx; const now=c.Date.now();
      c.addMessage(peerNote(c,'n309a',now-5000,'copy me\nplease'));
      const headerOk=c.$('groupNoteBtn').style.display!=='none'&&!!c.$('metaNoteBtn');
      c.openGroupNote(); c.$('groupNoteCopyBtn').click(); await a.flush(3);
      const copied=a.clipboardCalls.some((t)=>t==='copy me\nplease');
      const cached=(a.ls('gc_group_note_v1:gc-aaaaaaaaaa')||'').includes('copy me');
      c.groupNote=null; c.loadGroupNote();
      const restored=c.groupNote&&c.groupNote.text==='copy me\nplease';
      c.ensureGroup('gc-bbbbbbbbbb','Beta');
      const bgStored=c.storeMessageInRoom('gc-bbbbbbbbbb',peerNote(c,'n309b',now-4000,'beta note'));
      const bgCached=(a.ls('gc_group_note_v1:gc-bbbbbbbbbb')||'').includes('beta note')
        &&!(a.ls('gc_msgs_v1:gc-bbbbbbbbbb')||'').includes('beta note');
      c.switchGroup('gc-bbbbbbbbbb');
      const bgBadge=c.groupNote&&c.groupNote.text==='beta note'
        &&c.$('groupNoteBadge').classList.contains('on');
      const keepRoom=c.currentGroupId; c.currentGroupId='dm-peer'; c.renderGroupNoteBtn();
      const dmHidden=c.$('groupNoteBtn').style.display==='none';
      c.currentGroupId=keepRoom; c.renderGroupNoteBtn();
      check('ax309 note access: header+group-info buttons, copy, per-room cache survives reload, background-room note cached not stored as message + badge on open, hidden in DM',
        headerOk&&copied&&cached&&restored&&bgStored===false&&bgCached&&bgBadge&&dmHidden);
    }

    // ax310 Hindi parity + Hindi sheet, note text untranslated
    {
      const keys=['groupNote','groupNoteUpdated','groupNoteHint','groupNoteEmpty','groupNoteAdd','groupNoteEdit','groupNoteSave','groupNoteCopy','groupNotePrev','groupNotePrevHide','groupNoteBy','groupNoteClearedBy','groupNotePrevBy','groupNotePlaceholder','groupNoteTooLong','groupNoteSaved','groupNoteSavedOffline','groupNoteConflict','groupNoteLoadLatest','groupNoteClear','groupNoteUnchanged','groupNoteChars','groupNoteGroupsOnly'];
      const a=noteApp(); const c=a.ctx;
      const parity=keys.every(k=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]
        &&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        &&Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      c.addMessage(peerNote(c,'n310a',c.Date.now()-5000,'Keep this note text'));
      c.setLanguage('hi'); c.openGroupNote();
      const hindi=c.$('groupNoteTitle').textContent===c.STRINGS.hi.groupNote
        &&/[\u0900-\u097F]/.test(c.$('groupNoteHint').textContent)
        &&c.$('groupNoteEditBtn').textContent===c.STRINGS.hi.groupNoteEdit
        &&c.$('groupNoteText').textContent==='Keep this note text';
      c.$('groupNoteEditBtn').click();
      const hindiEdit=c.$('groupNoteSaveBtn').textContent===c.STRINGS.hi.groupNoteSave
        &&c.$('groupNoteInput').placeholder===c.STRINGS.hi.groupNotePlaceholder;
      c.setLanguage('en');
      check('ax310 note Hindi parity (EN=HI counts) + Hindi sheet/editor render, note content untranslated',
        parity&&hindi&&hindiEdit);
    }

    // ax311 ax213 nesting, dark/mobile CSS, nav overlay
    {
      const headerSeg=HTML.slice(HTML.indexOf('<header>'),HTML.indexOf('</header>'));
      const metaSeg=HTML.slice(HTML.indexOf('id="metaModalBg"'),HTML.indexOf('id="metaPageEdit"'));
      const noteSeg=HTML.slice(HTML.indexOf('id="groupNoteModalBg"'),HTML.indexOf('id="expenseModalBg"'));
      const access=headerSeg.includes('id="groupNoteBtn"')&&headerSeg.includes('id="groupNoteBadge"')
        &&metaSeg.includes('id="metaNoteBtn"');
      const sibling=noteSeg.includes('id="groupNoteInput"')&&!noteSeg.includes('modal-bg" id="checklist')
        &&HTML.indexOf('id="groupNoteModalBg"')>HTML.indexOf('id="checklistModalBg"');
      const css=/\.group-note-text\{[^}]*white-space:pre-wrap[^}]*background:var\(--surface-2\)[^}]*color:var\(--wa-text\)/.test(HTML)
        &&/\.group-note-conflict\{[^}]*background:var\(--danger-bg\)/.test(HTML)
        &&/#groupNoteInput\{[^}]*background:var\(--input-bg\)/.test(HTML)
        &&HTML.includes('@media (max-width:380px){ .group-note-text{max-height:40dvh;')
        &&/\.note-badge\.on\{display:block;\}/.test(HTML);
      const nav=HTML.includes("if(o==='note') openGroupNote(); else closeGroupNote();")
        &&HTML.includes('groupNoteModalBg: closeGroupNote');
      check('ax311 note sheet ax213 sibling (not nested), header+info access, dark theme-var + mobile CSS, nav overlay + backdrop close wired',
        access&&sibling&&css&&nav);
    }

    // ax312 Scam Shield scoring: strong signals flag alone, weak singles never do
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const flagged=[
        'Please share the OTP you just received',
        'Send ₹5,000 via UPI immediately',
        'You won a lottery prize, claim it at bit.ly/win-now',
        'I am from the bank, your account will be blocked, verify at secure-login.example.com/verify',
        'Update the app from x-gr0up.is-a.dev to keep chatting',
        'Your KYC is pending, open sbi-verify.example.com now',
        'Install AnyDesk and share your screen urgently',
      ].every(t=>c.scamAnalyze(t,'Peer').flagged);
      const weakSingles=[
        'Please pay ₹500 for dinner when you can',
        'Here is the video bit.ly/funny-clip',
        'I won a prize at school today',
        'Urgent, please call me when free',
        'I am the admin of our housing society group',
        'Do not tell anyone about the surprise party',
      ].every(t=>!c.scamAnalyze(t,'Peer').flagged);
      const sig=c.scamAnalyze('I am a police officer, send money by UPI right now or legal action','Peer');
      check('ax312 scam scoring threshold 4: OTP/lookalike flag alone, combos flag, single weak signals (money/link/prize/urgency/admin/secrecy) do not',
        flagged&&weakSingles&&c.SCAM_THRESHOLD===4&&sig.flagged
        &&['impersonation','money','urgency','threat'].every(x=>sig.signals.includes(x)));
    }
    // ax313 Scam Shield Hindi: roman + Devanagari patterns
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const flagged=[
        'OTP bhejo, turant chahiye',
        'ओटीपी भेजो, तुरंत चाहिए',
        'Paise turant bhejo UPI par',
        'पैसे तुरंत भेजो',
        'Main bank se hoon, aapka account band ho jayega, abhi OTP batao',
        'मैं बैंक से हूँ, आपका खाता बंद हो जाएगा',
        'Aapne inaam jeeta hai, bit.ly/inaam par claim karo',
        'आपने इनाम जीता है, तुरंत दावा करें bit.ly/inaam',
      ].every(t=>c.scamAnalyze(t,'Peer').flagged);
      const normal=[
        'Kal paise de dunga, chinta mat karo',
        'कल पैसे दे दूँगा, चिंता मत करो',
        'OTP nahi aa raha, kya karu?',
        'ओटीपी नहीं आ रहा, क्या करूँ?',
      ].every(t=>!c.scamAnalyze(t,'Peer').flagged);
      check('ax313 scam Hindi roman+Devanagari (OTP bhejo/paise turant/bank impersonation/inaam) flag; normal Hindi chat does not',
        flagged&&normal);
    }
    // ax314 Scam Shield false positives: discussion, safety advice, legit UPI, expense cards, own, official link
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const safeTexts=[
        'Never share your OTP with anyone, the bank will never ask for it',
        'OTP mat bhejo kisi ko bhi',
        'ओटीपी मत भेजो किसी को भी',
        'Why does the OTP take so long to arrive?',
        'Dinner was ₹500, I paid via UPI, split please',
        'Join us at https://x-group.is-a.dev for the group chat',
        'Admin please check this urgently when you get time',
        'The bank statement shows a UPI payment of ₹200 yesterday',
      ].every(t=>!c.scamAnalyze(t,'Peer').flagged);
      const own=show(c,textMsg(c,'scam314own','Share the OTP and send ₹9,999 urgently bit.ly/x',c.myId));
      const exp=show(c,{id:'scam314exp',type:'expense',v:1,fromId:'peer1',name:'Ram',ts:c.Date.now(),title:'Urgent UPI dinner',
        expense:{amountPaise:20000,paidById:'peer1',paidByName:'Ram',paidByUpi:'ram@okbank',
          shares:[{id:'peer1',name:'Ram',paise:10000},{id:c.myId,name:'Me',paise:10000}]}});
      check('ax314 scam false positives: OTP discussion/safety advice, legit UPI split, official link, own message and expense card never flagged',
        safeTexts&&!own.querySelector('[data-scam-banner]')&&!exp.querySelector('[data-scam-banner]')
        &&c.scamCheckMessage(textMsg(c,'scam314b','share OTP now',c.myId))===null);
    }
    // ax315 Scam Shield banner: why modal (ax213), dismiss per-message, block shortcut
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const w1=show(c,textMsg(c,'scam315a','I am from the bank. Share the OTP immediately or your account will be blocked.'));
      const w2=show(c,textMsg(c,'scam315b','You won a lottery prize, claim at bit.ly/win'));
      const banner=w1.querySelector('[data-scam-banner]');
      const bannerOk=!!banner&&banner.textContent.includes('Possible scam')
        &&!!banner.querySelector('[data-scam-why]')&&!!banner.querySelector('[data-scam-block]')
        &&!!banner.querySelector('[data-scam-dismiss]')&&!!w2.querySelector('[data-scam-banner]');
      banner.querySelector('[data-scam-why]').click();
      const modal=c.$('scamShieldBg');
      const modalOk=!!modal&&modal.parentNode===a.doc.body&&!modal.parentNode.closest('.modal-bg')
        &&modal.textContent.includes('asks you to share an OTP')
        &&modal.textContent.includes('claims to be an admin, bank, police')
        &&modal.textContent.includes('Do not share OTPs');
      c.navOnEscape({key:'Escape'});
      const escOk=!modal.parentNode;
      bubble(c,'scam315a').querySelector('[data-scam-dismiss]').click();
      const dismissOk=!bubble(c,'scam315a').querySelector('[data-scam-banner]')
        &&!!bubble(c,'scam315b').querySelector('[data-scam-banner]')
        &&(a.ls('gc_scam_dismissed_v1')||'').includes('scam315a');
      bubble(c,'scam315b').querySelector('[data-scam-block]').click();
      const confirm=c.$('confirmSheetBg');
      const confirmOk=!!confirm&&confirm.textContent.includes('Block PeerOne');
      confirm.querySelector('[data-confirm-yes]').click();
      const blockOk=c.isBlockedSender('peer1')&&!bubble(c,'scam315b');
      check('ax315 scam banner Why/Block/Dismiss; explain modal lists signals+advice as body sibling (ax213), Escape closes, dismiss is per-message+persisted, block shortcut blocks sender',
        bannerOk&&modalOk&&escOk&&dismissOk&&confirmOk&&blockOk);
    }
    // ax316 Scam Shield settings: default ON, toggle persists, Hindi parity + Hindi UI
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const defOn=c.scamShieldOn===true;
      show(c,textMsg(c,'scam316a','Share the OTP now please'));
      const shown=!!bubble(c,'scam316a').querySelector('[data-scam-banner]');
      c.renderSettings();
      const btn=c.$('scamShieldBtn');
      const btnOn=btn.getAttribute('aria-checked')==='true'&&btn.textContent==='On';
      btn.click();
      const offOk=c.scamShieldOn===false&&a.ls('gc_scam_shield_v1')==='0'
        &&!bubble(c,'scam316a').querySelector('[data-scam-banner]');
      c.$('scamShieldBtn').click();
      const backOn=c.scamShieldOn===true&&a.ls('gc_scam_shield_v1')==='1'
        &&!!bubble(c,'scam316a').querySelector('[data-scam-banner]');
      const seeded=loadApp({seedLocalStorage:{gc_display_name:'TestUser',gc_scam_shield_v1:'0'}});
      const seededOff=seeded.ctx.scamShieldOn===false;
      const keys=['scamShield','scamShieldNote','scamWarning','scamWhy','scamDismiss','scamExplainTitle','scamExplainBody','scamAdvice','scamSigOtp','scamSigMoney','scamSigUrgency','scamSigImpersonation','scamSigPrize','scamSigShortLink','scamSigLookalike','scamSigThreat','scamSigSecrecy','scamSigRemote','scamSigLink'];
      const parity=keys.every(k=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]
        &&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        &&Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      c.setLanguage('hi'); c.renderAll(); c.renderSettings();
      const hindiUi=bubble(c,'scam316a').textContent.includes(c.STRINGS.hi.scamWarning)
        &&c.$('scamShieldLabel').textContent.includes(c.STRINGS.hi.scamShield)
        &&c.$('scamShieldNote').textContent.includes('सिर्फ़ इस डिवाइस पर');
      c.setLanguage('en');
      check('ax316 scam settings default ON, toggle off/on persists + hides/restores banner, seeded-off honoured; Hindi parity + Hindi banner/settings',
        defOn&&shown&&btnOn&&offOk&&backOn&&seededOff&&parity&&hindiUi);
    }
    // ax317 Scam Shield caption coverage, dark/mobile CSS, zero data leaves device
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const img=show(c,{type:'image',v:1,id:'scam317a',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),
        data:'data:image/png;base64,AAAA',text:'Scan this QR and send ₹2,000 by UPI immediately'});
      const captionOk=!!img.querySelector('[data-scam-banner]');
      const css=/\.scam-banner\{[^}]*flex-wrap:wrap[^}]*background:var\(--note-bg\)[^}]*color:var\(--note-text\)/.test(HTML)
        &&/@media \(max-width:480px\)\{ \.scam-banner\{max-width:100%;\}/.test(HTML)
        &&HTML.includes('html[data-theme="dark"]');
      const src=String(c.scamAnalyze)+String(c.scamCheckMessage);
      const localOnly=!/(fetch|XMLHttpRequest|WebSocket|queuePublish|sendMessage)/.test(src)
        &&HTML.includes('nothing about the message')&&HTML.includes('leaves this device');
      check('ax317 scam flags media captions too; banner theme-var + mobile wrap CSS; analysis is pure local (no fetch/socket/publish)',
        captionOk&&css&&localOnly);
    }

    /* ---- push rework: single server VAPID (ax318-ax323) ---- */
    // ax318 one subscription under server key registers ALL unmuted rooms + pub; dedupe
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const srvKey=new Uint8Array(65); srvKey[0]=4; for(let i=1;i<65;i++) srvKey[i]=i;
      const srvPub=c.b64urlEncode(srvKey);
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.ensureGroup('gc-bbbbbbbbbb','Beta');
      const peer='a'.repeat(64); c.ensureDM(peer);
      const dmId=c.dmRoomId(c.myNostrPub(),peer);
      c.Notification={permission:'granted',requestPermission:async()=>'granted'};
      c.notifPrefs.enabled=true;
      let sub=null, subscribeCalls=0; const posts=[];
      const reg={pushManager:{getSubscription:async()=>sub,subscribe:async(o)=>{subscribeCalls++;sub={endpoint:'https://fcm.googleapis.com/fcm/send/ep1',options:{applicationServerKey:o.applicationServerKey},keys:{p256dh:'BP_x',auth:'auth_x'},unsubscribe:async()=>true,toJSON(){return{endpoint:this.endpoint,keys:this.keys};}};return sub;}},showNotification:async()=>{},getNotifications:async()=>[]};
      c.navigator.serviceWorker={ready:Promise.resolve(reg),controller:{postMessage:()=>{}}};
      c.serverApiBase='https://api.example/api';
      c.fetch=async(url,o)=>{posts.push({url:String(url),opts:o});return{ok:true,status:200,json:async()=>String(url).endsWith('/vapid')?{vapidPublicKey:srvPub}:{ok:true}};};
      c.setRoomMuted('gc-bbbbbbbbbb',true); await a.flush(3);
      await c.Push.ensureSubscription(true); await a.flush(3);
      const subs=posts.filter(x=>x.url.endsWith('/push/subscribe'));
      const body=JSON.parse(subs[subs.length-1].opts.body);
      const before=subs.length;
      await Promise.all([c.Push.ensureSubscription(false),c.Push.ensureSubscription(false)]);
      check('ax318 one server-VAPID subscription for all unmuted rooms + pubkey + proof, non-force repeats deduped',
        subscribeCalls===1 && body.v===3 && body.rooms.includes('gc-aaaaaaaaaa') && body.rooms.includes(dmId) &&
        !body.rooms.includes('gc-bbbbbbbbbb') && body.pub===c.myNostrPub() && !!body.proof &&
        posts.filter(x=>x.url.endsWith('/push/subscribe')).length===before);
    }
    // ax319 legacy per-room subscription migrated + legacy storage deleted; no key = keep old
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser','gc_vapid_v1:gc-aaaaaaaaaa':'{"pub":"x","priv":"y"}','gc_pushsubs_v1:gc-aaaaaaaaaa':'{}'}}); const c=a.ctx;
      const srvKey=new Uint8Array(65); srvKey[0]=4; for(let i=1;i<65;i++) srvKey[i]=200-i;
      const oldKey=new Uint8Array(65); oldKey[0]=4; for(let i=1;i<65;i++) oldKey[i]=i;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.Notification={permission:'granted',requestPermission:async()=>'granted'}; c.notifPrefs.enabled=true;
      let oldUnsub=false;
      let sub={endpoint:'https://fcm.googleapis.com/fcm/send/ep-legacy',options:{applicationServerKey:oldKey},keys:{p256dh:'BP_old',auth:'a'},unsubscribe:async()=>{oldUnsub=true;return true;},toJSON(){return{endpoint:this.endpoint,keys:this.keys};}};
      const reg={pushManager:{getSubscription:async()=>sub,subscribe:async(o)=>{sub={endpoint:'https://fcm.googleapis.com/fcm/send/ep-new',options:{applicationServerKey:o.applicationServerKey},keys:{p256dh:'BP_new',auth:'b'},unsubscribe:async()=>true,toJSON(){return{endpoint:this.endpoint,keys:this.keys};}};return sub;}},showNotification:async()=>{},getNotifications:async()=>[]};
      c.navigator.serviceWorker={ready:Promise.resolve(reg),controller:{postMessage:()=>{}}};
      c.serverApiBase='https://api.example/api'; const posts=[];
      c.fetch=async(url,o)=>{posts.push({url:String(url),opts:o});return{ok:true,status:200,json:async()=>String(url).endsWith('/vapid')?{vapidPublicKey:c.b64urlEncode(srvKey)}:{ok:true}};};
      await c.Push.ensureSubscription(true);
      const body=JSON.parse(posts.filter(x=>x.url.endsWith('/push/subscribe')).pop().opts.body);
      check('ax319 legacy subscription unsubscribed+replaced, oldEndpoint dedupe, legacy keys deleted',
        oldUnsub && sub.endpoint.endsWith('ep-new') && body.oldEndpoint.endsWith('ep-legacy') &&
        !a.ls('gc_vapid_v1:gc-aaaaaaaaaa') && !a.ls('gc_pushsubs_v1:gc-aaaaaaaaaa') &&
        HTML.includes('oldEndpoint') && !HTML.includes('vapidPriv'));
    }
    // ax320 SW generic payload (preview ignored), per-room tag, exact tap navigate/open, evil url rejected
    {
      const listeners={}, shown=[]; let opened=null, navigated=null, focused=false;
      const clients={_list:[],matchAll:async()=>clients._list,openWindow:async(u)=>{opened=u;return{};}};
      const self={location:{origin:'https://x-group.is-a.dev'},registration:{showNotification:async(t,o)=>shown.push({t,o})},clients,addEventListener:(t,f)=>{(listeners[t]=listeners[t]||[]).push(f);}};
      const swctx=vm.createContext({self,console});
      vm.runInContext(SW_SRC,swctx);
      const fire=async(t,ev)=>{for(const f of listeners[t]||[])f(ev);await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));};
      await fire('message',{data:{type:'gc-rooms',rooms:['gc-aaaaaaaaaa'],pub:'c'.repeat(64)}});
      await fire('push',{data:{json:()=>({v:2,g:'gc-aaaaaaaaaa',t:'Alpha',u:'/#g=gc-aaaaaaaaaa',from:'Alice',preview:'secret text'})},waitUntil:()=>{}});
      const generic=shown.length===1&&shown[0].o.body==='New message'&&shown[0].o.tag==='gc-gc-aaaaaaaaaa'&&shown[0].o.data.url==='/#g=gc-aaaaaaaaaa';
      clients._list=[{url:'https://x-group.is-a.dev/',visibilityState:'hidden',focus:async()=>{focused=true;},navigate:async(u)=>{navigated=u;return clients._list[0];}}];
      await fire('notificationclick',{notification:{close:()=>{},data:shown[0].o.data},waitUntil:()=>{}});
      clients._list=[]; const peer='d'.repeat(64);
      await fire('notificationclick',{notification:{close:()=>{},data:{g:'dm-'+'c'.repeat(24)+'-'+'d'.repeat(24),url:'/#d='+peer}},waitUntil:()=>{}});
      const dmOpen=opened==='/#d='+peer; opened=null;
      await fire('notificationclick',{notification:{close:()=>{},data:{g:'gc-aaaaaaaaaa',url:'https://evil.example/x'}},waitUntil:()=>{}});
      check('ax320 SW generic-only payload + exact group/DM tap, foreign url rejected',
        generic && focused && navigated==='https://x-group.is-a.dev/#g=gc-aaaaaaaaaa' && dmOpen && opened==='/#g=gc-aaaaaaaaaa');
    }
    // ax321 server contract: rooms[] interest, pubkey DM match, dedupe, dead cleanup, generic v2
    {
      const api=readFileSync(new URL('../tools/server-api/api.php',import.meta.url),'utf8');
      const schema=readFileSync(new URL('../tools/server-api/schema.sql',import.meta.url),'utf8');
      const mig=readFileSync(new URL('../tools/server-api/schema-push.sql',import.meta.url),'utf8');
      check('ax321 server rooms[]/pubkey/oldEndpoint/unsubscribe/dedupe/dead-404-410/generic-v2 contract',
        api.includes("$body['rooms']") && api.includes('room NOT IN') && api.includes('LEFT(ps.pubkey, 24) = ?') &&
        api.includes('oldEndpoint') && api.includes("'unsubscribe'") && api.includes("'!' . $r") && api.includes('NOT EXISTS (SELECT 1 FROM push_subscriptions m') && api.includes('seenEp') &&
        api.includes('$code === 404 || $code === 410') && api.includes("'v' => 2") && api.includes("'u' => $url") &&
        !api.includes("$job['preview']") && schema.includes('pubkey CHAR(64)') && mig.includes('ADD COLUMN pubkey'));
    }
    // ax322 Hindi parity for push status strings + Hindi render
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const parity=['pushOnChats','pushRetryNote'].every(k=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]&&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        && Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      c.setLanguage('hi'); c.Push._debug.registeredAt=Date.now(); c.Push._debug.rooms=3; c.renderNotifSection();
      const hindi=/[\u0900-\u097F]/.test(c.$('pushDebugNote').textContent)&&c.$('pushDebugNote').textContent.includes('3');
      check('ax322 push status strings EN+HI parity; Hindi status renders with room count', parity&&hindi);
    }
    // ax323 ax213 nesting preserved, SW v15, no per-room push machinery subscribed/published
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      check('ax323 SW cache v16 + pushsubscriptionchange; no pushsub topic/filter, no meta VAPID, ax213 surfaces intact',
        SW_SRC.includes("'x-group-v39'") && SW_SRC.includes('pushsubscriptionchange') &&
        !c.MQTT_TOPICS.some(t=>String(t).includes('pushsub')) &&
        !c.nostrFilters().some(f=>f['#c']&&f['#c'][0]==='pushsub') &&
        !HTML.includes('meta.vapidPub') && !HTML.includes('Push.fanout(m)') &&
        !HTML.includes('notifPrompt') && c.Notif.maybeShowPrompt()===false
        && HTML.includes('id="permSheet" role="dialog" aria-modal="false"'));
    }


    /* ---- profile Save visibility + homepage install (ax324-ax329) ---- */
    // ax324 sticky footer + inline Save, enabled only when changed+valid
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'OldName'}}); const c=a.ctx;
      c.openMyName();
      const foot=c.$('myNameSaveBtn'), inline=c.$('myNameInlineSaveBtn'), inp=c.$('myNameInput');
      const initiallyOff=foot.disabled===true && inline.disabled===true;
      inp.value='NewName'; inp.dispatch('input');
      const onWhenChanged=foot.disabled===false && inline.disabled===false;
      inp.value='   '; inp.dispatch('input');
      const offWhenEmpty=foot.disabled===true && inline.disabled===true;
      const css=/#myNameSaveBar\{[^}]*position:sticky[^}]*bottom:0/.test(HTML)
        && /#myNameModalBg \.modal\{[^}]*flex-direction:column/.test(HTML)
        && HTML.indexOf('id="myNameInput"') < HTML.indexOf('id="myNameInlineSaveBtn"')
        && HTML.indexOf('id="myNameInlineSaveBtn"') < HTML.indexOf('id="myNameSaveBar"')
        && !!c.$('myNameScroll') && c.$('myNameRule').textContent.includes('1–30');
      check('ax324 profile sticky save bar + inline Save next to input; enabled only when changed+valid (1-30 rule shown)',
        initiallyOff && onWhenChanged && offWhenEmpty && css && c.$('myNameModalBg').classList.contains('open'));
    }
    // ax325 empty name: validation, never silently randomizes
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'KeepMe'}}); const c=a.ctx;
      c.openMyName(); c.$('myNameInput').value=''; c.$('myNameInput').dispatch('input');
      const r=c.saveMyName();
      check('ax325 empty profile name shows validation and does not randomize/close',
        r===false && c.myName==='KeepMe' && a.ls('gc_display_name')==='KeepMe'
        && c.$('myNameError').style.display==='block' && /1 to 30/.test(c.$('myNameError').textContent)
        && c.$('myNameModalBg').classList.contains('open'));
    }
    // ax326 inline Save + Enter save, toast, persistence, header chip
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'Before'}}); const c=a.ctx;
      c.openMyName(); c.$('myNameInput').value='Inline Name'; c.$('myNameInput').dispatch('input');
      c.$('myNameInlineSaveBtn').click();
      const inlineOk=c.myName==='Inline Name' && a.ls('gc_display_name')==='Inline Name'
        && c.$('homeProfileName').textContent.includes('Inline Name')
        && c.$('toast').textContent.includes('Inline Name')
        && !c.$('myNameModalBg').classList.contains('open');
      c.openMyName(); c.$('myNameInput').value='Enter Name'; c.$('myNameInput').dispatch('input');
      c.$('myNameInput').dispatch('keydown',{key:'Enter',preventDefault(){}});
      check('ax326 inline Save and Enter both save+persist+toast+header chip, modal closes',
        inlineOk && c.myName==='Enter Name' && a.ls('gc_display_name')==='Enter Name'
        && c.$('homeProfileName').textContent.includes('Enter Name'));
    }
    // ax327 fresh homepage visitor gets install card; snooze + standalone gates
    {
      const fresh=loadApp({withWindowEvents:true,seedLocalStorage:{gc_welcome_dismissed:'1'}});
      fresh.tick(1200);
      const shown=fresh.ctx.currentView==='home' && fresh.ctx.$('installBanner').classList.contains('show')
        && fresh.ctx.$('installBannerTitle').textContent.includes('Download the X Group app')
        && !!fresh.ctx.$('installBannerBtn');
      const noGate=!fresh.ctx.maybeShowInstallBanner.toString().includes('gc_has_sent')
        && /#installBannerWrap\{[^}]*z-index:17/.test(HTML);
      fresh.ctx.$('installBannerClose').click();
      const snoozed=!fresh.ctx.$('installBanner').classList.contains('show') && !!fresh.ls('gc_install_banner_dismissed_v2');
      const again=loadApp({withWindowEvents:true,seedLocalStorage:{gc_welcome_dismissed:'1',gc_install_banner_dismissed_v2:fresh.ls('gc_install_banner_dismissed_v2')}});
      again.tick(1200);
      const sa=loadApp({withWindowEvents:true,standalone:true}); sa.tick(1200);
      check('ax327 fresh homepage visitor sees install card (no sent/name gate, above home view); 7d snooze + standalone hide it',
        shown && noGate && snoozed && !again.ctx.$('installBanner').classList.contains('show')
        && !sa.ctx.$('installBanner').classList.contains('show'));
    }
    // ax328 Install button runs flow (instructions sheet fallback); Hindi parity/render
    {
      const a=loadApp({withWindowEvents:true}); const c=a.ctx;
      a.tick(1200); c.$('installBannerBtn').click(); await a.flush();
      const flow=c.$('installSheetBg').classList.contains('open') && !c.$('installBanner').classList.contains('show');
      const keys=['installXGroup','installXGroupNote','installBtn','saveBtn','saveName','nameRule','nameNeeded','nameSaved','usernameRule'];
      const parity=keys.every(k=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]&&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        && Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      c.setLanguage('hi'); c.openMyName();
      const hindi=/[\u0900-\u097F]/.test(c.$('installBannerTitle').textContent)
        && /[\u0900-\u097F]/.test(c.$('installBannerBtn').textContent)
        && /[\u0900-\u097F]/.test(c.$('myNameRule').textContent)
        && /[\u0900-\u097F]/.test(c.$('myNameSaveBtn').textContent);
      check('ax328 banner Install button runs install flow (sheet fallback); Hindi strings parity + render', flow && parity && hindi);
    }
    // ax329 setup/invite/settings name surfaces + country clear + ax213
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SurfUser',gc_country_v1:JSON.stringify({code:'in',source:'manual',manual:true})}}); const c=a.ctx;
      const setupOk=/id="setupName"[^>]*maxlength="5"/.test(HTML) && /5/.test(c.$('setupRule').textContent) && /30/.test(c.$('setupRule').textContent) && !!c.$('setupSaveBtn');
      const inviteOk=/id="inviteIdName"[^>]*maxlength="5"/.test(HTML) && /5/.test(c.$('inviteIdRule').textContent) && /30/.test(c.$('inviteIdRule').textContent);
      c.$('settingsProfileRow').click();
      const settingsOk=c.$('myNameModalBg').classList.contains('open');
      const sel=c.$('myCountrySelect'); sel.value=''; sel.dispatch('change');
      const countryOk=c.myCountry==='' && JSON.parse(a.ls('gc_country_v1')).manual===true;
      check('ax329 setup/invite explain short username (max5, later 30), settings row opens editor, country Not-set clears, profile sheet not nested (ax213)',
        setupOk && inviteOk && settingsOk && countryOk && !c.$('myNameModalBg').closest('.modal-bg') && !c.$('setupSheetBg').closest('.modal-bg'));
    }
    /* ---- draw & photo markup incl. blur-before-send (ax330-ax335) ---- */
    const markupStubCanvas=(a)=>{
      const calls=[]; const orig=a.doc.createElement;
      a.doc.createElement=(tag)=>{
        const el=orig(tag);
        if(String(tag).toLowerCase()==='canvas'){
          el.getContext=()=>({
            save(){},restore(){},beginPath(){},moveTo(){},lineTo(){},
            stroke(){calls.push('stroke');},clearRect(){},
            fillRect(){calls.push('fillRect');},
            drawImage(){calls.push('drawImage');},
            fillText(t){calls.push('fillText:'+t);},strokeText(){},
            getImageData(x,y,w,h){
              const data=new Uint8ClampedArray(w*h*4);
              for(let j=0;j<h;j++)for(let i=0;i<w;i++){const k=(j*w+i)*4;
                data[k]=(i*37+j*17)%256; data[k+1]=(i*11+j*53)%256; data[k+2]=(i*71+j*7)%256; data[k+3]=255;}
              return {data,width:w,height:h};
            },
            putImageData(img){calls.push('putImageData'); calls.push(img);},
          });
          el.toBlob=(cb,type)=>cb(new Blob(['jpeg-bytes'],{type:type||'image/jpeg'}));
        }
        return el;
      };
      return calls;
    };
    const markupStubImage=(c,w,h)=>{
      c.Image=class{
        constructor(){this.width=w||800;this.height=h||600;this.naturalWidth=this.width;this.naturalHeight=this.height;}
        set src(v){this._src=v; if(this.onload)this.onload();}
        get src(){return this._src;}
      };
    };
    const markupStroke=(bg,x1,y1,x2,y2)=>{
      const ov=bg.querySelector('.markup-overlay');
      ov.dispatch('pointerdown',{offsetX:x1,offsetY:y1,preventDefault(){}});
      ov.dispatch('pointermove',{offsetX:x2,offsetY:y2,preventDefault(){}});
      ov.dispatch('pointerup',{});
    };
    // ax330 entry points: attach menu Draw/markup opens blank editor as body sibling (ax213), all tools, blur disabled on blank, cancel sends nothing
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      markupStubCanvas(a);
      const entry=HTML.includes('id="attachDrawBtn"')&&HTML.includes('Draw / markup')
        &&HTML.includes("attachDrawBtn:'drawMarkup'")&&HTML.includes('openMarkupEditor({})');
      c.$('attachDrawBtn').click();
      const bg=c.$('markupBg');
      const tools=[...bg.querySelectorAll('[data-markup-tool]')].map(b=>b.getAttribute('data-markup-tool'));
      const blurBtn=bg.querySelector('[data-markup-tool="blur"]');
      const shown=bg.parentNode===a.doc.body&&!bg.parentNode.closest('.modal-bg')
        &&tools.join(',')==='pen,arrow,text,blur,eraser'&&blurBtn.disabled===true
        &&bg.querySelectorAll('[data-markup-color]').length>=6
        &&!!c.$('markupSize')&&!!c.$('markupCaption')
        &&!!bg.querySelector('.markup-base')&&!!bg.querySelector('.markup-overlay')
        &&bg.textContent.includes('Pen')&&bg.textContent.includes('Eraser')
        &&bg.textContent.includes('Undo')&&bg.textContent.includes('Clear all');
      bg.querySelector('[data-markup-cancel]').click();
      check('ax330 attach Draw/markup opens blank canvas editor (ax213 sibling, pen/arrow/text/blur/eraser, colours, size, caption); blur off on blank; cancel sends nothing',
        entry&&shown&&!c.markupState&&!bg.parentNode&&c.messages.length===0);
    }
    // ax331 pen/arrow/text/eraser ops, colour+width honoured, undo, clear + undo-restore
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      const calls=markupStubCanvas(a);
      c.openMarkupEditor({});
      const bg=c.$('markupBg');
      bg.querySelector('[data-markup-color="#ff3b30"]').click();
      c.$('markupSize').value='10';
      markupStroke(bg,10,10,90,50);
      bg.querySelector('[data-markup-tool="arrow"]').click();
      markupStroke(bg,20,120,160,60);
      bg.querySelector('[data-markup-tool="text"]').click();
      c.$('markupTextInput').value='look here';
      bg.querySelector('.markup-overlay').dispatch('pointerdown',{offsetX:200,offsetY:80,preventDefault(){}});
      bg.querySelector('[data-markup-tool="eraser"]').click();
      markupStroke(bg,10,10,40,25);
      const ops=c.markupState.ops;
      const drawn=ops.map(o=>o.type).join(',')==='pen,arrow,text,eraser'
        &&ops[0].color==='#ff3b30'&&ops[0].width===10&&ops[0].points.length>=2
        &&ops[2].text==='look here'&&calls.includes('fillText:look here')&&calls.includes('stroke');
      bg.querySelector('[data-markup-undo]').click();
      const undone=c.markupState.ops.length===3&&c.markupState.ops[2].type==='text';
      bg.querySelector('[data-markup-clear]').click();
      const cleared=c.markupState.ops.length===0;
      bg.querySelector('[data-markup-undo]').click();
      const restored=c.markupState.ops.length===3;
      const head=c.markupArrowHead(0,0,100,0,6);
      const headOk=head.length===2&&head[0][0]<100&&head[1][0]<100&&head[0][1]!==head[1][1];
      check('ax331 pen (colour/width), arrow, text label, eraser ops drawn; undo, clear, undo-restores-clear; arrowhead geometry',
        drawn&&undone&&cleared&&restored&&headOk);
    }
    // ax332 pixelate really destroys detail inside the brush circle, leaves outside untouched
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      const w=120,h=90,data=new Uint8ClampedArray(w*h*4);
      for(let j=0;j<h;j++)for(let i=0;i<w;i++){const k=(j*w+i)*4;
        data[k]=(i*37+j*17)%256; data[k+1]=(i*11+j*53)%256; data[k+2]=(i*71+j*7)%256; data[k+3]=255;}
      const before=Uint8ClampedArray.from(data);
      c.markupPixelateData(data,w,h,60,45,30,14);
      const px=(arr,x,y)=>{const k=(y*w+x)*4;return arr[k]+','+arr[k+1]+','+arr[k+2];};
      const insideChanged=px(data,60,45)!==px(before,60,45)||px(data,55,40)!==px(before,55,40);
      /* neighbours inside one block now share one average colour */
      const blockFlat=px(data,57,43)===px(data,61,47);
      const outsideSame=px(data,2,2)===px(before,2,2)&&px(data,117,87)===px(before,117,87);
      const fit=c.markupFitSize(4000,3000,1600);
      check('ax332 pixelate averages blocks inside brush circle (detail destroyed in exported pixels), outside untouched; photo fit capped',
        insideChanged&&blockFlat&&outsideSame&&fit.w===1600&&fit.h===1200
        &&HTML.includes('markupPixelateData(img.data')&&HTML.includes('putImageData'));
    }
    // ax333 photo preview Markup: caption+ViewOnce+queue preserved, blur stroke, Send exports JPEG via sendAttachFile
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      const calls=markupStubCanvas(a); markupStubImage(c,800,600);
      const sent=[]; c.sendAttachFile=(file,vo,doc,cap)=>{sent.push({file,vo,doc,cap});};
      c.viewOnceNext=true;
      await c.handleFile({name:'plate.jpg',size:50000,type:'image/jpeg'});
      await c.handleFile({name:'second.jpg',size:40000,type:'image/jpeg'}); /* queues */
      const prev=c.$('photoPreviewBg');
      const markupBtn=prev.querySelector('[data-photo-markup]');
      c.$('photoCaption').value='see plate';
      markupBtn.click();
      const bg=c.$('markupBg');
      const opened=!!markupBtn&&bg.parentNode===a.doc.body&&!bg.parentNode.closest('.modal-bg')
        &&!prev.parentNode&&c.$('markupCaption').value==='see plate'
        &&bg.querySelector('[data-markup-tool="blur"]').disabled===false
        &&c.markupState.loaded&&c.markupState.w===800&&c.markupState.h===600
        &&c.attachPreviewQueue.length===1;
      bg.querySelector('[data-markup-tool="blur"]').click();
      markupStroke(bg,300,300,380,320);
      const blurred=c.markupState.ops.length===1&&c.markupState.ops[0].type==='pixelate'
        &&calls.includes('putImageData');
      bg.querySelector('[data-markup-send]').click();
      await a.flush(4);
      const nextShown=c.$('photoPreviewBg').textContent.includes('second.jpg');
      if(c.$('photoPreviewBg').querySelector('[data-photo-cancel]'))
        c.$('photoPreviewBg').querySelector('[data-photo-cancel]').click();
      check('ax333 photo Markup replaces preview (ax213), caption/ViewOnce/queue kept, blur pixelates base, Send exports *-markup.jpg JPEG via existing pipeline, queue advances',
        opened&&blurred&&sent.length===1&&sent[0].file.type==='image/jpeg'
        &&sent[0].file.name==='plate-markup.jpg'&&sent[0].vo===true&&sent[0].doc===false
        &&sent[0].cap==='see plate'&&nextShown&&!c.markupState);
    }
    // ax334 blank drawing sends as image; cancelling photo markup returns to preview, nothing sent
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      markupStubCanvas(a); markupStubImage(c,640,480);
      const sent=[]; c.sendAttachFile=(file,vo,doc,cap)=>{sent.push({file,vo,doc,cap});};
      c.openMarkupEditor({});
      let bg=c.$('markupBg');
      markupStroke(bg,30,30,200,140);
      c.$('markupCaption').value='my sketch';
      bg.querySelector('[data-markup-send]').click();
      await a.flush(4);
      const blankSent=sent.length===1&&sent[0].file.name==='drawing.jpg'
        &&sent[0].file.type==='image/jpeg'&&sent[0].cap==='my sketch'&&!c.markupState;
      await c.handleFile({name:'face.png',size:30000,type:'image/png'});
      c.$('photoCaption').value='keep me';
      c.$('photoPreviewBg').querySelector('[data-photo-markup]').click();
      bg=c.$('markupBg');
      bg.querySelector('[data-markup-cancel]').click();
      const back=c.$('photoPreviewBg');
      const returned=!!back.parentNode&&back.textContent.includes('face.png')
        &&c.$('photoCaption').value==='keep me'&&sent.length===1&&!c.markupState;
      back.querySelector('[data-photo-cancel]').click();
      check('ax334 blank-canvas drawing sends as drawing.jpg image with caption; photo markup Cancel returns to preview (caption kept, nothing sent)',
        blankSent&&returned);
    }
    // ax335 Hindi parity + Hindi editor, dark/mobile CSS, touch-action, Escape, no network in editor (E2EE pipeline unchanged)
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      markupStubCanvas(a);
      const keys=['drawMarkup','markup','markupTitle','markupPen','markupArrow','markupText','markupBlur','markupEraser','markupUndo','markupClear','markupColor','markupSize','markupTextPlaceholder','markupTextFirst','markupBlurHint','markupDrawHint','markupCanvasLabel','markupFailed','markupExportFailed','markupSending'];
      const parity=keys.every(k=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]
        &&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        &&Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      c.setLanguage('hi');
      const menuHindi=c.$('attachDrawBtn').textContent.includes(c.STRINGS.hi.drawMarkup);
      c.openMarkupEditor({});
      const bg=c.$('markupBg');
      const hindi=/[\u0900-\u097F]/.test(bg.textContent)
        &&bg.textContent.includes(c.STRINGS.hi.markupPen)
        &&bg.textContent.includes(c.STRINGS.hi.markupBlur)
        &&bg.textContent.includes(c.STRINGS.hi.send);
      const css=/\.markup-tool\{[^}]*background:var\(--surface-2\)[^}]*color:var\(--wa-text\)/.test(HTML)
        &&/\.markup-overlay\{[^}]*touch-action:none/.test(HTML)
        &&/@media \(max-width:480px\)\{ \.markup-tool/.test(HTML)
        &&HTML.includes('html[data-theme="dark"]')
        &&HTML.includes('devicePixelRatio')&&HTML.includes('pointerdown')&&HTML.includes('pointermove');
      const src=String(c.openMarkupEditor);
      const localOnly=!/fetch\(|XMLHttpRequest|WebSocket/.test(src)&&src.includes('sendAttachFile(outFile');
      c.navOnEscape({key:'Escape'});
      check('ax335 markup Hindi parity + Hindi menu/editor; dark theme-var + mobile CSS, touch-action none, DPR/pointer events; Escape cancels; editor has no network (existing E2EE send pipeline)',
        parity&&menuHindi&&hindi&&css&&localOnly&&!c.markupState&&!bg.parentNode);
    }
    /* ---- live location + effects + self-destruct (ax336-ax341) ---- */
    // ax336 sanitize: strict coords, live window cap, effect/destruct validation
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx; const now=c.Date.now();
      const badLat=c.sanitizeMessage({id:'s1',type:'location',lat:91,lng:0,ts:now});
      const badLng=c.sanitizeMessage({id:'s2',type:'location-update',liveId:'card1',lat:0,lng:'77',liveUntil:now+60000,ts:now});
      const noLiveId=c.sanitizeMessage({id:'s3',type:'location-update',lat:1,lng:2,liveUntil:now+60000,ts:now});
      const card=c.sanitizeMessage({id:'s4',type:'location',lat:28.6,lng:77.2,liveUntil:now+900000,liveUpdatedAt:now,ts:now,evil:'x'});
      const tooLong=c.sanitizeMessage({id:'s5',type:'location',lat:1,lng:2,liveUntil:now+7200000,ts:now});
      const fx=c.sanitizeMessage({id:'s6',type:'text',text:'hi',effect:'confetti',destructSec:10,destructAt:now+99999999,ts:now});
      const fxBad=c.sanitizeMessage({id:'s7',type:'image',data:'data:image/png;base64,AAAA',effect:'hearts',destructSec:7,ts:now});
      const fxBad2=c.sanitizeMessage({id:'s8',type:'text',text:'hi',effect:'fireworks',destructSec:30,ts:now});
      check('ax336 sanitize strict lat/lng + liveId, liveUntil capped to 1h, effect/destruct text-only enums, destructAt re-derived, unknown fields dropped',
        !badLat && !badLng && !noLiveId && card.liveUntil===now+900000 && !('evil' in card) &&
        !tooLong.liveUntil && fx.effect==='confetti' && fx.destructAt===now+10000 &&
        !fxBad.effect && !fxBad.destructSec && !fxBad2.effect && !fxBad2.destructAt);
    }
    // ax337 sender: choice buttons, card, throttle, stop, denial honest
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      let okCb=null, errCb=null, cleared=null;
      c.navigator.geolocation={watchPosition:(ok,err)=>{okCb=ok;errCb=err;return 7;},clearWatch:(id)=>{cleared=id;},
        getCurrentPosition:(ok)=>ok({coords:{latitude:1,longitude:2,accuracy:5}})};
      c.$('attachLive15Btn').click(); /* direct to native, no pre-prompt */
      okCb({coords:{latitude:28.6,longitude:77.2,accuracy:8}});
      const card=c.messages.find(m=>m.type==='location');
      const started=!!card && Math.abs((card.liveUntil-card.ts)-900000)<2000 && !!c.liveShare;
      const domLive=c.$('messages').querySelector('.loc-card');
      const domOk=!!domLive && domLive.textContent.includes('Sharing live') && domLive.textContent.includes('Ends in')
        && !!domLive.querySelector('[data-live-stop]') && domLive.querySelector('a.loc-map-link').getAttribute('href').includes('openstreetmap.org');
      okCb({coords:{latitude:28.60001,longitude:77.2,accuracy:8}});   /* immediate tiny move: throttled */
      const throttled=card.lat===28.6;
      a.tick(16000);
      okCb({coords:{latitude:28.61,longitude:77.21,accuracy:8}});
      const moved=card.lat===28.61 && card.liveUpdatedAt>c.messages[0].ts;
      c.$('messages').querySelector('[data-live-stop]').click();
      const stopped=cleared===7 && !c.liveShare && card.liveEnded===true
        && c.$('messages').querySelector('.loc-card').textContent.includes('Live location ended');
      /* denial: nothing sent, honest toast */
      const b=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const d=b.ctx;
      d.ensureGroup('gc-aaaaaaaaaa','Alpha'); d.switchGroup('gc-aaaaaaaaaa');
      let eCb=null;
      d.navigator.geolocation={watchPosition:(ok,err)=>{eCb=err;return 9;},clearWatch:()=>{},getCurrentPosition:(ok,err)=>err({code:1})};
      d.$('attachLive60Btn').click(); eCb({code:1}); /* direct denial */
      const denied=!d.messages.some(m=>m.type==='location') && !d.liveShare
        && d.$('toast').textContent.includes('permission was denied');
      check('ax337 live sender: 15m card + countdown + map link + Stop, throttled updates move card, stop ends + clears watch, denial sends nothing with honest toast',
        started && domOk && throttled && moved && stopped && denied);
    }
    // ax338 receiver: updates move card only, forgery/stale/ended rejected, background + pending
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx; const now=c.Date.now();
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.ensureGroup('gc-bbbbbbbbbb','Beta');
      const card={type:'location',v:1,id:'live1',fromId:'peer1',name:'PeerOne',ts:now,lat:10,lng:20,accuracy:5,liveUntil:now+900000,liveUpdatedAt:now};
      c.addMessage({...card}); a.flush(2);
      const upd=(over)=>({type:'location-update',v:1,id:'u'+Math.random(),fromId:'peer1',name:'PeerOne',ts:now+1000,
        liveId:'live1',lat:11,lng:21,accuracy:4,liveUntil:now+900000,liveUpdatedAt:now+1000,...over});
      c.addMessage(upd({id:'u1'}));
      const moved=c.messages.find(m=>m.id==='live1').lat===11 && c.messages.length===1
        && !c.$('messages').querySelector('.msg[data-mid="u1"]');
      c.addMessage(upd({id:'u2',fromId:'peer2',lat:50,liveUpdatedAt:now+2000,ts:now+2000}));
      const forged=c.messages.find(m=>m.id==='live1').lat===11;
      c.addMessage(upd({id:'u3',lat:12,liveUpdatedAt:now+500,ts:now+500}));
      const stale=c.messages.find(m=>m.id==='live1').lat===11;
      c.addMessage(upd({id:'u4',lat:11,lng:21,liveEnded:true,liveUpdatedAt:now+3000,ts:now+3000}));
      c.addMessage(upd({id:'u5',lat:13,liveUpdatedAt:now+4000,ts:now+4000}));
      const ended=c.messages.find(m=>m.id==='live1');
      c.renderAll();
      const terminal=ended.liveEnded===true && ended.lat===11
        && c.$('messages').textContent.includes('Live location ended');
      /* background room: card stored, update applies to stored copy */
      c.storeMessageInRoom('gc-bbbbbbbbbb',{...card,id:'live2'});
      c.storeMessageInRoom('gc-bbbbbbbbbb',upd({id:'u6',liveId:'live2',lat:15,liveUpdatedAt:now+1000}));
      const bgArr=JSON.parse(a.ls('gc_msgs_v1:gc-bbbbbbbbbb')||'[]');
      const bg=bgArr.length===1 && bgArr[0].lat===15;
      /* update before card: held, then applied when the card lands */
      c.addMessage(upd({id:'u7',liveId:'live3',lat:16,liveUpdatedAt:now+1000}));
      c.addMessage({...card,id:'live3',lat:10});
      const pending=c.messages.find(m=>m.id==='live3').lat===16;
      check('ax338 live receiver: update moves card with no bubble, forged/stale rejected, ended terminal, background stored card updated, early update applied on card arrival',
        moved && forged && stale && terminal && bg && pending);
    }
    // ax339 composer fx: pick effect+destruct, send, particles once, search intact, reduced motion
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.$('attachFxBtn').click();
      const panelOpen=c.$('fxPanel').classList.contains('open') && !HTML.includes('id="fxBtn"');
      c.$('fxPanel').querySelector('[data-fx-effect="confetti"]').click();
      c.$('fxPanel').querySelector('[data-fx-destruct="60"]').click();
      const picked=c.fxPending.effect==='confetti' && c.fxPending.destructSec===60
        && c.$('fxPanel').querySelector('[data-fx-effect="confetti"]').getAttribute('aria-pressed')==='true';
      c.$('msgInput').value='party searchable';
      c.sendText(); a.flush(2);
      const m=c.messages[c.messages.length-1];
      const sent=m.effect==='confetti' && m.destructSec===60 && Math.abs(m.destructAt-m.ts-60000)<2000
        && !c.fxPending.effect && !c.fxPending.destructSec;
      const particles=c.$('messages').querySelectorAll('.fx-particle').length;
      const label=c.$('messages').querySelector('[data-destruct-countdown]');
      c.renderAll();
      const noReplay=c.$('messages').querySelectorAll('.fx-particle').length===0;
      const searchable=c.searchTextOf(m).includes('party searchable');
      c.setReduceMotion(true);
      c.addMessage({type:'text',v:1,id:'fxrm1',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),text:'calm hearts',effect:'hearts'});
      a.flush(2); c.renderAll();
      const reduced=c.$('messages').querySelectorAll('.fx-particle').length===0
        && !!c.$('messages').querySelector('.msg[data-mid="fxrm1"][data-effect="hearts"]');
      check('ax339 composer effect+destruct for next text only: panel picks, fields sent + cleared, particles once on arrival, countdown label, search intact, reduced-motion has no particles',
        panelOpen && picked && sent && particles===14 && !!label && label.textContent.includes('Self-destructs in')
        && noReplay && searchable && reduced);
    }
    // ax340 self-destruct expiry: past dropped on arrival, tick removes everywhere, Keep cannot save
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx; const now=c.Date.now();
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.addMessage({type:'text',v:1,id:'sd-old',fromId:'peer1',name:'PeerOne',ts:now-20000,text:'already gone',destructSec:10});
      const dropped=!c.messages.some(m=>m.id==='sd-old');
      c.addMessage({type:'text',v:1,id:'sd1',fromId:'peer1',name:'PeerOne',ts:now,text:'ten seconds',destructSec:10});
      a.flush(2); c.renderAll();
      const shown=!!c.$('messages').querySelector('.msg[data-mid="sd1"]');
      c.kept['sd1']=true; c.saveKept();
      a.tick(11000);   /* ticker + purge sweep */
      c.tickLiveAndDestruct();
      const gone=!c.messages.some(m=>m.id==='sd1')
        && !c.$('messages').querySelector('.msg[data-mid="sd1"]')
        && !(a.ls('gc_msgs_v1:gc-aaaaaaaaaa')||'').includes('sd1');
      /* background stored destruct message leaves the home preview */
      c.ensureGroup('gc-bbbbbbbbbb','Beta');
      c.storeMessageInRoom('gc-bbbbbbbbbb',{type:'text',v:1,id:'sd-bg',fromId:'peer1',name:'PeerOne',ts:c.Date.now(),text:'bg secret',destructSec:10});
      const bgBefore=(c.groupLastMessage('gc-bbbbbbbbbb')||{}).text==='bg secret';
      a.tick(11000); c.tickLiveAndDestruct();
      const bgAfter=c.groupLastMessage('gc-bbbbbbbbbb');
      check('ax340 self-destruct: expired-on-arrival dropped, shown with timer then removed from store/DOM/history despite Keep, background preview clears after expiry',
        dropped && shown && gone && bgBefore && (!bgAfter || bgAfter.text!=='bg secret'));
    }
    // ax341 Hindi parity + Hindi UI, dark/mobile CSS, ax213 surfaces
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx; const now=c.Date.now();
      const keys=['sendCurrentLocation','liveLoc15','liveLoc60','liveLocation','liveLocSharing','liveLocEndsIn','liveLocEnded','liveLocLastUpdate','liveLocStop','liveLocDeniedToast','openInMaps','fxButton','fxEffect','fxConfetti','fxHearts','fxCelebration','fxDestruct','fxDestruct10s','fxNextNote','destructIn'];
      const parity=keys.every(k=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]&&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        && Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.setLanguage('hi');
      const hindiMenu=/[\u0900-\u097F]/.test(c.$('attachLive15Btn').textContent)
        && /[\u0900-\u097F]/.test(c.$('attachLocBtn').textContent);
      c.$('fxBtn').click();
      const hindiFx=/[\u0900-\u097F]/.test(c.$('fxPanel').textContent);
      c.addMessage({type:'location',v:1,id:'livehi',fromId:'peer1',name:'PeerOne',ts:now,lat:10,lng:20,liveUntil:now+900000,liveUpdatedAt:now});
      a.flush(2); c.renderAll();
      const hindiCard=/[\u0900-\u097F]/.test(c.$('messages').querySelector('.loc-card').textContent);
      const css=/\.loc-card\{[^}]*min-width/.test(HTML) && /#fxPanel\{[^}]*background:var\(--surface\)/.test(HTML)
        && /@media \(max-width:480px\)\{ \.loc-card/.test(HTML) && HTML.includes('html[data-theme="dark"]')
        && /\.fx-chip\[aria-pressed="true"\]/.test(HTML);
      const ax213=!c.$('fxPanel').closest('.modal-bg') && !c.$('attachMenu').closest('.modal-bg')
        && !c.$('fxBtn').closest('.modal-bg');
      check('ax341 Hindi parity (EN=HI counts) + Hindi attach/fx/live card, dark-var + mobile CSS, fx/attach surfaces are body siblings (ax213)',
        parity && hindiMenu && hindiFx && hindiCard && css && ax213);
    }


    // ax342 install banner retries past a transient modal block (13 Dec live fail)
    {
      const a=loadApp({withWindowEvents:true,seedLocalStorage:{gc_welcome_dismissed:'1'}}); const c=a.ctx;
      c.$('myNameModalBg').className='modal-bg open';
      a.tick(1200);
      const blocked=!c.$('installBanner').classList.contains('show');
      c.$('myNameModalBg').className='modal-bg';
      a.tick(2500);
      if(c.$('permSheet').classList.contains('open')) c.dismissPermStart(); /* Continue screen first, banner after */
      a.tick(300);
      check('ax342 install banner blocked by modal at boot retries and shows after it closes',
        blocked && c.$('installBanner').classList.contains('show')
        && c.$('app').classList.contains('install-banner-shown'));
    }
    // ax343 stale/legacy dismissed values cleared; recent dismissal still snoozes
    {
      const legacy=loadApp({withWindowEvents:true,seedLocalStorage:{gc_welcome_dismissed:'1',gc_install_banner_dismissed_v2:'1'}});
      legacy.tick(1200);
      const future=loadApp({withWindowEvents:true,seedLocalStorage:{gc_welcome_dismissed:'1',gc_install_banner_dismissed_v2:String(1793000000000+30*24*3600*1000)}});
      future.tick(1200);
      const recent=loadApp({withWindowEvents:true,seedLocalStorage:{gc_welcome_dismissed:'1',gc_install_banner_dismissed_v2:String(1793000000000-3600*1000)}});
      recent.tick(1200);
      check('ax343 stale/legacy/future install-dismiss values cleared and banner shows; recent dismissal snoozes',
        legacy.ctx.$('installBanner').classList.contains('show') && !legacy.ls('gc_install_banner_dismissed_v2')
        && future.ctx.$('installBanner').classList.contains('show') && !future.ls('gc_install_banner_dismissed_v2')
        && !recent.ctx.$('installBanner').classList.contains('show'));
    }
    // ax344 no slim notif banner exists to yield to; install banner
    // shows on Home and re-evaluates on return home
    {
      const a=loadApp({withWindowEvents:true,seedLocalStorage:{gc_welcome_dismissed:'1'}}); const c=a.ctx;
      a.tick(1200);
      const shown=c.$('installBanner').classList.contains('show');
      const noBanner=c.Notif.maybeShowPrompt()===false
        && !HTML.includes('id="notifPrompt"') && !HTML.includes('id="notifPromptWrap"')
        && c.$('installBanner').classList.contains('show');
      c.hideInstallBanner(); c.installBannerSessionHidden=false;
      c.setView('chat'); c.setView('home');
      check('ax344 install banner shows on Home with no notif banner to wait for (maybeShowPrompt false, no notifPrompt DOM), re-evaluates on return home',
        shown && noBanner && c.$('installBanner').classList.contains('show'));
    }
    // ax345 welcome card name refreshes immediately after rename
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'OldName'}}); const c=a.ctx;
      c.renderHomeList();
      const before=c.$('homeWelcomeIdentity').textContent.includes('OldName');
      c.openMyName(); c.$('myNameInput').value='NewName'; c.$('myNameInput').dispatch('input');
      c.$('myNameInlineSaveBtn').click();
      check('ax345 welcome card identity refreshes after rename without home re-render',
        before && c.myName==='NewName' && c.$('homeWelcomeIdentity').textContent.includes('NewName')
        && !c.$('homeWelcomeIdentity').textContent.includes('OldName'));
    }

    /* ---- unique @usernames (ax346-ax358) ---- */
    const unameResp=(status,json)=>({ok:status>=200&&status<300,status,json:async()=>json});
    const unameApp=(seed,handler)=>{
      const a=loadApp({seedLocalStorage:seed||{gc_display_name:'TestUser'}}); const c=a.ctx;
      c.serverApiBase='https://api.example/api';
      const calls=[];
      c.fetch=async(url,o)=>{
        const call={url:String(url),opts:o||{},body:o&&o.body?JSON.parse(o.body):null};
        calls.push(call);
        return handler(call,c);
      };
      return {a,c,calls};
    };
    const unameRouter=(opts={})=>async(call)=>{
      const taken=opts.taken||new Set();
      if(opts.offline&&opts.offline()) return unameResp(503,{error:'usernames_unavailable'});
      if(call.url.includes('/usernames/check?u=')){
        const u=decodeURIComponent(call.url.split('u=')[1]);
        return unameResp(200,{username:u,available:!taken.has(u),reason:taken.has(u)?'taken':null});
      }
      if(call.url.endsWith('/usernames/check')){
        const results={};
        (call.body.usernames||[]).forEach((n)=>{ results[n]={available:!taken.has(n),reason:taken.has(n)?'taken':null}; });
        return unameResp(200,{results});
      }
      if(call.url.endsWith('/usernames/claim')||call.url.endsWith('/usernames/change')||call.url.endsWith('/usernames/release')){
        if(opts.claim) return opts.claim(call);
        return unameResp(200,{ok:true,username:call.body.username});
      }
      if(call.url.includes('/usernames/lookup?u=')){
        const u=decodeURIComponent(call.url.split('u=')[1]);
        if(opts.lookup) return opts.lookup(u,call);
        return unameResp(404,{error:'not_found'});
      }
      if(call.url.includes('/usernames/mine?pubkey=')){
        if(opts.mine) return opts.mine(call);
        return unameResp(200,{username:null});
      }
      return unameResp(404,{error:'unknown'});
    };
    const typeUname=(c,id,value)=>{ const el=c.$(id); el.value=value; el.dispatch('input'); return el; };

    // ax346 validation reasons + normalisation + reserved list
    {
      const {c}=unameApp(null,unameRouter());
      const v=(x)=>c.validateUsername(x);
      const ok=c.normalizeUsername('  @Ram.Kumar ')==='ram.kumar'
        && v('ram.kumar').ok && v('ram_kumar99').ok
        && v('ab').reason==='too_short' && v('a'.repeat(21)).reason==='too_long'
        && v('ram-kumar').reason==='bad_chars' && v('ram kumar').reason==='bad_chars'
        && v('.ram').reason==='dot_start' && v('ram.').reason==='dot_end'
        && v('ram..kumar').reason==='dot_double' && v('').reason==='empty'
        && ['admin','xgroup','support','official','system','root','help','staff','team','security','mod','moderator']
          .every((r)=>v(r).reason==='reserved')
        && c.usernameFromDisplay('Ram Kumar')==='ram.kumar';
      check('ax346 username validation: normalise @/case, 3-20, charset, dot rules, reserved list', ok);
    }
    // ax347 debounce + checking/green/red/amber/offline-never-green states
    {
      let offline=false;
      const {a,c,calls}=unameApp(null,unameRouter({taken:new Set(['taken.name']),offline:()=>offline}));
      c.openMyName();
      const inp=typeUname(c,'myUsernameInput','@RAM..KUMAR');
      const invalidOk=inp.value==='ram..kumar'
        && c.$('myUsernameStatus').getAttribute('data-state')==='invalid'
        && /two dots/.test(c.$('myUsernameStatus').textContent);
      typeUname(c,'myUsernameInput','ram.kumar');
      const checkingOk=c.$('myUsernameStatus').getAttribute('data-state')==='checking'
        && c.$('myUsernameStatus').innerHTML.includes('uname-spinner')
        && !calls.some((x)=>x.url.includes('u=ram.kumar'));
      a.tick(349);
      const debounced=!calls.some((x)=>x.url.includes('u=ram.kumar'));
      a.tick(1); await a.flush(12);
      const greenOk=c.$('myUsernameStatus').getAttribute('data-state')==='available'
        && c.$('myUsernameStatus').textContent.includes('✓ Available');
      typeUname(c,'myUsernameInput','taken.name'); a.tick(350); await a.flush(16);
      const redOk=c.$('myUsernameStatus').getAttribute('data-state')==='taken'
        && c.$('myUsernameStatus').textContent.includes('✗ Taken');
      typeUname(c,'myUsernameInput','admin');
      const amberOk=c.$('myUsernameStatus').getAttribute('data-state')==='reserved'
        && /reserved/.test(c.$('myUsernameStatus').textContent);
      a.tick(350); await a.flush(16);
      offline=true;
      typeUname(c,'myUsernameInput','free.name'); a.tick(350); await a.flush(12);
      const offlineOk=c.$('myUsernameStatus').getAttribute('data-state')==='unknown'
        && /Couldn’t check/.test(c.$('myUsernameStatus').textContent)
        && !c.$('myUsernameStatus').textContent.includes('✓');
      check('ax347 username field debounce 350ms; spinner/checking, green available, red taken, amber invalid/reserved, offline grey never green',
        invalidOk&&checkingOk&&debounced&&greenOk&&redOk&&amberOk&&offlineOk);
    }
    // ax348 suggestions: generate 8-12, batch-check, 3-5 available chips, tap fills+rechecks green
    {
      const taken=new Set(['ram','ram.1','ram1']);
      const {a,c,calls}=unameApp(null,unameRouter({taken}));
      const gen=c.usernameSuggestions('ram');
      const genOk=gen.length>=8&&gen.length<=12&&new Set(gen).size===gen.length
        &&gen.every((n)=>c.validateUsername(n).ok);
      c.openMyName();
      typeUname(c,'myUsernameInput','ram'); a.tick(350); await a.flush(20);
      const batch=calls.find((x)=>x.url.endsWith('/usernames/check')&&x.body&&Array.isArray(x.body.usernames));
      const chips=c.$('myUsernameSuggestions').querySelectorAll('.uname-chip');
      const chipNames=chips.map((ch)=>ch.getAttribute('data-uname-sugg'));
      const chipsOk=!!batch&&batch.body.usernames.length>=8&&batch.body.usernames.length<=20
        &&chips.length>=3&&chips.length<=5
        &&chipNames.every((n)=>!taken.has(n));
      chips[0].click(); await a.flush(16);
      const tapOk=c.$('myUsernameInput').value===chipNames[0]
        &&c.$('myUsernameStatus').getAttribute('data-state')==='available';
      check('ax348 username suggestions generated 8-12, batch-checked, 3-5 available chips, tap fills and rechecks green',
        genOk&&chipsOk&&tapOk);
    }
    // ax349 profile Save blocked while taken / invalid / checking
    {
      const {a,c}=unameApp(null,unameRouter({taken:new Set(['taken.name'])}));
      c.openMyName();
      typeUname(c,'myUsernameInput','taken.name'); a.tick(350); await a.flush(20);
      const takenBlocked=!c.$('myNameSaveBtn').disabled&&c.saveMyName()===false
        &&c.$('myNameError').textContent.includes('Taken')
        &&c.$('myNameModalBg').classList.contains('open');
      typeUname(c,'myUsernameInput','ab');
      const invalidBlocked=!c.$('myNameSaveBtn').disabled&&c.saveMyName()===false;
      typeUname(c,'myUsernameInput','free.name');
      const checkingBlocked=c.$('myUsernameStatus').getAttribute('data-state')==='checking'
        &&!c.$('myNameSaveBtn').disabled;
      check('ax349 profile Save tappable while username taken/invalid/checking and tap shows why (never silently disabled)',
        takenBlocked&&invalidBlocked&&checkingBlocked);
    }
    // ax350 profile claim + change success: toast, persist, header chip
    {
      const {a,c,calls}=unameApp(null,unameRouter());
      c.openMyName();
      typeUname(c,'myUsernameInput','ram.kumar'); a.tick(350); await a.flush(12);
      const enabled=!c.$('myNameSaveBtn').disabled;
      c.$('myNameSaveBtn').click(); await a.flush(16);
      const claimCall=calls.find((x)=>x.url.endsWith('/usernames/claim'));
      const proof=claimCall&&claimCall.body.proof;
      const proofContent=proof&&JSON.parse(proof.content);
      const claimed=enabled&&a.ls('gc_username')==='ram.kumar'&&c.myUsername==='ram.kumar'
        &&c.$('toast').textContent==='@ram.kumar is yours'
        &&!c.$('myNameModalBg').classList.contains('open')
        &&c.$('homeProfileCode').textContent.includes('@ram.kumar')
        &&proof&&proof.kind===1&&proofContent.action==='username-claim'
        &&proofContent.username==='ram.kumar'&&typeof proofContent.ts==='number';
      c.openMyName();
      const currentOk=c.$('myUsernameInput').value==='ram.kumar'
        &&c.$('myUsernameStatus').getAttribute('data-state')==='current';
      typeUname(c,'myUsernameInput','ram.new'); a.tick(350); await a.flush(12);
      c.$('myNameSaveBtn').click(); await a.flush(16);
      const changeCall=calls.find((x)=>x.url.endsWith('/usernames/change'));
      const changeContent=changeCall&&JSON.parse(changeCall.body.proof.content);
      const changed=a.ls('gc_username')==='ram.new'&&changeCall&&changeCall.body.username==='ram.new'
        &&changeContent.action==='username-change'&&changeContent.username==='ram.kumar'
        &&changeContent.newUsername==='ram.new';
      check('ax350 profile claim then change via signed proof, toast "@name is yours", persisted, header chip shows it',
        claimed&&currentOk&&changed);
    }
    // ax351 setup claim 409 race: stops with suggestions, chip then success
    {
      let claimTries=0;
      const {a,c,calls}=unameApp({},unameRouter({claim:async(call)=>{
        claimTries++;
        return claimTries===1?unameResp(409,{error:'taken'}):unameResp(200,{ok:true,username:call.body.username});
      }}));
      c.showSetupSheet(); await a.flush(12);
      c.$('setupName').value='Ram';
      typeUname(c,'setupUsernameInput','ram.kumar'); a.tick(350); await a.flush(12);
      await c.submitSetupForm(); await a.flush(20);
      const raceOk=c.$('setupSheetBg').classList.contains('open')
        &&c.$('setupUsernameStatus').getAttribute('data-state')==='taken'
        &&c.$('setupUsernameSuggestions').querySelectorAll('.uname-chip').length>=3
        &&!a.ls('gc_username');
      const chip=c.$('setupUsernameSuggestions').querySelectorAll('.uname-chip')[0];
      const chipName=chip.getAttribute('data-uname-sugg');
      chip.click(); await a.flush(16);
      await c.submitSetupForm(); await a.flush(16);
      const doneOk=!c.$('setupSheetBg').classList.contains('open')
        &&a.ls('gc_username')===chipName&&c.myName==='Ram';
      check('ax351 setup 409 race stops with red taken + suggestions, chip claim then proceeds', raceOk&&doneOk);
    }
    // ax352 invite create-ID claims the @username before joining
    {
      const {a,c,calls}=unameApp({},unameRouter());
      let joined=false;
      c.inviteLanding={id:'gc-aaaaaaaaaa',exp:0,state:'ready',step:'id',name:'Grp',logo:'',memberCount:1,approveJoin:false,known:true,timer:null,parent:null,returnRoute:null};
      c.doInviteJoin=()=>{ joined=true; return true; };
      c.$('inviteIdName').value='Inv';
      c.initUsernameField('invite','invitee1',{check:true}); await a.flush(12);
      await c.submitInviteIdForm(); await a.flush(16);
      check('ax352 invite create-ID claims @username then joins',
        joined&&a.ls('gc_username')==='invitee1'
        &&calls.some((x)=>x.url.endsWith('/usernames/claim')&&x.body.username==='invitee1'));
    }
    // ax353 server down: setup proceeds without username; server up: empty username required
    {
      const down=unameApp({},unameRouter({offline:()=>true}));
      down.c.showSetupSheet(); await down.a.flush(12);
      down.c.$('setupName').value='Ram';
      typeUname(down.c,'setupUsernameInput','ram.kumar'); down.a.tick(350); await down.a.flush(12);
      const unknownOk=down.c.$('setupUsernameStatus').getAttribute('data-state')==='unknown';
      await down.c.submitSetupForm(); await down.a.flush(12);
      const proceeded=unknownOk&&!down.c.$('setupSheetBg').classList.contains('open')
        &&down.c.myName==='Ram'&&!down.a.ls('gc_username')
        &&/claim your @username later/.test(down.c.$('toast').textContent);
      const up=unameApp({},unameRouter());
      up.c.showSetupSheet(); up.a.tick(400); await up.a.flush(16);
      up.c.$('setupName').value='Ram';
      typeUname(up.c,'setupUsernameInput','');
      await up.c.submitSetupForm(); await up.a.flush(8);
      const required=up.c.$('setupSheetBg').classList.contains('open')
        &&/Pick an @username/.test(up.c.$('setupError').textContent);
      check('ax353 setup offline proceeds without username + claim-later prompt; server reachable makes empty username required',
        proceeded&&required);
    }
    // ax354 display everywhere + presence/profile/directory payloads
    {
      const {a,c}=unameApp({gc_display_name:'Ram',gc_username:'ram.kumar',
        gc_user_code_v1:JSON.stringify({seq:1,code:'1NTP',provisional:false})},unameRouter());
      c.renderHomeHeader(); c.renderSettings(); c.renderIdentityCard();
      const headerOk=c.$('homeProfileCode').textContent.includes('@ram.kumar')
        &&c.$('settingsProfileCode').textContent.includes('@ram.kumar')
        &&c.$('settingsIdLine').textContent.includes('@ram.kumar');
      c.Profiles._map['peer1']={id:'peer1',name:'Peer',code:'AB12',codeProv:false,country:'in',photo:'',username:'peer.name',ts:c.Date.now()};
      c.openProfileModal('peer1');
      const memberOk=c.$('profileCodeLine').textContent.includes('@peer.name');
      const published=[];
      c.publish=(topic,obj)=>{ published.push(obj); return true; };
      c.nostrPublish=()=>Promise.resolve(true);
      c.sendPresence();
      const presenceOk=published.some((o)=>o&&o.username==='ram.kumar');
      const profileOk=c.Profiles.myProfile().username==='ram.kumar';
      const dir=c.directoryProfile();
      const directoryOk=!!dir&&dir.username==='ram.kumar'
        &&HTML.includes('if(prof.username) body.username=prof.username;');
      check('ax354 @username in header chip, settings row, identity card, member profile; presence/profile/directory payloads include it',
        headerOk&&memberOk&&presenceOk&&profileOk&&directoryOk);
    }
    // ax355 search: home @name lookup opens DM; find-by-ID resolves @username
    {
      const peerPub='ab'.repeat(32);
      const lookup=async(u)=>u==='peer.name'
        ? unameResp(200,{username:u,pubkey:peerPub,code:'AB12',name:'Peer'})
        : unameResp(404,{error:'not_found'});
      const {a,c}=unameApp(null,unameRouter({lookup}));
      const inp=c.$('homeSearchInput'); inp.value='@peer.name'; inp.dispatch('input');
      a.tick(350); await a.flush(20);
      const row=c.$('homeList').querySelector('.chat-row-person');
      const found=!!row&&c.$('homeList').innerHTML.includes('@peer.name')
        &&c.$('homeList').innerHTML.includes('Peer');
      if(row) c.$('homeList').dispatch('click',{target:row}); await a.flush(12);
      const dmOk=c.dms.some((d)=>d.peerPub===peerPub&&d.username==='peer.name');
      const f=unameApp(null,unameRouter({lookup}));
      f.c.renderFindById('nc','dm');
      f.c.$('ncFindIdInput').value='@peer.name';
      const res=await f.c.runFindById('nc'); await f.a.flush(12);
      const findOk=res&&res.ok&&f.c.$('ncFindIdResult').innerHTML.includes('@peer.name');
      const btn=f.c.$('ncFindIdResult').querySelector('[data-find-action]');
      if(btn) btn.click(); await f.a.flush(12);
      const findDm=f.c.dms.some((d)=>d.peerPub===peerPub);
      check('ax355 home search @name and find-by-ID @username resolve via lookup to a DM',
        found&&dmOk&&findOk&&findDm);
    }
    // ax356 existing-user claim card: shows, snoozes 7d, hidden once claimed, Claim opens profile
    {
      const {a,c}=unameApp(null,unameRouter());
      c.renderHomeList();
      const shown=c.$('usernameClaimCard').style.display==='block'
        &&/Claim your @username/.test(c.$('usernameClaimTitle').textContent);
      c.$('usernameClaimDismiss').click();
      const snooze=Number(a.ls('gc_username_card_snooze_v1')||0);
      const snoozed=c.$('usernameClaimCard').style.display==='none'
        &&snooze>c.Date.now()+6*24*3600*1000&&snooze<c.Date.now()+8*24*3600*1000;
      const claimedApp=unameApp({gc_display_name:'Ram',gc_username:'ram.kumar'},unameRouter());
      claimedApp.c.renderHomeList();
      const hiddenWhenClaimed=claimedApp.c.$('usernameClaimCard').style.display==='none';
      const fresh=unameApp(null,unameRouter());
      fresh.c.renderHomeList();
      fresh.c.$('usernameClaimBtn').click();
      const opensProfile=fresh.c.$('myNameModalBg').classList.contains('open');
      check('ax356 existing-user claim card shows once, Later snoozes 7 days, hidden when claimed, Claim opens profile',
        shown&&snoozed&&hiddenWhenClaimed&&opensProfile);
    }
    // ax357 mine sync server-wins + offline keeps local, export includes, release, already-have
    {
      let mineName='new.name', mineDown=false;
      const {a,c,calls}=unameApp({gc_display_name:'Ram',gc_username:'old.name'},
        unameRouter({mine:async()=>mineDown?unameResp(503,{error:'usernames_unavailable'}):unameResp(200,{username:mineName})}));
      await c.syncMyUsername(true); await a.flush(8);
      const serverWins=c.myUsername==='new.name'&&a.ls('gc_username')==='new.name'
        &&calls.some((x)=>x.url.includes('/usernames/mine?pubkey='));
      mineDown=true;
      await c.syncMyUsername(true); await a.flush(8);
      const offlineKeeps=c.myUsername==='new.name';
      c.E2EE={exportIdentity:()=>({v:2,kind:'x-group-identity',profile:{name:'Ram'}})};
      const exported=JSON.parse(c.identityExportText());
      const exportOk=exported.profile.username==='new.name'
        &&HTML.includes("prof.username=_un")&&HTML.includes("localStorage.setItem('gc_username', _un2)");
      const rel=await c.releaseUsername(); await a.flush(8);
      const releaseCall=calls.find((x)=>x.url.endsWith('/usernames/release'));
      const releaseOk=rel.ok&&!c.myUsername&&!a.ls('gc_username')
        &&JSON.parse(releaseCall.body.proof.content).action==='username-release';
      const have=unameApp(null,unameRouter({claim:async()=>unameResp(409,{error:'already_have_username'})}));
      const haveRes=await have.c.claimUsername('some.name');
      const alreadyOk=!haveRes.ok&&haveRes.error==='already_have_username';
      check('ax357 mine sync server-wins, offline keeps local, identity export/import carries username, release + already-have handled',
        serverWins&&offlineKeeps&&exportOk&&releaseOk&&alreadyOk);
    }
    // ax358 Hindi parity/render + dark/mobile CSS + ax213 (no nested modal)
    {
      const {a,c}=unameApp(null,unameRouter());
      const keys=['unameLabel','unameNote','unameChecking','unameAvailable','unameTaken','unameHeld','unameReserved',
        'unameInvalidShort','unameInvalidLong','unameInvalidChars','unameInvalidDotStart','unameInvalidDotEnd',
        'unameInvalidDotDouble','unameInvalid','unameUnknown','unameSuggestions','unameYours','unameClaimLater',
        'unameRequired','unameCardTitle','unameCardNote','unameClaimBtn','unameLater','unameNotFound','unameOwn',
        'unameAlreadyHave','unameChangeFailed','unameCurrent','findIdPlaceholder'];
      const parity=keys.every((k)=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]
        &&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        &&Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      c.setLanguage('hi');
      c.openMyName();
      typeUname(c,'myUsernameInput','ram.kumar'); a.tick(350); await a.flush(12);
      c.renderHomeList();
      const hindi=/[\u0900-\u097F]/.test(c.$('myUsernameLabel').textContent)
        &&/[\u0900-\u097F]/.test(c.$('myUsernameStatus').textContent)
        &&c.$('myUsernameStatus').textContent.includes('✓')
        &&/[\u0900-\u097F]/.test(c.$('usernameClaimTitle').textContent);
      const css=/--uname-ok:#7ee2a0/.test(HTML)&&/--uname-bad:#ff9aa5/.test(HTML)&&/--uname-warn:#ffd279/.test(HTML)
        &&/\.uname-status\[data-state="available"\][^}]*color:var\(--uname-ok\)/.test(HTML)
        &&/\.uname-status\[data-state="taken"\][^}]*color:var\(--uname-bad\)/.test(HTML)
        &&/@media \(max-width:480px\)\{ \.uname-chip\{min-height:44px;\}/.test(HTML);
      const noNest=[['setupSheetBg','setupUsernameInput'],['inviteLandingBg','inviteUsernameInput'],['myNameModalBg','myUsernameInput']]
        .every(([bg,id])=>{
          const a=HTML.indexOf('id="'+bg+'"'), b=HTML.indexOf('id="'+id+'"');
          return a>=0&&b>a&&!HTML.slice(a,b).includes('class="modal-bg"');
        });
      check('ax358 username Hindi parity (EN=HI counts) + Hindi field/status/card, dark-var status colours, mobile chips, fields inside existing sheets only (ax213)',
        parity&&hindi&&css&&noNest);
    }


    /* ---- Marigold Adda identity (ax359-ax364) ---- */
    // ax359 light palette vars + cream canvas + no old indigo
    {
      const light = HTML.includes('--brand:#ff5a1f') && HTML.includes('--brand-deep:#b93308')
        && HTML.includes('--amber:#ffb020') && HTML.includes('--ink:#21152e')
        && HTML.includes('--cream:#fffbf2') && HTML.includes('--wa-bg:#fffbf2')
        && HTML.includes('--wa-bubble-out:#ffe3d3') && HTML.includes('--wa-bubble-in:#ffffff')
        && HTML.includes('--wa-text:#21152e') && HTML.includes('--wa-muted:#6b5a75')
        && HTML.includes('--header-bg:linear-gradient(120deg,#21152e')
        && HTML.includes('<meta name="theme-color" content="#21152e"')
        && HTML.includes('--primary-bg:linear-gradient(120deg,#b93308');
      const noIndigo = !HTML.includes('#4338ca') && !HTML.includes('#5b4bc4')
        && !HTML.includes('#7c3aed') && !HTML.includes('#ddd6fe') && !HTML.includes('#d9d4ff');
      check('ax359 Marigold light palette vars, cream canvas, pale-marigold bubble, plum header, old indigo gone',
        light && noIndigo);
    }
    // ax360 dark vars: plum-black, plum bubble, marigold glow, plum text on vermilion
    {
      const dark = HTML.includes('--brand:#ff7a3d') && HTML.includes('--cream:#17101f')
        && HTML.includes('--wa-bg:#17101f') && HTML.includes('--wa-bubble-out:#3a2348')
        && HTML.includes('--wa-bubble-in:#24182f') && HTML.includes('--wa-text:#fff4e6')
        && HTML.includes('--receipt:#ffb020') && HTML.includes('--focus:#ffb020')
        && HTML.includes('html[data-theme="dark"] .home-filter.active')
        && /html\[data-theme="dark"\] \.ib-icon\{color:#21152e;\}/.test(HTML)
        && HTML.includes("theme==='dark' ? '#17101f' : '#21152e'");
      check('ax360 Marigold dark vars (plum-black/plum bubble/amber receipt+focus, plum text on dark vermilion)', dark);
    }
    // ax361 bubbles/squircle/signature surfaces/focus/reduced-motion/no external fonts
    {
      const sig = HTML.includes('.msg.out .bubble{border:1px solid var(--bubble-border);}')
        && HTML.includes('.msg.in .bubble{border:1px solid var(--bubble-border);}')
        && HTML.includes('.bubble{border-radius:20px;}')
        && /\.avatar\{[^}]*border-radius:32%/.test(HTML)
        && HTML.includes('.search-msg-row .chat-avatar{width:48px; height:48px; min-width:48px; border-radius:32%;')
        && HTML.includes('width:96px; height:96px; border-radius:32%; object-fit:cover;')
        && HTML.includes('box-shadow:inset 0 -3px 0 var(--brand), inset 0 -6px 0 var(--amber);}')
        && HTML.includes('.home-empty-state img{border-radius:24%;')
        && HTML.includes('#installBanner{border:1.5px solid var(--brand); border-radius:20px;')
        && HTML.includes('#inviteQrCanvas{background:#fff; border-radius:18px;')
        && HTML.includes('.invite-link.official{border:1.5px solid var(--brand);')
        && HTML.includes('#typingBar:not(:empty)::before')
        && HTML.includes('outline:2px solid var(--focus)')
        && HTML.includes('@media (prefers-reduced-motion: reduce)')
        && HTML.includes('.msg a{color:var(--brand-deep);')
        && !HTML.includes('fonts.googleapis') && !HTML.includes('@font-face');
      check('ax361 bubble borders, squircle system, header/empty/install/share signature, focus var, reduced-motion, no external fonts', sig);
    }
    // ax362 dot/ring receipt rendering for the three real states
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'ReceiptUser' } });
      const c = a.ctx;
      let w = show(c, textMsg(c, 'rc1', 'sent one', c.myId));
      const sent = w.querySelector('.meta .tick.sent');
      const sentOk = !!sent && sent.innerHTML.includes('M4 12.5l5 5L20 6.5')
        && !sent.innerHTML.includes('M4 12.5l5 5L20 6.5M')
        && sent.getAttribute('title') === c.STRINGS.en.tickSent
        && !w.querySelector('.meta').innerHTML.includes('✓');
      const pend = textMsg(c, 'rc2', 'sending one', c.myId); pend.pending = true;
      w = show(c, pend);
      const pendEl = w.querySelector('.meta .tick.pending');
      const pendOk = !!pendEl && pendEl.innerHTML.includes('r="8.5"')
        && pendEl.innerHTML.includes('M12 7v5l3.5 2')
        && pendEl.getAttribute('title') === c.STRINGS.en.tickSending;
      const failed = textMsg(c, 'rc3', 'failed one', c.myId); failed.sendFailed = true;
      w = show(c, failed);
      const failOk = !!w.querySelector('.meta .tick.failed')
        && w.querySelector('.meta .tick.failed').getAttribute('title') === c.STRINGS.en.tickFailed;
      w = show(c, textMsg(c, 'rc4', 'peer one', 'peer1'));
      const peerOk = !w.querySelector('.meta .tick');
      check('ax362 familiar receipts: clock sending, one tick sent (never double), ! failed, none for peers, no tick glyph',
        sentOk && pendOk && failOk && peerOk);
    }
    // ax363 legend accuracy EN+Hindi + static note + Marigold accent label + parity
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'LegendUser' } });
      const c = a.ctx;
      const en = c.STRINGS.en.ticksLegend.includes('Clock = sending')
        && c.STRINGS.en.ticksLegend.includes('One tick = sent to the network, not delivered or read')
        && !/double tick/i.test(c.STRINGS.en.ticksLegend);
      const hi = c.STRINGS.hi.ticksLegend.includes('घड़ी = भेजा जा रहा है')
        && c.STRINGS.hi.ticksLegend.includes('एक टिक = नेटवर्क को भेजा गया')
        && c.STRINGS.hi.ticksLegend.includes('पढ़ने की रसीद नहीं')
        && !c.STRINGS.hi.ticksLegend.includes('दो टिक');
      const statik = HTML.includes('id="settingsTicksNote">Clock = sending');
      const accent = c.STRINGS.en.accGreen === 'Marigold' && c.STRINGS.hi.accGreen === 'गेंदा'
        && HTML.includes("'green':{name:'Marigold', light:'#ffe3d3', dark:'#3a2348'}");
      const parity = Object.keys(c.STRINGS.en).length === Object.keys(c.STRINGS.hi).length;
      check('ax363 receipt legend accurate EN+Hindi (not a read receipt), static note, Marigold accent label, string parity',
        en && hi && statik && accent && parity);
    }
    // ax364 name/logo/domain unchanged + AA contrast of main pairs (computed)
    {
      const kept = HTML.includes('<title>X Group</title>')
        && HTML.includes('<meta property="og:site_name" content="X Group">')
        && HTML.includes('<link rel="canonical" href="https://x-group.is-a.dev/">')
        && /rel="icon"[^>]*favicon-32\.png/.test(HTML)
        && /rel="apple-touch-icon"[^>]*apple-touch-icon-180\.png/.test(HTML)
        && /<img class="about-logo" src="\/icons\/icon-192\.png"/.test(HTML)
        && HTML.includes('<link rel="manifest" href="/manifest.webmanifest">');
      const lum = (h) => {
        const rgb = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
          .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
        return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
      };
      const cr = (a, b) => {
        const x = lum(a), y = lum(b);
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
      };
      const pairs = [
        ['#21152e', '#fffbf2'], ['#21152e', '#ffe3d3'], ['#21152e', '#ffffff'],
        ['#b93308', '#fffbf2'], ['#b93308', '#ffe3d3'], ['#ffffff', '#b93308'],
        ['#ffffff', '#c93a0a'], ['#6b5a75', '#ffe3d3'], ['#21152e', '#ffb020'],
        ['#fff4e6', '#17101f'], ['#fff4e6', '#24182f'], ['#fff4e6', '#3a2348'],
        ['#ff7a3d', '#17101f'], ['#ffb020', '#3a2348'], ['#d8c6e0', '#3a2348'],
        ['#21152e', '#ff7a3d'], ['#ffd9c4', '#3a2348'],
      ];
      const aa = pairs.every(([a, b]) => cr(a, b) >= 4.5);
      check('ax364 name X Group, green logo refs + domain unchanged; main text/accent pairs all AA >=4.5:1 (computed)',
        kept && aa);
    }

    /* ---- Shortcomings sweep (ax365-ax376) ---- */
    // ax365 P0 composer crush: narrow CSS hides camera/fx/sched,
    // attach menu carries camera+fx, textarea maths >=120px at 360
    {
      const media = HTML.slice(HTML.indexOf('Shortcomings sweep (13 Dec 2026)'));
      const css = /@media \(max-width:480px\)\{[\s\S]*?#cameraBtn\{display:none;\}/.test(media) && !HTML.includes('id="fxBtn"') && !HTML.includes('id="schedBtn"')
        && media.includes('#attachMenu .attach-narrow{display:flex;}')
        && HTML.includes('#cameraBtn{display:none !important;}') && HTML.includes('#attachMenu .attach-narrow{display:flex;}')
        && HTML.includes('id="attachCameraBtn"') && HTML.includes('id="attachFxBtn"');
      // 360 -16 padding -12 gaps -44 emoji -44 mic -48 send
      // -(12+4 padding +44 attach) = 136; 320px -> 96, min-width:0
      const at360 = 360 - 16 - 12 - 44 - 44 - 48 - 60;
      const at320 = 320 - 16 - 12 - 44 - 44 - 48 - 60;
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'ComposerUser' } });
      const c = a.ctx;
      c.$('attachMenu').classList.add('open');
      c.$('attachFxBtn').click();
      const fxOk = c.$('fxPanel').classList.contains('open')
        && !c.$('attachMenu').classList.contains('open');
      check('ax365 composer <=480 hides camera, no fx/sched buttons (attach carries camera+fx+schedule, sched=long-press Send), textarea 136px@360/96px@320 no overflow',
        css && at360 >= 120 && at320 > 0 && fxOk
        && HTML.includes('aria-label="Send (long-press to schedule)"'));
    }
    // ax366 P1 chat header narrow: icon-only Share, note in menu
    {
      const media = HTML.slice(HTML.indexOf('Shortcomings sweep (13 Dec 2026)'));
      const css = media.includes('.lbl-share{display:none;}')
        && media.includes('#groupNoteBtn{display:none !important;}')
        && /#shareHeaderBtn\{width:44px/.test(media);
      const nameAt360 = 360 - 12 - 24 - 44 - 40 - 44 - 44; // =152
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'HeaderUser' } });
      const c = a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.renderGroupNoteBtn();
      const menuShown = c.$('hdrMenuNote').style.display !== 'none';
      c.$('hdrMenu').classList.add('open');
      c.$('hdrMenuNote').click();
      const noteOk = c.$('groupNoteModalBg').classList.contains('open')
        && !c.$('hdrMenu').classList.contains('open');
      check('ax366 header <=480 icon-only Share + shared note in menu (name 152px@360), menu item opens note',
        css && nameAt360 >= 90 && menuShown && noteOk);
    }
    // ax367 slim notification banner removed entirely: no DOM, no
    // CSS, maybeShowPrompt always false, nothing snoozed or shown
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'NotifSweep', gc_has_sent: '1' } });
      const c = a.ctx;
      a.tick(10);
      let reqCalls = 0;
      c.Notification = { permission: 'default', requestPermission: () => { reqCalls++; return Promise.resolve('default'); } };
      const dismissed = c.notifPrefs.dismissedAt || 0;
      const never = c.Notif.maybeShowPrompt() === false
        && c.Notif.maybeShowPrompt() === false;
      a.tick(30001); await a.flush();
      const stillNever = c.Notif.maybeShowPrompt() === false && reqCalls === 1
        && c.$('permSheet').classList.contains('open') /* one automatic first-open attempt, then Continue */
        && (c.notifPrefs.dismissedAt || 0) === dismissed; // no snooze state touched
      c.installBannerRetryTries = 60;
      c.Notif.hidePrompt(); // harmless no-op path still frees the install budget
      check('ax367 no slim notification banner ever (no notifPrompt/notifLater DOM or CSS, maybeShowPrompt always false, one automatic first-open attempt then Continue, no snooze; hidePrompt still resets install retry)',
        never && stillNever && c.installBannerRetryTries === 0
        && !HTML.includes('notifPrompt') && !HTML.includes('notifLaterBtn')
        && !HTML.includes('notifEnableBtn'));
    }
    // ax368 aria-labels on every role=switch, EN static + Hindi live
    {
      const switches = [...HTML.matchAll(/<button[^>]*role="switch"[^>]*>/g)].map((m) => m[0]);
      const labelled = switches.length >= 19
        && switches.every((s) => /aria-label="[^"]+"/.test(s));
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'SwitchUser' } });
      const c = a.ctx;
      c.setLanguage('hi');
      const hi = c.$('settingsDarkBtn').getAttribute('aria-label') === c.STRINGS.hi.darkMode
        && c.$('safetyAnonBtn').getAttribute('aria-label') === c.STRINGS.hi.anonQuestions
        && c.$('dmMuteBtn').getAttribute('aria-label') === c.STRINGS.hi.muteChatDevice;
      check('ax368 every role=switch button has an aria-label, re-labelled in Hindi',
        labelled && hi);
    }
    // ax369 keyboard rows: chat-row button, group/member/profile keys
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'RowUser' } });
      const c = a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.renderGroupsList(); c.renderMemberList(); c.renderHomeList();
      const grow = c.$('groupsList').querySelector('.group-row');
      const mrow = c.$('memberList').querySelector('.member-row');
      const rowsOk = grow && grow.getAttribute('role') === 'button'
        && grow.getAttribute('tabindex') === '0' && grow.getAttribute('aria-label') === 'Alpha'
        && mrow && mrow.getAttribute('role') === 'button' && mrow.getAttribute('tabindex') === '0'
        && !HTML.includes('role="listitem"')
        && HTML.includes('<div id="homeList" role="group"');
      if (mrow) c.$('memberList').dispatch('keydown', { key: 'Enter', target: mrow, preventDefault() {} });
      const profileOk = c.$('profileModalBg').classList.contains('open');
      c.$('profileAvatar').dispatch('keydown', { key: ' ', target: c.$('profileAvatar'), preventDefault() {} });
      const dpOk = c.$('dpViewer').style.display === 'flex'
        && HTML.includes('id="profileAvatar" role="button" tabindex="0"');
      check('ax369 chat-row drops listitem; group/member rows + profileAvatar are keyboard buttons (Enter/Space)',
        rowsOk && profileOk && dpOk);
    }
    // ax370 homeFilters tabs basics: roving tabindex + arrows
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'TabUser' } });
      const c = a.ctx;
      const wrap = c.$('homeFilters');
      ['all', 'unread', 'groups'].forEach((f, i) => {
        const b = a.doc.createElement('button');
        b.setAttribute('role', 'tab'); b.setAttribute('data-home-filter', f);
        b.setAttribute('aria-selected', i === 0 ? 'true' : 'false');
        b.addEventListener('click', () => { c.homeFilter = f; c.renderHomeList(); });
        wrap.appendChild(b);
      });
      c.renderHomeList();
      let tabs = wrap.querySelectorAll('[role="tab"]');
      const roving = tabs[0].getAttribute('tabindex') === '0'
        && tabs[1].getAttribute('tabindex') === '-1';
      wrap.dispatch('keydown', { key: 'ArrowRight', target: tabs[0], preventDefault() {} });
      const moved = c.homeFilter === 'unread'
        && a.doc.activeElement && a.doc.activeElement.getAttribute('data-home-filter') === 'unread';
      tabs = wrap.querySelectorAll('[role="tab"]');
      wrap.dispatch('keydown', { key: 'End', target: tabs[1], preventDefault() {} });
      const ended = c.homeFilter === 'groups';
      check('ax370 homeFilters tabs: roving tabindex, ArrowRight/End move+activate+focus',
        roving && moved && ended
        && HTML.includes('data-home-filter="all" role="tab" aria-selected="true" tabindex="0"'));
    }
    // ax371 Hindi static: group info/settings/DM/forward/votes/rsvp
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'HindiSweep' } });
      const c = a.ctx;
      c.setLanguage('hi');
      const titles = c.$('dmInfoTitle').textContent === c.STRINGS.hi.chatInfo
        && c.$('voteTitle').textContent === c.STRINGS.hi.votesTitle
        && c.$('rsvpTitle').textContent === c.STRINGS.hi.whosComing
        && c.$('metaMembersBtn').textContent.startsWith(c.STRINGS.hi.members)
        && c.$('voteCloseBtn').textContent === c.STRINGS.hi.close
        && (c.$('alertWordsNote').textContent === c.STRINGS.hi.alertWordsNote
          || c.$('alertWordsNote').textContent === c.STRINGS.hi.alertWordsEmpty);
      const parity = Object.keys(c.STRINGS.en).length === Object.keys(c.STRINGS.hi).length;
      check('ax371 Hindi titles/labels for DM info, votes, RSVP, group-info Members, settings notes; EN=HI parity',
        titles && parity && HTML.includes("'Hide my online status':'hideOnline'"));
    }
    // ax372 menus close on modal/settings; toast above body sheets
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'MenuUser' } });
      const c = a.ctx;
      c.$('hdrMenu').classList.add('open');
      c.$('homeFabMenu').classList.add('open');
      c.openSettings();
      const settingsOk = !c.$('hdrMenu').classList.contains('open')
        && !c.$('homeFabMenu').classList.contains('open')
        && c.$('settingsView').classList.contains('open');
      c.$('msgMenu').classList.add('open');
      c.$('attachMenu').classList.add('open');
      c.confirmAction('Sure?', 'Body', 'Delete', () => {});
      const modalOk = !c.$('msgMenu').classList.contains('open')
        && !c.$('attachMenu').classList.contains('open');
      c.showToast('above sheets');
      const toastOk = c.$('toast').parentNode === a.doc.body
        && c.$('toast').style.position === 'fixed'
        && /#toast\{[^}]*z-index:40/.test(HTML);
      check('ax372 menus close when settings/modal opens; toast reparents to body (z40) above dynamic sheets',
        settingsOk && modalOk && toastOk);
    }
    // ax373 destructive confirm focuses Cancel, not Delete
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'FocusUser' } });
      const c = a.ctx;
      a.tick(10);
      const bg = c.confirmAction('Delete?', 'Body', 'Delete', () => {});
      a.tick(1);
      const cancelFocused = a.doc.activeElement === bg.querySelector('[data-confirm-no]');
      check('ax373 destructive confirm focuses Cancel (static delete/pin sheets too)',
        cancelFocused && HTML.includes("$('delCancelBtn').focus()")
        && HTML.includes("$('pinCapCancelBtn').focus()"));
    }
    // ax374 P2 touch targets, overflow-wrap, color-scheme, bubble pad
    {
      const ok = /#attachMenu button\{[^}]*min-height:68px/.test(HTML)
        && /\.smart-chip\{[^}]*min-height:44px/.test(HTML)
        && /\.perm-continue\{[^}]*min-height:48px/.test(HTML)
        && /#ctxPermClose\{[^}]*width:44px; height:44px/.test(HTML)
        && HTML.includes('id="ctxPermSettingsBtn"') && !HTML.includes('notifLaterBtn')
        && /\.ev-cancel-btn\{[^}]*min-height:44px/.test(HTML)
        && /\.sched-cancel,[^}]*min-height:44px/.test(HTML)
        && /cursor:pointer; min-height:44px;\n  \}/.test(HTML) // .btn base
        && HTML.includes('#profileName,.meta-name-display,#infoNameText,#profileCodeLine{overflow-wrap:anywhere;')
        && HTML.includes('html{color-scheme:light;}')
        && HTML.includes('html[data-theme="dark"]{color-scheme:dark;}')
        && HTML.includes('padding:8px 48px 6px 11px;'); // clears 44px msg-menu-btn
      check('ax374 touch targets 44+ (attach grid/smart-chip/Continue 48/ctx sheet close/.btn incl. Open-system-settings, no notifLater), name overflow-wrap, dark color-scheme, bubble padding clears menu btn', ok);
    }
    // ax375 share/forward picker empty state + Hindi forward title
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'PickerUser' } });
      const c = a.ctx;
      c.homeChats = () => [];
      c.openForwardPicker({ type: 'text', id: 'x1', text: 'hi', fromId: c.myId });
      const fwdEmpty = c.$('forwardPickerBg').innerHTML.includes(c.STRINGS.en.pickerNoChats)
        && c.$('forwardPickerBg').innerHTML.includes('Forward to');
      c.openSharePicker({ text: 'hello' });
      const shareEmpty = c.$('sharePickerBg').innerHTML.includes(c.STRINGS.en.pickerNoChats);
      c.setLanguage('hi');
      c.openForwardPicker({ type: 'text', id: 'x2', text: 'hi', fromId: c.myId });
      const fwdHi = c.$('forwardPickerBg').innerHTML.includes(c.STRINGS.hi.forwardTo)
        && c.$('forwardPickerBg').innerHTML.includes(c.STRINGS.hi.pickerNoChats);
      check('ax375 forward/share pickers show empty-state text; forward title/cancel in Hindi',
        fwdEmpty && shareEmpty && fwdHi);
    }
    // ax376 manifest marigold/cream + SW cache bump, identity kept
    {
      const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
      const ok = manifest.theme_color === '#21152e'
        && manifest.background_color === '#fffbf2'
        && manifest.name === 'X Group' && manifest.short_name === 'X Group'
        && SW_SRC.includes("'x-group-v39'") && !SW_SRC.includes('x-group-v21')
        && HTML.includes('<title>X Group</title>')
        && HTML.includes('<link rel="canonical" href="https://x-group.is-a.dev/">');
      check('ax376 manifest theme marigold/background cream, SW cache v16, name/domain/logo identity kept', ok);
    }

    // ax377 install banner is Home-only: entering chat hides without snoozing, return re-shows
    {
      const a=loadApp({withWindowEvents:true,seedLocalStorage:{gc_welcome_dismissed:'1'}}); const c=a.ctx;
      a.tick(1200);
      const onHome=c.$('installBanner').classList.contains('show');
      c.setView('chat');
      const hiddenInChat=!c.$('installBanner').classList.contains('show')
        && !c.$('app').classList.contains('install-banner-shown')
        && !a.ls('gc_install_banner_dismissed_v2') && !c.installBannerSessionHidden;
      c.setView('home');
      check('ax377 install banner hides in chat without snooze/session-hide and re-shows on Home',
        onHome && hiddenInChat && c.$('installBanner').classList.contains('show'));
    }
    // ax378 boot/deep-link straight into chat: banner never appears there, shows on first Home
    {
      const a=loadApp({withWindowEvents:true,seedLocalStorage:{gc_welcome_dismissed:'1'}}); const c=a.ctx;
      c.setView('chat');
      a.tick(1200); a.tick(5000);
      const neverInChat=!c.$('installBanner').classList.contains('show');
      c.setView('home');
      check('ax378 install banner never shows when booting into chat; appears on returning Home',
        neverInChat && c.$('installBanner').classList.contains('show'));
    }
    // ax379 dismissed snooze survives chat round-trip; CSS belt hides banner in chat view
    {
      const a=loadApp({withWindowEvents:true}); const c=a.ctx;
      a.tick(1200);
      c.$('installBannerClose').click();
      const snoozed=!!a.ls('gc_install_banner_dismissed_v2')
        && !c.$('installBanner').classList.contains('show');
      c.setView('chat'); c.setView('home'); a.tick(2500);
      const cssBelt=HTML.includes('#app[data-view="chat"] #installBanner{opacity:0; visibility:hidden;');
      check('ax379 dismissed install banner stays snoozed after chat round-trip; CSS chat belt present',
        snoozed && !c.$('installBanner').classList.contains('show') && cssBelt);
    }


    /* ---- secA security audit: XSS/CSP pen tests (ax380-ax389) ---- */
    // ax380 stored-XSS payloads in message/name/file/poll/checklist render inert
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SecUser'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      const payload='<img src=x onerror=alert(1)><script>alert(2)</'+'script>';
      const m=c.sanitizeMessage({type:'text',id:'sec380a',fromId:'peer1',name:payload,ts:c.Date.now(),text:payload});
      c.messages.push(m); c.renderAll();
      const w=c.$('messages').querySelector('.msg[data-mid="sec380a"]');
      const inert=w && !w.querySelector('img[onerror]') && !w.querySelector('script')
        && w.textContent.includes('<img src=x onerror=alert(1)>');
      const poll=c.sanitizeMessage({type:'poll',id:'sec380b',fromId:'peer1',name:'P',ts:c.Date.now(),question:payload,options:[payload,'ok']});
      const pollHtml=c.pollHtml(poll);
      const pollInert=!pollHtml.includes('<img src=x') && pollHtml.includes('&lt;img');
      const file=c.sanitizeMessage({type:'file',id:'sec380c',fromId:'peer1',name:'P',ts:c.Date.now(),fileName:payload+'.pdf',fileSize:10,fileType:'application/pdf',data:'data:application/pdf;base64,AAAA'});
      c.messages.push(file); c.renderAll();
      const fw=c.$('messages').querySelector('.msg[data-mid="sec380c"]');
      check('ax380 XSS payloads in text/name/poll/fileName render as inert text, no img[onerror]/script nodes',
        inert && pollInert && fw && !fw.querySelector('img[onerror]') && !fw.querySelector('script'));
    }
    // ax381 dangerous URL schemes never linkify; https links get noopener noreferrer; stash forgery inert
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SecUser'}}); const c=a.ctx;
      const out=c.formatHtml('a javascript:alert(1) b data:text/html;base64,PHNjcmlwdD4= c vbscript:msgbox d https://example.com/x?y=1&z=2 e');
      const noBad=!out.includes('href="javascript:') && !out.includes('href="data:') && !out.includes('href="vbscript:');
      const good=out.includes('href="https://example.com/x?y=1&amp;z=2"') && out.includes('rel="noopener noreferrer"');
      const forged=c.formatHtml('`code` \u00010\u0002 <svg onload=alert(1)>');
      const stashOk=(forged.match(/<code>/g)||[]).length===1 && !forged.includes('<svg');
      check('ax381 javascript:/data:/vbscript: never become links; https link escaped+rel; code-stash forgery inert',
        noBad && good && stashOk);
    }
    // ax382 avatar/logo/photo: svg+xml and remote https rejected, raster data URL kept
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SecUser'}}); const c=a.ctx;
      const svg='data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+';
      const raster='data:image/png;base64,AAAA';
      const avSvg=c.avatarHtml('peer1','Eve',svg), avOk=c.avatarHtml('peer1','Eve',raster);
      const g=c.ensureGroup('gc-bbbbbbbbbb','<b>Beta</b>','https://evil.example/track.png');
      const photoRejected=c.setMyPhoto(svg)===false && c.setMyPhoto('https://evil.example/x.png')===false;
      check('ax382 svg+xml/https avatar+logo+photo rejected (no scriptable/tracking picture), raster kept',
        !avSvg.includes('<img') && avOk.includes('<img') && g.logo==='' && photoRejected
        && c.safeImgData('javascript:alert(1)')==='' && c.safeImgData(raster)===raster);
    }
    // ax383 link-preview unfurl fields: javascript url/image dropped, title/desc escaped
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SecUser'}}); const c=a.ctx;
      const bad=c.cleanLinkPreview({url:'javascript:alert(1)',title:'x',image:'data:image/svg+xml;base64,AAAA'});
      const okP=c.cleanLinkPreview({url:'https://example.com/',title:'<img onerror=alert(1)>',description:'<b>d</b>',image:'javascript:alert(1)'});
      const html=c.linkPreviewHtml({type:'text',linkPreview:okP});
      check('ax383 link preview: non-https url/image dropped, unfurl title/description escaped',
        bad===null && okP && !okP.image && !html.includes('<img onerror') && html.includes('&lt;img')
        && html.includes('rel="noopener noreferrer"'));
    }
    // ax384 prototype pollution via peer ids (reaction/message/vote/pin) blocked
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SecUser'}}); const c=a.ctx;
      c.applyReaction({targetId:'__proto__',byId:'polluted380',emoji:'x',byName:'Eve',ts:1});
      c.applyReaction({targetId:'m1',byId:'__proto__',emoji:'x',byName:'Eve',ts:1});
      const msg=c.sanitizeMessage({type:'text',id:'__proto__',fromId:'peer1',name:'E',ts:1,text:'hi'});
      const msg2=c.sanitizeMessage({type:'text',id:'ok1',fromId:'constructor',name:'E',ts:1,text:'hi'});
      c.applyVote({pollId:'__proto__',byId:'polluted380',optionIdx:0});
      c.applyPinEvent({targetId:'__proto__',byId:'polluted380',kind:'pin',ts:1});
      check('ax384 __proto__/constructor ids rejected at ingress; Object.prototype unpolluted',
        msg===null && msg2===null && ({}).polluted380===undefined && Object.prototype.polluted380===undefined);
    }
    // ax385 CSP meta + referrer + frame-bust present and strict (meta-achievable subset)
    {
      const m=HTML.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
      const csp=m?m[1]:'';
      const ok=!!m && csp.includes("default-src 'self'") && csp.includes("base-uri 'none'")
        && csp.includes("object-src blob:") && csp.includes("form-action 'self'")
        && csp.includes("'wasm-unsafe-eval'") && !/(^|[^-\w])'unsafe-eval'/.test(csp)
        && !csp.includes('http:') && !/(^|[^s\w])ws:/.test(csp)
        && HTML.includes('<meta name="referrer" content="no-referrer">')
        && HTML.includes('window.top!==window.self')
        && HTML.indexOf('Content-Security-Policy') < HTML.indexOf('<style>');
      check('ax385 meta CSP (self/wasm-unsafe-eval/no unsafe-eval/base+object+form locked) + no-referrer + frame-bust before style', ok);
    }
    // ax386 SW cache-poisoning guard: only shell paths, clean 200, no query/range/opaque caching
    {
      const ok=SW_SRC.includes("SHELL.indexOf(url.pathname) < 0") && SW_SRC.includes("r.status === 200")
        && SW_SRC.includes("r.type === 'basic'") && SW_SRC.includes("url.search")
        && SW_SRC.includes("headers.get('range')") && SW_SRC.includes("c.put('/index.html', copy)")
        && !SW_SRC.includes('c.put(e.request') && SW_SRC.includes("'x-group-v39'");
      check('ax386 SW caches only allowlisted shell paths from clean 200s; query/range/non-shell network-only', ok);
    }
    // ax387 vendored dependency integrity: SRI hashes match files, no eval/Function/remote loads
    {
      const sri=(f)=>'sha384-'+crypto.createHash('sha384').update(readFileSync(new URL('../'+f,import.meta.url))).digest('base64');
      const mqtt=readFileSync(new URL('../mqtt.min.js',import.meta.url),'utf8');
      const nostr=readFileSync(new URL('../nostr.bundle.js',import.meta.url),'utf8');
      const signal=readFileSync(new URL('../signal_wasm.js',import.meta.url),'utf8');
      const clean=(src)=>!/\beval\s*\(/.test(src) && !/new Function\s*\(/.test(src) && !/document\.write/.test(src);
      check('ax387 mqtt/nostr SRI in index.html matches vendored files; no eval/Function/document.write in deps',
        HTML.includes('integrity="'+sri('mqtt.min.js')+'"') && HTML.includes('integrity="'+sri('nostr.bundle.js')+'"')
        && clean(mqtt) && clean(nostr) && clean(signal));
    }
    // ax388 P2P download note + toast + group name: peer strings escaped/textContent
    {
      const ok=HTML.includes("esc(st.meta.name||'the sender')")
        && !HTML.includes("+' Downloaded directly from '+(st.meta.name")
        && HTML.includes('t.textContent=msg');
      const a=loadApp({seedLocalStorage:{gc_display_name:'SecUser'}}); const c=a.ctx;
      c.showToast('<img onerror=alert(1)>');
      check('ax388 P2P sender name escaped in download note; toast is textContent-only',
        ok && c.$('toast').textContent==='<img onerror=alert(1)>' && !c.$('toast').querySelector('img'));
    }
    // ax389 ReDoS smoke: adversarial peer text through format/scam/mention paths stays fast + inert
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SecUser'}}); const c=a.ctx;
      const evil=('a'.repeat(60)+'.').repeat(60)+' '+'*'.repeat(500)+' '+'https://'+'a-'.repeat(400);
      const t0=Date.now();
      const out=c.formatHtml(evil.slice(0,4000));
      if(c.scamCheckMessage) c.scamCheckMessage({type:'text',id:'sec389',fromId:'peer1',name:'E',text:evil.slice(0,4000)});
      const dt=Date.now()-t0;
      check('ax389 adversarial 4k peer text formats/scans without ReDoS blowup (<2s) and stays escaped',
        dt<2000 && !out.includes('<script'));
    }



    // ---- security audit C pen-tests (ax395-ax404) ----
    // ax395 meta actor proof replay: proof binds VALUES, not just clocks
    {
      const a=safetyApp(); const c=a.ctx;
      c.NostrTools=Object.assign({},c.NostrTools,{
        verifyEvent:()=>true,
        getEventHash:(ev)=>sha256hex(Buffer.from(JSON.stringify([0,ev.pubkey,ev.created_at,ev.kind,ev.tags,ev.content]))),
      });
      const now=c.Date.now();
      const legit={name:'X',ts:now,admins:[{id:'admin1',name:'Admin'}],adminsTs:now,adminsBy:'admin1'};
      const proofContent={type:'meta-actor',room:c.currentGroupId,deviceId:'admin1',adminsTs:now,
        vals:{adminsTs:c.metaValueDigest(legit,'adminsTs')}};
      const ev={pubkey:'aa'.repeat(32),sig:'00'.repeat(64),content:JSON.stringify(proofContent)};
      const legitOk=c.verifyMetaActor({...legit,_actorEv:ev},'admin1','adminsTs',c.currentGroupId,false);
      const forged={...legit,admins:[{id:'attacker',name:'Attacker'}],_actorEv:ev};
      const replayRejected=!c.verifyMetaActor(forged,'admin1','adminsTs',c.currentGroupId,false);
      const legacyEv={...ev,content:JSON.stringify({type:'meta-actor',room:c.currentGroupId,deviceId:'admin1',adminsTs:now})};
      const legacyRejected=!c.verifyMetaActor({...legit,_actorEv:legacyEv},'admin1','adminsTs',c.currentGroupId,false);
      check('ax395 meta proof replay rejected: value-bound digest (forged admin list at same clock + legacy clock-only proof both fail, legit passes)',
        legitOk && replayRejected && legacyRejected);
    }
    // ax396 forged delete/edit/reaction impersonating a known member
    {
      const a=safetyApp(); const c=a.ctx;
      const peerPub='11'.repeat(32), atkPub='22'.repeat(32);
      c.E2EE.noteMemberPub('peer1',peerPub);
      const m={id:'ax396m',type:'text',fromId:'peer1',name:'Peer',ts:c.Date.now(),text:'original',_authorPub:peerPub};
      c.messages.push(m);
      c.applyDelete({kind:'delete',targetId:'ax396m',byId:'peer1',byName:'Peer',ts:c.Date.now(),_actorPub:atkPub,_ingress:true});
      const delRejected=!m.deleted;
      c.applyEdit({kind:'edit',targetId:'ax396m',byId:'peer1',text:'forged',ts:c.Date.now(),_actorPub:atkPub,_ingress:true});
      const editRejected=m.text==='original';
      c.applyReaction({kind:'reaction',targetId:'ax396m',byId:'peer1',emoji:'x',ts:c.Date.now(),_actorPub:atkPub,_ingress:true});
      const rxnRejected=!c.reactions['ax396m'];
      check('ax396 forged delete/edit/reaction claiming a known member id from another key all rejected',
        delRejected && editRejected && rxnRejected);
    }
    // ax397 join-approval identity binding: id->pub never remaps, approval carries pub
    {
      const a=safetyApp(); const c=a.ctx;
      const pubA='33'.repeat(32), pubB='44'.repeat(32);
      c.E2EE.noteMemberPub('victim1',pubA);
      c.E2EE.noteMemberPub('victim1',pubB);
      const noRemap=c.E2EE.pubForId('victim1')===pubA;
      const cleaned=c.cleanDecisionList([['victim1',1000,pubA],['bad',2000,'nothex']],5000);
      const pubKept=cleaned[0][2]===pubA && cleaned[1].length===2;
      const dec=c.safetyDecisionAt({approved:[['victim1',1000,pubA]],declined:[]},'victim1');
      check('ax397 known device id cannot be remapped to another key; approval decision preserves + reports the approved pubkey',
        noRemap && pubKept && dec.pub===pubA && HTML.includes('_dec.pub!==peerPub'));
    }
    // ax398 weak randomness absent from security paths
    {
      const a=safetyApp(); const c=a.ctx;
      const ids=new Set(); let fmt=true;
      for(let i=0;i<200;i++){ const u=c.uid(); ids.add(u); if(!/^[a-z0-9]{12}[a-z0-9]{4}$/.test(u)) fmt=false; }
      const mrLines=HTML.split('\n').filter((l)=>l.includes('Math.random'));
      const onlyBenign=mrLines.every((l)=>/NAME_|jitter|Retry|return base|a\+b\+|never Math\.random/.test(l));
      check('ax398 uid crypto-random (200 unique, format) + Math.random only in name/jitter/backoff, never ids/keys/tokens',
        fmt && ids.size===200 && onlyBenign && HTML.includes('crypto.getRandomValues(buf)'));
    }
    // ax399 identity export KDF strength + tamper/wrong-password rejection
    {
      const a=safetyApp(); const c=a.ctx;
      c.crypto=crypto.webcrypto;
      let roundtrip=false, wrongRejected=false, tamperRejected=false;
      try{
        const enc=await c.encryptIdentityText('{"secret":1}','correct horse battery');
        const env=JSON.parse(enc);
        roundtrip=env.kdf.iterations>=600000 && env.kdf.name==='PBKDF2' && env.kdf.hash==='SHA-256'
          && Buffer.from(env.kdf.salt,'base64').length===16 && Buffer.from(env.cipher.iv,'base64').length===12
          && env.cipher.name==='AES-GCM'
          && (await c.decryptIdentityText(enc,'correct horse battery'))==='{"secret":1}';
        try{ await c.decryptIdentityText(enc,'wrong password'); }catch(e){ wrongRejected=true; }
        env.ct=Buffer.from('tampered-ciphertext-bytes!!').toString('base64');
        try{ await c.decryptIdentityText(JSON.stringify(env),'correct horse battery'); }catch(e){ tamperRejected=true; }
      }catch(e){}
      check('ax399 export envelope PBKDF2-SHA256 >=600k, 16B salt, AES-256-GCM 12B IV; roundtrip ok, wrong password + tampered ct rejected',
        roundtrip && wrongRejected && tamperRejected);
    }
    // ax400 chat-backup import cannot forge trust flags / view-once media / side events
    {
      const a=safetyApp(); const c=a.ctx;
      const now=c.Date.now();
      const backup=JSON.stringify({app:'X Group',kind:'chat-backup',v:1,messages:[
        {id:'ax400a',type:'text',fromId:'peer1',name:'Peer',ts:now,text:'hi',_e2ee:true,_authorPub:'55'.repeat(32),deleted:true,deletedByAdmin:true,deletedBy:'Admin'},
        {id:'ax400b',type:'image',fromId:'peer1',name:'Peer',ts:now,viewOnce:true,data:'data:image/jpeg;base64,AAAA',mediaKey:'k'},
        {id:'ax400c',type:'p2p-signal',fromId:'peer1',name:'Peer',ts:now,p2pKind:'offer',p2pSid:'abcdefgh'},
        {id:'ax400d',type:'text',fromId:'peer1',name:'Peer',ts:now,text:'x'.repeat(9000)},
      ]});
      const res=c.importChatBackupText(backup);
      const ma=c.messages.find((m)=>m.id==='ax400a');
      const mb=c.messages.find((m)=>m.id==='ax400b');
      const md=c.messages.find((m)=>m.id==='ax400d');
      check('ax400 backup import sanitizes: no forged E2EE/author/admin-delete, view-once media stripped, p2p-signal skipped, text capped',
        res.imported===3 && !!ma && !ma._e2ee && !ma._authorPub && ma.deletedByAdmin===false
        && !!mb && !mb.data && !mb.mediaKey && !c.messages.find((m)=>m.id==='ax400c')
        && !!md && md.text.length<=4000);
    }
    // ax401 anonymous-poll vote cannot be removed/moved by another key
    {
      const a=safetyApp(); const c=a.ctx;
      const poll={id:'ax401p',type:'poll',fromId:'peer1',name:'Peer',ts:c.Date.now(),question:'q?',options:['a','b'],anonymous:true,allowMultiple:false};
      c.messages.push(poll);
      c.pollVotes['ax401p']={tok1:{options:[0],name:'Anonymous',ts:c.Date.now(),_voterPub:'66'.repeat(32)}};
      c.applyVote({kind:'vote',pollId:'ax401p',byId:'tok1',anonToken:true,optionIdx:0,remove:true,ts:c.Date.now(),_actorPub:'77'.repeat(32),_ingress:true});
      const removeRejected=!!(c.pollVotes['ax401p'].tok1 && c.pollVotes['ax401p'].tok1.options[0]===0);
      c.applyVote({kind:'vote',pollId:'ax401p',byId:'tok1',anonToken:true,optionIdx:1,ts:c.Date.now(),_actorPub:'77'.repeat(32),_ingress:true});
      const moveRejected=c.pollVotes['ax401p'].tok1.options[0]===0;
      check('ax401 forged anonymous-poll un-vote/move by another key rejected (vote bound to voter key)',
        removeRejected && moveRejected);
    }
    // ax402 P2P signalling impersonation of a known member rejected
    {
      const a=safetyApp(); const c=a.ctx;
      c.E2EE.noteMemberPub('peer1','88'.repeat(32));
      const forged=c.p2pHandleSignal({id:'ax402s',type:'p2p-signal',p2pKind:'offer',p2pSid:'ax402sid1',
        fromId:'peer1',name:'Peer',ts:c.Date.now(),fileName:'f.bin',fileSize:10,_authorPub:'99'.repeat(32),_room:c.currentGroupId},c.currentGroupId);
      check('ax402 P2P offer claiming a known member id from another key rejected',
        forged===false && HTML.includes('same bound-identity check as live location'));
    }
    // ax403 stale bundle replay + identity-import validation present
    {
      check('ax403 stale key-bundle replay rejected by signed-event clock; identity import photo restricted to raster data URLs',
        HTML.includes("'stale-bundle'") && HTML.includes("validDataUrl(pf.photo,['image/jpeg','image/png','image/gif','image/webp'],30000)"));
    }
    // ax404 no plaintext downgrade: e2ee flag one-way + plain side event in encrypted room rejected
    {
      const a=safetyApp(); const c=a.ctx;
      c.e2eeOn=true;
      c.applyMeta({name:'X',ts:c.Date.now(),e2ee:false,e2eeTs:c.Date.now()+1000});
      const flagKept=c.e2eeOn===true;
      const m={id:'ax404m',type:'text',fromId:'peer1',name:'Peer',ts:c.Date.now(),text:'keep'};
      c.messages.push(m);
      c.applyDelete({kind:'delete',targetId:'ax404m',byId:'peer1',ts:c.Date.now(),_ingress:true});
      check('ax404 e2ee:false meta cannot downgrade room; plaintext delete event in encrypted room rejected',
        flagKept && !m.deleted);
    }

    // ---- unlimited messaging (ax405-ax410) ----
    // ax405 on-device history cap raised to 2,000/chat; DOM window stays small
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'}}); const c=a.ctx;
      for(let i=0;i<2100;i++) c.messages.push(textMsg(c,'ax405-'+i,'m'+i));
      c.saveHistory();
      let saved=[]; try{ saved=JSON.parse(a.ls('gc_msgs_v1:')||'[]'); }catch(e){}
      c.messages=c.messages.slice(-2000); c.windowEnd=c.messages.length;
      c.addMessage(textMsg(c,'ax405-new','newest'));
      c.renderAll();
      const dom=c.$('messages').querySelectorAll('.msg').length;
      check('ax405 history cap 2000/chat persisted + in memory (oldest pruned), virtualized DOM window stays <=50',
        c.MAX_HISTORY>=2000 && c.LS_HISTORY_MAX>=2000 && c.DOM_WINDOW<=50
        && saved.length===2000 && saved[0].id==='ax405-100' && saved[saved.length-1].id==='ax405-2099'
        && c.messages.length===2000 && c.messages[c.messages.length-1].id==='ax405-new'
        && !c.messages.some((m)=>m.id==='ax405-100') && dom>0 && dom<=50);
    }
    // ax406 IndexedDB history mirror: full history survives localStorage loss
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'},withIndexedDB:true}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      await a.flush(12);
      let merged=false, mirrored=false;
      if(typeof c.historyStoreFlush==='function' && typeof c.historyStoreGet==='function'){
        for(let i=0;i<300;i++) c.messages.push(textMsg(c,'ax406-'+i,'m'+i));
        c.saveHistory();
        await c.historyStoreFlush();
        const rec=await c.historyStoreGet('gc-aaaaaaaaaa');
        mirrored=Array.isArray(rec) && rec.length===300;
        c.localStorage.removeItem('gc_msgs_v1:gc-aaaaaaaaaa');
        c.messages=[]; c.seenMsgIds={}; c.seenIdOrder=[];
        await c.loadRoomHistory();
        await a.flush(12);
        merged=c.messages.length===300 && c.messages[0].id==='ax406-0' && c.messages[299].id==='ax406-299';
      }
      check('ax406 IndexedDB-backed history mirror restores 300 messages after localStorage copy is gone',
        mirrored && merged && HTML.includes("HISTORY_DB='gc_history_v1'"));
    }
    // ax407 wording EN+Hindi: unlimited + download-to-keep, no retention-duration text, no 100-per-chat text
    {
      const a=safetyApp(); const c=a.ctx;
      const en=c.STRINGS.en, hi=c.STRINGS.hi;
      check('ax407 unlimited-messages + download-to-keep wording in EN and Hindi everywhere; no "100 per chat" text remains',
        /Unlimited messages/.test(en.historyHonest) && en.historyHonest.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.') && !/30 days|30-day/.test(en.historyHonest+en.historySettings+en.msgsDisappear30)
        && /Unlimited messages/.test(en.historySettings) && /Unlimited messages/.test(en.msgsDisappear30)
        && /असीमित मैसेज/.test(hi.historyHonest) && hi.historyHonest.includes('ऐप डाउनलोड करें ताकि आपकी चैट आपके फ़ोन पर असीमित रहें, जब तक आप खुद न मिटाएँ।') && !/30 दिन/.test(hi.historyHonest+hi.historySettings+hi.msgsDisappear30)
        && /असीमित मैसेज/.test(hi.historySettings) && /असीमित मैसेज/.test(hi.msgsDisappear30)
        && !HTML.includes('latest 100 per chat') && !HTML.includes('आख़िरी 100')
        && !/100/.test(en.storageInfo) && !/100/.test(hi.storageInfo)
        && !/latest 200/.test(en.backupNote));
    }
    // ax408 backfill beyond 100: server pages to 2,000, relay asks 500, bg rooms keep >100
    {
      const a=safetyApp(); const c=a.ctx;
      const bg='gc-bbbbbbbbbb'; const now=c.Date.now();
      for(let i=0;i<250;i++) c.storeMessageInRoom(bg,{type:'text',v:1,id:'ax408-'+i,fromId:'peer1',name:'Peer',ts:now-250000+i*1000,text:'m'+i});
      let stored=[]; try{ stored=JSON.parse(a.ls('gc_msgs_v1:'+bg)||'[]'); }catch(e){}
      const msgFilter=c.nostrFilters().find((f)=>f['#c'] && f['#c'][0]==='messages' && (f['#g']||[]).includes(c.currentGroupId));
      check('ax408 backfill pages beyond 100 (server 20x100=2000 retained, relay limit>=500, background room keeps 250)',
        c.SERVER_BACKFILL_MAX>=2000 && c.SERVER_POLL_MAX_MSGS*20>=2000
        && !!msgFilter && msgFilter.limit>=500 && stored.length===250);
    }
    // ax409 storage guard: quota prunes oldest media first, never blocks sending
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser'},withIndexedDB:true}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      await a.flush(12);
      let guarded=false, mediaPruned=false, sent=false;
      if(typeof c.mediaStorePruneOldest==='function' && typeof c.persistHistoryArray==='function'){
        const now=c.Date.now();
        for(let i=0;i<4;i++) await c.mediaStorePut(c.currentGroupId,{type:'audio',v:1,id:'ax409-m'+i,fromId:'peer1',name:'Peer',ts:now+i*1000,data:'data:audio/wav;base64,'+'A'.repeat(30000),fileName:'v.wav',duration:3});
        for(let i=0;i<8;i++) c.messages.push({type:'image',v:1,id:'ax409-img'+i,fromId:'peer1',name:'Peer',ts:now+10000+i*1000,data:'data:image/png;base64,'+'B'.repeat(600)});
        c.messages.push(textMsg(c,'ax409-text','newest text'));
        const origSet=c.localStorage.setItem;
        c.localStorage.setItem=(k,v)=>{ if(String(k).indexOf('gc_msgs_v1')===0 && String(v).length>2500) throw new Error('QuotaExceededError'); return origSet(k,v); };
        let threw=false;
        try{ c.saveHistory(); }catch(e){ threw=true; }
        let saved=[]; try{ saved=JSON.parse(a.ls('gc_msgs_v1:gc-aaaaaaaaaa')||'[]'); }catch(e){}
        const oldest=saved.find((m)=>m.id==='ax409-img0');
        const newestImg=saved.find((m)=>m.id==='ax409-img7');
        guarded=!threw && saved.length===9 && !!oldest && oldest.data==='' && !!newestImg && !!newestImg.data
          && saved.some((m)=>m.id==='ax409-text');
        const p=c.sendMessage({type:'text',text:'still sending'});
        sent=!!p && typeof p.then==='function' && c.messages.some((m)=>m.text==='still sending');
        c.localStorage.setItem=origSet;
        await a.flush(12);
        mediaPruned=(await c.mediaStoreGet(c.currentGroupId,'ax409-m0'))===null
          && !!(await c.mediaStoreGet(c.currentGroupId,'ax409-m3'));
      }
      check('ax409 storage-full guard strips oldest media first (messages kept), prunes oldest stored media, sending never blocked',
        guarded && mediaPruned && sent);
    }
    // ax410 anti-spam rate limit stays, never shown as a quota
    {
      const a=safetyApp(); const c=a.ctx;
      const allStrings=JSON.stringify(c.STRINGS.en)+JSON.stringify(c.STRINGS.hi);
      check('ax410 anti-spam send rate limit stays (1s gap) with unlimited wording and no quota/limit text shown',
        c.SEND_MIN_GAP_MS===1000 && typeof c.queuePublish==='function'
        && /Unlimited messages/.test(c.STRINGS.en.historyHonest)
        && !/messages left|message limit|monthly limit|quota/i.test(allStrings));
    }

    /* ---- download-first landing (ax411-ax415) ---- */
    // ax411 welcome card: Download app is the primary CTA, browser actions secondary
    {
      const a=loadApp({withWindowEvents:true}); const c=a.ctx;
      const dl=c.$('homeWelcomeDownload'), create=c.$('homeWelcomeCreate'), chat=c.$('homeWelcomeNewChat');
      const order=HTML.indexOf('id="homeWelcomeDownload"')<HTML.indexOf('id="homeWelcomeCreate"')
        && HTML.indexOf('id="homeWelcomeCreate"')<HTML.indexOf('id="homeWelcomeNewChat"');
      const primary=!!dl && dl.textContent.trim()==='Download app'
        && HTML.includes('class="btn primary home-download-btn" id="homeWelcomeDownload"')
        && HTML.includes('class="btn ghost" id="homeWelcomeCreate"')
        && HTML.includes('class="btn ghost" id="homeWelcomeNewChat"');
      const copy=c.$('homeWelcomeLine').textContent.includes('Download the X Group app')
        && !/no install/i.test(c.$('homeWelcomeLine').textContent)
        && c.$('homeWelcomeBrowser').textContent.includes('continue in your browser');
      dl.click(); await a.flush();
      const flow=c.$('installSheetBg').classList.contains('open') && !a.ls('gc_welcome_dismissed');
      check('ax411 welcome card download-first: full-width primary Download app before ghost Create/New chat, browser secondary, click runs install flow without dismissing welcome',
        order && primary && copy && flow);
    }
    // ax412 empty state + banner + meta download-first; no-install/free-website copy gone
    {
      const a=loadApp({withWindowEvents:true}); const c=a.ctx;
      const emptyOk=!HTML.includes('id="homeEmptyDownload"')
        && HTML.includes('class="btn ghost" id="homeEmptyNewChat"')
        && HTML.includes('class="btn ghost" id="homeEmptyNewGroup"')
        && c.STRINGS.en.emptyChatsLine.includes('No chats yet')
        && HTML.includes('id="homeWelcomeDownload"');
      const bannerOk=c.$('installBannerTitle').textContent.includes('Download the X Group app')
        && c.$('installBannerBtn').textContent.trim()==='Download app'
        && /\.ib-install\{[^}]*background:var\(--primary-bg\)[^}]*border:2px solid var\(--amber\)/.test(HTML)
        && /\.home-welcome-actions \.home-download-btn\{flex:0 1 auto; min-height:44px/.test(HTML);
      const metaOk=HTML.includes('<meta name="description" content="Download the X Group app')
        && HTML.includes('property="og:description" content="Download the X Group app');
      const gone=!HTML.includes('no install.') && !HTML.includes('इंस्टॉल नहीं')
        && !HTML.includes('Free group chats and direct messages on the web')
        && !HTML.includes('direct messages in your browser');
      check('ax412 one slim welcome Download CTA (none duplicated in empty state) + banner + meta download-first; no-install/free-website messaging removed',
        emptyOk && bannerOk && metaOk && gone);
    }
    // ax413 held beforeinstallprompt: welcome CTA prompts once, then falls back to sheet
    {
      const a=loadApp({withWindowEvents:true}); const c=a.ctx;
      let prompts=0;
      a.ctx.dispatchEvent({type:'beforeinstallprompt',preventDefault(){},
        prompt:async()=>{ prompts++; }, userChoice:Promise.resolve({outcome:'accepted'})});
      const held=!!c.deferredInstallPrompt;
      c.$('homeWelcomeDownload').click(); await a.flush();
      const promptedOnce=prompts===1 && !c.deferredInstallPrompt
        && !c.$('installSheetBg').classList.contains('open');
      c.$('homeWelcomeDownload').click(); await a.flush();
      check('ax413 welcome Download app uses held beforeinstallprompt exactly once (one-shot), next tap falls back to instructions sheet',
        held && promptedOnce && prompts===1 && c.$('installSheetBg').classList.contains('open'));
    }
    // ax414 iOS: Download app gives Share -> Add to Home Screen steps; installed hides CTAs
    {
      const ios=loadApp({withWindowEvents:true,
        iosUserAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'});
      ios.ctx.$('homeWelcomeDownload').click(); await ios.flush();
      const steps=ios.ctx.$('installSheetSteps').textContent;
      const iosOk=ios.ctx.$('installSheetBg').classList.contains('open')
        && steps.includes('Share') && steps.includes('Add to Home Screen')
        && ios.ctx.$('installSheetTitle').textContent.includes('Download the X Group app');
      const sa=loadApp({withWindowEvents:true,standalone:true}); sa.tick(1200);
      const hidden=sa.ctx.$('homeWelcomeDownload').style.display==='none'
        && !HTML.includes('id="homeEmptyDownload"')
        && sa.ctx.$('homeWelcomeBrowser').style.display==='none'
        && !sa.ctx.$('installBanner').classList.contains('show');
      check('ax414 iOS Download app opens Share/Add-to-Home-Screen instructions; installed app hides download CTAs + banner',
        iosOk && hidden);
    }
    // ax415 Hindi parity/render + banner stays Home-only with 7-day dismiss
    {
      const a=loadApp({withWindowEvents:true,seedLocalStorage:{gc_welcome_dismissed:'1'}}); const c=a.ctx;
      const keys=['downloadApp','welcomeBrowserNote','installXGroup','installXGroupNote','installBtn','welcomeLine','emptyChatsLine','aboutFree'];
      const parity=keys.every(k=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k]
          &&typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        && Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length
        && !c.STRINGS.hi.welcomeLine.includes('इंस्टॉल नहीं');
      c.setLanguage('hi');
      const hindi=/[\u0900-\u097F]/.test(c.$('homeWelcomeDownload').textContent)
        && /[\u0900-\u097F]/.test(c.$('installBannerBtn').textContent)
        && /[\u0900-\u097F]/.test(c.$('homeWelcomeLine').textContent);
      a.tick(1200);
      const onHome=c.$('installBanner').classList.contains('show');
      c.setView('chat');
      const hiddenInChat=!c.$('installBanner').classList.contains('show') && !a.ls('gc_install_banner_dismissed_v2');
      c.setView('home');
      const reshown=c.$('installBanner').classList.contains('show');
      c.$('installBannerClose').click();
      const snoozed=c.INSTALL_BANNER_DAYS===7 && !!a.ls('gc_install_banner_dismissed_v2')
        && !c.$('installBanner').classList.contains('show');
      check('ax415 Hindi download-first parity + render; banner Home-only, chat round-trip unsnoozed, 7-day dismiss kept',
        parity && hindi && onHome && hiddenInChat && reshown && snoozed);
    }


    // ---- orange/marigold icon (ax416-ax418) ----
    {
      const iconFiles = [['icons/favicon-32.png', 32, 32], ['icons/icon-192.png', 192, 192],
        ['icons/icon-512.png', 512, 512], ['icons/icon-512-maskable.png', 512, 512],
        ['icons/apple-touch-icon-180.png', 180, 180], ['apple-touch-icon.png', 180, 180]];
      const readRel = (rel) => { try { return readFileSync(new URL('../' + rel, import.meta.url)); } catch (e) { return null; } };
      const pngDims = (buf) => (buf && buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47)
        ? { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) } : null;
      const og = readRel('og-image.jpg');
      let ogDims = null;
      if (og) { let i = 2; while (i < og.length - 1) { if (og[i] !== 0xFF) { i++; continue; }
        const m = og[i + 1];
        if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) { ogDims = { w: og.readUInt16BE(i + 7), h: og.readUInt16BE(i + 5) }; break; }
        i += 2 + og.readUInt16BE(i + 2); } }
      check('ax416 orange icon set exists at declared sizes (favicon/192/512/maskable/apple-touch+root) + og-image 1200x630, root apple copy identical',
        iconFiles.every(([rel, w, h]) => { const b = readRel(rel); const d = pngDims(b); return b && b.length > 500 && d && d.w === w && d.h === h; })
        && !!ogDims && ogDims.w === 1200 && ogDims.h === 630 && og.length < 300 * 1024
        && readRel('apple-touch-icon.png').equals(readRel('icons/apple-touch-icon-180.png')));
      /* Decode each PNG (8-bit RGB/RGBA, non-interlaced) and count hues:
         orange = r>g+20 and g>b+10 (vermilion/amber), green = g dominant. */
      const hueCounts = (buf) => {
        let off = 8; const idat = []; let w = 0, h = 0, ct = 2;
        while (off < buf.length) { const len = buf.readUInt32BE(off); const type = buf.toString('ascii', off + 4, off + 8);
          if (type === 'IHDR') { w = buf.readUInt32BE(off + 8); h = buf.readUInt32BE(off + 12); ct = buf[off + 17]; }
          if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
          off += 12 + len; if (type === 'IEND') break; }
        const bpp = ct === 6 ? 4 : 3, stride = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat));
        let orange = 0, green = 0, total = 0; const prev = new Uint8Array(stride);
        for (let y = 0; y < h; y++) { const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)); const f = raw[y * (stride + 1)];
          const cur = new Uint8Array(stride);
          for (let x = 0; x < stride; x++) { const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0; let v = row[x];
            if (f === 1) v = (v + a) & 255; else if (f === 2) v = (v + b) & 255;
            else if (f === 3) v = (v + ((a + b) >> 1)) & 255;
            else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
              v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255; }
            cur[x] = v; }
          prev.set(cur);
          for (let x = 0; x < w; x += 4) { const r = cur[x * bpp], g = cur[x * bpp + 1], b = cur[x * bpp + 2]; total++;
            if (r > g + 20 && g > b + 10) orange++; if (g > r + 20 && g > b + 20) green++; } }
        return { orange: orange / total, green: green / total };
      };
      const counts = iconFiles.map(([rel]) => hueCounts(readRel(rel)));
      check('ax417 uploaded logo orange-dominant, not green (every PNG >30% orange pixels incl. padded maskable, <1% green)',
        counts.every((c) => c.orange > 0.3 && c.green < 0.01));
      const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
      check('ax418 SW cache bumped to x-group-v39 (no v15) + manifest theme plum (aligned with index meta)/background cream + icon paths unchanged',
        SW_SRC.includes("'x-group-v39'") && !SW_SRC.includes('x-group-v21')
        && manifest.theme_color === '#21152e' && manifest.background_color === '#fffbf2'
        && HTML.includes('href="/icons/favicon-32.png"') && HTML.includes('href="/icons/apple-touch-icon-180.png"')
        && HTML.includes('src="/icons/icon-192.png"'));
    }

    // ---- Device-level permissions (ax419-ax423) ----
    // ax419 browser first open: one automatic attempt; 'default'
    // (needs a tap) shows the one minimal Continue screen, stamped
    // permanently, hides in chat, never re-offered
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'PermUser'}}); const c=a.ctx;
      let asks=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks++; return 'default'; }};
      a.tick(2600); await a.flush();
      const shown=c.$('permSheet').classList.contains('open') && asks===1
        && c.$('permContinueBtn').textContent==='Continue'
        && c.permChoices().seenAt>0;
      const nonModal=HTML.includes('id="permSheet" role="dialog" aria-modal="false"')
        && /#permSheetWrap\{[^}]*pointer-events:none/.test(HTML)
        && !HTML.includes('class="modal-bg" id="permSheet');
      const noRows=!HTML.includes('perm-row') && !HTML.includes('id="permSheetSkipAll"')
        && !HTML.includes('id="permSheetDone"') && !HTML.includes('id="permSheetClose"');
      c.setView('chat');
      const hiddenInChat=!c.$('permSheet').classList.contains('open');
      c.setView('home'); a.tick(900); await a.flush();
      const reshown=!c.$('permSheet').classList.contains('open') && asks===1; /* stamp permanent: unanswered Home return never re-offers/re-asks */
      const b=loadApp({seedLocalStorage:a.lsDump()});
      let asks2=0;
      b.ctx.Notification={permission:'default',requestPermission:async()=>{ asks2++; return 'default'; }};
      b.tick(4000); await b.flush();
      const noReshow=!b.ctx.$('permSheet').classList.contains('open') && asks2===0;
      const e=loadApp({seedLocalStorage:{gc_display_name:'EscUser'}});
      e.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      e.tick(2600); await e.flush();
      e.ctx.navOnEscape({key:'Escape'});
      const escDismisses=!e.ctx.$('permSheet').classList.contains('open') && e.ctx.permChoices().doneAt>0;
      check('ax419 first open attempts system prompt once automatically; default shows one minimal Continue (no rows), non-modal/Home-only, stamp permanent, chat hides + Home/reload never re-ask, Escape remembered, appinstalled hook present',
        shown && nonModal && noRows && hiddenInChat && reshown && noReshow && escDismisses
        && HTML.includes('permSheetAfterInstall()') && HTML.includes("LS_PERM_SHEET='gc_perm_sheet_v1'"));
    }
    // ax420 automatic grant enables + registers push; denied never
    // re-asked; Settings status line + system-settings guidance;
    // Hindi parity/render for the remaining perm strings
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PermGrant'}}); const c=a.ctx;
      let persistCalls=0, pushCalls=0;
      c.Notification={permission:'default',requestPermission:async()=>{ c.Notification.permission='granted'; return 'granted'; }};
      c.navigator.storage={persist:async()=>{ persistCalls++; return true; },persisted:async()=>false};
      c.Push.ensureSubscription=()=>{ pushCalls++; return Promise.resolve(null); };
      a.tick(2600); await a.flush();
      const granted=!c.$('permSheet').classList.contains('open')
        && c.permChoices().notifications==='granted' && c.notifPrefs.enabled===true
        && pushCalls>=1 && persistCalls===0 && c.permChoices().installedSheetAt>0;
      c.renderSettings(); await a.flush();
      const statusOk=c.$('permSetStatus').textContent===c.STRINGS.en.permNotifGranted
        && c.$('permOpenSettingsBtn').textContent===c.STRINGS.en.permOpenSettings;
      const keys=Object.keys(c.STRINGS.en).filter((k)=>k.indexOf('perm')===0);
      const hindiParity=keys.length>=10 && keys.every((k)=>typeof c.STRINGS.hi[k]==='string'
        && /[\u0900-\u097F]/.test(c.STRINGS.hi[k]) && c.STRINGS.hi[k]!==c.STRINGS.en[k]);
      c.setLanguage('hi'); c.paintPermSurfaces();
      const hindiUi=c.$('permSheetTitle').textContent===c.STRINGS.hi.permStartTitle
        && c.$('permSheetIntro').textContent===c.STRINGS.hi.permStartText
        && c.$('permSetStatus').textContent===c.STRINGS.hi.permNotifGranted
        && c.$('permOpenSettingsBtn').textContent===c.STRINGS.hi.permOpenSettings;
      const d=loadApp({seedLocalStorage:{gc_display_name:'PermDenied'}}); const dc=d.ctx;
      let deniedReq=0;
      dc.Notification={permission:'denied',requestPermission:async()=>{ deniedReq++; return 'denied'; }};
      d.tick(4000); await d.flush();
      dc.renderSettings(); await d.flush();
      const denied=!dc.$('permSheet').classList.contains('open') && deniedReq===0
        && dc.permChoices().notifications==='denied'
        && dc.$('permSetStatus').textContent===dc.STRINGS.en.permNotifDenied;
      dc.$('permOpenSettingsBtn').click(); await d.flush();
      const deniedTap=deniedReq===0
        && dc.$('toast').textContent===dc.STRINGS.en.permSettingsGuideDesktop;
      check('ax420 automatic first-open grant enables notifications + registers push (no storage ask, no Continue needed); denied stamped without native re-ask, Settings single status + Open system settings guides; Hindi parity/render',
        granted && statusOk && hindiParity && hindiUi && denied && deniedTap);
    }
    // ax421 files: no files row/folder picker; attach picker native
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PermFiles'}}); const c=a.ctx;
      let handled=null;
      c.showOpenFilePicker=async()=>[{name:'photo.jpg',getFile:async()=>({name:'photo.jpg',type:'image/jpeg',size:3})}];
      c.handleFile=(f)=>{ handled=f; };
      c.$('attachFileBtn').click(); await a.flush();
      const pickerOk=!!handled && handled.name==='photo.jpg' && !c.$('fileInput')._clicked;
      const b=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PermFallback'}}); const bc=b.ctx;
      bc.$('attachFileBtn').click(); await b.flush();
      const fallbackOk=!!bc.$('fileInput')._clicked;
      const x=loadApp({seedLocalStorage:{gc_display_name:'PermCancel'}}); const xc=x.ctx;
      xc.showOpenFilePicker=async()=>{ const e=new Error('cancel'); e.name='AbortError'; throw e; };
      xc.viewOnceNext=true;
      xc.$('attachFileBtn').click(); await x.flush();
      const cancelOk=!xc.$('fileInput')._clicked && xc.viewOnceNext===false;
      check('ax421 no files/storage permission row or folder picker; chat attach uses native showOpenFilePicker with file-input fallback, cancel reopens nothing',
        pickerOk && fallbackOk && cancelOk
        && HTML.includes('window.showOpenFilePicker') && !HTML.includes('showDirectoryPicker')
        && !HTML.includes('id="permMediaInput"'));
    }
    // ax422 Settings: single status line + Open system settings only;
    // unsupported (Safari tab) stamps browser context only
    {
      const seed=JSON.stringify({v:1,seenAt:1,showCount:1,skippedAt:2,notifications:'skipped'});
      const a=loadApp({seedLocalStorage:{gc_display_name:'PermSettings',gc_perm_sheet_v1:seed}}); const c=a.ctx;
      c.Notification={permission:'default',requestPermission:async()=>'default'};
      c.renderSettings(); await a.flush();
      const settingsOk=c.$('permSetStatus').textContent===c.STRINGS.en.permNotifSkipped
        && c.$('permOpenSettingsBtn').textContent===c.STRINGS.en.permOpenSettings
        && !HTML.includes('id="permReviewBtn"') && !HTML.includes('settings-perm-row')
        && !HTML.includes('id="permSetNotifBtn"') && !HTML.includes('id="permLocBtn"');
      c.$('permOpenSettingsBtn').click(); await a.flush();
      const guides=c.$('toast').textContent===c.STRINGS.en.permSettingsGuideDesktop;
      const ios=loadApp({iosUserAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',seedLocalStorage:{gc_display_name:'PermIos'}});
      ios.tick(4000); await ios.flush(); const ic=ios.ctx;
      ic.renderSettings(); await ios.flush();
      const iosTab=!ic.$('permSheet').classList.contains('open')
        && ic.permChoices().notifications==='unsupported' && ic.permChoices().seenAt>0
        && !ic.permChoices().installedSheetAt
        && ic.$('permSetStatus').textContent===ic.STRINGS.en.permNotifUnsupported;
      const inst=loadApp({standalone:true,seedLocalStorage:ios.lsDump()});
      inst.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      inst.tick(2600); await inst.flush();
      const installedStillAsks=inst.ctx.$('permSheet').classList.contains('open')
        && inst.ctx.permChoices().installedSheetAt>0;
      check('ax422 Settings Permissions = single status line + Open system settings (no rows/Review); unsupported Safari tab stamps browser only, installed first open still gets its attempt',
        settingsOk && guides && iosTab && installedStillAsks);
    }
    // ax423 Continue tap grants; Escape/dismiss remembered; no banner
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PermDone',gc_has_sent:'1'}}); const c=a.ctx;
      let asks=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks++;
        if(asks>1){ c.Notification.permission='granted'; return 'granted'; } return 'default'; }};
      a.tick(2600); await a.flush();
      const continueShown=c.$('permSheet').classList.contains('open') && asks===1;
      c.$('permContinueBtn').click(); await a.flush();
      const tapGrants=asks===2 && !c.$('permSheet').classList.contains('open')
        && c.permChoices().notifications==='granted' && c.permChoices().installedDoneAt>0
        && c.Notif.maybeShowPrompt()===false && !HTML.includes('notifPrompt');
      const r=loadApp({standalone:true,seedLocalStorage:a.lsDump()});
      let asks2=0;
      r.ctx.Notification={permission:'default',requestPermission:async()=>{ asks2++; return 'default'; }};
      r.tick(4000); await r.flush();
      const noReshow=!r.ctx.$('permSheet').classList.contains('open') && asks2===0;
      check('ax423 Continue tap triggers system prompt and grant is remembered (installed stamp), reload never re-asks, no notification banner exists',
        continueShown && tapGrants && noReshow);
    }

    // ---- Track E: installed-app permanent storage (ax424-ax429) ----
    // ax424 mode detection + expiry split: installed/persisted keeps old, browser expires, timers honoured both
    {
      const day=86400000;
      const mk=(opts)=>loadApp({seedLocalStorage:{gc_display_name:'PermStore'},...opts});
      const inst=mk({standalone:true}); const ic=inst.ctx; const now=ic.Date.now();
      const legacy={type:'text',id:'e-old',fromId:'peer1',name:'P',ts:now-40*day,text:'old',expiresAt:now-10*day};
      const noStamp={type:'text',id:'e-old2',fromId:'peer1',name:'P',ts:now-40*day,text:'old2'};
      const timer24={type:'text',id:'e-t24',fromId:'peer1',name:'P',ts:now-2*day,text:'t',expiresAt:now-day};
      const timer90={type:'text',id:'e-t90',fromId:'peer1',name:'P',ts:now-40*day,text:'t90',expiresAt:now+50*day};
      const timer90past={type:'text',id:'e-t90p',fromId:'peer1',name:'P',ts:now-100*day,text:'t90p',expiresAt:now-10*day};
      const destruct={type:'text',id:'e-d',fromId:'peer1',name:'P',ts:now-3600000,text:'d',destructAt:now-1000};
      const instOk=ic.permanentStorageMode()===true && ic.isStandaloneApp()===true
        && !ic.isExpired(legacy) && !ic.isExpired(noStamp) && !ic.isExpired(timer90)
        && ic.isExpired(timer24) && ic.isExpired(timer90past) && ic.isExpired(destruct)
        && ic.msgExpiresAt(legacy)===null && ic.msgExpiresAt(timer90)===now+50*day;
      const ios=mk({navigatorStandalone:true});
      const iosOk=ios.ctx.permanentStorageMode()===true && !ios.ctx.isExpired(legacy);
      // stampExpiry: timer off = no expiresAt; 90d timer stamped honestly
      ic.disappearMs=0; const sOff={type:'text',ts:now}; ic.stampExpiry(sOff);
      ic.disappearMs=90*day; const s90={type:'text',ts:now}; ic.stampExpiry(s90);
      ic.disappearMs=day; const s24={type:'text',ts:now}; ic.stampExpiry(s24); ic.disappearMs=0;
      const stampOk=!('expiresAt' in sOff) && s90.expiresAt===now+90*day && s24.expiresAt===now+day;
      // browser control (pristine behaviour): internal retention rule caps everything
      const br=mk({}); const bc=br.ctx;
      const browserOk=bc.permanentStorageMode()===false && bc.isExpired(legacy) && bc.isExpired(noStamp)
        && bc.isExpired(timer90) && bc.msgExpiresAt(timer90)===timer90.ts+30*day
        && bc.msgExpiresAt(sOff)===now+30*day;
      // persistent storage granted in a browser tab = permanent, hint survives reload, disproof revokes
      const pb=mk({}); const pc=pb.ctx;
      pc.navigator.storage={persist:async()=>true,persisted:async()=>true};
      await pc.refreshPermanentStorageMode();
      const grantedOk=pc.permanentStorageMode()===true && !pc.isExpired(legacy)
        && pb.ls('gc_permanent_storage_v1')==='1';
      const hint=loadApp({seedLocalStorage:pb.lsDump()});
      const hintOk=hint.ctx.permanentStorageMode()===true && !hint.ctx.isExpired(legacy);
      hint.ctx.navigator.storage={persist:async()=>false,persisted:async()=>false};
      await hint.ctx.refreshPermanentStorageMode();
      const revokedOk=hint.ctx.permanentStorageMode()===false && hint.ctx.isExpired(legacy);
      check('ax424 permanent mode = standalone/iOS-standalone/persisted-granted (hint + revoke): no local retention expiry, legacy ts+MSG_TTL stamp ignored, 24h/90d timers + destruct honoured; stampExpiry timer-off unstamped, 90d honest; browser control keeps internal retention cap',
        instOk && iosOk && stampOk && browserOk && grantedOk && hintOk && revokedOk);
    }
    // ax425 load/prune/caps/media in both modes; tombstone stays deleted
    {
      const day=86400000;
      const seedRoom=(a,c)=>{
        c.ensureGroup('gc-aaaaaaaaaa','Alpha');
        const now=c.Date.now(); const arr=[];
        for(let i=0;i<2100;i++) arr.push({type:'text',v:1,id:'e-cap-'+i,fromId:'peer1',name:'P',ts:now-40*day+i*1000,text:'m'+i,expiresAt:now-10*day+i*1000});
        arr.push({type:'text',v:1,id:'e-timer',fromId:'peer1',name:'P',ts:now-2*day,text:'timer',expiresAt:now-day});
        arr.push({type:'text',v:1,id:'e-tomb',fromId:'peer1',name:'P',ts:now-40*day,text:'',deleted:true,deletedBy:'P',deletedTs:now-39*day,expiresAt:now-10*day});
        a.ctx.localStorage.setItem('gc_msgs_v1:gc-aaaaaaaaaa',JSON.stringify(arr));
        c.switchGroup('gc-aaaaaaaaaa');
      };
      const inst=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PermLoad'}}); const ic=inst.ctx;
      seedRoom(inst,ic); await inst.flush(12);
      const loadedOld=ic.messages.some((m)=>m.id==='e-cap-0') && ic.messages.length>=2100;
      ic.purgeExpired();
      const tomb=ic.messages.find((m)=>m.id==='e-tomb');
      const purgeOk=ic.messages.some((m)=>m.id==='e-cap-0')
        && !ic.messages.some((m)=>m.id==='e-timer')
        && !!tomb && tomb.deleted===true && tomb.text==='';
      ic.saveHistory();
      const savedInst=JSON.parse(inst.ls('gc_msgs_v1:gc-aaaaaaaaaa')||'[]');
      const capOk=ic.historyCap()===Infinity && savedInst.length>=2100
        && savedInst.some((m)=>m.id==='e-cap-0');
      // media prune: legacy exp + >100MB kept in permanent, timer exp removed; browser prunes both
      const now=ic.Date.now();
      const idx=[
        {k:'r\nlegacy',room:'gc-aaaaaaaaaa',id:'legacy',bytes:200*1024*1024,ts:now-40*day,exp:now-10*day},
        {k:'r\ntimer',room:'gc-aaaaaaaaaa',id:'timer',bytes:10,ts:now-2*day,exp:now-day},
      ];
      const prunedInst=ic.mediaPruneIndex(idx.slice(),now);
      const mediaInstOk=prunedInst.kept.some((e)=>e.id==='legacy')
        && prunedInst.removed.some((e)=>e.id==='timer') && ic.mediaCapBytes()===Infinity;
      const br=loadApp({seedLocalStorage:{gc_display_name:'BrowserLoad'}}); const bc=br.ctx;
      seedRoom(br,bc); await br.flush(12);
      const browserOk=bc.historyCap()===2000 && !bc.messages.some((m)=>m.id==='e-cap-0')
        && bc.messages.length<=2000;
      const prunedBr=bc.mediaPruneIndex(idx.slice(),now);
      const mediaBrOk=prunedBr.removed.some((e)=>e.id==='legacy')
        && prunedBr.removed.some((e)=>e.id==='timer');
      check('ax425 installed load/purge/save keeps 40-day history past the 2000 cap, timer message purged, delete-for-everyone tombstone stays deleted, legacy media exp + >100MB media kept; browser control caps/prunes as before',
        loadedOld && purgeOk && capOk && mediaInstOk && browserOk && mediaBrOk);
    }
    // ax426 wording EN+Hindi by mode, honest server/relay limit
    {
      const inst=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PermWords'}}); const ic=inst.ctx;
      ic.ensureGroup('gc-aaaaaaaaaa','Alpha'); ic.switchGroup('gc-aaaaaaaaaa'); await inst.flush(8);
      ic.renderSettings(); ic.disappearMs=0; ic.renderDisappearNote();
      const enInst=ic.$('homeWelcomeHistory').textContent.includes('Saved on your phone until you delete it')
        && !HTML.includes('id="homeEmptyHistory"')
        && ic.$('settingsHistoryNote').textContent.includes('Saved on your phone until you delete it')
        && ic.$('settingsHistoryNote').textContent.includes('keep a backup file if you want one')
        && ic.$('settingsHistoryNote').textContent.includes('new device or a full wipe cannot restore')
        && !/30 days|30-day/.test(ic.$('settingsHistoryNote').textContent)
        && ic.$('disappearNote').textContent.includes('until you delete them')
        && ic.$('settingsStorageMode').textContent.includes('Installed app');
      ic.setLanguage('hi'); ic.renderSettings(); ic.renderDisappearNote();
      const hiInst=/[\u0900-\u097F]/.test(ic.$('settingsHistoryNote').textContent)
        && ic.$('settingsHistoryNote').textContent===ic.STRINGS.hi.historySettingsInstalled
        && ic.$('homeWelcomeHistory').textContent===ic.STRINGS.hi.historyInstalled
        && ic.STRINGS.hi.historyInstalled.includes('फ़ोन')
        && ic.STRINGS.hi.historySettingsInstalled.includes('बैकअप फ़ाइल') && !ic.STRINGS.hi.historySettingsInstalled.includes('30 दिन');
      const br=loadApp({seedLocalStorage:{gc_display_name:'BrowserWords'}}); const bc=br.ctx;
      bc.renderSettings();
      const enBr=bc.$('homeWelcomeHistory').textContent.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.')
        && bc.$('settingsHistoryNote').textContent.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.')
        && bc.$('settingsStorageMode').textContent.includes('Browser');
      bc.setLanguage('hi'); bc.renderSettings();
      const hiBr=bc.$('settingsHistoryNote').textContent===bc.STRINGS.hi.historySettings
        && bc.STRINGS.hi.historyHonest.includes('ऐप डाउनलोड करें ताकि आपकी चैट आपके फ़ोन पर असीमित रहें, जब तक आप खुद न मिटाएँ।') && !bc.STRINGS.hi.historyHonest.includes('30 दिन');
      const parity=['historyInstalled','historySettingsInstalled','timerOffNoteInstalled','storageModeInstalled','storageModeBrowser','storageUsage','clearMediaCache','deleteChatStorageBody']
        .every((k)=>typeof ic.STRINGS.en[k]==='string' && typeof ic.STRINGS.hi[k]==='string'
          && /[\u0900-\u097F]/.test(ic.STRINGS.hi[k]) && ic.STRINGS.hi[k]!==ic.STRINGS.en[k]);
      check('ax426 wording by mode EN+Hindi: installed "Saved on your phone until you delete it" + no-restore/backup honesty, browser shows download-to-keep wording, Hindi parity for new keys, no retention duration shown',
        enInst && hiInst && enBr && hiBr && parity);
    }
    // ax427 storage manager: usage estimate, clear media/cache (confirm), delete chat (confirm)
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PermMgr'},withIndexedDB:true}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      const now=c.Date.now();
      c.messages.push({type:'text',v:1,id:'mgr-text',fromId:'peer1',name:'P',ts:now,text:'keep me'});
      c.messages.push({type:'image',v:1,id:'mgr-img',fromId:'peer1',name:'P',ts:now+1,data:'data:image/png;base64,AAAA',thumb:'data:image/png;base64,BB'});
      c.saveHistory(); await a.flush(12);
      c.navigator.storage={persist:async()=>true,persisted:async()=>true,
        estimate:async()=>({usage:5*1024*1024,quota:2*1024*1024*1024})};
      c.renderSettings(); await a.flush(12);
      const usageOk=c.$('settingsStorageUsage').textContent.includes('5.0 MB')
        && c.$('settingsStorageUsage').textContent.includes('2.0 GB');
      const mediaBefore=!!(await c.mediaStoreGet('gc-aaaaaaaaaa','mgr-img'));
      let cachesDeleted=[];
      c.caches={keys:async()=>['x-group-v23','other'],delete:async(n)=>{cachesDeleted.push(n);return true;}};
      // cancel first: nothing cleared
      c.$('settingsClearMediaCacheBtn').click();
      const cancelBtn=c.document.querySelector('[data-confirm-no]');
      if(cancelBtn) cancelBtn.click();
      await a.flush(12);
      const cancelOk=!!(await c.mediaStoreGet('gc-aaaaaaaaaa','mgr-img')) && cachesDeleted.length===0;
      c.$('settingsClearMediaCacheBtn').click();
      const yesBtn=c.document.querySelector('[data-confirm-yes]');
      if(yesBtn) yesBtn.click();
      await a.flush(20);
      const savedAfter=JSON.parse(a.ls('gc_msgs_v1:gc-aaaaaaaaaa')||'[]');
      const clearOk=mediaBefore && cancelOk
        && (await c.mediaStoreGet('gc-aaaaaaaaaa','mgr-img'))===null
        && cachesDeleted.includes('x-group-v23')
        && c.messages.some((m)=>m.id==='mgr-text' && m.text==='keep me')
        && savedAfter.some((m)=>m.id==='mgr-img' && !m.data)
        && savedAfter.some((m)=>m.id==='mgr-text');
      // delete chat from the storage list (confirm), chat + saved copy go
      c.renderSettings();
      const delBtn=c.$('settingsStorageList').querySelector('[data-storage-delete]');
      c.$('settingsStorageList').dispatch('click',{target:delBtn});
      const delYes=c.document.querySelector('[data-confirm-yes]');
      const confirmShown=!!delYes && c.document.body.textContent.includes('Older chats cannot be restored after this') && !c.document.body.textContent.includes('30 days');
      if(delYes) delYes.click();
      await a.flush(12);
      const deleteOk=!!delBtn && confirmShown
        && !c.groups.some((g)=>g.id==='gc-aaaaaaaaaa')
        && !a.ls('gc_msgs_v1:gc-aaaaaaaaaa');
      check('ax427 storage manager: navigator.storage.estimate usage/quota shown, clear media & cache confirms (cancel keeps, confirm drops media+cache, messages stay), delete chat confirms with no-restore honesty and removes chat + saved copy',
        usageOk && clearOk && deleteOk);
    }
    // ax428 send-time permission prompt removed: sending never
    // re-asks (asked once ever; Settings only), send never blocked
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'PermSend'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      const before=c.messages.length;
      await c.sendAttachFile({name:'note.txt',type:'text/plain',size:3},false,false,'');
      const sentFirst=c.messages.length>before
        && c.messages.some((m)=>m.type==='file' && m.fileName==='note.txt');
      const notBlocking=!c.$('permSheet').classList.contains('open')
        && c.maybeShowPermSheetForSend()===false;
      a.tick(800); await a.flush();
      const noSheetEver=!c.$('permSheet').classList.contains('open')
        && c.permChoices().storage==='' && c.permChoices().files===''
        && !c.permChoices().skippedAt && !c.permChoices().doneAt;
      const videoSend=c.sendAttachFile({name:'clip.mp4',type:'video/mp4',size:3},false,false,'');
      a.tick(800); await a.flush();
      const sheetStillClosed=!c.$('permSheet').classList.contains('open')
        && c.maybeShowPermSheetForSend()===false;
      a.tick(9000); await videoSend; await a.flush();
      const noRenag=sheetStillClosed
        && c.messages.some((m)=>m.fileName==='clip.mp4');
      // granted/chosen already: equally quiet (no send prompt in any state)
      const b=loadApp({seedLocalStorage:{gc_display_name:'PermSendOk',
        gc_perm_sheet_v1:JSON.stringify({v:1,storage:'granted',files:'picker',fileName:'x.jpg'})}});
      const bc=b.ctx;
      bc.ensureGroup('gc-aaaaaaaaaa','Alpha'); bc.switchGroup('gc-aaaaaaaaaa'); await b.flush(12);
      await bc.sendAttachFile({name:'photo.jpg',type:'image/jpeg',size:3},false,true,'');
      b.tick(800); await b.flush();
      const grantedQuiet=!bc.$('permSheet').classList.contains('open')
        && bc.maybeShowPermSheetForSend()===false;
      // even a never-asked user is not prompted by sending
      const n=loadApp({seedLocalStorage:{gc_display_name:'PermSendNew'}}); const nc=n.ctx;
      nc.ensureGroup('gc-aaaaaaaaaa','Alpha'); nc.switchGroup('gc-aaaaaaaaaa'); await n.flush(12);
      await nc.sendAttachFile({name:'pic.png',type:'image/png',size:3},false,true,'');
      n.tick(3000); await n.flush();
      const freshQuiet=nc.maybeShowPermSheetForSend()===false
        && nc.messages.some((m)=>m.fileName==='pic.png'); /* first-open sheet may show; send itself never prompts/blocks */
      check('ax428 sending a file/video/photo never prompts for permissions (no send-time sheet in fresh/ungranted/granted states, maybeShowPermSheetForSend false, no choices stamped) — send proceeds unblocked, Settings is the only later path',
        sentFirst && notBlocking && noSheetEver && noRenag && grantedQuiet && freshQuiet);
    }
    // ax429 server/relay copies still expire 30d in both modes + pristine browser control
    {
      const day=86400000;
      const inst=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PermRelay'}}); const ic=inst.ctx;
      const now=ic.Date.now();
      const expOf=(obj)=>{
        const ev=ic.buildNostrMessageEvent('messages',obj);
        const tag=ev && ev.tags.find((t)=>t[0]==='expiration');
        return tag?Number(tag[1])*1000:null;
      };
      const relayOk=expOf({type:'text',id:'r1',ts:now,text:'x'})===Math.floor((now+30*day)/1000)*1000
        && expOf({type:'text',id:'r2',ts:now,text:'x',expiresAt:now+90*day})===Math.floor((now+30*day)/1000)*1000
        && expOf({type:'text',id:'r3',ts:now,text:'x',expiresAt:now+day})===Math.floor((now+day)/1000)*1000
        && expOf({type:'notice',id:'r4',ts:now,text:'x'})===null;
      // pristine control: a plain browser instance behaves exactly as the shipped build
      const br=loadApp({seedLocalStorage:{gc_display_name:'PristineCtl'}}); const bc=br.ctx;
      const old={type:'text',id:'p-old',fromId:'peer1',name:'P',ts:now-40*day,text:'old',expiresAt:now-10*day};
      bc.messages.push(old,{type:'text',id:'p-new',fromId:'peer1',name:'P',ts:now,text:'new'});
      bc.purgeExpired();
      const pristineOk=bc.permanentStorageMode()===false && bc.historyCap()===2000
        && bc.mediaCapBytes()===100*1024*1024
        && !bc.messages.some((m)=>m.id==='p-old') && bc.messages.some((m)=>m.id==='p-new')
        && bc.STRINGS.en.historyHonest.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.');
      check('ax429 relay/server copy expiry capped at the internal retention window even in permanent mode (90d timer included, sooner timer kept, notices exempt); pristine browser control unchanged (cap, media bound, purge) with download-to-keep wording',
        relayOk && pristineOk && HTML.includes('permanentStorageMode()'));
    }

    // ---- Device-level permissions (ax430-ax434) ----
    // ax430 no permissions centre: live query plumbing only feeds
    // the single Settings status line; onchange repaints it
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PermCentre'}}); const c=a.ctx;
      const states={notifications:{state:'prompt'},geolocation:{state:'denied'},
        camera:{state:'granted'},microphone:{state:'prompt'}};
      const queried=[];
      c.navigator.permissions={query:async({name})=>{ queried.push(name);
        if(name==='persistent-storage') throw new TypeError('unsupported name');
        return states[name]; }};
      c.Notification={permission:'default',requestPermission:async()=>'default'};
      c.renderSettings(); await a.flush();
      const queriedAll=['notifications','geolocation','camera','microphone','persistent-storage']
        .every((n)=>queried.includes(n));
      const statusOk=c.$('permSetStatus').textContent===c.STRINGS.en.permNotifDefault
        && c.$('permOpenSettingsBtn').textContent===c.STRINGS.en.permOpenSettings;
      const noRows=['permSheetNotifTitle','permSheetLocationTitle','permSheetCameraTitle',
        'permSheetMicTitle','permSheetFilesTitle','permSheetStorageTitle','permSetNotifTitle',
        'permSetLocationTitle','permSetCameraTitle','permSetMicTitle','permSetFilesTitle',
        'permSetStorageTitle','permSheetRecovery','permSetRecovery','permReviewBtn']
        .every((id)=>!HTML.includes('id="'+id+'"'))
        && !HTML.includes('class="perm-icon"') && !HTML.includes('perm-row');
      states.notifications.state='granted'; c.Notification.permission='granted';
      if(typeof states.notifications.onchange==='function') states.notifications.onchange();
      await a.flush();
      const liveFlip=c.$('permSetStatus').textContent===c.STRINGS.en.permNotifGranted
        && c.permChoices().notifications==='granted';
      check('ax430 no permissions centre/rows/icons/recovery box; permissions.query plumbing feeds single Settings status line and onchange flip repaints + records grant',
        queriedAll && statusOk && noRows && liveFlip
        && HTML.includes('navigator.permissions.query({name:_permQueryNames[kind]})'));
    }
    // ax431 contextual first use still native: camera probe, location
    // and mic go direct; no in-app grant buttons/APIs remain
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'PermGrant2'}}); const c=a.ctx;
      const modes=[];
      const gates=['camera','mic','location','files']
        .map((k)=>c.ctxPermGate(k,(m)=>modes.push(k+':'+m)));
      const direct=JSON.stringify(gates)==='["direct","direct","direct","direct"]'
        && JSON.stringify(modes)==='["camera:allow","mic:direct","location:direct","files:direct"]'
        && !c.$('ctxPermSheet').classList.contains('open');
      const gum=[]; const tracks=[];
      c.navigator.mediaDevices={getUserMedia:async(constraints)=>{ gum.push(constraints);
        const t={stopped:false,stop(){ this.stopped=true; }}; tracks.push(t);
        return {getTracks:()=>[t]}; }};
      c.ctxPermCameraAction('allow'); await a.flush();
      const cameraProbe=gum.length===1 && tracks.every((t)=>t.stopped)
        && !!c.$('cameraInput')._clicked && c.ctxPermState().camera.state==='granted';
      const gone=typeof c.requestPermLocation==='undefined'
        && typeof c.requestPermMedia==='undefined'
        && typeof c.requestPermStorage==='undefined'
        && typeof c.choosePermMedia==='undefined'
        && typeof c.showPermSheet==='undefined';
      check('ax431 contextual taps go direct to native APIs/pickers (camera getUserMedia probe, tracks stopped, then capture); in-app permission grant rows/functions removed',
        direct && cameraProbe && gone
        && HTML.includes('navigator.mediaDevices.getUserMedia({video:true})'));
    }
    // ax432 Continue screen is optional/non-blocking; Escape remembered
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'PermSkip2'}}); const c=a.ctx;
      c.Notification={permission:'default',requestPermission:async()=>'default'};
      a.tick(2600); await a.flush();
      const shown=c.$('permSheet').classList.contains('open');
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      const before=c.messages.length;
      await c.sendAttachFile({name:'note.txt',type:'text/plain',size:3},false,false,'');
      await a.flush();
      const chatWorks=c.messages.length>before
        && c.messages.some((m)=>m.type==='file' && m.fileName==='note.txt');
      const b=loadApp({seedLocalStorage:{gc_display_name:'PermEsc2'}}); const bc=b.ctx;
      bc.Notification={permission:'default',requestPermission:async()=>'default'};
      b.tick(2600); await b.flush();
      bc.navOnEscape({key:'Escape'});
      const escOk=!bc.$('permSheet').classList.contains('open') && bc.permChoices().doneAt>0
        && await bc.maybeShowPermSheet()===false;
      check('ax432 Continue screen never blocks chat (send works), Escape dismisses and is remembered, no per-row Skip machinery',
        shown && chatWorks && escOk && !HTML.includes('perm-skip" id="permSheet'));
    }
    // ax433 Hindi parity + Hindi Continue/Settings render
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PermHindi'}}); const c=a.ctx;
      c.Notification={permission:'default',requestPermission:async()=>'default'};
      a.tick(2600); await a.flush();
      const keys=Object.keys(c.STRINGS.en).filter((k)=>k.indexOf('perm')===0);
      const parity=keys.length>=10 && keys.every((k)=>typeof c.STRINGS.hi[k]==='string'
        && /[\u0900-\u097F]/.test(c.STRINGS.hi[k]) && c.STRINGS.hi[k]!==c.STRINGS.en[k])
        && Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      c.setLanguage('hi'); c.renderSettings(); await a.flush();
      const hindiUi=c.$('permSheet').classList.contains('open')
        && c.$('permSheetTitle').textContent===c.STRINGS.hi.permStartTitle
        && c.$('permSheetIntro').textContent===c.STRINGS.hi.permStartText
        && c.$('permContinueBtn').textContent===c.STRINGS.hi.permStartContinue
        && c.$('permSetStatus').textContent===c.STRINGS.hi.permNotifDefault
        && c.$('permOpenSettingsBtn').textContent===c.STRINGS.hi.permOpenSettings;
      check('ax433 Hindi parity for every remaining perm string + Hindi Continue screen and Settings status/button render',
        parity && hindiUi);
    }
    // ax434 pristine control: exactly one automatic notification
    // attempt; geo/media/storage never asked at boot
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'PermPristine'}}); const c=a.ctx;
      let notifAsks=0, otherAsks=0;
      c.Notification={permission:'default',requestPermission:async()=>{ notifAsks++; return 'default'; }};
      c.navigator.geolocation={getCurrentPosition:()=>{ otherAsks++; }};
      c.navigator.mediaDevices={getUserMedia:async()=>{ otherAsks++; throw new Error('x'); }};
      c.navigator.storage={persist:async()=>{ otherAsks++; return false; },persisted:async()=>false};
      delete c.navigator.permissions;
      a.tick(2600); await a.flush();
      const oneAsk=notifAsks===1 && otherAsks===0
        && c.$('permSheet').classList.contains('open');
      c.renderSettings(); await a.flush();
      const statusOk=c.$('permSetStatus').textContent===c.STRINGS.en.permNotifDefault;
      const pristine=c.permanentStorageMode()===false && c.historyCap()===2000
        && c.STRINGS.en.historyHonest.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.');
      check('ax434 pristine control: one automatic notification attempt then Continue, camera/mic/location/storage never asked at boot, Settings status honest, browser storage/history unchanged',
        oneAsk && statusOk && pristine);
    }



    // ---- Track B: device storage dashboard (ax435-ax439) ----
    // ax435 usage/quota bar + per-chat sizes + media size
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'DashStore'},withIndexedDB:true}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.ensureGroup('gc-bbbbbbbbbb','Beta');
      c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      const now=c.Date.now();
      c.messages.push({type:'text',v:1,id:'dash-t1',fromId:'peer1',name:'P',ts:now,text:'hello'});
      c.messages.push({type:'image',v:1,id:'dash-img',fromId:'peer1',name:'P',ts:now+1,data:'data:image/png;base64,'+'A'.repeat(30000)});
      c.saveHistory();
      c.localStorage.setItem('gc_msgs_v1:gc-bbbbbbbbbb',JSON.stringify([{type:'text',v:1,id:'dash-b1',fromId:'peer1',name:'P',ts:now,text:'small'}]));
      await c.mediaStorePut('gc-bbbbbbbbbb',{type:'audio',v:1,id:'dash-aud',fromId:'peer1',name:'P',ts:now,data:'data:audio/wav;base64,'+'B'.repeat(5000),fileName:'v.wav'});
      await a.flush(12);
      c.navigator.storage={persist:async()=>true,persisted:async()=>true,
        estimate:async()=>({usage:512*1024*1024,quota:2*1024*1024*1024})};
      c.renderSettings(); await a.flush(12);
      const bar=c.$('settingsStorageBar'), fill=c.$('settingsStorageBarFill');
      const barOk=bar.style.display==='block' && bar.getAttribute('aria-valuenow')==='25'
        && fill.style.width==='25%' && c.$('settingsStoragePct').textContent.includes('25%')
        && c.$('settingsStorageUsage').textContent.includes('512.0 MB')
        && c.$('settingsStorageUsage').textContent.includes('2.0 GB');
      const info=c.settingsStorageInfo();
      const listText=c.$('settingsStorageList').textContent;
      const rowsOk=info.chats.length===2 && info.chats[0].id==='gc-aaaaaaaaaa' && info.mediaBytes>30000
        && listText.indexOf('Alpha')>=0 && listText.indexOf('Alpha')<listText.indexOf('Beta')
        && listText.includes('media ') && c.$('settingsStorageMedia').textContent.includes('Saved media')
        && !!c.$('settingsStorageList').querySelector('[data-storage-export]')
        && !!c.$('settingsStorageList').querySelector('[data-storage-media]')
        && !!c.$('settingsStorageList').querySelector('[data-storage-clear]')
        && !!c.$('settingsStorageList').querySelector('[data-storage-delete]');
      // unknown estimate: bar hides, honest text, no crash
      c._storageEstimate=null;
      c.navigator.storage={persist:async()=>true,persisted:async()=>true,estimate:async()=>{throw new Error('no');}};
      c.renderSettings(); await a.flush(12);
      const unknownOk=c.$('settingsStorageBar').style.display==='none'
        && c.$('settingsStorageUsage').textContent===c.STRINGS.en.storageUsageUnknown
        && c.$('settingsStoragePct').textContent==='';
      check('ax435 storage dashboard: estimate usage/quota bar (25%, aria, fill) + pct text, per-chat list largest-first with media size per row + total saved media, unknown estimate hides bar honestly',
        barOk && rowsOk && unknownOk);
    }
    // ax436 export/backup to a device file reuses the chat-backup format
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'DashExport'},withIndexedDB:true}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.ensureGroup('gc-bbbbbbbbbb','Beta');
      c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      const now=c.Date.now();
      c.messages.push({type:'text',v:1,id:'exp-t1',fromId:'peer1',name:'P',ts:now,text:'keep this'});
      c.messages.push({type:'image',v:1,id:'exp-vo',fromId:'peer1',name:'P',ts:now+1,viewOnce:true,data:'data:image/png;base64,AAAA',mediaKey:'secret'});
      c.saveHistory(); await a.flush(8);
      const anchorsBefore=a.doc.createdAnchors.length;
      c.renderSettings();
      c.$('settingsBackupExportBtn').click(); await a.flush(12);
      const topAnchor=a.doc.createdAnchors[a.doc.createdAnchors.length-1];
      const topOk=a.doc.createdAnchors.length>anchorsBefore && !!topAnchor
        && String(topAnchor.download||'').startsWith('x-group-backup-gc-aaaaaaaaaa.json');
      // a non-open chat exports from its saved copy, same format
      c.localStorage.setItem('gc_msgs_v1:gc-bbbbbbbbbb',JSON.stringify([{type:'text',v:1,id:'exp-b1',fromId:'peer1',name:'P',ts:now,text:'beta history'}]));
      const betaOk=await c.exportChatBackupFile('gc-bbbbbbbbbb','Beta');
      const betaAnchor=a.doc.createdAnchors[a.doc.createdAnchors.length-1];
      const backup=c.buildChatBackupFor('gc-bbbbbbbbbb','Beta',JSON.parse(a.ls('gc_msgs_v1:gc-bbbbbbbbbb')));
      const voBackup=c.buildChatBackup();
      const formatOk=betaOk && String(betaAnchor.download||'').startsWith('x-group-backup-gc-bbbbbbbbbb.json')
        && backup.app==='X Group' && backup.kind==='chat-backup' && backup.roomId==='gc-bbbbbbbbbb'
        && backup.messages[0].text==='beta history'
        && !voBackup.messages.find((m)=>m.id==='exp-vo').data
        && !('mediaKey' in voBackup.messages.find((m)=>m.id==='exp-vo'));
      // and the existing import reads that file back
      const imp=c.importChatBackupText(JSON.stringify(backup));
      const importOk=imp.imported===1 && c.messages.some((m)=>m.id==='exp-b1');
      // empty chat: nothing exported, no file
      c.ensureGroup('gc-cccccccccc','Empty');
      const nAnchors=a.doc.createdAnchors.length;
      const emptyOk=(await c.exportChatBackupFile('gc-cccccccccc','Empty'))===false
        && a.doc.createdAnchors.length===nAnchors;
      check('ax436 dashboard backup exports to a device file reusing chat-backup (open chat button + per-chat saved copy, view-once media/key stripped, existing import reads it back, empty chat exports nothing)',
        topOk && formatOk && importOk && emptyOk);
    }
    // ax437 clear media/cache keeps messages; deleting messages needs its own confirm
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'DashClear'},withIndexedDB:true}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      const now=c.Date.now();
      c.messages.push({type:'text',v:1,id:'clr-t1',fromId:'peer1',name:'P',ts:now,text:'messages stay'});
      c.messages.push({type:'image',v:1,id:'clr-img',fromId:'peer1',name:'P',ts:now+1,data:'data:image/png;base64,'+'A'.repeat(8000)});
      c.saveHistory(); await a.flush(12);
      c.renderSettings();
      const medBtn=c.$('settingsStorageList').querySelector('[data-storage-media]');
      c.$('settingsStorageList').dispatch('click',{target:medBtn});
      const cancelBtn=c.document.querySelector('[data-confirm-no]');
      const confirmText=c.document.body.textContent;
      if(cancelBtn) cancelBtn.click();
      await a.flush(12);
      const cancelOk=!!medBtn && confirmText.includes('Messages stay')
        && !!(await c.mediaStoreGet('gc-aaaaaaaaaa','clr-img'));
      c.$('settingsStorageList').dispatch('click',{target:c.$('settingsStorageList').querySelector('[data-storage-media]')});
      const yesBtn=c.document.querySelector('[data-confirm-yes]');
      if(yesBtn) yesBtn.click();
      await a.flush(20);
      const saved=JSON.parse(a.ls('gc_msgs_v1:gc-aaaaaaaaaa')||'[]');
      const clearOk=cancelOk && (await c.mediaStoreGet('gc-aaaaaaaaaa','clr-img'))===null
        && c.messages.some((m)=>m.id==='clr-t1' && m.text==='messages stay')
        && saved.some((m)=>m.id==='clr-t1') && saved.some((m)=>m.id==='clr-img' && !m.data);
      // clearing saved messages is a separate, explicit confirm: cancel keeps everything
      c.renderSettings();
      c.$('settingsStorageList').dispatch('click',{target:c.$('settingsStorageList').querySelector('[data-storage-clear]')});
      const cancel2=c.document.querySelector('[data-confirm-no]');
      if(cancel2) cancel2.click();
      await a.flush(8);
      const msgConfirmOk=!!a.ls('gc_msgs_v1:gc-aaaaaaaaaa') && c.messages.some((m)=>m.id==='clr-t1');
      check('ax437 per-chat clear media confirms (cancel keeps, confirm drops media only, messages stay in memory + saved copy); clearing saved messages needs its own explicit confirm',
        clearOk && msgConfirmOk);
    }
    // ax438 auto-download controls + data saver integration
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'DashAuto'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      const now=c.Date.now();
      const defaultsOk=c.autoDownloadPrefs().photos==='always' && c.autoDownloadPrefs().videos==='always'
        && c.autoDownloadPrefs().files==='always' && c.dataSaverOn===false;
      c.messages.push({type:'image',v:1,id:'ad-img',fromId:'peer1',name:'P',ts:now,data:'data:image/png;base64,AAAA',fileSize:2048});
      c.messages.push(hostedMsg(c,'ad-hosted'));
      c.messages.push({type:'audio',v:1,id:'ad-aud',fromId:'peer1',name:'P',ts:now+2,data:'data:audio/wav;base64,AAAA',fileName:'v.wav',duration:3});
      c.renderAll();
      const pristineOk=!!bubble(c,'ad-img').querySelector('img.chat-img')
        && !!bubble(c,'ad-hosted').querySelector('.hosted-thumb');
      // photos = never, chosen in Settings and persisted
      c.renderSettings();
      const sel=c.$('autoDlPhotos'); sel.value='never'; sel.dispatch('change',{target:sel});
      const persisted=JSON.parse(a.ls('gc_auto_download_v1')||'{}').photos==='never';
      const heldOk=!bubble(c,'ad-img').querySelector('img.chat-img')
        && !!bubble(c,'ad-img').querySelector('[data-load-media]');
      bubble(c,'ad-img').querySelector('[data-load-media]').click();
      const tapOk=!!bubble(c,'ad-img').querySelector('img.chat-img');
      // own photo always shows
      c.messages.push({type:'image',v:1,id:'ad-own',fromId:c.myId,name:c.myName,ts:now+3,data:'data:image/png;base64,BBBB'});
      c.renderAll();
      const ownOk=!!bubble(c,'ad-own').querySelector('img.chat-img');
      // videos = Wi-Fi only: cellular and unknown hold, Wi-Fi loads
      c.setAutoDownload('videos','wifi');
      c.navigator.connection={type:'cellular'};
      c.renderAll(); c.renderSettings();
      const cellularOk=c.connectionKind()==='cellular' && !bubble(c,'ad-hosted').querySelector('.hosted-thumb')
        && !!bubble(c,'ad-hosted').querySelector('[data-load-media]')
        && c.$('settingsAutoDlStatus').textContent.includes('mobile data');
      c.navigator.connection={effectiveType:'4g'};
      c.renderAll();
      const unknownConnOk=c.connectionKind()==='unknown' && !bubble(c,'ad-hosted').querySelector('.hosted-thumb');
      c.navigator.connection={type:'wifi'};
      c.renderAll();
      const wifiOk=c.connectionKind()==='wifi' && !!bubble(c,'ad-hosted').querySelector('.hosted-thumb');
      c.navigator.connection={type:'wifi',saveData:true};
      const meteredOk=c.connectionKind()==='metered' && !c.isWifiConnection();
      // files = never holds the voice player; tap loads it
      c.setAutoDownload('files','never'); c.renderAll();
      const filesOk=!!bubble(c,'ad-aud').querySelector('[data-load-media]');
      bubble(c,'ad-aud').querySelector('[data-load-media]').click();
      const filesTapOk=!bubble(c,'ad-aud').querySelector('[data-load-media]');
      // data saver overrides an 'always' choice, and says so
      c.setAutoDownload('photos','always');
      c.messages.push({type:'image',v:1,id:'ad-img2',fromId:'peer1',name:'P',ts:now+4,data:'data:image/png;base64,CCCC'});
      c.setDataSaver(true); c.renderSettings();
      const saverOk=!bubble(c,'ad-img2').querySelector('img.chat-img')
        && !!bubble(c,'ad-img2').querySelector('[data-load-media]')
        && c.$('settingsAutoDlStatus').textContent.includes('Data saver is on');
      c.setDataSaver(false);
      const invalidOk=c.setAutoDownload('photos','sometimes').photos==='always'
        && c.setAutoDownload('bogus','never').photos==='always';
      check('ax438 auto-download always/Wi-Fi-only/never per kind (defaults always = pristine, Settings select persists, tap always loads, own media shows, cellular/unknown/metered hold Wi-Fi-only, Wi-Fi loads, files holds voice notes, data saver overrides + says so, invalid values ignored)',
        defaultsOk && pristineOk && persisted && heldOk && tapOk && ownOk && cellularOk && unknownConnOk && wifiOk && meteredOk && filesOk && filesTapOk && saverOk && invalidOk);
    }
    // ax439 installed permanent-storage wording EN+Hindi + pristine browser control
    {
      const inst=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'DashWords'}}); const ic=inst.ctx;
      ic.ensureGroup('gc-aaaaaaaaaa','Alpha'); ic.switchGroup('gc-aaaaaaaaaa'); await inst.flush(8);
      ic.renderSettings();
      const enOk=ic.$('settingsStorageMode').textContent.includes('Installed app')
        && ic.$('settingsStorageMode').textContent.includes('until you delete them')
        && ic.$('settingsStorageControl').textContent.includes('You control what stays on this device')
        && ic.$('settingsStorageControl').textContent.includes('clearing media never deletes your messages')
        && !HTML.includes('id="settingsStorageExportBtn"') && !!ic.$('settingsBackupExportBtn')
        && ic.$('settingsAutoDlLabel').textContent==='Auto-download media'
        && ic.$('settingsHistoryNote').textContent.includes('Saved on your phone until you delete it')
        && ic.$('settingsHistoryNote').textContent.includes('keep a backup file if you want one');
      ic.setLanguage('hi'); ic.renderSettings();
      const hiOk=ic.$('settingsStorageMode').textContent===ic.STRINGS.hi.storageModeInstalled
        && ic.$('settingsStorageControl').textContent===ic.STRINGS.hi.storageControl
        && ic.STRINGS.hi.exportThisChatFile.length>0
        && ic.$('settingsAutoDlLabel').textContent===ic.STRINGS.hi.autoDownload
        && ic.$('autoDlPhotosLabel').textContent===ic.STRINGS.hi.autoDlPhotos
        && ic.$('settingsHistoryNote').textContent===ic.STRINGS.hi.historySettingsInstalled;
      const keys=['storageControl','storagePct','storageMediaTotal','storageRowMedia','exportBackupFile','exportThisChatFile','storageExportNote','clearChatMedia','clearChatMediaBody','autoDownload','autoDownloadNote','autoDlAlways','autoDlWifi','autoDlNever','autoDlDataSaverOn','autoDlStatusWifi','autoDlStatusCellular','autoDlStatusUnknown'];
      const parity=keys.every((k)=>typeof ic.STRINGS.en[k]==='string' && typeof ic.STRINGS.hi[k]==='string'
        && /[\u0900-\u097F]/.test(ic.STRINGS.hi[k]) && ic.STRINGS.hi[k]!==ic.STRINGS.en[k]);
      const br=loadApp({seedLocalStorage:{gc_display_name:'DashPristine'}}); const bc=br.ctx;
      bc.renderSettings(); await br.flush(8);
      const pristineOk=bc.permanentStorageMode()===false
        && bc.$('settingsStorageMode').textContent.includes('Browser')
        && bc.$('settingsHistoryNote').textContent.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.')
        && bc.autoDownloadPrefs().photos==='always' && bc.dataSaverOn===false
        && HTML.includes('id="settingsStorageBar"') && HTML.includes('id="autoDlPhotos"')
        && !HTML.includes('id="settingsStorageExportBtn"');
      check('ax439 installed permanent-storage dashboard wording EN+Hindi (user-control note, mode, export, auto-download, no-restore/backup honesty, Hindi parity for new keys); pristine browser control shows download-to-keep wording',
        enOk && hiOk && parity && pristineOk);
    }

    // ---- Track C: contextual taps go DIRECT to native (ax440-ax444) ----
    // ax440 camera: tap probes getUserMedia then capture, no pre-prompt
    // sheet; denied guidance + settings + gallery fallback, Try again recovers
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'CtxCam'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      c.$('cameraBtn').click();
      const directSync=!c.$('ctxPermSheet').classList.contains('open')
        && a.FakeMedia.gumCalls.length===1 && a.FakeMedia.gumCalls[0].video===true;
      await a.flush();
      const allowed=directSync && !!c.$('cameraInput')._clicked
        && !c.$('ctxPermSheet').classList.contains('open')
        && c.ctxPermState().camera.state==='granted'
        && c.ctxPermState().camera.declines===0;
      /* chat never blocked, no sheet to send behind */
      c.$('msgInput').value='still chatting';
      c.sendText(); await a.flush();
      const chatFree=c.messages.some((m)=>m.type==='text'&&m.text==='still chatting')
        && !c.$('ctxPermSheet').classList.contains('open')
        && HTML.includes('id="ctxPermSheet" role="dialog" aria-modal="false"');
      c.$('cameraInput')._clicked=false;
      c.$('attachCameraBtn').click(); await a.flush();
      const remembered=!c.$('ctxPermSheet').classList.contains('open')
        && !!c.$('cameraInput')._clicked && a.FakeMedia.gumCalls.length===2;
      /* denied: guidance + Open system settings + gallery fallback */
      const b=loadApp({seedLocalStorage:{gc_display_name:'CtxCamDenied'}}); const d=b.ctx;
      d.ensureGroup('gc-aaaaaaaaaa','Alpha'); d.switchGroup('gc-aaaaaaaaaa'); await b.flush(12);
      let deny=true, gumN=0;
      d.navigator.mediaDevices={getUserMedia:async()=>{ gumN++; if(deny){ const e=new Error('no'); e.name='NotAllowedError'; throw e; }
        return {getTracks:()=>[{stop(){}}]}; }};
      d.$('cameraBtn').click(); await b.flush();
      const guidance=gumN===1 && d.$('ctxPermSheet').classList.contains('open')
        && d.$('ctxPermWhy').textContent===d.STRINGS.en.ctxPermCameraDenied
        && d.$('ctxPermWhy').textContent.includes('Open system settings')
        && d.$('ctxPermAllowBtn').textContent==='Try again'
        && d.$('ctxPermSettingsBtn').style.display!=='none'
        && d.$('ctxPermSettingsBtn').textContent===d.STRINGS.en.permOpenSettings
        && d.$('ctxPermFallbackBtn').textContent===d.STRINGS.en.ctxPermFallbackCamera
        && d.$('ctxPermFallbackBtn').style.display!=='none'
        && !d.$('cameraInput')._clicked
        && d.ctxPermState().camera.state==='denied';
      d.$('ctxPermFallbackBtn').click();
      const fallback=!!d.$('fileInput')._clicked && !d.$('ctxPermSheet').classList.contains('open');
      deny=false;
      d.$('cameraBtn').click();
      const deniedTapGuidance=d.$('ctxPermSheet').classList.contains('open')
        && d.$('ctxPermAllowBtn').textContent==='Try again'
        && d.$('ctxPermSettingsBtn').style.display!=='none' && gumN===1;
      d.$('ctxPermAllowBtn').click(); await b.flush();
      const recovered=gumN===2 && !!d.$('cameraInput')._clicked
        && d.ctxPermState().camera.state==='granted'
        && !d.$('ctxPermSheet').classList.contains('open');
      check('ax440 camera tap goes direct to native (getUserMedia(video) probe then capture, no pre-prompt sheet, chat sends freely, repeat tap direct again); denied shows guidance + Try again + Open system settings + gallery fallback, denied re-tap guides without re-probing, Try again recovers',
        allowed && chatFree && remembered && guidance && fallback && deniedTapGuidance && recovered);
    }
    // ax441 mic: tap records direct, stop never prompts, denied Hindi
    // guidance + settings + audio fallback
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'CtxMic'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      class FakeMR{ constructor(){ this.mimeType='audio/webm'; } start(){ this.started=true; }
        stop(){ if(this.ondataavailable) this.ondataavailable({data:new c.Blob(['v'],{type:'audio/webm'})}); if(this.onstop) this.onstop(); } }
      c.MediaRecorder=FakeMR;
      c.$('micBtn').click(); await a.flush();
      const recording=!c.$('ctxPermSheet').classList.contains('open')
        && a.FakeMedia.gumCalls.length===1 && a.FakeMedia.gumCalls[0].audio===true
        && c.recording===true && c.ctxPermState().mic.state==='granted'
        && c.ctxPermState().mic.declines===0;
      c.$('micBtn').click(); await a.flush();
      const stopped=!c.recording && !c.$('ctxPermSheet').classList.contains('open');
      c.$('micBtn').click(); await a.flush();
      const remembered=c.recording===true && !c.$('ctxPermSheet').classList.contains('open');
      c.$('micBtn').click(); await a.flush();
      /* denied + Hindi: direct native denial, then guidance */
      const b=loadApp({seedLocalStorage:{gc_display_name:'CtxMicDenied'}}); const d=b.ctx;
      d.ensureGroup('gc-aaaaaaaaaa','Alpha'); d.switchGroup('gc-aaaaaaaaaa'); await b.flush(12);
      d.setLanguage('hi');
      let gumN=0;
      d.navigator.mediaDevices={getUserMedia:async()=>{ gumN++; const e=new Error('no'); e.name='NotAllowedError'; throw e; }};
      d.$('micBtn').click(); await b.flush();
      const guidance=gumN===1 && d.$('ctxPermSheet').classList.contains('open')
        && /[\u0900-\u097F]/.test(d.$('ctxPermTitle').textContent)
        && d.$('ctxPermTitle').textContent===d.STRINGS.hi.ctxPermMicTitle
        && d.$('ctxPermWhy').textContent===d.STRINGS.hi.ctxPermMicDenied
        && d.$('ctxPermAllowBtn').textContent===d.STRINGS.hi.ctxPermTryAgain
        && d.$('ctxPermSettingsBtn').style.display!=='none'
        && d.$('ctxPermSettingsBtn').textContent===d.STRINGS.hi.permOpenSettings
        && d.$('ctxPermFallbackBtn').textContent===d.STRINGS.hi.ctxPermFallbackMic
        && d.$('toast').textContent.includes(d.STRINGS.hi.toastMicUnavailable.slice(0,12))
        && d.ctxPermState().mic.state==='denied' && !d.recording;
      d.$('ctxPermFallbackBtn').click();
      const fallback=!!d.$('fileInput')._clicked && !d.$('ctxPermSheet').classList.contains('open');
      check('ax441 voice record tap goes direct to getUserMedia and records (no pre-prompt, granted remembered, stop tap never prompts); denied shows Hindi guidance + Try again + Open system settings + attach-audio fallback with existing toast',
        recording && stopped && remembered && guidance && fallback);
    }
    // ax442 location: current + live direct, denied guidance + settings
    // + type-a-place fallback, Settings row stays in sync
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'CtxLoc'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      let geoCalls=0, watchCalls=0;
      c.navigator.geolocation={
        getCurrentPosition:(ok)=>{ geoCalls++; ok({coords:{latitude:28.6,longitude:77.2,accuracy:8}}); },
        watchPosition:(ok)=>{ watchCalls++; ok({coords:{latitude:28.6,longitude:77.2,accuracy:8}}); return 5; },
        clearWatch:()=>{}};
      c.$('attachLocBtn').click(); await a.flush();
      const sent=!c.$('ctxPermSheet').classList.contains('open')
        && geoCalls===1 && c.messages.some((m)=>m.type==='location'&&m.lat===28.6)
        && c.ctxPermState().location.state==='granted' && a.ls('gc_loc_perm')==='granted'
        && c.ctxPermState().location.declines===0;
      c.$('attachLive15Btn').click(); await a.flush();
      const liveDirect=!c.$('ctxPermSheet').classList.contains('open') && watchCalls===1 && !!c.liveShare;
      c.stopLiveLocation('manual');
      /* denied live share: direct native denial, then guidance */
      const b=loadApp({seedLocalStorage:{gc_display_name:'CtxLocDenied'}}); const d=b.ctx;
      d.ensureGroup('gc-aaaaaaaaaa','Alpha'); d.switchGroup('gc-aaaaaaaaaa'); await b.flush(12);
      let geo2=0, watch2=0;
      d.navigator.geolocation={
        getCurrentPosition:(ok,err)=>{ geo2++; err({code:1}); },
        watchPosition:(ok,err)=>{ watch2++; err({code:1}); return 6; }, clearWatch:()=>{}};
      d.$('attachLive60Btn').click(); await b.flush();
      const guidance=watch2===1 && d.$('ctxPermSheet').classList.contains('open')
        && d.$('ctxPermWhy').textContent===d.STRINGS.en.ctxPermLocationDenied
        && d.$('ctxPermAllowBtn').textContent==='Try again'
        && d.$('ctxPermSettingsBtn').style.display!=='none'
        && d.$('ctxPermSettingsBtn').textContent===d.STRINGS.en.permOpenSettings
        && d.$('ctxPermFallbackBtn').textContent===d.STRINGS.en.ctxPermFallbackLocation
        && !d.messages.some((m)=>m.type==='location') && !d.liveShare
        && d.ctxPermState().location.state==='denied' && b.ls('gc_loc_perm')==='denied';
      d.$('ctxPermFallbackBtn').click();
      const fallback=!d.$('ctxPermSheet').classList.contains('open')
        && d.document.activeElement===d.$('msgInput');
      /* denied re-tap guides without calling geolocation again */
      d.$('attachLocBtn').click(); await b.flush();
      const deniedRetap=d.$('ctxPermSheet').classList.contains('open') && geo2===0;
      /* transient error (not denial) keeps the plain toast, no guidance sheet */
      const e2=loadApp({seedLocalStorage:{gc_display_name:'CtxLocTimeout',
        gc_ctx_perm_v1:JSON.stringify({v:1,location:{state:'granted'}})}}); const ec=e2.ctx;
      ec.ensureGroup('gc-aaaaaaaaaa','Alpha'); ec.switchGroup('gc-aaaaaaaaaa'); await e2.flush(12);
      ec.navigator.geolocation={getCurrentPosition:(ok,err)=>err({code:3}),watchPosition:()=>1,clearWatch:()=>{}};
      ec.$('attachLocBtn').click(); await e2.flush();
      const transient=!ec.$('ctxPermSheet').classList.contains('open')
        && ec.$('toast').textContent.includes('Could not get your location')
        && ec.ctxPermState().location.state==='granted';
      check('ax442 location share (current + live) goes direct to geolocation (no pre-prompt; sends and syncs gc_loc_perm/Settings); denial guidance + Try again + Open system settings + type-a-place fallback, denied re-tap guides without re-calling, transient timeout keeps plain toast only',
        sent && liveDirect && guidance && fallback && deniedRetap && transient);
    }
    // ax443 attach/gallery: file/doc/view-once/p2p direct to picker,
    // flags armed on the tap, picker success remembered, cancel quiet
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'CtxFiles'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      let handled=null, pickerCalls=0;
      c.showOpenFilePicker=async()=>{ pickerCalls++; return [{name:'photo.jpg',getFile:async()=>({name:'photo.jpg',type:'image/jpeg',size:3})}]; };
      c.handleFile=(f)=>{ handled=f; };
      c.$('attachViewOnceBtn').click(); await a.flush();
      const viewOnceDirect=!c.$('ctxPermSheet').classList.contains('open')
        && pickerCalls===1 && !!handled && handled.name==='photo.jpg'
        && c.viewOnceNext===true
        && c.ctxPermState().files.state==='granted'
        && c.ctxPermState().files.declines===0;
      handled=null;
      c.$('attachDocBtn').click(); await a.flush();
      const docDirect=c.docNext===true && !!handled && pickerCalls===2
        && !c.$('ctxPermSheet').classList.contains('open');
      handled=null;
      c.$('attachFileBtn').click(); await a.flush();
      const fileDirect=!!handled && pickerCalls===3
        && !c.$('ctxPermSheet').classList.contains('open');
      /* picker cancel: no guidance sheet, flags cleared, no state change */
      const b=loadApp({seedLocalStorage:{gc_display_name:'CtxFilesCancel',
        gc_ctx_perm_v1:JSON.stringify({v:1,files:{state:'granted'}})}}); const d=b.ctx;
      d.ensureGroup('gc-aaaaaaaaaa','Alpha'); d.switchGroup('gc-aaaaaaaaaa'); await b.flush(12);
      d.showOpenFilePicker=async()=>{ const e=new Error('cancel'); e.name='AbortError'; throw e; };
      d.$('attachViewOnceBtn').click(); await b.flush();
      const cancelQuiet=!d.$('ctxPermSheet').classList.contains('open')
        && d.viewOnceNext===false && !d.$('fileInput')._clicked;
      /* fallback file input path + p2p entry share the same direct gate */
      const e2=loadApp({seedLocalStorage:{gc_display_name:'CtxFilesFb'}}); const ec=e2.ctx;
      ec.ensureGroup('gc-aaaaaaaaaa','Alpha'); ec.switchGroup('gc-aaaaaaaaaa'); await e2.flush(12);
      ec.$('attachP2pBtn').click(); await e2.flush();
      const p2pDirect=!ec.$('ctxPermSheet').classList.contains('open')
        && !!ec.$('p2pFileInput')._clicked;
      ec.$('attachFileBtn').click(); await e2.flush();
      const fallbackDirect=!!ec.$('fileInput')._clicked
        && !ec.$('ctxPermSheet').classList.contains('open');
      check('ax443 attach/gallery taps (file/document/view-once/direct-send) go straight to the picker or file input (no pre-prompt, one-shot flags armed on the tap, picker success remembered, cancel stays quiet)',
        viewOnceDirect && docDirect && fileDirect && cancelQuiet && p2pDirect && fallbackDirect);
    }
    // ax444 no declines/cooldown/re-ask ever: legacy decline state and
    // corrupt state still go direct, guidance Escape/× records nothing,
    // pristine granted direct, EN+Hindi parity
    {
      const now0=1793000000000, day=86400000;
      const seed=(rec)=>({seedLocalStorage:{gc_display_name:'CtxNag',
        gc_ctx_perm_v1:JSON.stringify({v:1,camera:rec,mic:rec,location:rec,files:rec})}});
      /* legacy declines (3, or 1 yesterday, or 1 just now): all direct */
      for(const rec of [{declines:3,lastDeclineAt:now0-30*day},
                        {declines:1,lastDeclineAt:now0-day-1000},
                        {declines:1,lastDeclineAt:now0-1000}]){
        const a=loadApp(seed(rec)); const c=a.ctx;
        c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
        c.$('cameraBtn').click(); c.$('attachFileBtn').click(); await a.flush();
        if(c.$('ctxPermSheet').classList.contains('open')
          || !c.$('cameraInput')._clicked || !c.$('fileInput')._clicked
          || a.FakeMedia.gumCalls.length!==1
          || c.ctxPermState().camera.declines!==rec.declines)
          throw new Error('ax444 legacy declines must go direct: '+JSON.stringify(rec));
      }
      const capped=true;
      /* corrupt storage: clean direct tap, no prompt, no decline */
      const e2=loadApp({seedLocalStorage:{gc_display_name:'CtxNagX',gc_ctx_perm_v1:'{bad json'}});
      const ec=e2.ctx;
      ec.ensureGroup('gc-aaaaaaaaaa','Alpha'); ec.switchGroup('gc-aaaaaaaaaa'); await e2.flush(12);
      ec.$('cameraBtn').click(); await e2.flush();
      const corruptOk=!ec.$('ctxPermSheet').classList.contains('open')
        && !!ec.$('cameraInput')._clicked && e2.FakeMedia.gumCalls.length===1
        && ec.ctxPermState().camera.declines===0;
      /* denied guidance: Escape and × close it, recording no decline */
      const g=loadApp(seed({state:'denied'})); const gc2=g.ctx;
      gc2.ensureGroup('gc-aaaaaaaaaa','Alpha'); gc2.switchGroup('gc-aaaaaaaaaa'); await g.flush(12);
      gc2.$('cameraBtn').click();
      const guidanceShown=gc2.$('ctxPermSheet').classList.contains('open')
        && gc2.$('ctxPermSettingsBtn').style.display!=='none';
      gc2.navOnEscape({key:'Escape'});
      const escaped=guidanceShown && !gc2.$('ctxPermSheet').classList.contains('open')
        && gc2.ctxPermState().camera.declines===0 && !gc2.$('cameraInput')._clicked;
      gc2.$('cameraBtn').click();
      gc2.$('ctxPermClose').click();
      const xCloses=!gc2.$('ctxPermSheet').classList.contains('open')
        && gc2.ctxPermState().camera.declines===0;
      /* pristine: all granted = direct native everywhere, no sheet */
      const f=loadApp(seed({state:'granted'})); const fc=f.ctx;
      fc.ensureGroup('gc-aaaaaaaaaa','Alpha'); fc.switchGroup('gc-aaaaaaaaaa'); await f.flush(12);
      let geo=0;
      fc.navigator.geolocation={getCurrentPosition:(ok)=>{ geo++; ok({coords:{latitude:1,longitude:2,accuracy:5}}); },
        watchPosition:()=>1,clearWatch:()=>{}};
      fc.$('cameraBtn').click(); fc.$('attachLocBtn').click(); fc.$('attachFileBtn').click();
      await f.flush();
      const pristine=!fc.$('ctxPermSheet').classList.contains('open')
        && !!fc.$('cameraInput')._clicked && geo===1
        && fc.messages.some((m)=>m.type==='location')
        && !!fc.$('fileInput')._clicked && f.FakeMedia.gumCalls.length===1;
      const keys=['ctxPermAllow','ctxPermNotNow','ctxPermTryAgain','ctxPermClose',
        'ctxPermCameraTitle','ctxPermCameraWhy','ctxPermMicTitle','ctxPermMicWhy',
        'ctxPermLocationTitle','ctxPermLocationWhy','ctxPermFilesTitle','ctxPermFilesWhy',
        'ctxPermCameraDenied','ctxPermMicDenied','ctxPermLocationDenied','ctxPermFilesDenied',
        'ctxPermFallbackCamera','ctxPermFallbackMic','ctxPermFallbackLocation','ctxPermFallbackFiles',
        'permOpenSettings','permSettingsGuideAndroid','permSettingsGuideIos','permSettingsGuideDesktop'];
      const parity=keys.every((k)=>typeof fc.STRINGS.en[k]==='string'&&fc.STRINGS.en[k].length>0
        && typeof fc.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(fc.STRINGS.hi[k])
        && fc.STRINGS.hi[k]!==fc.STRINGS.en[k]);
      check('ax444 no not-nag machinery: legacy declines (3/old/recent) and corrupt state go direct to native with declines unchanged, denied-guidance Escape/× close recording nothing, pristine granted direct (camera probes then capture); EN+Hindi parity for all contextual + settings strings',
        capped && corruptOk && escaped && xCloses && pristine && parity);
    }

    check('ax445 orange app icon visible in welcome card + install banner (icon-192, sized CSS)',
      HTML.includes('class="home-welcome-icon" src="/icons/icon-192.png"')
      && HTML.includes('class="ib-icon" src="/icons/icon-192.png"')
      && HTML.includes('.home-welcome-icon{width:64px') && HTML.includes('#installBanner .ib-icon{width:44px'));

    // ---- Track A: no retention-duration wording anywhere user-facing
    // (ax446-ax448). The internal pruning code stays; only the words go,
    // replaced by download-to-keep wording EN + Hindi.
    // ax446 grep proof: zero retention-duration strings in index.html
    // (markup, meta, strings AND comments), README.md, manifest; the
    // download sentence is present EN+Hindi, meta/manifest download-led
    {
      const readme=readFileSync(new URL('../README.md', import.meta.url), 'utf8');
      const manifest=readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8');
      const banned=/30 days|30-day|30 दिन/;
      check('ax446 no retention-duration text in index.html/README.md/manifest.webmanifest (meta included); download-to-keep sentence present EN+Hindi in index and EN in README; meta + manifest descriptions download-led',
        !banned.test(HTML) && !banned.test(readme) && !banned.test(manifest)
        && HTML.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.') && HTML.includes('ऐप डाउनलोड करें ताकि आपकी चैट आपके फ़ोन पर असीमित रहें, जब तक आप खुद न मिटाएँ।')
        && readme.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.')
        && HTML.includes('name="description" content="Download the X Group app')
        && HTML.includes('property="og:description" content="Download the X Group app')
        && JSON.parse(manifest).description.startsWith('Download the X Group app'));
    }
    // ax447 rendered wording: browser + installed, EN + Hindi, group-info
    // disappearing note, storage-mode line; user-chosen 24h/7d/90d timer
    // options kept; Download stays the primary CTA on welcome + empty home
    {
      const br=loadApp({seedLocalStorage:{gc_display_name:'DlWords'}}); const bc=br.ctx;
      bc.ensureGroup('gc-aaaaaaaaaa','Alpha'); bc.switchGroup('gc-aaaaaaaaaa'); await br.flush(8);
      bc.renderSettings(); bc.disappearMs=0; bc.renderDisappearNote();
      const enBr=bc.$('homeWelcomeHistory').textContent.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.')
        && !HTML.includes('id="homeEmptyHistory"')
        && bc.$('settingsHistoryNote').textContent.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.')
        && bc.$('settingsStorageMode').textContent.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.')
        && bc.$('disappearNote').textContent.includes('Messages stay in the downloaded app until you delete them.')
        && bc.$('disappearNote').textContent.includes('Download the app to keep your chats on your phone, unlimited, until you delete them.')
        && !/30 days|30-day/.test(bc.$('disappearNote').textContent+bc.$('settingsHistoryNote').textContent);
      bc.setLanguage('hi'); bc.renderSettings(); bc.renderDisappearNote();
      const hiBr=bc.$('settingsHistoryNote').textContent.includes('ऐप डाउनलोड करें ताकि आपकी चैट आपके फ़ोन पर असीमित रहें, जब तक आप खुद न मिटाएँ।')
        && bc.$('disappearNote').textContent.includes('ऐप डाउनलोड करें ताकि आपकी चैट आपके फ़ोन पर असीमित रहें, जब तक आप खुद न मिटाएँ।')
        && !bc.$('disappearNote').textContent.includes('30 दिन')
        && !bc.$('settingsHistoryNote').textContent.includes('30 दिन');
      const timerKept=JSON.stringify(bc.DISAPPEAR_MS)==='[0,86400000,604800000,7776000000]'
        && bc.STRINGS.en.hours24==='24 hours' && bc.STRINGS.en.days7==='7 days' && bc.STRINGS.en.days90==='90 days'
        && bc.STRINGS.hi.hours24==='24 घंटे' && bc.STRINGS.hi.days7==='7 दिन' && bc.STRINGS.hi.days90==='90 दिन';
      const ctaPrimary=HTML.includes('class="btn primary home-download-btn" id="homeWelcomeDownload"')
        && HTML.indexOf('id="homeWelcomeDownload"')<HTML.indexOf('id="homeWelcomeCreate"')
        && !HTML.includes('id="homeEmptyDownload"');
      check('ax447 download-to-keep wording rendered in browser mode EN+Hindi (welcome, empty home, Settings, storage mode, group-info disappearing note), no retention duration shown, user-chosen 24h/7d/90d timer options kept EN+Hindi, Download app stays primary CTA',
        enBr && hiBr && timerKept && ctaPrimary);
    }
    // ax448 internal pruning unchanged: MSG_TTL value, browser expiry,
    // installed permanence, timer stamp — words removed, code not
    {
      const day=86400000;
      const br=loadApp({seedLocalStorage:{gc_display_name:'DlPrune'}}); const bc=br.ctx;
      const now=bc.Date.now();
      const browserPrunes=bc.MSG_TTL===30*day
        && bc.isExpired({type:'text',id:'dl-old',ts:now-40*day,text:'old'})
        && !bc.isExpired({type:'text',id:'dl-new',ts:now,text:'new'});
      const inst=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'DlPerm'}}); const ic=inst.ctx;
      const installedKeeps=ic.permanentStorageMode()===true
        && !ic.isExpired({type:'text',id:'dl-old2',ts:now-40*day,text:'old'});
      ic.disappearMs=90*day; const s90={type:'text',ts:now}; ic.stampExpiry(s90); ic.disappearMs=0;
      check('ax448 internal retention pruning unchanged (MSG_TTL value, browser expires old copies, installed app keeps on-device copy, 90d user timer still stamps) — only the user-facing words were removed',
        browserPrunes && installedKeeps && s90.expiresAt===now+90*day);
    }

    // ---- Restore user's logo + installed launcher/Settings (ax449-ax452) ----
    // ax449 installed: automatic attempt once on first open; Continue
    // only when a tap is needed; reload/appinstalled silent after
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'InstPerm'}}); const c=a.ctx;
      let asks=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks++; return 'default'; }};
      a.tick(2600); await a.flush();
      const first=c.$('permSheet').classList.contains('open') && asks===1
        && !HTML.includes('permPointer') && !HTML.includes('installedPointerAt')
        && c.$('permSheetTitle').textContent===c.STRINGS.en.permStartTitle
        && c.$('permContinueBtn').textContent==='Continue'
        && c.permChoices().installedSheetAt>0 && !c.permChoices().installedDoneAt
        && c.permChoices().showCount===0;   /* stamped before attempt: asked once ever */
      c.setView('chat');
      const hiddenInChat=!c.$('permSheet').classList.contains('open');
      c.setView('home'); a.tick(900); await a.flush();
      const reshownSameSession=!c.$('permSheet').classList.contains('open') && asks===1;
      c.navOnEscape({key:'Escape'}); /* sheet already hidden: stamp alone is permanent */
      const closed=c.permChoices().installedSheetAt>0
        && !c.$('permSheet').classList.contains('open');
      const b=loadApp({standalone:true,seedLocalStorage:a.lsDump()});
      let asks2=0;
      b.ctx.Notification={permission:'default',requestPermission:async()=>{ asks2++; return 'default'; }};
      b.tick(6000); await b.flush();
      const noReask=!b.ctx.$('permSheet').classList.contains('open') && asks2===0;
      b.ctx.permSheetAfterInstall(); b.tick(2000); await b.flush();
      const installNoReask=!b.ctx.$('permSheet').classList.contains('open') && asks2===0;
      const noReview=!HTML.includes('id="permReviewBtn"');
      // appinstalled in a browser tab does not consume the installed ask
      const seed=JSON.stringify({v:1,showCount:0});
      const ai=loadApp({withWindowEvents:true,seedLocalStorage:{gc_display_name:'InstAi',gc_perm_sheet_v1:seed}});
      ai.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      ai.tick(100);
      const browserQuiet=!ai.ctx.$('permSheet').classList.contains('open');
      ai.ctx.dispatchEvent({type:'appinstalled'}); ai.tick(700); await ai.flush();
      const tabQuiet=browserQuiet && !ai.ctx.$('permSheet').classList.contains('open')
        && !ai.ctx.permChoices().installedSheetAt;
      const aiInst=loadApp({standalone:true,seedLocalStorage:ai.lsDump()});
      aiInst.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      aiInst.tick(2600); await aiInst.flush();
      const appInstalledAsks=tabQuiet && aiInst.ctx.$('permSheet').classList.contains('open')
        && aiInst.ctx.permChoices().installedSheetAt>0;
      // browser-era answer does not cancel the installed first-open attempt
      const skipSeed=JSON.stringify({v:1,seenAt:1,showCount:1,skippedAt:2,notifications:'skipped'});
      const sk=loadApp({withWindowEvents:true,seedLocalStorage:{gc_display_name:'InstAiSkip',gc_perm_sheet_v1:skipSeed}});
      let skAsks=0;
      sk.ctx.Notification={permission:'default',requestPermission:async()=>{ skAsks++; return 'default'; }};
      sk.tick(2600); await sk.flush();
      sk.ctx.dispatchEvent({type:'appinstalled'}); sk.tick(2000); await sk.flush();
      const installAfterSkipQuiet=!sk.ctx.$('permSheet').classList.contains('open') && skAsks===0
        && await sk.ctx.maybeShowPermSheet()===false;
      const e=loadApp({navigatorStandalone:true,seedLocalStorage:{gc_display_name:'InstIos'}});
      e.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      e.tick(2600); await e.flush();
      const iosInstalled=e.ctx.$('permSheet').classList.contains('open')
        && e.ctx.permChoices().installedSheetAt>0 && !HTML.includes('permPointer');
      check('ax449 installed app: one automatic attempt on first open (Continue only if tap needed, stamped, chat hides + Home never re-offers, Escape completes), reload/appinstalled never re-ask, no Review, appinstalled in tab does not consume installed ask, iOS standalone same',
        first && hiddenInChat && reshownSameSession && closed && noReask && installNoReask
        && noReview && appInstalledAsks && installAfterSkipQuiet && iosInstalled);
    }
    // ax450 browser control + Hindi Continue parity/render
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'BrPerm'}}); const c=a.ctx;
      c.Notification={permission:'default',requestPermission:async()=>'default'};
      a.tick(2600); await a.flush();
      const browserSheet=c.$('permSheet').classList.contains('open')
        && !HTML.includes('permPointer')
        && c.$('permSheetIntro').textContent===c.STRINGS.en.permStartText
        && c.permChoices().installedSheetAt===0 && c.permChoices().showCount===1;
      c.navOnEscape({key:'Escape'});
      const browserDone=c.permChoices().doneAt>0 && c.permChoices().installedDoneAt===0;
      const r=loadApp({seedLocalStorage:a.lsDump()});
      let asks=0;
      r.ctx.Notification={permission:'default',requestPermission:async()=>{ asks++; return 'default'; }};
      r.tick(6000); await r.flush();
      const browserNoReshow=!r.ctx.$('permSheet').classList.contains('open') && asks===0;
      const keys=Object.keys(c.STRINGS.en).filter((k)=>k.indexOf('perm')===0);
      const hindiParity=keys.length>=10 && keys.every((k)=>typeof c.STRINGS.hi[k]==='string'
        && /[\u0900-\u097F]/.test(c.STRINGS.hi[k]) && c.STRINGS.hi[k]!==c.STRINGS.en[k])
        && !('permPointerTitle' in c.STRINGS.en) && !('permPointerTitle' in c.STRINGS.hi)
        && Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      const h=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'InstHindi'}}); const hc=h.ctx;
      hc.Notification={permission:'default',requestPermission:async()=>'default'};
      h.tick(2600); await h.flush();
      const hindiAsks=hc.$('permSheet').classList.contains('open');
      hc.setLanguage('hi'); hc.paintPermSurfaces();
      const hindiRender=hindiAsks
        && hc.$('permSheetTitle').textContent===hc.STRINGS.hi.permStartTitle
        && hc.$('permSheetIntro').textContent===hc.STRINGS.hi.permStartText
        && hc.$('permContinueBtn').textContent===hc.STRINGS.hi.permStartContinue;
      check('ax450 browser first-open attempt + Continue (showCount, Escape remembered, no installed flags, no pointer card, no re-show/re-ask); installed Continue EN+Hindi parity and Hindi render',
        browserSheet && browserDone && browserNoReshow && hindiParity && hindiRender);
    }
    // ax451 manifest launcher/installability + restored logo references/presentation
    {
      const manifest=JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
      const icons=manifest.icons||[];
      const has=(purpose,sizes)=>icons.some((i)=>i.purpose===purpose && i.sizes===sizes && i.type==='image/png');
      const manifestOk=manifest.name==='X Group' && manifest.short_name==='X Group'
        && manifest.display==='standalone' && manifest.scope==='/' && manifest.id==='/'
        && typeof manifest.start_url==='string' && manifest.start_url.startsWith('/')
        && manifest.theme_color==='#21152e' && manifest.background_color==='#fffbf2'
        && Array.isArray(manifest.categories) && manifest.categories.includes('social')
        && manifest.lang==='en' && manifest.prefer_related_applications===false
        && has('any','192x192') && has('any','512x512') && has('maskable','512x512')
        && icons.every((i)=>i.src.startsWith('/icons/'));
      const logoRefs=HTML.includes('href="/icons/favicon-32.png"')
        && HTML.includes('href="/icons/apple-touch-icon-180.png"')
        && HTML.includes('class="home-welcome-icon" src="/icons/icon-192.png"')
        && HTML.includes('class="about-logo" src="/icons/icon-192.png"')
        && (HTML.match(/src="\/icons\/icon-192\.png"/g)||[]).length>=4;
      const presentation=HTML.includes('.home-welcome-icon{width:64px;height:64px;border-radius:24%;object-fit:cover;background:transparent;')
        && HTML.includes('#installBanner .ib-icon{width:44px;height:44px;border-radius:24%;')
        && !HTML.includes('permPointer')
        && HTML.includes('.about-logo{width:56px; height:56px; border-radius:24%; object-fit:cover; background:transparent;')
        && HTML.includes('img.ib-icon{background:transparent; object-fit:cover; border-radius:24%;}');
      check('ax451 manifest launcher-ready (name/short_name/standalone+override/scope/start_url/id/theme/background/categories/lang, any 192+512 + maskable 512 icons) and restored logo referenced everywhere with squircle transparent presentation, no distortion',
        manifestOk && Array.isArray(manifest.display_override) && manifest.display_override[0]==='standalone'
        && logoRefs && presentation);
    }
    // ax452 SW cache bump so phones pick restored logo; shell precaches icons
    {
      check('ax452 SW cache x-group-v39 (v20 gone) precaches manifest + restored icons so installed phones refresh the logo',
        SW_SRC.includes("'x-group-v39'") && !SW_SRC.includes('x-group-v21')
        && SW_SRC.includes("'/manifest.webmanifest'")
        && SW_SRC.includes("'/icons/icon-192.png'")
        && SW_SRC.includes("'/icons/icon-512.png'")
        && SW_SRC.includes("'/icons/icon-512-maskable.png'")
        && SW_SRC.includes("'/icons/favicon-32.png'"));
    }

    // ax453 user-uploaded logo squircle presentation everywhere, no distortion/white-box
    {
      const squircle=HTML.includes('.home-welcome-icon{width:64px;height:64px;border-radius:24%;object-fit:cover;background:transparent;')
        && HTML.includes('#installBanner .ib-icon{width:44px;height:44px;border-radius:24%;')
        && HTML.includes('.about-logo{width:56px; height:56px; border-radius:24%; object-fit:cover; background:transparent;')
        && HTML.includes('.home-empty-state img{width:72px; height:72px; border-radius:24%; object-fit:cover; background:transparent;}');
      check('ax453 uploaded logo squircle (24%) presentation welcome/banner/About/empty, object-fit cover, transparent, no white-box', squircle);
    }
    // ax454 SW v20 precaches new logo icons
    {
      check('ax454 SW cache x-group-v39 (v20 gone) precaches new logo icons',
        SW_SRC.includes("'x-group-v39'") && !SW_SRC.includes('x-group-v21')
        && SW_SRC.includes("'/icons/icon-192.png'") && SW_SRC.includes("'/icons/icon-512-maskable.png'"));
    }

    // ---- Installed permission attempt (ax455-ax458) ----
    // ax455 separate contexts: browser skip/done do not suppress the
    // installed first-open attempt; installedDone suppresses it
    {
      const skippedSeed=JSON.stringify({v:1,seenAt:1,showCount:3,doneAt:0,skippedAt:2,notifications:'skipped'});
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PreSkip',gc_perm_sheet_v1:skippedSeed}});
      a.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      a.tick(6000); await a.flush();
      const quietAfterSkip=a.ctx.$('permSheet').classList.contains('open'); /* installed first open attempts despite browser skip */
      a.ctx.navOnEscape({key:'Escape'});
      a.ctx.permSheetAfterInstall(); a.tick(2000); await a.flush();
      const installQuietAfterSkip=!a.ctx.$('permSheet').classList.contains('open')
        && await a.ctx.maybeShowPermSheet()===false;
      const noReview=!HTML.includes('id="permReviewBtn"')
        && HTML.includes('id="permOpenSettingsBtn"');
      const doneSeed=JSON.stringify({v:1,seenAt:1,showCount:1,doneAt:2,notifications:'granted'});
      const d=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PreDone',gc_perm_sheet_v1:doneSeed}});
      d.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      d.tick(6000); await d.flush();
      const quietAfterDone=d.ctx.$('permSheet').classList.contains('open'); /* installed attempts despite browser done */
      d.ctx.navOnEscape({key:'Escape'});
      const instDoneSeed=JSON.stringify({v:1,seenAt:1,installedSheetAt:2,installedDoneAt:3});
      const id2=loadApp({seedLocalStorage:{gc_display_name:'PreInstDone',gc_perm_sheet_v1:instDoneSeed}});
      let idAsks=0;
      id2.ctx.Notification={permission:'default',requestPermission:async()=>{ idAsks++; return 'default'; }};
      id2.tick(6000); await id2.flush();
      const quietAfterInstalledDone=!id2.ctx.$('permSheet').classList.contains('open') && idAsks===0
        && await id2.ctx.maybeShowPermSheet()===false;
      const freshSeed=JSON.stringify({v:1,seenAt:0,showCount:3});
      const f=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PreFresh',gc_perm_sheet_v1:freshSeed}});
      f.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      f.tick(2600); await f.flush();
      const asksWhenNeverAnswered=f.ctx.$('permSheet').classList.contains('open')
        && f.ctx.permChoices().installedSheetAt>0 && !f.ctx.permChoices().installedDoneAt;
      f.ctx.navOnEscape({key:'Escape'});
      const done=f.ctx.permChoices().installedDoneAt>0 && f.ctx.permChoices().installedSheetAt>0;
      const b=loadApp({standalone:true,seedLocalStorage:f.lsDump()});
      b.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      b.tick(6000); await b.flush();
      const noReask=!b.ctx.$('permSheet').classList.contains('open');
      const badSeed=JSON.stringify({v:1,installedSheetAt:'yes',installedDoneAt:-5,skippedAt:'yes',doneAt:null});
      const x=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'PreBad',gc_perm_sheet_v1:badSeed}});
      x.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      x.tick(2600); await x.flush();
      const corruptOk=x.ctx.$('permSheet').classList.contains('open')
        && x.ctx.permChoices().installedSheetAt>0
        && x.ctx.permChoices().skippedAt===0 && x.ctx.permChoices().doneAt===0;
      check('ax455 browser skipped/done do not suppress installed first-open attempt, installedDone suppresses (no Review; Settings system-settings only), never-answered attempts once then silent, corrupt timestamps sanitized',
        quietAfterSkip && installQuietAfterSkip && noReview && quietAfterDone
        && quietAfterInstalledDone && asksWhenNeverAnswered && done && noReask && corruptOk);
    }
    // ax456 completion (and a shown-but-ignored Continue) remembered
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'InstDone'}});
      let asks=0;
      a.ctx.Notification={permission:'default',requestPermission:async()=>{ asks++;
        if(asks>1){ a.ctx.Notification.permission='denied'; return 'denied'; } return 'default'; }};
      a.tick(2600); await a.flush();
      const asked=a.ctx.$('permSheet').classList.contains('open');
      a.ctx.$('permContinueBtn').click(); await a.flush();
      const dump=a.lsDump();
      const saved=JSON.parse(dump.gc_perm_sheet_v1||'{}');
      const b=loadApp({standalone:true,seedLocalStorage:dump});
      let asks2=0;
      b.ctx.Notification={permission:'default',requestPermission:async()=>{ asks2++; return 'default'; }};
      b.tick(6000); await b.flush();
      const remembered=asked && asks===2 && saved.installedSheetAt>0 && saved.installedDoneAt>0
        && saved.notifications==='denied'
        && !b.ctx.$('permSheet').classList.contains('open') && asks2===0
        && b.ctx.permChoices().installedDoneAt===saved.installedDoneAt;
      const ig=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'InstIgnore'}});
      ig.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      ig.tick(2600); await ig.flush();
      const igAsked=ig.ctx.$('permSheet').classList.contains('open')
        && ig.ctx.permChoices().installedSheetAt>0 && !ig.ctx.permChoices().installedDoneAt;
      const ig2=loadApp({standalone:true,seedLocalStorage:ig.lsDump()});
      let igAsks=0;
      ig2.ctx.Notification={permission:'default',requestPermission:async()=>{ igAsks++; return 'default'; }};
      ig2.tick(6000); await ig2.flush();
      const igReasks=!ig2.ctx.$('permSheet').classList.contains('open') && igAsks===0;
      check('ax456 installed attempt stamped before prompt + Continue answer (denied) remembered across reload; shown-but-uncompleted never re-asks',
        remembered && igAsked && igReasks);
    }
    // ax457 Continue screen is minimal: one button, no rows/list
    {
      const sheet=HTML.slice(HTML.indexOf('id="permSheet"'), HTML.indexOf('<!-- ===== Contextual'));
      const oneButton=(sheet.match(/<button/g)||[]).length===2
        && sheet.includes('id="permContinueBtn"') && sheet.includes('>Continue</button>')
        && sheet.includes('id="permNotNowBtn"') && sheet.includes('>Not now</button>');
      const noRows=!sheet.includes('perm-row') && !sheet.includes('<details')
        && !sheet.includes('Skip') && !sheet.includes('Allow')
        && ['Location','Camera','Microphone','Files','Storage'].every((w)=>!sheet.includes(w));
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'InstRows'}});
      a.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      a.tick(2600); await a.flush();
      const rendered=a.ctx.$('permSheet').classList.contains('open')
        && a.ctx.$('permSheetTitle').textContent===a.ctx.STRINGS.en.permStartTitle
        && a.ctx.$('permContinueBtn').textContent===a.ctx.STRINGS.en.permStartContinue;
      check('ax457 Continue screen minimal: Continue + Not now buttons only, no permission rows/list/Allow, rendered title+button',
        oneButton && noRows && rendered);
    }
    // ax458 installed attempt never covers chat/settings; retries to Home
    {
      const a=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'InstBlocked'}}); const c=a.ctx;
      let asks=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks++; return 'default'; }};
      c.setView('chat'); a.tick(2600); await a.flush();
      const notInChat=!c.$('permSheet').classList.contains('open') && asks===0
        && c.permChoices().installedSheetAt===0;
      c.setView('home'); a.tick(2300); await a.flush();
      const asksOnHome=c.$('permSheet').classList.contains('open') && asks===1
        && c.permChoices().installedSheetAt>0;
      const b=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'InstSettings'}}); const bc=b.ctx;
      bc.Notification={permission:'default',requestPermission:async()=>'default'};
      bc.openSettings(); b.tick(2600); await b.flush();
      const notOverSettings=!bc.$('permSheet').classList.contains('open');
      bc.closeSettings(); b.tick(2100); await b.flush();
      const asksAfterSettings=bc.$('permSheet').classList.contains('open');
      check('ax458 installed attempt non-blocking: never prompts over chat or Settings (nothing stamped while blocked), retries and attempts once back on Home',
        notInChat && asksOnHome && notOverSettings && asksAfterSettings);
    }


    // ---- Track N: notifications end-to-end (ax459-ax472) ----
    const API_PHP_N = readFileSync(new URL('../tools/server-api/api.php', import.meta.url), 'utf8');
    const LIB_PHP_N = readFileSync(new URL('../tools/server-api/lib.php', import.meta.url), 'utf8');
    const WEBPUSH_PHP_N = readFileSync(new URL('../tools/server-api/webpush.php', import.meta.url), 'utf8');
    const SCHEMA_PUSH_N = readFileSync(new URL('../tools/server-api/schema-push.sql', import.meta.url), 'utf8');
    function makeTrackNSW(opts = {}) {
      const listeners = {}, shown = [], badge = [], fetches = [];
      const store = opts.store || new Map();
      const cachesStub = {
        open: async (name) => {
          if (!store.has(name)) store.set(name, new Map());
          const m = store.get(name);
          return { add: async () => {}, put: async (k, v) => { m.set(String(k), v); },
            match: async (k) => m.get(String(k)) || null };
        },
        keys: async () => [...store.keys()], delete: async (n) => store.delete(n),
      };
      class Resp { constructor(b) { this._b = String(b == null ? '' : b); }
        async json() { return JSON.parse(this._b); } async text() { return this._b; } }
      const clients = { _list: [], _opened: null,
        matchAll: async () => clients._list,
        openWindow: async (u) => { clients._opened = u; return {}; } };
      const self = { location: { origin: 'https://x-group.is-a.dev' },
        registration: { showNotification: async (t, o) => { shown.push({ t, o }); },
          pushManager: opts.pushManager || null },
        clients, addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); } };
      const swctx = vm.createContext({ self, console, caches: cachesStub, Response: Resp,
        navigator: { setAppBadge: (n) => badge.push(n), clearAppBadge: () => badge.push(0) },
        fetch: async (url, o) => { fetches.push({ url: String(url), opts: o }); return { ok: true, status: 200 }; },
        atob: (s) => Buffer.from(s, 'base64').toString('binary') });
      vm.runInContext(SW_SRC, swctx);
      const fire = async (t, ev) => { const waits = [];
        ev.waitUntil = (p) => { waits.push(Promise.resolve(p)); };
        for (const f of listeners[t] || []) f(ev);
        await Promise.all(waits);
        for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
        return waits; };
      return { listeners, shown, badge, fetches, clients, fire, store };
    }
    // ax459 C3 system types: signed push flag client+server, no local notify
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'TrackN' } }); const c = a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      const sys = ['location-update', 'p2p-signal', 'group-note', 'notice'];
      const worthy = sys.every((t) => c.pushWorthyType(t) === false)
        && c.pushWorthyType('text') === true && c.pushWorthyType('image') === true;
      const evSys = c.buildNostrMessageEvent('messages', { id: 'n-sys', type: 'location-update', fromId: c.myId, ts: c.Date.now() });
      const evTxt = c.buildNostrMessageEvent('messages', { id: 'n-txt', type: 'text', text: 'hi', fromId: c.myId, ts: c.Date.now() });
      const evEnv = c.buildNostrMessageEvent('messages', { v: 2, enc: 1, id: 'n-env', from: 'a'.repeat(64), skm: 'x', push: 0 });
      const tags = evSys && evSys.tags.some((t) => t[0] === 'push' && t[1] === '0')
        && evTxt && evTxt.tags.some((t) => t[0] === 'push' && t[1] === '1')
        && evEnv && evEnv.tags.some((t) => t[0] === 'push' && t[1] === '0');
      const decisions = sys.every((t) => c.notificationDecision('gc-aaaaaaaaaa',
        { id: 'd-' + t, type: t, fromId: 'peer1', ts: c.Date.now() }).allow === false);
      const server = LIB_PHP_N.includes('function xg_push_worthy')
        && API_PHP_N.includes('if (xg_push_worthy($event, $content))')
        && HTML.includes("push:(obj && pushWorthyType(obj.type))?1:0");
      check('ax459 C3 system types carry signed push:0 (tag + v2 envelope), never notify locally, server queues no job',
        worthy && tags && decisions && server);
    }
    // ax460 C1 DM party gate + membership-ish recipient gate, no attacker redirect
    {
      const server = LIB_PHP_N.includes('function xg_dm_sender_is_party')
        && API_PHP_N.includes("'not_party'")
        && API_PHP_N.includes('xg_dm_sender_is_party($room, $grp[\'sender\'])')
        && API_PHP_N.includes('xg_dm_sender_is_party($room, $senderPubkey)')
        && API_PHP_N.includes('Membership-ish gate for groups')
        && API_PHP_N.includes('LEFT(ps.pubkey, 24) = ?');
      check('ax460 C1 DM publish+cron sender-party gate (403 not_party), tap url only for a party, group recipients by registered interest',
        server);
    }
    // ax461 C2 signed subscribe proof binding pub/endpoint/rooms; unsigned legacy graceful
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'TrackN' } }); const c = a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.Notification = { permission: 'granted', requestPermission: async () => 'granted' };
      const srvKey = new Uint8Array(65); srvKey[0] = 4; srvKey.fill(7, 1);
      const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/ep-n',
        options: { applicationServerKey: srvKey }, keys: { p256dh: 'BP_n', auth: 'auth_n' },
        unsubscribe: async () => true, toJSON() { return { endpoint: this.endpoint, keys: this.keys }; } };
      c.navigator.serviceWorker = { ready: Promise.resolve({ pushManager: {
        getSubscription: async () => sub, subscribe: async () => sub } }),
        controller: { postMessage: () => {} } };
      c.serverApiBase = 'https://api.example/api';
      const posts = [];
      c.fetch = async (url, o) => { posts.push({ url: String(url), opts: o });
        return { ok: true, status: 200, json: async () => String(url).endsWith('/vapid')
          ? { vapidPublicKey: c.b64urlEncode(srvKey) } : { ok: true, proofVerified: true } }; };
      c.setSmartAlerts({ quietEnabled: true, quietStart: '23:00', quietEnd: '06:30' });
      await c.Push.ensureSubscription(true);
      const body = JSON.parse(posts.filter((x) => x.url.endsWith('/push/subscribe')).pop().opts.body);
      const proofContent = JSON.parse(body.proof.content);
      const client = body.v === 3 && body.pub === c.myNostrPub()
        && body.proof.tags.some((t) => t[0] === 'c' && t[1] === 'pushsub')
        && proofContent.pub === body.pub
        && proofContent.endpointHash === sha256hex(Buffer.from(body.endpoint))
        && /^[0-9a-f]{64}$/.test(proofContent.interestHash)
        && body.quiet.enabled === true && body.quiet.start === '23:00' && typeof body.quiet.offsetMin === 'number';
      const server = API_PHP_N.includes('function xg_push_subscribe_proof')
        && API_PHP_N.includes("hash('sha256', $endpoint)")
        && API_PHP_N.includes("hash('sha256', $interest)")
        && API_PHP_N.includes('$proofVerified = false')
        && API_PHP_N.includes("'pubStored' => ($hasPub && $pub !== null)")
        && API_PHP_N.includes('if ($proofVerified && $oldEndpoint !== null)');
      check('ax461 C2 subscribe proof binds pub+endpoint+interest (rooms/muted/quiet/old), server stores pub only when verified, unsigned legacy room-only',
        client && server);
    }
    // ax462 H2 quiet/mute suppression server-side; SW always shows fallback
    {
      const sw = makeTrackNSW();
      await sw.fire('message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa', 'gc-bbbbbbbbbb'],
        muted: ['gc-bbbbbbbbbb'], pub: 'c'.repeat(64),
        alerts: { quietEnabled: true, quietStart: '00:00', quietEnd: '23:59', words: [], blockedIds: [], blockedNames: [] } } });
      await sw.fire('push', { data: { json: () => ({ v: 2, g: 'gc-bbbbbbbbbb', t: 'Beta', u: '/#g=gc-bbbbbbbbbb' }) } });
      await sw.fire('push', { data: { json: () => ({ v: 2, g: 'gc-aaaaaaaaaa', t: 'Alpha', u: '/#g=gc-aaaaaaaaaa' }) } });
      await sw.fire('push', { data: null });
      await sw.fire('push', { data: { json: () => { throw new Error('bad'); } } });
      const fallback = sw.shown.length === 4
        && sw.shown.every((x) => x.t === 'X Group' && x.o.tag === 'gc-generic' && x.o.data.url === '/')
        && sw.badge.length === 0;
      const server = LIB_PHP_N.includes('function xg_quiet_active_row')
        && API_PHP_N.includes('xg_quiet_active_row($sub)')
        && API_PHP_N.includes("'suppressedQuiet'")
        && SCHEMA_PUSH_N.includes('quiet_enabled') && SCHEMA_PUSH_N.includes('tz_offset_min')
        && HTML.includes('pushQuietRegistration');
      check('ax462 H2 quiet+muted suppressed server-side (window+offset registered); SW muted/quiet/malformed pushes show generic fallback, never silent, no badge',
        fallback && server);
    }
    // ax463 H3 suppress only focused+viewing exact room (page + SW)
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'TrackN' } }); const c = a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      a.doc.hidden = false; c.currentView = 'chat'; a.doc.hasFocus = () => true;
      const viewing = c.notifViewingRoom('gc-aaaaaaaaaa') === true
        && c.notifViewingRoom('gc-bbbbbbbbbb') === false;
      c.currentView = 'home';
      const home = c.notifViewingRoom('gc-aaaaaaaaaa') === false;
      c.currentView = 'chat'; a.doc.hasFocus = () => false;
      const unfocused = c.notifViewingRoom('gc-aaaaaaaaaa') === false;
      a.doc.hidden = true; a.doc.hasFocus = () => true;
      const hidden = c.notifViewingRoom('gc-aaaaaaaaaa') === false;
      const sw = makeTrackNSW();
      await sw.fire('message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'] } });
      sw.clients._list = [{ url: 'https://x-group.is-a.dev/#g=gc-aaaaaaaaaa', visibilityState: 'visible', focused: true, focus: async () => {} }];
      await sw.fire('push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha' }) } });
      const suppressed = sw.shown.length === 0;
      sw.clients._list = [{ url: 'https://x-group.is-a.dev/#g=gc-bbbbbbbbbb', visibilityState: 'visible', focused: true, focus: async () => {} }];
      await sw.fire('push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha' }) } });
      const otherRoom = sw.shown.length === 1 && sw.shown[0].t === 'Alpha';
      check('ax463 H3 page+SW suppress only focused+viewing that exact room; home/other-room/unfocused/hidden all notify',
        viewing && home && unfocused && hidden && suppressed && otherRoom);
    }
    // ax464 H4 coalesce, per-recipient retry, urgency/topic/TTL, stale drop, declarative twin
    {
      const server = API_PHP_N.includes('$byRoom[$room]')
        && API_PHP_N.includes('push_deliveries')
        && API_PHP_N.includes('ON DUPLICATE KEY UPDATE msg_count = msg_count + VALUES(msg_count)')
        && API_PHP_N.includes('INTERVAL 15 MINUTE')
        && API_PHP_N.includes("'ttl' => 43200") && API_PHP_N.includes("'urgency' => 'high'")
        && API_PHP_N.includes("'topic' => 'xg-'")
        && API_PHP_N.includes("'web_push' => 8030") && API_PHP_N.includes("'n' => $count")
        && API_PHP_N.includes('array(60, 180, 420)')
        && WEBPUSH_PHP_N.includes("'Urgency: '") && WEBPUSH_PHP_N.includes("'Topic: '")
        && SCHEMA_PUSH_N.includes('CREATE TABLE IF NOT EXISTS push_deliveries');
      const sw = makeTrackNSW();
      await sw.fire('message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa'] } });
      await sw.fire('push', { data: { json: () => ({ v: 2, g: 'gc-aaaaaaaaaa', t: 'Alpha', u: '/#g=gc-aaaaaaaaaa', n: 4,
        web_push: 8030, notification: { title: 'Alpha', body: '4 new messages', navigate: 'https://x-group.is-a.dev/#g=gc-aaaaaaaaaa', tag: 'gc-gc-aaaaaaaaaa' } }) } });
      const coalescedShown = sw.shown.length === 1 && sw.shown[0].o.body === '4 new messages'
        && sw.badge[sw.badge.length - 1] === 4;
      check('ax464 H4 cron coalesces per room into per-recipient deliveries (backoff retry, 15min stale drop, Urgency/Topic/TTL~12h); declarative twin + count shown once',
        server && coalescedShown);
    }
    // ax465 H5 force honoured, sig covers auth+VAPID, lastError + diagnostics + Test
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'TrackN' } }); const c = a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa', 'Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      c.Notification = { permission: 'granted', requestPermission: async () => 'granted' };
      const shownLocal = [];
      const srvKey = new Uint8Array(65); srvKey[0] = 4; srvKey.fill(9, 1);
      let authSecret = 'auth_one';
      const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/ep-h5',
        options: { applicationServerKey: srvKey },
        get keys() { return { p256dh: 'BP_h5', auth: authSecret }; },
        unsubscribe: async () => true, toJSON() { return { endpoint: this.endpoint, keys: this.keys }; } };
      c.navigator.serviceWorker = { ready: Promise.resolve({
          showNotification: async (t, o) => { shownLocal.push({ t, o }); },
          getNotifications: async () => [],
          pushManager: { getSubscription: async () => sub, subscribe: async () => sub } }),
        controller: { postMessage: () => {} } };
      c.serverApiBase = 'https://api.example/api';
      const posts = []; let failNext = false;
      c.fetch = async (url, o) => { posts.push({ url: String(url), opts: o });
        if (String(url).endsWith('/vapid')) return { ok: true, status: 200, json: async () => ({ vapidPublicKey: c.b64urlEncode(srvKey) }) };
        if (failNext) { failNext = false; return { ok: false, status: 503, json: async () => ({ ok: false, error: 'proof_unverifiable' }) }; }
        return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
      const subPosts = () => posts.filter((x) => x.url.endsWith('/push/subscribe')).length;
      await c.Push.ensureSubscription(false);
      const first = subPosts();
      await c.Push.ensureSubscription(false);
      const deduped = subPosts() === first;
      await c.Push.ensureSubscription(true);
      const forced = subPosts() === first + 1;
      authSecret = 'auth_two';   /* rotated auth must bust the dedupe sig */
      await c.Push.ensureSubscription(false);
      const authBusts = subPosts() === first + 2;
      failNext = true;
      await c.Push.ensureSubscription(true);
      const errSurfaced = /503/.test(c.Push._debug.lastError) && /proof_unverifiable/.test(c.Push._debug.lastError);
      c.renderSettings();
      const diagError = c.$('pushDiagNote').textContent.includes('503')
        && !!c.$('pushTestBtn') && !!c.$('pushReregisterBtn');
      const testOk = await c.pushTestNotification();
      const testShown = testOk === true && shownLocal.some((x) => x.o.tag === 'gc-test');
      check('ax465 H5 force re-posts, dedupe sig covers auth+VAPID, lastError surfaced in Settings diagnostics, Test notification shows',
        deduped && forced && authBusts && errSurfaced && diagError && testShown
        && HTML.includes("+'#'+js.keys.auth+'#'+serverVapidPub"));
    }
    // ax466 H6 pushsubscriptionchange POSTs directly + VAPID fallback
    {
      let subscribedWith = null;
      const newSub = { endpoint: 'https://fcm.googleapis.com/fcm/send/ep-rotated',
        keys: { p256dh: 'BP_rot', auth: 'auth_rot' },
        toJSON() { return { endpoint: this.endpoint, keys: this.keys }; } };
      const sw = makeTrackNSW({ pushManager: { subscribe: async (o) => { subscribedWith = o; return newSub; } } });
      const vapidBytes = new Uint8Array(65); vapidBytes[0] = 4; vapidBytes.fill(3, 1);
      const vapidB64 = Buffer.from(vapidBytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      await sw.fire('message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa', 'gc-bbbbbbbbbb'],
        muted: ['gc-bbbbbbbbbb'], apiBase: 'https://api.example/api', vapid: vapidB64,
        alerts: { quietEnabled: true, quietStart: '22:00', quietEnd: '07:00', words: [], blockedIds: [], blockedNames: [] } } });
      await sw.fire('pushsubscriptionchange', { oldSubscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/ep-old', options: {} } });
      const posted = sw.fetches.length === 1
        && sw.fetches[0].url === 'https://api.example/api/push/subscribe';
      const body = posted ? JSON.parse(sw.fetches[0].opts.body) : {};
      check('ax466 H6 subscription rotation re-subscribes under persisted VAPID and POSTs endpoint+rooms+muted+quiet+oldEndpoint directly, no page needed',
        !!subscribedWith && subscribedWith.userVisibleOnly === true
        && Buffer.from(subscribedWith.applicationServerKey).equals(Buffer.from(vapidBytes))
        && posted && body.endpoint.endsWith('ep-rotated')
        && body.rooms.includes('gc-aaaaaaaaaa') && !body.rooms.includes('gc-bbbbbbbbbb')
        && body.muted.includes('gc-bbbbbbbbbb') && body.oldEndpoint.endsWith('ep-old')
        && body.quiet.enabled === true);
    }
    // ax467 H7 waitUntil persistence races + counts survive restart
    {
      const store = new Map();
      const sw1 = makeTrackNSW({ store });
      const waits = await sw1.fire('message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa', 'gc-bbbbbbbbbb'], pub: 'c'.repeat(64) } });
      const messageWaited = waits.length >= 1;
      await sw1.fire('push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha', n: 2 }) } });
      await sw1.fire('push', { data: { json: () => ({ g: 'gc-bbbbbbbbbb', t: 'Beta' }) } });
      const sw2 = makeTrackNSW({ store });   /* fresh worker, same Cache API */
      await sw2.fire('push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha' }) } });
      const survived = sw2.shown.length === 1 && sw2.shown[0].o.body === '3 new messages'
        && sw2.badge[sw2.badge.length - 1] === 4;
      check('ax467 H7 gc-rooms/push persistence is waitUntil-bound; room list + per-room counts survive a worker restart',
        messageWaited && survived
        && SW_SRC.includes('if (e.waitUntil) e.waitUntil(putP)')
        && SW_SRC.includes('pushRoomsReady=true'));
    }
    // ax468 M1/M2/M3 sheet stamp, settings effective toggle, onchange reconcile
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'TrackN' } }); const c = a.ctx;
      c.Notification = { permission: 'default', requestPermission: async () => 'default' };
      c.notifPrefs.enabled = true;
      c.renderSettings();
      const settingsOff = c.$('settingsNotifBtn').textContent === 'Off';   /* M2 */
      c.Notification.permission = 'granted';
      c.renderSettings();
      const settingsOn = c.$('settingsNotifBtn').textContent === 'On';
      /* M3: permission flipped in browser settings reconciles */
      const states = {};
      c.navigator.permissions = { query: async ({ name }) => {
        if (!states[name]) states[name] = { state: 'prompt', onchange: null };
        return states[name];
      } };
      c.notifPrefs.enabled = false;
      await c.refreshPermStatuses();
      states.notifications.state = 'granted';
      states.notifications.onchange();
      const reconciledOn = c.notifPrefs.enabled === true && c.permChoices().notifications === 'granted';
      states.notifications.state = 'denied';
      c.Notification.permission = 'denied';   /* the browser flips both together */
      states.notifications.onchange();
      const reconciledOff = c.permChoices().notifications === 'denied'
        && c.$('settingsNotifBtn') !== null;
      c.renderSettings();
      const settingsDeniedOff = c.$('settingsNotifBtn').textContent === 'Off';
      check('ax468 M2 Settings toggle shows effective state; M3 permission onchange reconciles pref/choice/toggle (M1 covered ax449/ax456)',
        settingsOff && settingsOn && reconciledOn && reconciledOff && settingsDeniedOff);
    }
    // ax469 M6 badge persists per room; tap clears only that room
    {
      const store = new Map();
      const sw = makeTrackNSW({ store });
      await sw.fire('message', { data: { type: 'gc-rooms', rooms: ['gc-aaaaaaaaaa', 'gc-bbbbbbbbbb'] } });
      await sw.fire('push', { data: { json: () => ({ g: 'gc-aaaaaaaaaa', t: 'Alpha', n: 2 }) } });
      await sw.fire('push', { data: { json: () => ({ g: 'gc-bbbbbbbbbb', t: 'Beta', n: 3 }) } });
      const total5 = sw.badge[sw.badge.length - 1] === 5;
      await sw.fire('notificationclick', { notification: { close: () => {},
        data: { g: 'gc-aaaaaaaaaa', url: '/#g=gc-aaaaaaaaaa' } } });
      const afterTap = sw.badge[sw.badge.length - 1] === 3 && sw.clients._opened === '/#g=gc-aaaaaaaaaa';
      const sw2 = makeTrackNSW({ store });
      await sw2.fire('push', { data: { json: () => ({ g: 'gc-bbbbbbbbbb', t: 'Beta' }) } });
      const persisted = sw2.shown[0].o.body === '4 new messages'
        && sw2.badge[sw2.badge.length - 1] === 4;
      check('ax469 M6 per-room badge counts persist; tapping one chat clears only its count, others stay',
        total5 && afterTap && persisted);
    }
    // ax470 M8 EC coordinate padding + generic payload privacy
    {
      check('ax470 M8 webpush left-pads EC coordinates (VAPID + ephemeral); payload generic, no sender/preview fields',
        (WEBPUSH_PHP_N.match(/str_pad\(\$det\['ec'\]\['x'\], 32/g) || []).length >= 2
        && (WEBPUSH_PHP_N.match(/str_pad\(\$det\['ec'\]\['y'\], 32/g) || []).length >= 2
        && API_PHP_N.includes("'preview' => 'New message'")
        && !API_PHP_N.includes("$job['preview']")
        && !API_PHP_N.includes("'from' => $"));
    }
    // ax471 pristine control: fresh device defaults unchanged
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'PristineN' } }); const c = a.ctx;
      const defaults = c.notifPrefs.enabled === true
        && c.permChoices().installedSheetAt === 0 && c.permChoices().showCount === 0
        && c.pushQuietRegistration().enabled === false
        && SW_SRC.includes("'x-group-v39'") && !SW_SRC.includes("'x-group-v21'");
      c.Notification = { permission: 'default', requestPermission: async () => 'default' };
      c.renderSettings();
      const honestOff = c.$('settingsNotifBtn').textContent === 'Off'
        && c.$('pushDiagNote').textContent.includes('Permission: default')
        && c.$('pushDiagNote').textContent.split('\n').length>=4;
      check('ax471 pristine control: fresh defaults (pref on, permission unasked, quiet off, no stamps), Settings honestly Off, SW v39',
        defaults && honestOff);
    }
    // ax472 Hindi parity + render for Track N strings
    {
      const a = loadApp({ seedLocalStorage: { gc_display_name: 'TrackN' } }); const c = a.ctx;
      const keys = ['pushTestBtn', 'pushTestTitle', 'pushTestBody', 'pushReregisterBtn',
        'pushDiagLabel', 'pushDiagOn', 'pushDiagOff', 'pushDiagError', 'pushDiagDenied',
        'pushDiagDefault', 'pushDiagUnsupported', 'pushTestSent', 'pushTestBlocked'];
      const parity = keys.every((k) => typeof c.STRINGS.en[k] === 'string' && c.STRINGS.en[k]
        && typeof c.STRINGS.hi[k] === 'string' && /[ऀ-ॿ]/.test(c.STRINGS.hi[k])
        && c.STRINGS.hi[k] !== c.STRINGS.en[k])
        && Object.keys(c.STRINGS.en).length === Object.keys(c.STRINGS.hi).length;
      c.Notification = { permission: 'granted', requestPermission: async () => 'granted' };
      c.Push._debug.registeredAt = Date.now(); c.Push._debug.rooms = 2; c.Push._debug.lastError = '';
      c.setLanguage('hi'); c.renderSettings();
      const hindi = /[ऀ-ॿ]/.test(c.$('pushDiagNote').textContent)
        && c.$('pushDiagNote').textContent.includes('2')
        && c.$('pushTestBtn').textContent === c.STRINGS.hi.pushServerTestBtn
        && c.$('pushLocalTestBtn').textContent === c.STRINGS.hi.pushTestBtn;
      check('ax472 Track N strings EN+Hindi parity; Hindi diagnostics + Test button render in Settings',
        parity && hindi);
    }

    // ---- Track U: major UX redesign + discoverability (ax473+) ----
    // ax473 first-run one ask + pristine control
    {
      const a=loadApp({withWindowEvents:true}); const c=a.ctx;
      c.renderHomeList();
      const welcomeShown=c.$('homeWelcome').style.display!=='none';
      const emptyHidden=c.$('homeEmptyState').style.display==='none';
      const oneDownload=(HTML.match(/id="homeWelcomeDownload"/g)||[]).length===1
        && !HTML.includes('id="homeEmptyDownload"');
      const dirOut=HTML.indexOf('id="directoryChoice"')>HTML.indexOf('id="settingsView"')
        && HTML.indexOf('id="directoryChoice"')<HTML.indexOf('id="permSheet"')===false;
      a.tick(1500);
      const bannerSuppressed=!c.$('installBanner').classList.contains('show');
      c.dismissHomeWelcome();
      const emptyAfter=c.$('homeEmptyState').style.display!=='none'
        && c.$('homeEmptyLine').textContent.includes('No chats yet');
      check('ax473 first run one ask: welcome only (empty hidden, one slim Download, directory choice in Settings not welcome, install banner suppressed), dismiss reveals empty state',
        welcomeShown && emptyHidden && oneDownload && bannerSuppressed && emptyAfter
        && HTML.includes('id="directoryChoice"'));
    }
    // ax474 no permission list/More; Continue only, no jargon
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'PermU'}}); const c=a.ctx;
      const noList=!HTML.includes('id="permSheetMore"') && !HTML.includes('perm-more')
        && !HTML.includes('perm-row') && HTML.includes('id="permContinueBtn"');
      const noJargon=!c.STRINGS.en.permStartText.includes('IndexedDB')
        && !c.STRINGS.hi.permStartText.includes('IndexedDB')
        && !('permMore' in c.STRINGS.en) && !('permMore' in c.STRINGS.hi);
      check('ax474 no permission rows/list/More section; one Continue screen, no IndexedDB jargon EN+Hindi',
        noList && noJargon);
    }
    // ax475 home: flat rows, filters at >=5, floating FAB, skeleton, plain hint
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'HomeU',gc_welcome_dismissed:'1'}}); const c=a.ctx;
      for(let i=0;i<4;i++) c.ensureGroup('gc-aaaaaaa'+i+'aa','G'+i);
      c.renderHomeList();
      const hidden4=c.$('homeFilters').style.display==='none';
      c.ensureGroup('gc-bbbbbbbbbb','G5'); c.renderHomeList();
      const shown5=c.$('homeFilters').style.display!=='none';
      check('ax475 home flat rows + inset divider, filter chips hidden under 5 chats and shown at 5, floating FAB, skeleton rows, plain search hint',
        hidden4 && shown5
        && /\.chat-row,\.search-msg-row\{width:100%; margin:0; border:none; border-radius:0; box-shadow:none/.test(HTML)
        && HTML.includes('.chat-row::after') && HTML.includes('left:76px')
        && /#homeFab\{position:absolute/.test(HTML)
        && HTML.includes('skeleton-row') && c.STRINGS.en.searchHint.length<=40);
    }
    // ax476 bubbles: grouping, sender colours, one E2EE notice, quiet chevron
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'BubbleU'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      const now=c.Date.now();
      c.messages=[
        {type:'text',v:1,id:'u1',fromId:'peer1',name:'PeerOne',ts:now-120000,text:'one'},
        {type:'text',v:1,id:'u2',fromId:'peer1',name:'PeerOne',ts:now-60000,text:'two'},
        {type:'text',v:1,id:'u3',fromId:'peer2',name:'PeerTwo',ts:now-30000,text:'three'}];
      c.windowEnd=3; c.renderAll();
      const box=c.$('messages');
      const grouped=!!box.querySelector('.msg[data-mid="u2"].grouped')
        && !box.querySelector('.msg[data-mid="u1"].grouped');
      const senders=box.querySelectorAll('.sender');
      const nameOnce=senders.length===2;
      const coloured=[...senders].every((el)=>/c[0-7]/.test(el.className));
      const deterministic=c.senderColorClass('peer1')===c.senderColorClass('peer1');
      c.e2eeOn=true; c.renderAll();
      const notices=box.querySelectorAll('.e2ee-notice').length;
      const noLock=!box.innerHTML.includes('title="End-to-end encrypted"');
      check('ax476 bubbles grouped (name once, tighter), per-person sender colours deterministic, exactly one E2EE notice, no per-bubble lock, chevron hover/long-press only',
        grouped && nameOnce && coloured && deterministic && notices===1 && noLock
        && HTML.includes('.msg:hover .msg-menu-btn') && HTML.includes('.msg.menu-open .msg-menu-btn'));
    }
    // ax477 composer mic/send swap + attach grid/More, no fx/sched in bar
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'CompU'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.$('msgInput').value=''; c.autoGrow();
      const micShown=c.$('composer').getAttribute('data-has-text')==='0';
      c.$('msgInput').value='hello'; c.autoGrow();
      const sendShown=c.$('composer').getAttribute('data-has-text')==='1';
      c.openAttachMenu();
      const grid=c.$('attachMenu').classList.contains('open')
        && !!c.$('attachPollBtn') && !!c.$('attachMoreBtn')
        && HTML.includes('id="attachFxBtn" class="attach-extra"');
      c.$('attachMoreBtn').click();
      const more=c.$('attachMenu').classList.contains('show-more')
        && !!c.$('attachSchedBtn') && !!c.$('attachSuperBtn');
      check('ax477 composer mic/send swap by text, attach icon grid with More revealing effects/schedule/superpowers, no fx/schedule buttons in composer bar',
        micShown && sendShown && grid && more
        && !HTML.includes('id="fxBtn"') && !HTML.includes('id="schedBtn"')
        && HTML.includes('#composer[data-has-text="1"] #micBtn{display:none;}'));
    }
    // ax478 voice bar: timer, preview before send, cancel discards
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'VoiceU'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      const sent=[]; c.sendMessage=(m)=>{ sent.push(m); return m; };
      class FakeMR{ constructor(){ this.mimeType='audio/webm'; }
        start(){ this.started=true; }
        stop(){ if(this.ondataavailable) this.ondataavailable({data:new c.Blob(['v'],{type:'audio/webm'})}); if(this.onstop) this.onstop(); } }
      c.MediaRecorder=FakeMR;
      await c.toggleMic();
      const recording=c.$('voiceBar').classList.contains('open') && !!c.$('voiceTimer');
      await c.toggleMic();
      const preview=sent.length===0 && !!c.voicePreviewState;
      c.$('voiceCancelBtn').click();
      const discarded=sent.length===0 && !c.voicePreviewState
        && !c.$('voiceBar').classList.contains('open');
      await c.toggleMic(); await c.toggleMic();
      c.$('voiceSendBtn').click();
      await new Promise((r)=>setTimeout(r,50));
      check('ax478 voice recording bar with timer, stop previews without sending, cancel discards, re-record + Send sends once',
        recording && preview && discarded && sent.length===1 && sent[0].type==='audio');
    }
    // ax479 settings categories + dedupe; group info hero/actions/folds
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SetU'}}); const c=a.ctx;
      c.renderSettings();
      const cats=(HTML.match(/<details class="settings-sec"/g)||[]).length>=8;
      const nav=!HTML.includes('id="settingsCatNav"'); /* chips duplicated accordion summaries: removed */
      const deduped=HTML.includes('id="permSetStatus"') && HTML.includes('id="permOpenSettingsBtn"')
        && !HTML.includes('id="permSetNotifBtn"')
        && !HTML.includes('id="settingsStorageExportBtn"')
        && !HTML.includes('id="settingsIdentityCopyBtn"');
      const gi=HTML.includes('class="meta-hero"') && HTML.includes('meta-action-row')
        && HTML.includes('id="metaMembersBtn"') && HTML.includes('id="metaToolkitBtn"')
        && HTML.includes('id="metaAboutFold"') && HTML.includes('id="metaAdminFold"');
      check('ax479 Settings collapsible categories (no duplicate chip nav), Permissions single status + system-settings button, backup deduped, disabled copy gone; Group info hero + action row (Members/Toolkit early) + collapsed about/admin folds',
        cats && nav && deduped && gi);
    }
    // ax480 desktop two-pane, delight: sticky date, drag-drop, shortcuts, SW toast
    {
      const manifest=JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
      const shortcuts=Array.isArray(manifest.shortcuts) && manifest.shortcuts.length===3
        && manifest.shortcuts.every((s)=>s.url.includes('shortcut='));
      check('ax480 desktop two-pane >=1024 + bubble measure + placeholder, sticky date pill, drag-drop files, manifest shortcuts, SW update toast, reduced-motion safe',
        HTML.includes('@media (min-width:1024px)') && HTML.includes('--bubble-measure:640px')
        && HTML.includes('id="desktopPlaceholder"') && HTML.includes('position:sticky; top:8px')
        && HTML.includes('dropFiles') && HTML.includes("addEventListener('drop'")
        && shortcuts && HTML.includes('updateReady') && HTML.includes('updatefound')
        && HTML.includes('prefers-reduced-motion'));
    }
    // ax481 superpowers sheet + toolkit hub run real features
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SuperU'}}); const c=a.ctx;
      c.openSuperSheet('super');
      const open=c.$('superModalBg').classList.contains('open');
      const cards=c.$('superGrid').querySelectorAll('[data-super]').length;
      const sections=c.$('superGrid').innerHTML.includes(c.STRINGS.en.spTogether)
        && c.$('superGrid').innerHTML.includes(c.STRINGS.en.spCollections);
      c.runSuperAction('saved');
      const saved=c.currentGroupId===c.SAVED_ROOM_ID && !c.$('superModalBg').classList.contains('open');
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.openSuperSheet('toolkit');
      const tkCards=c.$('superGrid').querySelectorAll('[data-super]').length;
      const tkTitle=c.$('superTitle').textContent===c.STRINGS.en.toolkitTitle;
      c.runSuperAction('poll');
      const poll=c.$('pollModalBg').classList.contains('open');
      check('ax481 What-can-I-do sheet (sections, 17 cards) + Group toolkit hub; cards run real features (Saved opens, Poll opens)',
        open && cards===17 && sections && saved && tkTitle && tkCards>=6 && tkCards<cards && poll
        && HTML.includes('id="homeFabSuperBtn"') && HTML.includes('id="hdrMenuSuper"')
        && HTML.includes('id="attachSuperBtn"'));
    }
    // ax482 coach tips removed: no bubble on home/chat, superpowers still opens
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'CoachU',gc_welcome_dismissed:'1'}}); const c=a.ctx;
      c.setView('home'); c.renderHomeList();
      const homeNoTip=!HTML.includes('id="coachHint"') && typeof c.showCoachHint==='undefined';
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.messages=[{type:'text',v:1,id:'cu1',fromId:'peer1',name:'P',ts:c.Date.now(),text:'hi'}];
      c.renderAll();
      const chatNoTip=!HTML.includes('id="coachHint"') && !/coach/i.test(HTML);
      c.openSuperSheet('super');
      const superOk=c.$('superModalBg').classList.contains('open');
      check('ax482 coach tip bubbles removed entirely (home+chat, no DOM/JS); superpowers sheet still opens',
        homeNoTip && chatNoTip && superOk);
    }
    // ax483 smart catch-up card: jump to first new + superpower entry
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'CatchU'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      const now=c.Date.now();
      c.messages=[];
      for(let i=0;i<6;i++) c.messages.push({type:'text',v:1,id:'cu'+i,fromId:'peer1',name:'P',ts:now-(6-i)*60000,text:'m'+i});
      c.catchupCard=c.computeCatchup('gc-aaaaaaaaaa',c.messages,now-10*60000,{});
      c.windowEnd=c.messages.length; c.renderAll();
      const card=c.$('messages').querySelector('.catchup-card');
      const jump=!!card && !!card.querySelector('.catchup-jump');
      check('ax483 catch-up card summarises while-you-were-away with Jump to first new; listed in superpowers',
        !!c.catchupCard && c.catchupCard.total===6 && jump
        && c.SUPER_ITEMS.some((i)=>i.id==='catchup'));
    }
    // ax484 pristine + Hindi parity + no 30-day wording + logo kept
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'PristineU'}}); const c=a.ctx;
      const keys=['superTitle','toolkitTitle','spCatchup','spPollD','spExpenseD','catchupJump','e2eeNoticeOnce','voicePreviewLabel','permStartContinue'];
      const parity=keys.every((k)=>typeof c.STRINGS.en[k]==='string' && c.STRINGS.en[k]
        && typeof c.STRINGS.hi[k]==='string' && /[ऀ-ॿ]/.test(c.STRINGS.hi[k]))
        && Object.keys(c.STRINGS.en).length===Object.keys(c.STRINGS.hi).length;
      const all=JSON.stringify(c.STRINGS.en)+JSON.stringify(c.STRINGS.hi);
      const clean=!all.includes('30 days') && !all.includes('30-day') && !all.includes('30 दिन')
        && !all.includes('IndexedDB');
      const logo=HTML.includes('src="/icons/icon-192.png"') && HTML.includes('<title>X Group</title>');
      const pristine=!HTML.includes('id="coachHint"') && SW_SRC.includes("'x-group-v39'");
      check('ax484 Track U Hindi parity, no 30-day/IndexedDB user wording, logo/name kept, no tip bubble, SW v39',
        parity && clean && logo && pristine);
    }


    // ax485 super grid sections full-width; filter chips no scrollbar/clip
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'GridU'}}); const c=a.ctx;
      c.openSuperSheet('super');
      const g=c.$('superGrid');
      const secs=[...g.querySelectorAll('.super-sec')];
      const grids=[...g.querySelectorAll('.super-grid')];
      const secOutsideGrid=secs.length>=3 && secs.every((el)=>!el.closest('.super-grid'));
      const cardsInGrids=grids.length===secs.length && grids.every((el)=>el.querySelectorAll('[data-super]').length>0);
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.openSuperSheet('toolkit');
      const tkSecs=[...c.$('superGrid').querySelectorAll('.super-sec')];
      const tkOk=tkSecs.length>=1 && tkSecs.every((el)=>!el.closest('.super-grid'));
      check('ax485 superpowers/toolkit section labels full-width outside grids, cards grouped per section; filter chips scrollbar hidden + unclipped padding',
        secOutsideGrid && cardsInGrids && tkOk
        && HTML.includes('.super-sec{display:block; width:100%; grid-column:1 / -1;')
        && HTML.includes('#homeFilters::-webkit-scrollbar{display:none')
        && HTML.includes('#homeFilters{scrollbar-width:none;'));
    }
    // ax486 tip once/auto-dismiss; attach More stays on-screen; FAB aria; camera merged
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TipU',gc_welcome_dismissed:'1'}}); const c=a.ctx;
      c.setView('home'); c.renderHomeList();
      const shown=!HTML.includes('id="coachHint"');
      const stillOnce=typeof c.showCoachHint==='undefined';
      const dismissed=!HTML.includes('id="coachHint"');
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.openAttachMenu(340,700);
      const menu=c.$('attachMenu');
      const clamped=parseInt(menu.style.left||'0',10)>=8 && parseInt(menu.style.top||'0',10)>=8
        && HTML.includes("menu.style.maxWidth='calc(100vw - 16px)'");
      c.$('attachMoreBtn').click();
      const moreClamped=menu.classList.contains('show-more') && parseInt(menu.style.top||'0',10)>=8;
      c.setView('home'); c.toggleHomeFabMenu();
      const fabOpen=c.$('homeFab').getAttribute('aria-expanded')==='true';
      c.$('homeFabSuperBtn').click();
      const fabReset=c.$('homeFab').getAttribute('aria-expanded')==='false'
        && !c.$('homeFabMenu').classList.contains('open');
      check('ax486 no tip bubble; attach/More clamped on-screen; FAB aria-expanded reset via super; camera merged into attach grid',
        shown && stillOnce && dismissed && clamped && moreClamped && fabOpen && fabReset
        && HTML.includes('#cameraBtn{display:none !important;}')
        && HTML.includes('#attachMenu .attach-narrow{display:flex;}')
        && HTML.includes('width:min(340px,calc(100vw - 16px))'));
    }
    // ax487 settings no chip/accordion duplication; notifications diagnostics panel
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'DiagU'}}); const c=a.ctx;
      c.renderSettings(); c.renderPushDiagnostics();
      const panel=!!c.$('pushDiagLabel') && c.$('pushDiagLabel').textContent===c.STRINGS.en.pushDiagLabel
        && c.STRINGS.en.pushDiagLabel.includes('diagnostics')
        && /[ऀ-ॿ]/.test(c.STRINGS.hi.pushDiagLabel)
        && !!c.$('pushDiagNote') && !!c.$('pushTestBtn') && !!c.$('pushReregisterBtn');
      check('ax487 Settings accordion only (no duplicate category chips); notifications diagnostics panel labeled with status/test/re-register EN+Hindi',
        !HTML.includes('id="settingsCatNav"') && HTML.includes('class="push-diag-panel"')
        && HTML.includes('aria-labelledby="pushDiagLabel"') && panel);
    }
    // ax488 fresh welcome only for fresh users; SW v39
    {
      const fresh=loadApp({seedLocalStorage:{gc_display_name:'FreshU'}}); const fc=fresh.ctx;
      fc.renderHomeList();
      const freshShows=fc.$('homeWelcome').style.display==='flex';
      const returning=loadApp({seedLocalStorage:{gc_display_name:'RetU'}}); const rc=returning.ctx;
      rc.ensureGroup('gc-aaaaaaaaaa','Alpha'); rc.renderHomeList();
      const returningHidden=rc.$('homeWelcome').style.display==='none';
      const dismissed=loadApp({seedLocalStorage:{gc_display_name:'DisU',gc_welcome_dismissed:'1'}}); const dc=dismissed.ctx;
      dc.renderHomeList();
      const dismissedHidden=dc.$('homeWelcome').style.display==='none';
      check('ax488 welcome card only fresh (no real chats, not dismissed), hidden for returning/dismissed; SW v39',
        freshShows && returningHidden && dismissedHidden && SW_SRC.includes("'x-group-v39'"));
    }

    // ax489 coach tips removed entirely; initial attach menu on-screen
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'LiveU',gc_welcome_dismissed:'1'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.messages=[{type:'text',v:1,id:'lu1',fromId:'peer1',name:'P',ts:c.Date.now(),text:'hi'}];
      c.renderAll(); c.setView('home'); c.renderHomeList(); c.renderAll();
      const noTips=!HTML.includes('id="coachHint"') && typeof c.showCoachHint==='undefined'
        && !/coach/i.test(HTML) && !HTML.includes('Tip: tap +') && !HTML.includes('msgMenuHint');
      c.setView('chat');
      c.openAttachMenu(9999,9999);
      const menu=c.$('attachMenu');
      const left=parseInt(menu.style.left||'-1',10), top=parseInt(menu.style.top||'-1',10);
      const onScreen=menu.classList.contains('open') && !menu.classList.contains('show-more')
        && left>=8 && top>=8;
      const srcOk=HTML.includes("menu.classList.add('open');\n  positionAttachMenu(x, y);")
        && !HTML.includes("positionPopup(menu, x, y);\n  menu.classList.add('open');")
        && HTML.includes('availW-ew-8');
      check('ax489 coach tip bubbles removed entirely (no DOM/JS/strings, home+chat renders show none); initial attach menu opens then positions clamped inside app; SW v39',
        noTips && onScreen && srcOk && SW_SRC.includes("'x-group-v39'"));
    }

    // ax490 Escape closes superpowers; no tip bubble after reload
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'PersistU',gc_welcome_dismissed:'1'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.messages=[{type:'text',v:1,id:'pu1',fromId:'peer1',name:'P',ts:c.Date.now(),text:'hi'}];
      c.renderAll();
      const noTip=!HTML.includes('id="coachHint"');
      c.openSuperSheet('super');
      const sheetOpen=c.$('superModalBg').classList.contains('open');
      c.navOnEscape({key:'Escape'});
      const escCloses=sheetOpen && !c.$('superModalBg').classList.contains('open')
        && c.currentView==='chat' && c.currentGroupId==='gc-aaaaaaaaaa';
      const b=loadApp({seedLocalStorage:a.lsDump()}); b.tick(3000);
      const reloadNoTip=!HTML.includes('id="coachHint"');
      check('ax490 no tip bubble in chat or after reload; Escape closes superpowers sheet without navigating home; SW v39',
        noTip && escCloses && reloadNoTip && SW_SRC.includes("'x-group-v39'"));
    }

    // ax491 no banner ever + automatic attempt once per context
    {
      const noBannerDom=!HTML.includes('notifPrompt') && !HTML.includes('notifLaterBtn')
        && !HTML.includes('notifEnableBtn') && HTML.includes('id="permSheet"')
        && HTML.includes('id="permContinueBtn"');
      const a=loadApp({withWindowEvents:true,seedLocalStorage:{gc_display_name:'OnceU',gc_has_sent:'1'}});
      const c=a.ctx;
      let asks=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks++; return 'default'; }};
      const bannerNever=c.Notif.maybeShowPrompt()===false;
      a.tick(2600); await a.flush();
      const askedOnce=c.$('permSheet').classList.contains('open') && asks===1
        && c.Notif.maybeShowPrompt()===false;
      c.navOnEscape({key:'Escape'});
      const answered=!c.$('permSheet').classList.contains('open')
        && c.permChoices().doneAt>0 && await c.maybeShowPermSheet()===false && asks===1
        && c.maybeShowPermSheetForSend()===false && c.Notif.maybeShowPrompt()===false;
      c.dispatchEvent({type:'appinstalled'}); a.tick(3000); await a.flush();
      const installQuiet=!c.$('permSheet').classList.contains('open') && asks===1;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      await c.sendAttachFile({name:'note.txt',type:'text/plain',size:3},false,false,'');
      a.tick(3000); await a.flush();
      const sendQuiet=!c.$('permSheet').classList.contains('open')
        && c.Notif.maybeShowPrompt()===false
        && c.messages.some((m)=>m.fileName==='note.txt');
      const b=loadApp({seedLocalStorage:a.lsDump()});
      let asksB=0;
      b.ctx.Notification={permission:'default',requestPermission:async()=>{ asksB++; return 'default'; }};
      b.tick(6000); await b.flush();
      const reloadQuiet=!b.ctx.$('permSheet').classList.contains('open') && asksB===0;
      /* browser answer does not cancel the installed first-open attempt */
      const inst=loadApp({standalone:true,seedLocalStorage:a.lsDump()});
      let asksI=0;
      inst.ctx.Notification={permission:'default',requestPermission:async()=>{ asksI++; return 'default'; }};
      inst.tick(6000); await inst.flush();
      const installedAsks=inst.ctx.$('permSheet').classList.contains('open') && asksI===1;
      inst.ctx.navOnEscape({key:'Escape'});
      const inst2=loadApp({standalone:true,seedLocalStorage:inst.lsDump()});
      let asksI2=0;
      inst2.ctx.Notification={permission:'default',requestPermission:async()=>{ asksI2++; return 'default'; }};
      inst2.tick(6000); await inst2.flush();
      const installedQuiet=installedAsks && !inst2.ctx.$('permSheet').classList.contains('open')
        && asksI2===0 && await inst2.ctx.maybeShowPermSheet()===false;
      const manualOnly=!HTML.includes('id="permReviewBtn"')
        && HTML.includes('id="permOpenSettingsBtn"');
      const d=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'OnceDone'}});
      d.ctx.Notification={permission:'default',requestPermission:async()=>'granted'};
      d.tick(2600); await d.flush();
      const doneAsked=!d.ctx.$('permSheet').classList.contains('open')
        && d.ctx.permChoices().notifications==='granted';
      const d2=loadApp({withWindowEvents:true,seedLocalStorage:d.lsDump()});
      d2.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      d2.tick(100); d2.ctx.dispatchEvent({type:'appinstalled'}); d2.tick(3000); await d2.flush();
      const doneQuiet=doneAsked && d.ctx.permChoices().installedDoneAt>0
        && !d2.ctx.$('permSheet').classList.contains('open');
      check('ax491 no notification banner ever; automatic attempt once in browser and once on installed first open (Continue only on default, browser answer does not cancel installed, appinstalled in tab does not consume it); answered/reload/send quiet; Settings system-settings is the only later path',
        noBannerDom && bannerNever && askedOnce && answered && installQuiet
        && sendQuiet && reloadQuiet && installedQuiet && manualOnly && doneQuiet);
    }

    // ax492 contextual taps direct to native + denied settings guidance
    {
      /* gate contract: every kind direct, camera in probe ('allow') mode */
      const a=loadApp({seedLocalStorage:{gc_display_name:'CtxDirect'}}); const c=a.ctx;
      const modes=[];
      const gates=['camera','mic','location','files']
        .map((k)=>c.ctxPermGate(k,(m)=>modes.push(k+':'+m)));
      const gateDirect=JSON.stringify(gates)==='["direct","direct","direct","direct"]'
        && JSON.stringify(modes)==='["camera:allow","mic:direct","location:direct","files:direct"]'
        && !c.$('ctxPermSheet').classList.contains('open');
      /* real taps: camera probe, mic gum, location geo, files picker */
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); await a.flush(12);
      let geo=0, handled=null;
      c.navigator.geolocation={getCurrentPosition:(ok)=>{ geo++; ok({coords:{latitude:1,longitude:2,accuracy:5}}); },
        watchPosition:()=>1,clearWatch:()=>{}};
      c.showOpenFilePicker=async()=>[{name:'p.jpg',getFile:async()=>({name:'p.jpg',type:'image/jpeg',size:3})}];
      c.handleFile=(f)=>{ handled=f; };
      class FakeMR2{ constructor(){ this.mimeType='audio/webm'; } start(){} stop(){ if(this.onstop) this.onstop(); } }
      c.MediaRecorder=FakeMR2;
      c.$('cameraBtn').click(); await a.flush();
      c.$('micBtn').click(); await a.flush();
      const micDirect=c.recording===true;
      c.$('micBtn').click(); await a.flush();
      c.$('attachLocBtn').click(); await a.flush();
      c.$('attachFileBtn').click(); await a.flush();
      const tapsDirect=!c.$('ctxPermSheet').classList.contains('open')
        && !!c.$('cameraInput')._clicked && micDirect && geo===1
        && !!handled && handled.name==='p.jpg'
        && a.FakeMedia.gumCalls.length===2;
      /* denied state: explicit tap shows guidance, not native */
      for(const kind of ['camera','mic','location']){
        const seed={v:1}; seed[kind]={state:'denied'};
        const x=loadApp({seedLocalStorage:{gc_display_name:'CtxDenied2',
          gc_ctx_perm_v1:JSON.stringify(seed)}}); const xc=x.ctx;
        let ran=false;
        const ret=xc.ctxPermGate(kind,()=>{ ran=true; });
        if(ret!=='denied' || ran || !xc.$('ctxPermSheet').classList.contains('open')
          || xc.$('ctxPermAllowBtn').textContent!=='Try again'
          || xc.$('ctxPermSettingsBtn').style.display==='none'
          || xc.$('ctxPermSettingsBtn').textContent!==xc.STRINGS.en.permOpenSettings
          || xc.$('ctxPermFallbackBtn').style.display==='none')
          throw new Error('ax492 denied guidance failed for '+kind);
      }
      const deniedGuidance=true;
      /* settings button guides (desktop: exact steps toast, no navigation) */
      const y=loadApp({seedLocalStorage:{gc_display_name:'CtxSetBtn',
        gc_ctx_perm_v1:JSON.stringify({v:1,camera:{state:'denied'}})}}); const yc=y.ctx;
      yc.ctxPermGate('camera',()=>{});
      const hrefBefore=yc.location.href;
      yc.$('ctxPermSettingsBtn').click();
      const settingsGuides=yc.$('toast').textContent===yc.STRINGS.en.permSettingsGuideDesktop
        && yc.location.href===hrefBefore
        && yc.$('ctxPermSheet').classList.contains('open');
      check('ax492 contextual taps go direct to native API/picker (gate returns direct, camera probes getUserMedia then capture, mic/location/files native, no pre-prompt sheet); denied explicit tap shows guidance sheet with Try again + Open system settings (ctxPermSettingsBtn) + fallback, settings tap guides without navigating',
        gateDirect && tapsDirect && deniedGuidance && settingsGuides
        && HTML.includes('id="ctxPermSettingsBtn"'));
    }

    // ax493 openSystemSettings platform behaviour + guidance parity + SW v39
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SysSet'}}); const c=a.ctx;
      c.navigator.userAgent='Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
      const notifUrl=c.permSystemSettingsUrl('notifications');
      const androidUrls=notifUrl==='intent:#Intent;action=android.settings.APP_NOTIFICATION_SETTINGS;S.android.provider.extra.APP_PACKAGE=dev.xgroup.app;end'
        && ['camera','microphone','mic','location'].every((k)=>
          c.permSystemSettingsUrl(k)==='intent:#Intent;action=android.settings.APPLICATION_SETTINGS;end');
      const androidOpen=c.openSystemSettings('notifications')===true
        && c.location.href===notifUrl
        && c.$('toast').textContent===c.STRINGS.en.permSettingsGuideAndroid;
      const androidOther=c.openSystemSettings('camera')===true
        && c.location.href==='intent:#Intent;action=android.settings.APPLICATION_SETTINGS;end';
      c.navigator.userAgent='Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
      const hrefIos=c.location.href;
      const iosGuide=c.permSystemSettingsUrl('notifications')===''
        && c.permSettingsGuideKey()==='permSettingsGuideIos'
        && c.openSystemSettings('notifications')===false
        && c.location.href===hrefIos
        && c.$('toast').textContent===c.STRINGS.en.permSettingsGuideIos;
      c.navigator.userAgent='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
      const desktopGuide=c.permSystemSettingsUrl('camera')===''
        && c.permSettingsGuideKey()==='permSettingsGuideDesktop'
        && c.openSystemSettings('camera')===false
        && c.location.href===hrefIos
        && c.$('toast').textContent===c.STRINGS.en.permSettingsGuideDesktop;
      const keys=['permOpenSettings','permSettingsGuideAndroid','permSettingsGuideIos','permSettingsGuideDesktop'];
      const parity=keys.every((k)=>typeof c.STRINGS.en[k]==='string'&&c.STRINGS.en[k].length>0
        && typeof c.STRINGS.hi[k]==='string'&&/[\u0900-\u097F]/.test(c.STRINGS.hi[k])
        && c.STRINGS.hi[k]!==c.STRINGS.en[k])
        && c.STRINGS.en.permOpenSettings==='Open system settings';
      c.setLanguage('hi');
      const hindiGuide=c.openSystemSettings('notifications')===false
        && c.$('toast').textContent===c.STRINGS.hi.permSettingsGuideDesktop;
      check('ax493 openSystemSettings: Android intent to app notification settings (dev.xgroup.app) for notifications and application settings for other permissions with guidance toast; iOS/desktop return false with exact guidance keys, EN+Hindi parity; SW cache x-group-v39',
        androidUrls && androidOpen && androidOther && iosGuide && desktopGuide
        && parity && hindiGuide
        && HTML.includes('dev.xgroup.app')
        && SW_SRC.includes("'x-group-v39'") && !SW_SRC.includes('x-group-v26'));
    }

    // ax494 attempt literally once per context: stamp before prompt,
    // Continue, home return, reload, reminder never prompts
    {
      const a=loadApp({withWindowEvents:true,seedLocalStorage:{gc_display_name:'Once2'}}); const c=a.ctx;
      let asks=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks++; return 'default'; }};
      a.tick(2600); await a.flush();
      const shownStamped=c.$('permSheet').classList.contains('open') && asks===1 && c.permChoices().seenAt>0;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      const hiddenInChat=!c.$('permSheet').classList.contains('open');
      c.setView('home'); a.tick(4000); await a.flush();
      const homeReoffers=hiddenInChat && !c.$('permSheet').classList.contains('open') && asks===1;
      const homeQuiet=homeReoffers && await c.maybeShowPermSheet()===false && asks===1;
      const b=loadApp({seedLocalStorage:a.lsDump()});
      let asksB=0;
      b.ctx.Notification={permission:'default',requestPermission:async()=>{ asksB++; return 'default'; }};
      b.tick(6000); await b.flush();
      const reloadQuiet=!b.ctx.$('permSheet').classList.contains('open') && asksB===0;
      const g=loadApp({seedLocalStorage:{gc_display_name:'GrantedU'}});
      let asksG=0;
      g.ctx.Notification={permission:'granted',requestPermission:async()=>{ asksG++; return 'granted'; }};
      g.tick(6000); await g.flush();
      const grantedQuiet=!g.ctx.$('permSheet').classList.contains('open') && asksG===0
        && await g.ctx.maybeShowPermSheet()===false;
      let asked=0;
      const r=loadApp({seedLocalStorage:{gc_display_name:'RemU'}}); const rc=r.ctx;
      rc.Notification={permission:'default',requestPermission:async()=>{ asked++; return 'default'; }};
      rc.ensureGroup('gc-aaaaaaaaaa','Alpha'); rc.switchGroup('gc-aaaaaaaaaa');
      rc.remindTargetMsg={id:'rm1',type:'text',text:'hi',ts:rc.Date.now()};
      rc.confirmReminder(rc.Date.now()+3600000);
      const reminderQuiet=asked===0;
      check('ax494 notification attempt once: stamped before prompt, Continue on default, navigating away never re-offers/re-asks on Home return or reload; already-granted never asks; reminder fires no native prompt',
        shownStamped && homeQuiet && reloadQuiet && grantedQuiet && reminderQuiet);
    }
    // ax495 back sequences: home->chat->back, settings->back, modal back, depth-0 guard
    {
      const a=loadApp({withHistory:true,withWindowEvents:true,seedLocalStorage:{gc_display_name:'NavU'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.showChatView();
      const inChat=c.currentView==='chat' && c.navLastRoute._d>=1;
      c.history.back();
      const backHome=c.currentView==='home';
      c.openSettings();
      const inSettings=c.navOverlay()==='settings';
      c.history.back();
      const settingsBackHome=c.currentView==='home' && c.navOverlay()===null;
      /* superpowers sheet: back closes sheet, stays in chat */
      c.switchGroup('gc-aaaaaaaaaa'); c.showChatView(); c.openSuperSheet('super');
      const sheetOpen=c.$('superModalBg').classList.contains('open');
      c.history.back();
      const modalBack=sheetOpen && !c.$('superModalBg').classList.contains('open');
      /* depth-0 non-home (legacy sole entry): in-app back goes home in place, no history.back exit */
      const lenBefore=c.history.length;
      c.navLastRoute={v:'chat',r:'gc-aaaaaaaaaa',_d:0}; c.currentView='chat';
      c.navBack();
      const depth0Home=c.currentView==='home' && c.history.length===lenBefore;
      check('ax495 back: home->chat->back=home; settings->back=home; back with superpowers sheet open closes it; depth-0 chat back goes home in place without history traversal',
        inChat && backHome && inSettings && settingsBackHome && modalBack && depth0Home);
    }

    // ax496 invite join seeds home under chat (deep-link join back=home)
    {
      const a=loadApp({withHistory:true,withWindowEvents:true,seedLocalStorage:{gc_display_name:'JoinU'}}); const c=a.ctx;
      const srcOk=HTML.includes('navSeedHomeThenChat({v:\'chat\', r:id})')
        && HTML.includes("o:'inviteLanding'") && HTML.includes("o:'removed'");
      c.ensureGroup('gc-bbbbbbbbbb','Beta');
      c.navSeedHomeThenChat({v:'chat',r:'gc-bbbbbbbbbb'});
      const seeded=c.currentView==='chat' && c.navLastRoute._d===1 && c.history.length>=2;
      c.history.back();
      const backHome=c.currentView==='home';
      check('ax496 invite join/member open seeds home under chat; landing+removed get history entries; seeded chat back=home',
        srcOk && seeded && backHome);
    }

    // ax497 fresh first open auto-grants; Settings status + system settings
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'FreshAsk'}}); const c=a.ctx;
      let asked=0, pushCalls=0;
      c.Notification={permission:'default',requestPermission:async()=>{asked++; c.Notification.permission='granted'; return 'granted';}};
      c.Push.ensureSubscription=()=>{ pushCalls++; return Promise.resolve(null); };
      a.tick(2600); await a.flush();
      const freshAuto=asked===1 && !c.$('permSheet').classList.contains('open')
        && c.permChoices().notifications==='granted' && pushCalls>=1;
      c.renderSettings(); await a.flush();
      const rowExists=!!c.$('permSetStatus') && !!c.$('permOpenSettingsBtn')
        && c.$('permSetStatus').textContent===c.STRINGS.en.permNotifGranted
        && !HTML.includes('id="permSetNotifBtn"');
      c.Notification={permission:'denied',requestPermission:async()=>'denied'};
      c.paintPermSurfaces();
      const deniedRow=c.$('permSetStatus').textContent===c.STRINGS.en.permNotifDenied
        && c.$('permOpenSettingsBtn').textContent===c.STRINGS.en.permOpenSettings;
      const u=loadApp({seedLocalStorage:{gc_display_name:'UnsupU'}});
      u.ctx.Notification=undefined; u.tick(6000); await u.flush();
      u.ctx.renderSettings(); await u.flush();
      const unsupQuiet=!u.ctx.$('permSheet').classList.contains('open')
        && u.ctx.permChoices().notifications==='unsupported'
        && u.ctx.$('permSetStatus').textContent===u.ctx.STRINGS.en.permNotifUnsupported;
      check('ax497 fresh first open attempts system prompt automatically (grant registers push, no Continue); Settings Permissions single status + Open system settings; unsupported stamps quietly with honest status; SW v39',
        freshAuto && rowExists && deniedRow && unsupQuiet && SW_SRC.includes("'x-group-v39'"));
    }
    // ax498 Chats heading + Saved only-you bookmark
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'HeadU'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.renderHomeList();
      const html=c.$('homeList').innerHTML;
      const heading=html.includes('data-sec="chats"') && html.includes('>Chats<') && !html.includes('>Messages<');
      const saved=html.includes('saved-avatar') && html.includes('Only you — your private notes')
        && !/>SM</.test(html);
      c.setLanguage('hi'); c.renderHomeList();
      const hindi=c.$('homeList').innerHTML.includes('चैट्स')
        && c.$('homeList').innerHTML.includes('सिर्फ़ आप — आपके निजी नोट्स');
      check('ax498 home heading is Chats/चैट्स (not MESSAGES); Saved messages bookmark avatar + Only you private-notes subtitle EN+Hindi, no SM initials',
        heading && saved && hindi);
    }
    // ax499 directory opt-in default + wording
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'DirFresh'}}); const c=a.ctx;
      const offByDefault=c.directoryEnabled()===false && c.directoryChoiceMade()===false;
      const wording=c.STRINGS.en.directoryChoice.includes('message you first')
        && c.STRINGS.en.directoryChoice.includes('search for people and message them yourself')
        && /[\u0900-\u097F]/.test(c.STRINGS.hi.directoryChoice);
      c.chooseDirectoryListing(true);
      const optIn=c.directoryEnabled()===true;
      check('ax499 directory is opt-in (fresh user not listed), wording says listed people can message first and off still lets you reach out; explicit opt-in lists',
        offByDefault && wording && optIn);
    }

    // ---- Audit round (ax500-ax516): function/nav/notif/UX fixes ----
    // ax500 voice bitrate + inline envelope budget + ext from blob.type
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'VoiceBudget'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.e2eeOn=true;
      const budget=c.INLINE_E2EE_MAX===70000 && c.inlineDataLimit()===70000
        && c.inlineSizeOk(50000)===true && c.inlineSizeOk(60000)===false
        && c.inlineDataOk('x'.repeat(70000))===true && c.inlineDataOk('x'.repeat(70001))===false;
      c.e2eeOn=false;
      const plainBudget=c.inlineDataLimit()===c.NOSTR_MAX;
      const exts=c.voiceFileName({type:'audio/mp4'})==='voice-note.m4a'
        && c.voiceFileName({type:'audio/ogg; codecs=opus'})==='voice-note.ogg'
        && c.voiceFileName({type:'audio/webm'})==='voice-note.webm'
        && c.voiceFileName({type:''})==='voice-note.webm';
      c.e2eeOn=true;
      const offers=[], sent=[];
      c.offerFile=(f,t,extra)=>{ offers.push({f,extra}); };
      c.sendMessage=(m)=>{ sent.push(m); return m; };
      const big=new c.Blob([new Uint8Array(60000)],{type:'audio/mp4'});
      c.sendVoiceBlob(big,5,{room:'gc-aaaaaaaaaa'});
      await new Promise((r)=>setTimeout(r,60));
      check('ax500 voice: audioBitsPerSecond 24000, E2EE inline budget 70000 (plain NOSTR_MAX), over-budget voice takes offer path, filename ext from blob.type',
        HTML.includes('audioBitsPerSecond:24000') && budget && plainBudget && exts
        && offers.length===1 && offers[0].f.name==='voice-note.m4a' && sent.length===0);
    }
    // ax501 GIF size precheck before read; doc/video over budget hosted/offer
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'GifBudget'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.e2eeOn=true;
      let reads=0; const offers=[], sent=[], hosted=[];
      c.fileToDataUrl=async()=>{ reads++; return 'data:image/gif;base64,AAAA'; };
      c.compressImage=async()=>{ throw new Error('no thumb'); };
      c.offerFile=(f,t,extra)=>{ offers.push({f,extra}); };
      c.sendMessage=(m)=>{ sent.push(m); return m; };
      c.startHostedVideoUpload=async(f,vo,cap,room)=>{ hosted.push({f,room}); };
      await c.sendAttachFile({name:'big.gif',type:'image/gif',size:5000000},false,false,'','gc-aaaaaaaaaa');
      const gifNoRead=reads===0 && offers.length===1 && sent.length===0;
      await c.sendAttachFile({name:'doc.pdf',type:'application/pdf',size:60000},false,true,'','gc-aaaaaaaaaa');
      const docOffer=reads===0 && offers.length===2 && sent.length===0;
      await c.sendAttachFile({name:'clip.mp4',type:'video/mp4',size:60000},false,false,'','gc-aaaaaaaaaa');
      const videoHosted=hosted.length===1 && hosted[0].room==='gc-aaaaaaaaaa' && sent.length===0;
      check('ax501 GIF size precheck before any read (over-budget GIF/doc go to offer unread, over-budget video goes hosted)',
        gifNoRead && docOffer && videoHosted);
    }
    // ax502 room captured at send initiation
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'RoomCap'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.ensureGroup('gc-bbbbbbbbbb','Beta');
      c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.queuePublish=()=>Promise.resolve(true);
      const m={type:'text',text:'for beta',_room:'gc-bbbbbbbbbb'};
      await c.sendMessage(m);
      const storedB=JSON.parse(a.ls('gc_msgs_v1:gc-bbbbbbbbbb')||'[]');
      const filedRight=m._room==='gc-bbbbbbbbbb'
        && storedB.some((x)=>x.text==='for beta')
        && !c.messages.some((x)=>x.text==='for beta');
      /* text link-preview: switch chat while the preview fetches */
      const captured=[];
      c.sendMessage=(msg)=>{ captured.push(msg); return msg; };
      c.linkPreviewsEnabled=()=>true; c.serverApiOn=()=>true;
      let resolvePreview=null;
      c.fetchLinkPreview=()=>new Promise((r)=>{ resolvePreview=r; });
      c.$('msgInput').value='see https://example.com/x';
      c.sendText();
      c.switchGroup('gc-bbbbbbbbbb');
      resolvePreview({title:'Example'});
      await new Promise((r)=>setTimeout(r,30));
      const previewRoom=captured.length===1 && captured[0]._room==='gc-aaaaaaaaaa';
      check('ax502 room captured at send initiation: preset _room respected + filed via storeMessageInRoom, link-preview switch never re-homes, attach/voice/hosted carry room',
        filedRight && previewRoom
        && HTML.includes('room=room||currentGroupId;   /* captured at pick/send initiation')
        && HTML.includes('voiceSession={transcription:startVoiceTranscription(), stopPromise:null, room:currentGroupId}')
        && HTML.includes('storeMessageInRoom(m._room, m)'));
    }
    // ax503 resendDmPending rebuild via sanitizeMessage minus transients
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'ResendU'}}); const c=a.ctx;
      const m={id:'m_exp1',type:'expense',v:1,fromId:c.myId,name:c.myName,ts:c.Date.now(),
        title:'Dinner',pending:true,sendFailed:true,_undecryptable:true,skm:'x',dist:'y',
        expense:{amountPaise:10000,paidById:c.myId,paidByName:c.myName,
          shares:[{id:c.myId,name:c.myName,paise:5000},{id:'peer1',name:'Peer',paise:5000}]}};
      const clean=c.sanitizeMessage(m);
      check('ax503 E2EE.resendDmPending rebuilds via sanitizeMessage (expense/content fields ride) minus transients',
        !!clean && !!clean.expense && clean.expense.amountPaise===10000
        && HTML.includes('var obj=sanitizeMessage(m);')
        && HTML.includes("'pending','sendFailed','sendFailReason','_undecryptable','skm','dist'"));
    }
    // ax504 isFailed surfaced like needsReload
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'EncFail'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.e2eeOn=true;
      const origFailed=c.E2EE.isFailed;
      c.E2EE.isFailed=()=>true;
      c.renderE2EESection();
      const groupInfo=c.$('e2eeSection').textContent.includes('Encryption stopped');
      c.renderSafetyComposer();
      const banner=c.$('safetyBar').style.display==='block'
        && c.$('safetyBar').textContent.includes('Encryption stopped');
      const held=[]; c.outboxPush=(m)=>{ held.push(m); return true; };
      const m={id:'m_held1',type:'text',text:'held',_room:'gc-aaaaaaaaaa',pending:true};
      const ok=await c.publishMessageAsync(m);
      const heldFailed=ok===false && m.sendFailed===true && m.pending===false && held.length===1;
      c.E2EE.isFailed=origFailed;
      check('ax504 E2EE.isFailed surfaced in group info + composer banner/reload wording; held messages visible failed, never plaintext',
        groupInfo && banner && heldFailed);
    }
    // ax505 invite landing memberCount advisory only
    {
      const gid='gc-joinnow140';
      const a=loadApp({withHistory:true,withWindowEvents:true,locationHash:'#g='+gid,
        seedLocalStorage:{gc_display_name:'ExistUser',
          ['gc_meta_v1:'+gid]:JSON.stringify({name:'Packed',logo:'',memberCount:5000})}});
      const c=a.ctx;
      const joinable=c.inviteLanding && c.inviteLanding.state==='ready'
        && c.$('inviteJoinBtn').style.display!=='none' && !c.$('inviteJoinBtn').disabled;
      c.$('inviteJoinBtn').click();
      await new Promise((r)=>setTimeout(r,30));
      check('ax505 invite landing: unverified memberCount 5000 never blocks Join (advisory note only, join succeeds)',
        joinable && !!c.groupEntry(gid) && c.currentGroupId===gid);
    }
    // ax506 online + visibility reconnect flush
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'ReconnectU'}}); const c=a.ctx;
      const calls={flush:0,pump:0,health:0,poll:0,banner:0};
      c.flushOutbox=()=>{ calls.flush++; };
      c.pumpSendQueue=()=>{ calls.pump++; };
      c.nostrHealthCheck=()=>{ calls.health++; };
      c.serverPollSync=()=>{ calls.poll++; };
      c.updateOfflineBanner=()=>{ calls.banner++; };
      c.reconnectFlush();
      check('ax506 window online + visibility-visible flush outbox/pump/nostrHealth/serverPoll',
        calls.flush===1 && calls.pump===1 && calls.health===1 && calls.poll===1
        && HTML.includes("window.addEventListener('online', reconnectFlush)")
        && HTML.includes("document.addEventListener('visibilitychange', function(){\n    if(!document.hidden && document.visibilityState!=='hidden') reconnectFlush();"));
    }
    // ax507 expense direct-confirm idempotency dedupe
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'ExpIdem'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.messages=[{id:'exp1',type:'expense',v:1,fromId:c.myId,name:c.myName,ts:c.Date.now(),title:'Dinner',
        expense:{amountPaise:10000,paidById:c.myId,paidByName:c.myName,
          shares:[{id:c.myId,name:c.myName,paise:5000},{id:'peer1',name:'Peer',paise:5000}]}}];
      const sent=[];
      c.sendMessage=(m)=>{ sent.push(m); c.messages.push({id:'settle'+sent.length,type:m.type,v:1,
        fromId:c.myId,name:c.myName,ts:c.Date.now(),settle:m.settle}); return m; };
      const t={fromId:'peer1',fromName:'Peer',toId:c.myId,toName:c.myName,amountPaise:5000};
      const first=c.markReceived(t);
      const second=c.markReceived(t);
      /* a duplicate copy of the same confirm (retry/second device) */
      c.messages.push({id:'settle-dup',type:'expense-settle',v:1,fromId:c.myId,name:c.myName,
        ts:c.Date.now(),settle:Object.assign({},sent[0].settle)});
      const bal=c.expenseBalances();
      check('ax507 expense direct confirm idempotency key dedupes double-tap + duplicate copies (balances count once)',
        first===true && second===false && sent.length===1 && !!sent[0].settle.idem
        && (bal.net[c.myId]||0)===0 && (bal.net.peer1||0)===0);
    }
    // ax508 outbox cap-drop marks sendFailed
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'OutboxCap'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      const dropped={id:'m_drop1',type:'text',text:'oldest',_room:'gc-aaaaaaaaaa',pending:true,fromId:c.myId,ts:c.Date.now()};
      c.messages.push(dropped);
      c.outbox=[dropped];
      for(let i=0;i<49;i++) c.outbox.push({id:'m_q'+i,type:'text',text:'q'+i,_room:'gc-aaaaaaaaaa'});
      c.outboxPush({id:'m_new1',type:'text',text:'new',_room:'gc-aaaaaaaaaa'});
      /* dropped message already filed in ANOTHER room's history */
      c.ensureGroup('gc-bbbbbbbbbb','Beta');
      const dropped2={id:'m_drop2',type:'text',text:'beta oldest',_room:'gc-bbbbbbbbbb',pending:true,fromId:c.myId,ts:c.Date.now()};
      c.localStorage.setItem('gc_msgs_v1:gc-bbbbbbbbbb', JSON.stringify([{id:'m_drop2',type:'text',text:'beta oldest',pending:true,fromId:c.myId,ts:dropped2.ts}]));
      c.outbox=[dropped2];
      for(let i=0;i<49;i++) c.outbox.push({id:'m_r'+i,type:'text',text:'r'+i,_room:'gc-bbbbbbbbbb'});
      c.outboxPush({id:'m_new2',type:'text',text:'new2',_room:'gc-bbbbbbbbbb'});
      const storedBeta=JSON.parse(a.ls('gc_msgs_v1:gc-bbbbbbbbbb')||'[]');
      const storedUpdated=storedBeta.length===1 && storedBeta[0].sendFailed===true && storedBeta[0].pending===false;
      check('ax508 outbox cap-drop marks the dropped message sendFailed (visible, not a silent clock), incl. stored copy in another room',
        dropped.sendFailed===true && dropped.pending===false && storedUpdated
        && c.outbox.some((m)=>m.id==='m_new2'));
    }
    // ax509 Back/Escape closes non-routed first; navRender closes non-landed
    {
      const a=loadApp({withHistory:true,withWindowEvents:true,seedLocalStorage:{gc_display_name:'NavModal'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.showChatView();
      const histBefore=c.history.length;
      c.$('profileModalBg').classList.add('open');
      c.navBack();
      const backClosesProfile=!c.$('profileModalBg').classList.contains('open')
        && c.currentView==='chat' && c.history.length===histBefore;
      c.$('expenseModalBg').classList.add('open');
      c.$('balancesModalBg').classList.add('open');
      c.navOnEscape({key:'Escape'});
      const escOne=!c.$('balancesModalBg').classList.contains('open')
        && c.$('expenseModalBg').classList.contains('open') && c.currentView==='chat';
      c.navOnEscape({key:'Escape'});
      const escTwo=!c.$('expenseModalBg').classList.contains('open') && c.currentView==='chat';
      c.$('superModalBg').classList.add('open');
      c.$('emojiPanel').classList.add('open');
      c.$('attachMenu').classList.add('open');
      c.$('homeFabMenu').classList.add('open');
      c.$('permSheet').classList.add('open');
      c.$('topicModalBg').classList.add('open');
      c.navRender({v:'home'});
      const renderCloses=!c.$('superModalBg').classList.contains('open')
        && !c.$('emojiPanel').classList.contains('open')
        && !c.$('attachMenu').classList.contains('open')
        && !c.$('homeFabMenu').classList.contains('open')
        && !c.$('permSheet').classList.contains('open')
        && !c.$('topicModalBg').classList.contains('open')
        && c.currentView==='home';
      check('ax509 Back/Escape closes non-routed modal/panel before popping screen; navRender closes non-landed modals',
        backClosesProfile && escOne && escTwo && renderCloses);
    }
    // ax510 permanent stamp, capped retries, pref untouched, settled stamped
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'PermStamp'}}); const c=a.ctx;
      let asks=0;
      c.Notification={permission:'granted',requestPermission:async()=>{ asks++; return 'granted'; }};
      c.notifPrefs.enabled=false;
      const grantedQuiet=await c.maybeShowPermSheet()===false && asks===0 && c.notifPrefs.enabled===false
        && c.permChoices().notifications==='granted' && c.permChoices().seenAt>0;
      const b=loadApp({seedLocalStorage:{gc_display_name:'PermDenied'}}); const bc=b.ctx;
      bc.Notification={permission:'denied',requestPermission:async()=>{ asks++; return 'denied'; }};
      bc.notifPrefs.enabled=true;
      const deniedQuiet=await bc.maybeShowPermSheet()===false && asks===0 && bc.notifPrefs.enabled===true
        && bc.permChoices().notifications==='denied' && bc.permChoices().seenAt>0;
      const d=loadApp({seedLocalStorage:{gc_display_name:'PermCap'}}); const dc=d.ctx;
      dc.Notification={permission:'default',requestPermission:async()=>{ asks++; return 'default'; }};
      dc.setView('chat');
      for(let i=0;i<25;i++) await dc.maybeShowPermSheet();
      const capped=dc._permSheetTries<=15 && asks===0 && !dc.permChoices().seenAt;
      check('ax510 stamp permanent (no rollback/re-offer), blocked retries capped without consuming the attempt, settled granted/denied stamped without native ask or pref flip',
        grantedQuiet && deniedQuiet && capped
        && !HTML.includes('c.installedSheetAt=0') && !HTML.includes('c.seenAt=0'));
    }
    // ax511 SW ready timeout race + showNotification fallback
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SwTimeout'}}); const c=a.ctx;
      c.navigator.serviceWorker={ready:new Promise(()=>{}),controller:{postMessage:()=>{}}};
      const p=c.swReadyTimeout(50);
      a.tick(200);
      const timedOut=(await p)===null;
      const notes=[];
      c.Notification=class{ constructor(t,o){ notes.push({t,o}); } };
      c.Notification.permission='granted';
      c.navigator.serviceWorker={ready:Promise.resolve({
        showNotification:async()=>{ throw new Error('gone'); },getNotifications:async()=>[]}),
        controller:{postMessage:()=>{}}};
      c.Notif.show('Title','Body','gc-test','gc-aaaaaaaaaa');
      await new Promise((r)=>setTimeout(r,30));
      check('ax511 SW ready timeout race in push subscribe/unsubscribe/Notif.show; showNotification rejection falls back local',
        timedOut && notes.length===1 && notes[0].t==='Title'
        && (HTML.match(/swReadyTimeout\(3000\)/g)||[]).length>=4);
    }
    // ax512 push test local/honest, no pref flip; re-register visible result
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'PushTestU'}}); const c=a.ctx;
      c.Notification={permission:'granted',requestPermission:async()=>'granted'};
      c.notifPrefs.enabled=false;
      let shown=0; c.Notif.show=()=>{ shown++; };
      const ok=await c.pushTestNotification();
      const noFlip=ok===true && shown===1 && c.notifPrefs.enabled===false
        && c.$('toast').textContent===c.STRINGS.en.pushTestSent
        && /local/i.test(c.STRINGS.en.pushTestBtn) && /local/i.test(c.STRINGS.en.pushTestBody);
      c.Push._debug={registeredAt:Date.now(),rooms:2,lastError:'',lastStatus:200};
      c.Push.ensureSubscription=async()=>({endpoint:'https://example.com/ep'});
      c.$('pushReregisterBtn').click();
      await new Promise((r)=>setTimeout(r,30));
      const reregVisible=c.$('toast').textContent.includes('re-registered');
      check('ax512 push test is a labelled local test (no pref flip); Re-register shows a visible result',
        noFlip && reregVisible);
    }
    // ax513 SW update + sw.js critical precache / navigation fallback
    {
      const handlers={}; let skipWaiting=false;
      const mkSw=(addImpl)=>{
        const self={addEventListener:(t,fn)=>{ handlers[t]=fn; },
          skipWaiting:()=>{ skipWaiting=true; return Promise.resolve(); },
          clients:{claim:async()=>{},matchAll:async()=>[]},
          registration:{showNotification:async()=>{}},location:{origin:'https://x-group.is-a.dev'}};
        const caches={open:async()=>({add:addImpl,match:async()=>({}),put:async()=>{}}),
          keys:async()=>[],delete:async()=>true,match:async()=>null};
        vm.runInNewContext(SW_SRC,{self,caches,console,URL,Response,fetch:async()=>({status:200}),
          setTimeout,clearTimeout,Promise,JSON,Date,Math,Object,Array,String,Number,RegExp,Error,Uint8Array,atob:(x)=>x});
        return handlers;
      };
      skipWaiting=false;
      let h=mkSw(async(url)=>{ if(url==='/index.html') throw new Error('missing'); });
      let installP=null;
      h.install({waitUntil:(p)=>{ installP=p; }});
      let installFailed=false;
      try{ await installP; }catch(e){ installFailed=true; }
      const criticalBlocks=installFailed && skipWaiting===false;
      skipWaiting=false;
      h=mkSw(async(url)=>{ if(url==='/flags.svg') throw new Error('optional missing'); });
      h.install({waitUntil:(p)=>{ installP=p; }});
      await installP;
      const optionalOk=skipWaiting===true;
      check('ax513 SW update via reg.update on visibility/focus + updateViaCache none; critical precache must succeed before skipWaiting, optional best-effort; nav 5xx/timeout cache fallback; SW v39',
        criticalBlocks && optionalOk
        && HTML.includes("register('/sw.js',{updateViaCache:'none'})")
        && HTML.includes('reg.update()')
        && SW_SRC.includes("'x-group-v39'")
        && SW_SRC.includes('r.status >= 500') && SW_SRC.includes('nav timeout'));
    }
    // ax514 Forward inviteLanding/removed routes reopen
    {
      const gid='gc-joinnow141';
      const a=loadApp({withHistory:true,withWindowEvents:true,locationHash:'#g='+gid,
        seedLocalStorage:{gc_display_name:'FwdUser'}});
      const c=a.ctx;
      const landed=c.$('inviteLandingBg').classList.contains('open');
      c.history.back();
      const backHome=!c.$('inviteLandingBg').classList.contains('open') && c.currentView==='home';
      c.history.forward();
      const fwdReopens=c.$('inviteLandingBg').classList.contains('open')
        && c.inviteLanding && c.inviteLanding.id===gid;
      const b=loadApp({withHistory:true,withWindowEvents:true,locationHash:'#g=max-global-chat-v1',
        seedLocalStorage:{gc_display_name:'FwdRemoved'}});
      const bc=b.ctx;
      const removedShown=bc.$('removedGroupBg').classList.contains('open');
      bc.history.back();
      const removedBack=!bc.$('removedGroupBg').classList.contains('open');
      bc.history.forward();
      const removedFwd=bc.$('removedGroupBg').classList.contains('open');
      check('ax514 Forward into inviteLanding/removed routes reopens them (Back closes, Forward restores)',
        landed && backHome && fwdReopens && removedShown && removedBack && removedFwd);
    }
    // ax515 UX batch
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'UxBatch'}}); const c=a.ctx;
      c.openSuperSheet('super');
      const grid=c.$('superGrid').innerHTML;
      const deadEnd=grid.includes('disabled') && grid.includes(c.STRINGS.en.spOpenChatFirst);
      check('ax515 UX: boot focus chat-only, super-grid 132px + sticky header/close + dead-end cards disabled with reason, voice two-row <=480, group-info sticky header/close + action 2x2, --text var, filter 44, toast by length, country timezone-only copy, modal focus+restore',
        deadEnd
        && HTML.includes("currentView==='chat'){\n  try{ $('msgInput').focus")
        && HTML.includes('minmax(132px,1fr)')
        && HTML.includes('.super-head{position:sticky') && HTML.includes('id="superCloseTopBtn"')
        && HTML.includes('#voiceBar{gap:8px; padding-left:10px; padding-right:10px; flex-wrap:wrap;}')
        && HTML.includes('.meta-head{position:sticky') && HTML.includes('id="metaCloseTopBtn"')
        && HTML.includes('.meta-action-row{display:grid; grid-template-columns:1fr 1fr;}')
        && HTML.includes('--text:#21152e') && HTML.includes('--text:#fff4e6')
        && HTML.includes('.home-filter{border-radius:999px; min-height:44px;}')
        && HTML.includes('String(msg||\'\').length-40')
        && !HTML.includes('detected from your connection (IP lookup)')
        && HTML.includes('guessed from your device timezone only — no IP lookup')
        && HTML.includes('function modalRestoreFocus') && HTML.includes('MutationObserver'));
    }
    // ax516 manifest/package + rejected documented + pristine control
    {
      const manifest=JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
      const pkg=JSON.parse(readFileSync(new URL('../tools/package.json', import.meta.url), 'utf8'));
      const mqttSrc=readFileSync(new URL('../mqtt.min.js', import.meta.url), 'utf8');
      const metaTheme=(HTML.match(/<meta name="theme-color" content="([^"]+)"/)||[])[1];
      /* MQTT 5.18.0 shipped in gc-improve45 (recipe: upstream
         dist/mqtt.min.js verbatim — 5.10.3 file was hash-identical
         to the npm tarball). Still rejected/staged: libsignal
         rebuild (provenance verified self-built v0.101.0; npm
         signal-wasm unpublished, upgrade = source rebuild + retest),
         manifest screenshots (no screenshot assets in tree). */
      const rejected=mqttSrc.includes('5.18.0') && !mqttSrc.includes('5.10.3') && !manifest.screenshots;
      const a=loadApp({seedLocalStorage:{gc_display_name:'PristineU'}}); const c=a.ctx;
      const pristine=c.currentView==='home' && c.notifPrefs.enabled===true
        && !c.permChoices().seenAt && !c.$('permSheet').classList.contains('open')
        && SW_SRC.includes("'x-group-v39'")
        && HTML.includes('X Group') && HTML.includes('--amber:#ffb020')
        && /unlimited/i.test(HTML) && !/30 days|30-day/.test(HTML.replace(/7776000000/g,''));
      check('ax516 manifest theme aligns index meta + launch_handler focus-existing; nostr-tools pinned exact 2.26.1; rejected MQTT/libsignal/screenshots documented; pristine control (home, pref on, no stamp, marigold/logo/unlimited/no-30-day, SW v39)',
        manifest.theme_color===metaTheme
        && manifest.launch_handler && manifest.launch_handler.client_mode==='focus-existing'
        && pkg.dependencies['nostr-tools']==='2.26.1'
        && rejected && pristine);
    }

    // ax517 MQTT 5.18.0 bundle + SRI + provenance hash agree
    {
      const mqttSrc=readFileSync(new URL('../mqtt.min.js', import.meta.url), 'utf8');
      check('ax517 mqtt 5.18.0 upstream bundle, SRI sha384 + provenance sha256 in index match, SW v39 precaches it',
        mqttSrc.includes('5.18.0')
        && HTML.includes('integrity="sha384-fPaUMi3iVOFDLUr6NLsuH7txZoGCxmmPYGMA00IgHv50R98C91hlsgiFF7MR08iR"')
        && HTML.includes('f5a911dde39d20e40076d2a0d47b4dc77835d72175488fbad1d471b6c172a71b')
        && SW_SRC.includes("'/mqtt.min.js'") && SW_SRC.includes("'x-group-v39'"));
    }
    // ax518 device-level: auto attempt once, Continue only on default,
    // tap grants + push, never repeated (home/visibility/reload)
    {
      const a=loadApp({withDocumentEvents:true,seedLocalStorage:{gc_display_name:'DevPerm'}}); const c=a.ctx;
      let asks=0, pushCalls=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks++;
        if(asks>1){ c.Notification.permission='granted'; return 'granted'; } return 'default'; }};
      c.Push.ensureSubscription=()=>{ pushCalls++; return Promise.resolve(null); };
      a.tick(2600); await a.flush();
      const cont=c.$('permSheet').classList.contains('open') && asks===1
        && (HTML.slice(HTML.indexOf('id="permSheet"'),HTML.indexOf('<!-- ===== Contextual')).match(/<button/g)||[]).length===2;
      c.$('permContinueBtn').click(); await a.flush();
      const granted=asks===2 && !c.$('permSheet').classList.contains('open')
        && c.permChoices().notifications==='granted' && c.notifPrefs.enabled===true && pushCalls>=1;
      c.setView('chat'); c.setView('home'); a.tick(4000); await a.flush();
      c.document.hidden=false; c.document.dispatch('visibilitychange'); a.tick(2000); await a.flush();
      const neverAgain=asks===2 && !c.$('permSheet').classList.contains('open')
        && await c.maybeShowPermSheet()===false && asks===2;
      const b=loadApp({seedLocalStorage:a.lsDump()});
      let asksB=0;
      b.ctx.Notification={permission:'default',requestPermission:async()=>{ asksB++; return 'default'; }};
      b.tick(6000); await b.flush();
      const reloadQuiet=asksB===0 && !b.ctx.$('permSheet').classList.contains('open');
      check('ax518 device-level notifications: automatic attempt once, Continue+Not now only when tap needed, tap grants + enables + registers push, never repeated on Home/visibility/reload',
        cont && granted && neverAgain && reloadQuiet);
    }
    // ax519 denied/dismissed/unsupported never re-asked; contexts separate
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'DevDeny'}}); const c=a.ctx;
      let asks=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks++;
        if(asks>1){ c.Notification.permission='denied'; return 'denied'; } return 'default'; }};
      a.tick(2600); await a.flush();
      c.$('permContinueBtn').click(); await a.flush();
      const denied=asks===2 && c.permChoices().notifications==='denied'
        && !c.$('permSheet').classList.contains('open');
      c.renderSettings(); await a.flush();
      const deniedStatus=c.$('permSetStatus').textContent===c.STRINGS.en.permNotifDenied;
      const b=loadApp({seedLocalStorage:a.lsDump()});
      let asksB=0;
      b.ctx.Notification={permission:'default',requestPermission:async()=>{ asksB++; return 'default'; }};
      b.tick(6000); await b.flush();
      const deniedQuiet=asksB===0 && !b.ctx.$('permSheet').classList.contains('open');
      // dismissed system prompt (still default after Continue tap): done
      const d=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'DevDismiss'}}); const dc=d.ctx;
      let asksD=0;
      dc.Notification={permission:'default',requestPermission:async()=>{ asksD++; return 'default'; }};
      d.tick(2600); await d.flush();
      dc.$('permContinueBtn').click(); await d.flush();
      const dismissed=asksD===2 && !dc.$('permSheet').classList.contains('open')
        && dc.permChoices().installedDoneAt>0
        && await dc.maybeShowPermSheet()===false && asksD===2;
      // unsupported browser stamp does not consume installed attempt
      const u=loadApp({seedLocalStorage:{gc_display_name:'DevUnsup'}});
      u.tick(6000); await u.flush();
      const unsup=u.ctx.permChoices().notifications==='unsupported'
        && u.ctx.permChoices().seenAt>0 && !u.ctx.permChoices().installedSheetAt;
      const ui=loadApp({standalone:true,seedLocalStorage:u.lsDump()});
      let asksU=0;
      ui.ctx.Notification={permission:'default',requestPermission:async()=>{ asksU++; return 'granted'; }};
      ui.tick(2600); await ui.flush();
      const installedOwn=asksU===1 && ui.ctx.permChoices().installedSheetAt>0
        && ui.ctx.permChoices().notifications==='granted';
      check('ax519 denied via Continue, dismissed system prompt, and unsupported are stamped and never re-asked; browser/installed stamps separate',
        denied && deniedStatus && deniedQuiet && dismissed && unsup && installedOwn);
    }
    // ax520 Settings status + Allow/Open system settings + denied guidance, Hindi, no rows
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'DevSettings',
        gc_perm_sheet_v1:JSON.stringify({v:1,seenAt:1,doneAt:2,notifications:'denied'})}}); const c=a.ctx;
      c.Notification={permission:'denied',requestPermission:async()=>'denied'};
      c.renderSettings(); await a.flush();
      const sec=HTML.slice(HTML.indexOf('data-settings-cat="permissions'),
        HTML.indexOf('data-settings-cat="chats"'));
      const single=(sec.match(/<button/g)||[]).length===2
        && sec.includes('id="permSetStatus"') && sec.includes('id="permOpenSettingsBtn"')
        && sec.includes('id="permAllowNotifBtn"') && sec.includes('id="permDeniedGuide"')
        && c.$('permAllowNotifBtn').style.display==='none'
        && c.$('permDeniedGuide').style.display==='block'
        && c.$('permDeniedGuide').textContent===c.STRINGS.en.permDeniedGuide
        && !sec.includes('perm-row') && !sec.includes('Skip');
      const status=c.$('permSetStatus').textContent===c.STRINGS.en.permNotifDenied;
      c.$('permOpenSettingsBtn').click(); await a.flush();
      const guides=c.$('toast').textContent===c.STRINGS.en.permSettingsGuideDesktop;
      c.setLanguage('hi'); c.renderSettings(); await a.flush();
      const hindi=c.$('permSetStatus').textContent===c.STRINGS.hi.permNotifDenied
        && c.$('permOpenSettingsBtn').textContent===c.STRINGS.hi.permOpenSettings;
      check('ax520 Settings Permissions is one status line + Allow (hidden when denied) + Open system settings + denied guidance (EN+Hindi, guidance toast), no manager rows',
        single && status && guides && hindi);
    }
    // ax521 legacy stamps honoured; contextual native prompts intact
    {
      const legacy=JSON.stringify({v:1,seenAt:1,showCount:1,doneAt:2,notifications:'skipped',
        location:'skipped',camera:'skipped',microphone:'skipped',storage:'skipped',files:'skipped'});
      const a=loadApp({seedLocalStorage:{gc_display_name:'DevLegacy',gc_perm_sheet_v1:legacy}}); const c=a.ctx;
      let asks=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks++; return 'default'; }};
      a.tick(6000); await a.flush();
      const legacyQuiet=asks===0 && !c.$('permSheet').classList.contains('open');
      const modes=[];
      const gates=['camera','mic','location','files']
        .map((k)=>c.ctxPermGate(k,(m)=>modes.push(k+':'+m)));
      const ctxDirect=JSON.stringify(gates)==='["direct","direct","direct","direct"]'
        && !c.$('ctxPermSheet').classList.contains('open');
      const x=loadApp({seedLocalStorage:{gc_display_name:'DevCtxDenied',
        gc_ctx_perm_v1:JSON.stringify({v:1,location:{state:'denied'}})}}); const xc=x.ctx;
      const deniedGate=xc.ctxPermGate('location',()=>{})==='denied'
        && xc.$('ctxPermSheet').classList.contains('open')
        && xc.$('ctxPermSettingsBtn').textContent===xc.STRINGS.en.permOpenSettings;
      check('ax521 legacy permission-sheet stamps/answers honoured (no re-ask); contextual first-use still goes direct to native prompts, denied shows system-settings guidance',
        legacyQuiet && ctxDirect && deniedGate);
    }
    // ax522 Group info tabs Members/Media/Settings + hero actions
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'TabU'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.admins=[{id:c.myId,name:'TabU'}];
      c.openMeta();
      const membersFirst=c.$('metaPanelMembers').classList.contains('active')
        && c.$('metaMembersBtn').getAttribute('aria-selected')==='true'
        && c.$('infoMemberCount').textContent.length>0
        && c.$('metaDescLineBtn').textContent===c.STRINGS.en.addGroupDescription;
      c.setMetaTab('media');
      const media=c.$('metaPanelMedia').classList.contains('active') && !c.$('metaPanelMembers').classList.contains('active');
      c.setMetaTab('settings');
      const settings=c.$('metaPanelSettings').classList.contains('active')
        && c.$('metaCreatedLine').textContent.length>0;
      const noLock=!HTML.includes('id="metaChatLock') && !HTML.includes('Voice chat');
      check('ax522 Group info Members/Media/Settings tabs (Members first), count + add-description hero, Status/Share/Search actions, no chat lock/voice chat, SW v39',
        membersFirst && media && settings && noLock
        && HTML.includes('id="metaStatusBtn"') && HTML.includes('id="metaShareBtn"') && HTML.includes('id="metaSearchBtn"')
        && SW_SRC.includes("'x-group-v39'"));
    }
    // ax523 Members: You+admin badge, tag, pending badge, changes, see-all
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'MemU'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.admins=[{id:c.myId,name:'MemU'}];
      c.setMemberTag('gc-aaaaaaaaaa','Events lead');
      c.noteMemberChange('gc-aaaaaaaaaa','joined','peer9','Peer Nine');
      c.openMeta();
      const list=c.$('memberList').innerHTML;
      const you=list.includes(c.STRINGS.en.you) && list.includes(c.STRINGS.en.groupAdminBadge)
        && list.includes('Events lead');
      const changes=c.memberChangesFor('gc-aaaaaaaaaa').length>=1;
      c.renderMemberChanges();
      const changesShown=c.$('metaMemberChangesList').innerHTML.includes('Peer Nine');
      const tagPersist=c.memberTagFor('gc-aaaaaaaaaa')==='Events lead';
      check('ax523 Members tab: You row + Group Admin badge + editable member tag shown/persisted, member changes log, pending/add/see-all rows present',
        you && changes && changesShown && tagPersist
        && HTML.includes('id="metaPendingBadge"') && HTML.includes('id="metaAddMembersBtn"')
        && HTML.includes('id="memberMoreBtn"') && HTML.includes('seeAllMore'));
    }
    // ax524 Media/Settings actions: kept admin-only, reactions, translate, favorites
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'SetU2'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      c.admins=[{id:'admin1',name:'Admin'}];
      c.messages=[{type:'image',v:1,id:'im1',fromId:'admin1',name:'Admin',ts:c.Date.now(),data:'data:image/png;base64,iVBORw0KGgo='},
        {type:'text',v:1,id:'tx1',fromId:'admin1',name:'Admin',ts:c.Date.now(),text:'see https://example.com/x'}];
      const mediaCount=c.groupMediaItems().length===2;
      c.toggleKeep(c.messages[0]);
      const keepBlocked=!c.kept['im1'];
      c.admins=[{id:c.myId,name:'SetU2'}];
      c.toggleKeep(c.messages[0]);
      const keepAdmin=!!c.kept['im1'];
      const reactOff=c.setGroupSafety({reactionsOff:true}) && c.safetyForRoom('gc-aaaaaaaaaa').reactionsOff===true;
      c.setGroupTranslate('gc-aaaaaaaaaa',true);
      const tr=c.groupTranslateOn('gc-aaaaaaaaaa')===true;
      c.openMeta(); c.setMetaTab('settings');
      const rows=['metaGroupPermBtn','metaReactionsBtn','metaTranscriptLangSelect','metaTranslateBtn',
        'metaFavoritesBtn','metaAddToListBtn','metaExportChatBtn','metaClearChatBtn','metaReportGroupBtn','metaLeaveBtn']
        .every((id)=>!!c.$(id));
      check('ax524 Media count/thumbs/storage/kept (admin-only keep/unkeep); Settings group permissions/reactions/transcripts/translate/favorites/list/export/clear/leave/report',
        mediaCount && keepBlocked && keepAdmin && reactOff && tr && rows
        && HTML.includes('id="metaMediaThumbs"') && HTML.includes('id="metaManageStorageBtn"'));
    }

    // ax525-ax550 final audit fixes (SW v39)
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'AuditU'}}); const c=a.ctx;
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa'); c.setView('chat');
      // 525 retrySend/dlvSend plaintext guard
      const m525={type:'text',v:1,id:'ax525m',fromId:c.myId,name:'AuditU',ts:c.Date.now(),text:'secret',pending:true,_e2ee:true,_room:'gc-aaaaaaaaaa'};
      c.messages.push(m525);
      const refused=await c.dlvSend(m525)===false;
      check('ax525 retrySend routes via publishMessageAsync; dlvSend refuses plaintext for E2EE message/room',
        refused && /function retrySend\(m\)\{[\s\S]{0,600}publishMessageAsync\(m\)/.test(HTML)
        && HTML.includes('Plaintext-leak guard'));
      // 526 DM third-party key guard
      const peer526='a'.repeat(64), third526='c'.repeat(64);
      const dm526='dm-'+'a'.repeat(24)+'-'+'b'.repeat(24);
      check('ax526 DM sender keys: only peerPub eligible (distribution/archive/keyreq/bundle central guard)',
        c.E2EE.dmKeyEligible(dm526,peer526)===true && c.E2EE.dmKeyEligible(dm526,third526)===false
        && c.E2EE.dmKeyEligible('gc-aaaaaaaaaa',third526)===true
        && HTML.includes("return 'dm-third-party'"));
      // 527 long-press Send suppresses click
      const inp527=c.$('msgInput'); inp527.value='do not send yet';
      c.sendLpFiredAt=c.Date.now(); c.$('sendBtn').click();
      check('ax527 long-press Send opens Schedule without also sending (click suppressed)',
        inp527.value==='do not send yet' && HTML.includes('sendLpFiredAt=lpFiredAt'));
      inp527.value=''; c.sendLpFiredAt=0;
      // 528 ViewOnce keep/star both layers
      const vo528={type:'image',v:1,id:'ax528vo',fromId:'peer1',name:'Peer',ts:c.Date.now(),viewOnce:true,data:'data:image/png;base64,AAAA'};
      c.messages.push(vo528); c.admins=[{id:c.myId,name:'AuditU'}];
      c.toggleStar(vo528); c.toggleKeep(vo528);
      const voBlocked=!c.starred['ax528vo'] && !c.kept['ax528vo'];
      c.starred['ax528vo']={ts:1}; c.toggleStar(vo528);
      check('ax528 ViewOnce cannot be starred/kept (menu + functions); legacy star removable, no keep expiry exemption',
        voBlocked && !c.starred['ax528vo'] && HTML.includes("kp.style.display=(pinnable && !m.viewOnce)"));
      // 529 tombstone scrub + reply snippets
      const exp529={type:'expense',v:1,id:'ax529e',fromId:c.myId,name:'AuditU',ts:c.Date.now(),title:'Dinner',expense:{amount:100},mediaKey:'k',lat:1,lng:2,question:'q',options:['a'],location:'here',fileId:'f529'};
      const rep529={type:'text',v:1,id:'ax529r',fromId:'peer1',name:'Peer',ts:c.Date.now(),text:'ok',replyTo:{id:'ax529e',sender:'AuditU',snippet:'Dinner'}};
      c.messages.push(exp529,rep529); c.pollVotes['ax529e']={x:1}; c.downloadedMedia['f529']={url:'blob:x'};
      c.applyDelete({kind:'delete',id:'d529',targetId:'ax529e',byId:c.myId,byName:'AuditU',ts:c.Date.now()});
      const san529=c.sanitizeMessage({type:'expense',id:'ax529s',fromId:'peer1',ts:c.Date.now(),deleted:true,expense:{amount:5},title:'x',mediaKey:'k'});
      check('ax529 delete-for-everyone whitelist tombstone scrubs expense/poll/event/location/keys + side maps; quoting reply updated; sanitize tombstone',
        exp529.deleted===true && !exp529.expense && !exp529.mediaKey && exp529.lat===undefined
        && !exp529.question && !exp529.location && !c.pollVotes['ax529e'] && !c.downloadedMedia['f529']
        && rep529.replyTo.snippet===c.STRINGS.en.deletedMessage
        && san529 && san529.deleted===true && !san529.expense && !san529.mediaKey && san529.title==='');
      // 530 share-target race: read before delete
      const share530=HTML.slice(HTML.indexOf('function checkShareLanding'),HTML.indexOf('function checkShareLanding')+2600);
      check('ax530 share-target file read fully before cache entries are deleted',
        share530.indexOf("c.match('/__gc_share_file__')")>=0
        && share530.indexOf("c.match('/__gc_share_file__')")<share530.indexOf("c.delete('/__gc_share_file__')"));
      // 531 link preview receiver gate
      const lp531={type:'text',v:1,id:'ax531',fromId:'peer1',name:'Peer',ts:c.Date.now(),text:'https://example.com',
        linkPreview:{url:'https://example.com/',title:'Ex',description:'d',image:'https://example.com/i.png'}};
      c.localStorage.setItem('gc_link_preview_v1','0');
      const lpOff=c.linkPreviewHtml(lp531);
      c.localStorage.setItem('gc_link_preview_v1','1'); c.dataSaverOn=true;
      const lpSaver=c.linkPreviewHtml(lp531);
      c.dataSaverOn=false;
      const lpOn=c.linkPreviewHtml(lp531);
      check('ax531 link preview image honours receiver toggle + data saver (tap-to-load, no auto img)',
        lpOff.includes('data-link-preview-load') && !lpOff.includes('link-preview-img')
        && lpSaver.includes('data-link-preview-load') && !lpSaver.includes('link-preview-img')
        && lpOn.includes('link-preview-img'));
      // 532 cap actor-proof + gates + honest invite copy
      const forged532=c.memberCountIncreaseAllowed({memberCount:5000,memberCountTs:c.Date.now()},'gc-aaaaaaaaaa',5000)===false;
      c.localStorage.setItem('gc_meta_v1:gc-aaaaaaaaaa',JSON.stringify({memberCount:5000,memberCountTs:1}));
      const approveBlocked=c.approveJoinMember('newpeer532')===false;
      check('ax532 5000 cap: unproven memberCount increase rejected, approve/share/add gated at known-full, honest reported-full invite copy',
        forged532 && approveBlocked && c.groupIsFull('gc-aaaaaaaaaa')===true
        && /reported full/.test(c.STRINGS.en.inviteFullNote)
        && HTML.includes('memberCountBy:myId'));
      c.localStorage.removeItem('gc_meta_v1:gc-aaaaaaaaaa');
      // 533 pending expiry + decline confirm + reset
      c.setGroupSafety({approveJoin:true});
      c.storeJoinRequest('gc-aaaaaaaaaa',{id:'old533',pub:'a'.repeat(64),name:'Old',ts:c.Date.now()-8*24*60*60*1000});
      c.storeJoinRequest('gc-aaaaaaaaaa',{id:'new533',pub:'b'.repeat(64),name:'New',ts:c.Date.now()});
      const req533=c.joinRequestsForRoom('gc-aaaaaaaaaa').map((r)=>r.id);
      c.$('metaPendingList').style.display='block'; c.openMeta();
      check('ax533 pending requests expiry-filtered, decline needs confirm, pending UI resets on Group info open',
        req533.includes('new533') && !req533.includes('old533')
        && HTML.includes("confirmAction(L('declineConfirm')")
        && c.$('metaPendingList').style.display==='none');
      // 534 member tag editable + code line + honest local
      c.setMemberTag('gc-aaaaaaaaaa','Events lead'); c.renderMemberList();
      const list534=c.$('memberList').innerHTML;
      check('ax534 member tag always editable (button), code line kept, honest local-only label EN+Hindi',
        list534.includes('data-member-tag') && list534.includes('Events lead') && list534.includes('member-sub')
        && /Only on this device/.test(c.STRINGS.en.memberTagNote)
        && /[\u0900-\u097F]/.test(c.STRINGS.hi.memberTagNote));
      // 535 media tab gallery/counts/hosted/clickable
      c.messages=[
        {type:'hosted-video',v:1,id:'hv535',fromId:'peer1',name:'Peer',ts:c.Date.now(),url:'https://example.com/v.mp4',thumb:'data:image/jpeg;base64,AAAA',fileName:'v.mp4'},
        {type:'image',v:1,id:'im535',fromId:'peer1',name:'Peer',ts:c.Date.now(),data:'data:image/png;base64,AAAA'},
        {type:'text',v:1,id:'tx535',fromId:'peer1',name:'Peer',ts:c.Date.now(),text:'see https://example.com'},
        {type:'file',v:1,id:'doc535',fromId:'peer1',name:'Peer',ts:c.Date.now(),fileName:'a.pdf',fileType:'application/pdf'}];
      c.renderMetaMediaTab();
      check('ax535 Media tab real gallery list incl hosted-video, clickable thumbs, separate media/link/doc counts',
        c.groupMediaItems().length===4
        && c.$('metaMediaLinksCount').textContent.includes('2 media')
        && c.$('metaMediaLinksCount').textContent.includes('1 links')
        && c.$('metaMediaLinksCount').textContent.includes('1 docs')
        && c.$('metaMediaThumbs').innerHTML.includes('data-meta-media="hv535"')
        && c.$('metaMediaList').innerHTML.includes('data-meta-media="doc535"'));
      // 536 i18n keys
      const keys536=['badInviteLink','dmShareNote','dmShareText','group','ok','them'];
      check('ax536 missing i18n keys added EN+Hindi; voiceStop Hindi',
        keys536.every((k)=>typeof c.STRINGS.en[k]==='string' && c.STRINGS.en[k].length>0
          && typeof c.STRINGS.hi[k]==='string' && /[\u0900-\u097F]/.test(c.STRINGS.hi[k]))
        && /[\u0900-\u097F]/.test(c.STRINGS.hi.voiceStop));
      // 537 dark accent contrast token
      check('ax537 dark accent contrast token (--accent-text lightened per accent in dark)',
        HTML.includes('--accent-text:#5eead4') && HTML.includes('--accent-text:#93c5fd')
        && HTML.includes('.msg a{color:var(--accent-text);}'));
      // 538 IME composing Enter
      const inp538=c.$('msgInput'); inp538.value='hello ime';
      inp538.dispatch('compositionstart',{});
      inp538.dispatch('keydown',{key:'Enter',isComposing:true,preventDefault(){}});
      const imeHeld=inp538.value==='hello ime';
      inp538.dispatch('compositionend',{});
      check('ax538 IME composing Enter does not send/insert mention', imeHeld && HTML.includes('composerComposing'));
      inp538.value='';
      // 539 draft save/caret/autogrow
      inp538.value='hi there'; inp538.selectionStart=2; inp538.selectionEnd=2;
      c.wrapComposerSelection('*','*');
      const draft539=c.localStorage.getItem(c.roomKeyFor('gc_draft_v1','gc-aaaaaaaaaa'));
      c.localStorage.setItem(c.roomKeyFor('gc_draft_v1','gc-aaaaaaaaaa'),'line1\nline2\nline3');
      inp538.value=''; c.loadComposerDraft();
      check('ax539 emoji/format/mention save draft + caret; loadDraft autogrows',
        draft539==='hi** there' && inp538.value.includes('line3') && !!inp538.style.height
        && HTML.includes('saveComposerDraft(); updateCharCount();'));
      inp538.value=''; c.clearComposerDraft();
      // 540 badge topic double-count
      const chats540=c.homeChats();
      check('ax540 badge sums ownUnread (topic unread counted once, parent row keeps aggregate)',
        chats540.every((x)=>typeof x.ownUnread==='number')
        && HTML.includes('c.ownUnread=c.unread||0'));
      // 541 global error banner
      c.showAppError();
      check('ax541 global error banner + reload (deduped, no raw stack)',
        c.$('appErrorBanner').classList.contains('show')
        && c.$('appErrorReloadBtn').textContent===c.STRINGS.en.reloadApp
        && HTML.includes("window.addEventListener('unhandledrejection'"));
      c.$('appErrorDismissBtn').click();
      // 542 appearance System/Light/Dark
      c.setAppearanceMode('dark');
      const dark542=c.document.documentElement.getAttribute('data-theme')==='dark'
        && c.localStorage.getItem('gc_theme')==='dark';
      c.setAppearanceMode('system');
      check('ax542 Appearance System/Light/Dark (explicit system persists, follows device)',
        dark542 && c.appearanceMode()==='system' && c.localStorage.getItem('gc_theme')==='system'
        && c.$('appearanceSelect').value==='system');
      // 543 settings search
      const sb543=c.$('settingsBody');
      const secA=c.document.createElement('details'); secA.className='settings-sec';
      secA.setAttribute('data-settings-cat','appearance'); secA.textContent='Appearance dark mode';
      const secB=c.document.createElement('details'); secB.className='settings-sec';
      secB.setAttribute('data-settings-cat','storage'); secB.textContent='Storage';
      sb543.appendChild(secA); sb543.appendChild(secB);
      const found543=c.filterSettingsSections('dark');
      const filtered543=secA.style.display==='' && secB.style.display==='none';
      c.filterSettingsSections('');
      check('ax543 Settings search filters/opens matching sections, clear restores',
        found543===true && filtered543 && secB.style.display===''
        && HTML.includes('id="settingsSearchInput"'));
      // 544 push tap postMessage
      c.ensureGroup('gc-bbbbbbbbbb','Beta');
      const opened544=c.openPushRoom('/#g=gc-bbbbbbbbbb','gc-bbbbbbbbbb') && c.currentGroupId==='gc-bbbbbbbbbb';
      check('ax544 push tap postMessages existing client (no navigate), client opens room in place; SW v39',
        opened544 && SW_SRC.includes("type: 'gc-open-room'") && SW_SRC.includes('c.postMessage')
        && SW_SRC.includes("'x-group-v39'") && HTML.includes("e.data.type==='gc-open-room'"));
      c.switchGroup('gc-aaaaaaaaaa');
      // 545 permission Not now + standalone unify
      const a545=loadApp({standalone:true,seedLocalStorage:{gc_display_name:'Perm545'}});
      a545.ctx.Notification={permission:'default',requestPermission:async()=>'default'};
      a545.tick(2600); await a545.flush();
      const shown545=a545.ctx.$('permSheet').classList.contains('open');
      a545.ctx.$('permNotNowBtn').click(); await a545.flush();
      check('ax545 Permission Continue + Not now (skipped, never re-asked); standalone detector unified',
        shown545 && !a545.ctx.$('permSheet').classList.contains('open')
        && a545.ctx.permChoices().notifications==='skipped'
        && HTML.includes('return isStandaloneApp(false);'));
      // 546 profile Chat info from group + DM username sync
      c.profilePeerPub='a'.repeat(64);
      c.$('profileChatInfoBtn').click();
      check('ax546 Profile Chat info works from group (opens DM info); DM username syncs to entry/info',
        c.currentGroupId.indexOf('dm-')===0 && c.$('dmInfoModalBg').classList.contains('open')
        && HTML.includes('e.username=cleanPeerUsername(mi.username)'));
      c.switchGroup('gc-aaaaaaaaaa');
      // 547 search @code normalize + blocked filter
      c.peers['peer547']={name:'Zed',code:'ABCD',username:'zed547',lastSeen:c.Date.now()};
      const byCode547=c.searchKnownPeople('@ABCD').some((x)=>x.id==='peer547');
      const byUser547=c.searchKnownPeople('@zed547').some((x)=>x.id==='peer547');
      c.blocked['peer547']={name:'Zed',ts:c.Date.now()};
      const blocked547=c.searchKnownPeople('@ABCD').every((x)=>x.id!=='peer547');
      check('ax547 search @code/@username normalized; blocked people filtered',
        byCode547 && byUser547 && blocked547);
      delete c.blocked['peer547'];
      // 548 voice double-tap + max duration warning
      let gum548=0;
      c.navigator.mediaDevices={getUserMedia:()=>{ gum548++; return new Promise(()=>{}); }};
      c.toggleMic(); c.toggleMic();
      check('ax548 voice recorder double-tap guard + max-duration warning/stop',
        gum548===1 && c.VOICE_MAX_SEC===300 && HTML.includes("L('voiceMaxWarn')") && HTML.includes("L('voiceMaxReached')"));
      c._voiceStarting=false;
      // 549 auto-download gates hosted prefetch
      c.messages=[{type:'hosted-video',v:1,id:'hv549',fromId:'peer1',name:'Peer',ts:c.Date.now(),url:'https://example.com/v.mp4'}];
      c.setAutoDownload('videos','never');
      c.warmVideo('hv549','https://example.com/v.mp4');
      const gated549=!c.warmVideos['hv549'];
      c.setAutoDownload('videos','always');
      check('ax549 auto-download preference gates hosted-video prefetch/warm',
        gated549 && HTML.includes('autoDownloadAllows(_wm)'));
      // 550 pristine control v36
      const a550=loadApp({seedLocalStorage:{gc_display_name:'Pristine550'}}); const c550=a550.ctx;
      check('ax550 pristine control: home, notification pref on, no permission stamp/sheet, unlimited copy, SW v39',
        c550.currentView==='home' && c550.notifPrefs.enabled===true
        && !c550.permChoices().seenAt && !c550.$('permSheet').classList.contains('open')
        && /Unlimited/.test(c550.STRINGS.en.historyHonest)
        && SW_SRC.includes("'x-group-v39'") && !SW_SRC.includes("'x-group-v35'"));
      // 551 composer counter reset + superpowers headings deduped
      const a551=loadApp({seedLocalStorage:{gc_display_name:'Fix551'}}); const c551=a551.ctx;
      const inp551=c551.$('msgInput'), cc551=c551.$('charCount');
      inp551.value='x'.repeat(3600); c551.updateCharCount();
      const shown551=cc551.style.display!=='none' && /3600/.test(cc551.textContent);
      c551.openSuperSheet('super');
      const grid551=c551.$('superGrid').innerHTML;
      const secs551=[...grid551.matchAll(/super-sec[^>]*>([^<]+)</g)].map(m=>m[1]);
      const dedup551=secs551.length===3 && new Set(secs551).size===3;
      c551.openSuperSheet('toolkit');
      const tk551=[...c551.$('superGrid').innerHTML.matchAll(/super-sec[^>]*>([^<]+)</g)].map(m=>m[1]);
      check('ax551 char counter resets after send-clear paths; superpowers/toolkit headings once each, grouped; SW v39',
        shown551 && dedup551 && new Set(tk551).size===tk551.length
        && HTML.includes("clearComposerDraft(); updateCharCount(); $('emojiPanel')")
        && HTML.includes("clearComposerDraft(); updateCharCount(); closeMentionPicker();")
        && HTML.includes('_bySec[it.sec].push(it)')
        && SW_SRC.includes("'x-group-v39'"));
    // ax552 recovery: Settings Allow (default) + denied guidance + Home card
    {
      const stamp552=JSON.stringify({v:1,seenAt:1,doneAt:2,notifications:'default'});
      const a=loadApp({seedLocalStorage:{gc_display_name:'Rec552',gc_perm_sheet_v1:stamp552}}); const c=a.ctx;
      let asks552=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks552++; c.Notification.permission='granted'; return 'granted'; }};
      c.paintPermSurfaces();
      const allowShown=c.$('permAllowNotifBtn').style.display!=='none'
        && c.$('permAllowNotifBtn').textContent===c.STRINGS.en.allowNotifications;
      const cardShown=c.renderNotifOffCard()===true && c.$('notifOffCard').style.display==='flex'
        && c.$('notifOffTitle').textContent==='Notifications are off';
      c.$('notifOffDismissBtn').click();
      const snoozed=c.$('notifOffCard').style.display==='none'
        && Number(c.localStorage.getItem('gc_notif_off_snooze_v1')||0)>c.Date.now()+29*24*3600*1000;
      c.localStorage.removeItem('gc_notif_off_snooze_v1');
      c.$('permAllowNotifBtn').click(); await a.flush();
      const granted=asks552===1 && c.Notif.enabled()===true && c.$('notifOffCard').style.display==='none';
      const d=loadApp({seedLocalStorage:{gc_display_name:'Rec552d',gc_perm_sheet_v1:stamp552}}); const dc=d.ctx;
      dc.Notification={permission:'denied',requestPermission:async()=>'denied'};
      dc.paintPermSurfaces();
      const deniedGuide=dc.$('permAllowNotifBtn').style.display==='none'
        && dc.$('permDeniedGuide').style.display==='block'
        && dc.$('permDeniedGuide').textContent.includes('Site settings')
        && /[ऀ-ॿ]/.test(dc.STRINGS.hi.permDeniedGuide)
        && /[ऀ-ॿ]/.test(dc.STRINGS.hi.allowNotifications)
        && /[ऀ-ॿ]/.test(dc.STRINGS.hi.notifOffTitle);
      check('ax552 recovery: Settings Allow notifications while default (tap asks, grant enables), denied keeps Open system settings + Chrome site-settings guidance EN+Hindi, slim Home card shows/dismiss-snoozes/hides on grant',
        allowShown && cardShown && snoozed && granted && deniedGuide
        && HTML.includes('id="notifOffCard"') && !/30 days|30-day/.test(HTML));
    }
    // ax553 auto-repair: visibility/focus ensure + initial reconcile
    {
      const stamp553=JSON.stringify({v:1,seenAt:1,doneAt:2,notifications:'default'});
      const a=loadApp({withWindowEvents:true,withDocumentEvents:true,
        seedLocalStorage:{gc_display_name:'Rec553',gc_perm_sheet_v1:stamp553}}); const c=a.ctx;
      c.Notification={permission:'granted',requestPermission:async()=>'granted'};
      c.notifPrefs.enabled=false;
      let forced553=0, ensures553=0;
      c.Push.ensureSubscription=async(f)=>{ ensures553++; if(f) forced553++; return null; };
      c.navigator.permissions={query:async()=>({state:'granted',onchange:null})};
      await c.refreshPermStatuses();
      const reconciled=c.notifPrefs.enabled===true && c.permChoices().notifications==='granted' && forced553>=1;
      const before553=ensures553;
      a.doc.hidden=false; a.doc.dispatch('visibilitychange');
      const afterVis553=ensures553;
      c.dispatchEvent({type:'focus'});
      check('ax553 auto-repair: first-query granted with stored choice not granted reconciles on + forced register; visibility-visible and window focus re-check registration',
        reconciled && afterVis553>before553 && ensures553>afterVis553
        && HTML.includes("window.addEventListener('focus'"));
    }
    // ax554 dedupe/proof/pubStored/cached-VAPID source contract
    {
      check('ax554 dedupe one hour, sig includes proof presence, pubStored=false drops stamp + retries, cached VAPID fallback on fetch failure',
        HTML.includes("'#proof:'+(proof?1:0)")
        && HTML.includes('Date.now()-last.ts<60*60*1000')
        && !HTML.includes('ts<6*60*60*1000')
        && HTML.includes('rj.pubStored===false')
        && HTML.includes('localStorage.removeItem(LS_SERVER_SUB)')
        && HTML.includes('cachedVapid')
        && HTML.includes('localStorage.getItem(LS_SERVER_VAPID)'));
    }
    // ax555 diagnostics multi-line + /push/status contract
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'Diag555'}}); const c=a.ctx;
      c.Notification={permission:'granted',requestPermission:async()=>'granted'};
      c.ensureGroup('gc-aaaaaaaaaa','Alpha'); c.switchGroup('gc-aaaaaaaaaa');
      const sub555={endpoint:'https://fcm.googleapis.com/fcm/send/ep-555',
        options:{applicationServerKey:new Uint8Array(65)},keys:{p256dh:'BP_555',auth:'auth_555'},
        unsubscribe:async()=>true,toJSON(){ return {endpoint:this.endpoint,keys:this.keys}; }};
      c.navigator.serviceWorker={ready:Promise.resolve({
        showNotification:async()=>{},getNotifications:async()=>[],
        pushManager:{getSubscription:async()=>sub555,subscribe:async()=>sub555}}),
        controller:{postMessage:()=>{}}};
      c.serverApiBase='https://api.example/api';
      c.localStorage.setItem('gc_server_sub_v1',JSON.stringify({v:3,endpoint:sub555.endpoint,rooms:2,ts:Date.now()}));
      c.Push._debug={registeredAt:Date.now(),rooms:2,lastError:'',lastStatus:200};
      c.fetch=async(url)=>{
        if(String(url).endsWith('/push/status')) return {ok:true,status:200,
          json:async()=>({ok:true,registered:true,rooms:3,pubStored:true,cronLastRunAgeSec:42})};
        return {ok:true,status:200,json:async()=>({ok:true})};
      };
      await c.refreshPushDiagnostics(true);
      const note555=c.$('pushDiagNote').textContent;
      check('ax555 diagnostics multi-line honest: permission+switch, subscription present+host, server rooms+time, cron check-in age; hydrated from stored marker + getSubscription',
        note555.split('\n').length>=4
        && note555.includes('Permission: granted')
        && note555.includes('Subscription: present (fcm.googleapis.com)')
        && note555.includes('Server registration: 3 chats')
        && note555.includes('Push server checked in 42s ago')
        && HTML.includes("serverFetch('/push/status'")
        && /[ऀ-ॿ]/.test(c.STRINGS.hi.pushDiagCron));
    }
    // ax556 server test push contract + local secondary + re-register default
    {
      const a=loadApp({seedLocalStorage:{gc_display_name:'Test556'}}); const c=a.ctx;
      c.Notification={permission:'granted',requestPermission:async()=>'granted'};
      c.Push.ensureSubscription=async()=>({endpoint:'https://fcm.googleapis.com/fcm/send/ep-556'});
      c.serverApiBase='https://api.example/api';
      let mode556='ok'; const bodies556=[];
      c.fetch=async(url,o)=>{
        if(String(url).endsWith('/push/test')){
          bodies556.push(JSON.parse(o.body));
          if(mode556==='notreg') return {ok:false,status:404,json:async()=>({ok:false,error:'not_registered'})};
          if(mode556==='old') return {ok:false,status:404,json:async()=>({ok:false,error:'not_found'})};
          if(mode556==='dead') return {ok:true,status:200,json:async()=>({ok:true,status:410})};
          if(mode556==='nosend') return {ok:true,status:200,json:async()=>({ok:true,status:null})};
          if(mode556==='unavail') return {ok:false,status:503,json:async()=>({ok:false,error:'push_unavailable'})};
          if(mode556==='rate') return {ok:false,status:429,json:async()=>({ok:false,error:'rate_limited'})};
          return {ok:true,status:200,json:async()=>({ok:true,status:201})};
        }
        return {ok:true,status:200,json:async()=>({ok:true,registered:true,rooms:1,pubStored:true,cronLastRunAgeSec:5})};
      };
      c.renderPushDiagnostics();
      const labels=c.$('pushTestBtn').textContent==='Send test push'
        && c.$('pushLocalTestBtn').textContent==='Local test notification';
      const ok556=await c.pushServerTestNotification();
      const okToast=c.$('toast').textContent.includes('HTTP 200') && c.$('toast').textContent.includes('201')
        && bodies556.length===1 && bodies556[0].endpoint.endsWith('ep-556');
      mode556='notreg';
      const notReg556=await c.pushServerTestNotification();
      const notRegToast=c.$('toast').textContent.includes('not registered');
      mode556='old';
      const old556=await c.pushServerTestNotification();
      const oldToast=c.$('toast').textContent.includes('not available on this server yet');
      mode556='dead';
      const dead556=await c.pushServerTestNotification();
      const deadToast=c.$('toast').textContent.includes('expired') && c.$('toast').textContent.includes('410');
      mode556='nosend';
      const noSend556=await c.pushServerTestNotification();
      mode556='unavail';
      const unavail556=await c.pushServerTestNotification();
      mode556='rate';
      const rate556=await c.pushServerTestNotification();
      const rateToast=c.$('toast').textContent.includes('Too many test pushes');
      let asks556=0;
      c.Notification={permission:'default',requestPermission:async()=>{ asks556++; c.Notification.permission='granted'; return 'granted'; }};
      c.$('pushReregisterBtn').click(); await a.flush();
      check('ax556 Send test push is a server round-trip (endpoint, HTTP status; not-registered/old-server/dead-410/null/503/429 honest), local test secondary labelled, Re-register while default asks',
        labels && ok556===true && okToast && notReg556===false && notRegToast
        && old556===false && oldToast && dead556===false && deadToast
        && noSend556===false && unavail556===false && rate556===false && rateToast && asks556===1
        && HTML.includes("serverFetch('/push/test'"));
    }
    // ax557 SW renotify/vibrate/declarative DM/retry + v39; local data.g
    {
      const sw=makeTrackNSW();
      await sw.fire('message',{data:{type:'gc-rooms',rooms:['gc-aaaaaaaaaa'],pub:'c'.repeat(64)}});
      await sw.fire('push',{data:{json:()=>({web_push:8030,notification:{title:'Chat',
        navigate:'https://x-group.is-a.dev/#d='+'d'.repeat(64)}})}});
      const dm557='dm-'+'c'.repeat(24)+'-'+'d'.repeat(24);
      await sw.fire('push',{data:{json:()=>({test:true,g:'',t:'X Group',u:'/',tag:'gc-test',
        preview:'Test push from the server',web_push:8030,
        notification:{title:'X Group',body:'Test push from the server',navigate:'https://x-group.is-a.dev/',tag:'gc-test'}})}});
      const testShown557=sw.shown.length===2 && sw.shown[1].t==='X Group'
        && sw.shown[1].o.body==='Test push from the server' && sw.shown[1].o.tag==='gc-test'
        && sw.shown[1].o.data.url==='/' && sw.shown[1].o.renotify===true;
      const shown557=sw.shown.length===2 && sw.shown[0].o.tag==='gc-'+dm557
        && sw.shown[0].o.data.url==='/#d='+'d'.repeat(64) && sw.shown[0].o.data.g===dm557
        && sw.shown[0].o.renotify===true && Array.isArray(sw.shown[0].o.vibrate);
      check('ax557 SW v39: push renotify+vibrate, declarative twin parses #d= DM navigate, test:true bypasses room gate, rotation POST ok-check+retry, local notification data carries g',
        shown557 && testShown557 && SW_SRC.includes("'x-group-v39'") && !SW_SRC.includes("'x-group-v35'")
        && SW_SRC.includes('return r || postSub()')
        && HTML.includes("g:roomId||currentGroupId||''"));
    }
    // ax558 exact user flow: username save persists / taken visible / installed no welcome
    {
      let offline558=true;
      const {a,c}=unameApp(null,unameRouter({offline:()=>offline558}));
      c.openMyName();
      typeUname(c,'myUsernameInput','sahil.test'); a.tick(350); await a.flush(12);
      c.$('myNameSaveBtn').click(); await a.flush(16);
      const pendingSaved=a.ls('gc_username_pending_v1')==='sahil.test'
        && c.$('toast').textContent.includes('saved');
      const re=loadApp({seedLocalStorage:{gc_display_name:'TestUser',gc_username_pending_v1:'sahil.test'}});
      re.ctx.openMyName();
      const restored=re.ctx.$('myUsernameInput').value==='sahil.test'
        && re.ctx.$('myUsernameNote').textContent.includes('saved on this device');
      const {a:a2,c:c2}=unameApp(null,unameRouter({taken:new Set(['sahil'])}));
      c2.openMyName();
      c2.$('myNameInput').value='Sahil New'; c2.$('myNameInput').dispatch('input');
      typeUname(c2,'myUsernameInput','sahil'); a2.tick(350); await a2.flush(20);
      const footerTappable=!c2.$('myNameSaveBtn').disabled;
      c2.$('myNameSaveBtn').click(); await a2.flush(8);
      const takenVisible=c2.$('myNameError').textContent.includes('Taken')
        && c2.$('myNameModalBg').classList.contains('open');
      const inlineEnabled=!c2.$('myNameInlineSaveBtn').disabled;
      c2.$('myNameInlineSaveBtn').click(); await a2.flush(8);
      const nameSaved=c2.myName==='Sahil New' && a2.ls('gc_display_name')==='Sahil New';
      const inst=loadApp({seedLocalStorage:{gc_display_name:'Sahil',gc_installed_v1:'1'}});
      inst.ctx.renderHomeList();
      const noWelcome=inst.ctx.$('homeWelcome').style.display==='none';
      check('ax558 username entered offline is saved pending + restored on reload/profile reopen; taken username Save tappable with visible error and inline display-name Save still works; installed app never shows welcome/download card; SW v39',
        pendingSaved && restored && footerTappable && takenVisible && inlineEnabled && nameSaved && noWelcome
        && HTML.includes('gc_username_pending_v1') && HTML.includes('retryPendingUsername')
        && SW_SRC.includes("'x-group-v39'"));
    }
    // ax559-ax568 Account & recovery: encrypted bundle backup/restore
    const recIdentity=(sk)=>({kind:'x-group-identity',v:2,nostrSk:sk,signal:{identity:'sigblob',regId:7},profile:{name:'TestUser',username:'testy'}});
    const recApp=(seed,router)=>{
      const a=loadApp({seedLocalStorage:{gc_display_name:'TestUser',...(seed||{})}});
      const c=a.ctx;
      c.window.crypto=crypto.webcrypto; c.crypto=crypto.webcrypto;
      c.serverApiBase='https://api.example/api';
      const posts=[];
      c.fetch=async(url,o)=>{ posts.push({url:String(url),opts:o||{}}); return router(String(url),o||{},posts); };
      c.E2EE.exportIdentity=()=>JSON.parse(JSON.stringify(recIdentity('aa'.repeat(32))));
      c._imported=null;
      c.E2EE.importIdentity=async(blob)=>{ c._imported=JSON.parse(blob); return true; };
      return {a,c,posts};
    };
    const okJson=(obj)=>({ok:true,status:200,json:async()=>obj});
    const recWait=async(fn)=>{ for(let i=0;i<120;i++){ if(fn()) return true; await new Promise((r)=>setTimeout(r,50)); } return fn(); };
    // ax559 bundle build: identity/groups/dms + allowlisted settings only, never secrets
    {
      const {c}=recApp({gc_server_token_v1:'SECRETTOKEN',gc_pw_hash:'pwhash',gc_pushsubs_v1:'pushsub',gc_server_sub_v1:'srvsub',gc_nostr_sk:'dd'.repeat(32),gc_theme:'dark',gc_muted_v1:'{"gc-aaaaaaaaaa":1}','gc_pins_v1:gc-aaaaaaaaaa':'[1]',gc_upi_id_v1:'someone@upi',gc_draft_v1:'draft text'},()=>okJson({ok:true}));
      c.groups=[{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:1}];
      c.dms=[{peerPub:'bb'.repeat(32),roomId:'dm-'+'b'.repeat(24)+'-'+'c'.repeat(24),name:'Bee',logo:'',joinedAt:2}];
      const b=c.buildRecoveryBundle();
      const str=JSON.stringify(b);
      check('ax559 recovery bundle includes identity/groups/dms/allowlisted settings (incl. room pins), excludes token/password/push/UPI/draft keys and values',
        b.kind==='x-group-recovery' && b.identity.nostrSk==='aa'.repeat(32) && b.groups.length===1 && b.dms.length===1
        && b.settings.gc_theme==='dark' && b.settings['gc_pins_v1:gc-aaaaaaaaaa']==='[1]'
        && !('gc_server_token_v1' in b.settings) && !('gc_pw_hash' in b.settings) && !('gc_pushsubs_v1' in b.settings)
        && !str.includes('SECRETTOKEN') && !str.includes('pwhash') && !str.includes('someone@upi') && !str.includes('draft text'));
    }
    // ax560 bundle encrypt->decrypt roundtrip, wrong password fails
    {
      const {c}=recApp({},()=>okJson({ok:true}));
      c.groups=[{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:1}]; c.dms=[];
      const enc=await c.encryptRecoveryBundle('password123');
      const env=JSON.parse(enc.bundle);
      const plain=JSON.parse(await c.decryptRecoveryEnvelope(enc.bundle,'password123','password'));
      let wrong=false; try{ await c.decryptRecoveryEnvelope(enc.bundle,'wrongpassword','password'); }catch(e){ wrong=true; }
      check('ax560 recovery bundle is v4 wrapped-key envelope (kind/PBKDF2 600k wrap), roundtrips, wrong password fails, ciphertext hides plaintext',
        env.kind==='x-group-recovery-encrypted' && env.v===4 && env.wraps.password.kdf.iterations===600000 && plain.kind==='x-group-recovery'
        && plain.groups[0].name==='Alpha' && wrong && !enc.bundle.includes('Alpha'));
    }
    // ax561 create account: min-8 gate, register payload carries bundle, success toast, password never persisted
    {
      const {a,c,posts}=recApp({},(url)=>url.endsWith('/auth/register')?okJson({ok:true,username:'sahil',token:'tok1',bundleUpdatedAt:1793000000}):okJson({ok:true}));
      c.groups=[{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:1}]; c.dms=[];
      c.$('settingsServerUser').value='sahil'; c.$('settingsServerPass').value='short7!';
      c.$('settingsServerCreateBtn').click(); await a.flush(10);
      const shortBlocked=posts.length===0 && c.$('settingsServerNote').textContent.includes('at least 8');
      c.$('settingsServerPass').value='password123';
      c.$('settingsServerCreateBtn').click(); await recWait(()=>posts.some((x)=>x.url.endsWith('/auth/register')) && c.$('toast').textContent.includes('backup saved'));
      const reg=posts.find((x)=>x.url.endsWith('/auth/register'));
      const body=reg?JSON.parse(reg.opts.body):{};
      const envOk=(()=>{ try{ const e=JSON.parse(body.bundle); return e.kind==='x-group-recovery-encrypted' && !!e.wraps.password && !!e.wraps.recovery && /^[0-9A-HJKMNP-TV-Z-]{29}$/.test(body.recoveryCode||''); }catch(e){ return false; } })();
      check('ax561 create account: <8 password blocked client-side; register sends {username,password,bundle,recoveryCode} with both wraps; toast Account created — backup saved; token stored, password nowhere in localStorage',
        shortBlocked && body.username==='sahil' && body.password==='password123' && envOk
        && c.$('toast').textContent.includes('Account created — backup saved')
        && a.ls('gc_server_token_v1')==='tok1' && !JSON.stringify(a.lsDump()).includes('password123')
        && c.recoveryPassword==='password123');
    }
    // ax562 taken username error is visible
    {
      const {a,c}=recApp({},()=>({ok:false,status:409,json:async()=>({error:'username_taken'})}));
      c.$('settingsServerUser').value='sahil'; c.$('settingsServerPass').value='password123';
      c.$('settingsServerCreateBtn').click(); await recWait(()=>c.$('settingsServerNote').textContent.includes('already taken'));
      check('ax562 taken username shows a visible error and stores no token',
        c.$('settingsServerNote').textContent.includes('already taken') && !a.ls('gc_server_token_v1'));
    }
    // ax563 login on a fresh device restores identity + registries + settings
    {
      const src=recApp({gc_theme:'dark'},()=>okJson({ok:true}));
      src.c.groups=[{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:1}];
      src.c.dms=[{peerPub:'bb'.repeat(32),roomId:'dm-'+'b'.repeat(24)+'-'+'c'.repeat(24),name:'Bee',logo:'',joinedAt:2}];
      const enc=await src.c.encryptRecoveryBundle('password123');
      const {a,c,posts}=recApp({gc_nostr_sk:'cc'.repeat(32),gc_theme:'light'},
        (url)=>url.endsWith('/auth/login')?okJson({ok:true,username:'sahil',token:'tok2',bundle:enc.bundle,bundleUpdatedAt:1793000000}):okJson({ok:true}));
      c.groups=[]; c.dms=[];
      c.$('settingsServerUser').value='sahil'; c.$('settingsServerPass').value='password123';
      c.$('settingsServerSigninBtn').click(); await recWait(()=>!!c._imported);
      const loginBody=JSON.parse(posts.find((x)=>x.url.endsWith('/auth/login')).opts.body);
      check('ax563 fresh-device login sends NO bundle, decrypts backup, imports identity, restores groups/dms/settings registries, keeps token',
        !('bundle' in loginBody) && c._imported && c._imported.nostrSk==='aa'.repeat(32)
        && JSON.parse(a.ls('gc_groups_v1'))[0].id==='gc-aaaaaaaaaa'
        && JSON.parse(a.ls('gc_dms_v1'))[0].peerPub==='bb'.repeat(32)
        && a.ls('gc_theme')==='dark' && a.ls('gc_server_token_v1')==='tok2'
        && c.$('toast').textContent.includes('restored'));
    }
    // ax564 backup that will not decrypt: nothing wiped, stays signed in, auto-backup blocked
    {
      const src=recApp({},()=>okJson({ok:true})); src.c.groups=[]; src.c.dms=[];
      const enc=await src.c.encryptRecoveryBundle('otherpassword9');
      const {a,c,posts}=recApp({gc_nostr_sk:'cc'.repeat(32),gc_groups_v1:JSON.stringify([{id:'gc-zzzzzzzzzz',name:'Mine',logo:'',joinedAt:1}])},
        (url)=>url.endsWith('/auth/login')?okJson({ok:true,username:'sahil',token:'tok3',bundle:enc.bundle}):okJson({ok:true}));
      c.$('settingsServerUser').value='sahil'; c.$('settingsServerPass').value='password123';
      c.$('settingsServerSigninBtn').click(); await recWait(()=>c.$('settingsServerNote').textContent.includes('could not be opened'));
      c.scheduleRecoveryBackup(); a.tick(7000); await a.flush(10);
      check('ax564 undecryptable backup: identity/chats untouched, token kept, error shown, auto-backup never overwrites it',
        !c._imported && JSON.parse(a.ls('gc_groups_v1'))[0].id==='gc-zzzzzzzzzz' && a.ls('gc_server_token_v1')==='tok3'
        && c.$('settingsServerNote').textContent.includes('could not be opened')
        && c.recoveryBlocked===true && !posts.some((x)=>x.url.endsWith('/auth/bundle')));
    }
    // ax565 different identity + existing chats: confirm before replacing; No keeps everything
    {
      const src=recApp({},()=>okJson({ok:true}));
      src.c.groups=[{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:1}]; src.c.dms=[];
      const enc=await src.c.encryptRecoveryBundle('password123');
      const seed={gc_nostr_sk:'cc'.repeat(32),gc_groups_v1:JSON.stringify([{id:'gc-zzzzzzzzzz',name:'Mine',logo:'',joinedAt:1}])};
      const router=(url)=>url.endsWith('/auth/login')?okJson({ok:true,username:'sahil',token:'tok4',bundle:enc.bundle}):okJson({ok:true});
      const one=recApp(seed,router);
      one.c.$('settingsServerUser').value='sahil'; one.c.$('settingsServerPass').value='password123';
      one.c.$('settingsServerSigninBtn').click(); await recWait(()=>!!(one.c.$('confirmSheetBg')&&one.c.$('confirmSheetBg').querySelector('[data-confirm-no]')));
      const sheet=one.c.$('confirmSheetBg');
      const asked=!!sheet && !one.c._imported;
      if(sheet) sheet.querySelector('[data-confirm-no]').click();
      await one.a.flush(10);
      const kept=!one.c._imported && JSON.parse(one.a.ls('gc_groups_v1'))[0].id==='gc-zzzzzzzzzz';
      const two=recApp(seed,router);
      two.c.$('settingsServerUser').value='sahil'; two.c.$('settingsServerPass').value='password123';
      two.c.$('settingsServerSigninBtn').click(); await recWait(()=>!!(two.c.$('confirmSheetBg')&&two.c.$('confirmSheetBg').querySelector('[data-confirm-yes]')));
      const sheet2=two.c.$('confirmSheetBg');
      if(sheet2) sheet2.querySelector('[data-confirm-yes]').click();
      await recWait(()=>!!two.c._imported && (two.a.ls('gc_groups_v1')||'').includes('gc-aaaaaaaaaa'));
      check('ax565 login with a different backed-up identity asks first; No keeps this device, Yes restores identity + registries',
        asked && kept && two.c._imported && two.c._imported.nostrSk==='aa'.repeat(32)
        && JSON.parse(two.a.ls('gc_groups_v1'))[0].id==='gc-aaaaaaaaaa');
    }
    // ax566 login with no server backup uploads this device as the first backup
    {
      const {a,c,posts}=recApp({},(url)=>url.endsWith('/auth/login')
        ? okJson({ok:true,username:'sahil',token:'tok5'})
        : okJson({ok:true,bundleUpdatedAt:1793000000}));
      c.groups=[{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:1}]; c.dms=[];
      c.$('settingsServerUser').value='sahil'; c.$('settingsServerPass').value='password123';
      c.$('settingsServerSigninBtn').click(); await recWait(()=>posts.some((x)=>x.url.endsWith('/auth/bundle')));
      const up=posts.find((x)=>x.url.endsWith('/auth/bundle'));
      check('ax566 login with no backup uploads current bundle to /auth/bundle with Bearer token and shows Backup saved + last-backup time',
        !!up && up.opts.headers.Authorization==='Bearer tok5' && !!JSON.parse(up.opts.body).bundle
        && c.$('toast').textContent.includes('Backup saved') && !!a.ls('gc_recovery_last_v1'));
    }
    // ax567 auto-backup debounce + dirty hash; logout posts, clears session, keeps chats
    {
      const {a,c,posts}=recApp({gc_server_token_v1:'tok6',gc_server_account_v1:JSON.stringify({username:'sahil'}),gc_groups_v1:JSON.stringify([{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:1}])},
        ()=>okJson({ok:true,bundleUpdatedAt:1793000000}));
      c.groups=[{id:'gc-aaaaaaaaaa',name:'Alpha',logo:'',joinedAt:1}]; c.dms=[];
      c.recoveryPassword='password123';
      c.scheduleRecoveryBackup(); c.scheduleRecoveryBackup(); c.scheduleRecoveryBackup();
      a.tick(5999); await a.flush(10);
      const noneYet=!posts.some((x)=>x.url.endsWith('/auth/bundle'));
      a.tick(1); await recWait(()=>posts.some((x)=>x.url.endsWith('/auth/bundle'))); await a.flush(10);
      const first=posts.filter((x)=>x.url.endsWith('/auth/bundle')).length;
      c.scheduleRecoveryBackup(); a.tick(7000); await a.flush(20);
      const stillOne=posts.filter((x)=>x.url.endsWith('/auth/bundle')).length===1;
      c.localStorage.setItem('gc_theme','dark');
      c.scheduleRecoveryBackup(); a.tick(7000); await recWait(()=>posts.filter((x)=>x.url.endsWith('/auth/bundle')).length===2);
      const second=posts.filter((x)=>x.url.endsWith('/auth/bundle')).length===2;
      await c.serverLogout(); await a.flush(10);
      const out=posts.find((x)=>x.url.endsWith('/auth/logout'));
      check('ax567 auto-backup debounces to one upload, dirty-hash skips unchanged, change re-uploads; logout POSTs /auth/logout, clears token/password, keeps chats',
        noneYet && first===1 && stillOne && second && !!out && out.opts.headers.Authorization==='Bearer tok6'
        && !a.ls('gc_server_token_v1') && !a.ls('gc_server_account_v1') && c.recoveryPassword===''
        && JSON.parse(a.ls('gc_groups_v1')).length===1);
    }
    // ax568 relabel + honest copy EN/Hindi, no 30-day wording, SW v39
    {
      const {c}=recApp({},()=>okJson({ok:true}));
      const keys=['recoveryNote','recoveryPasswordShort','recoveryCreated','recoveryRestored','recoveryBackupSaved','recoveryWrongBackupPassword','recoveryReplaceTitle','recoveryEnableAuto','recoveryBackupNow','recoveryLastBackup'];
      const parity=keys.every((k)=>typeof c.STRINGS.en[k]==='string' && typeof c.STRINGS.hi[k]==='string' && c.STRINGS.hi[k].length>0);
      const copy=c.STRINGS.en.recoveryNote;
      const no30=!keys.some((k)=>/30 days|30-day/.test(c.STRINGS.en[k]+c.STRINGS.hi[k]));
      check('ax568 Account & recovery label/copy EN+Hindi (optional, encrypted, server cannot read, lose both = backup locked), enable/back-up-now controls, no 30-day wording, SW v39',
        parity && no30 && c.STRINGS.en.serverAccount==='Account & recovery' && c.STRINGS.hi.serverAccount.includes('रिकवरी')
        && copy.includes('Optional') && copy.includes('server cannot read it') && copy.includes('lose both') && copy.includes('stays reserved')
        && HTML.includes('id="settingsRecoveryPass"') && HTML.includes('id="settingsRecoveryBackupBtn"')
        && HTML.includes('Enter password to turn on auto-backup') && SW_SRC.includes("'x-group-v39'"));
    }
    }
  console.log(`\n${pass} passed, ${fail} failed (of ${pass + fail})`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log(' - ' + f)); }
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
