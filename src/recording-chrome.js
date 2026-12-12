'use strict';
/**
 * The recording frame and the control panel.
 *
 * The recording used to be invisible: the user pressed the hotkey and knew
 * neither whether it had started, nor which screen was being recorded, nor
 * how to stop it without the hotkey. Here are two windows that fix that.
 *
 * The frame is a thin red border along the edge of the recorded screen. It
 * does not take the mouse (a click goes to the app underneath it) and does
 * not end up in the recording itself: setContentProtection hides the window
 * from the screen capture, but leaves it visible on the monitor.
 *
 * The panel is a small plate with a timer, a pause and a stop. It is visible
 * over the windows, it does not steal the focus when it appears, and it also
 * does not end up in the recording.
 */

const path = require('node:path');
const { BrowserWindow, screen, ipcMain } = require('electron');

const FRAME_FILE = path.join(__dirname, 'renderer', 'rec-frame.html');
const PANEL_FILE = path.join(__dirname, 'renderer', 'rec-panel.html');

/** The size of the panel: for two buttons and a timer. */
const PANEL_WIDTH = 212;
const PANEL_HEIGHT = 52;

class RecordingChrome {
  constructor({ onAction = () => {}, lang = 'en' } = {}) {
    this.onAction = onAction;
    // The language comes from the main process and goes into both windows
    // together with the state: reading it through sendSync here does not
    // work, these windows have no channel handler, and the answer would
    // come back empty.
    this.lang = lang;
    this.listener = null;
    this.frames = [];
    this.panel = null;
    this.state = 'recording';
    this.elapsed = 0;
  }

  /**
   * Show the frame on every recorded screen and the panel on the first of
   * them.
   *
   * The screens come in the same coordinates as the system's: the frame has
   * to stand exactly along the edge of the monitor.
   */
  show(rects) {
    this.hide();
    // The buttons of the panel come here too: the module holds the channel
    // itself while the recording runs, and removes it together with the
    // windows.
    this.listener = (_e, name) => this.action(name);
    ipcMain.on('puuush:chrome-action', this.listener);
    // The screens used to come here, now — rectangles: when recording a
    // region the frame stands around the region, not around the whole
    // monitor.
    const boxes = rects.map((r) => (r && r.bounds ? r.bounds : r));
    for (const box of boxes) {
      const win = this.createFrame(box);
      if (win) this.frames.push(win);
    }
    this.panel = this.createPanel(boxes[0] || screen.getPrimaryDisplay().bounds);
  }

  createFrame(box) {
    const win = new BrowserWindow({
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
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
      // The window must not take the focus away from what the user is doing.
      focusable: false,
      show: false,
      backgroundColor: '#00000000',
      enableLargerThanScreen: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload-chrome.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // A frameless, non-resizable window is cut by Windows to the work area:
    // the taskbar height was missing at the bottom, and the lower edge of
    // the frame ended up above the edge of the screen. We set the size
    // explicitly and put the "not resizable" flag back right after that.
    try {
      win.setResizable(true);
      win.setBounds(box);
      win.setResizable(false);
    } catch (e) {
      /* the system did not allow exact bounds, the frame stays as it is */
    }
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // A click on the frame goes to the app underneath it: the frame shows,
    // it does not get in the way.
    win.setIgnoreMouseEvents(true);
    // The frame must not end up in its own recording.
    this.protect(win);
    win.loadFile(FRAME_FILE).catch(() => {});
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.showInactive();
      this.sendTo(win, { state: this.state, lang: this.lang });
    });
    return win;
  }

  createPanel(box) {
    const width = PANEL_WIDTH;
    const height = PANEL_HEIGHT;
    // The bottom right corner, not the centre: the controls of the calling
    // apps live in the middle of the bottom of the screen, and the panel
    // covered them exactly during the meeting. Inside a region the panel
    // stays: for a region recording the bottom of the frame is the bottom of
    // the region, and the panel must not run past its edge.
    const x = Math.round(box.x + box.width - width - 12);
    const y = Math.round(box.y + box.height - height - 12);
    const win = new BrowserWindow({
      x,
      y,
      width,
      height,
      frame: false,
      transparent: true,
      hasShadow: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, 'preload-chrome.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.protect(win);
    win.loadFile(PANEL_FILE).catch(() => {});
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      // showInactive: the panel does not take the focus away from the window
      // the meeting is in.
      win.showInactive();
      this.sendTo(win, { state: this.state, elapsed: this.elapsed, lang: this.lang });
    });
    return win;
  }

  /**
   * Exclude the window from the screen capture.
   *
   * On Windows this is WDA_EXCLUDEFROMCAPTURE: the window is visible on the
   * monitor, but it is in neither the screenshot nor the recording. On macOS
   * the window is excluded from the general capture by the same call. If the
   * system did not accept the call, the recording still goes on: the frame
   * in the picture is cosmetics, the loss of the recording is not.
   */
  protect(win) {
    try {
      win.setContentProtection(true);
    } catch (e) {
      /* an old system or an unsupported call */
    }
  }

  sendTo(win, payload) {
    try {
      if (!win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send('puuush:chrome-state', payload);
      }
    } catch (e) {
      /* the window has already closed */
    }
  }

  /** The state and the time for both windows. */
  update(state, elapsed = 0) {
    this.state = state;
    this.elapsed = elapsed;
    for (const win of this.frames) this.sendTo(win, { state, lang: this.lang });
    if (this.panel) this.sendTo(this.panel, { state, elapsed, lang: this.lang });
  }

  /** The panel pressed a button. */
  action(name) {
    try {
      this.onAction(String(name));
    } catch (e) {
      /* the handler crashed, there is no reason to close the panel */
    }
  }

  hide() {
    if (this.listener) {
      ipcMain.removeListener('puuush:chrome-action', this.listener);
      this.listener = null;
    }
    for (const win of this.frames) {
      if (win && !win.isDestroyed()) {
        try { win.destroy(); } catch (e) { /* already closed */ }
      }
    }
    this.frames = [];
    if (this.panel && !this.panel.isDestroyed()) {
      try { this.panel.destroy(); } catch (e) { /* already closed */ }
    }
    this.panel = null;
  }
}

module.exports = { RecordingChrome, PANEL_WIDTH, PANEL_HEIGHT };
