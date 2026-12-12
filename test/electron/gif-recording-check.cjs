'use strict';
/**
 * GIF and region recording: two modes that were not there before.
 *
 * The GIF is checked by parsing the file: the header, the number of frames,
 * the trailing byte. The parsing goes by the structure of the blocks, not by
 * searching for the byte 0x2c: that byte occurs inside the compressed data
 * too, and counting by it lies.
 *
 *     npm run test:electron
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, screen } = require('electron');
require('./fake-media.cjs');

const SRC = path.join(__dirname, '..', '..', 'src');
app.on('window-all-closed', () => {});
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
setTimeout(() => {
  console.error('  FAIL: the check did not fit into three minutes');
  process.exit(1);
}, 180000).unref?.();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const say = (ok, text) => {
  if (!ok) failed += 1;
  console.log('  ' + (ok ? 'OK  ' : 'FAIL') + ' ' + text);
};

/** How many frames the GIF has and how the file ends. */
function readGif(buf) {
  const head = buf.subarray(0, 6).toString('ascii');
  let p = 6;
  const width = buf.readUInt16LE(p);
  const height = buf.readUInt16LE(p + 2);
  const packed = buf[p + 4];
  p += 7;
  if (packed & 0x80) p += 3 * (1 << ((packed & 7) + 1));
  let frames = 0;
  let trailing = 0;
  const delays = [];
  while (p < buf.length) {
    const b = buf[p];
    if (b === 0x3b) { trailing = buf.length - p; break; }
    if (b === 0x21) {
      // The graphic control stores the frame delay in hundredths of a second.
      // It is needed to check not only the fact of the recording, but the rate.
      if (buf[p + 1] === 0xf9 && buf[p + 2] === 4) delays.push(buf.readUInt16LE(p + 4));
      // An extension: a label, then sub-blocks.
      p += 2;
      while (p < buf.length && buf[p] !== 0) p += buf[p] + 1;
      p += 1;
      continue;
    }
    if (b === 0x2c) {
      frames += 1;
      const local = buf[p + 9];
      p += 10;
      if (local & 0x80) p += 3 * (1 << ((local & 7) + 1));
      p += 1; // the minimum code size
      while (p < buf.length && buf[p] !== 0) p += buf[p] + 1;
      p += 1;
      continue;
    }
    throw new Error('an unknown GIF block: ' + b + ' at offset ' + p);
  }
  return { head, width, height, frames, trailing, delays };
}

app.whenReady().then(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-gif-'));
  app.setPath('userData', ud);
  app.setPath('pictures', path.join(ud, 'Pictures'));
  const store = require(path.join(SRC, 'store.js'));
  const { setLang, t } = require(path.join(SRC, 'i18n.js'));
  const { Recorder, registerRecorderIpc } = require(path.join(SRC, 'recorder.js'));
  const { ipcMain } = require('electron');
  setLang('ru');

  let rec = null;
  registerRecorderIpc(() => rec, { t, ipcMain });
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  // 1. The region: the frame must be exactly its size.
  rec = new Recorder({ dir: store.shotsDir(), onStep: () => {} });
  const region = { x: 80, y: 60, width: 640, height: 360 };
  await rec.start({ microphone: false, systemAudio: false, displayId: display.id, region });
  const layout = rec.describe().layout;
  say(layout.canvas.width === 640 && layout.canvas.height === 360,
    'the recorded frame equals the chosen region: ' + layout.canvas.width + 'x' + layout.canvas.height);
  const bounds = rec.frameBounds()[0];
  say(bounds.x === display.bounds.x + 80 && bounds.y === display.bounds.y + 60 &&
    bounds.width === 640 && bounds.height === 360,
    'the frame sat along the edge of the region: ' + JSON.stringify(bounds));
  await sleep(1200);
  const areaFile = await rec.stop();
  say(!!areaFile && areaFile.size > 0, 'the region recording was saved: ' + (areaFile ? areaFile.size + ' bytes' : 'none'));

  // 2. GIF: a real file, real frames.
  rec = new Recorder({ dir: store.shotsDir(), onStep: (m) => console.log('    step: ' + m) });
  const started = Date.now();
  await rec.start({ microphone: true, systemAudio: false, displayId: display.id, format: 'gif' });
  rec.win.webContents.on('console-message', (e) => {
    const line = e && e.message ? e.message : '';
    if (line) console.log('    page: ' + line);
  });
  await sleep(4000);
  const gifFile = await rec.stop();
  const took = Date.now() - started;
  say(!!gifFile && /\.gif$/.test(gifFile.path), 'the GIF was written to a .gif file');
  if (gifFile) {
    const buf = fs.readFileSync(gifFile.path);
    const info = readGif(buf);
    say(info.head === 'GIF89a', 'the file begins with GIF89a');
    say(info.frames >= 4, 'the GIF has ' + info.frames + ' frames in ' + Math.round(took / 1000) + ' s');
    say(info.trailing === 1, 'the file is closed with the trailing byte');
    say(info.width > 0 && info.height > 0, 'the frame size in the file: ' + info.width + 'x' + info.height);
    say(info.width <= 1600, 'the width is not over the encoder limit: ' + info.width);
    // The file must not be an empty set of frames: one frame in four seconds
    // would mean that the encoder does not keep up at all.
    say(buf.length / Math.max(1, info.frames) > 200, 'the frames are not empty: ' + Math.round(buf.length / Math.max(1, info.frames)) + ' bytes per frame');
  }

  // 3. The rate of 60: a second frame size and an alternation of delays of 1/2 hundredths.
  // The GIF stores the time in hundredths, so exactly 60 frames require exactly
  // such an alternation: two frames of 2 and one of 1 give 1.67 on average.
  rec = new Recorder({ dir: store.shotsDir(), onStep: () => {} });
  await rec.start({ microphone: false, systemAudio: false, displayId: display.id, format: 'gif', fps: 60 });
  await sleep(2500);
  const fastFile = await rec.stop();
  say(!!fastFile && /\.gif$/.test(fastFile.path), 'the GIF at 60 frames was written');
  if (fastFile) {
    const fast = readGif(fs.readFileSync(fastFile.path));
    say(fast.width <= 960, 'at 60 frames the width is limited to 960: ' + fast.width);
    say(fast.delays.some((d) => d <= 2), 'the frame delay matches the high rate: ' + fast.delays.slice(0, 6).join(', '));
    say(fast.frames >= 20, 'the frames at the 60th rate keep coming: ' + fast.frames + ' in 2.5 s');
  }

  app.exit(failed ? 1 : 0);
});
