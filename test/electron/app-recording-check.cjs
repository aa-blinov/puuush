'use strict';
/**
 * A recording from the press to the link, through the real main process.
 *
 * It checks what is not visible in the checks of the Recorder itself: the
 * settings window starts the recording and gets the control back at once, the
 * stop works, and the file goes to the own server and gets into the history.
 *
 *     npm run test:electron
 */
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
require('./fake-media.cjs');

const SRC = path.join(__dirname, '..', '..', 'src');
app.on('window-all-closed', () => {});
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
setTimeout(() => {
  console.error('  FAIL: the check did not fit into two minutes');
  process.exit(1);
}, 120000).unref?.();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The serving of files, as Caddy does it on a real machine. */
function startCaddy(media) {
  return http.createServer((req, res) => {
    const m = /^\/f\/([0-9a-f]{24})\/([^/]+)$/.exec(req.url);
    if (!m) { res.writeHead(404); res.end(); return; }
    const p = path.join(media, m[1], decodeURIComponent(m[2]));
    let st;
    try { st = fs.statSync(p); } catch (e) { res.writeHead(404); res.end(); return; }
    const range = req.headers.range;
    if (range) {
      const mm = /bytes=(\d+)-(\d*)/.exec(range);
      const start = Number(mm[1]);
      const end = mm[2] ? Number(mm[2]) : st.size - 1;
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': end - start + 1,
        'Content-Range': 'bytes ' + start + '-' + end + '/' + st.size,
      });
      fs.createReadStream(p, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': st.size,
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(p).pipe(res);
  });
}

app.whenReady().then(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-app-rec-'));
  app.setPath('userData', ud);
  // The screenshots and recordings of the checks must not get into the real "Pictures" folder.
  app.setPath('pictures', path.join(app.getPath('userData'), 'Pictures'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-srv-'));
  const media = path.join(dir, 'media');
  fs.mkdirSync(media, { recursive: true });
  const caddy = startCaddy(media);
  await new Promise((r) => caddy.listen(0, '127.0.0.1', r));
  const pub = 'http://127.0.0.1:' + caddy.address().port;

  const cfgPath = path.join(dir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    host: '127.0.0.1', port: 0, dir: media,
    write_key: 'k'.repeat(32), public_base: pub,
    max_bytes: 64 * 1024 * 1024, max_video_bytes: 4 * 1024 * 1024 * 1024,
    max_total_bytes: 20 * 1024 * 1024 * 1024, max_files: 100, keep_days: 30,
  }));
  process.env.PUUUSH_CONFIG = cfgPath;
  const mod = require(path.join(__dirname, '..', '..', 'server', 'index.js'));
  const server = mod.createServer(mod.loadConfig());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const api = 'http://127.0.0.1:' + server.address().port;

  // The real main process: it sets the IPC, the tray and the hotkeys.
  const main = require(path.join(SRC, 'main.js'));
  await sleep(1200);

  const store = require(path.join(SRC, 'store.js'));
  store.setSettings({
    host: 'own',
    own: { base_url: api, write_key: 'k'.repeat(32) },
    keepLocalCopy: true,
    lang: 'ru',
  });

  const win = main.openSettings();
  // On the first start the main process opens the settings by itself, and by
  // this moment the window may already be loaded: the event will not come a
  // second time.
  if (win.webContents.isLoading() || !win.webContents.getURL()) {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
  }
  await sleep(500);
  // The language of the window is set at its creation: on the first start it
  // is the language of the system, and on an English Linux machine the title
  // is English.
  const settingsTitleOk = /^puuush — (настройки|settings)$/.test(win.getTitle());
  console.log('  ' + (settingsTitleOk ? 'OK  ' : 'FAIL') + ' the system title of the settings: ' + win.getTitle());
  const call = (code) => win.webContents.executeJavaScript(code, true);
  // The title is an overlay in the color of the theme (titleBarStyle hidden):
  // the content takes the window entirely, and the system draws the window
  // buttons over it.
  const nativeChromeOk = win.getBounds().height >= win.getContentBounds().height && !win.isKiosk();
  const nameOk = app.getName() === 'puuush';
  const windowChromeOk = win.isResizable() && !win.isMenuBarVisible() &&
    win.isMinimizable() && win.isMaximizable() && nativeChromeOk && nameOk;
  console.log('  ' + (win.isResizable() ? 'OK  ' : 'FAIL') + ' the settings window changes its size');
  console.log('  ' + (!win.isMenuBarVisible() ? 'OK  ' : 'FAIL') + ' the native menu does not peek out');
  console.log('  ' + (win.isMinimizable() && win.isMaximizable() ? 'OK  ' : 'FAIL') + ' the window buttons are available');
  console.log('  ' + (nativeChromeOk ? 'OK  ' : 'FAIL') + ' the native Electron frame with the frame and the Windows buttons: ' + JSON.stringify({ bounds: win.getBounds(), content: win.getContentBounds() }));
  console.log('  ' + (nameOk ? 'OK  ' : 'FAIL') + ' the app is called puuush: ' + app.getName());

  const t0 = Date.now();
  await call('window.puuush.startRecording()');
  const readyMs = Date.now() - t0;
  console.log('  ' + (readyMs < 8000 ? 'OK  ' : 'FAIL') + ' the start of the recording returned in ' + readyMs + ' ms');

  // While the recording goes on: the tray icon blinks, the frame and the panel
  // are open.
  const live = main.runtimeState();
  // Without a panel with the tray (Linux without DBus and a desktop, as on the
  // early CI runners) there is no icon, and there is nothing to blink: the
  // app is made that way on purpose.
  const hasTray = process.platform !== 'linux' ||
    !!(process.env.DBUS_SESSION_BUS_ADDRESS && process.env.XDG_CURRENT_DESKTOP);
  console.log('  ' + (live.trayBlinking || !hasTray ? 'OK  ' : 'FAIL') + ' the tray icon blinks during the recording' + (hasTray ? '' : ' (no tray, skipped)'));
  console.log('  ' + (live.chromeWindows === 2 ? 'OK  ' : 'FAIL') + ' the frame and the panel are open: ' + live.chromeWindows + ' windows');

  await sleep(5000);
  const t1 = Date.now();
  await call('window.puuush.stopRecording()');
  const stopMs = Date.now() - t1;
  console.log('  ' + (stopMs < 30000 ? 'OK  ' : 'FAIL') + ' the stop returned in ' + stopMs + ' ms');

  let entry = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    entry = store.getHistory().find((h) =>
      /\.webm/.test(String(h.file || '')) || /\.webm/.test(String(h.url || '')));
    if (entry) break;
    await sleep(500);
  }
  console.log('  ' + (entry ? 'OK  ' : 'FAIL') + ' the recording got into the history' + (entry ? ': ' + entry.url : ''));

  let fetched = false;
  if (entry) {
    const res = await fetch(entry.url);
    const size = (await res.arrayBuffer()).byteLength;
    const onDisk = entry.file && fs.existsSync(entry.file) ? fs.statSync(entry.file).size : -1;
    fetched = res.status === 200 && size > 0 && size === onDisk;
    console.log('  ' + (fetched ? 'OK  ' : 'FAIL') + ' the link serves the recording whole: ' + res.status + ', ' + size + ' bytes');
  }


  // Where to put the recording: only on the disk, without a link and without
  // an upload.
  store.setSettings({ videoMode: 'disk' });
  const filesBefore = new Set(fs.readdirSync(store.shotsDir()).filter((f) => f.endsWith('.webm')));
  await call('window.puuush.startRecording()');
  await sleep(2500);
  await call('window.puuush.stopRecording()');
  const deadlineDisk = Date.now() + 20000;
  let saved = null;
  while (Date.now() < deadlineDisk) {
    const fresh = fs.readdirSync(store.shotsDir())
      .filter((f) => f.endsWith('.webm') && !filesBefore.has(f));
    saved = fresh.length ? fresh[0] : null;
    if (saved) break;
    await sleep(400);
  }
  const savedSize = saved ? fs.statSync(path.join(store.shotsDir(), saved)).size : 0;
  const diskState = main.runtimeState();
  const historyDeadline = Date.now() + 10000;
  let historyAfterDisk = store.getHistory();
  let diskEntry = null;
  while (saved && Date.now() < historyDeadline) {
    diskEntry = historyAfterDisk.find((item) => path.basename(item.file || '') === saved);
    if (diskEntry) break;
    await sleep(200);
    historyAfterDisk = store.getHistory();
  }
  console.log('  ' + (saved && savedSize > 0 ? 'OK  ' : 'FAIL') + ' the recording only on the disk: the file is in place' + (saved ? ': ' + saved + ', ' + savedSize + ' bytes' : ''));
  console.log('  ' + (diskEntry && !diskEntry.url ? 'OK  ' : 'FAIL') + ' the local recording appeared in the history without a link' + (!diskEntry ? ': ' + JSON.stringify(historyAfterDisk[0]) : ''));
  console.log('  ' + (!diskState.recording && !diskState.trayBlinking && diskState.chromeWindows === 0 ? 'OK  ' : 'FAIL') + ' after the stop the tray and the frame returned to rest');

  await call('window.puuush.openGallery()');
  const galleryDeadline = Date.now() + 10000;
  let gallery = null;
  while (Date.now() < galleryDeadline) {
    gallery = BrowserWindow.getAllWindows().find((candidate) =>
      candidate !== win && !candidate.isDestroyed() && candidate.webContents.getURL().includes('gallery.html'));
    if (gallery) break;
    await sleep(100);
  }
  let galleryVideo = null;
  if (gallery) {
    if (gallery.webContents.isLoading()) await new Promise((r) => gallery.webContents.once('did-finish-load', r));
    const videoDeadline = Date.now() + 8000;
    while (Date.now() < videoDeadline) {
      galleryVideo = await gallery.webContents.executeJavaScript(`(function () {
        var cards = Array.from(document.querySelectorAll('article'));
        var card = cards.find(function (item) { return (item.textContent || '').includes(${JSON.stringify(saved || '')}); });
        var video = card && card.querySelector('video');
        var header = document.querySelector('header');
        var actions = header && header.querySelector(':scope > div:last-child');
        var headerRect = header && header.getBoundingClientRect();
        var actionsRect = actions && actions.getBoundingClientRect();
        return {
          found: !!card,
          video: !!video,
          controls: !!(video && video.controls),
          src: video ? video.currentSrc : '',
          actionsRight: !!(headerRect && actionsRect && actionsRect.right >= headerRect.right - 1),
          dots: document.body.innerText.includes('·') || document.querySelectorAll('.rounded-full').length > 0
        };
      })()`);
      if (galleryVideo && galleryVideo.video && galleryVideo.src) break;
      await sleep(200);
    }
  }
  const galleryNativeFrame = !!(gallery &&
    gallery.getBounds().height >= gallery.getContentBounds().height &&
    !gallery.isMenuBarVisible() && gallery.getTitle().startsWith('puuush'));
  const galleryTitleOk = !!(gallery && /^puuush — (File gallery|Галерея файлов)$/.test(gallery.getTitle()));
  console.log('  ' + (galleryNativeFrame ? 'OK  ' : 'FAIL') + ' the gallery uses the system frame and title: ' +
    JSON.stringify(gallery && { title: gallery.getTitle(), bounds: gallery.getBounds(), content: gallery.getContentBounds() }));
  console.log('  ' + (galleryTitleOk ? 'OK  ' : 'FAIL') + ' the system title of the gallery is localized: ' + (gallery && gallery.getTitle()));
  console.log('  ' + (galleryVideo && galleryVideo.actionsRight ? 'OK  ' : 'FAIL') + ' the gallery button stands on the right');
  const galleryPlayback = !!(galleryVideo && galleryVideo.found && galleryVideo.video &&
    /^http:\/\/127\.0\.0\.1:\d+\/f\//.test(galleryVideo.src));
  console.log('  ' + (galleryPlayback ? 'OK  ' : 'FAIL') + ' the local recording appeared in the gallery at once with a video player: ' + JSON.stringify(galleryVideo));
  console.log('  ' + (galleryVideo && galleryVideo.dots === false ? 'OK  ' : 'FAIL') + ' there are no decorative dots in the gallery');

  await new Promise((r) => server.close(r));
  await new Promise((r) => caddy.close(r));
  app.exit(windowChromeOk && readyMs < 8000 && stopMs < 30000 && entry && fetched && galleryPlayback ? 0 : 1);
});
