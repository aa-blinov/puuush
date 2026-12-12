/**
 * The gallery over the mock of the bridge (gallery-preload.cjs): the loading
 * skeletons, the grid and the list of the missing files, the preview of a
 * picture and a video — the Modal and the VideoPlayer of the kit, closing on
 * Esc, the status Notice after an action.
 *
 * Run: npm run test:electron
 */
const path = require('path');
const { app, BrowserWindow } = require('electron');

app.on('window-all-closed', () => {});
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
setTimeout(() => { console.error('  FAIL: the check did not fit into a minute'); process.exit(1); }, 60000).unref?.();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (ok, name, note = '') => { if (!ok) bad++; console.log(`  ${ok ? 'OK   ' : 'FAIL'} ${name} ${note}`); };

app.whenReady().then(async () => {
  const errors = [];
  const win = new BrowserWindow({
    width: 1000,
    height: 800,
    show: true,
    backgroundColor: '#282828',
    webPreferences: {
      preload: path.join(__dirname, 'gallery-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.on('console-message', (_event, level, message) => {
    // level 3 is an error. The failure to load the fake clip.webm is not counted as a failure of the check.
    if (level >= 3 && !/clip\.webm/.test(message)) errors.push(message);
  });
  const run = (js) => win.webContents.executeJavaScript(js);
  const waitFor = async (js, label) => {
    for (let i = 0; i < 60; i++) {
      if (await run(js)) return true;
      await sleep(150);
    }
    check(false, label);
    return false;
  };

  await win.loadFile(path.join(__dirname, '..', '..', 'src', 'renderer', 'gallery.html'));

  // While the bridge answers (700 ms in the mock), the skeletons are visible,
  // not an empty grid.
  check(await waitFor(
    `document.querySelectorAll('.animate-pulse').length >= 3`,
    'the loading skeletons are shown',
  ), 'the loading skeletons are shown');

  await waitFor(`document.querySelectorAll('article').length === 2`, 'the cards loaded');
  check(await run(`document.querySelectorAll('article').length`) === 2, 'two cards in the grid');
  check(await run(`document.body.textContent.includes('gone.png')`), 'the missing file as a line under the grid');
  // The lazy player mounts on the intersection; in the overlapped test window
  // the observer stays silent — we point at it explicitly, as a person would.
  await run(`(function () {
    var el = document.querySelector('[data-testid="video-thumb"]');
    if (el) el.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
  })()`);
  check(await waitFor(`!!document.querySelector('article [role="region"]')`, 'the video thumbnail is the player of the kit'),
    'the video thumbnail is the player of the kit');

  // The F2 regression: the handler of the card does not intercept the Enter of
  // the buttons inside it (otherwise the native activation of the button dies
  // and the preview opens instead of the copying). We check the contract of
  // the handler (defaultPrevented) and the chain of the click: a trusted input
  // in an overlapped test window of Chromium does not reach the activation,
  // although in a visible window it works for the user.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('article button'))
      .find((x) => x.textContent.trim() === 'Copy link');
    if (b) b.focus();
  })()`);
  await sleep(300);
  check(await run(`(function () {
    var b = Array.from(document.querySelectorAll('article button'))
      .find((x) => x.textContent.trim() === 'Copy link');
    var ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    b.dispatchEvent(ev);
    return !ev.defaultPrevented;
  })()`), 'the Enter on Copy link is not intercepted by the card');
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('article button'))
      .find((x) => x.textContent.trim() === 'Copy link');
    if (b) b.click();
  })()`);
  await sleep(400);
  check(await run(`window.puuush.__actions().includes('img1:copy-link')`),
    'the click on Copy link copies');
  check(!(await run(`!!document.querySelector('[aria-modal="true"]')`)), 'the preview did not open after the Enter on the button');

  // The preview of a picture: the Modal of the kit with the file name and the
  // picture itself.
  await run(`(function () {
    var b = document.querySelector('button[aria-label="Preview shot-one.png"]');
    if (b) b.click();
  })()`);
  await waitFor(`!!document.querySelector('[aria-modal="true"]')`, 'the Modal of the picture opened');
  check(await run(`document.querySelector('[aria-modal="true"] h2')?.textContent`) === 'shot-one.png',
    'the title of the Modal is the file name');
  check(await run(`document.querySelector('[aria-modal="true"] img')?.naturalWidth`) === 1,
    'the picture in the Modal reached the screen');

  // F5: from the preview the main action is available at once, without closing
  // and looking for the card.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('[aria-modal="true"] button'))
      .find((x) => x.textContent.trim() === 'Copy link');
    if (b) b.click();
  })()`);
  await waitFor(`document.body.textContent.includes('Link copied: shot-one.png')`, 'the copying from the preview');

  // Closing with the button in the footer of the Modal.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('[aria-modal="true"] button'))
      .find((x) => x.textContent.trim() === 'Close');
    if (b) b.click();
  })()`);
  // We check the closing by the state: the deactivate() of the Modal returns
  // the focus to the trigger. We do not check the departure of the node from
  // the DOM — the exit animation of the kit does not finish on an overlapped
  // window (rAF is paused), the node stays hanging.
  check(await waitFor(`document.activeElement?.textContent.trim() === 'Copy link'`, 'the Modal closed with the button'),
    'the Modal closed with the button');

  // The preview of a video: the Enter on the card opens a Modal with the
  // VideoPlayer of the kit. The file itself is unreachable (port 9), so the
  // player is checked, not the frame.
  await run(`(function () {
    var cards = document.querySelectorAll('article');
    var card = cards[1];
    if (card) card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  await waitFor(`!!document.querySelector('[aria-modal="true"]')`, 'the Modal of the video opened');
  check(await run(`!!document.querySelector('[aria-modal="true"] [role="region"]')`),
    'the video plays with the player of the kit');

  // Esc closes the Modal and returns the world to the cards.
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  check(await waitFor(`document.activeElement?.textContent.trim() === 'Copy link'`, 'the Modal closed on Esc'),
    'the Modal closed on Esc');

  // A long recording name does not wrap: the text-wrap in the styles of the
  // window must not reset the nowrap of the truncate.
  check(await run(`(function () {
    var p = document.querySelectorAll('article p[title]')[1];
    return !!p && getComputedStyle(p).whiteSpace === 'nowrap' && p.scrollWidth <= p.clientWidth + 1;
  })()`), 'a long name is cut, not wrapped');

  // "More" is the Menu of the kit: it opens, a point performs the action, the
  // menu closes.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('article button'))
      .find((x) => x.textContent.trim() === 'More');
    if (b) b.click();
  })()`);
  await waitFor(`!!document.querySelector('[role="menu"]')`, 'the "More" Menu opened');
  check(await run(`!!document.querySelector('[role="menuitem"]')`), 'the points of the Menu are in place');
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((x) => x.textContent.trim() === 'Open file');
    if (b) b.click();
  })()`);
  await waitFor(`document.body.textContent.includes('Done')`, 'the action from the Menu');
  check(await waitFor(
    `(function () {
      var b = Array.from(document.querySelectorAll('article button'))
        .find((x) => x.textContent.trim() === 'More');
      return !!b && b.getAttribute('aria-expanded') === 'false';
    })()`, 'the Menu closed after the choice'), 'the Menu closed after the choice');

  // The status after an action — the Notice of the kit with the words from the
  // dictionary.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('article button'))
      .find((x) => x.textContent.trim() === 'Copy link');
    if (b) b.click();
  })()`);
  await waitFor(`document.body.textContent.includes('Link copied')`, 'the status after the action');
  check(await run(`!!document.querySelector('[role="status"]')`), 'the status is shown by a Notice');

  check(errors.length === 0, 'there are no errors in the console', errors.join(' | ').slice(0, 200));
  console.log(bad ? `  failed: ${bad}` : '  all good');
  app.exit(bad ? 1 : 0);
});
