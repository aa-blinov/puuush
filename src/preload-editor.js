'use strict';
/**
 * The bridge of the screenshot editor window.
 *
 * The window receives a picture and a language, and gives back a finished PNG
 * and the chosen action. It has no keys, no upload and no disk access: the
 * editor draws on a canvas, and the main process decides what to do with the
 * result.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('puuushEditor', {
  onInit(cb) {
    ipcRenderer.on('puuush:editor-init', (_e, payload) => cb(payload));
  },
  // action: send | copy | cancel. png — data:image/png;base64 for send and copy.
  finish(action, png) {
    ipcRenderer.send('puuush:editor-done', { action, png: png || null });
  },
});
