'use strict';
/**
 * Uploading files outward along a list of hosts.
 *
 * The order of HOSTS matters: the first one has permanent storage, the rest
 * are fallbacks. Every answer is checked with a real request to the link — a
 * host can accept the file and hand back a broken link, and then we move on
 * silently.
 *
 * The logic was ported from publish.py of the media-publish skill, where
 * these hosts were checked by sending a real file. Checked: 0x0.st turned
 * uploads off (a flood of bots), file.io answers with a redirect instead of a
 * link — they are not here.
 */

const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { isIP } = require('node:net');
const { t } = require('./i18n');
const s3 = require('./s3');

// The browser header is required: without it catbox refuses the request,
// which does not look like a browser one, and the link comes out broken.
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/140.0 Safari/537.36';

/**
 * The cloud hosts.
 *
 * The list was put together by checking with real uploads, not from
 * descriptions:
 * - catbox takes video up to 200 MB and stores it permanently;
 * - litterbox is its temporary half, up to 1 GB, keeps it for 72 hours;
 * - x0.at takes video and gives a direct link with Range;
 * - uguu keeps it for a few hours and gives a direct link;
 * - pomf2 is left as a fallback: it works now and then, and the link check
 *   after the upload shows which.
 *
 * Every host has its own file ceiling: the temporary ones usually have a
 * higher one than the permanent ones. A file over the ceiling is skipped,
 * not sent blindly.
 *
 * The order here is the default order, not a dogma. x0, uguu and pomf2 answer
 * faster and more reliably than catbox/litterbox in the current checks; from
 * another region the order may be different, so the settings have a speed
 * check: it measures an upload from this machine and puts the fast hosts
 * first.
 */
const MB = 1024 * 1024;

/**
 * A size for a human.
 *
 * Every size used to be rounded to megabytes, and a file of 4096 bytes was
 * shown as "0 MB" — in a refusal message that looked like a breakdown.
 */
function sizeText(bytes) {
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / MB;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

const HOSTS = [
  {
    name: 'x0',
    url: 'https://x0.at',
    fields: {},
    fileField: 'file',
    temp: true,
    max: 512 * MB,
  },
  {
    name: 'uguu',
    url: 'https://uguu.se/upload.php',
    fields: {},
    fileField: 'files[]',
    temp: true,
    json: 'files.0.url',
    max: 128 * MB,
  },
  {
    name: 'pomf2',
    url: 'https://pomf2.lain.la/upload.php',
    fields: {},
    fileField: 'files[]',
    temp: false,
    json: 'files.0.url',
    max: 100 * MB,
  },
  {
    name: 'catbox',
    url: 'https://catbox.moe/user/api.php',
    fields: { reqtype: 'fileupload' },
    fileField: 'fileToUpload',
    temp: false,
    max: 200 * MB,
  },
  {
    name: 'litterbox',
    url: 'https://litterbox.catbox.moe/resources/internals/api.php',
    fields: { reqtype: 'fileupload', time: '72h' },
    fileField: 'fileToUpload',
    temp: true,
    max: 1024 * MB,
  },
];

/**
 * The hosts in the needed order.
 *
 * `order` holds names measured on this machine. Unknown names are ignored:
 * the list must not break because of an old setting.
 */
function orderedHosts(order) {
  if (!Array.isArray(order) || !order.length) return HOSTS.slice();
  const known = new Set(HOSTS.map((h) => h.name));
  const first = [];
  for (const name of order) {
    if (!known.has(name)) continue;
    const host = HOSTS.find((h) => h.name === name);
    if (host && !first.includes(host)) first.push(host);
  }
  for (const host of HOSTS) if (!first.includes(host)) first.push(host);
  return first;
}

// The ceiling for one file. The upper number comes from the limits of the
// public hosts: there is nowhere to send a bigger file anyway, and the memory
// for it is spent right away.
const MAX_UPLOAD = 64 * 1024 * 1024;

// The ceiling for a screen recording. An hour-long meeting recording weighs
// hundreds of megabytes, and the public host ceilings do not apply here: our
// own machine takes as much as the server is configured for. The file still
// goes as a stream, not whole, so a high ceiling costs nothing.
const MAX_VIDEO_UPLOAD = 4 * 1024 * 1024 * 1024;
// The answer to a link check is read only up to this size: we need to know
// "was the file served", not to download it whole.
const MAX_REPLY = 2 * 1024 * 1024;

/**
 * Builds a multipart body whole in memory.
 *
 * It fits screenshots and everything small: memory costs nothing there, and
 * the body goes out in one piece.
 */
function multipart(fields, fileField, filePath, filename) {
  const { head, tail, length, contentType } = multipartParts(fields, fileField, filePath, filename);
  return { body: Buffer.concat([head, fs.readFileSync(filePath), tail]), contentType };
}

/**
 * Builds a multipart body in parts, without reading the file.
 *
 * A meeting recording weighs hundreds of megabytes, and reading it whole into
 * memory would mean two copies of the file (the body plus the link check) on
 * a machine that has little memory to spare. Here the body is made of three
 * pieces: the head, the file as a stream, and the tail.
 *
 * The length is known in advance — the size of the file on disk — so
 * Content-Length is set at once, and the server starts writing the file
 * without waiting for the end of the body.
 */
function multipartParts(fields, fileField, filePath, filename) {
  const boundary = '----puuush' + crypto.randomBytes(16).toString('hex');
  const chunks = [];
  const push = (s) => chunks.push(Buffer.from(s, 'utf8'));

  for (const [k, v] of Object.entries(fields || {})) {
    push(
      `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`
    );
  }
  push(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; ` +
    `filename="${safeName(filename)}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  const head = Buffer.concat(chunks);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const size = fs.statSync(filePath).size;
  return {
    head,
    tail,
    length: head.length + size + tail.length,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/** An HTTP(S) request with a body. Returns { status, headers, body }. Redirects are handled by hand. */
function request(url, { method = 'GET', headers = {}, body = null, timeout = 60000, redirects = 3, maxBytes = MAX_REPLY, stopAfter = 0 } = {}) {
  if (module.exports.__request) return module.exports.__request(url, { method, headers, body, timeout });
  return realRequest(url, { method, headers, body, timeout, redirects, maxBytes, stopAfter });
}

/**
 * Reads the response body, respecting the ceiling and the early stop.
 *
 * Separate from the request: both the buffered and the streaming request read
 * the answer the same way, and differ only in how the request body goes out.
 */
function collectResponse(res, { maxBytes, stopAfter }) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let done = false;
    const out = [];
    const finish = (fn, arg) => {
      if (done) return;
      done = true;
      fn(arg);
    };
    const code = res.statusCode || 0;

    res.on('data', (c) => {
      // A chunk may come whole above the ceiling: take only the part we
      // need. Nothing used to be taken, and a working link to a big file was
      // declared broken.
      const room = maxBytes - size;
      if (room > 0) {
        const part = c.length <= room ? c : c.subarray(0, room);
        out.push(part);
        // Count bytes, not chunks: out.length is the number of pieces, and
        // both ceilings below were compared with it before.
        size += part.length;
      }

      if (stopAfter && size >= stopAfter) {
        // The headers have arrived, the first bytes are enough. Sending the
        // rest is pointless: a server without Range pours out the whole
        // file, and only a piece is needed.
        finish(resolve, {
          status: code, headers: res.headers, body: Buffer.concat(out),
        });
        res.destroy();
        return;
      }
      if (size >= maxBytes) {
        // The ceiling is reached and stopping early is not enough: there is
        // no reason to keep downloading, we drop the connection.
        finish(reject, Object.assign(new Error(t('upload.tooLarge')), { tooBig: true }));
        res.destroy();
      }
    });
    res.on('end', () => finish(resolve, {
      status: code, headers: res.headers, body: Buffer.concat(out),
    }));
    res.on('error', (e) => finish(reject, e));
    // The server announced Content-Length and dropped the connection after
    // the headers. Without this handler the end event never comes and the
    // promise lives forever: the upload hangs, and the busy and uploading
    // flags never reset.
    res.on('aborted', () => finish(reject, new Error(t('upload.connDropped'))));
    res.on('close', () => {
      if (!done) finish(reject, new Error(t('upload.connClosed')));
    });
  });
}

/**
 * The next address after a redirect, or an error.
 *
 * A request with the key never follows a redirect: otherwise Bearer would
 * travel to a foreign host chosen by an attacker.
 */
function followRedirect(res, u, headers, left, send) {
  const code = res.statusCode || 0;
  if (code < 300 || code >= 400 || !res.headers.location || left <= 0) return false;
  if (headers.Authorization) {
    res.resume();
    throw new Error(t('upload.redirect'));
  }
  let next;
  try {
    next = new URL(res.headers.location, u).toString();
  } catch (e) {
    // This error used to be thrown from the response handler and took the
    // process down with it. A redirect to file:///etc/passname killed the
    // process outright.
    res.resume();
    throw new Error(t('upload.redirectUnreadable'));
  }
  if (!/^https?:$/i.test(new URL(next).protocol)) {
    res.resume();
    throw new Error(t('upload.redirectNotHttp'));
  }
  res.resume();
  send(next, left - 1);
  return true;
}

function realRequest(url, { method = 'GET', headers = {}, body = null, timeout = 60000, redirects = 3, maxBytes = MAX_REPLY, stopAfter = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const send = (target, left) => {
      let u;
      try {
        u = new URL(target);
      } catch (e) {
        return reject(new Error(t('upload.badUrl', { error: target })));
      }
      const lib = u.protocol === 'http:' ? http : https;
      const req = lib.request(
        u,
        { method, headers: { 'User-Agent': UA, ...headers } },
        (res) => {
          let gone = false;
          try {
            gone = followRedirect(res, u, headers, left, send);
          } catch (e) {
            return reject(e);
          }
          if (gone) return;
          const deadline = setTimeout(
            () => req.destroy(new Error(t('upload.timeout'))),
            Math.max(timeout, Math.min(timeout + Math.ceil((body ? body.length : 0) / 204800) * 1000, 600000))
          );
          deadline.unref?.();
          collectResponse(res, { maxBytes, stopAfter }).then(
            (r) => { clearTimeout(deadline); resolve(r); },
            (e) => { clearTimeout(deadline); reject(e); }
          );
        }
      );
      // setTimeout limits the idle time between packets, not the whole
      // operation: a server pouring data without pauses would hold us
      // forever. A separate deadline limits the total duration.
      // The limit grows with the body: a 60 MB file on a slow link takes
      // more than a minute, and a flat 60 s limit broke it on every host in
      // a row.
      const limit = Math.min(timeout + Math.ceil((body ? body.length : 0) / 204800) * 1000, 600000);
      const deadline = setTimeout(
        () => req.destroy(new Error(t('upload.timeout'))),
        Math.max(timeout, limit)
      );
      deadline.unref?.();
      req.setTimeout(timeout, () => req.destroy(new Error(t('upload.timeout'))));
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    };
    send(url, redirects);
  });
}

/**
 * The threshold above which a file goes as a stream, not whole in memory.
 *
 * A screenshot in memory costs nothing, and a meeting recording weighs
 * hundreds of megabytes: reading it whole means keeping another copy in RAM
 * (the body plus the link check). Above the threshold the body goes as a
 * stream, and only a piece is in memory.
 */
const STREAM_THRESHOLD = 8 * 1024 * 1024;

/**
 * The time limit for a stream is computed from the size: a gigabyte meeting
 * recording over a home link takes more than ten minutes, and a flat
 * ten-minute limit would break it in the middle. The calculation is roughly
 * 1.5 seconds per megabyte, but not less than ten minutes and not more than
 * two hours.
 */
function streamTimeoutFor(size) {
  return Math.min(2 * 60 * 60 * 1000, Math.max(10 * 60 * 1000, Math.ceil(size / MB) * 1500));
}

/**
 * A request whose body streams off the disk.
 *
 * The multipart body is made of three parts: head, file and tail. The length
 * is known in advance, so Content-Length is set at once and the server starts
 * writing the file without waiting for the end.
 */
function requestStream(url, { method = 'POST', headers = {}, filePath, head = null, tail = null, length = null, timeout = 600000, redirects = 0, maxBytes = MAX_REPLY } = {}) {
  if (module.exports.__requestStream) {
    return module.exports.__requestStream(url, { method, headers, filePath, head, tail, length, timeout });
  }
  return realRequestStream(url, { method, headers, filePath, head, tail, length, timeout, redirects, maxBytes });
}

function realRequestStream(url, { method = 'POST', headers = {}, filePath, head = null, tail = null, length = null, timeout = 600000, redirects = 0, maxBytes = MAX_REPLY } = {}) {
  return new Promise((resolve, reject) => {
    const send = (target, left) => {
      let u;
      try {
        u = new URL(target);
      } catch (e) {
        return reject(new Error(t('upload.badUrl', { error: target })));
      }
      const lib = u.protocol === 'http:' ? http : https;
      const req = lib.request(
        u,
        { method, headers: { 'User-Agent': UA, ...headers } },
        (res) => {
          const code = res.statusCode || 0;
          // The stream from disk has already gone out, and it cannot be
          // repeated to another address: part of the file is read. A
          // redirect here is an honest error, not a reason to send the file
          // twice.
          if (code >= 300 && code < 400) {
            res.resume();
            return reject(new Error(t('upload.redirectStream')));
          }
          const deadline = setTimeout(
            () => req.destroy(new Error(t('upload.timeout'))),
            timeout
          );
          deadline.unref?.();
          collectResponse(res, { maxBytes, stopAfter: 0 }).then(
            (r) => { clearTimeout(deadline); resolve(r); },
            (e) => { clearTimeout(deadline); reject(e); }
          );
        }
      );
      req.setTimeout(timeout, () => req.destroy(new Error(t('upload.timeout'))));
      req.on('error', reject);
      if (head && head.length) req.write(head);
      // The file is poured in chunks: only one piece is in memory at a time.
      const rs = fs.createReadStream(filePath);
      rs.on('error', (e) => req.destroy(e));
      rs.pipe(req, { end: false });
      rs.on('end', () => {
        if (tail && tail.length) req.write(tail);
        req.end();
      });
    };
    send(url, redirects);
  });
}

/**
 * The file ceiling by its extension.
 *
 * Video is a meeting recording, and it weighs hundreds of megabytes.
 * Everything else is screenshots and ordinary files, and for those the
 * ceiling of the public hosts still holds.
 */
function limitForFile(filePath) {
  if (/\.(webm|mp4|mkv|mov|m4v|avi)$/i.test(filePath)) return MAX_VIDEO_UPLOAD;
  return MAX_UPLOAD;
}

/**
 * Sends a file to the server: the multipart body is built in memory or goes
 * as a stream, depending on the size of the file.
 */
function postFile(url, { headers = {}, fields = {}, fileField = 'file', filePath, filename, timeout = 600000 }) {
  const size = fs.statSync(filePath).size;
  if (size <= STREAM_THRESHOLD) {
    const { body, contentType } = multipart(fields, fileField, filePath, filename);
    return request(url, {
      method: 'POST',
      headers: { 'Content-Type': contentType, 'Content-Length': body.length, ...headers },
      body,
      timeout,
    });
  }
  const { head, tail, length, contentType } = multipartParts(fields, fileField, filePath, filename);
  const streamTimeout = streamTimeoutFor(size);
  return requestStream(url, {
    method: 'POST',
    headers: { 'Content-Type': contentType, 'Content-Length': length, ...headers },
    filePath,
    head,
    tail,
    timeout: Math.max(timeout, streamTimeout),
  });
}

/** Pulls a value out of JSON by a path like "files.0.url". */
function pick(obj, pathStr) {
  let cur = obj;
  for (const key of pathStr.split('.')) {
    if (cur == null) return null;
    cur = cur[Array.isArray(cur) ? Number(key) : key];
  }
  return cur;
}

/**
 * A real loopback.
 *
 * The old check took the text of the host, and a domain like
 * 127.attacker.example passed it: the key went to a foreign server over http
 * whole. We look at the type of the address, not at the start of the string.
 */
function isLoopback(hostname) {
  const h = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost') return true; // the exact name, not my.localhost
  if (isIP(h) === 4) return h.split('.')[0] === '127';
  if (isIP(h) === 6) return h === '::1' || h === '::ffff:127.0.0.1';
  return false;
}

/**
 * Checks the address and the key before the network call.
 * Returns a string with the reason, or an empty string if everything is
 * fine. Used both by the upload and by the "Check server" button in the
 * settings window: a difference in the rules would mean a green checkmark
 * where the upload falls over.
 */
function validateOwn({ base_url: base, write_key: key } = {}) {
  if (!base || !key) return t('own.notFilled');
  let parsed;
  try {
    parsed = new URL(base);
  } catch (e) {
    return t('own.unreadable');
  }
  if (!/^https?:$/i.test(parsed.protocol)) return t('own.notHttp');
  // Over http the key would fly in plain text. A local address is the
  // exception, there is nowhere to hang TLS anyway. We check a real
  // loopback, not the start of the string: the domain 127.attacker.example
  // passed through "127.".
  if (!/^https:$/i.test(parsed.protocol) && !isLoopback(parsed.hostname)) {
    return t('own.needHttps');
  }
  // Node throws a raw "Invalid character in header content" if a single
  // character outside ASCII got into a header. We check in advance.
  if (/[^\x21-\x7e]/.test(key)) {
    return t('own.keyNotAscii');
  }
  return '';
}

/**
 * An error of our own server.
 *
 * Marked, so that the main process learns about the failure by the fact
 * itself, not by a match in the text: the text is translated, and the match
 * would stop working.
 */
function ownError(message) {
  const err = new Error(message);
  err.ownServer = true;
  return err;
}

/**
 * An upload to our own server through the API: the file goes to /v1/uploads
 * with the key in the header, so the key ends up neither in the access log of
 * Caddy nor in the link.
 */
async function uploadOwn(host, filePath, onStep = () => {}) {
  const { base_url: base, write_key: key } = host;
  if (!base || !key) {
    onStep(t('upload.ownNotConfigured'));
    return null;
  }
  const why = validateOwn({ base_url: base, write_key: key });
  if (why) throw ownError(t('upload.ownInvalid', { detail: why }));
  const endpoint = base.replace(/\/+$/, '') + '/v1/uploads';

  onStep(t('upload.ownUploading'));
  const res = await postFile(endpoint, {
    headers: { Authorization: 'Bearer ' + key },
    fields: {},
    fileField: 'file',
    filePath,
    filename: path.basename(filePath),
  });

  if (res.status !== 200 && res.status !== 201) {
    // The server answers with JSON: take its error, otherwise a piece of
    // HTML would go into the notification and make no sense.
    let detail = res.body.toString('utf8').slice(0, 120);
    try {
      const parsed = JSON.parse(res.body.toString('utf8'));
      if (parsed && parsed.error) detail = parsed.error;
    } catch (e) { /* not JSON — show it as is */ }
    if (res.status === 401) throw ownError(t('upload.ownRejectedKey'));
    throw ownError(t('upload.ownHttp', { status: res.status, detail }));
  }

  let meta;
  try {
    meta = JSON.parse(res.body.toString('utf8'));
  } catch (e) {
    // A proxy stub with HTML and a 200 code: a raw "Unexpected token '<'"
    // is not marked as an ownError and would not explain to the person what
    // happened.
    throw ownError(t('upload.ownNoUrl'));
  }
  if (!meta || typeof meta.url !== 'string') throw ownError(t('upload.ownNoUrl'));

  onStep(t('upload.ownChecking'));
  // Our own server gives the file by a direct link: comparing the first
  // bytes with ours is pointless, only the size matters there.
  if (!(await verify(meta.url, fs.statSync(filePath).size, filePath, { own: true }))) {
    throw ownError(t('upload.ownNoFile'));
  }
  // The lifetime comes from the server: the link of our own server is not
  // eternal.
  return { url: meta.url, host: 'own', temp: false, expiresAt: meta.expires_at || null };
}

/**
 * Is the address private: a loopback or a home network.
 *
 * The S3 secret does not go over the wire: the signature is computed on this
 * machine, and only it travels in the header. But a request caught over
 * plain http can be replayed, so a public address without TLS is an error,
 * while MinIO on a home network without TLS is ordinary life.
 */
function isPrivateHost(hostname) {
  if (isLoopback(hostname)) return true;
  const h = String(hostname).replace(/^\[|\]$/g, '');
  const v4 = isIP(h);
  if (v4 === 4) {
    const o = h.split('.').map(Number);
    return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
  }
  if (v4 === 6) {
    const low = h.toLowerCase();
    // fc/fd — unique local addresses, fe80 — link-local.
    return low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80');
  }
  return false;
}

/**
 * Checks the address and the S3 keys before the network call.
 *
 * The same function works in the upload and in the check from the settings
 * window: a difference in the rules would mean a green checkmark where the
 * upload falls over.
 */
function validateS3({
  endpoint,
  bucket,
  access_key: accessKey,
  secret_key: secretKey,
  public_base: publicBase,
  region,
} = {}) {
  if (!endpoint || !bucket || !accessKey || !secretKey) return t('s3.notFilled');
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch (e) {
    return t('s3.unreadable');
  }
  if (!/^https?:$/i.test(parsed.protocol)) return t('s3.notHttp');
  // The keys do not go over the wire, but an open address lets an
  // intercepted request be replayed: TLS is required everywhere except on
  // home networks.
  if (!/^https:$/i.test(parsed.protocol) && !isPrivateHost(parsed.hostname)) {
    return t('s3.needHttps');
  }
  // The bucket name is part of the address: a slash or a space would break
  // the URL as a whole.
  if (/\//.test(bucket) || /\s/.test(bucket)) return t('s3.badBucket');
  if (/[^\x21-\x7e]/.test(accessKey) || /[^\x21-\x7e]/.test(secretKey)) {
    return t('s3.keyNotAscii');
  }
  if (region && /[^\x21-\x7e]/.test(region)) return t('s3.keyNotAscii');
  if (publicBase) {
    try {
      if (!/^https?:$/i.test(new URL(publicBase).protocol)) return t('s3.notHttp');
    } catch (e) {
      return t('s3.publicUnreadable');
    }
  }
  return '';
}

/**
 * An S3 error.
 *
 * Marked, like an error of our own server: the main process tells a failure
 * of a private target from a failure of a public host by the fact itself,
 * not by the text.
 */
function s3Error(message) {
  const err = new Error(message);
  err.s3Server = true;
  return err;
}

/** The reason from an S3 error XML: the code and the message read better than a piece of markup. */
function s3ErrorDetail(res) {
  const text = res.body.toString('utf8').slice(0, 200);
  const code = /<Code>([^<]+)<\/Code>/.exec(text);
  const msg = /<Message>([^<]*)<\/Message>/.exec(text);
  if (code || msg) {
    return `${code ? code[1] : ''}${code && msg ? ': ' : ''}${msg ? msg[1] : ''}`;
  }
  return text;
}

/** Are the key S3 fields filled: without them the target is no candidate in any mode. */
function s3Configured(cfg) {
  return !!(cfg && cfg.endpoint && cfg.bucket && cfg.access_key && cfg.secret_key);
}

/**
 * An upload to S3/MinIO: a PUT of the object with a SigV4 signature.
 *
 * The link is built from the public address of the bucket, not from the API
 * address: a Caddy or a CDN usually stands in front of the bucket, and the
 * picture opens right in the browser, because the Content-Type is set from
 * the extension. The bucket must give the files away anonymously: a private
 * bucket will take the upload and will not open the link, and that shows in
 * the link check below.
 */
async function uploadS3(cfg, filePath, onStep = () => {}) {
  const why = validateS3(cfg);
  if (why) throw s3Error(t('upload.s3Invalid', { detail: why }));
  const region = cfg.region || 'us-east-1';
  const endpoint = String(cfg.endpoint).replace(/\/+$/, '');
  // The object key: a dated folder and a random tail over a safe name — two
  // shots with the same name do not overwrite each other.
  const key = s3.objectKey(safeName(path.basename(filePath)));
  const url = `${endpoint}/${cfg.bucket}/${key}`;
  // The default public address is the endpoint with the bucket: a local
  // MinIO serves the files from the same address it puts them on.
  const base = cfg.public_base || `${endpoint}/${cfg.bucket}`;
  const link = s3.publicUrl(base, key);
  const type = s3.contentTypeFor(filePath);
  const size = fs.statSync(filePath).size;

  const sign = (payloadHash) =>
    s3.signedHeaders({
      method: 'PUT',
      url,
      region,
      accessKey: cfg.access_key,
      secretKey: cfg.secret_key,
      payloadHash,
      contentType: type,
    });

  onStep(t('upload.s3Uploading'));
  let res;
  if (size <= STREAM_THRESHOLD) {
    const body = fs.readFileSync(filePath);
    res = await request(url, {
      method: 'PUT',
      // The body lies in memory whole, and its hash is computed right
      // there: the signature covers the content too.
      headers: {
        ...sign(crypto.createHash('sha256').update(body).digest('hex')),
        'Content-Length': body.length,
      },
      body,
      timeout: 600000,
    });
  } else {
    // The hash of a body that is not read whole cannot be computed: S3
    // allows signing the request as UNSIGNED-PAYLOAD, and a big file goes
    // as a stream off the disk, as it does to our own server.
    res = await requestStream(url, {
      method: 'PUT',
      headers: { ...sign('UNSIGNED-PAYLOAD'), 'Content-Length': size },
      filePath,
      timeout: streamTimeoutFor(size),
    });
  }
  if (res.status !== 200) {
    throw s3Error(t('upload.s3Http', { status: res.status, detail: s3ErrorDetail(res) }));
  }

  onStep(t('upload.s3Checking'));
  // Whether the bucket is public is known only to this check: an upload to
  // a private bucket goes through, and the link from it does not open.
  if (!(await verify(link, size, filePath))) {
    throw s3Error(t('upload.s3NoFile'));
  }
  return { url: link, host: 's3', temp: false, expiresAt: null };
}

/** An upload to one host. */
async function uploadTo(host, filePath) {
  const res = await postFile(host.url, {
    fields: host.fields,
    fileField: host.fileField,
    filePath,
    filename: path.basename(filePath),
  });
  if (res.status !== 200) {
    throw new Error(`HTTP ${res.status}: ${res.body.toString('utf8').slice(0, 80)}`);
  }
  const text = res.body.toString('utf8').trim();
  let url = text;
  if (host.json) {
    try {
      url = pick(JSON.parse(text), host.json);
    } catch (e) {
      url = null; // not JSON: below it goes into the usual "no link" error
    }
  }
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) {
    throw new Error(t('upload.noLinkInResponse', { text: text.slice(0, 80) }));
  }
  return url;
}

/**
 * Checks that the link really gives our file.
 *
 * The first PROBE bytes are compared, not the size. The size cannot be
 * compared: to know it the file has to be downloaded whole, and the link may
 * lead to hundreds of megabytes. Only the beginning is asked for through
 * Range, so the check costs nothing and works for a file of any size.
 *
 * There used to be `res.body.length >= size / 2` here with the answer cut
 * off at 2 MB, and any file heavier than about 4 MB was declared broken. A
 * full-screen shot on a Retina display weighs that easily, so full-screen
 * screenshots were broken completely.
 */
const PROBE = 64;

/**
 * Hosts that failed recently.
 *
 * A dead or blocked host answers with a refusal slowly: litterbox once
 * thought for more than twenty seconds during a check. Keeping it in the
 * chain on every shot means waiting those seconds every time. A host is
 * skipped for five minutes and then tried again: blocks and failures pass.
 */
const hostFailures = new Map();
const FAILURE_TTL = 5 * 60 * 1000;



/**
 * Checks that the link really gives our file.
 *
 * The first PROBE bytes are compared, not the size. The size cannot be
 * compared: to know it the file has to be downloaded whole, and the link may
 * lead to hundreds of megabytes. Only the beginning is asked for through
 * Range, so the check costs nothing and works for a file of any size.
 *
 * The size is compared when the server declared it: 206 must carry
 * Content-Range, an ordinary answer carries Content-Length. If the size is
 * not declared at all (a chunked answer), we must not refuse: the link may
 * be perfectly working, and a header is not worth a broken link.
 *
 * A separate case is our own server: it gives the file by a direct link,
 * and comparing the first bytes is pointless, because those are exactly the
 * bytes that lie on the disk. There it is enough that the server gave a file
 * of the right size.
 */
async function verify(url, size, filePath, opts = {}) {
  const { own = false } = opts;
  let head = null;
  try {
    const fh = await fsp.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(PROBE);
      const { bytesRead } = await fh.read(buf, 0, PROBE, 0);
      head = buf.slice(0, bytesRead);
    } finally {
      await fh.close();
    }
  } catch (e) {
    head = null;
  }

  if (!head) {
    // The local file did not read: there is nothing to confirm and nothing
    // to trust.
    return false;
  }

  try {
    const res = await request(url, {
      headers: { Range: `bytes=0-${PROBE - 1}` },
      timeout: 30000,
      // The server may ignore Range and send the whole file. It is not what
      // we need: we check the first bytes and the size from the headers.
      stopAfter: PROBE + 64,
      maxBytes: PROBE + 64,
    });
    // 206 — the server obeyed Range, 200 — it ignored it and gave everything
    // whole.
    if (res.status !== 200 && res.status !== 206) return false;
    if (!res.body.length) return false;

    const cr = String(res.headers['content-range'] || '');
    const m = /bytes 0-(\d+)\/(\d+)/.exec(cr);
    const cl = Number(res.headers['content-length']);
    const declared = m ? Number(m[2]) : (Number.isFinite(cl) && cl > 0 ? cl : null);

    // Our own server gives the file whole, and the first bytes will match
    // ours for sure. We ask only for the size: it proves that the file
    // arrived whole.
    if (own) return declared === null || declared === size;

    const got = res.body.slice(0, head.length);
    if (got.length !== head.length || !head.equals(got)) return false;

    // Matching first bytes is not enough: the server may have kept only
    // them, cutting the file. If the server declared the full size, it must
    // match.
    if (declared !== null) return declared === size;
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * The file name for the link: Latin letters, digits, a dot, a hyphen.
 *
 * Russian names are percent-encoded, and chats or players cut such a URL.
 * So non-ascii characters are removed, and a hash tail is added to the
 * shortened name: two different files with the same Russian name do not
 * merge into one.
 *
 * The extension is kept along the way: from a link with .webm the browser and
 * the player immediately understand that it is a video, and do not pull it as
 * text. Without an extension the file would be given under a name like
 * "file", and the person would get an unrecognized piece instead of the
 * meeting recording.
 */
function safeName(p) {
  const ext = path.extname(p);
  let stem = path
    .basename(p, ext)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '');
  if (!stem) stem = 'file';
  stem = stem.slice(0, 48);
  const tail = crypto.createHash('sha1').update(path.basename(p)).digest('hex').slice(0, 6);
  const cleanExt = ext.replace(/[^A-Za-z0-9.]/g, '').slice(0, 8);
  return `${stem}-${tail}${cleanExt}`;
}

/**
 * The speed check of the cloud hosts from this machine.
 *
 * The delay to the same host differs from country to country, and it cannot
 * be known in advance. The check uploads a small file to every host and
 * returns the time in milliseconds: the person sees that it is faster for
 * them, and chooses. The list is sorted by time, and the order is saved: in
 * the "auto" mode the fast hosts are tried first.
 *
 * Our own server and S3 are checked too, if they are configured.
 *
 * @returns {Promise<Array<{name:string, ms:number, ok:boolean, error?:string}>>}
 */
async function speedTest({ own = null, s3 = null, order = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-speed-'));
  // 48 KB is enough to measure the handshake and the first transfer, and
  // little enough that the check does not hold the line for long.
  const file = path.join(dir, 'speed.png');
  fs.writeFileSync(file, crypto.randomBytes(48 * 1024));
  const results = [];
  try {
    for (const host of orderedHosts(order)) {
      const t0 = Date.now();
      try {
        const url = await uploadTo(host, file);
        // Speed without a link check would mislead: a host may take the
        // file fast and give a broken link. Then the test put it first, and
        // the next real shot went nowhere.
        if (!(await verify(url, fs.statSync(file).size, file))) {
          throw new Error(t('upload.hostNoLink', { host: host.name }));
        }
        // A successful measurement lifts the old five-minute block: else
        // a host that had already come back after a failure would keep
        // being skipped.
        hostFailures.delete(host.name);
        results.push({ name: host.name, ms: Date.now() - t0, ok: true });
      } catch (e) {
        // A failed measurement is the same signal as a failed real upload:
        // do not put this host first for the next five minutes.
        hostFailures.set(host.name, Date.now());
        results.push({ name: host.name, ms: Date.now() - t0, ok: false, error: e.message });
      }
    }
    if (own && own.base_url && own.write_key) {
      const t0 = Date.now();
      try {
        await uploadOwn(own, file, () => {});
        results.push({ name: 'own', ms: Date.now() - t0, ok: true });
      } catch (e) {
        results.push({ name: 'own', ms: Date.now() - t0, ok: false, error: e.message });
      }
    }
    // S3 is checked with a real upload and a real link check: "the bucket
    // took the file" without "the link opens anonymously" would mean a green
    // line for a private bucket that the link does not lead to.
    if (s3Configured(s3)) {
      const t0 = Date.now();
      try {
        await uploadS3(s3, file, () => {});
        results.push({ name: 's3', ms: Date.now() - t0, ok: true });
      } catch (e) {
        results.push({ name: 's3', ms: Date.now() - t0, ok: false, error: e.message });
      }
    }
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* the system will clean it */ }
  }
  return results;
}

/**
 * Puts a file outward.
 *
 * @param {string} filePath path to the file
 * @param {object} opts
 * @param {string} [opts.host] 'auto' | 'catbox' | 'pomf2' | 'uguu' | 'own' | 's3'
 * @param {object} [opts.own] { base_url, write_key }
 * @param {object} [opts.s3] { endpoint, bucket, region, access_key, secret_key, public_base }
 * @param {(msg:string)=>void} [opts.onStep]
 * @returns {Promise<{url:string, host:string, temp:boolean, size:number}>}
 */
async function publish(filePath, opts = {}) {
  const { host = 'auto', own = null, s3 = null, onStep = () => {}, maxBytes = 0, order = null } = opts;
  // The reason a private target failed: the main process warns on it that
  // the file went out into the public internet.
  let ownFailed = null;
  let s3Failed = null;
  if (!fs.existsSync(filePath)) throw new Error(t('upload.noFile', { path: filePath }));
  const st = fs.statSync(filePath);
  // A folder passes existsSync and would fall over with a raw EISDIR on every
  // host.
  if (!st.isFile()) throw new Error(t('upload.notFile', { path: filePath }));
  const size = st.size;
  if (!size) throw new Error(t('upload.emptyFile', { path: filePath }));
  // The default ceiling depends on what the file is. A meeting recording
  // weighs hundreds of megabytes, and the public host ceiling does not let
  // it through: our own server takes as much as is configured.
  const limit = maxBytes || limitForFile(filePath);
  // The file is read into memory whole and glued from chunks, so it takes
  // about twice the space: a 400 MB file ate 880 MB of RAM. The link check
  // below pulls the file itself too. The ceiling cuts off videos that
  // nobody would send anyway.
  if (size > limit) {
    throw new Error(
      t('upload.tooBig', {
        size: sizeText(size),
        max: sizeText(limit),
      })
    );
  }

  if (host === 'own') {
    if (!own || !own.base_url || !own.write_key) {
      throw ownError(t('upload.ownNeedsSetup'));
    }
    const r = await uploadOwn(own, filePath, onStep);
    if (r) return { ...r, size };
    throw ownError(t('upload.ownNoLink'));
  }

  if (host === 's3') {
    // The "S3 only" mode: a failure of the bucket must not quietly take the
    // file into the public internet, just as a failure of our own server
    // does not.
    if (!s3Configured(s3)) throw s3Error(t('upload.s3NeedsSetup'));
    const r = await uploadS3(s3, filePath, onStep);
    return { ...r, size };
  }

  let chain = orderedHosts(order);
  const single = host !== 'auto';
  if (single) {
    chain = HOSTS.filter((h) => h.name === host);
    if (!chain.length) throw new Error(t('upload.unknownHost', { host }));
  } else {
    // In the auto mode the private targets have no right to break the
    // chain: any of their failures — a wrong key, a broken server, a typo
    // in the address — must quietly move on to the next target instead of
    // bringing the whole upload down.
    if (own && own.base_url && own.write_key) {
      onStep(t('upload.tryingOwn'));
      try {
        const r = await uploadOwn(own, filePath, onStep);
        if (r) return { ...r, size, s3Failed: null };
      } catch (e) {
        ownFailed = e.message;
        onStep(t('upload.ownFailed', { error: e.message }));
      }
    }
    if (s3Configured(s3)) {
      onStep(t('upload.tryingS3'));
      try {
        const r = await uploadS3(s3, filePath, onStep);
        if (r) return { ...r, size, ownFailed };
      } catch (e) {
        s3Failed = e.message;
        onStep(t('upload.s3Failed', { error: e.message }));
      }
    }
  }

  const reasons = [];
  let tooBigForAll = true;
  for (const h of chain) {
    const failedAt = hostFailures.get(h.name);
    if (!single && failedAt && Date.now() - failedAt < FAILURE_TTL) {
      // The host refused recently: we skip it, so as not to wait for it
      // again.
      reasons.push(t('upload.hostRecentlyFailed', { host: h.name }));
      continue;
    }
    if (h.max && size > h.max) {
      // The file is over this host's ceiling: sending it blindly means
      // getting a refusal after a long upload. We skip it and say why.
      const why = t('upload.hostTooSmall', {
        host: h.name,
        max: sizeText(h.max),
        size: sizeText(size),
      });
      onStep(why);
      reasons.push(why);
      continue;
    }
    tooBigForAll = false;
    onStep(t('upload.trying', { host: h.name }));
    let url;
    try {
      url = await uploadTo(h, filePath);
    } catch (e) {
      hostFailures.set(h.name, Date.now());
      onStep(`${h.name}: ${e.message}`);
      reasons.push(`${h.name} — ${e.message}`);
      continue;
    }
    onStep(t('upload.checking', { host: h.name }));
    if (!(await verify(url, size, filePath, { own: false }))) {
      hostFailures.set(h.name, Date.now());
      onStep(t('upload.linkNoFile', { host: h.name }));
      reasons.push(t('upload.hostNoLink', { host: h.name }));
      continue;
    }
    hostFailures.delete(h.name);
    return { url, host: h.name, temp: !!h.temp, size, ownFailed, s3Failed, expiresAt: null };
  }

  if (single) {
    if (tooBigForAll && reasons.length) {
      throw ownError(
        t('upload.tooBigForHost', {
          host,
          size: sizeText(size),
          reasons: reasons.join('; '),
        })
      );
    }
    throw ownError(
      t('upload.noWorkingLink', {
        host,
        reasons: reasons.join('; ') || t('upload.reasonUnknown'),
      })
    );
  }
  throw ownError(
    t('upload.noHostWorked', {
      reasons: reasons.join('; ') || t('upload.reasonUnknown'),
    })
  );
}

module.exports = {
  publish, verify, safeName, HOSTS, orderedHosts, speedTest, sizeText, request, requestStream, postFile,
  uploadTo, uploadOwn, uploadS3, validateOwn, validateS3, isLoopback, isPrivateHost, s3Configured,
  MAX_UPLOAD, MAX_VIDEO_UPLOAD,
};

// --- test substitution points ------------------------------------------------
// Only a test calls them. The check costs one undefined comparison per
// request, and in the hot path that must not be noticeable.
// They return the previous value, so that the test can restore it in finally.
module.exports.__setRequestForTests = (fn) => {
  // We save the current stub, not the request wrapper. The request itself
  // used to be saved, and after restoring it the wrapper called itself
  // through __request: the first real request overflowed the stack.
  const prev = module.exports.__request;
  module.exports.__request = fn;
  return prev;
};
module.exports.__restoreRequestForTests = (prev) => {
  if (prev === undefined) delete module.exports.__request;
  else module.exports.__request = prev;
};
module.exports.__setRequestStreamForTests = (fn) => {
  const prev = module.exports.__requestStream;
  module.exports.__requestStream = fn;
  return prev;
};
module.exports.__restoreRequestStreamForTests = (prev) => {
  if (prev === undefined) delete module.exports.__requestStream;
  else module.exports.__requestStream = prev;
};
module.exports.__setHostsForTests = (list) => {
  const prev = HOSTS.slice();
  HOSTS.length = 0;
  HOSTS.push(...list);
  return prev;
};
module.exports.__restoreHostsForTests = (prev) => {
  HOSTS.length = 0;
  HOSTS.push(...prev);
};
