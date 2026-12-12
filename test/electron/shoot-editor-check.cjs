'use strict';
/**
 * Снимок от хоткея до ссылки через редактор, в настоящем главном процессе.
 *
 * Окно выбора области подтверждает рамку, открывается редактор, на снимок
 * кладётся стрелка, Enter отправляет, и файл попадает на свой сервер и в
 * историю. Вторым заходом Esc в редакторе отбрасывает снимок без загрузки.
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
  console.error('  ПРОВАЛ необработанная ошибка: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
setTimeout(() => {
  console.error('  ПРОВАЛ: проверка не уложилась в две минуты');
  process.exit(1);
}, 120000).unref?.();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (ok, name, note = '') => { if (!ok) bad++; console.log(`  ${ok ? 'ОК   ' : 'ПРОВАЛ'} ${name} ${note}`); };

/** Раздача файлов, как её делает Caddy на настоящей машине. */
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
  // Окно настроек первого запуска не нужно: оно закрывается, чтобы не путаться с редактором.
  for (const w of BrowserWindow.getAllWindows()) w.destroy();

  // Окна выбора области закрываются пачкой: между списком окон и вопросом про
  // адрес окно может быть уже уничтожено.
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
  // Ответ из окна, которое тут же закроется, не приходит: ждать его нельзя,
  // результат шага — то, что редактор вернул главному процессу.
  const key = (w, k) => {
    const p = w.webContents.executeJavaScript(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }))`).catch(() => {});
    return k === 'Enter' || k === 'Escape' ? undefined : p;
  };
  const stage = async (label) => {
    // Окно выбора области подтверждается рамкой, как при настоящей протяжке.
    const pick = await find('overlay.html');
    check(!!pick, label + ': окно выбора области открылось');
    if (!pick) return null;
    await sleep(800);
    await pick.webContents.executeJavaScript('window.puuush.submitRegion({ x: 20, y: 20, width: 300, height: 200 })');
    const ed = await find('editor.html');
    check(!!ed, label + ': после выбора открылся редактор');
    if (!ed) return null;
    for (let i = 0; i < 60; i++) {
      const ok = await ed.webContents.executeJavaScript("!!document.querySelector('canvas') && document.querySelector('canvas').width > 0").catch(() => false);
      if (ok) break;
      await sleep(100);
    }
    return ed;
  };

  // 1. Рамка, стрелка, Enter: снимок уходит на свой сервер.
  const before = store.getHistory().length;
  const run1 = main.shoot('link');
  let ed = await stage('отправка');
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
  check(!!entry, 'отправка: снимок попал в историю со ссылкой', entry ? entry.url : '');
  if (entry) {
    const res = await fetch(entry.url);
    const buf = Buffer.from(await res.arrayBuffer());
    check(res.status === 200 && buf.readUInt32BE(0) === 0x89504e47, 'отправка: по ссылке лежит PNG', String(res.status));
    // Размер соответствует выбранной области (с учётом масштаба экрана), а не всему экрану.
    check(buf.readUInt32BE(16) < 1500 && buf.readUInt32BE(16) >= 300, 'отправка: размер — выбранная область', String(buf.readUInt32BE(16)));
  }
  check(!has('editor.html'), 'отправка: окно редактора закрылось');

  // 2. Esc в редакторе: ничего не уходит на сервер.
  const count = store.getHistory().length;
  const run2 = main.shoot('link');
  ed = await stage('отмена');
  if (ed) await key(ed, 'Escape');
  await run2;
  await sleep(1500);
  check(store.getHistory().length === count, 'отмена: в историю ничего не добавилось');

  // 3. Редактор выключен: после выбора области снимок уходит сразу.
  store.setSettings({ editor: false });
  const count3 = store.getHistory().length;
  const run3 = main.shoot('link');
  const pick = await find('overlay.html');
  if (pick) {
    await sleep(800);
    await pick.webContents.executeJavaScript('window.puuush.submitRegion({ x: 20, y: 20, width: 300, height: 200 })');
  }
  await sleep(500);
  check(!has('editor.html'), 'без редактора: окно не открывалось');
  await run3;
  let sent = false;
  for (let i = 0; i < 50 && !sent; i++) { sent = store.getHistory().length > count3; if (!sent) await sleep(200); }
  check(sent, 'без редактора: снимок ушёл сразу');

  await new Promise((r) => server.close(r));
  await new Promise((r) => caddy.close(r));
  app.exit(bad ? 1 : 0);
});
