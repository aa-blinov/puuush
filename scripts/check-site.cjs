'use strict';
/**
 * A check of the page of the site: it opens site/index.html and takes it
 * whole.
 *
 * The page is checked with a real Chromium, and not by reading the HTML: that
 * way both the line breaks and the presence of the pictures are visible.
 */
const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, nativeTheme } = require('electron');

const SITE = path.join(__dirname, '..', 'site');
const OUT = process.argv.includes('--dark') ? '/tmp/site-shot-dark.png' : '/tmp/site-shot.png';

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  // The theme of the site follows the system, therefore the page is checked in
  // both modes: the dark one is the main one in the app.
  nativeTheme.themeSource = process.argv.includes('--dark') ? 'dark' : 'light';
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true,
    backgroundColor: '#282828',
  });
  const errors = [];
  win.webContents.on('console-message', (...a) => {
    const ev = a[0];
    const modern = a.length === 1 && ev && typeof ev === 'object' && 'message' in ev;
    const level = modern ? ev.level : a[1];
    const message = String(modern ? ev.message : a[2]);
    // Two things belong to the local check, and not to the site: the warning
    // of Electron about the Content Security Policy is there only in an
    // unpackaged window, and a mismatch of the font loading mode happens
    // only on file://.
    if (/Electron Security Warning|credentials mode does not match/.test(message)) return;
    if (level >= 2) errors.push(message);
  });
  win.webContents.on('did-fail-load', (_e, c, d) => errors.push('FAIL ' + c + ' ' + d));

  // The links and the pictures are checked before the page is opened: a
  // relative path that does not exist becomes a broken picture in the
  // published site.
  const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="([^"#:]+)"/g)].map((m) => m[1]);
  const missing = refs.filter((ref) => !fs.existsSync(path.join(SITE, ref)));
  if (missing.length) errors.push('there are no such files: ' + missing.join(', '));

  await win.loadFile(path.join(SITE, 'index.html'));
  await new Promise((r) => setTimeout(r, 900));

  const height = await win.webContents.executeJavaScript(
    'Math.ceil(document.documentElement.scrollHeight)'
  );
  win.setBounds({ width: 1280, height: Math.min(height, 12000) });
  await new Promise((r) => setTimeout(r, 700));

  const image = await win.webContents.capturePage();
  fs.writeFileSync(OUT, image.toPNG());
  fs.writeFileSync(
    process.argv.includes('--dark') ? '/tmp/site-check-dark.json' : '/tmp/site-check.json',
    JSON.stringify({ errors, height, width: image.getSize().width, heightPx: image.getSize().height }, null, 2)
  );
  app.exit(0);
});
