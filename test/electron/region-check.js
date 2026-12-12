/**
 * A check of the production path of the region selection: a real capture.js,
 * a real preload, a real Electron window and a real keyboard input.
 *
 * It exists because the previous set of checks did not catch this: it
 * listened to ipcMain and thereby bypassed the ipcOnce in capture.js. The
 * subscription was written as webContents.on('channel'), and ipcRenderer.send
 * raises the 'ipc-message' event. The subscription never fired, Enter and Esc
 * went into the void, the window hung, and the busy flag was not reset until
 * a restart.
 *
 * Run: npm run test:electron
 */
const path = require('path');
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
// The path to the app is counted from the test file, not written by hand:
// with a hardcoded path the test silently failed on another machine, and the
// check in CI hung until the end of the run, because the exception was
// unhandled.
const SRC = path.join(__dirname, '..', '..', 'src');
app.on('window-all-closed', () => {});
/**
 * A check that hangs is worse than a check that fails: the failure is visible
 * at once, and the waiting is never visible. Therefore an unhandled error and
 * the expiry of the time lead to a non-zero exit code.
 */
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
setTimeout(() => {
  console.error('  FAIL: the check did not fit into two minutes');
  process.exit(1);
}, 120000).unref?.();

/**
 * The url of a window, or an empty string.
 *
 * Reading webContents of a destroyed window throws, and the picker windows
 * close in a bunch: between the list of the windows and the question the
 * window may already be gone.
 */
const urlOf = (w) => { try { return w.isDestroyed() ? '' : w.webContents.getURL(); } catch (e) { return ''; } };

/**
 * A script in a window, with the errors swallowed.
 *
 * The answer is never what a step checks here, and a window that closes by
 * itself is not a failure of the app: it is a race of the test.
 */
const run = (w, script) => {
  try {
    return w.webContents.executeJavaScript(script, true).catch(() => false);
  } catch (e) {
    return Promise.resolve(false);
  }
};


app.whenReady().then(async () => {
  const { captureTo } = require(path.join(SRC, 'capture.js'));

  // We build a temporary userData, so the app does not get into the settings
  const os = require('os'), fs = require('fs');
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qa2-'));
  app.setPath('userData', ud);

  const results = [];
  // How many picker windows opened on the screens.
  let pickerCount = 0;
  for (const key of ['Enter', 'Escape']) {
    const t0 = Date.now();
    const p = captureTo(ud).then(
      (v) => ({ key, ok: true, ms: Date.now() - t0, val: v === null ? 'null (cancel)' : (v ? 'file ' + path.basename(v.path) : 'null') }),
      (e) => ({ key, ok: false, ms: Date.now() - t0, val: 'error: ' + e.message })
    );
    // We wait for the window, not for a fixed time: on several monitors
    // desktopCapturer takes more than a second and a half before the window
    // opens, and the old sleep reported "the picker window did not appear"
    // about a window that was still opening. If captureTo refused earlier than
    // a single window opened, its reason goes into the result, not a silent
    // wait until the end.
    const early = new Promise((resolve) => p.then(resolve, resolve));
    let settled = null;
    let ov = null;
    const openDeadline = Date.now() + 20000;
    while (Date.now() < openDeadline && !ov && !settled) {
      ov = BrowserWindow.getAllWindows().find((w) => urlOf(w).includes('overlay.html'));
      settled = ov ? null : await Promise.race([early, new Promise((r) => setTimeout(r, 200))]);
    }
    if (!ov) {
      results.push(settled
        ? { ...settled, ok: false, val: settled.ok ? `the choice closed by itself: ${settled.val}` : settled.val }
        : { key, ok: false, val: 'the picker window did not appear' });
      continue;
    }
    // Then we wait not for time, but for a screenshot in the window. On a slow
    // machine the window loads longer than a second and a half, and Enter went
    // into the void: the size of the screen was still unknown, and there was
    // nothing to send blindly.
    const deadline = Date.now() + 20000;
    let gotFrame = false;
    while (Date.now() < deadline) {
      gotFrame = await run(ov, "!!document.querySelector('img.shot')");
      if (gotFrame) break;
      await new Promise(r => setTimeout(r, 200));
    }
    if (!gotFrame) { results.push({ key, ok: false, val: 'the screenshot did not come' }); continue; }
    // A real DOM event instead of sendInputEvent: the synthetic input does not
    // reach the page in this environment, and the test would lie about the code
    // rather than about the app. Everything after the press here is real: a
    // real preload, a real IPC channel and a real subscription in capture.js.
    // The picker can close by itself under load, and a call to a destroyed
    // window throws. The answer is not what this step checks, so the error is
    // swallowed and the step that follows decides.
    await run(ov,
      "window.dispatchEvent(new KeyboardEvent('keydown'," +
      `{key:'${key}', bubbles:true, cancelable:true}))`);
    results.push(await Promise.race([p, new Promise(r => setTimeout(() => r({ key, ok: false, val: 'NO ANSWER in 8 seconds' }), 8000))]));
  }
  for (const r of results) console.log(`  ${r.ok ? 'OK  ' : 'FAIL'} ${r.key}: ${r.val}${r.ms ? ' (' + r.ms + ' ms)' : ''}`);

  // A thin selection must not publish the whole screen. Before both on mouseup
  // and on Enter there was a "less than 4 pixels" check, and a drag of 2 by
  // 500 was counted as a click: the person was dragging a strip, and the whole
  // screen flew away together with the neighbouring windows. The difference is
  // now by the offset of the mouse, not by the size of the frame.
  const W2 = 640, H2 = 480;
  const frame2 = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  ).resize({ width: W2, height: H2 });
  const thin = [
    ['a click without offset', [[200,150],[200,150]], W2, H2],
    ['a thin vertical 2x300', [[200,100],[202,400]], 2, 300],
    ['a thin horizontal 300x2', [[100,200],[400,202]], 300, 2],
    ['an ordinary frame', [[100,100],[300,250]], 200, 150],
  ];
  for (const [label, pts, wantW, wantH] of thin) {
    const got = await new Promise((resolve) => {
      let done = false;
      const onRegion = (_e, v) => {
        if (done) return;
        done = true;
        ipcMain.removeListener('puuush:region', onRegion);
        w.destroy();
        resolve(v);
      };
      const w = new BrowserWindow({
        width: W2, height: H2, show: false, frame: false, transparent: true,
        webPreferences: {
          preload: path.join(SRC, 'preload-overlay.js'),
          contextIsolation: true,
        },
      });
      ipcMain.on('puuush:region', onRegion);
      w.loadFile(path.join(SRC, 'renderer', 'overlay.html'));
      w.once('ready-to-show', () => {
        w.webContents.send('puuush:frame', { dataUrl: frame2.toDataURL(), width: W2, height: H2 });
        setTimeout(async () => {
          // The window can be destroyed by the time this runs, and a call to
          // the webContents of a destroyed window throws in the main process.
          await run(w, `(function(){
            const img=document.getElementById('shot');
            const P=${JSON.stringify(pts)};
            const nm=t=>({mouseDown:'mousedown',mouseMove:'mousemove',mouseUp:'mouseup'})[t];
            const go=(t,p)=>(t==='mouseDown'?img:window).dispatchEvent(
              new MouseEvent(nm(t),{clientX:p[0],clientY:p[1],button:0,bubbles:true,cancelable:true}));
            go('mouseDown',P[0]); go('mouseMove',P[P.length-1]); go('mouseUp',P[P.length-1]);
          })()`);
          // We do not send Enter if the frame has already come back: a click
          // without an offset is confirmed by the mouse, the window is already
          // destroyed by that moment, and a call to the webContents throws an
          // exception in the main process. It goes to a modal window and hangs
          // the test.
          setTimeout(() => done || run(w,
            "window.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))"), 120);
          setTimeout(() => {
            if (done) return;
            ipcMain.removeListener('puuush:region', onRegion);
            w.destroy();
            resolve(null);
          }, 2500);
        }, 400);
      });
    });
    const ok = got && got.width === wantW && got.height === wantH;
    results.push({ key: `a thin frame: ${label}`, ok,
      val: got ? `${got.width}x${got.height}` : 'there was no answer' });
  }

  // The screenshot is taken right after the mouse is released: there is no need
  // to press Enter.
  // The number of the picker windows is counted here, while they are alive.
  // Before the window waited for Enter, and that was read as "the selection did
  // not work".
  const shotOnRelease = await new Promise((resolve) => {
    const ud2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qa3-'));
    let done = false;
    const p2 = captureTo(ud2).then(
      (v) => { if (!done) { done = true; resolve(v); } },
      () => { if (!done) { done = true; resolve(null); } }
    );
    setTimeout(async () => {
      // Here the same reason to wait for the window in a loop: after a fixed
      // sleep the window on several monitors had not opened yet, the silent
      // exit zeroed the counter of the windows, and a slow machine looked like
      // "the screenshot on the mouse release does not work".
      const dlOpen = Date.now() + 20000;
      let ov = null;
      while (Date.now() < dlOpen && !ov) {
        ov = BrowserWindow.getAllWindows().find((w) => urlOf(w).includes('overlay.html'));
        if (!ov) await new Promise((r) => setTimeout(r, 200));
      }
      if (!ov) return;
      // How many picker windows opened: one per screen. The picker on every
      // screen is opened in turn, and under load the last one is not there
      // yet when the first is; the count waits until it stops growing.
      const dl = Date.now() + 20000;
      let last = 0;
      while (Date.now() < dl) {
        pickerCount = BrowserWindow.getAllWindows().filter((w) => urlOf(w).includes('overlay.html')).length;
        if (pickerCount === last && pickerCount > 0) break;
        last = pickerCount;
        await new Promise((r) => setTimeout(r, 200));
      }
      pickerCount = BrowserWindow.getAllWindows().filter((w) => urlOf(w).includes('overlay.html')).length;
      while (Date.now() < dl) {
        const ok = await run(ov, "!!document.querySelector('img.shot')");
        if (ok) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      const wc = ov.webContents;
      // The window may be gone by now, and sending an input to a destroyed
      // window throws. The answer is not what this step checks.
      const mouse = (type, x, y) => {
        try { wc.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 }); } catch (e) { /* gone */ }
      };
      mouse('mouseDown', 120, 90);
      for (let i = 1; i <= 8; i++) {
        mouse('mouseMove', 120 + i * 30, 90 + i * 20);
        await new Promise((r) => setTimeout(r, 20));
      }
      mouse('mouseUp', 360, 250);
      // We do not press Enter: the screenshot must come by itself.
      const res = await Promise.race([p2, new Promise((r) => setTimeout(() => r('no answer'), 8000))]);
      if (!done) { done = true; resolve(res === 'no answer' ? null : res); }
    }, 2500);
  });
  results.push({
    key: 'the screenshot right after the mouse is released',
    ok: !!(shotOnRelease && shotOnRelease !== 'no answer'),
    val: shotOnRelease && shotOnRelease !== 'no answer'
      ? path.basename(shotOnRelease.path)
      : 'there was no answer',
  });

  // The picker window opens on every screen at once: on two monitors there
  // was nothing to choose, because the window opened only on the one where the
  // cursor stood.
  // The picker windows live only during the selection: by this moment the
  // selection is already over and they are closed. Therefore the number of the
  // windows is counted during the selection.
  const screens = require('electron').screen.getAllDisplays().length;
  const pickers = pickerCount;
  results.push({
    key: 'the picker window on every screen',
    ok: pickers === screens && screens > 0,
    val: `${pickers} windows on ${screens} screens`,
  });

  for (const r of results) {
    if (String(r.key).startsWith('a thin frame') || String(r.key).startsWith('the screenshot right') || String(r.key).startsWith('the picker window')) {
      console.log(`  ${r.ok ? 'OK  ' : 'FAIL'} ${r.key}: ${r.val}`);
    }
  }
  app.exit(results.every(r => r.ok) ? 0 : 1);
});
