'use strict';
/**
 * AWS Signature Version 4 request signing and the rules for S3 object names.
 *
 * No dependencies on purpose: @aws-sdk/client-s3 drags tens of megabytes
 * into the built installer, while a single file PUT only needs
 * crypto.createHmac and a careful canonical form.
 *
 * The module knows nothing about Electron or the dictionaries: it is pure, and
 * the test checks it against a reference example from the AWS documentation.
 */

const crypto = require('node:crypto');

const sha256hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmacBuf = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/**
 * The request signing key.
 *
 * The chain from the AWS documentation: secret -> date -> region -> service ->
 * "aws4_request". A mistake in any link makes the whole signature wrong, so
 * the chain is not broken up into settings.
 */
function signingKey(secretKey, dateStamp, region, service) {
  let key = Buffer.from('AWS4' + secretKey, 'utf8');
  key = hmacBuf(key, dateStamp);
  key = hmacBuf(key, region);
  key = hmacBuf(key, service);
  return hmacBuf(key, 'aws4_request');
}

/**
 * Path encoding by the S3 rules.
 *
 * encodeURIComponent does not encode !'()* — SigV4 requires encoding those
 * too. Slashes stay whole: the segments between them are encoded, not the
 * whole path.
 */
function uriEncode(text, keepSlashes = true) {
  const enc = (s) =>
    encodeURIComponent(s).replace(
      /[!'()*]/g,
      (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
    );
  const str = String(text);
  return keepSlashes ? str.split('/').map(enc).join('/') : enc(str);
}

/**
 * The signing time: 20261119T063000Z. Seconds are mandatory, fractions are not.
 */
function amzDate(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * The headers of a SigV4-signed request.
 *
 * Returns what has to be added to the request: x-amz-date,
 * x-amz-content-sha256 (mandatory for S3), Host and Authorization.
 * The secret is never written anywhere: the header carries only the
 * signature, so the key ends up neither in the link nor in the log of a proxy
 * in front of the bucket.
 *
 * payloadHash is either the sha256 of the body in hex, or "UNSIGNED-PAYLOAD"
 * for a big file that goes as a stream: the hash of a body that is not read
 * whole cannot be computed, and S3 allows signing requests that way.
 */
function signedHeaders({
  method,
  url,
  region,
  accessKey,
  secretKey,
  service = 's3',
  payloadHash,
  contentType = '',
  extraHeaders = {},
  date = null,
}) {
  const u = new URL(url);
  const now = date ? amzDate(date) : amzDate();
  const dateStamp = now.slice(0, 8);

  // Canonical headers: lowercase names, sorted, no spaces around the colon.
  // Host is taken from the address exactly as the http client will send it:
  // with the port in it, if the port is not standard.
  const canon = { host: u.host };
  if (contentType) canon['content-type'] = contentType;
  // S3 requires a signed body hash header; other services do not have one.
  if (service === 's3') canon['x-amz-content-sha256'] = payloadHash;
  canon['x-amz-date'] = now;
  for (const [name, value] of Object.entries(extraHeaders || {})) {
    canon[String(name).toLowerCase()] = String(value);
  }

  const names = Object.keys(canon).sort();
  const canonicalHeaders = names.map((n) => `${n}:${String(canon[n]).trim()}\n`).join('');
  const signedList = names.join(';');

  // The address parameters are sorted by name: the signature must not depend
  // on the order in which the client assembled them.
  const params = [];
  for (const [k, v] of u.searchParams.entries()) {
    params.push([uriEncode(k, false), uriEncode(v, false)]);
  }
  params.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const canonicalQuery = params.map(([k, v]) => `${k}=${v}`).join('&');

  const canonicalRequest = [
    method.toUpperCase(),
    uriEncode(u.pathname),
    canonicalQuery,
    canonicalHeaders,
    signedList,
    payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', now, scope, sha256hex(canonicalRequest)].join('\n');
  const signature = crypto
    .createHmac('sha256', signingKey(secretKey, dateStamp, region, service))
    .update(stringToSign)
    .digest('hex');

  const out = {
    Host: u.host,
    'x-amz-date': now,
    ...(service === 's3' ? { 'x-amz-content-sha256': payloadHash } : {}),
    ...(contentType ? { 'Content-Type': contentType } : {}),
    Authorization:
      `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, ` +
      `SignedHeaders=${signedList}, Signature=${signature}`,
  };
  return out;
}

/**
 * The object key in the bucket: the date, a random tail and the name itself.
 *
 * The dated folder keeps the bucket browsable, and the random 8 characters
 * stop two files with the same name from overwriting each other: the name
 * after transliteration easily matches for two different shots.
 */
function objectKey(safeName, { now = new Date(), rand = null } = {}) {
  const iso = now.toISOString().slice(0, 7); // 2026-11
  const tail = rand || crypto.randomBytes(4).toString('hex');
  return `${iso}/${tail}-${safeName}`;
}

/** The public address of a file: the base without a trailing slash plus the key. */
function publicUrl(publicBase, key) {
  return `${String(publicBase).replace(/\/+$/, '')}/${key}`;
}

/**
 * The content type by extension.
 *
 * It is what decides whether the link opens as a picture in the browser:
 * without Content-Type S3 serves application/octet-stream, and the browser
 * downloads the file instead of showing it.
 */
function contentTypeFor(file) {
  const ext = String(file).toLowerCase().match(/\.([a-z0-9]+)$/);
  const byExt = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
    webm: 'video/webm',
    mp4: 'video/mp4',
    mkv: 'video/x-matroska',
    mov: 'video/quicktime',
    m4v: 'video/mp4',
    avi: 'video/x-msvideo',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    wav: 'audio/wav',
    txt: 'text/plain',
    pdf: 'application/pdf',
  };
  return ext && byExt[ext[1]] ? byExt[ext[1]] : 'application/octet-stream';
}

module.exports = { signedHeaders, uriEncode, amzDate, objectKey, publicUrl, contentTypeFor, sha256hex };
