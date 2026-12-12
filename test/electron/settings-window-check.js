'use strict';
/**
 * A check of the live settings window.
 *
 * The window that opens is a real one, with a real preload and a real store:
 * the settings file is written into a temporary directory, and the check looks
 * that after the action of the person the file holds exactly what he chose.
 *
 * Before the logic of the window lived in settings.js and was checked only by
 * reading the code. After the move of the interface to Svelte the behaviour
 * became the state of a component, and it has to be checked for real: the
 * value in the field, the value on the disk and the caption on the screen are
 * three different things, and they must agree.
 *
 *     npm run test:electron
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron');

const SRC = path.join(__dirname, '..', '..', 'src');
const VERSION = require('../../package.json').version;

const results = [];
const step = (ok, name, note) => {
  results.push({ ok, name, note: note || '' });
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ': ' + note : ''}`);
};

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


app.whenReady().then(async () => {
  // A directory of the data of its own: the check must not touch the settings
  // of the person.
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-settings-'));
  app.setPath('userData', ud);
  // The default language is now the system locale; the test needs a
  // deterministic English start, so we seed it explicitly before the first read
  // of the settings.
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ lang: 'en' }));

  const store = require(path.join(SRC, 'store.js'));
  const { HOSTS } = require(path.join(SRC, 'upload.js'));

  // The same channels as in the main process: the test checks the window, not
  // the IPC.
  ipcMain.handle('puuush:get-settings', () => store.getSettings());
  ipcMain.handle('puuush:broken-settings', () => store.brokenReason());
  // A taken combination: the main process rolls the field back and says that
  // it was not applied.
  ipcMain.handle('puuush:save-settings', (_e, patch) => {
    if (patch && patch.hotkey === 'Control+Alt+Q') {
      return { ...store.getSettings(), hotkeyApplied: false, imageHotkeyApplied: true };
    }
    return store.setSettings(patch || {});
  });
  ipcMain.handle('puuush:get-history', () => store.getHistory());
  ipcMain.handle('puuush:clear-history', () => store.clearHistory());
  ipcMain.handle('puuush:hosts', () => HOSTS.map((h) => ({ name: h.name, temp: h.temp })));
  ipcMain.handle('puuush:displays', () => [
    { id: '1', name: 'Built-in', width: 1920, height: 1080, scaleFactor: 1, primary: true, index: 1 },
    { id: '2', name: 'External', width: 2560, height: 1440, scaleFactor: 1, primary: false, index: 2 },
  ]);
  // The order from the speed check must get into the "auto" caption, and not
  // stay only in an invisible setting.
  store.setSettings({ hostOrder: ['uguu', 'x0'] });
  // A synchronous answer about the language: the window asks for it before the
  // first paint.
  ipcMain.on('puuush:lang', (e) => { e.returnValue = store.getSettings().lang; });

  const win = new BrowserWindow({
    width: 720,
    height: 700,
    show: false,
    title: 'puuush',
    icon: path.join(SRC, '..', 'assets', 'icon.ico'),
    autoHideMenuBar: true,
    // As in main.js: Windows draws the window buttons, the color of the band
    // is the color of the theme.
    titleBarStyle: 'hidden',
    titleBarOverlay: nativeTheme.shouldUseDarkColors
      ? { color: '#282828', symbolColor: '#ebdbb2', height: 40 }
      : { color: '#fbf1c7', symbolColor: '#3c3836', height: 40 },
    webPreferences: {
      preload: path.join(SRC, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const errors = [];
  win.webContents.on('console-message', (...args) => {
    const ev = args[0];
    const modern = args.length === 1 && ev && typeof ev === 'object' && 'message' in ev;
    if ((modern ? ev.level : args[1]) >= 2) {
      const message = String(modern ? ev.message : args[2]);
      errors.push(message);
      console.log('  the console of the window: ' + message);
    }
  });
  win.webContents.on('preload-error', (_e, p, e) => errors.push('preload ' + e.message));

  await win.loadFile(path.join(SRC, 'renderer', 'settings.html'));
  await new Promise((r) => setTimeout(r, 1200));

  /** Runs the code in the window and returns the result. */
  const run = (code) => win.webContents.executeJavaScript(code, true);

  const pageChrome = await run(`(function () {
    var title = document.querySelector('header h1');
    var header = document.querySelector('header');
    var headerActions = header && header.querySelector(':scope > div:last-child');
    var actions = Array.from(document.querySelectorAll('.settings-action'));
    var headerRect = header && header.getBoundingClientRect();
    var actionsRect = headerActions && headerActions.getBoundingClientRect();
    return {
      title: title ? title.textContent.trim() : '',
      documentTitle: document.title,
      version: (document.querySelector('.app-version')?.textContent || '').trim(),
      galleryRight: !!(headerRect && actionsRect && actionsRect.right >= headerRect.right - 1),
      gallery: Array.from(document.querySelectorAll('button')).some(function (button) {
        return /gallery|галере/i.test(button.textContent || '');
      }),
      historySection: Array.from(document.querySelectorAll('main > section h2')).some(function (heading) {
        return /history|история/i.test(heading.textContent || '');
      }),
      actionsRight: actions.length > 0 && actions.every(function (row) {
        return getComputedStyle(row).justifyContent === 'flex-end';
      }),
      dots: document.querySelectorAll('.rounded-full').length +
        (document.body.innerText.includes('·') ? 1 : 0)
    };
  })()`);
  step(pageChrome.title === 'Settings', 'the title of the page is translated', pageChrome.title);
  step(pageChrome.documentTitle === 'puuush — settings',
    'the system title of the window holds the name of the section', pageChrome.documentTitle);
  step(pageChrome.version === `v${VERSION}`, 'the version number is visible in the settings', pageChrome.version);
  step(pageChrome.galleryRight, 'the version and the gallery are aligned to the right', String(pageChrome.galleryRight));
  step(pageChrome.gallery && !pageChrome.historySection,
    'the gallery is reachable from the settings without a second history block', String(pageChrome.gallery));
  step(await run(`(function () {
    var els = document.querySelectorAll('header button, header .app-version');
    var last = els[els.length - 1];
    return !!last && last.tagName === 'BUTTON' && last.textContent.trim() === 'Open gallery';
  })()`), 'Open gallery is the rightmost element of the header', '');
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('header button'))
      .find((x) => x.textContent.trim() === 'Shortcuts');
    if (b) b.click();
  })()`);
  await new Promise((r) => setTimeout(r, 700));
  step(await run(`!!document.querySelector('[role="dialog"]') && document.querySelector('[role="dialog"]').textContent.includes('Shift')`),
    'the hotkey dialog shows the combinations', '');
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('[role="dialog"] button'))
      .find((x) => x.textContent.trim() === 'Close');
    if (b) b.click();
  })()`);
  await new Promise((r) => setTimeout(r, 400));
  step(pageChrome.actionsRight, 'the action buttons stand on the right', String(pageChrome.actionsRight));
  // The round dots in the window are only functional: the status badge at the
  // bottom and the warning Notice of the host (a fresh profile without the own
  // server).
  step(pageChrome.dots === 2, 'the dots are only at the status and the warning', String(pageChrome.dots));

  // --- the native frame of the window and the rhythm of the sections --------
  const chrome = await run(`(function () {
    var sections = Array.from(document.querySelectorAll('main > section'));
    var second = sections[1] || null;
    var separator = second ? second.querySelector('[role="separator"]') : null;
    var content = second ? second.querySelector('.mt-comfortable') : null;
    return {
      sections: sections.length,
      separators: document.querySelectorAll('main > section [role="separator"]').length,
      sectionGap: second ? parseFloat(getComputedStyle(second).marginTop) : -1,
      separatorGap: separator ? parseFloat(getComputedStyle(separator).marginBottom) : -1,
      contentGap: content ? parseFloat(getComputedStyle(content).marginTop) : -1
    };
  })()`);
  // The overlay of the title is drawn over the content (unlike the native
  // frame, where the content is already inside the window), and the .window-drag
  // band at the top of the page drags the window.
  step(win.getContentBounds().height === win.getBounds().height,
    'the overlay of the title is over the content', `${win.getBounds().height}/${win.getContentBounds().height}`);
  step(await run(`(function () {
    var el = document.querySelector('.window-drag');
    return !!el && getComputedStyle(el).webkitAppRegion === 'drag';
  })()`), 'the top band drags the window');
  step(win.getTitle() === 'puuush — settings' && win.isMenuBarVisible() === false,
    'the translated title of the window and the absence of the menu bar', win.getTitle());
  // The sections are cards (1.8.2): the surface separates the block, there is
  // no separator line between them; the rhythm is the indent of the section 32
  // and of the title 16 from the fields on the Chinese scale.
  step(chrome.separators === 0, 'the card sections without separator lines', chrome.separators + '/' + chrome.sections);
  step(chrome.sectionGap === 32 && chrome.contentGap === 16,
    'the vertical rhythm of the sections on the Chinese scale',
    [chrome.sectionGap, chrome.contentGap].join('/'));

  // --- the hotkey field and the list of the hosts --------------------------
  const start = await run(`(function () {
    var hotkey = document.getElementById('hotkey');
    var imageHotkey = document.getElementById('imageHotkey');
    var recordHotkey = document.getElementById('recordHotkey');
    var host = document.getElementById('host');
    return {
      hotkey: hotkey ? hotkey.value : null,
      imageHotkey: imageHotkey ? imageHotkey.value : null,
      recordHotkey: recordHotkey ? recordHotkey.value : null,
      hosts: host ? host.options.length : 0,
      autoLabel: host && host.options[0] ? host.options[0].textContent : '',
      ownVisible: document.getElementById('ownBox') ? document.getElementById('ownBox').style.display : null,
      s3Visible: document.getElementById('s3Box') ? document.getElementById('s3Box').style.display : null,
      s3Option: host ? Array.prototype.some.call(host.options, function (o) { return o.value === 's3'; }) : false,
      speedButton: !!Array.from(document.querySelectorAll('button')).find(function (b) {
        return /speed|скорост/i.test(b.textContent || '');
      }),
      micBox: !!document.getElementById('recordMicrophone'),
      recordButton: !!Array.from(document.querySelectorAll('button')).find(function (b) {
        return /Record|Записать/i.test(b.textContent || '');
      }),
      recordScreen: document.getElementById('recordScreen') ? document.getElementById('recordScreen').value : null,
      screenOptions: document.getElementById('recordScreen') ? document.getElementById('recordScreen').options.length : 0,
      externalLabel: document.getElementById('recordScreen')
        ? Array.from(document.getElementById('recordScreen').options).map(function (o) { return o.textContent; }).find(function (t) { return /External/.test(t); })
        : '',
    };
  })()`);

  // On macOS the combinations are shown as icons, on the other systems as
  // words.
  const mac = process.platform === 'darwin';
  step(start.hotkey === (mac ? '⌘⇧S' : 'Ctrl+Shift+S'), 'the hotkey was filled in', start.hotkey);
  step(start.imageHotkey === (mac ? '⌘⇧P' : 'Ctrl+Shift+P'), 'the hotkey of the picture into the clipboard was filled in', start.imageHotkey);
  step(start.recordHotkey === (mac ? '⌘⇧M' : 'Ctrl+Shift+M'), 'the hotkey of the recording was filled in', start.recordHotkey);
  step(start.micBox, 'the microphone checkbox is in place', String(start.micBox));
  step(start.recordButton, 'the record button is in place', String(start.recordButton));
  step(start.recordScreen === 'cursor', 'by default the recording takes the screen under the cursor', start.recordScreen);
  step(start.screenOptions >= 4, 'the screens are in the choice of the recording', String(start.screenOptions));
  step(/External/.test(start.externalLabel || '') && /2560×1440/.test(start.externalLabel || ''),
    'a concrete screen is visible with the resolution', start.externalLabel);
  step(start.hosts >= 6, 'the options of the host', String(start.hosts));
  step(
    /uguu,\s*x0/.test(start.autoLabel),
    'the auto caption begins with the measured order',
    start.autoLabel
  );
  step(start.speedButton, 'the speed check button is in place', String(start.speedButton));
  step(start.ownVisible === 'block', 'the block of the own server is visible in the auto mode', start.ownVisible);
  step(start.s3Visible === 'block', 'the S3 block is visible in the auto mode', start.s3Visible);
  step(start.s3Option, 'S3 is in the list of the hosts', String(start.s3Option));

  // --- the choice of a concrete screen -----------------------------------
  await run(`(function () {
    var screen = document.getElementById('recordScreen');
    screen.value = '2';
    screen.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  step(store.getSettings().recordScreen === '2', 'the concrete screen was written to the disk', store.getSettings().recordScreen);
  step(store.getSettings().recordAllScreens === false, 'the old "all screens" is off for one monitor', String(store.getSettings().recordAllScreens));

  // --- the change of the host --------------------------------------------
  await run(`(function () {
    var host = document.getElementById('host');
    host.value = 'catbox';
    host.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  const afterHost = await run(`(function () {
    return {
      value: document.getElementById('host').value,
      ownVisible: document.getElementById('ownBox').style.display,
      s3Visible: document.getElementById('s3Box').style.display,
      text: document.body.innerText,
    };
  })()`);

  step(afterHost.value === 'catbox', 'the host was switched', afterHost.value);
  step(afterHost.ownVisible === 'none', 'the own server is hidden in the public mode', afterHost.ownVisible);
  step(afterHost.s3Visible === 'none', 'S3 is hidden in the public mode', afterHost.s3Visible);
  step(
    afterHost.text.includes('public host'),
    'the warning about the public hosting',
    ''
  );
  step(store.getSettings().host === 'catbox', 'the host was written to the disk', store.getSettings().host);

  // --- the address and the key of the own server --------------------------
  await run(`(function () {
    var url = document.getElementById('ownUrl');
    url.value = 'https://media.example.com';
    url.dispatchEvent(new Event('input', { bubbles: true }));
    url.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  const saved = store.getSettings();
  step(
    saved.own.base_url === 'https://media.example.com',
    'the address of the own server was written',
    saved.own.base_url
  );

  // In the "auto" mode with an address but without a key, the app must say
  // that the screenshot goes outward. This is exactly the place where the
  // product promises the person privacy.
  const warn = await run(`(function () {
    var host = document.getElementById('host');
    host.value = 'auto';
    host.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  const afterAuto = await run(`document.body.innerText`);
  step(
    afterAuto.includes('public host'),
    'without a key the app warns about the external hosting',
    ''
  );

  // The hint under the key depends on the mode: in "only the own server" the
  // external hosting is not promised, because nothing goes there.
  await run(`(function () {
    var host = document.getElementById('host');
    host.value = 'own';
    host.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  const ownText = await run(`document.body.textContent`);
  step(ownText.includes('the upload fails') && !ownText.includes('goes to a public host'),
    'in the own mode the hint of the key does not promise an external hosting', '');
  await run(`(function () {
    var host = document.getElementById('host');
    host.value = 'auto';
    host.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  // --- S3: the fields are written one by one, the "only S3" mode keeps its own box --
  await run(`(function () {
    var host = document.getElementById('host');
    host.value = 's3';
    host.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  const s3Mode = await run(`(function () {
    return {
      ownVisible: document.getElementById('ownBox').style.display,
      s3Visible: document.getElementById('s3Box').style.display,
      text: document.body.innerText,
    };
  })()`);
  step(s3Mode.ownVisible === 'none' && s3Mode.s3Visible === 'block',
    'in the S3 mode its own box is open, and the own server is hidden',
    s3Mode.ownVisible + '/' + s3Mode.s3Visible);
  step(s3Mode.text.includes('anonymous readers'),
    'the S3 hint explains about the public bucket', '');

  // The fields are filled in just like the address of the own server: one by
  // one, on change.
  await run(`(function () {
    var fields = {
      s3Endpoint: 'https://s3.example.com',
      s3Bucket: 'puuush',
      s3Access: 'key-id',
      s3Secret: 'secret',
      s3PublicBase: 'https://cdn.example.com/puuush',
    };
    for (var id in fields) {
      var el = document.getElementById(id);
      el.value = fields[id];
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  })()`);
  await new Promise((r) => setTimeout(r, 800));
  const s3Saved = store.getSettings();
  step(
    s3Saved.host === 's3' &&
      s3Saved.s3.endpoint === 'https://s3.example.com' &&
      s3Saved.s3.bucket === 'puuush' &&
      s3Saved.s3.access_key === 'key-id' &&
      s3Saved.s3.secret_key === 'secret' &&
      s3Saved.s3.public_base === 'https://cdn.example.com/puuush',
    'the S3 fields were written to the disk whole',
    JSON.stringify(s3Saved.s3)
  );
  step(
    (await run(`document.body.innerText`)).includes('the upload will not happen'),
    'in the S3 mode the hint promises privacy, and not an external hosting', ''
  );
  await run(`(function () {
    var host = document.getElementById('host');
    host.value = 'auto';
    host.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  // --- the recording of a hotkey: the key by the physical code, a taken combination -----
  // The window is hidden and without focus: a real focus() event will not be
  // sent.
  await run(`document.getElementById('hotkey').dispatchEvent(new FocusEvent('focus'))`);
  await new Promise((r) => setTimeout(r, 200));
  // A Russian layout: the key gives "й", the code stays KeyQ.
  await run(`window.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'й', code: 'KeyQ', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }))`);
  await new Promise((r) => setTimeout(r, 600));
  const afterTaken = await run(`({
    value: document.getElementById('hotkey').value,
    text: document.body.textContent })`);
  step(afterTaken.value === (mac ? '⌘⇧S' : 'Ctrl+Shift+S'),
    'a taken combination: the field keeps the previous one', afterTaken.value);
  step(afterTaken.text.includes('another application is holding it'),
    'a taken combination: the message "taken"', '');
  await run(`document.getElementById('hotkey').dispatchEvent(new FocusEvent('blur'))`);

  // --- the dragging of a file --------------------------------------------
  const drops = await run(`(function () {
    var over = new Event('dragover', { bubbles: true, cancelable: true });
    var drop = new Event('drop', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(over);
    document.body.dispatchEvent(drop);
    return { over: over.defaultPrevented, drop: drop.defaultPrevented };
  })()`);
  step(drops.over && drops.drop, 'a drop outside the zone is cancelled: the window will not go to a file', JSON.stringify(drops));

  // The upload zone gets a drop: a synthetic File has no path, and the window
  // answers exactly with that, which means the handler of the zone reached
  // onFilesPicked.
  await run(`(function () {
    var zone = document.querySelector('[role="button"][tabindex]');
    var dt = new DataTransfer();
    dt.items.add(new File(['x'], 'a.png'));
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  step((await run(`document.body.textContent`)).includes('could not work out the path'),
    'the upload zone got a drop', '');

  // --- the autostart: the checkbox only where Electron can do it ------------
  const hasLogin = await run(`!!document.getElementById('launchAtLogin')`);
  step(hasLogin === (process.platform !== 'linux'), 'the autostart checkbox by the platform', String(hasLogin));
  if (hasLogin) {
    await run(`(function () {
      var box = document.getElementById('launchAtLogin');
      box.checked = true;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 600));
    step(store.getSettings().launchAtLogin === true, 'the autostart was written to the disk', '');
  }

  // --- the language ------------------------------------------------------
  // English by default: the window opens in it, even if the system has a
  // Russian locale. Russian is turned on by the person.
  // textContent, and not innerText: innerText gives the text as it is drawn,
  // that is in small capitals, and the titles of the sections are in capitals.
  const defaultLang = await run(`document.body.textContent`);
  step(
    defaultLang.includes('Settings.') && !defaultLang.includes('Настройки.'),
    'English by default',
    ''
  );

  const buttons = await run(
    `Array.from(document.querySelectorAll('[role="group"][aria-label] button')).map((b) => b.textContent.trim())`
  );
  step(buttons[0] === 'English' && buttons[1] === 'Русский',
    'the language switch is in place (then the segments of the theme)', JSON.stringify(buttons));

  await run(`(function () {
    var b = Array.from(document.querySelectorAll('[role="group"][aria-label] button'))
      .find((x) => x.textContent.trim() === 'Русский');
    if (b) b.click();
  })()`);
  await new Promise((r) => setTimeout(r, 700));

  const afterLang = await run(`document.body.textContent`);
  step(
    afterLang.includes('Настройки.') && afterLang.includes('Горячая клавиша'),
    'Russian is turned on on the fly',
    ''
  );
  step(await run(`document.querySelector('header h1').textContent.trim()`) === 'Настройки',
    'the title of the settings is translated without a dictionary key', 'Настройки');
  step(await run(`document.title`) === 'puuush — настройки',
    'the title of the system frame is translated together with the window', await run(`document.title`));
  step(store.getSettings().lang === 'ru', 'the language was written to the disk', store.getSettings().lang);

  // Back to English: the window must not stay in the old language.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('[role="group"][aria-label] button'))
      .find((x) => x.textContent.trim() === 'English');
    if (b) b.click();
  })()`);
  await new Promise((r) => setTimeout(r, 700));
  const back = await run(`document.body.textContent`);
  step(back.includes('Settings.') && store.getSettings().lang === 'en',
    'back to English', store.getSettings().lang);

  // --- the checkboxes ----------------------------------------------------
  await run(`(function () {
    var box = document.getElementById('keepLocalCopy');
    box.checked = false;
    box.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  const afterBox = store.getSettings();
  step(afterBox.keepLocalCopy === false, 'the checkbox "keep the screenshots" was written', String(afterBox.keepLocalCopy));

  // --- the field of the folder -------------------------------------------
  await run(`(function () {
    var dir = document.getElementById('saveDir');
    dir.value = '/tmp/puuush-shots';
    dir.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  step(store.getSettings().saveDir === '/tmp/puuush-shots', 'the folder for the screenshots was written', store.getSettings().saveDir);

  // A folder inside an ordinary file is no good: the settings do not stand on
  // it, and the field returns to the one on the disk. We build the path from a
  // temporary file, and not from /etc/passwd: on Windows such a path becomes
  // C:\etc\passwd and is created.
  const notADir = path.join(ud, 'not-a-dir');
  fs.writeFileSync(notADir, 'x');
  await run(`(function () {
    var dir = document.getElementById('saveDir');
    dir.value = ${JSON.stringify(path.join(notADir, 'shots'))};
    dir.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  step(store.getSettings().saveDir === '/tmp/puuush-shots', 'the bad folder was not written', store.getSettings().saveDir);

  // The window creates the nested folder itself, and the screenshots go exactly
  // there.
  const nested = path.join(ud, 'shots', 'deep', 'er');
  await run(`(function () {
    var dir = document.getElementById('saveDir');
    dir.value = ${JSON.stringify(nested)};
    dir.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  const dirNow = store.shotsDir();
  step(dirNow === path.resolve(nested) && fs.existsSync(dirNow), 'the nested folder was created for the screenshots', dirNow);

  // --- the errors in the console ------------------------------------------
  step(errors.length === 0, 'there are no errors in the console', errors.join(' | '));

  win.destroy();
  // Windows keeps the Chromium cache open until the app exits, so the
  // temporary folder may not be removed here. This is not a failure of the
  // check: the system will remove the folder itself.
  try {
    fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch (e) {
    /* a temporary folder, the system will remove it */
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `  failed: ${failed}` : '  all checks passed');
  app.exit(failed ? 1 : 0);
});
