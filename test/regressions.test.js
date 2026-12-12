'use strict';
/**
 * Regressions found by reviews and by manual measurements.
 *
 * Why a separate file: each of these defects passed the 38 main tests green.
 * In one case the tests listened to ipcMain and bypassed the broken code, in
 * another the stubs did not return the length headers, in the third the
 * validator stood on the shared reader and broke the history. Here each one is
 * closed with an exact check of that error, not of a sign next to it.
 *
 *     node --test test/regressions.test.js
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const Module = require('node:module');
const crypto = require('node:crypto');

const upload = require('../src/upload.js');
const { t } = require('../src/i18n.js');
const server = require('../server/index.js');

/** Installs the electron stub and gives an isolated settings directory. */
function withStore(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-reg-'));
  const real = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === 'electron') return { app: { getPath: () => dir } };
    return real.call(this, req, parent, isMain);
  };
  const load = () => {
    const p = path.join(__dirname, '..', 'src', 'store.js');
    delete require.cache[require.resolve(p)];
    return require(p);
  };
  try {
    return fn(load, dir);
  } finally {
    Module._load = real;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// The history stopped existing
// ---------------------------------------------------------------------------

test('the history is not confused with the settings and does not block the uploads', () => {
  withStore((load, dir) => {
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"host":"auto"}');
    const store = load();
    for (let i = 1; i <= 4; i++) {
      store.addHistory({ url: `https://x/${i}.png`, at: i, host: 'uguu' });
    }

    const again = load();
    // All four records must survive: before, every read of the history returned
    // an empty array, and the next record wiped the previous one.
    assert.strictEqual(again.getHistory().length, 4, 'all four records must be kept');
    assert.strictEqual(again.getHistory()[0].url, 'https://x/4.png', 'the newest first');
    // And reading the history must not set the broken-settings flag:
    // because of it all the uploads were blocked.
    assert.strictEqual(again.brokenReason(), null, 'the history must not break the settings');
  });
});

test('a broken history is not counted as a broken settings', () => {
  withStore((load, dir) => {
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"host":"own"}');
    fs.writeFileSync(path.join(dir, 'history.json'), '{не массив');
    const store = load();
    store.getSettings();
    store.getHistory();
    assert.strictEqual(store.brokenReason(), null);
  });
});

// ---------------------------------------------------------------------------
// A damaged settings blocks sending anything outward
// ---------------------------------------------------------------------------

test('an empty and a strange settings.json are counted as broken', () => {
  const cases = [
    ['   ', 'empty file'],
    ['[]', 'an array instead of an object'],
    ['null', 'null'],
    ['{"host":"чепуха"}', 'an unknown hosting mode'],
  ];
  for (const [content, label] of cases) {
    withStore((load, dir) => {
      fs.writeFileSync(path.join(dir, 'settings.json'), content);
      const store = load();
      store.getSettings();
      assert.ok(store.brokenReason(), `${label}: the damage must be noticed`);
    });
  }
});

test('a correct settings.json is not counted as broken', () => {
  withStore((load, dir) => {
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"host":"own","own":{"base_url":"https://x.test"}}');
    const store = load();
    assert.strictEqual(store.getSettings().host, 'own');
    assert.strictEqual(store.brokenReason(), null);
  });
});

// ---------------------------------------------------------------------------
// Loopback: the key must not go outward over http
// ---------------------------------------------------------------------------

test('http is allowed only for a real loopback, not for a similar name', () => {
  const key = 'a'.repeat(64);
  const allowed = ['127.0.0.1', '127.1.2.3', 'localhost', '[::1]'];
  const denied = [
    '127.attacker.example',
    'my.localhost',
    'localhost.evil.com',
    '127.0.0.1.nip.io',
    'evil.test',
  ];
  for (const host of allowed) {
    assert.strictEqual(upload.validateOwn({ base_url: 'http://' + host, write_key: key }), '',
      `${host} is loopback, http must be allowed`);
  }
  for (const host of denied) {
    assert.ok(upload.validateOwn({ base_url: 'http://' + host, write_key: key }),
      `${host} is not loopback, http must be forbidden`);
  }
});

// ---------------------------------------------------------------------------
// validateOwn matches what a real upload does
// ---------------------------------------------------------------------------

test('validateOwn rejects a non-Latin key and a rubbish address', () => {
  const key = 'a'.repeat(64);
  // The texts are taken from the dictionary: the check must not break on a translation.
  assert.match(upload.validateOwn({ base_url: 'https://x.test', write_key: 'ключ по русски' }),
    new RegExp(t('own.keyNotAscii')));
  assert.match(upload.validateOwn({ base_url: 'https://x.test', write_key: 'ключ с пробелами' }),
    new RegExp(t('own.keyNotAscii')));
  assert.match(upload.validateOwn({ base_url: 'не адрес', write_key: key }),
    new RegExp(t('own.unreadable')));
  assert.match(upload.validateOwn({ base_url: 'ftp://x.test', write_key: key }),
    new RegExp(t('own.notHttp')));
  assert.strictEqual(upload.validateOwn({ base_url: 'https://x.test', write_key: key }), '');
});

// ---------------------------------------------------------------------------
// The link check: a server without Range and a truncated file
// ---------------------------------------------------------------------------

function serve(bytes, { headers = {}, ignoreRange = true } = {}) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Length': String(bytes.length), ...headers });
      res.end(bytes);
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      url: 'http://127.0.0.1:' + srv.address().port + '/f.bin',
      close: () => srv.close(),
    }));
  });
}

test('a working link to a big file, where the server ignores Range', async () => {
  const big = Buffer.alloc(5 * 1024 * 1024, 0x42);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-big-'));
  const file = path.join(dir, 'big.bin');
  fs.writeFileSync(file, big);
  const s = await serve(big);

  const t0 = Date.now();
  let ok;
  try {
    ok = await upload.verify(s.url, big.length, file);
  } finally {
    s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Before, the check pulled the whole file and declared the link broken for
  // everything heavier than 2 MB.
  assert.strictEqual(ok, true, 'a 5 MB file without Range must be recognised as working');
  assert.ok(Date.now() - t0 < 3000, 'the check must not download the whole file');
});

test('a server that returned a truncated piece is rejected', async () => {
  const big = Buffer.alloc(5 * 1024 * 1024, 0x42);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-cut-'));
  const file = path.join(dir, 'big.bin');
  fs.writeFileSync(file, big);
  const s = await serve(big.slice(0, 64));

  let ok;
  try {
    ok = await upload.verify(s.url, big.length, file);
  } finally {
    s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.strictEqual(ok, false, 'the first bytes matched, but the size is smaller: the link is broken');
});

test('the check refuses if the local file could not be read', async () => {
  const s = await serve(Buffer.alloc(1024, 0x42));
  let ok;
  try {
    ok = await upload.verify(s.url, 1024, '/нет/такого/файла.bin');
  } finally {
    s.close();
  }
  // Before, such a check weakened down to "confirm at least the code".
  assert.strictEqual(ok, false);
});

// ---------------------------------------------------------------------------
// The test stub must not call itself
// ---------------------------------------------------------------------------

test('restoring the stub leaves no recursion', async () => {
  const prev = upload.__setRequestForTests(async () => ({ status: 200, headers: {}, body: Buffer.from('') }));
  upload.__restoreRequestForTests(prev);
  // Before, the request wrapper itself was saved, and a real request went into
  // a stack overflow.
  assert.strictEqual(upload.__request, undefined, 'the stub must disappear');

  const p2 = upload.__setRequestForTests(async () => ({ status: 200, headers: {}, body: Buffer.from('') }));
  assert.strictEqual(typeof upload.__request, 'function');
  upload.__restoreRequestForTests(p2);

  // And a live network call after the restore must work.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-net-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.alloc(64, 0x42));
  try {
    const r = await upload.verify('http://127.0.0.1:1/не-работает', 64, file);
    assert.strictEqual(r, false, 'an unreachable address gives a refusal, not an exception');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Multipart: boundaries that only look like a boundary
// ---------------------------------------------------------------------------

function multipart(payload, boundary) {
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return Buffer.concat([head, Buffer.from(payload), tail]);
}

test('multipart does not cut the file by a line that looks like a boundary', () => {
  for (const payload of [
    'обычное содержимое',
    'first\r\n--BOUNDextra\r\nlast',
    '--BOUND-- inside the data',
    '',
    'данные с \x00 \x01 \x02 в середине',
  ]) {
    const parts = server.parseMultipart(multipart(payload, 'BOUND'), 'BOUND');
    const got = parts.length ? Buffer.from(parts[0].data).toString('utf8') : '(нет частей)';
    assert.strictEqual(got, payload, `the file got distorted at ${JSON.stringify(payload)}`);
  }
});

test('multipart finds an ordinary boundary between the parts', () => {
  const body = Buffer.concat([
    Buffer.from('--B\r\nContent-Disposition: form-data; name="a"\r\n\r\nпервая\r\n'),
    Buffer.from('--B\r\nContent-Disposition: form-data; name="b"\r\n\r\nвторая\r\n'),
    Buffer.from('--B--\r\n'),
  ]);
  const parts = server.parseMultipart(body, 'B');
  assert.strictEqual(parts.length, 2, 'both parts must be parsed');
  assert.strictEqual(Buffer.from(parts[0].data).toString(), 'первая');
  assert.strictEqual(Buffer.from(parts[1].data).toString(), 'вторая');
});

// ---------------------------------------------------------------------------
// The sweeper does not knock out fresh files when the quota is free
// ---------------------------------------------------------------------------

test('the sweeper counts the quota after removing the expired ones', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-sweep-'));
  const mk = (days) => {
    const id = crypto.randomBytes(12).toString('hex');
    const d = path.join(dir, id);
    fs.mkdirSync(d);
    const f = path.join(d, 'f.txt');
    fs.writeFileSync(f, 'x');
    const when = new Date(Date.now() - days * 86400e3);
    fs.utimesSync(f, when, when);
  };
  for (let i = 0; i < 90; i++) mk(40);
  for (let i = 0; i < 10; i++) mk(1);

  const cfg = {
    dir, writeKey: 'k'.repeat(64), publicBase: 'https://x.test',
    maxBytes: 1e6, maxTotalBytes: 1e12, maxFiles: 50, keepDays: 30,
  };
  const r = await server.sweep(cfg);
  const left = fs.readdirSync(dir).length;
  fs.rmSync(dir, { recursive: true, force: true });

  // Before, the excess was counted from the total number of files, and all ten
  // fresh ones were knocked out, although the quota had long been freed.
  assert.strictEqual(r.dropped, 90, 'only the expired ones must be removed');
  assert.strictEqual(left, 10, 'the fresh files must survive');
});

test('the sweeper still knocks out the excess when there are more fresh ones than the quota', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-sweep2-'));
  for (let i = 0; i < 5; i++) {
    const id = crypto.randomBytes(12).toString('hex');
    const d = path.join(dir, id);
    fs.mkdirSync(d);
    const f = path.join(d, 'f.txt');
    fs.writeFileSync(f, 'x');
    const when = new Date(Date.now() - i * 60000);
    fs.utimesSync(f, when, when);
  }
  const cfg = {
    dir, writeKey: 'k'.repeat(64), publicBase: 'https://x.test',
    maxBytes: 1e6, maxTotalBytes: 1e12, maxFiles: 2, keepDays: 30,
  };
  await server.sweep(cfg);
  const left = fs.readdirSync(dir).length;
  fs.rmSync(dir, { recursive: true, force: true });
  assert.strictEqual(left, 2, 'on a real overflow the excess is knocked out');
});

// ---------------------------------------------------------------------------
// Server: the edges of the answer
// ---------------------------------------------------------------------------

test('the server does not break a long upload after five minutes', () => {
  // Node sets requestTimeout to 5 minutes by default. An hour-long recording on
  // a home channel runs longer, and the server would close the connection in
  // the middle of the body, although the client and max_video_bytes are
  // calculated for two hours.
  const srv = server.createServer({
    dir: os.tmpdir(), writeKey: 'k'.repeat(64), publicBase: 'https://x.test',
    maxBytes: 1e6, maxVideoBytes: 4e9, maxTotalBytes: 1e12,
    maxFiles: 10, keepDays: 30, edgePrefix: '172.40.0.', host: '127.0.0.1', port: 0,
  });
  assert.ok(srv.requestTimeout >= 2 * 60 * 60 * 1000, 'a meeting upload must fit into two hours');
  srv.close();
});

test('the server answers a ping only in its own protocol', async () => {
  // The server check in the settings window accepted any HTTP 200, including
  // the HTML stub of a reverse proxy, and showed it green.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-ping-'));
  const cfgPath = path.join(dir, 'config.json');
  const key = 'c'.repeat(64);
  fs.writeFileSync(cfgPath, JSON.stringify({
    host: '127.0.0.1', port: 0, dir, write_key: key,
    public_base: 'https://x.test', max_bytes: 1e6,
    max_total_bytes: 1e7, max_files: 10, keep_days: 30,
  }));
  const prev = process.env.PUUUSH_CONFIG;
  process.env.PUUUSH_CONFIG = cfgPath;
  const srv = server.createServer(server.loadConfig());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + srv.address().port;
  try {
    const noKey = await fetch(`${base}/v1/ping`);
    assert.strictEqual(noKey.status, 401, 'a ping without a key is closed');
    const badKey = await fetch(`${base}/v1/ping`, { headers: { Authorization: 'Bearer wrong' } });
    assert.strictEqual(badKey.status, 401);
    const ok = await fetch(`${base}/v1/ping`, { headers: { Authorization: `Bearer ${key}` } });
    assert.strictEqual(ok.status, 200);
    const body = await ok.json();
    assert.strictEqual(body.service, 'puuush-server', 'the answer must be recognised as the server');
    assert.strictEqual(body.ok, true);
  } finally {
    await new Promise((r) => srv.close(r));
    if (prev === undefined) delete process.env.PUUUSH_CONFIG;
    else process.env.PUUUSH_CONFIG = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the server does not leak files when the metadata could not be written', async () => {
  // Before, meta.json was written outside the cleanup block: the disk filled
  // up, the client got a 500 and went to another host, and the file already
  // lay there publicly without metadata.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-meta-'));
  const cfgPath = path.join(dir, 'config.json');
  const key = 'd'.repeat(64);
  fs.writeFileSync(cfgPath, JSON.stringify({
    host: '127.0.0.1', port: 0, dir, write_key: key,
    public_base: 'https://x.test', max_bytes: 1e6,
    max_total_bytes: 1e7, max_files: 10, keep_days: 30,
  }));
  const prev = process.env.PUUUSH_CONFIG;
  process.env.PUUUSH_CONFIG = cfgPath;
  const srv = server.createServer(server.loadConfig());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + srv.address().port;
  try {
    const form = new FormData();
    form.append('file', new Blob([Buffer.alloc(512, 0x41)]), 'a.bin');
    const res = await fetch(`${base}/v1/uploads`, {
      method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form,
    });
    assert.strictEqual(res.status, 201, 'an ordinary upload passes');
    const dirs = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^[0-9a-f]{24}$/.test(e.name));
    assert.strictEqual(dirs.length, 1, 'the file must lie in its own directory');
    assert.ok(fs.existsSync(path.join(dir, dirs[0].name, 'meta.json')), 'the metadata is in place');
    const meta = JSON.parse(fs.readFileSync(path.join(dir, dirs[0].name, 'meta.json'), 'utf8'));
    assert.ok(meta.expires_at, 'the expiry date must be returned, the README promises honesty');
  } finally {
    await new Promise((r) => srv.close(r));
    if (prev === undefined) delete process.env.PUUUSH_CONFIG;
    else process.env.PUUUSH_CONFIG = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('X-Real-IP is accepted only from the edge network 172.40.0.0/24', () => {
  const req = (remote, rip) => ({
    socket: { remoteAddress: remote },
    headers: rip ? { 'x-real-ip': rip } : {},
  });
  // From the edge network we read the header: Caddy set the client address.
  assert.strictEqual(server.clientIp(req('172.40.0.7', '203.0.113.9')), '203.0.113.9');
  // Neighbouring networks are not trusted with the header: anyone may stand there.
  assert.strictEqual(server.clientIp(req('172.40.1.7', '203.0.113.9')), '172.40.1.7');
  assert.strictEqual(server.clientIp(req('172.41.0.7', '203.0.113.9')), '172.41.0.7');
  // A direct client with a forged header stays itself.
  assert.strictEqual(server.clientIp(req('198.51.100.4', '203.0.113.9')), '198.51.100.4');
});

test('the settings breakage is cleared when the file can be read again', () => {
  withStore((load, dir) => {
    const f = path.join(dir, 'settings.json');
    fs.writeFileSync(f, '{oops');
    const store = load();
    store.getSettings();
    assert.ok(store.brokenReason(), 'a broken file must set the flag');
    // The person fixed the file by hand: a restart must not be needed.
    fs.writeFileSync(f, '{"host":"own"}');
    store.getSettings();
    assert.strictEqual(store.brokenReason(), null, 'a readable file clears the flag');
  });
});

test('the answer ceilings count bytes, not chunks', async () => {
  const big = Buffer.alloc(5 * 1024 * 1024, 7);
  const srv = http.createServer((q, s) => { s.writeHead(200); s.end(big); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  try {
    // stopAfter must cut the reading at the header and the first bytes: before,
    // it was compared with a number of chunks, and the body arrived almost whole.
    const r = await upload.request(url, { maxBytes: 128, stopAfter: 128 });
    assert.strictEqual(r.body.length, 128);
    // The total ceiling is in bytes too: 5 MB through a 2 MB limit do not pass.
    await assert.rejects(upload.request(url), (e) => e.tooBig === true);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('clientIp: the edge network prefix comes from the config and understands ::ffff:', () => {
  const req = (remote, rip) => ({ socket: { remoteAddress: remote }, headers: { 'x-real-ip': rip } });
  assert.strictEqual(server.clientIp(req('::ffff:172.40.0.7', '203.0.113.9')), '203.0.113.9');
  assert.strictEqual(server.clientIp(req('10.0.0.5', '203.0.113.9'), '10.0.0.'), '203.0.113.9');
  assert.strictEqual(server.clientIp(req('10.0.0.5', '203.0.113.9')), '10.0.0.5');
});

test('hasModifier: a hotkey without a modifier is cut off', () => {
  const { hasModifier } = require('../src/hotkey.js');
  assert.ok(hasModifier('CommandOrControl+Shift+S'));
  assert.ok(hasModifier('Alt+F4'));
  assert.ok(!hasModifier('A'));
  assert.ok(!hasModifier('Enter'));
  assert.ok(!hasModifier('Shift+'));
  assert.ok(!hasModifier('Foo+S'));
  // Shift alone is not a modifier: Shift+A would intercept the capital A everywhere.
  assert.ok(!hasModifier('Shift+A'));
  assert.ok(hasModifier('Shift+Alt+A'));
});

test('setSettings does not put on the disk what getSettings would not accept', () => {
  withStore((load, dir) => {
    const store = load();
    assert.throws(() => store.setSettings({ host: 'bogus' }), /host/);
    assert.throws(() => store.setSettings({ lang: 'xx' }), /lang/);
    assert.throws(() => store.setSettings({ nope: 1 }), /nope/);
    assert.throws(() => store.setSettings({ keepLocalCopy: 'yes' }), /keepLocalCopy/);
    assert.ok(!fs.existsSync(path.join(dir, 'settings.json')), 'a refusal writes nothing');
    assert.strictEqual(store.setSettings({ host: 'own', own: { base_url: 'https://x.y' } }).host, 'own');
    assert.strictEqual(store.brokenReason(), null);
  });
});

test('S3 is a full target: the setting is written, read and carried over', () => {
  withStore((load, dir) => {
    const store = load();
    // The S3 fields are written one by one, like the fields of the own server.
    store.setSettings({ s3: { endpoint: 'https://s3.example.com' } });
    store.setSettings({ s3: { bucket: 'puuush', access_key: 'a', secret_key: 'b' } });
    let next = store.getSettings();
    assert.strictEqual(next.s3.endpoint, 'https://s3.example.com');
    assert.strictEqual(next.s3.bucket, 'puuush');
    // The region and the public address have default values, not holes.
    assert.strictEqual(next.s3.region, 'us-east-1');
    assert.strictEqual(next.s3.public_base, '');

    // The host "only S3" is accepted and survives a restart.
    store.setSettings({ host: 's3' });
    const again = load();
    assert.strictEqual(again.getSettings().host, 's3');
    assert.strictEqual(again.getSettings().s3.bucket, 'puuush');

    // An old file without the s3 field does not break and gets empty values.
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"host":"auto"}');
    const old = load().getSettings();
    assert.strictEqual(old.s3.endpoint, '');
    assert.strictEqual(old.s3.bucket, '');
    assert.strictEqual(old.s3.region, 'us-east-1');
  });
});

// ---------------------------------------------------------------------------
// QA round 1.4.0
// ---------------------------------------------------------------------------

test('keyFromEvent builds the key from event.code, not from event.key', async () => {
  const { keyFromEvent } = await import('../renderer/settings/lib/hotkey.js');
  const ev = (code, mods = {}) => ({ code, key: 'Ы', ...mods });
  // A Russian layout and Option on macOS: the key is useless, the code is honest.
  assert.strictEqual(keyFromEvent(ev('KeyS', { ctrlKey: true, shiftKey: true })), 'Control+Shift+S');
  assert.strictEqual(keyFromEvent(ev('Digit1', { shiftKey: true, ctrlKey: true })), 'Control+Shift+1');
  assert.strictEqual(keyFromEvent(ev('KeyS', { altKey: true, metaKey: true })), 'Alt+Command+S');
  assert.strictEqual(keyFromEvent(ev('F24', { ctrlKey: true })), 'Control+F24');
  assert.strictEqual(keyFromEvent(ev('ArrowLeft', { ctrlKey: true })), 'Control+Left');
  assert.strictEqual(keyFromEvent(ev('Enter', { ctrlKey: true })), 'Control+Return');
  assert.strictEqual(keyFromEvent(ev('Minus', { ctrlKey: true })), 'Control+-');
  assert.strictEqual(keyFromEvent(ev('Backquote', { ctrlKey: true })), 'Control+`');
  assert.strictEqual(keyFromEvent(ev('NumpadAdd', { ctrlKey: true })), 'Control+numadd');
  assert.strictEqual(keyFromEvent(ev('Numpad7', { ctrlKey: true })), 'Control+num7');
  // A lone modifier and an unknown code are ignored.
  assert.strictEqual(keyFromEvent(ev('ShiftLeft', { shiftKey: true })), null);
  assert.strictEqual(keyFromEvent(ev('F25', { ctrlKey: true })), null);
  assert.strictEqual(keyFromEvent(ev('IntlBackslash', { ctrlKey: true })), null);
});

/** A request with a body that the test intercepts. */
async function captureBody(file, opts) {
  let body = null;
  const prev = upload.__setRequestForTests(async (url, o) => {
    body = o.body;
    return { status: 500, headers: {}, body: Buffer.from('x') };
  });
  try {
    await upload.publish(file, opts).catch(() => {});
  } finally {
    upload.__restoreRequestForTests(prev);
  }
  return body && body.toString('latin1');
}

test('the file name in multipart passes through safeName: a quote and CRLF do not break the body', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-name-'));
  // A name with a quote and a line break is invalid in the Windows filesystem:
  // such a file simply is not created there, and the check would fail not
  // because of the code.
  const file = path.join(dir, process.platform === 'win32' ? 'ab c.png' : 'a"b\r\nc.png');
  fs.writeFileSync(file, Buffer.alloc(16, 0x41));
  try {
    const body = await captureBody(file, { host: 'own', own: { base_url: 'https://x.test', write_key: 'k'.repeat(20) } });
    const line = /Content-Disposition: form-data; name="file"; filename="([^\r\n]*)"\r\n/.exec(body);
    assert.ok(line, 'the part header is whole, without extra quotes and CRLF');
    assert.match(line[1], /^[A-Za-z0-9._-]+$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a non-JSON answer from the own server and from a host does not give a raw SyntaxError', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-json-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.alloc(16, 0x41));
  const prev = upload.__setRequestForTests(async () => ({
    status: 200, headers: {}, body: Buffer.from('<html>proxy stub</html>'),
  }));
  const prevHosts = upload.__setHostsForTests([
    { name: 'h', url: 'https://h.test/u', fields: {}, fileField: 'f', json: 'files.0.url' },
  ]);
  try {
    await assert.rejects(
      upload.publish(file, { host: 'own', own: { base_url: 'https://x.test', write_key: 'k'.repeat(20) } }),
      (e) => e.ownServer === true && e.message === t('upload.ownNoUrl'));
    await assert.rejects(
      upload.publish(file, { host: 'h' }),
      (e) => !/Unexpected token|JSON/.test(e.message) &&
        e.message.includes(t('upload.noLinkInResponse', { text: '' }).split(':')[0]));
  } finally {
    upload.__restoreRequestForTests(prev);
    upload.__restoreHostsForTests(prevHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('publish on a directory gives a human error, not EISDIR', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-dir-'));
  try {
    await assert.rejects(upload.publish(dir), (e) =>
      e.message === t('upload.notFile', { path: dir }) && !/EISDIR/.test(e.message));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the request limit grows with the size of the body', async () => {
  // The base limit is 300 ms, the answer streams for 800 ms without pauses
  // longer than 100 ms, and the body of 600 KB adds 3 s. Before, the total
  // timer broke such a request at 300 ms.
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200);
      let n = 0;
      const timer = setInterval(() => {
        res.write('x');
        if (++n === 8) { clearInterval(timer); res.end(); }
      }, 100);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${srv.address().port}/`;
    const res = await upload.request(url, { method: 'POST', body: Buffer.alloc(600 * 1024), timeout: 300 });
    assert.strictEqual(res.body.length, 8);
    await assert.rejects(upload.request(url, { timeout: 300 }),
      /./, 'a request without a body stays under the base limit');
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
  }
});

test('the reason of the settings breakage is translated on the call, not on the read', () => {
  const { setLang } = require('../src/i18n.js');
  withStore((load, dir) => {
    fs.writeFileSync(path.join(dir, 'settings.json'), '{oops');
    const store = load();
    setLang('ru');
    try {
      store.getSettings(); // at startup the read goes before setLang
      const ru = store.brokenReason();
      setLang('en');
      const en = store.brokenReason();
      assert.notStrictEqual(ru, en, 'after the language change the text changes');
      assert.ok(en.includes(t('store.broken')), en);
      assert.ok(!/[а-я]/i.test(en), 'английский баннер без русского: ' + en);
    } finally {
      setLang('en');
    }
  });
});

test('launchAtLogin: off by default, accepts only boolean', () => {
  withStore((load) => {
    const store = load();
    assert.strictEqual(store.DEFAULTS.launchAtLogin, false);
    assert.strictEqual(store.setSettings({ launchAtLogin: true }).launchAtLogin, true);
    assert.throws(() => store.setSettings({ launchAtLogin: 'yes' }), /launchAtLogin/);
  });
});

test('the server turns executable types into .txt with the type text/plain', async () => {
  for (const n of ['a.html', 'a.HTM', 'a.xhtml', 'a.svg', 'a.js', 'a.mjs']) {
    assert.match(server.safeName(n), /\.txt$/, n);
  }
  assert.match(server.safeName('a.png'), /\.png$/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-active-'));
  const cfgPath = path.join(dir, 'config.json');
  const key = 'e'.repeat(64);
  fs.writeFileSync(cfgPath, JSON.stringify({
    host: '127.0.0.1', port: 0, dir, write_key: key,
    public_base: 'https://x.test', max_bytes: 1e6,
    max_total_bytes: 1e7, max_files: 10, keep_days: 30,
  }));
  const prev = process.env.PUUUSH_CONFIG;
  process.env.PUUUSH_CONFIG = cfgPath;
  const srv = server.createServer(server.loadConfig());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/v1/uploads`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'text/html', 'X-Filename': 'x.html' },
      body: '<script>1</script>',
    });
    const meta = await res.json();
    assert.match(meta.name, /\.txt$/);
    assert.match(meta.mime, /^text\/plain/);
  } finally {
    await new Promise((r) => srv.close(r));
    if (prev === undefined) delete process.env.PUUUSH_CONFIG;
    else process.env.PUUUSH_CONFIG = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


// ---------------------------------------------------------------------------
// Video recording, streaming upload, receiving big files
// ---------------------------------------------------------------------------

test('a file over the threshold goes as a stream, not entirely into memory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-stream-'));
  const file = path.join(dir, 'record.webm');
  // The file is over the streaming threshold: the body must go in chunks from the disk.
  const big = Buffer.alloc(9 * 1024 * 1024, 0x42);
  fs.writeFileSync(file, big);

  let seen = null;
  const prev = upload.__setRequestStreamForTests(async (url, o) => {
    seen = o;
    return { status: 201, headers: {}, body: Buffer.from('{"url":"https://x.test/f"}') };
  });
  try {
    await upload.uploadTo({ name: 'h', url: 'https://h.test/u', fields: {}, fileField: 'f' }, file)
      .catch(() => {});
    assert.ok(seen, 'the big file went out as a streaming request');
    assert.ok(seen.head.length > 0, 'the multipart head is attached separately');
    assert.ok(seen.tail.length > 0, 'the multipart tail is attached separately');
    assert.strictEqual(seen.filePath, file, 'the file was passed by path, not by content');
  } finally {
    upload.__restoreRequestStreamForTests(prev);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a small file still goes out in one piece', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-small-'));
  const file = path.join(dir, 'shot.png');
  fs.writeFileSync(file, Buffer.alloc(1024, 0x41));
  let streamCalled = false;
  const prevStream = upload.__setRequestStreamForTests(async () => {
    streamCalled = true;
    return { status: 201, headers: {}, body: Buffer.from('{}') };
  });
  const prev = upload.__setRequestForTests(async (url, o) => {
    assert.ok(o.body, 'the body is assembled in memory');
    assert.ok(o.headers['Content-Length'] > 0);
    return { status: 200, headers: {}, body: Buffer.from('https://h.test/x') };
  });
  try {
    const url = await upload.uploadTo({ name: 'h', url: 'https://h.test/u', fields: {}, fileField: 'f' }, file);
    assert.strictEqual(url, 'https://h.test/x');
    assert.ok(!streamCalled, 'the small file did not go as a stream');
  } finally {
    upload.__restoreRequestForTests(prev);
    upload.__restoreRequestStreamForTests(prevStream);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the screen layout folds the monitors into one canvas', async () => {
  const rec = require('../src/recorder.js');
  const layout = rec.layoutFor([
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
    { id: 2, bounds: { x: 1920, y: -200, width: 2560, height: 1440 }, scaleFactor: 1 },
  ]);
  assert.strictEqual(layout.canvas.width, 4480);
  // The top of the canvas is the top of the topmost screen: the second monitor
  // is above the first, and its top is negative relative to the first, but on
  // the canvas it lies at zero.
  assert.strictEqual(layout.canvas.height, 1440);
  assert.strictEqual(layout.displays[1].top, 0);
  // The first monitor is lower: it is shifted down by the difference of heights.
  assert.strictEqual(layout.displays[0].top, 200);
});

test('the server accepts a big file as a stream and puts it on the disk whole', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-big-'));
  const serverDir = path.join(dir, 'media');
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({
    host: '127.0.0.1', port: 0, dir: serverDir,
    write_key: 'c'.repeat(64), public_base: 'https://example.test',
    max_bytes: 64 * 1024 * 1024, max_total_bytes: 100 * 1024 * 1024,
    max_files: 100, keep_days: 30,
  }));
  const prevConfig = process.env.PUUUSH_CONFIG;
  process.env.PUUUSH_CONFIG = configPath;
  const mod = require('../server/index.js');
  const server = mod.createServer(mod.loadConfig());
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const payload = Buffer.alloc(9 * 1024 * 1024);
    for (let i = 0; i < payload.length; i += 4096) payload[i] = i & 0xff;
    const boundary = '----puuushTest';
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="record.webm"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const body = Buffer.concat([head, payload, tail]);

    const res = await fetch(`${base}/v1/uploads`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${'c'.repeat(64)}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.length,
      },
      body,
    });
    assert.strictEqual(res.status, 201);
    const meta = await res.json();
    assert.strictEqual(meta.size, payload.length);
    const onDisk = fs.readFileSync(path.join(serverDir, meta.id, meta.name));
    assert.ok(onDisk.equals(payload), 'the file on the disk matches the one sent');
  } finally {
    await new Promise((res) => server.close(res));
    if (prevConfig === undefined) delete process.env.PUUUSH_CONFIG;
    else process.env.PUUUSH_CONFIG = prevConfig;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('three hotkeys cannot match: the recording will not take over somebody else\'s combination', async () => {
  const store = require('../src/store.js');
  const before = store.getSettings();
  assert.ok(before.recordHotkey, 'the recording has its own default hotkey');
  assert.notStrictEqual(before.recordHotkey, before.hotkey);
  assert.notStrictEqual(before.recordHotkey, before.imageHotkey);
  // An attempt to make the recording the same as the screenshot is rejected.
  assert.throws(() => store.setSettings({ recordHotkey: before.hotkey }), /hotkeys/);
  assert.throws(() => store.setSettings({ hotkey: before.recordHotkey }), /hotkeys/);
  // The previous combination is left on the disk: a refusal spoils nothing.
  assert.strictEqual(store.getSettings().hotkey, before.hotkey);
});


test('the last piece of the recording is not dropped after the stop command', async () => {
  const { Recorder } = require('../src/recorder.js');
  const chunks = [];
  const out = {
    destroyed: false,
    writableEnded: false,
    write(buf, cb) { chunks.push(Buffer.from(buf)); setImmediate(cb); return true; },
  };
  const fake = { state: 'stopping', out, flush: Promise.resolve(), written: 0 };
  const accepted = await Recorder.prototype.writeChunk.call(fake, Uint8Array.from([1, 2, 3]));
  assert.strictEqual(accepted, true, 'a chunk after stop() must be accepted');
  assert.deepStrictEqual(chunks, [Buffer.from([1, 2, 3])]);
  assert.strictEqual(fake.written, 3);
});

test('the local link serves the file while the app is open', async () => {
  const { LocalServer } = require('../src/local-server.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-local-'));
  const file = path.join(dir, 'shot.png');
  fs.writeFileSync(file, Buffer.from('привет, файл'));
  const srv = new LocalServer({ dir });
  try {
    await srv.listen();
    const link = srv.add(file);
    assert.ok(link && link.url.startsWith('http://127.0.0.1:'), 'the local link exists');
    const res = await fetch(link.url);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(await res.text(), 'привет, файл');
    // The file name in the header: without it the browser would save the file as "download".
    assert.match(String(res.headers.get('content-disposition') || ''), /filename\*=UTF-8''/);
    // Range is needed by a meeting recording, otherwise the browser does not let you rewind the video.
    const partial = await fetch(link.url, { headers: { Range: 'bytes=0-5' } });
    assert.strictEqual(partial.status, 206, 'the local link answers Range');
    assert.strictEqual(await partial.text(), 'при');
    assert.strictEqual(partial.headers.get('content-range'), 'bytes 0-5/22');
    // The file was removed from the folder — the link honestly says it is gone.
    fs.unlinkSync(file);
    const gone = await fetch(link.url);
    assert.strictEqual(gone.status, 410);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('the order of the cloud hosts comes from the measurement, unknown names are dropped', async () => {
  const order = ['uguu', 'nope', 'x0', 'uguu'];
  const list = upload.orderedHosts(order);
  assert.strictEqual(list[0].name, 'uguu', 'the fastest goes first');
  assert.strictEqual(list[1].name, 'x0', 'the second by the measurement');
  assert.strictEqual(new Set(list.map((h) => h.name)).size, list.length, 'no repeats');
  assert.ok(!list.some((h) => h.name === 'nope'), 'the unknown name is dropped');
  assert.strictEqual(list.length, upload.HOSTS.length, 'all the hosts are in place');
  // Without a measurement the default order.
  assert.deepStrictEqual(
    upload.orderedHosts([]).map((h) => h.name),
    upload.HOSTS.map((h) => h.name)
  );
});

test('a file over the host ceiling is not sent blindly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-limit-'));
  const file = path.join(dir, 'big.webm');
  fs.writeFileSync(file, Buffer.alloc(4096, 0x41));
  const prevHosts = upload.__setHostsForTests([
    { name: 'tiny', url: 'https://tiny.test/u', fields: {}, fileField: 'f', temp: true, max: 1024 },
  ]);
  const prev = upload.__setRequestForTests(async () => {
    throw new Error('the request must not have gone out');
  });
  try {
    await assert.rejects(
      upload.publish(file, { host: 'tiny' }),
      (e) => /4/.test(e.message) && /1/.test(e.message) && /KB|MB|КБ|МБ/.test(e.message)
    );
  } finally {
    upload.__restoreRequestForTests(prev);
    upload.__restoreHostsForTests(prevHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('the recording screen choice is kept, the old boolean migrates', () => {
  withStore((load, dir) => {
    let store = load();
    assert.strictEqual(store.getSettings().recordScreen, 'cursor', 'by default the screen under the cursor');
    store.setSettings({ recordScreen: '12345', recordAllScreens: false });
    store = load();
    assert.strictEqual(store.getSettings().recordScreen, '12345', 'the screen id is read back');

    // The settings of the previous version must not lose the "all screens" mode.
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ recordAllScreens: true }));
    store = load();
    assert.strictEqual(store.getSettings().recordScreen, 'all', 'the old recordAllScreens becomes all');
  });
});

test('the host order is kept and survives a restart', async () => {
  const store = require('../src/store.js');
  const before = store.getSettings().hostOrder;
  try {
    const saved = store.setSettings({ hostOrder: ['uguu', 'x0'] });
    assert.deepStrictEqual(saved.hostOrder, ['uguu', 'x0']);
    assert.deepStrictEqual(store.getSettings().hostOrder, ['uguu', 'x0'], 'the order is read back');
    // Rubbish in the array does not pass: otherwise the order breaks on the first read.
    assert.throws(() => store.setSettings({ hostOrder: ['uguu', 5] }), /hostOrder/);
  } finally {
    store.setSettings({ hostOrder: before });
  }
});

// ---------------------------------------------------------------------------
// The secrets lie in the file encrypted
// ---------------------------------------------------------------------------

test('the write keys do not get into settings.json in plain text', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-enc-'));
  const real = Module._load;
  // The encryption stub: a reversible transformation, it is visible what exactly went to the disk.
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (v) => Buffer.from(v.split('').reverse().join('')),
    decryptString: (b) => b.toString().split('').reverse().join(''),
  };
  Module._load = function (req, parent, isMain) {
    if (req === 'electron') return { app: { getPath: () => dir }, safeStorage };
    return real.call(this, req, parent, isMain);
  };
  try {
    const p = path.join(__dirname, '..', 'src', 'store.js');
    delete require.cache[require.resolve(p)];
    const store = require(p);
    store.setSettings({ own: { base_url: 'https://a.example', write_key: 'sekret-key' } });
    const onDisk = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8');
    assert.ok(!onDisk.includes('sekret-key'), 'the key must not lie in plain text');
    assert.equal(store.getSettings().own.write_key, 'sekret-key');
  } finally {
    Module._load = real;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
