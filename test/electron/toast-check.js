/**
 * The popup "is in the clipboard": it appears, takes no focus, replaces the
 * previous one and disappears on its own. Text from a foreign answer (a link
 * from the server) gets into the markup escaped.
 *
 * Run: npm run test:electron
 */
const path = require('path');
const { app, BrowserWindow } = require('electron');
const { showToast } = require(path.join(__dirname, '..', '..', 'src', 'toast.js'));
app.on('window-all-closed', () => {});
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
setTimeout(() => { console.error('  FAIL: did not fit into a minute'); process.exit(1); }, 60000).unref?.();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (ok, name, note = '') => { if (!ok) bad++; console.log(`  ${ok ? 'OK   ' : 'FAIL'} ${name} ${note}`); };

app.whenReady().then(async () => {
  const first = showToast('Link copied', 'https://x.example/a.png', 900);
  await sleep(700);
  check(first.isVisible(), 'the popup is visible');
  check(!first.isFocused(), 'the popup takes no focus');

  if (process.env.TOAST_SHOT) {
    const img = await first.webContents.capturePage();
    require('fs').writeFileSync(process.env.TOAST_SHOT, img.toPNG());
  }

  const second = showToast('<img src=x onerror=document.title=1>', '"><b>', 900);
  await sleep(200);
  check(first.isDestroyed(), 'the new popup replaces the previous one');
  await sleep(600);
  const html = await second.webContents.executeJavaScript('document.body.innerHTML');
  check(!/<img|<b>/.test(html), 'the text is escaped', '');
  await sleep(800);
  check(second.isDestroyed(), 'the popup disappeared on its own');
  check(BrowserWindow.getAllWindows().length === 0, 'no windows are left');
  app.exit(bad ? 1 : 0);
});
