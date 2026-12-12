'use strict';
/**
 * A stub of the bridge for the region picker window.
 *
 * The window gets a screenshot of the screen right away and sends it
 * nowhere: the screenshot is needed for what is visible, and not for what is
 * selected.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('puuush', {
  onFrame(cb) {
    ipcRenderer.invoke('shot:frame').then((frame) => cb(frame));
  },
  submitRegion() {},
});
