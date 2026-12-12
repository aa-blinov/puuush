'use strict';
/**
 * A screenshot from the hotkey to the link through the editor, in the real
 * main process.
 *
 * The region picker confirms the frame, the editor opens, an arrow is put on
 * the screenshot, Enter sends it, and the file gets to the own server and into
 * the history. On the second round Esc in the editor drops the screenshot
 * without an upload.
 *
 *     npm run test:electron
 */
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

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
let bad = 0;
const check = (ok, name, note = '') => { if (!ok) bad++; console.log(`  ${ok ? 'OK   ' : 'FAIL'} ${name} ${note}`); };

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
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-shoot-'));
  app.setPath('userData', ud);
  app.setPath('pictures', path.join(ud, 'Pictures'));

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
    max_bytes: 64 * 1024 * 1024, max_video_bytes: 1024 * 1024 * 1024,
    max_total_bytes: 20 * 1024 * 1024 * 1024, max_files: 100, keep_days: 30,
  }));
  process.env.PUUUSH_CONFIG = cfgPath;
  const srv = require(path.join(__dirname, '..', '..', 'server', 'index.js'));
  const server = srv.createServer(srv.loadConfig());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const api = 'http://127.0.0.1:' + server.address().port;

  const main = require(path.join(SRC, 'main.js'));
  await sleep(1200);
  const store = require(path.join(SRC, 'store.js'));
  store.setSettings({ host: 'own', own: { base_url: api, write_key: 'k'.repeat(32) }, keepLocalCopy: true, editor: true, lang: 'en' });
  // The settings window of the first start is not needed: it is closed, so as
  // not to be confused with the editor.
  for (const w of BrowserWindow.getAllWindows()) w.destroy();

  // The region picker windows close in a bunch: between the list of the
  // windows and the question the window may already be destroyed.
  const urlOf = (w) => { try { return w.isDestroyed() ? '' : w.webContents.getURL(); } catch (e) { return ''; } };
  const has = (name) => BrowserWindow.getAllWindows().some((w) => urlOf(w).includes(name));
  const find = async (name, ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const w = BrowserWindow.getAllWindows().find((x) => urlOf(x).includes(name));
      if (w) return w;
      await sleep(100);
    }
    return null;
  };
  // The answer from a window that closes right away never comes: it cannot be
  // waited for, the result of the step is what the editor returned to the main
  // process.
  const key = (w, k) => {
    const p = w.webContents.executeJavaScript(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }))`).catch(() => {});
    return k === 'Enter' || k === 'Escape' ? undefined : p;
  };
  const stage = async (label) => {
    // The region picker is confirmed by the frame, as with a real drag.
    const pick = await find('overlay.html');
    check(!!pick, label + ': the region picker window opened');
    if (!pick) return null;
    await sleep(800);
    // The picker may close by itself while the machine is busy, and reading
    // webContents of a destroyed window throws synchronously, before there is
    // a promise to catch. The answer is not what this step checks, so the
    // error is swallowed and the step that follows decides.
    try {
      await pick.webContents.executeJavaScript('window.puuush.submitRegion({ x: 20, y: 20, width: 300, height: 200 })');
    } catch (e) { /* the picker closed itself */ }
    const ed = await find('editor.html');
    check(!!ed, label + ': after the choice the editor opened');
    if (!ed) return null;
    for (let i = 0; i < 60; i++) {
      const ok = await ed.webContents.executeJavaScript("!!document.querySelector('canvas') && document.querySelector('canvas').width > 0").catch(() => false);
      if (ok) break;
      await sleep(100);
    }
    return ed;
  };

  // 1. The frame, the arrow, Enter: the screenshot goes to the own server.
  const before = store.getHistory().length;
  const run1 = main.shoot('link');
  let ed = await stage('sending');
  if (ed) {
    await key(ed, 'a');
    await ed.webContents.executeJavaScript(`(() => {
      const c = document.querySelector('canvas'); const r = c.getBoundingClientRect();
      const p = (x, y) => ({ clientX: r.left + x * r.width / c.width, clientY: r.top + y * r.height / c.height, button: 0, pointerId: 1, bubbles: true });
      c.dispatchEvent(new PointerEvent('pointerdown', p(20, 20)));
      c.dispatchEvent(new PointerEvent('pointermove', p(150, 100)));
      c.dispatchEvent(new PointerEvent('pointerup', p(150, 100)));
    })()`);
    await key(ed, 'Enter');
  }
  await run1;
  let entry = null;
  for (let i = 0; i < 100 && !entry; i++) {
    entry = store.getHistory().slice(0, Math.max(1, store.getHistory().length - before))
      .find((h) => /^http:\/\/127\.0\.0\.1:\d+\//.test(String(h.url || '')));
    if (!entry) await sleep(200);
  }
  check(!!entry, 'sending: the screenshot got into the history with a link', entry ? entry.url : '');
  if (entry) {
    const res = await fetch(entry.url);
    const buf = Buffer.from(await res.arrayBuffer());
    check(res.status === 200 && buf.readUInt32BE(0) === 0x89504e47, 'sending: the link holds a PNG', String(res.status));
    // The size corresponds to the chosen region (taking the screen scale into
    // account), not to the whole screen.
    check(buf.readUInt32BE(16) < 1500 && buf.readUInt32BE(16) >= 300, 'sending: the size is the chosen region', String(buf.readUInt32BE(16)));
  }
  check(!has('editor.html'), 'sending: the editor window closed');

  // 2. Esc in the editor: nothing goes to the server.
  const count = store.getHistory().length;
  const run2 = main.shoot('link');
  ed = await stage('cancelling');
  if (ed) await key(ed, 'Escape');
  await run2;
  await sleep(1500);
  check(store.getHistory().length === count, 'cancelling: nothing was added to the history');

  // 3. The editor is off: after the region choice the screenshot goes at once.
  store.setSettings({ editor: false });
  const count3 = store.getHistory().length;
  const run3 = main.shoot('link');
  const pick = await find('overlay.html');
  if (pick) {
    await sleep(800);
    // The picker may close by itself while the machine is busy, and reading
    // webContents of a destroyed window throws synchronously, before there is
    // a promise to catch. The answer is not what this step checks, so the
    // error is swallowed and the step that follows decides.
    try {
      await pick.webContents.executeJavaScript('window.puuush.submitRegion({ x: 20, y: 20, width: 300, height: 200 })');
    } catch (e) { /* the picker closed itself */ }
  }
  await sleep(500);
  check(!has('editor.html'), 'without the editor: the window did not open');
  await run3;
  let sent = false;
  for (let i = 0; i < 50 && !sent; i++) { sent = store.getHistory().length > count3; if (!sent) await sleep(200); }
  check(sent, 'without the editor: the screenshot went at once');

  await new Promise((r) => server.close(r));
  await new Promise((r) => caddy.close(r));
  app.exit(bad ? 1 : 0);
});
