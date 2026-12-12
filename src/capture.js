'use strict';
/**
 * Capturing a region of the screen.
 *
 * The screenshot is taken BEFORE the picker window appears — otherwise the
 * window ends up in the frame and we pick a region on a picture that has
 * this very window inside it. Then we show a transparent fullscreen window
 * with that screenshot, the user drags the frame, and we cut the original
 * nativeImage, not the picture from the renderer.
 *
 * No native modules on purpose: otherwise three separate builds instead of one.
 *
 * The cut is in the pixels of the frame, not of the pointer. display.scaleFactor
 * lies on some systems, so the scale is taken from the actual size of the
 * frame (see grabDisplay): otherwise a shot on Retina comes out half the
 * size and from the wrong place.
 */

const path = require('node:path');
const fs = require('node:fs');
const { desktopCapturer, screen, BrowserWindow, ipcMain } = require('electron');
const { t, getLang } = require('./i18n');
const store = require('./store');

/** The display the cursor is on right now. */
function displayUnderCursor() {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

/**
 * The wanted size of the screenshot in physical pixels.
 *
 * With the Retina scale taken into account: on Retina the frame is twice the
 * logical size, and cutting out of it gives the real resolution of the screen.
 */
function frameSize(display) {
  const scale = display.scaleFactor || 1;
  return {
    width: Math.round(display.size.width * scale),
    height: Math.round(display.size.height * scale),
  };
}

/**
 * A screenshot of the screen in physical pixels (with the Retina scale).
 *
 * `sources` are passed in, so the set of screens is taken with one
 * desktopCapturer call: each call costs hundreds of milliseconds, and there
 * may be three screens.
 */
async function grabDisplay(display, sources, used = new Set()) {
  if (!sources.length) throw new Error(t('capture.noDisplays'));

  // We look for exactly the screen the source belongs to. On a mismatch the
  // old code took sources[0], that is the first one that turned up: with two
  // monitors the picker opened on one screen and the shot was cut from
  // another. Silently.
  const src = matchSource(sources, display, used);
  if (!src) {
    const seen = sources.map((s) => s.display_id || t('capture.empty')).join(', ');
    throw new Error(t('capture.screenNotFound', { id: display.id, seen }));
  }
  used.add(src);

  const image = src.thumbnail;
  if (!image || image.isEmpty()) throw new Error(t('capture.emptyShot'));

  // The scale is taken from the actual size of the frame, not from
  // display.scaleFactor. The requested size and the received one do not
  // always match: on Linux with fractional scaling, on a monitor without
  // honest HiDPI, or when the compositor squeezes the frame, Electron hands
  // over a different number. Counting by the requested one would cut the
  // wrong place, and that is not visible anywhere.
  const got = image.getSize();
  const ratio = {
    x: got.width / (display.bounds.width || 1),
    y: got.height / (display.bounds.height || 1),
  };
  return { image, ratio, size: got };
}

/**
 * Which source belongs to the screen.
 *
 * display_id is the most reliable sign, but on some systems it does not match
 * what desktopCapturer hands over: there the source carries a window
 * identifier, not a screen one. The old code simply crashed in that case, and
 * on a second monitor the shot did not work at all.
 *
 * So there are several signs, and they are checked by decreasing reliability:
 * identifier, screen name, aspect ratio, and only then — any free source.
 * The ratio saves the case of two screens with the same name, and the name
 * saves the case of a screen with no display_id at all.
 *
 * `used` keeps one source from being handed to two screens: otherwise the
 * shot of the second monitor would be a copy of the first.
 */
function matchSource(sources, display, used) {
  const free = sources.filter((s) => !used.has(s));
  const byId = free.find((s) => String(s.display_id) === String(display.id));
  if (byId) return byId;

  const byName = free.find((s) => s.name && display.name && s.name === display.name);
  if (byName) return byName;

  const want = (display.bounds.width || 1) / (display.bounds.height || 1);
  const byRatio = free.find((s) => {
    const g = s.thumbnail && s.thumbnail.getSize();
    if (!g || !g.height) return false;
    return Math.abs(g.width / g.height - want) < 0.02;
  });
  if (byRatio) return byRatio;

  return free[0] || null;
}

/**
 * Screenshots of all the screens.
 *
 * All sources are taken with one desktopCapturer call if the screens are the
 * same: a call costs hundreds of milliseconds, and on three monitors three
 * calls turned a keypress into a wait. Screens of different sizes are split
 * into groups by frame size, and each group needs its own call: thumbnailSize
 * is shared by the sources, so with different sizes the frame would have to
 * be squeezed.
 */
async function grabAllDisplays() {
  const displays = screen.getAllDisplays();
  const groups = new Map();
  for (const display of displays) {
    const size = frameSize(display);
    const key = `${size.width}x${size.height}`;
    if (!groups.has(key)) groups.set(key, { size, displays: [] });
    groups.get(key).displays.push(display);
  }

  const used = new Set();
  const out = [];
  for (const { size, displays: group } of groups.values()) {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: size,
      fetchWindowIcons: false,
    });
    for (const display of group) {
      const { image, ratio } = await grabDisplay(display, sources, used);
      out.push({ display, image, ratio });
    }
  }
  // The order of the screens matters for the picker window: it is the same as
  // the operating system's, and the user recognises their monitors.
  const order = new Map(displays.map((d, i) => [d.id, i]));
  out.sort((a, b) => (order.get(a.display.id) ?? 0) - (order.get(b.display.id) ?? 0));
  return out;
}

/**
 * The region picker window on one screen.
 *
 * The window does not return the result at once: it reports the coordinates
 * in its own logical pixels, and the opener computes the scale and the frame.
 * That way the same window fits both an ordinary screen and a Retina one.
 */
function openPicker(image, display) {
  const win = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // On macOS a click on an inactive window only activates it and does not
    // reach the page. Without this the first drag of the frame silently does
    // not start. The option is described for macOS only, so we do not pass it
    // on other systems.
    ...(process.platform === 'darwin' ? { acceptFirstMouse: true } : {}),
    show: false,
    backgroundColor: '#00000000',
    enableLargerThanScreen: true,
    webPreferences: {
      // Not preload.js: the picker window must not see the key or the file
      // upload.
      preload: path.join(__dirname, 'preload-overlay.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // A frameless, non-resizable window is cut by Windows to the work area:
  // the taskbar height was missing at the bottom, and the last 48 points of
  // the screen could not be selected, and the backdrop did not reach the
  // edge. We set the size explicitly and put the "not resizable" flag back
  // right after that.
  try {
    win.setResizable(true);
    win.setBounds(display.bounds);
    win.setResizable(false);
  } catch (e) {
    /* the system did not allow exact bounds, the window stays as it is */
  }

  let offRegion = null;
  let guard = null;
  const offFrame = [];

  // A file dropped into the window turns it into a viewer of that file.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // Closing the window by any path removes the subscription: otherwise the
  // listener keeps hanging on the channel and holds a reference to a dead
  // window.
  win.once('closed', () => {
    if (offRegion) { offRegion(); offRegion = null; }
  });

  // Above everything, including on top of fullscreen applications.
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  // The answer from the picker window.
  //
  // The subscription is made on ipcMain, not on webContents.ipc: the main
  // process listens to the channel itself, and the window sends its answer
  // through ipcRenderer.send. The old variant listened only on
  // webContents.ipc, which is a different channel, and the answer from the
  // window never arrived: the window hung for a minute and then closed.
  offRegion = ipcMainOnce('puuush:region', (_e, rect) => {
    if (offRegion) offRegion();
    offRegion = null;
    // The answer came from this window: we drop the selection. The window
    // may already be destroyed by now: another screen has picked a region,
    // and all the windows close at once.
    if (win.isDestroyed()) return;
    win.emit('puuush:picked', rect || null);
  }, win.webContents.id);

  // Any outcome other than an answer from the picker window has to call
  // finish. If loadFile fails or the window somehow does not show up, the
  // promise would hang forever, the busy flag in main would not be cleared,
  // and the hotkey would stop working until a restart — silently, without a
  // single message.
  win.loadFile(path.join(__dirname, 'renderer', 'overlay.html')).catch((e) => {
    console.error(t('capture.windowNotLoaded'), e.message);
    win.emit('puuush:picked', null);
  });

  // Insurance against a window that loaded but did not draw. It has to be
  // removed as soon as the window is shown: otherwise a selection dragged
  // for longer than a minute disappears, and Enter after that does nothing.
  guard = setTimeout(() => {
    console.error(t('capture.windowTimeout'));
    win.emit('puuush:picked', null);
  }, 60_000);
  if (guard.unref) guard.unref();

  win.once('ready-to-show', () => {
    if (guard) { clearTimeout(guard); guard = null; }
    win.show();
    // Only the window the cursor is on takes the focus: otherwise the focus
    // runs away on a second monitor, and the first drag starts in the wrong
    // place.
    const focused = display.id === screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
    if (focused) {
      win.focus();
    }
    win.webContents.send('puuush:frame', {
      // The backdrop is only shown, the original is cut. JPEG encodes many
      // times faster than PNG and weighs many times less: on a 4K screen PNG
      // in the IPC gave a second of waiting before the window appeared.
      dataUrl: 'data:image/jpeg;base64,' + image.toJPEG(85).toString('base64'),
      width: display.bounds.width,
      height: display.bounds.height,
      // The top of the work area: under the menu bar on macOS and under the
      // top panel on other systems. The hint and the size label go below it.
      workTop: display.workArea.y - display.bounds.y,
      // The window's language travels with the screenshot: the window opens
      // for seconds, and a separate request for the language would have
      // arrived later than the first frame.
      lang: getLang(),
      theme: store.getSettings().theme || 'system',
      // The hint with the keys is shown only to the focused window: on the
      // other screens it would promise what the keys do not do there.
      focused,
    });
  });

  return {
    win,
    /** Close the window and remove all the subscriptions. */
    close() {
      if (guard) { clearTimeout(guard); guard = null; }
      if (offRegion) { offRegion(); offRegion = null; }
      for (const off of offFrame) off();
      if (win.isDestroyed()) return;
      try {
        win.destroy();
      } catch (e) {
        // The window could have closed between the check and the call: that
        // is not an error.
      }
    },
  };
}

/**
 * Picking a region on all the screens at once.
 *
 * The window used to open only on the screen with the cursor, and on a second
 * monitor there was nothing to pick: the user dragged the frame where they
 * were looking, and the app waited for it on another screen.
 *
 * Now the window opens on every screen, and a pick on any of them ends the
 * picking: the other windows close. A cancel (Esc) on any screen cancels
 * everything.
 *
 * @param {Array<{display:object, image:object, ratio:object}>} frames
 * @returns {Promise<{frame:object, rect:object}|null>}
 */
function pickRegion(frames) {
  return new Promise((resolve) => {
    const openers = [];
    let settled = false;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      for (const o of openers) o.close();
      resolve(value);
    };

    for (const frame of frames) {
      const opener = openPicker(frame.image, frame.display);
      openers.push(opener);
      opener.win.on('puuush:picked', (rect) => {
        if (settled) return;
        if (!rect) return finish(null);
        // The rectangle comes in the logical pixels of the screen, and it
        // has to be cut in the physical ones: on Retina that is twice as
        // much, and the frame would cut half of it.
        const r = frame.ratio;
        finish({
          frame,
          rect: {
            x: Math.max(0, Math.round(rect.x * r.x)),
            y: Math.max(0, Math.round(rect.y * r.y)),
            width: Math.max(1, Math.round(rect.width * r.x)),
            height: Math.max(1, Math.round(rect.height * r.y)),
          },
        });
      });
      opener.win.on('closed', () => {
        // The window was closed from outside: that is a cancel, like Esc.
        if (!settled) finish(null);
      });
    }

    // If there turned out to be no screens at all, there is nothing to wait
    // for.
    if (!openers.length) finish(null);
  });
}

/**
 * A one-off subscription to the answer from the picker window.
 *
 * Subscribing to webContents by channel name does not work: ipcRenderer.send()
 * raises an 'ipc-message' event on webContents, not an event named after the
 * channel. Checked by measuring on an installed Electron: of the three ways,
 * webContents.on('channel'), webContents.ipc.on('channel') and
 * ipcMain.on('channel'), only the last two fire. The old variant silently
 * never fired: Enter and Esc did arrive, but finish() did not get them, the
 * window hung, and the busy flag stayed forever.
 */
function ipcMainOnce(channel, handler, senderId) {
  const wrapped = (event, payload) => {
    // The answer comes from a specific window: someone else's picker window
    // must not close our pick. The numeric id is compared, not the window
    // object.
    //
    // There used to be `event.sender !== win.webContents` here, and when the
    // window had time to close, the access to webContents threw "Object has
    // been destroyed" right inside the IPC handler. Electron showed a modal
    // error window over everything because of that, and the app looked
    // crashed. The sender id does not depend on the window being alive.
    if (senderId !== undefined && event.sender.id !== senderId) return;
    try {
      handler(event, payload);
    } catch (e) {
      // There is no one left to give the answer to: the window closed. That
      // is no reason to take the main process down with a modal window.
      console.error(t('capture.pickHandlerFailed'), e && e.message ? e.message : e);
    }
  };
  ipcMain.on(channel, wrapped);
  return () => ipcMain.removeListener(channel, wrapped);
}

/**
 * Only the region picking, without a screenshot and without a file.
 *
 * The recording needs it: the frame sets what goes into the video, and
 * nobody asked for a PNG to be saved for that. What comes back is the screen
 * and the rectangle in the logical pixels of the screen: the frame is cut by
 * them, and the recording frame lands exactly on the edge of the picked
 * region.
 */
async function pickArea() {
  const frames = await grabAllDisplays();
  const picked = await pickRegion(frames);
  if (!picked) return null;
  const { frame, rect } = picked;
  const r = frame.ratio;
  return {
    displayId: frame.display.id,
    rect: {
      x: rect.x / r.x,
      y: rect.y / r.y,
      width: rect.width / r.x,
      height: rect.height / r.y,
    },
  };
}

/**
 * The whole capture: screenshot -> region pick -> cut PNG on disk.
 * @returns {Promise<{path:string, width:number, height:number, scale:number}|null>}
 *   scale in the answer is the ratio of the physical pixels of the frame to
 *   the logical ones, see grabDisplay.
 */
async function captureTo(dir) {
  const frames = await grabAllDisplays();
  const picked = await pickRegion(frames);
  if (!picked) return null;

  const { frame, rect } = picked;
  const cut = frame.image.crop(rect);
  if (cut.isEmpty()) throw new Error(t('capture.emptyRegion'));

  // With milliseconds: a name precise to the second overwrote the previous
  // shot, if the second one managed to be taken in the same second.
  const name = `shot-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
  const file = path.join(dir, name);
  fs.writeFileSync(file, cut.toPNG());
  return {
    path: file,
    width: cut.getSize().width,
    height: cut.getSize().height,
    scale: frame.ratio.x,
  };
}

module.exports = { captureTo, grabDisplay, grabAllDisplays, displayUnderCursor, pickRegion, pickArea };
