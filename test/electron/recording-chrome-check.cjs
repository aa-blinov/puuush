'use strict';
/**
 * The frame and the recording panel: what was not there at all before.
 *
 * It checks that the frame appears on the recorded screen, that the panel
 * shows the time and swaps the button on pause, that the frame does not get
 * into the recording and that the panel does not take the focus. The pause is
 * checked on a real MediaRecorder: the time does not grow while the recording
 * stands.
 *
 *     npm run test:electron
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, desktopCapturer, screen, BrowserWindow } = require('electron');

const SRC = path.join(__dirname, '..', '..', 'src');
app.on('window-all-closed', () => {});
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
setTimeout(() => {
  console.error('  FAIL: the check did not fit into two minutes');
  process.exit(1);
}, 120000).unref?.();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const say = (ok, text) => {
  if (!ok) failed += 1;
  console.log('  ' + (ok ? 'OK  ' : 'FAIL') + ' ' + text);
};

/** How many percent of the pixels differ between two frames. */
function diffRatio(a, b) {
  if (a.length !== b.length) return 1;
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    if (d > 36) changed += 1;
  }
  return changed / (a.length / 4);
}

/**
 * The red dots at the very edge of the frame.
 *
 * If the frame got into the capture, a continuous red line goes along the
 * perimeter. We count only the left, right and bottom bands: at the top in
 * the middle hangs a plate, and its dot must not be counted as a miss.
 */
function countRedBand(bitmap, width, height) {
  let hits = 0;
  const isRed = (i) => {
    const r = bitmap[i];
    const g = bitmap[i + 1];
    const b = bitmap[i + 2];
    return r > 150 && g < 110 && b < 110 && r - g > 60;
  };
  const band = 3;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nearSide = x < band || x >= width - band || y >= height - band;
      if (!nearSide) continue;
      if (isRed((y * width + x) * 4)) hits += 1;
    }
  }
  return hits;
}

/** A screen frame in raw pixels through a real capture. */
async function grab() {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 480, height: 270 },
    fetchWindowIcons: false,
  });
  const img = sources[0].thumbnail;
  return img.toBitmap();
}

app.whenReady().then(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-chrome-'));
  app.setPath('userData', ud);
  // The screenshots and recordings of the checks must not get into the real "Pictures" folder.
  app.setPath('pictures', path.join(app.getPath('userData'), 'Pictures'));
  const store = require(path.join(SRC, 'store.js'));
  const { setLang, t } = require(path.join(SRC, 'i18n.js'));
  const { Recorder, registerRecorderIpc } = require(path.join(SRC, 'recorder.js'));
  const { Recorder: _R } = require(path.join(SRC, 'recorder.js'));
  const { RecordingChrome } = require(path.join(SRC, 'recording-chrome.js'));
  const { ipcMain } = require('electron');
  setLang('ru');

  let rec = null;
  registerRecorderIpc(() => rec, { t, ipcMain });
  rec = new Recorder({ dir: store.shotsDir(), onStep: () => {} });

  // The frame: it appears on the recorded screen, the panel on the same one.
  const actions = [];
  const chrome = new RecordingChrome({ lang: 'ru', onAction: (name) => actions.push(name) });
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  chrome.show([display]);
  await sleep(900);

  say(chrome.frames.length === 1, 'the frame opened on the recorded screen');
  say(!!chrome.panel && !chrome.panel.isDestroyed(), 'the recording panel opened');

  const frame = chrome.frames[0];
  const bounds = frame.getBounds();
  console.log('    screen: ' + JSON.stringify(display.bounds) + ', window: ' + JSON.stringify(bounds));
  // Under xvfb there is no window manager, and Linux does not let the window
  // sit exactly along the edge: the exact layout is checked where the system
  // holds it.
  say(
    process.platform === 'linux'
      ? bounds.width > 0 && bounds.height > 0
      : bounds.x === display.bounds.x && bounds.y === display.bounds.y &&
        bounds.width === display.bounds.width && bounds.height === display.bounds.height,
    'the frame sits exactly along the edge of the chosen screen'
  );
  say(frame.isAlwaysOnTop(), 'the frame is above the other windows');
  say(
    // The capture protection — WDA_EXCLUDEFROMCAPTURE and the macOS analogue;
    // on Linux Electron does not implement it, and there is nothing to ask there.
    process.platform === 'linux' ||
      (typeof frame.isContentProtected === 'function' ? frame.isContentProtected() : true),
    'the frame is excluded from the screen capture'
  );

  // The panel shows the time and swaps the icon on pause.
  chrome.update('paused', 75_000);
  await sleep(400);
  const panel = chrome.panel.webContents;
  const text = await panel.executeJavaScript('document.getElementById("time").textContent', true);
  const pausedClass = await panel.executeJavaScript('document.body.classList.contains("paused")', true);
  say(text === '01:15', 'the panel shows the recording time: ' + text);
  say(pausedClass === true, 'the panel shows the pause');

  const frameLabel = await frame.webContents.executeJavaScript(
    'document.getElementById("label").textContent', true
  );
  say(/пауза/i.test(frameLabel), 'the frame says "pause": ' + frameLabel);

  chrome.update('recording', 0);
  await sleep(300);
  const frameLabel2 = await frame.webContents.executeJavaScript(
    'document.getElementById("label").textContent', true
  );
  say(/запись/i.test(frameLabel2), 'the frame says "recording" again: ' + frameLabel2);

  // The pause button on the panel sends the command to the main process.
  await panel.executeJavaScript('document.getElementById("toggle").click()', true);
  await panel.executeJavaScript('document.getElementById("stop").click()', true);
  await sleep(200);
  say(actions.join(',') === 'pause,stop', 'the panel buttons send pause and stop: ' + actions.join(','));

  // The frame must not get into the recording: there is no red line at the
  // very edge of the capture. The comparison of two frames in a row is noisy,
  // because the desktop changes, so we look straight at the band along the edges.
  chrome.update('recording', 0);
  await sleep(400);
  const frameShot = await grab();
  const redBand = countRedBand(frameShot, 480, 270);
  say(redBand < 30, 'the frame does not get into the screen capture: red dots at the edge ' + redBand);
  chrome.hide();
  await sleep(200);
  // The pause of a real recording: the time stands, the chunks do not go.
  const rec2 = new Recorder({ dir: store.shotsDir(), onStep: () => {} });
  rec = rec2;
  await rec2.start({ microphone: false, systemAudio: false, displayId: display.id });
  await sleep(1500);
  const before = rec2.elapsedMs();
  rec2.pause();
  await sleep(1500);
  const during = rec2.elapsedMs();
  rec2.resume();
  await sleep(1200);
  const after = rec2.elapsedMs();
  say(during - before < 250, 'on the pause the recording time does not grow: ' + (during - before) + ' ms in 1.5 s');
  say(after > during, 'after the resume the time goes again: +' + (after - during) + ' ms');
  const file = await rec2.stop();
  say(!!file && fs.existsSync(file.path) && file.size > 0, 'the recording with the pause was saved as a file');

  say(BrowserWindow.getAllWindows().length === 0, 'after the stop no recording windows are left');

  app.exit(failed ? 1 : 0);
});
