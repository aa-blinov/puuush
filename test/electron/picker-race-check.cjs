 'use strict';
/**
 * An answer of the picker window that comes after it was closed does not bring
 * the app down.
 *
 * Several picker windows live on the screen. When a region is chosen on one of
 * them, the others close. The answer from them may come already after the
 * close, and before this gave "Object has been destroyed" in the IPC handler:
 * Electron showed a modal error window over everything, and the app looked
 * like it had crashed.
 *
 *     npm run test:electron
 */
const path = require('node:path');
const { app, BrowserWindow, ipcMain, nativeImage, screen } = require('electron');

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

app.whenReady().then(async () => {
  const { pickRegion } = require(path.join(SRC, 'capture.js'));
  const displays = screen.getAllDisplays().slice(0, 2);
  const image = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  );
  const frames = displays.map((display) => ({
    display,
    image,
    ratio: { x: 1, y: 1 },
  }));
  if (!frames.length) {
    console.log('  FAIL: no screens');
    app.exit(1);
    return;
  }

  // The window ids are remembered before the choice: after the close there is
  // no way to get to the webContents, and that is exactly what used to bring
  // the handler down.
  let picked = false;
  const senderIds = [];
  const p = pickRegion(frames).then((v) => {
    picked = true;
    return v;
  });

  await sleep(1500);
  const wins = BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('overlay.html'));
  for (const w of wins) senderIds.push(w.webContents.id);
  console.log(`  ${wins.length > 0 ? 'OK  ' : 'FAIL'} the picker windows opened: ${wins.length}`);

  // We choose on the last window.
  const last = wins[wins.length - 1];
  await last.webContents.executeJavaScript(
    "window.puuush.submitRegion({ x: 10, y: 10, width: 50, height: 40 })",
    true
  );
  const result = await Promise.race([p, sleep(8000).then(() => null)]);
  console.log(`  ${result ? 'OK  ' : 'FAIL'} the choice returned a region`);

  const left = BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('overlay.html')).length;
  console.log(`  ${left === 0 ? 'OK  ' : 'FAIL'} the other windows are closed: ${left} left`);

  // That very answer "from a closed window": we send an event with the id of a
  // sender that is already gone. The old code got to the destroyed window here
  // and threw an exception.
  let threw = null;
  try {
    for (const id of senderIds) {
      ipcMain.emit('puuush:region', { sender: { id } }, { x: 0, y: 0, width: 10, height: 10 });
    }
  } catch (e) {
    threw = e;
  }
  console.log(`  ${threw ? 'FAIL' : 'OK  '} an answer from a closed window does not bring the process down${threw ? ': ' + threw.message : ''}`);

  // An answer from a foreign window must not end the choice: every window has
  // its own subscription, and the comparison by numeric id keeps that rule.
  let foreignThrew = null;
  try {
    ipcMain.emit('puuush:region', { sender: { id: 999999 } }, { x: 0, y: 0, width: 11, height: 11 });
  } catch (e) {
    foreignThrew = e;
  }
  console.log(`  ${foreignThrew ? 'FAIL' : 'OK  '} an answer from a foreign window is ignored${foreignThrew ? ': ' + foreignThrew.message : ''}`);

  // We wait a little: an error in the handler would come asynchronously.
  await sleep(300);
  app.exit(picked && left === 0 && !threw && !foreignThrew ? 0 : 1);
});
