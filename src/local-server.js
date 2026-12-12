 'use strict';
/**
 * Local serving of fresh files.
 *
 * The link to our own server goes out to the internet and lives as long as
 * the cleanup schedule allows. A file the person has just taken is needed
 * right now, and waiting a minute for the first bytes is not wanted.
 *
 * So a small server lives next to the app: it gives the latest files from
 * the shots folder under a short address like http://127.0.0.1:PORT/f/ID.
 * The address lives as long as the app is open, and it serves only what the
 * app itself put into the folder.
 *
 * No dependencies: node:http and nothing else, same as in the real server.
 */

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.webm': 'video/webm',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
};

function mimeFor(name) {
  return MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';
}

/**
 * Serving files from the folder.
 *
 * The file names on disk are no good in a URL: Cyrillic, spaces and quotes
 * need escaping, and the person would get a link with percent signs. So
 * every file gets a short identifier, and it lives in memory and dies with
 * the app.
 */
class LocalServer {
  constructor({ dir, maxFiles = 50 } = {}) {
    this.dir = dir;
    this.port = 0;
    this.server = null;
    // The serving lives in memory, and without a ceiling it would grow all
    // day: every screenshot adds an entry. The old ones are pushed out: the
    // link to them lives only as long as the app is open anyway.
    this.maxFiles = maxFiles;
    this.files = new Map(); // id -> { path, name, mime, size }
  }

  /** Puts a file into the serving and gives the link back. */
  add(filePath) {
    let st;
    try {
      st = fs.statSync(filePath);
    } catch (e) {
      return null;
    }
    if (!st.isFile()) return null;
    const id = crypto.randomBytes(8).toString('hex');
    const name = path.basename(filePath);
    this.files.set(id, {
      path: filePath,
      name,
      mime: mimeFor(name),
      size: st.size,
    });
    while (this.files.size > this.maxFiles) {
      const oldest = this.files.keys().next().value;
      this.files.delete(oldest);
    }
    return { id, url: `http://127.0.0.1:${this.port}/f/${id}` };
  }

  /** Takes a file out of the serving: it was deleted from the disk or went to the server. */
  remove(id) {
    this.files.delete(id);
  }

  async listen() {
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    this.port = this.server.address().port;
    return this.port;
  }

  async close() {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    try {
      await new Promise((resolve) => server.close(resolve));
    } catch (e) {
      // The server may have closed together with the app.
    }
    this.files.clear();
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const m = /^\/f\/([0-9a-f]{16})$/.exec(url.pathname);
    if (!m) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const entry = this.files.get(m[1]);
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    let st;
    try {
      st = await fsp.stat(entry.path);
    } catch (e) {
      this.files.delete(m[1]);
      res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('gone');
      return;
    }
    // Range is needed for a meeting recording: without it the browser will
    // not let you seek in the video and downloads a gigabyte again just to
    // open the middle. Caddy on our own server knows Range, and the local
    // link must not be worse.
    const range = String(req.headers.range || '');
    let start = 0;
    let end = st.size - 1;
    let partial = false;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m || (!m[1] && !m[2])) {
        res.writeHead(416, {
          'Content-Range': `bytes */${st.size}`,
          'Content-Length': 0,
        });
        res.end();
        return;
      }
      if (m[1]) {
        start = Number(m[1]);
        if (m[2]) end = Number(m[2]);
      } else {
        // bytes=-500: the last 500 bytes.
        const tail = Number(m[2]);
        start = Math.max(0, st.size - tail);
      }
      end = Math.min(end, st.size - 1);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= st.size) {
        res.writeHead(416, {
          'Content-Range': `bytes */${st.size}`,
          'Content-Length': 0,
        });
        res.end();
        return;
      }
      partial = true;
    }

    const headers = {
      'Content-Type': entry.mime,
      'Content-Length': partial ? end - start + 1 : st.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      // The name in the header: without it the browser saves the file under
      // a nameless "download", and the person will not find it in the
      // downloads folder.
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(entry.name)}`,
    };
    if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    res.writeHead(partial ? 206 : 200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(entry.path, partial ? { start, end } : undefined).pipe(res);
  }
}

module.exports = { LocalServer };
