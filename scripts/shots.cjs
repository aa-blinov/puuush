'use strict';
/**
 * Screenshots of the interface for the README.
 *
 * The windows are real: the built interface from src/renderer, a real
 * Chromium, a real dark theme. The data is fed by a stub of the bridge
 * (scripts/shots-preload.cjs), so that the shot does not depend on what lies
 * in the directory of the user.
 *
 *     npm run shots
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, nativeTheme, screen } = require('electron');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs');
/** The pictures of the site: the same windows, but in the form a person sees them. */
const SITE_MEDIA = path.join(ROOT, 'site', 'media');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const PRELOAD = path.join(__dirname, 'shots-preload.cjs');
const OVERLAY_PRELOAD = path.join(__dirname, 'shots-overlay-preload.cjs');

// The window translates the labels of the hosts: the main process needs only
// the names.
const MB = 1024 * 1024;
const HOSTS = [
  { name: 'x0', temp: true, max: 512 * MB },
  { name: 'uguu', temp: true, max: 128 * MB },
  { name: 'pomf2', temp: false, max: 100 * MB },
  { name: 'catbox', temp: false, max: 200 * MB },
  { name: 'litterbox', temp: true, max: 1024 * MB },
];
const DISPLAYS = [
  { id: '1', name: 'Built-in Display', width: 1920, height: 1080, scaleFactor: 1, primary: true, index: 1 },
  { id: '2', name: 'Studio Display', width: 2560, height: 1440, scaleFactor: 1, primary: false, index: 2 },
];

/**
 * The state the settings window is shot in.
 *
 * The hotkeys are the real defaults of the application, so that the picture
 * does not show a combination that no longer exists.
 */
const SETTINGS = {
  hotkey: 'CommandOrControl+Shift+S',
  imageHotkey: 'CommandOrControl+Shift+P',
  recordHotkey: 'CommandOrControl+Shift+M',
  recordMicrophone: true,
  recordSystemAudio: true,
  recordScreen: 'cursor',
  recordTarget: 'cloud',
  recordMicGain: 1,
  host: 'own',
  own: { base_url: 'https://media.example.com', write_key: 'secret-key' },
  openAfterUpload: false,
  keepLocalCopy: true,
  saveDir: '',
  lang: 'en',
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-shots-'));

/**
 * The progress of the work is written into a file: the stdout of Electron is
 * buffered when it is started from a console, and on a crash the message is
 * lost together with the process.
 */
const LOG = path.join(tmp, 'shots.log');
fs.writeFileSync(LOG, '');
const step = (message) => {
  fs.appendFileSync(LOG, message + '\n');
  console.log(message);
};

/** The state that the window gets from the stub of the bridge. */
let state = { settings: {}, hosts: [], history: [], displays: DISPLAYS };
/** A screenshot of the screen for the region picker window. */
let frame = { dataUrl: '', width: 0, height: 0 };

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * capturePage sometimes answers UnknownVizError, when Chromium is just
 * rebuilding the surface after a size change. That is no reason to bring down
 * the shots of the README: a few short retries take the ready frame.
 */
async function capturePage(win) {
  let last = null;
  for (let i = 0; i < 4; i++) {
    try {
      return await win.webContents.capturePage();
    } catch (e) {
      last = e;
      await wait(400);
    }
  }
  throw last;
}

/**
 * The settings window.
 *
 * For the README the shot goes whole: first we open the window narrow, then
 * we widen it by the content, so that the whole list gets into the frame. For
 * the site the window stays as it is: 720 by 700, and exactly what is visible
 * to a person who opened the settings is visible.
 */
async function shotSettings(name, next, opts = {}) {
  const dir = opts.dir || OUT;
  const full = opts.full !== false;
  state = { displays: DISPLAYS, ...next };

  const win = new BrowserWindow({
    width: 720,
    height: 700,
    show: true,
    backgroundColor: '#282828',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const errors = [];
  win.webContents.on('console-message', (...args) => {
    const ev = args[0];
    const modern = args.length === 1 && ev && typeof ev === 'object' && 'message' in ev;
    const message = modern ? ev.message : args[2];
    const level = modern ? ev.level : args[1];
    if (level >= 2) errors.push(String(message));
  });

  step(`  ${name}: loading the window`);
  await win.loadFile(path.join(RENDERER, 'settings.html'));
  await wait(700);

  if (full) {
    const height = await win.webContents.executeJavaScript(
      'Math.ceil(document.querySelector(".page").scrollHeight)'
    );
    win.setBounds({ width: 720, height: Math.min(height, 4000) });
    await wait(400);
    // The scrollbar in the frame is rubbish: on the shot the whole list is
    // needed, and the window in the app is scrolled anyway.
    await win.webContents.executeJavaScript(
      "document.documentElement.style.overflow = 'hidden'; document.body.style.overflow = 'hidden';"
    );
    await wait(150);
  }

  // A shot of one section: the window whole, and then the frame is cut along
  // the borders of the section. Scrolling is no good for this: capturePage
  // takes the visible part, and with a hidden window it stays at the
  // beginning of the page.
  let crop = null;
  if (opts.section) {
    crop = await win.webContents.executeJavaScript(
      `(function () {
        var heads = Array.from(document.querySelectorAll('h2'));
        var want = ${JSON.stringify(String(opts.section).toLowerCase())};
        var i = heads.findIndex(function (h) {
          return (h.textContent || '').toLowerCase().includes(want);
        });
        if (i < 0) return null;
        var y = function (el) { return Math.floor(el.getBoundingClientRect().top + window.scrollY); };
        var top = Math.max(0, y(heads[i]) - 16);
        var bottom = i + 1 < heads.length
          ? y(heads[i + 1]) - 12
          : document.documentElement.scrollHeight;
        return { top: top, height: bottom - top };
      })()`
    );
    await wait(200);
  }
  let image = await capturePage(win);
  if (crop && crop.height > 0) {
    const size = image.getSize();
    image = image.crop({
      x: 0,
      y: Math.min(crop.top, size.height - 1),
      width: size.width,
      height: Math.min(crop.height, size.height - Math.max(0, crop.top)),
    });
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), image.toPNG());
  win.destroy();
  if (errors.length) step(`  CONSOLE ERRORS (${name}): ${errors.join(' | ')}`);
  else step(`  ${name}: done`);
}

/**
 * The region picker window.
 *
 * The background is a shot of a real window with code: that way it is visible
 * that the frame picks out an area on somebody else's screen, and not on a
 * blank sheet.
 */
async function shotOverlay(opts = {}) {
  const dir = opts.dir || OUT;
  const name = opts.name || 'ui-overlay.png';
  const { width: SCREEN_W, height: SCREEN_H } = screen.getPrimaryDisplay().size;

  const desktop = new BrowserWindow({
    width: SCREEN_W,
    height: SCREEN_H,
    show: true,
    backgroundColor: '#1e1e1e',
  });
  await desktop.loadFile(path.join(tmp, 'desktop.html'));
  await wait(500);
  const shot = await capturePage(desktop);
  const dataUrl = 'data:image/png;base64,' + shot.toPNG().toString('base64');
  desktop.destroy();

  frame = { dataUrl, width: SCREEN_W, height: SCREEN_H, lang: 'en' };

  const win = new BrowserWindow({
    width: SCREEN_W,
    height: SCREEN_H,
    show: true,
    frame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: OVERLAY_PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const errors = [];
  win.webContents.on('console-message', (...args) => {
    const ev = args[0];
    const modern = args.length === 1 && ev && typeof ev === 'object' && 'message' in ev;
    const message = modern ? ev.message : args[2];
    const level = modern ? ev.level : args[1];
    if (level >= 2) errors.push(String(message));
  });

  await win.loadFile(path.join(RENDERER, 'overlay.html'));
  await wait(600);

  // Dragging the frame: the same coordinates as in the earlier shot, so that
  // the frame stays recognizable.
  await win.webContents.executeJavaScript(`
    (function () {
      var img = document.querySelector('img.shot');
      img.dispatchEvent(new MouseEvent('mousedown', { clientX: 430, clientY: 250, button: 0, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 1010, clientY: 640, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 1010, clientY: 640, bubbles: true }));
    })()
  `);
  await wait(400);

  const image = await capturePage(win);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), image.toPNG());
  win.destroy();
  if (errors.length) step(`  CONSOLE ERRORS (ui-overlay.png): ${errors.join(' | ')}`);
  else step('  ui-overlay.png: done');
}

/** The desktop of the background: a page with code, as a person sees it. */
function writeDesktop() {
  const lines = [
    ['const host = cfg.host || \'auto\';', 'keyword'],
    ['const chain = HOSTS.filter(h => h.name === host);', 'plain'],
    ['for (const h of chain) {', 'keyword'],
    ['  const url = await uploadTo(h, filePath);', 'plain'],
    ['  if (await verify(url, size, filePath)) return { url, host: h.name };', 'plain'],
    ['}', 'keyword'],
    ["throw new Error('no host returned a link');", 'error'],
  ];
  const body = lines
    .map(
      ([text, kind], index) =>
        `<div class="l ${kind}"><span class="n">${index + 10}</span>${text
          .replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
          .replace(/'([^']*)'/g, "<span class='s'>'$1'</span>")
          .replace(/\b(const|for|return|throw|await|new)\b/g, "<span class='k'>$1</span>")}</div>`
    )
    .join('\n');

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #1e1e1e; color: #d4d4d4; font: 15px/1.6 "DejaVu Sans Mono", monospace; }
    .side { position: absolute; left: 0; top: 0; bottom: 0; width: 248px; background: #252526; border-right: 1px solid #333; padding: 14px 0; }
    .side b { display: block; font-size: 12px; letter-spacing: .1em; text-transform: uppercase; color: #8a8a8a; padding: 8px 20px; }
    .side span { display: block; padding: 4px 20px; color: #c8c8c8; font-size: 14px; }
    .code { position: absolute; left: 248px; top: 0; right: 0; padding: 16px 20px; }
    .file { color: #6a9955; margin-bottom: 12px; }
    .l { white-space: pre; }
    .n { display: inline-block; width: 40px; color: #6a9955; }
    .k { color: #569cd6; } .s { color: #ce9178; } .error { color: #f44747; }
  </style></head><body>
    <div class="side">
      <b>Chats</b>
      <span>Team · releases</span>
      <span>Design review</span>
      <span>Backend · deploy</span>
      <span>Prod errors</span>
    </div>
    <div class="code">
      <div class="file">src/upload.js</div>
      ${body}
      <div class="file" style="margin-top:18px">server/index.js</div>
      <div class="l"><span class="n">30</span>const meta = <span class="k">await</span> writeUpload(cfg, filename, data);</div>
      <div class="l"><span class="n">31</span><span class="k">return</span> json(res, <span class="s">201</span>, meta);</div>
    </div>
  </body></html>`;

  fs.writeFileSync(path.join(tmp, 'desktop.html'), html);
}

app.on('window-all-closed', () => {});

ipcMain.handle('shot:state', () => state);
ipcMain.handle('shot:frame', () => frame);

app.whenReady().then(async () => {
  // The screenshots are taken in the dark theme: it is the main one in the app.
  nativeTheme.themeSource = 'dark';
  fs.mkdirSync(OUT, { recursive: true });
  writeDesktop();

  await shotSettings('ui-settings.png', {
    settings: SETTINGS,
    hosts: HOSTS,
    history: [],
  });

  await shotSettings('ui-settings-broken.png', {
    settings: {
      ...SETTINGS,
      own: { base_url: '', write_key: '' },
      host: 'auto',
      lang: 'en',
    },
    hosts: HOSTS,
    history: [],
    broken: 'settings.json ' + require('../src/locales/en.json')['store.broken'],
  });

  await shotOverlay();

  // The pictures of the site: the same windows in the form a person sees them.
  await shotSettings('puuush-settings.png', {
    settings: SETTINGS,
    hosts: HOSTS,
    history: [],
  }, { dir: SITE_MEDIA, full: false });

  await shotOverlay({ dir: SITE_MEDIA, name: 'puuush-picker.png' });

  // Recording: the settings window with the recording section. A separate
  // shot is needed, so that the README shows that recording exists, and not
  // only a screenshot.
  await shotSettings('ui-recording.png', {
    settings: SETTINGS,
    hosts: HOSTS,
    history: [],
  }, { section: 'recording' });

  await shotSettings('puuush-recording.png', {
    settings: SETTINGS,
    hosts: HOSTS,
    history: [],
  }, { dir: SITE_MEDIA, section: 'recording' });

  step('  everything is shot');
  fs.copyFileSync(LOG, path.join(OUT, '.shots.log'));
  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(0);
});
