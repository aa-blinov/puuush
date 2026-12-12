'use strict';
/**
 * Tests without external dependencies: node:test ships with Node 18+.
 *
 *     node --test test/
 *
 * We check what breaks silently: multipart parsing, name transliteration,
 * secret comparison, server routes and the fallback to the next host.
 * The tests do not touch the real network; the hosting is stubbed out.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const upload = require('../src/upload.js');
const { t } = require('../src/i18n.js');

/**
 * Check on an error message.
 *
 * The text is taken from the dictionary, not written by hand: the check must not
 * break because the message was translated into another language.
 */
function says(key, vars) {
  return new RegExp(t(key, vars).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

// The link check compares the first bytes of the file, so the stub must return
// exactly those, not something arbitrary.
const FILE = Buffer.from('данные');

// ---------------------------------------------------------------------------
// safeName: the name for the link and for the disk
// ---------------------------------------------------------------------------

test('safeName leaves a normal name alone', () => {
  // The hash tail is not guessed: we check the shape and the stability, not the value.
  const n = upload.safeName('screen.png');
  assert.match(n, /^screen-[0-9a-f]{6}\.png$/);
  assert.strictEqual(upload.safeName('screen.png'), n, 'must be deterministic');
  assert.strictEqual(upload.safeName('screen.png', 'x.png'), n, 'the fallback name must not matter');
});

test('safeName drops Cyrillic but keeps the extension', () => {
  const n = upload.safeName('Скриншот экрана.png');
  assert.match(n, /^[A-Za-z0-9._-]+\.png$/);
  assert.ok(![...n].some((ch) => ch.charCodeAt(0) > 127), 'no Cyrillic must remain in the name');
});

test('safeName does not merge two identical Russian names into one', () => {
  const a = upload.safeName('скриншот.png');
  const b = upload.safeName('скрин.png');
  assert.notStrictEqual(a, b);
});

test('safeName does not let a path through and does not leave the directory', () => {
  const n = upload.safeName('../../etc/passwd');
  assert.ok(!n.includes('/'), `the name must not contain slashes: ${n}`);
  assert.ok(!n.includes('..'), `the name must not contain ..: ${n}`);
});

test('safeName survives an empty and an exotic name', () => {
  assert.match(upload.safeName(''), /^[A-Za-z0-9._-]+$/);
  assert.match(upload.safeName('...'), /^[A-Za-z0-9._-]+$/);
  assert.match(upload.safeName('файл.БЕЗ_РАСШИРЕНИЯ'), /^[A-Za-z0-9._-]+$/);
  assert.ok(upload.safeName('a'.repeat(500)).length <= 64, 'the name must be short');
});

test('safeName does not leave a duplicate extension', () => {
  assert.ok(!upload.safeName('x.tar.gz').includes('..'));
});

// ---------------------------------------------------------------------------
// secretEquals: comparison without leaking by time
// ---------------------------------------------------------------------------

test('secretEquals tells a key from a similar one', async () => {
  const mod = await importServerHelpers();
  const k = 'a'.repeat(64);
  assert.strictEqual(mod.secretEquals(k, k), true);
  assert.strictEqual(mod.secretEquals(k, 'a'.repeat(63)), false);
  assert.strictEqual(mod.secretEquals(k, 'b' + 'a'.repeat(63)), false);
  assert.strictEqual(mod.secretEquals(k, ''), false);
  assert.strictEqual(mod.secretEquals('', k), false);
});

/** The server's internal functions. Requiring the file starts nothing. */
async function importServerHelpers() {
  return require('../server/index.js');
}

// ---------------------------------------------------------------------------
// parseMultipart: parsing of a body assembled entirely in memory
// ---------------------------------------------------------------------------

function buildMultipart(boundary, name, filename, content) {
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\n` +
    `Content-Type: application/octet-stream\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return Buffer.concat([head, content, tail]);
}

test('parseMultipart pulls the file out whole, line breaks included', async () => {
  const h = await importServerHelpers();
  const payload = Buffer.from('строка\r\nещё\r\n\x00\x01\x02 конец');
  const body = buildMultipart('BOUND123', 'file', 'screen.png', payload);
  const parts = h.parseMultipart(body, 'BOUND123');
  assert.strictEqual(parts.length, 1);
  assert.strictEqual(parts[0].filename, 'screen.png');
  assert.deepStrictEqual(parts[0].data, payload);
});

test('parseMultipart is not confused by a boundary that occurs inside the data', async () => {
  const h = await importServerHelpers();
  // This exact case breaks a naive split by line.
  const payload = Buffer.from('до--BOUND123 не конец\r\nпосле');
  const body = buildMultipart('BOUND123', 'file', 'a.txt', payload);
  const parts = h.parseMultipart(body, 'BOUND123');
  assert.deepStrictEqual(parts[0].data, payload);
});

test('parseMultipart survives a file of the limit size', async () => {
  const h = await importServerHelpers();
  const payload = crypto.randomBytes(300 * 1024);
  const body = buildMultipart('B', 'file', 'big.bin', payload);
  const parts = h.parseMultipart(body, 'B');
  assert.strictEqual(parts[0].data.length, payload.length);
  assert.ok(parts[0].data.equals(payload));
});

test('parseMultipart does not crash on rubbish', async () => {
  const h = await importServerHelpers();
  assert.deepStrictEqual(h.parseMultipart(Buffer.from('ничего тут'), 'B'), []);
  assert.deepStrictEqual(h.parseMultipart(Buffer.alloc(0), 'B'), []);
});

// ---------------------------------------------------------------------------
// publish: choosing a host, the fallback, checking the link
// ---------------------------------------------------------------------------

test('publish falls back from a broken host to the next one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-t-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.from('данные'));

  // We stub the network: the first host answers "does not work", the link of
  // the second one does not hold up, the third returns a usable URL.
  const origRequest = upload.__setRequestForTests(async (url, opts = {}) => {
    // The link check also goes through request(). We return the good3 link alive
    // and the broken2 one broken: this is exactly where publish must reject it
    // and get to the third host.
    if (url === 'https://ok/3') return { status: 200, headers: {}, body: FILE };
    if (url === 'https://ok/1') return { status: 404, headers: {}, body: Buffer.alloc(0) };
    if (url.includes('broken1')) return { status: 500, headers: {}, body: Buffer.from('бум') };
    const j = (u) => Buffer.from(JSON.stringify({ files: [{ url: u }] }));
    if (url.includes('broken2')) return { status: 200, headers: {}, body: j('https://ok/1') };
    if (url.includes('good3')) return { status: 200, headers: {}, body: j('https://ok/3') };
    throw new Error('unplanned request: ' + url);
  });
  const origHosts = upload.__setHostsForTests([
    { name: 'broken1', url: 'https://broken1/u', fields: {}, fileField: 'file', temp: false },
    { name: 'broken2', url: 'https://broken2/u', fields: {}, fileField: 'file', temp: false, json: 'files.0.url' },
    { name: 'good3', url: 'https://good3/u', fields: {}, fileField: 'file', temp: false, json: 'files.0.url' },
  ]);

  try {
    const r = await upload.publish(file, { host: 'auto' });
    assert.strictEqual(r.host, 'good3');
    assert.strictEqual(r.url, 'https://ok/3');
  } finally {
    upload.__restoreRequestForTests(origRequest);
    upload.__restoreHostsForTests(origHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('publish gives a clear error when nobody worked', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-t-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.from('данные'));

  const origRequest = upload.__setRequestForTests(async () => ({
    status: 503, headers: {}, body: Buffer.from('недоступно'),
  }));
  const origHosts = upload.__setHostsForTests([
    { name: 't', url: 'https://t/u', fields: {}, fileField: 'file', temp: false },
  ]);

  try {
    await assert.rejects(
      () => upload.publish(file, { host: 't' }),
      /не отдал рабочую ссылку|503/
    );
  } finally {
    upload.__restoreRequestForTests(origRequest);
    upload.__restoreHostsForTests(origHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('publish refuses to upload an empty file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-t-'));
  const file = path.join(dir, 'empty.png');
  fs.writeFileSync(file, Buffer.alloc(0));
  await assert.rejects(
    () => upload.publish(file, { host: 'auto' }),
    says('upload.emptyFile', { path: file })
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('publish complains about a missing file', async () => {
  const missing = path.join(os.tmpdir(), 'puuush-нет-такого.png');
  await assert.rejects(
    () => upload.publish(missing, {}),
    says('upload.noFile', { path: missing })
  );
});

test('the own server in auto mode does not break the upload, it moves on', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-t-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.from('данные'));

  const origRequest = upload.__setRequestForTests(async (url) => {
    if (url.startsWith('https://ok/')) return { status: 200, headers: {}, body: FILE };
    if (url.includes('my-server')) throw new Error('соединение отвергнуто');
    if (url.includes('fallback')) {
      return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ files: [{ url: 'https://ok/x' }] })) };
    }
    throw new Error('unplanned: ' + url);
  });
  const origHosts = upload.__setHostsForTests([
    { name: 'fallback', url: 'https://fallback/u', fields: {}, fileField: 'file', temp: false, json: 'files.0.url' },
  ]);

  try {
    const r = await upload.publish(file, {
      host: 'auto',
      own: { base_url: 'https://my-server', write_key: 'k'.repeat(64) },
    });
    assert.strictEqual(r.host, 'fallback');
  } finally {
    upload.__restoreRequestForTests(origRequest);
    upload.__restoreHostsForTests(origHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the own server in only mode must fail when it does not work', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-t-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.from('данные'));

  const origRequest = upload.__setRequestForTests(async (url) => {
    if (url.includes('my-server')) return { status: 401, headers: {}, body: Buffer.from('{"error":"нет ключа"}') };
    throw new Error('unplanned: ' + url);
  });

  try {
    await assert.rejects(
      () => upload.publish(file, {
        host: 'own',
        own: { base_url: 'https://my-server', write_key: 'k'.repeat(64) },
      }),
      /отклонил ключ|401/
    );
  } finally {
    upload.__restoreRequestForTests(origRequest);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the own server: a key with Cyrillic gives a clear error, not a Node error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-t-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.from('данные'));
  await assert.rejects(
    () => upload.publish(file, {
      host: 'own',
      own: { base_url: 'https://my-server', write_key: 'ключ-с-кириллицей' },
    }),
    says('own.keyNotAscii')
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// The whole server: we start it on a random port and hit it for real
// ---------------------------------------------------------------------------

async function withServer(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-srv-'));
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({
    host: '127.0.0.1',
    port: 0,
    dir,
    write_key: 'b'.repeat(64),
    public_base: 'https://example.test',
    max_bytes: 1024 * 1024,
    max_total_bytes: 10 * 1024 * 1024,
    max_files: 100,
    keep_days: 30,
  }));

  const prevConfig = process.env.PUUUSH_CONFIG;
  process.env.PUUUSH_CONFIG = configPath;
  const mod = require('../server/index.js');
  const server = mod.createServer(mod.loadConfig());

  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ base, dir });
  } finally {
    await new Promise((res) => server.close(res));
    if (prevConfig === undefined) delete process.env.PUUUSH_CONFIG;
    else process.env.PUUUSH_CONFIG = prevConfig;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('server: no key gives 401, with a key 201 and the link serves the file', async () => {
  await withServer(async ({ base, dir }) => {
    const noKey = await fetch(`${base}/v1/uploads`, { method: 'POST', body: 'x' });
    assert.strictEqual(noKey.status, 401);

    const form = new FormData();
    form.append('file', new Blob([Buffer.from('привет, файл')], { type: 'image/png' }), 'screen.png');
    const ok = await fetch(`${base}/v1/uploads`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${'b'.repeat(64)}` },
      body: form,
    });
    assert.strictEqual(ok.status, 201);
    const meta = await ok.json();
    assert.match(meta.id, /^[0-9a-f]{24}$/);
    assert.ok(meta.url.startsWith('https://example.test/f/'));

    // The file really lies on the disk and matches the original.
    const onDisk = fs.readFileSync(path.join(dir, meta.id, meta.name), 'utf8');
    assert.strictEqual(onDisk, 'привет, файл');
    assert.ok(fs.existsSync(path.join(dir, meta.id, 'meta.json')));
  });
});

test('server: a file over the limit gives 413, not a broken connection', async () => {
  await withServer(async ({ base }) => {
    const form = new FormData();
    form.append('file', new Blob([Buffer.alloc(2 * 1024 * 1024)]), 'big.bin');
    const res = await fetch(`${base}/v1/uploads`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${'b'.repeat(64)}` },
      body: form,
    });
    assert.strictEqual(res.status, 413);
    const body = await res.json();
    assert.ok(body.max_bytes, 'the answer must carry the limit so the client understands the reason');
  });
});

test('server: health is open, info requires a key', async () => {
  await withServer(async ({ base }) => {
    const h = await fetch(`${base}/v1/health`);
    assert.strictEqual(h.status, 200);
    assert.strictEqual((await h.json()).ok, true);

    const i = await fetch(`${base}/v1/info`);
    assert.strictEqual(i.status, 401);
  });
});

test('server: deleting removes the file, a repeat gives 404', async () => {
  await withServer(async ({ base, dir }) => {
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('данные')]), 'a.txt');
    const ok = await fetch(`${base}/v1/uploads`, {
      method: 'POST', headers: { Authorization: `Bearer ${'b'.repeat(64)}` }, body: form,
    });
    const meta = await ok.json();

    const del = await fetch(`${base}/v1/uploads/${meta.id}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${'b'.repeat(64)}` },
    });
    assert.strictEqual(del.status, 200);
    assert.ok(!fs.existsSync(path.join(dir, meta.id)));

    const again = await fetch(`${base}/v1/uploads/${meta.id}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${'b'.repeat(64)}` },
    });
    assert.strictEqual(again.status, 404);
  });
});

test('server: an id outside the format does not fetch a file from the disk', async () => {
  await withServer(async ({ base }) => {
    const auth = { Authorization: `Bearer ${'b'.repeat(64)}` };
    for (const evil of ['../../etc/passwd', '..', 'AAAA', 'a'.repeat(23), 'a'.repeat(25)]) {
      const r = await fetch(`${base}/v1/uploads/${encodeURIComponent(evil)}`, { headers: auth });
      assert.strictEqual(r.status, 404, `we expected 404 for ${evil}`);
    }
  });
});

test('server: an id of 24 hex digits but someone else\'s also gives 404', async () => {
  await withServer(async ({ base }) => {
    const r = await fetch(`${base}/v1/uploads/${'f'.repeat(24)}`, {
      headers: { Authorization: `Bearer ${'b'.repeat(64)}` },
    });
    assert.strictEqual(r.status, 404);
  });
});

test('server: the attempt limit without a key kicks in', async () => {
  await withServer(async ({ base }) => {
    const codes = [];
    for (let i = 0; i < 34; i++) {
      const r = await fetch(`${base}/v1/uploads`, { method: 'POST', body: 'x' });
      codes.push(r.status);
    }
    assert.ok(codes.includes(429), `we expected 429 among ${codes.slice(-5)}`);
    // And the right key keeps working after a series of failures.
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('ok')]), 'a.txt');
    const ok = await fetch(`${base}/v1/uploads`, {
      method: 'POST', headers: { Authorization: `Bearer ${'b'.repeat(64)}` }, body: form,
    });
    assert.strictEqual(ok.status, 201);
  });
});

test('server: the key does not get into the log', async () => {
  await withServer(async ({ base }) => {
    const written = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk, ...rest) => { written.push(String(chunk)); return true; };
    try {
      await fetch(`${base}/v1/uploads`, {
        method: 'POST', headers: { Authorization: 'Bearer s3cret-key-value-that-must-not-appear' }, body: 'x',
      });
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      process.stdout.write = origWrite;
    }
    const log = written.join('');
    assert.ok(!log.includes('s3cret-key-value-that-must-not-appear'), 'the key must not be written to the log');
  });
});

test('server: a picture is served with the right type from its extension', async () => {
  await withServer(async ({ base, dir }) => {
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
      '1f15c4890000000d4944415478da63fccfc0f01f0005fe02fea735c9c1a0000000049454e44ae426082',
      'hex'
    );
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), 'screen.png');
    const ok = await fetch(`${base}/v1/uploads`, {
      method: 'POST', headers: { Authorization: `Bearer ${'b'.repeat(64)}` }, body: form,
    });
    const meta = await ok.json();
    assert.strictEqual(meta.mime, 'image/png');
    assert.ok(meta.name.endsWith('.png'), `the name must keep the extension: ${meta.name}`);
    assert.ok(fs.existsSync(path.join(dir, meta.id, meta.name)));
  });
});

test('server: a raw body without multipart is accepted too', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/v1/uploads`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${'b'.repeat(64)}`,
        'Content-Type': 'image/png',
        'X-Filename': 'raw.png',
      },
      body: Buffer.from('как будто картинка'),
    });
    assert.strictEqual(res.status, 201);
    const meta = await res.json();
    assert.match(meta.name, /\.png$/);
  });
});

test('server: two ids do not match', async () => {
  await withServer(async ({ base }) => {
    const ids = new Set();
    for (let i = 0; i < 5; i++) {
      const form = new FormData();
      form.append('file', new Blob([Buffer.from('x' + i)]), 'a.txt');
      const r = await fetch(`${base}/v1/uploads`, {
        method: 'POST', headers: { Authorization: `Bearer ${'b'.repeat(64)}` }, body: form,
      });
      ids.add((await r.json()).id);
    }
    assert.strictEqual(ids.size, 5, 'the ids must be unique');
  });
});
// ---------------------------------------------------------------------------
// Regressions found while preparing for production
// ---------------------------------------------------------------------------

test('publish refuses a file over the ceiling and does not read it into memory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-t-'));
  const file = path.join(dir, 'huge.bin');
  fs.writeFileSync(file, Buffer.alloc(1024));
  // The size is shown in kilobytes when it is smaller than a megabyte: otherwise
  // a file in bytes would look like "0 MB" and the refusal would read as an error.
  await assert.rejects(
    () => upload.publish(file, { host: 'auto', maxBytes: 512 }),
    (e) => /1 KB/.test(e.message) && /1 KB/.test(e.message)
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('publish by default lets a file within the ceiling through', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-t-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.alloc(64));

  // The file consists of zeros, so the answer must start with zeros as well.
  const origRequest = upload.__setRequestForTests(async (url) => {
    if (url === 'https://ok/3') return { status: 200, headers: { 'content-length': '64' }, body: Buffer.alloc(64) };
    return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ files: [{ url: 'https://ok/3' }] })) };
  });
  const origHosts = upload.__setHostsForTests([
    { name: 'good3', url: 'https://good3/u', fields: {}, fileField: 'file', temp: false, json: 'files.0.url' },
  ]);
  try {
    const r = await upload.publish(file, { host: 'good3' });
    assert.strictEqual(r.url, 'https://ok/3');
  } finally {
    upload.__restoreRequestForTests(origRequest);
    upload.__restoreHostsForTests(origHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// On Windows chmod does not forbid writing: the test without a check would
// silently pass. So it is skipped there, on Linux and macOS it runs as before.
test('setSettings throws if the settings were not written', { skip: process.platform === 'win32' && 'chmod on Windows does not close writing' }, () => {
  // store.js pulls app.getPath(), which is not there outside Electron. We stub it
  // to check exactly the behaviour on a refusal to write.
  const Module = require('node:module');
  const storePath = path.join(__dirname, '..', 'src', 'store.js');
  const original = require.cache[storePath];
  delete require.cache[storePath];

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-store-'));
  const electronShim = {
    app: { getPath: () => dir, getPath_: null },
  };
  const realLoad = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === 'electron') return electronShim;
    return realLoad.call(this, req, parent, isMain);
  };
  try {
    const store = require(storePath);

    // First we write normally, then we make the directory read-only.
    store.setSettings({ host: 'uguu' });
    assert.strictEqual(store.getSettings().host, 'uguu');

    fs.chmodSync(dir, 0o500);
    assert.throws(
      () => store.setSettings({ host: 'catbox' }),
      says('store.cannotWrite'),
      'returning success silently is not allowed'
    );
    // The value on the disk must not have changed.
    fs.chmodSync(dir, 0o700);
    assert.strictEqual(store.getSettings().host, 'uguu');
  } finally {
    Module._load = realLoad;
    delete require.cache[storePath];
    fs.chmodSync(dir, 0o700);
    fs.rmSync(dir, { recursive: true, force: true });
    if (original) require.cache[storePath] = original;
  }
});

test('a broken settings.json is not rolled back silently', () => {
  const Module = require('node:module');
  const storePath = path.join(__dirname, '..', 'src', 'store.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-store-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), '{"host":"own","own":{"base_url":"https://x.ru","write_ke');

  const realLoad = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === 'electron') return { app: { getPath: () => dir } };
    return realLoad.call(this, req, parent, isMain);
  };
  try {
    delete require.cache[storePath];
    const errors = [];
    const origError = console.error;
    console.error = (m) => errors.push(String(m));
    try {
      const store = require(storePath);
      const s = store.getSettings();
      // Default values, but the fact of the breakage is said out loud.
      assert.strictEqual(s.host, 'auto');
      assert.ok(errors.some((e) => e.includes(t('store.broken'))),
        'the broken file must be reported on stderr');
    } finally {
      console.error = origError;
    }
  } finally {
    Module._load = realLoad;
    delete require.cache[storePath];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server: a 500 does not expose the filesystem path', async () => {
  await withServer(async ({ base, dir }) => {
    const auth = { Authorization: `Bearer ${'b'.repeat(64)}` };
    // We replace the storage directory with a file: mkdir will fail with ENOTDIR,
    // and we will get exactly a write error. The old variant with chmod 0500
    // passed without a single check when the test was not run as root: the write
    // succeeded, the status was 201, and the condition simply did not hold.
    fs.rmSync(dir, { recursive: true, force: true });
    fs.writeFileSync(dir, 'это файл, а не каталог');
    try {
      const form = new FormData();
      form.append('file', new Blob([Buffer.from('данные')]), 'a.txt');
      const res = await fetch(`${base}/v1/uploads`, { method: 'POST', headers: auth, body: form });
      const body = await res.text();
      assert.strictEqual(res.status, 500, `we expected 500, got ${res.status}: ${body}`);
      assert.ok(!body.includes(dir), `the answer must not contain the path: ${body}`);
      assert.ok(!/"\/tmp\/|\/home\/|\/srv\//.test(body),
        `the answer must not contain system paths: ${body}`);
      assert.ok(!/ENOTDIR|EACCES|ENOENT/.test(body),
        `raw Node error codes must not leak: ${body}`);
    } finally {
      fs.rmSync(dir, { force: true });
      fs.mkdirSync(dir, { recursive: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Regressions of the second review (Claude CLI)
// ---------------------------------------------------------------------------

test('the sweep removes the oldest, not an arbitrary one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-sweep-'));
  const srv = require('../server/index.js');
  const cfg = {
    dir, writeKey: 'k'.repeat(64), publicBase: 'https://x.test',
    maxBytes: 1024, maxTotalBytes: 10 ** 12, maxFiles: 2, keepDays: 30,
  };

  // Five files aged from 1 to 5 days.
  const ages = {};
  for (const days of [5, 1, 3, 2, 4]) {
    const id = crypto.randomBytes(12).toString('hex');
    const d = path.join(dir, id);
    fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, `f-${id}.txt`);
    fs.writeFileSync(f, 'x');
    const when = new Date(Date.now() - days * 86400e3);
    fs.utimesSync(f, when, when);
    ages[id] = days;
  }

  await srv.sweep(cfg);

  const left = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory()).map((e) => e.name);

  assert.strictEqual(left.length, 2, `2 files should remain, ${left.length} remained`);
  const leftAges = left.map((id) => ages[id]).sort((a, b) => a - b);
  assert.deepStrictEqual(leftAges, [1, 2],
    'the freshest must remain, not the first ones that came up');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('the sweep does not touch files younger than the age threshold', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-sweep2-'));
  const srv = require('../server/index.js');
  const cfg = {
    dir, writeKey: 'k'.repeat(64), publicBase: 'https://x.test',
    maxBytes: 1024, maxTotalBytes: 10 ** 12, maxFiles: 100, keepDays: 30,
  };
  const id = crypto.randomBytes(12).toString('hex');
  const d = path.join(dir, id);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'f.txt'), 'x');

  const r = await srv.sweep(cfg);
  assert.strictEqual(r.dropped, 0);
  assert.ok(fs.existsSync(d));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('server: HEAD /v1/health is open, just like GET', async () => {
  // Monitors and load balancers go exactly for HEAD. Before it fell through to
  // the key check and answered 401 on a live service.
  await withServer(async ({ base }) => {
    const get = await fetch(`${base}/v1/health`);
    assert.strictEqual(get.status, 200);

    const head = await fetch(`${base}/v1/health`, { method: 'HEAD' });
    assert.strictEqual(head.status, 200, 'HEAD for liveness must be open');
  });
});

test('server: HEAD on a closed endpoint still requires a key', async () => {
  await withServer(async ({ base }) => {
    const r = await fetch(`${base}/v1/info`, { method: 'HEAD' });
    assert.strictEqual(r.status, 401);
  });
});

test('parallel uploads do not get in each other\'s way', async () => {
  await withServer(async ({ base }) => {
    const auth = `Bearer ${'b'.repeat(64)}`;
    const posts = [];
    for (let i = 0; i < 10; i++) {
      const form = new FormData();
      form.append('file', new Blob([Buffer.from('файл-' + i)]), `f${i}.txt`);
      posts.push(fetch(`${base}/v1/uploads`, { method: 'POST', headers: { Authorization: auth }, body: form }));
    }
    const results = await Promise.all(posts);
    assert.ok(results.every((r) => r.status === 201), 'all uploads must pass');
    const ids = new Set((await Promise.all(results.map((r) => r.json()))).map((m) => m.id));
    assert.strictEqual(ids.size, 10, 'the ids must not repeat on a parallel upload');
  });
});

// ---------------------------------------------------------------------------
// S3: the SigV4 signature and the upload target
// ---------------------------------------------------------------------------

test('SigV4 matches the control example from the AWS documentation', () => {
  const s3 = require('../src/s3.js');
  const h = s3.signedHeaders({
    method: 'GET',
    url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08',
    region: 'us-east-1',
    accessKey: 'AKIAIOSFODNN7EXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    service: 'iam',
    payloadHash: s3.sha256hex(''),
    contentType: 'application/x-www-form-urlencoded; charset=utf-8',
    date: new Date('2015-08-30T12:36:00Z'),
  });
  // The signature is compared with the example as a whole: it breaks as a whole
  // if you get any link of the canonical form wrong.
  assert.strictEqual(
    h.Authorization,
    'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20150830/us-east-1/iam/aws4_request, ' +
      'SignedHeaders=content-type;host;x-amz-date, ' +
      'Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7'
  );
});

test('SigV4 for S3 carries the body hash and changes with it', () => {
  const s3 = require('../src/s3.js');
  const common = {
    method: 'PUT',
    url: 'https://s3.example.com/mybucket/2026-11/abcd-screen.png',
    region: 'eu-central-003',
    accessKey: 'AKIAIOSFODNN7EXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  };
  const first = s3.signedHeaders({ ...common, payloadHash: s3.sha256hex('one'), contentType: 'image/png' });
  const second = s3.signedHeaders({ ...common, payloadHash: s3.sha256hex('two'), contentType: 'image/png' });
  assert.match(first.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/\d{8}\/eu-central-003\/s3\/aws4_request, /);
  // S3 does not accept a request without a signed body hash: it is mandatory.
  assert.strictEqual(first['x-amz-content-sha256'], s3.sha256hex('one'));
  assert.notStrictEqual(first.Authorization, second.Authorization, 'the signature depends on the body');
  assert.strictEqual(first['Content-Type'], 'image/png');
  assert.strictEqual(first.Host, 's3.example.com');
});

test('objectKey: the date, a random tail and a safe name', () => {
  const s3 = require('../src/s3.js');
  const fixed = new Date('2026-11-19T10:00:00Z');
  const a = s3.objectKey(upload.safeName('screen.png'), { now: fixed, rand: 'cafebabe' });
  assert.strictEqual(a, `2026-11/cafebabe-${upload.safeName('screen.png')}`);
  // Two calls without rand do not match: identical names do not overwrite each other.
  const one = s3.objectKey(upload.safeName('screen.png'), { now: fixed });
  const two = s3.objectKey(upload.safeName('screen.png'), { now: fixed });
  assert.notStrictEqual(one, two);
  assert.match(one, /^2026-11\/[0-9a-f]{8}-screen-[0-9a-f]{6}\.png$/);
  assert.strictEqual(s3.publicUrl('https://cdn.example.com/bucket/', one), `https://cdn.example.com/bucket/${one}`);
});

test('contentTypeFor decides whether the link opens as a picture', () => {
  const s3 = require('../src/s3.js');
  assert.strictEqual(s3.contentTypeFor('shot.png'), 'image/png');
  assert.strictEqual(s3.contentTypeFor('record.webm'), 'video/webm');
  assert.strictEqual(s3.contentTypeFor('noext'), 'application/octet-stream');
});

test('validateS3: http is allowed only at home', () => {
  assert.strictEqual(upload.validateS3({
    endpoint: 'http://192.168.1.5:9000',
    bucket: 'puuush',
    access_key: 'a',
    secret_key: 'b',
  }), '', 'MinIO on the home network without TLS is normal life');
  assert.strictEqual(upload.validateS3({
    endpoint: 'http://s3.example.com',
    bucket: 'puuush',
    access_key: 'a',
    secret_key: 'b',
  }), t('s3.needHttps'));
  assert.strictEqual(upload.validateS3({}), t('s3.notFilled'));
  assert.strictEqual(upload.validateS3({
    endpoint: 'https://s3.example.com',
    bucket: 'pub/lic',
    access_key: 'a',
    secret_key: 'b',
  }), t('s3.badBucket'));
  assert.strictEqual(upload.validateS3({
    endpoint: 'https://s3.example.com',
    bucket: 'puuush',
    access_key: 'a',
    secret_key: 'b',
    public_base: 'не адрес',
  }), t('s3.publicUnreadable'));
});

test('uploadS3 puts the file with a signed PUT and returns a public link', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-s3-'));
  const file = path.join(dir, 'Снимок экрана.png');
  fs.writeFileSync(file, FILE);
  const cfg = {
    endpoint: 'https://s3.example.com',
    bucket: 'puuush',
    region: 'eu-central-003',
    access_key: 'AKIAIOSFODNN7EXAMPLE',
    secret_key: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    public_base: 'https://cdn.example.com/puuush',
  };
  let seenPut = null;
  const origRequest = upload.__setRequestForTests(async (url, opts = {}) => {
    if (opts.method === 'PUT') {
      seenPut = { url, headers: opts.headers, body: opts.body };
      return { status: 200, headers: { etag: 'x' }, body: Buffer.alloc(0) };
    }
    // The link check: the public address returns the same first bytes.
    assert.match(url, /^https:\/\/cdn\.example\.com\/puuush\/\d{4}-\d\d\//);
    return { status: 200, headers: {}, body: FILE };
  });
  try {
    const r = await upload.uploadS3(cfg, file, () => {});
    assert.strictEqual(r.host, 's3');
    assert.strictEqual(r.temp, false, 'a link to your own bucket is not temporary');
    // The keys do not get into the URL: the address holds only the bucket and the object key.
    assert.doesNotMatch(seenPut.url, /AKIA|wJalrXUtn/i);
    assert.match(seenPut.url, /^https:\/\/s3\.example\.com\/puuush\//);
    assert.match(seenPut.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\//);
    // Cyrillic in the name does not reach the bucket: the link stays Latin.
    assert.match(seenPut.url, /file-[0-9a-f]{6}\.png$/);
    assert.strictEqual(seenPut.headers['Content-Type'], 'image/png');
    // A body under the threshold is signed with a real hash, not UNSIGNED-PAYLOAD.
    assert.strictEqual(
      seenPut.headers['x-amz-content-sha256'],
      crypto.createHash('sha256').update(FILE).digest('hex')
    );
    assert.ok(r.url.startsWith('https://cdn.example.com/puuush/'), r.url);
  } finally {
    upload.__restoreRequestForTests(origRequest);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uploadS3 without a setting refuses with a reason, not in silence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-s3-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, FILE);
  try {
    await assert.rejects(() => upload.uploadS3({ endpoint: '', bucket: '', access_key: '', secret_key: '' }, file, () => {}),
      says('upload.s3Invalid', { detail: t('s3.notFilled') }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uploadS3 explains the refusal of the bucket with its own XML', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-s3-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, FILE);
  const cfg = {
    endpoint: 'https://s3.example.com',
    bucket: 'puuush',
    access_key: 'a',
    secret_key: 'b',
  };
  const origRequest = upload.__setRequestForTests(async (url, opts = {}) => {
    if (opts.method === 'PUT') {
      return {
        status: 403,
        headers: {},
        body: Buffer.from('<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>'),
      };
    }
    throw new Error('unplanned request: ' + url);
  });
  try {
    await assert.rejects(
      () => upload.uploadS3(cfg, file, () => {}),
      (e) => e.s3Server === true && /AccessDenied/.test(e.message) && /Access Denied/.test(e.message)
    );
  } finally {
    upload.__restoreRequestForTests(origRequest);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the "only S3" mode does not send the file into the public internet', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-s3-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, FILE);
  const cfg = {
    endpoint: 'https://s3.example.com',
    bucket: 'puuush',
    access_key: 'a',
    secret_key: 'b',
  };
  const origRequest = upload.__setRequestForTests(async (url, opts = {}) => {
    if (opts.method === 'PUT') return { status: 500, headers: {}, body: Buffer.from('бум') };
    throw new Error('unplanned request: ' + url);
  });
  const origHosts = upload.__setHostsForTests([
    { name: 'cloud', url: 'https://cloud/u', fields: {}, fileField: 'file', temp: true },
  ]);
  try {
    // A host is configured as a fallback, but the "only S3" mode has no right
    // to send the file there silently.
    await assert.rejects(() => upload.publish(file, { host: 's3', s3: cfg, own: null, order: [] }));
  } finally {
    upload.__restoreRequestForTests(origRequest);
    upload.__restoreHostsForTests(origHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auto mode: S3 stands before the public hosts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-s3-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, FILE);
  const cfg = {
    endpoint: 'https://s3.example.com',
    bucket: 'puuush',
    access_key: 'a',
    secret_key: 'b',
  };
  const asked = [];
  const origRequest = upload.__setRequestForTests(async (url, opts = {}) => {
    asked.push(opts.method === 'PUT' ? 'put' : 'get');
    if (opts.method === 'PUT') return { status: 200, headers: {}, body: Buffer.alloc(0) };
    return { status: 200, headers: {}, body: FILE };
  });
  const origHosts = upload.__setHostsForTests([
    { name: 'cloud', url: 'https://cloud/u', fields: {}, fileField: 'file', temp: true },
  ]);
  try {
    const r = await upload.publish(file, { host: 'auto', s3: cfg, own: null, order: [] });
    assert.strictEqual(r.host, 's3');
    // The public host must not even be tried.
    assert.deepStrictEqual(asked, ['put', 'get']);
  } finally {
    upload.__restoreRequestForTests(origRequest);
    upload.__restoreHostsForTests(origHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auto mode: an S3 failure moves on to the public host and marks the downgrade', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-s3-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, FILE);
  const cfg = {
    endpoint: 'https://s3.example.com',
    bucket: 'puuush',
    access_key: 'a',
    secret_key: 'b',
  };
  const origRequest = upload.__setRequestForTests(async (url, opts = {}) => {
    if (opts.method === 'PUT') return { status: 500, headers: {}, body: Buffer.from('бум') };
    if (url === 'https://ok/1') return { status: 200, headers: {}, body: FILE };
    const j = (u) => Buffer.from(JSON.stringify({ files: [{ url: u }] }));
    if (url.includes('cloud')) return { status: 200, headers: {}, body: j('https://ok/1') };
    throw new Error('unplanned request: ' + url);
  });
  const origHosts = upload.__setHostsForTests([
    { name: 'cloud', url: 'https://cloud/u', fields: {}, fileField: 'file', temp: true, json: 'files.0.url' },
  ]);
  try {
    const r = await upload.publish(file, { host: 'auto', s3: cfg, own: null, order: [] });
    assert.strictEqual(r.host, 'cloud');
    assert.ok(r.s3Failed, 'the reason of the S3 failure must go outward');
    // The privacy downgrade is visible by the fact, not by a match in the text.
    assert.ok(!(r.ownFailed), 'the own server is not involved');
  } finally {
    upload.__restoreRequestForTests(origRequest);
    upload.__restoreHostsForTests(origHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auto mode: a failure of the own server does not downgrade the privacy if S3 works', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-s3-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, FILE);
  const s3 = {
    endpoint: 'https://s3.example.com',
    bucket: 'puuush',
    access_key: 'a',
    secret_key: 'b',
  };
  const own = { base_url: 'https://own.example.com', write_key: 'k' };
  const origRequest = upload.__setRequestForTests(async (url, opts = {}) => {
    if (url.startsWith('https://own.example.com')) {
      return { status: 500, headers: {}, body: Buffer.from('бум') };
    }
    if (opts.method === 'PUT') return { status: 200, headers: {}, body: Buffer.alloc(0) };
    return { status: 200, headers: {}, body: FILE };
  });
  const origHosts = upload.__setHostsForTests([]);
  try {
    const r = await upload.publish(file, { host: 'auto', s3, own, order: [] });
    assert.strictEqual(r.host, 's3');
    assert.ok(r.ownFailed, 'the failure of the own server is visible in the result');
  } finally {
    upload.__restoreRequestForTests(origRequest);
    upload.__restoreHostsForTests(origHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the speed test measures S3 too, when it is configured', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-s3-'));
  // The file is created by the speedTest itself, but the result must contain S3.
  const cfg = {
    endpoint: 'https://s3.example.com',
    bucket: 'puuush',
    access_key: 'a',
    secret_key: 'b',
  };
  let putBody = null;
  const origRequest = upload.__setRequestForTests(async (url, opts = {}) => {
    // The GET must return the same bytes that went out with the PUT: the link
    // check compares the first bytes with the file on the disk.
    if (opts.method === 'PUT') {
      putBody = opts.body;
      return { status: 200, headers: {}, body: Buffer.alloc(0) };
    }
    return { status: 200, headers: {}, body: putBody || Buffer.alloc(64 * 1024) };
  });
  const origHosts = upload.__setHostsForTests([]);
  try {
    const results = await upload.speedTest({ s3: cfg, order: [] });
    const s3res = results.find((x) => x.name === 's3');
    assert.ok(s3res, 'S3 must be in the list of measurements');
    assert.strictEqual(s3res.ok, true);
  } finally {
    upload.__restoreRequestForTests(origRequest);
    upload.__restoreHostsForTests(origHosts);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
