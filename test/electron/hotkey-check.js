'use strict';
/**
 * A check of the real main process: a taken combination and a ban on the
 * navigation of the window.
 *
 * The real src/main.js is loaded with its own store and its own IPC. "Taken by
 * another application" is imitated by substituting globalShortcut.register:
 * there is no foreign holder of the key on the test display.
 *
 *     npm run test:electron
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, globalShortcut } = require('electron');

const SRC = path.join(__dirname, '..', '..', 'src');
const results = [];
const step = (ok, name, note) => {
  results.push(ok);
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ': ' + note : ''}`);
};
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
setTimeout(() => {
  console.error('  FAIL: the check did not fit into two minutes');
  process.exit(1);
}, 120000).unref?.();

const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-hotkey-'));
app.setPath('userData', ud);
// The real main.js: it sets the IPC, the tray and the hotkeys itself after
// the readiness.
const main = require(path.join(SRC, 'main.js'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  await sleep(1500);
  // A taken combination: the app refuses to take it.
  // A taken combination. Before there was 'Control+Alt+Q' here, and on some
  // machines it turned out to be free: the substitution of register did not
  // work then, and the check "a taken one is not taken" failed for a foreign
  // reason.
  const BUSY = 'Control+Alt+Q';
  const taken = new Set([BUSY]);
  const realRegister = globalShortcut.register.bind(globalShortcut);
  globalShortcut.register = (acc, fn) => (taken.has(acc) ? false : realRegister(acc, fn));


  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(SRC, 'preload.js'), contextIsolation: true },
  });
  await win.loadFile(path.join(SRC, 'renderer', 'settings.html'));
  const call = (code) => win.webContents.executeJavaScript(code, true);

  // The combinations for the check are the ones that are free on this machine.
  //
  // Before the check required the default combinations to be taken by the
  // application, and on a machine where another program holds them the check
  // failed: "the original hotkey is taken" turned out to be true, but for a
  // foreign reason, and everything fell apart after that. Now the combinations
  // are assigned by the settings, and the check does not depend on what runs
  // on the desktop.
  const free = (acc) => {
    const ok = globalShortcut.register(acc, () => {});
    if (ok) globalShortcut.unregister(acc);
    return ok;
  };
  const pickFree = (base) => {
    for (const suffix of ['', 'F13', 'F14', 'F15', 'F16']) {
      const acc = base + suffix;
      if (free(acc)) return acc;
    }
    return null;
  };
  const first = pickFree('Control+Alt+1');
  const second = pickFree('Control+Alt+2');
  const third = pickFree('Control+Alt+3');
  if (!first || !second || !third) {
    console.log('  FAIL: no three free combinations were found on this machine');
    app.exit(1);
    return;
  }
  await win.webContents.executeJavaScript(
    `window.puuush.saveSettings({ hotkey: ${JSON.stringify(first)}, imageHotkey: ${JSON.stringify(second)}, recordHotkey: ${JSON.stringify(third)} })`,
    true
  );
  await sleep(600);

  const before = await call(`window.puuush.getSettings()`);
  step(globalShortcut.isRegistered(before.hotkey), 'the original hotkey is taken', before.hotkey);
  step(globalShortcut.isRegistered(before.imageHotkey), 'the second combination is taken', before.imageHotkey);
  step(globalShortcut.isRegistered(before.recordHotkey), 'the third combination is taken', before.recordHotkey);

  const r = await call(`window.puuush.saveSettings({ hotkey: ${JSON.stringify(BUSY)} })`);
  step(r.hotkeyApplied === false, 'the answer: hotkeyApplied false', String(r.hotkeyApplied));
  step(globalShortcut.isRegistered(before.hotkey), 'the previous combination is in place after the refusal', '');
  step(r.hotkey === before.hotkey, 'the answer carries the rolled back value', r.hotkey);
  const disk = JSON.parse(fs.readFileSync(path.join(ud, 'settings.json'), 'utf8'));
  step(disk.hotkey === before.hotkey, 'the previous combination is on the disk', disk.hotkey);
  step(globalShortcut.isRegistered(before.hotkey), 'the previous combination is taken again', '');
  step(globalShortcut.isRegistered(before.imageHotkey), 'the second combination is not lost', '');
  step(!globalShortcut.isRegistered(BUSY), 'the taken one is not counted as registered', '');

  // A free combination is saved as before.
  const ok = await call(`window.puuush.saveSettings({ hotkey: 'Control+Alt+W' })`);
  step(ok.hotkeyApplied === true && ok.hotkey === 'Control+Alt+W' && globalShortcut.isRegistered('Control+Alt+W'),
    'a free combination is applied', '');

  // The settings window does not go to a file thrown into it.
  // The window opens at the request of the person, and in the test it must be
  // opened by hand: before, the check looked for it among the foreign windows
  // and did not find it, because a tray app does not open it by itself.
  // The settings window is opened by the main process itself: only it has the
  // navigation protection, and that is what must be checked.
  const settings = main.openSettings();
  await sleep(600);
  const w = settings;
  {
    const href = w.webContents.getURL();
    await w.webContents.executeJavaScript(`location.href = 'file://${os.tmpdir()}/'`).catch(() => {});
    await sleep(800);
    step(w.webContents.getURL() === href, 'the navigation of the settings window is forbidden', w.webContents.getURL());
  }

  win.destroy();
  try { fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (e) { /* the system will remove it */ }
  const failed = results.filter((x) => !x).length;
  console.log(failed ? `  failed: ${failed}` : '  all checks passed');
  app.exit(failed ? 1 : 0);
});
