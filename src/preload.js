'use strict';
const { contextBridge, ipcRenderer, clipboard, webUtils } = require('electron');

/**
 * The bridge between the renderer and main.
 *
 * contextIsolation is on and nodeIntegration is off, so the renderer gets
 * exactly this set of functions and no access to Node at all.
 */
contextBridge.exposeInMainWorld('puuush', {
  // --- region picker window ---
  onFrame(cb) {
    ipcRenderer.on('puuush:frame', (_e, payload) => cb(payload));
  },
  submitRegion(rect) {
    ipcRenderer.send('puuush:region', rect);
  },

  // --- clipboard ---
  copyText(text) {
    clipboard.writeText(String(text ?? ''));
  },

  // --- settings and history ---
  getSettings: () => ipcRenderer.invoke('puuush:get-settings'),
  brokenSettings: () => ipcRenderer.invoke('puuush:broken-settings'),
  saveSettings: (patch) => ipcRenderer.invoke('puuush:save-settings', patch),
  getHistory: () => ipcRenderer.invoke('puuush:get-history'),
  getGallery: () => ipcRenderer.invoke('puuush:get-gallery'),
  galleryAction: (id, action) => ipcRenderer.invoke('puuush:gallery-action', id, action),
  openGallery: () => ipcRenderer.invoke('puuush:show-gallery'),
shoot: (mode) => ipcRenderer.invoke('puuush:shoot', mode),
  clearHistory: () => ipcRenderer.invoke('puuush:clear-history'),
  hosts: () => ipcRenderer.invoke('puuush:hosts'),
  displays: () => ipcRenderer.invoke('puuush:displays'),
  testHosts: () => ipcRenderer.invoke('puuush:test-hosts'),
  reapplyHotkey: () => ipcRenderer.invoke('puuush:reapply-hotkey'),
  verifyServer: (cfg) => ipcRenderer.invoke('puuush:verify-server', cfg),

  // --- files and upload ---
  chooseDir: () => ipcRenderer.invoke('puuush:choose-dir'),
openShotsDir: () => ipcRenderer.invoke('puuush:open-shots-dir'),
  uploadFile: (filePath) => ipcRenderer.invoke('puuush:upload-file', filePath),
  uploadClipboardImage: () => ipcRenderer.invoke('puuush:upload-clipboard-image'),
  onProgress: (cb) => ipcRenderer.on('puuush:progress', (_e, payload) => cb(payload)),

  /** The path of a file dropped into the window. */
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch (e) {
      return null;
    }
  },

  // --- screen recording ---
  startRecording: () => ipcRenderer.invoke('puuush:start-recording'),
  stopRecording: () => ipcRenderer.invoke('puuush:stop-recording'),

  // --- local share ---
  lastLocal: () => ipcRenderer.invoke('puuush:last-local'),

  // --- window ---
  closeSelf: () => ipcRenderer.invoke('puuush:close-self'),
  openExternal: (url) => ipcRenderer.invoke('puuush:open-external', url),
  platform: process.platform,
  /**
   * The window language, synchronously.
   *
   * The language is needed before the first paint, otherwise the window
   * flashes the wrong one: the person sees an English interface instead of
   * the Russian one for a fraction of a second. A synchronous reply costs
   * one line and happens once in the life of the window.
   */
  lang: () => ipcRenderer.sendSync('puuush:lang'),
});
