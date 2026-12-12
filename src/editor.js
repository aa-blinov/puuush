'use strict';
/**
 * The screenshot editor: a window with a canvas between choosing the region
 * and sending.
 *
 * The editor sends nothing itself. It returns an action and puts the ready
 * PNG in place of the original file, and after that the flow is the same as
 * for a shot without the editor: upload, clipboard, history. So the editor
 * knows neither about the hosts nor about the settings, and it can be
 * switched off without breaking anything.
 */

const { BrowserWindow, ipcMain, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { getLang } = require('./i18n');

const PNG_PREFIX = 'data:image/png;base64,';
// The ceiling on the answer of the window: an 8K screen in PNG comes to tens
// of megabytes, anything more is an error or somebody else's hand, and there
// is no reason to keep it in memory.
const MAX_PNG_BYTES = 200 * 1024 * 1024;

/** Parses the answer of the window. Returns a PNG buffer or null, if it is not one. */
function decodePng(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_PREFIX)) return null;
  const buf = Buffer.from(dataUrl.slice(PNG_PREFIX.length), 'base64');
  if (!buf.length || buf.length > MAX_PNG_BYTES) return null;
  // The PNG signature: the window must not slip arbitrary bytes into the
  // file of the shot.
  if (buf.readUInt32BE(0) !== 0x89504e47) return null;
  return buf;
}

/**
 * Opens the editor for a file and waits for the decision.
 *
 * @param {string} filePath a PNG of the shot. Overwritten on send and copy.
 * @param {object} opts { page, background, titleBarOverlay, theme }
 * @returns {Promise<{action: 'send'|'copy', width: number, height: number}|null>}
 *          null — a cancel: the shot is not sent.
 */
function openEditor(filePath, opts) {
  return new Promise((resolve) => {
    const bytes = fs.readFileSync(filePath);
    const work = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const win = new BrowserWindow({
      width: Math.min(work.width, 1280),
      height: Math.min(work.height, 860),
      minWidth: 820,
      minHeight: 520,
      title: 'puuush',
      autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      titleBarOverlay: opts.titleBarOverlay,
      show: false,
      backgroundColor: opts.background,
      webPreferences: {
        preload: path.join(__dirname, 'preload-editor.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.setMenu(null);
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    let settled = false;
    const senderId = win.webContents.id;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      ipcMain.removeListener('puuush:editor-done', onDone);
      resolve(result);
      if (!win.isDestroyed()) win.destroy();
    };

    // The numeric id of the sender is compared, not win.webContents: by the
    // time of the answer the window may already be destroyed.
    function onDone(event, payload) {
      if (event.sender.id !== senderId) return;
      const action = payload && payload.action;
      if (action !== 'send' && action !== 'copy') return finish(null);
      const png = decodePng(payload.png);
      if (!png) return finish(null);
      try {
        fs.writeFileSync(filePath, png);
      } catch (e) {
        console.error('editor: cannot write', e.message);
        return finish(null);
      }
      // The size is read from the PNG header: IHDR lies at the 16th byte.
      finish({ action, width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
    }
    ipcMain.on('puuush:editor-done', onDone);

    // Closing with the cross is a cancel, but not the original that loses
    // the shot silently: the file stays on the disk while the owner decides
    // about the local copies.
    win.on('closed', () => finish(null));
    win.once('ready-to-show', () => {
      win.show();
      win.focus();
    });
    win.webContents.once('did-finish-load', () => {
      if (win.isDestroyed()) return;
      win.webContents.send('puuush:editor-init', {
        dataUrl: 'data:image/png;base64,' + bytes.toString('base64'),
        lang: getLang(),
        theme: opts.theme || 'system',
        photoMode: opts.photoMode || 'link',
      });
    });
    win.loadFile(opts.page).catch((e) => {
      console.error('editor: cannot load', e.message);
      finish(null);
    });
  });
}

module.exports = { openEditor, decodePng };
