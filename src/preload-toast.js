'use strict';
/**
 * Мост интерактивной плашки спасения ссылки: только скопировать и закрыть.
 * Плашка живёт в data: URL, поэтому своих данных ей не передают — текст
 * для буфера держит главный процесс.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('puuushToast', {
  copy: () => ipcRenderer.send('puuush:toast-copy'),
  close: () => ipcRenderer.send('puuush:toast-close'),
});
