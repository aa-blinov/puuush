/**
 * The screenshot editor: it draws labels, returns a ready PNG and honestly
 * cancels.
 *
 * The screenshot is a 400×300 picture of one colour. The labels are drawn
 * with real pointer events on the canvas, the result is read from the file
 * that the editor overwrote.
 *
 * Run: npm run test:electron
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow, nativeImage } = require('electron');
const { openEditor } = require(path.join(__dirname, '..', '..', 'src', 'editor.js'));
app.on('window-all-closed', () => {});
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
setTimeout(() => { console.error('  FAIL: did not fit into two minutes'); process.exit(1); }, 120000).unref?.();

// The output into the pipe is lost on process.exit otherwise, and a hung step
// stays nameless.
for (const st of [process.stdout, process.stderr]) { if (st._handle && st._handle.setBlocking) st._handle.setBlocking(true); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A step that did not return in 20 seconds is named, instead of sinking into the general timeout. */
const within = (promise, label) => Promise.race([promise, sleep(20000).then(() => { throw new Error('a step hung: ' + label); })]);
let bad = 0;
const check = (ok, name, note = '') => { if (!ok) bad++; console.log(`  ${ok ? 'OK   ' : 'FAIL'} ${name} ${note}`); };

const page = path.join(__dirname, '..', '..', 'src', 'renderer', 'editor.html');
const opts = { page, background: '#282828', titleBarOverlay: { color: '#282828', symbolColor: '#ebdbb2', height: 40 }, theme: 'dark' };

/** A one-colour PNG of 400×300 of the colour (30, 90, 160). */
function makePng(file) {
  const buf = Buffer.alloc(400 * 300 * 4);
  for (let i = 0; i < buf.length; i += 4) { buf[i] = 160; buf[i + 1] = 90; buf[i + 2] = 30; buf[i + 3] = 255; }
  fs.writeFileSync(file, nativeImage.createFromBitmap(buf, { width: 400, height: 300 }).toPNG());
}

/** Waits until the editor window appears and loads the picture. */
const used = new WeakSet();
async function editorWindow() {
  for (let i = 0; i < 100; i++) {
    // A closed window still counts in the list for a while: we take only what
    // the earlier steps did not have, otherwise the script talks to a dying window.
    const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && !used.has(x));
    if (w) {
      const ready = await w.webContents.executeJavaScript(
        "!!document.querySelector('canvas') && document.querySelector('canvas').width > 0").catch(() => false);
      if (ready) { used.add(w); return w; }
    }
    await sleep(100);
  }
  throw new Error('the editor did not open');
}

/** A drag on the canvas: the coordinates in the pixels of the screenshot. */
function drag(win, x1, y1, x2, y2) {
  return within(win.webContents.executeJavaScript(`(() => {
    const c = document.querySelector('canvas');
    const r = c.getBoundingClientRect();
    const px = (x) => r.left + x * r.width / c.width;
    const py = (y) => r.top + y * r.height / c.height;
    const ev = (t, x, y) => c.dispatchEvent(new PointerEvent(t, { clientX: px(x), clientY: py(y), button: 0, pointerId: 1, bubbles: true }));
    ev('pointerdown', ${x1}, ${y1}); ev('pointermove', ${(x1 + x2) / 2}, ${(y1 + y2) / 2}); ev('pointermove', ${x2}, ${y2}); ev('pointerup', ${x2}, ${y2});
  })()`), 'a mouse gesture on the canvas');
}

const key = (win, k, extra = {}) => within(win.webContents.executeJavaScript(
  `window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key: k, bubbles: true, ...extra })}))`), 'the key ' + k);

/**
 * A key after which the window closes. The answer to executeJavaScript from a
 * closed window never comes, so it cannot be waited for: the result of the step
 * is the answer of the editor, which the caller waits for.
 */
const finalKey = (win, k, extra = {}) => {
  win.webContents.executeJavaScript(
    `window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key: k, bubbles: true, ...extra })}))`).catch(() => {});
};

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-editor-'));
  const file = path.join(dir, 'a.png');

  // 1. A red rectangle, then send.
  makePng(file);
  let p = openEditor(file, opts);
  let win = await within(editorWindow(), 'opening the editor');
  await key(win, 'r');
  await drag(win, 50, 50, 250, 200);
  finalKey(win, 'Enter');
  let res = await within(p, 'waiting for the answer of the editor');
  check(res && res.action === 'send', 'Enter sends');
  check(res && res.width === 400 && res.height === 300, 'the size without a crop is kept', JSON.stringify(res));
  let img = nativeImage.createFromPath(file);
  let bm = img.toBitmap();
  const px = (x, y) => { const o = (y * 400 + x) * 4; return [bm[o + 2], bm[o + 1], bm[o]]; };
  check(px(10, 10).join() === '30,90,160', 'the background stayed the same', px(10, 10).join());
  const edge = px(50, 120); // the left side of the frame
  check(edge[0] > 200 && edge[2] < 120, 'the frame is drawn in red', edge.join());
  check(px(150, 120).join() === '30,90,160', 'inside the frame is empty', px(150, 120).join());

  // 2. A crop and a copy.
  makePng(file);
  p = openEditor(file, opts);
  win = await within(editorWindow(), 'opening the editor');
  await key(win, 'c');
  await drag(win, 100, 100, 300, 250);
  finalKey(win, 'c', { ctrlKey: true });
  res = await within(p, 'waiting for the answer of the editor');
  check(res && res.action === 'copy', 'Ctrl+C copies');
  check(res && res.width === 200 && res.height === 150, 'the crop is 200×150', JSON.stringify(res));
  const size = nativeImage.createFromPath(file).getSize();
  check(size.width === 200 && size.height === 150, 'the file is cropped', JSON.stringify(size));

  // 3. The cancel does not touch the file.
  makePng(file);
  const before = fs.readFileSync(file);
  p = openEditor(file, opts);
  win = await within(editorWindow(), 'opening the editor');
  await key(win, 'r');
  await drag(win, 10, 10, 100, 100);
  finalKey(win, 'Escape');
  res = await within(p, 'waiting for the answer of the editor');
  check(res === null, 'Esc cancels');
  check(Buffer.compare(before, fs.readFileSync(file)) === 0, 'the file is not touched on a cancel');

  // 4. The mosaic changes the pixels under it, leaves the neighbours alone.
  const stripes = Buffer.alloc(400 * 300 * 4);
  for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
    const o = (y * 400 + x) * 4; const v = (x >> 1) % 2 ? 255 : 0;
    stripes[o] = v; stripes[o + 1] = v; stripes[o + 2] = v; stripes[o + 3] = 255;
  }
  fs.writeFileSync(file, nativeImage.createFromBitmap(stripes, { width: 400, height: 300 }).toPNG());
  p = openEditor(file, opts);
  win = await within(editorWindow(), 'opening the editor');
  await key(win, 'b');
  await drag(win, 100, 100, 220, 200);
  finalKey(win, 'Enter');
  await within(p, 'waiting for the answer of the editor');
  bm = nativeImage.createFromPath(file).toBitmap();
  const a = bm[(150 * 400 + 160) * 4]; const b = bm[(150 * 400 + 161) * 4];
  check(a === b, 'in the mosaic the neighbouring pixels match', `${a} ${b}`);
  const c0 = bm[(150 * 400 + 20) * 4]; const c1 = bm[(150 * 400 + 22) * 4];
  check(c0 !== c1, 'outside the mosaic the stripes are whole', `${c0} ${c1}`);

  fs.rmSync(dir, { recursive: true, force: true });
  check(BrowserWindow.getAllWindows().length === 0, 'no windows are left');
  app.exit(bad ? 1 : 0);
});
