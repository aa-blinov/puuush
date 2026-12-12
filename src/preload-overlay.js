'use strict';
/**
 * The bridge for the region picker window.
 *
 * This window is fullscreen and shows a screenshot. It cannot get the same
 * preload as the settings window: it would then have the write key, the
 * server address and the upload of an arbitrary file from an arbitrary path.
 * Any stray script that got into this window would dump everything it could
 * reach.
 *
 * There is exactly one function here: report the picked region or a cancel.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('puuush', {
  // The screenshot arrives here from the main process: the window has to
  // show it. This window has no other channels and must not have any.
  onFrame(cb) {
    ipcRenderer.on('puuush:frame', (_e, payload) => cb(payload));
  },

  submitRegion(rect) {
    ipcRenderer.send('puuush:region', rect === undefined ? null : rect);
  },
});
