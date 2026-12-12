'use strict';
/**
 * A check of the built DMGs.
 *
 *     node scripts/check-dmg.cjs dist
 *
 * macOS reads the UDIF trailer strictly from the end of the file: the last
 * 512 bytes have to be the trailer, and not a single byte after it. If a tail
 * is left after the trailer, the image does not mount, and the person sees
 * "cannot be extracted on this device" instead of the app.
 *
 * Such a thing passes by the build: electron-builder writes the file, and
 * everything looks good until the image is opened on a real Mac. Therefore the
 * check lives in CI, and not in the head of whoever builds it.
 */
const fs = require('node:fs');
const path = require('node:path');

const TRAILER = 512;
const MAGIC = 'koly';

/** Parses the UDIF trailer. */
function readTrailer(file) {
  const stat = fs.statSync(file);
  if (stat.size < TRAILER) return { error: 'the file is smaller than the trailer' };
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(TRAILER);
  fs.readSync(fd, buf, 0, TRAILER, stat.size - TRAILER);
  fs.closeSync(fd);

  if (buf.toString('latin1', 0, 4) !== MAGIC) {
    return { error: 'there is no UDIF trailer at the end of the file' };
  }
  // The offsets inside the trailer are big numbers with a reversed byte order.
  // dataForkOffset: 24, dataForkLength: 32, xmlOffset: 216, xmlLength: 224.
  const dataForkOffset = Number(buf.readBigUInt64BE(24));
  const dataForkLength = Number(buf.readBigUInt64BE(32));
  const xmlOffset = Number(buf.readBigUInt64BE(216));
  const xmlLength = Number(buf.readBigUInt64BE(224));
  return { size: stat.size, dataForkOffset, dataForkLength, xmlOffset, xmlLength };
}

/** Checks one file. Returns a string with the problem or null. */
function checkDmg(file) {
  const t = readTrailer(file);
  if (t.error) return t.error;

  if (t.dataForkOffset !== 0) return `the data offset is not zero: ${t.dataForkOffset}`;
  const plistEnd = t.xmlOffset + t.xmlLength;
  if (t.xmlOffset !== t.dataForkOffset + t.dataForkLength) {
    return `the plist does not start right after the data: ${t.xmlOffset} instead of ${t.dataForkOffset + t.dataForkLength}`;
  }
  if (plistEnd !== t.size - TRAILER) {
    return `${t.size - TRAILER - plistEnd} extra bytes after the plist: the trailer has to be the last`;
  }

  // The plist has to be readable: without it the image shows no volumes.
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(Math.min(64, t.xmlLength));
  fs.readSync(fd, head, 0, head.length, t.xmlOffset);
  fs.closeSync(fd);
  const text = head.toString('utf8');
  if (!text.startsWith('<?xml') && !text.startsWith('bplist')) {
    return 'the plist does not look like xml';
  }
  return null;
}

const target = process.argv[2];
if (!target) {
  process.stderr.write('usage: check-dmg.cjs <dir-or-file>\n');
  process.exit(2);
}

const files = fs.statSync(target).isDirectory()
  ? fs.readdirSync(target).filter((f) => f.endsWith('.dmg')).map((f) => path.join(target, f))
  : [target];

if (!files.length) {
  process.stderr.write('there is not a single .dmg in the directory\n');
  process.exit(1);
}

let bad = 0;
for (const file of files) {
  const problem = checkDmg(file);
  if (problem) {
    bad++;
    process.stdout.write(`  FAIL  ${path.basename(file)}: ${problem}\n`);
  } else {
    process.stdout.write(`  OK    ${path.basename(file)}\n`);
  }
}
process.exit(bad ? 1 : 0);
