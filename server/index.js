'use strict';
/**
 * puuush server — receives files from the puuush client and hands out links to them.
 *
 * The serving is done by Caddy (file_server), this process only accepts uploads
 * and keeps the ledger. The split is not accidental: Caddy on this machine
 * serves files for every other project, and an extra Node in the hot path would
 * only slow it down.
 *
 * No dependencies: node:http only. The host already has Node 22, nothing needs
 * to be installed, and an update is a file copy plus a restart of the systemd unit.
 *
 * The key travels in the Authorization header, not in the URL. Otherwise it would
 * land in the Caddy access log in plain text on every upload.
 */

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

function loadConfig() {
  const path_ = process.env.PUUUSH_CONFIG ||
    '/srv/puuush-server/config.json';
  const raw = JSON.parse(fs.readFileSync(path_, 'utf8'));
  const cfg = {
    host: raw.host || '127.0.0.1',
    port: Number(raw.port || 8099),
    dir: raw.dir || '/srv/media',
    writeKey: String(raw.write_key || ''),
    publicBase: String(raw.public_base || '').replace(/\/+$/, ''),
    maxBytes: Number(raw.max_bytes || 64 * 1024 * 1024),
    // A recording of a meeting weighs hundreds of megabytes, and the overall
    // cap for pictures does not let it through. A separate cap for video: it is
    // larger, and the file is not held in memory anyway — it is written to disk
    // as it arrives.
    maxVideoBytes: Number(raw.max_video_bytes || 4 * 1024 * 1024 * 1024),
    // Two gigabytes is two recordings of a meeting. For a personal server that
    // keeps recordings for a month, the cap by volume must be noticeably larger.
    maxTotalBytes: Number(raw.max_total_bytes || 20 * 1024 * 1024 * 1024),
    keepDays: Number(raw.keep_days || 30),
    maxFiles: Number(raw.max_files || 5000),
    edgePrefix: String(raw.edge_prefix || EDGE_PREFIX),
  };
  if (!cfg.writeKey) throw new Error('no write_key in the config');
  if (!cfg.publicBase) throw new Error('no public_base in the config');
  return cfg;
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json', '.log': 'text/plain; charset=utf-8',
  '.zip': 'application/zip', '.gz': 'application/gzip',
};

const ACTIVE_EXT = new Set(['html', 'htm', 'xhtml', 'svg', 'js', 'mjs']);

/**
 * The file name for the link and for the disk.
 *
 * Latin only: a Russian name is percent-encoded, and part of the chats and
 * uploaders cut such a URL short. Characters outside the set are replaced with
 * a dash, the length is cut, and so that two different files with the same
 * Cyrillic name do not merge into one, a hash tail is appended.
 */
function safeName(raw, fallback = 'file.bin') {
  const ext = (path.extname(raw || '') || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
  let stem = path.basename(raw || '', path.extname(raw || ''))
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '');
  if (!stem) stem = fallback.replace(/\.[^.]*$/, '');
  stem = stem.slice(0, 48) || 'file';
  const tail = crypto.createHash('sha1').update(String(raw || stem)).digest('hex').slice(0, 6);
  let cleanExt = ext.replace(/^\./, '').slice(0, 8);
  // Caddy serves files from the same origin as the server domain: a .html or .svg
  // behind a link would become an executable page on that domain.
  if (ACTIVE_EXT.has(cleanExt)) cleanExt = 'txt';
  return cleanExt ? `${stem}-${tail}.${cleanExt}` : `${stem}-${tail}`;
}

function mimeFor(name) {
  return MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';
}

/** Comparing secrets without leaking time through the length or the contents. */
function secretEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  // We compare hashes of a fixed length: otherwise timingSafeEqual throws on a
  // different length, and the length itself becomes an observable signal.
  const ha = crypto.createHash('sha256').update(ba).digest();
  const hb = crypto.createHash('sha256').update(bb).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function json(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj, null, 2) + '\n');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

const started = Date.now();

function log(req, status, ms, extra = '') {
  // There are no secrets here by construction: the key comes as a header and is
  // not written down.
  process.stdout.write(
    `${new Date().toISOString()} ${req.method} ${req.url} ${status} ${ms}ms${extra ? ' ' + extra : ''}\n`
  );
}

// ---------------------------------------------------------------------------
// Parsing multipart/form-data
// ---------------------------------------------------------------------------

/**
 * Takes one file out of a multipart parsed from the buffer as a whole.
 *
 * A streaming parser is not needed: screenshots are small, and the body limit
 * is held in memory anyway. But a boundary must not be lost at a chunk edge.
 */
/**
 * The next boundary starting at the position from.
 *
 * The delimiter is looked for only where it sits at the start of a line.
 * Otherwise a file that happens to contain a line like "--boundary" would be
 * cut at that match: a naive indexOf finds the substring in the data and
 * declares the end of the part. Such a match is entirely possible in a binary
 * file.
 */
function findBoundary(buf, delim, from) {
  const atLineStart = (pos) => pos === 0 || (buf[pos - 2] === 0x0d && buf[pos - 1] === 0x0a);
  for (let pos = buf.indexOf(delim, from); pos !== -1; pos = buf.indexOf(delim, pos + 1)) {
    if (!atLineStart(pos)) continue;
    // We check the end of the delimiter too, not only the start of the line. A
    // line like "--boundary-extra" inside a file is not a boundary: earlier it
    // was counted as one, and the file was silently cut at it.
    const after = buf[pos + delim.length];
    // ordinary boundary: "--boundary" + a newline or the end of the buffer
    if (after === 0x0d || after === 0x0a || pos + delim.length >= buf.length) return pos;
    if (after === 0x2d && buf[pos + delim.length + 1] === 0x2d) {
      // closing boundary: "--boundary--", that is exactly two dashes after the
      // name, and then a newline or the end of the buffer
      const end2 = buf[pos + delim.length + 2];
      if (end2 === 0x0d || end2 === 0x0a || pos + delim.length + 2 >= buf.length) return pos;
    }
  }
  return -1;
}

function parseMultipart(buf, boundary) {
  const delim = Buffer.from(`--${boundary}`);
  const parts = [];

  let pos = findBoundary(buf, delim, 0);
  if (pos === -1) return parts;
  pos += delim.length;

  for (;;) {
    // "--" right after the boundary means the end of the whole body.
    if (buf[pos] === 0x2d && buf[pos + 1] === 0x2d) break;
    if (buf[pos] === 0x0d) pos += 2;

    const headerEnd = buf.indexOf('\r\n\r\n', pos, 'utf8');
    if (headerEnd === -1) break;
    const header = buf.slice(pos, headerEnd).toString('utf8');
    const bodyStart = headerEnd + 4;

    const next = findBoundary(buf, delim, bodyStart);
    let bodyEnd = next === -1 ? buf.length : next;
    // The two \r\n bytes of a found boundary belong to the delimiter, not the file.
    if (bodyEnd >= 2 && buf[bodyEnd - 2] === 0x0d && buf[bodyEnd - 1] === 0x0a) bodyEnd -= 2;

    const nameMatch = /name="([^"]*)"/i.exec(header);
    const fileMatch = /filename="([^"]*)"/i.exec(header);
    parts.push({
      name: nameMatch ? nameMatch[1] : '',
      filename: fileMatch ? fileMatch[1] : null,
      data: buf.slice(bodyStart, bodyEnd),
    });

    if (next === -1) break;
    pos = next + delim.length;
    if (pos >= buf.length) break;
  }
  return parts;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/**
 * /srv/media/<24 chars>/<file>. Next to it lies meta.json — for the ledger.
 *
 * No sharding into subdirectories on purpose: Caddy serves the file with
 * `handle_path /f/*` without a single regular expression, and the limit of
 * 5000 files is chewed up by ext4 without trouble. Sharding would have cost
 * regex rules in the shared Caddy config — the very one that serves six other
 * projects.
 */
function idDir(root, id) {
  return path.join(root, id);
}

function newId() {
  return crypto.randomBytes(12).toString('hex'); // 96 bits of entropy
}

async function writeUpload(cfg, rawName, data, extra = {}) {
  const id = newId();
  const name = safeName(rawName);
  const dir = idDir(cfg.dir, id);
  await fsp.mkdir(dir, { recursive: true });

  const meta = {
    id,
    name,
    size: data.length,
    mime: extra.mime || mimeFor(name),
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
    created: new Date().toISOString(),
    url: `${cfg.publicBase}/f/${id}/${encodeURIComponent(name)}`,
    // A link to your own server is not eternal: the sweeper cuts by age and
    // by quota. Earlier the client signed it as a permanent one, and people
    // counted on keeping something that was going to disappear in a month.
    expires_at: new Date(Date.now() + cfg.keepDays * 86400e3).toISOString(),
    ...extra,
  };
  // .txt is always text/plain: a text/html declared by the client must not
  // survive.
  if (path.extname(name) === '.txt') meta.mime = mimeFor(name);

  // The temporary file lives in the target directory, not in a shared tmp:
  // rename is atomic only inside one device, and trying to move a file from a
  // separate tmp directory made the systemd service get EXDEV even with the
  // same dev in df. There is no separate directory for temporary files now.
  const final = path.join(dir, name);
  const tmp = path.join(dir, `.${name}.part`);
  try {
    const fh = await fsp.open(tmp, 'w');
    try {
      await fh.writeFile(data);
      await fh.sync(); // do not hand out the file before it is on the disk
    } finally {
      await fh.close();
    }
    await fsp.rename(tmp, final);

    // The metadata is written inside the same operation. Earlier the write
    // came after the cleanup block: if the disk ran out on meta.json, the
    // server answered 500, the client went to another host, and the file was
    // already lying in the public directory without metadata, with nothing to
    // delete it through the API.
    const metaTmp = path.join(dir, '.meta.json.part');
    await fsp.writeFile(metaTmp, JSON.stringify(meta, null, 2));
    await fsp.rename(metaTmp, path.join(dir, 'meta.json'));
  } catch (e) {
    // We leave no scrap behind: the disk ran out or the rights ran out.
    // Otherwise the rubbish piles up until the next sweep and eats the very
    // space that was not enough.
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    const err = new Error('could not save the file on the server');
    err.cause = e;
    throw err;
  }
  return meta;
}

async function readMeta(cfg, id) {
  if (!/^[0-9a-f]{24}$/.test(id)) return null;
  const dir = idDir(cfg.dir, id);
  try {
    return JSON.parse(await fsp.readFile(path.join(dir, 'meta.json'), 'utf8'));
  } catch (e) {
    return null;
  }
}

async function removeUpload(cfg, id) {
  const meta = await readMeta(cfg, id);
  if (!meta) return false;
  await fsp.rm(idDir(cfg.dir, id), { recursive: true, force: true });
  return true;
}

/**
 * Listing of the uploaded files: everything that lies in the root in
 * subdirectories. Flat files left over from the old scheme are ignored — they
 * are not ours, and the sweep must not touch them.
 */
async function listUploads(cfg) {
  const out = [];
  for (const e of await fsp.readdir(cfg.dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    if (!/^[0-9a-f]{24}$/.test(e.name)) continue;
    const d = path.join(cfg.dir, e.name);
    for (const f of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (!f.isFile() || f.name === 'meta.json') continue;
      const st = await fsp.stat(path.join(d, f.name)).catch(() => null);
      if (st) out.push({ dir: d, path: path.join(d, f.name), size: st.size, mtime: st.mtimeMs });
    }
  }
  return out;
}

/**
 * The sweep: first what is older than keepDays, then the excess by size and by
 * number of files. Sorted by time, deleted from the end — the fresh survives
 * the old when there is not enough room.
 */
async function sweep(cfg) {
  const files = await listUploads(cfg);
  // The sorting is mandatory. listUploads returns the files in readdir order,
  // that is, as they came out, and without it the sweep on a quota overflow
  // took out arbitrary files, including one just uploaded. A link that had
  // been put in the buffer stopped working after that.
  files.sort((a, b) => a.mtime - b.mtime);
  let bytes = files.reduce((a, f) => a + f.size, 0);

  const cutoff = Date.now() - cfg.keepDays * 86400e3;
  const deadDirs = new Set();
  let dropped = 0;

  for (const f of files) {
    if (f.mtime < cutoff) {
      deadDirs.add(f.dir);
      bytes -= f.size;
      dropped++;
    }
  }
  // Those marked deadDirs above have already been subtracted from files.length.
  // Without this, with 100 files of which 90 are expired and maxFiles = 50,
  // the overflow was counted as 50, and the sweeper took out all the
  // remaining fresh files, although the quota had long since been freed.
  let over = Math.max(0, (files.length - deadDirs.size) - cfg.maxFiles);
  let overBytes = Math.max(0, bytes - cfg.maxTotalBytes);
  for (const f of files) {
    if (over <= 0 && overBytes <= 0) break;
    if (deadDirs.has(f.dir)) continue;
    deadDirs.add(f.dir);
    over--;
    overBytes -= f.size;
    dropped++;
  }
  for (const d of deadDirs) {
    await fsp.rm(d, { recursive: true, force: true }).catch(() => {});
  }
  return { files: files.length, bytes, dropped };
}

async function usage(cfg) {
  const files = await listUploads(cfg);
  return { count: files.length, bytes: files.reduce((a, f) => a + f.size, 0) };
}

// ---------------------------------------------------------------------------
// Request body with a limit
// ---------------------------------------------------------------------------

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let over = false;
    let done = false;
    const finish = (fn, arg) => { if (!done) { done = true; fn(arg); } };
    const tooLarge = () => Object.assign(new Error('file is over the limit'), { code: 413, tooLarge: true });
    req.on('data', (c) => {
      total += c.length;
      // The extra body is read out without buffering: the 413 answer goes
      // only after the end of the request. Otherwise the server would close
      // the socket with an unread body, and the client got a reset instead of
      // an answer (macOS, Windows). The cap is four times the limit: past
      // that we tear the connection down, that is already abuse.
      if (total > limit * 4) {
        finish(reject, tooLarge());
        req.destroy();
        return;
      }
      if (total > limit) { over = true; return; }
      chunks.push(c);
    });
    req.on('end', () => (over ? finish(reject, tooLarge()) : finish(resolve, Buffer.concat(chunks))));
    req.on('error', (e) => finish(reject, e));
  });
}

/**
 * Streaming multipart parser: the file is written to the disk, not held in
 * memory.
 *
 * A recording of a meeting weighs hundreds of megabytes. The old parser read
 * the whole body into memory, and two copies of the file (the buffer and the
 * file on the disk) on the server would mean extra memory for every upload.
 * Here the body is read in chunks, and only the contents of the file part go
 * to the disk.
 *
 * The boundary parsing is done the same way as in parseMultipart: a boundary
 * counts as a boundary only at the start of a line, and a line "--boundary"
 * inside a file does not cut the file.
 */
function parseMultipartToDisk(req, boundary, destPath, limitFor, initialLimit = Infinity) {
  return new Promise((resolve, reject) => {
    const delim = Buffer.from(`--${boundary}`);
    const stream = fs.createWriteStream(destPath);
    // Parsing phases: head — we read the header of the next part, file — we
    // write its contents, skip — a part without a file (a plain form field).
    let phase = 'head';
    let pending = Buffer.alloc(0);
    let written = 0;
    let done = false;
    let filename = null;
    let fileSeen = false;
    // The cap becomes known when the part header is parsed: that is where the
    // file name is. Before that moment we write with the roomiest cap, and we
    // check for real right after.
    // While the file name is unknown, we take the roomiest cap and check for
    // real right after the part header is parsed.
    let limit = typeof limitFor === 'function' ? initialLimit : (limitFor || Infinity);

    const fail = (e) => {
      if (done) return;
      done = true;
      stream.destroy();
      try { fs.unlinkSync(destPath); } catch (e2) { /* the file might not have been */ }
      reject(e);
    };
    const tooLarge = () => Object.assign(
      new Error('file is over the limit'),
      { code: 413, tooLarge: true, limit }
    );

    // Writing to the file.
    //
    // stream.write returns false when the internal buffer is full: that is not
    // an error, but a "wait" signal. Earlier this value was treated as a
    // failure, and the parsing stopped: a big file (a recording of a meeting)
    // was written in chunks of 64 kilobytes, and the second or third chunk
    // already gave false, after which the boundary was no longer searched
    // for and the request hung forever.
    //
    // Now on an overflow the request is simply paused, and the data keeps
    // coming after the room is freed.
    const write = (buf) => {
      if (!buf.length) return true;
      written += buf.length;
      if (written > limit) {
        fail(tooLarge());
        return false;
      }
      if (!stream.write(buf)) {
        req.pause();
        stream.once('drain', () => {
          if (!done) req.resume();
        });
      }
      return true;
    };

    const finishOk = () => {
      if (done) return;
      done = true;
      // The file is closed before the answer: while it is not finished, a
      // reader by the link would get a truncated file.
      stream.end(() => resolve({ filename, size: written, seen: fileSeen }));
    };

    // Looks for the boundary only at the start of a line: inside a file such
    // a line occurs quite possibly, and a naive search would cut the file at
    // it.
    const findBoundary = (buf, from) => {
      const atLineStart = (pos) => pos === 0 || (buf[pos - 2] === 0x0d && buf[pos - 1] === 0x0a);
      for (let pos = buf.indexOf(delim, from); pos !== -1; pos = buf.indexOf(delim, pos + 1)) {
        if (!atLineStart(pos)) continue;
        const after = buf[pos + delim.length];
        if (after === 0x0d || after === 0x0a || pos + delim.length >= buf.length) return pos;
        if (after === 0x2d && buf[pos + delim.length + 1] === 0x2d) {
          const end2 = buf[pos + delim.length + 2];
          if (end2 === 0x0d || end2 === 0x0a || pos + delim.length + 2 >= buf.length) return pos;
        }
      }
      return -1;
    };

    req.on('data', (chunk) => {
      if (done) return;
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      for (;;) {
        if (done) return;
        if (phase === 'head') {
          const headerEnd = pending.indexOf('\r\n\r\n');
          if (headerEnd === -1) {
            // The part header is not complete yet: we wait for the next chunk.
            // There is a cap on the header size, otherwise the client could
            // flood the memory with a single header.
            if (pending.length > 64 * 1024) return fail(tooLarge());
            return;
          }
          const header = pending.slice(0, headerEnd).toString('utf8');
          const fileMatch = /filename="([^"]*)"/i.exec(header);
          const isFile = !!fileMatch;
          if (isFile && !fileSeen) {
            filename = fileMatch[1];
            fileSeen = true;
            // The cap by the real name: a video is written longer and weighs
            // more than a screenshot.
            limit = typeof limitFor === 'function' ? limitFor(filename) : limit;
            phase = 'file';
          } else {
            phase = 'skip';
          }
          pending = pending.slice(headerEnd + 4);
          continue;
        }
        // The contents of the part: we look for the boundary, but keep the
        // tail, which may be the start of the boundary and has to go into the
        // next chunk.
        const at = findBoundary(pending, 0);
        if (at === -1) {
          // There is no boundary in this chunk: we leave the last
          // delim.length+4 bytes in the buffer, they may turn out to be its
          // start.
          const keep = Math.min(pending.length, delim.length + 4);
          const out = pending.slice(0, pending.length - keep);
          pending = pending.slice(pending.length - keep);
          if (phase === 'file' && !write(out)) return;
          return;
        }
        let bodyEnd = at;
        // The two \r\n bytes before the boundary belong to the delimiter, not
        // the file.
        if (bodyEnd >= 2 && pending[bodyEnd - 2] === 0x0d && pending[bodyEnd - 1] === 0x0a) bodyEnd -= 2;
        if (phase === 'file' && !write(pending.slice(0, bodyEnd))) return;
        pending = pending.slice(at + delim.length);
        // A closing boundary ("--boundary--") means the end of the body.
        if (pending.length >= 2 && pending[0] === 0x2d && pending[1] === 0x2d) {
          phase = 'done';
          break;
        }
        phase = 'head';
        continue;
      }
      if (phase === 'done') {
        // The body does not need to be read any further: the file is already
        // on the disk. But the connection has to be read out, otherwise the
        // client gets a reset instead of an answer.
        req.resume();
        finishOk();
      }
    });

    req.on('end', () => {
      // The body ended, but the boundary was not found: that means the last
      // bytes in the buffer belong to the file, and they have to be written.
      // Without that the file would stay truncated, and the promise would hang
      // forever.
      if (done) return;
      if (phase === 'file') {
        if (!write(pending)) return;
        pending = Buffer.alloc(0);
      }
      finishOk();
    });
    req.on('error', (e) => fail(e));
    req.on('aborted', () => fail(new Error('connection aborted')));
  });
}

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

/**
 * A sliding window per address. The key is 256 bits, brute-forcing it is
 * pointless even without a limit, but a stream of junk requests to the public
 * endpoint is wasted cores and bandwidth. The counters are cleaned by ttl,
 * otherwise the memory grows with the number of different addresses.
 */
function makeLimiter({ windowMs = 60_000, max = 30 } = {}) {
  const hits = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [ip, ts] of hits) {
      if (ts.every((t) => now - t > windowMs)) hits.delete(ip);
    }
  }, windowMs);
  sweep.unref();

  return function limit(ip) {
    const now = Date.now();
    let ts = hits.get(ip);
    if (!ts) { ts = []; hits.set(ip, ts); }
    ts = ts.filter((t) => now - t <= windowMs);
    ts.push(now);
    hits.set(ip, ts);
    return { count: ts.length, over: ts.length > max };
  };
}

function authOk(req, cfg) {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? secretEquals(m[1].trim(), cfg.writeKey) : false;
}

/**
 * The edge network: Caddy on this machine reaches the service from the
 * addresses of 172.40.0.0/24. The X-Real-IP header is trusted only from
 * there. The port is open in ufw only for that network, so the service cannot
 * be reached from outside. A different network layout is set in the config:
 * edge_prefix, for example "10.0.0.".
 */
const EDGE_PREFIX = '172.40.0.';

function clientIp(req, edgePrefix = EDGE_PREFIX) {
  // IPv4 behind a dual stack arrives as ::ffff:172.40.0.7.
  const remote = (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  // The header is set by the proxy. If the connection did not come from the
  // edge network, there is a direct client in front of us, and it is free to
  // write anything into any header: the limit would then be bypassed by a
  // simple rotation of the value. So we trust the header only next to a real
  // proxy.
  if (!remote.startsWith(edgePrefix)) return remote;

  // Exactly X-Real-IP, and not the first element of X-Forwarded-For. Caddy
  // appends its own address to the end of XFF, so the client one, the forged
  // one, stays first: reading it would mean trusting what the attacker sent.
  // The proxy_headers snippet overwrites X-Real-IP with the real address.
  const rip = req.headers['x-real-ip'];
  if (typeof rip === 'string' && rip.trim()) return rip.trim();
  return remote;
}

/**
 * The threshold above which a file is accepted as a stream.
 *
 * Below the threshold the parsing is simple and entirely in memory: a
 * screenshot takes pennies there. Above the threshold the file is written to
 * the disk as it arrives, and no two copies in memory appear: a recording of a
 * meeting weighs hundreds of megabytes, and keeping that much in a buffer on
 * the server would mean bringing the whole machine down.
 */
const STREAM_THRESHOLD = 8 * 1024 * 1024;

/**
 * The cap for a file by its extension.
 *
 * The file name lies in the header of the multipart part, and the header
 * comes before the body: the cap is known before the file started to be
 * written. A video gets a separate, larger cap, everything else — the
 * general one.
 */
function limitFor(cfg, filename) {
  const name = String(filename || '').toLowerCase();
  if (/\.(webm|mp4|mkv|mov|m4v|avi)$/.test(name)) return cfg.maxVideoBytes;
  return cfg.maxBytes;
}

/**
 * Accepting a file to disk as a stream.
 *
 * First the file is put into a temporary file next to the target one, and
 * then it is renamed: the rename is atomic, and a reader by the link never
 * sees a half-written file.
 */
async function writeUploadStreamed(cfg, req, filename, mime, boundary) {
  const id = newId();
  const dir = idDir(cfg.dir, id);
  await fsp.mkdir(dir, { recursive: true });
  // The name of the temporary file does not matter: the real name comes from
  // the parsing of the part, and the name on the disk is already computed
  // from it.
  const tmp = path.join(dir, '.upload.part');
  try {
    const { size, filename: parsedName } = await parseMultipartToDisk(
      req, boundary, tmp, (name) => limitFor(cfg, name), cfg.maxVideoBytes
    );
    if (!size) {
      await fsp.rm(dir, { recursive: true, force: true });
      return null;
    }
    const name = safeName(parsedName || filename || 'file.bin');
    const final = path.join(dir, name);
    // The rename before the hash: the hash is counted by the file name the
    // link will get, not by the temporary name.
    await fsp.rename(tmp, final);
    const meta = {
      id,
      name,
      size,
      mime: mime || mimeFor(name),
      sha256: await hashFile(final),
      created: new Date().toISOString(),
      url: `${cfg.publicBase}/f/${id}/${encodeURIComponent(name)}`,
      expires_at: new Date(Date.now() + cfg.keepDays * 86400e3).toISOString(),
    };
    const metaTmp = path.join(dir, '.meta.json.part');
    await fsp.writeFile(metaTmp, JSON.stringify(meta, null, 2));
    await fsp.rename(metaTmp, path.join(dir, 'meta.json'));
    return meta;
  } catch (e) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

/** The hash of the file on the disk: a big file does not fit in memory. */
async function hashFile(filePath) {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

async function handleUpload(req, res, cfg) {
  const ct = req.headers['content-type'] || '';
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);

  // A big multipart goes as a stream: the file is laid on the disk as it
  // arrives.
  if (/multipart\/form-data/i.test(ct) && m) {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > STREAM_THRESHOLD) {
      try {
        const meta = await writeUploadStreamed(cfg, req, null, null, (m[1] || m[2]).trim());
        if (!meta) return json(res, 400, { error: 'the file is empty' });
        return json(res, 201, meta);
      } catch (e) {
        // The streaming parser knows the real cap from the file name. The
        // general handler below would always name 64 MB, even when a
        // four-gigabyte recording ran into the wall.
        if (e.tooLarge) {
          const limit = Number(e.limit) || cfg.maxBytes;
          return json(res, 413, {
            error: `the file is over the limit of ${limit} bytes`,
            max_bytes: limit,
          });
        }
        throw e;
      }
    }
  }

  const body = await readBody(req, cfg.maxBytes + 64 * 1024);
  if (!body.length) return json(res, 400, { error: 'empty request body' });

  let data;
  let filename;
  let mime;

  if (/multipart\/form-data/i.test(ct) && m) {
    const parts = parseMultipart(body, (m[1] || m[2]).trim());
    const file = parts.find((p) => p.filename !== null || p.name === 'file') ||
                 parts.find((p) => p.filename !== null);
    if (!file) return json(res, 400, { error: 'there is no file in the request' });
    data = file.data;
    filename = file.filename;
  } else {
    // A raw body without multipart: curl --data-binary @file
    data = body;
    filename = req.headers['x-filename'] || 'file.bin';
    mime = ct.split(';')[0].trim();
  }

  if (!data.length) return json(res, 400, { error: 'the file is empty' });
  if (data.length > cfg.maxBytes) {
    return json(res, 413, { error: `the file is over the limit of ${cfg.maxBytes} bytes` });
  }

  const meta = await writeUpload(cfg, filename, data, { mime: mime || mimeFor(filename) });
  return json(res, 201, meta);
}

function createServer(cfg) {
  const limit = makeLimiter({ windowMs: 60_000, max: 30 });
  const server = http.createServer((req, res) => {
    // The wrapper is deliberate. Earlier the async handler stood directly, and
    // any exception inside it, including a URIError from a broken percent
    // encoding in the path, killed the whole process: the request
    // `GET /%E0%A4%A` brought down the server, behind which six more
    // projects stand. Nobody caught the rejected promise.
    handleRequest(req, res, cfg, limit).catch((e) => {
      process.stderr.write(`the handler fell over: ${e.stack || e}\n`);
      if (!res.headersSent) {
        json(res, 500, { error: 'internal server error, the details are in its log' });
      } else {
        res.end();
      }
    });
  });
  // Node by default tears the request down after five minutes. An hour-long
  // recording on a home channel takes longer, and the server would cut it in
  // the middle, although the client and the file cap are calculated for two
  // hours. The headers still have to arrive within a minute, so headersTimeout
  // is left alone.
  server.requestTimeout = 2 * 60 * 60 * 1000;
  return server;
}

async function handleRequest(req, res, cfg, limit) {
  const t0 = Date.now();
  res.on('finish', () => log(req, res.statusCode, Date.now() - t0));

  let path_;
  try {
    // decodeURIComponent throws a URIError on an incomplete sequence, for
    // example on "/%E0%A4%A". That is a bad request, not a server failure.
    path_ = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (e) {
    return json(res, 400, { error: 'unreadable request path' });
  }

  try {
    // The open path is only liveness, for monitoring.
    // HEAD is handled the same way as GET: monitoring and load balancers
    // send exactly HEAD, and earlier it fell into the key check and got a 401
    // on a live service.
    if ((req.method === 'GET' || req.method === 'HEAD') && path_ === '/v1/health') {
      const body = Buffer.from(JSON.stringify({
        ok: true, uptime: Math.floor((Date.now() - started) / 1000),
      }) + '\n');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
      });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }

    if (path_.startsWith('/v1/')) {
      const ip = clientIp(req, cfg.edgePrefix);

      // The limit is counted separately for each wrong key: a normal client
      // rarely makes a mistake, and the brute force of a key from one address
      // runs into a wall. Successful requests are not fined, otherwise a
      // series of screenshots within a minute would hit the limit.
      if (!authOk(req, cfg)) {
        const { count, over } = limit(ip);
        if (over) {
          return json(res, 429, {
            error: `too many attempts without a key (${count} per minute), wait`,
          });
        }
        res.setHeader('WWW-Authenticate', 'Bearer realm="puuush"');
        return json(res, 401, { error: 'a key is needed: Authorization: Bearer <write_key>' });
      }

      if (req.method === 'POST' && path_ === '/v1/uploads') {
        return await handleUpload(req, res, cfg);
      }
      // A check that "the server is alive and the key fits" without writing a
      // file. It is needed in the settings window: otherwise a wrong key is
      // noticed only by the screenshot having gone outside.
      if ((req.method === 'GET' || req.method === 'POST') && path_ === '/v1/ping') {
        const u = await usage(cfg);
        return json(res, 200, {
          ok: true,
          service: 'puuush-server',
          uptime: Math.floor((Date.now() - started) / 1000),
          files: u.count,
          bytes: u.bytes,
        });
      }

      if (req.method === 'GET' && path_ === '/v1/info') {
        const u = await usage(cfg);
        return json(res, 200, {
          service: 'puuush-server',
          dir: cfg.dir,
          files: u.count,
          bytes: u.bytes,
          max_bytes: cfg.maxBytes,
          max_total_bytes: cfg.maxTotalBytes,
          max_files: cfg.maxFiles,
          keep_days: cfg.keepDays,
        });
      }
      const del = /^\/v1\/uploads\/([0-9a-f]{24})$/.exec(path_);
      if (del && req.method === 'GET') {
        const meta = await readMeta(cfg, del[1]);
        return meta ? json(res, 200, meta) : json(res, 404, { error: 'not found' });
      }
      if (del && req.method === 'DELETE') {
        const ok = await removeUpload(cfg, del[1]);
        return ok ? json(res, 200, { deleted: del[1] })
                  : json(res, 404, { error: 'not found' });
      }
      return json(res, 404, { error: 'there is no such method' });
    }

    return json(res, 404, { error: 'the files are served by the web server, here only /v1/' });
  } catch (e) {
    if (e.tooLarge || e.code === 413) {
      // The body has already been read by this point (see readBody), so an
      // ordinary answer is enough.
      return json(res, 413, {
        error: `the file is over the limit of ${cfg.maxBytes} bytes`,
        max_bytes: cfg.maxBytes,
      });
    }
    // Outwards a neutral text: the raw message of Node carries the absolute
    // path of the file system into the client and hints at the layout of the
    // directories.
    process.stderr.write(`internal error: ${e.stack || e}\n`);
    return json(res, 500, { error: 'internal server error, the details are in its log' });
  }
}

// ---------------------------------------------------------------------------

async function main() {
  const cfg = loadConfig();
  await fsp.mkdir(cfg.dir, { recursive: true });

  const server = createServer(cfg);
  server.listen(cfg.port, cfg.host, () => {
    process.stdout.write(`puuush-server is listening on ${cfg.host}:${cfg.port}, the files are in ${cfg.dir}\n`);
  });

  const tick = async () => {
    try {
      const r = await sweep(cfg);
      if (r.dropped) process.stdout.write(`sweep: removed ${r.dropped}\n`);
    } catch (e) {
      process.stdout.write(`the sweep failed: ${e.message}\n`);
    }
  };
  tick();
  setInterval(tick, 15 * 60 * 1000).unref();
}

// When started as a service we come up and listen. On a require from the
// tests nothing starts, and the constructor and the reading of the config are
// handed out: otherwise the test would have to cut this file into pieces.
if (require.main === module) {
  main().catch((e) => {
    process.stderr.write(`did not start: ${e.stack || e}\n`);
    process.exit(1);
  });
} else {
  module.exports = {
    createServer, loadConfig, secretEquals, parseMultipart, safeName,
    // Outwards for the tests: the sweep and the listing of the files cannot
    // be checked otherwise.
    sweep, listUploads, writeUpload, readMeta, clientIp,
  };
}
