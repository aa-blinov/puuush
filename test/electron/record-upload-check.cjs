'use strict';
/**
 * A check of the whole recording path: a screen recording with sound -> a
 * file on the disk -> an upload to the own server -> a working link.
 *
 * The recording and the upload are checked together, because separately they
 * say nothing: the file can be recorded and not go anywhere, and a link can
 * appear and not serve the file.
 *
 *     npm run test:electron
 */
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, ipcMain } = require('electron');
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
  const server = http.createServer((req, res) => {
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
        'Content-Range': `bytes ${start}-${end}/${st.size}`,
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
  return server;
}

app.whenReady().then(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-rec-e2e-'));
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
    max_bytes: 64 * 1024 * 1024, max_video_bytes: 1024 * 1024 * 1024,
    max_total_bytes: 500 * 1024 * 1024, max_files: 100, keep_days: 30,
  }));
  process.env.PUUUSH_CONFIG = cfgPath;
  const mod = require(path.join(__dirname, '..', '..', 'server', 'index.js'));
  const server = mod.createServer(mod.loadConfig());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const api = 'http://127.0.0.1:' + server.address().port;

  const store = require(path.join(SRC, 'store.js'));
  const upload = require(path.join(SRC, 'upload.js'));
  const { setLang, t } = require(path.join(SRC, 'i18n.js'));
  const { Recorder, registerRecorderIpc, canCaptureSystemAudio } = require(path.join(SRC, 'recorder.js'));
  setLang('ru');

  let rec = null;
  registerRecorderIpc(() => rec, { t, ipcMain });
  rec = new Recorder({ dir: store.shotsDir(), onStep: () => {} });

  await rec.start({ microphone: true, systemAudio: canCaptureSystemAudio() });
  const done = rec.whenDone();
  await sleep(6000);
  const stopped = await rec.stop();
  const result = await Promise.race([done, sleep(20000).then(() => null)]);

  const ok = stopped && stopped.size > 0 && fs.existsSync(stopped.path);
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} the screen recording: ${ok ? stopped.size + ' bytes' : 'no file'}`);

  let webm = false;
  if (ok) webm = fs.readFileSync(stopped.path).slice(0, 4).toString('hex') === '1a45dfa3';
  console.log(`  ${webm ? 'OK  ' : 'FAIL'} the recording is in the WebM format`);

  let sound = false;
  if (ok) sound = fs.readFileSync(stopped.path).includes(Buffer.from('Opus'));
  console.log(`  ${sound ? 'OK  ' : 'FAIL'} there is a sound track in the recording`);

  let uploaded = false;
  let linked = false;
  if (ok) {
    const t0 = Date.now();
    const r = await upload.publish(stopped.path, {
      host: 'own',
      own: { base_url: api, write_key: 'k'.repeat(32) },
    });
    uploaded = !!r.url;
    console.log(`  ${uploaded ? 'OK  ' : 'FAIL'} the recording went to the server in ${Date.now() - t0} ms`);
    if (uploaded) {
      const got = await fetch(r.url);
      const buf = Buffer.from(await got.arrayBuffer());
      linked = got.status === 200 && buf.length === stopped.size;
      console.log(`  ${linked ? 'OK  ' : 'FAIL'} the link serves the recording whole: ${buf.length} bytes`);
    }
  }

  server.close();
  caddy.close();
  app.exit(ok && webm && uploaded && linked ? 0 : 1);
});
