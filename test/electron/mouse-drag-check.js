/**
 * The frame is dragged by a real mouse, not by synthetic page events.
 *
 * The old checks sent MouseEvent straight into the page and bypassed the
 * native dragging: on Windows a drag over the backdrop image turned into an
 * image drag, mousemove and mouseup got lost, and the mouse region selection
 * did not work at all, only the space bar. sendInputEvent goes through the
 * same path as the real input.
 *
 * Run: npm run test:electron
 */
const path = require('path');
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const SRC = path.join(__dirname, '..', '..', 'src');
app.on('window-all-closed', () => {});
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
setTimeout(() => {
  console.error('  FAIL: the check did not fit into two minutes');
  process.exit(1);
}, 120000).unref?.();

const W = 1000, H = 700;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const frame = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==').resize({ width: W, height: H });
  const w = new BrowserWindow({
    width: W, height: H, show: false, frame: false, transparent: true,
    webPreferences: { preload: path.join(SRC, 'preload-overlay.js'), contextIsolation: true },
  });
  w.loadFile(path.join(SRC, 'renderer', 'overlay.html'));
  await new Promise((r) => w.once('ready-to-show', r));
  w.show();
  w.webContents.send('puuush:frame', { dataUrl: frame.toDataURL(), width: W, height: H });
  await sleep(800);

  const wc = w.webContents;
  // The listener is attached before the mouse moves: a drag that is confirmed
  // by the mouse answers right away, and a listener that is attached after
  // the release misses the answer and the check fails for no reason.
  const got = new Promise((r) => ipcMain.once('puuush:region', (_e, v) => r(v)));
  const mouse = (type, x, y) => wc.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
  mouse('mouseDown', 100, 100);
  // The mouse moves in steps: a native drag starts after a few pixels of offset.
  for (let i = 1; i <= 20; i++) { mouse('mouseMove', 100 + i * 15, 100 + i * 10); await sleep(20); }
  mouse('mouseUp', 400, 300);
  await sleep(300);

  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  const rect = await Promise.race([got, sleep(3000).then(() => 'no answer')]);

  const ok = rect && rect.width === 300 && rect.height === 200;
  console.log('  ' + (ok ? 'OK   ' : 'FAIL') + ' a drag with the real mouse: ' + JSON.stringify(rect));
  app.exit(ok ? 0 : 1);
});
