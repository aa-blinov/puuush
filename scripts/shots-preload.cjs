'use strict';
/**
 * A stub of the bridge for the screenshots.
 *
 * The real preload gives live data from the main process. Here exactly the
 * same contract is needed, but with controlled contents: a screenshot must
 * show a specific state — your own server is configured, the settings file
 * is broken, — and must not depend on what lies in the directory of the
 * user.
 *
 * The data comes over IPC, and not as a command line argument: a preload in a
 * window runs in the sandbox, where only electron and a few Node modules are
 * available, and no node:fs.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('puuush', {
  getSettings: () => ipcRenderer.invoke('shot:state').then((s) => s.settings),
  brokenSettings: () => ipcRenderer.invoke('shot:state').then((s) => s.broken || null),
  getHistory: () => ipcRenderer.invoke('shot:state').then((s) => s.history || []),
  clearHistory: async () => {},
  hosts: () => ipcRenderer.invoke('shot:state').then((s) => s.hosts),
  displays: () => ipcRenderer.invoke('shot:state').then((s) => s.displays || []),
  saveSettings: async (patch) => {
    const s = await ipcRenderer.invoke('shot:state');
    return { ...s.settings, ...patch };
  },
  reapplyHotkey: async () => true,
  verifyServer: async () => ({ files: 3, bytes: 1024 }),
  chooseDir: async () => '',
  uploadFile: async () => null,
  uploadClipboardImage: async () => null,
  onProgress: () => {},
  pathForFile: () => '',
  closeSelf: async () => {},
  toggleMaximizeWindow: async () => false,
  openExternal: async () => {},
  platform: process.platform,
  lang: () => 'en',
});
