'use strict';
/**
 * The bridge of the interactive link-rescue popup: copy and close only.
 * The popup lives in a data: URL, so it gets no data of its own — the text
 * for the clipboard is kept by the main process.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('puuushToast', {
  copy: () => ipcRenderer.send('puuush:toast-copy'),
  close: () => ipcRenderer.send('puuush:toast-close'),
});
