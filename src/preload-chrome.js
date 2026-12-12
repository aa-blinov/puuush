'use strict';
/**
 * The bridge for the recording frame and panel.
 *
 * Neither the key, nor the server address, nor file access: the recording
 * windows need exactly three things — read the state, ask for a pause or a
 * stop, and read the language.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('puuushChrome', {
  onState: (cb) => ipcRenderer.on('puuush:chrome-state', (_e, payload) => cb(payload)),
  action: (name) => ipcRenderer.send('puuush:chrome-action', name),
});
