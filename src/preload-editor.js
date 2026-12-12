'use strict';
/**
 * Мост окна редактора снимка.
 *
 * Окно получает картинку и язык, а отдаёт готовый PNG и выбранное действие.
 * Ни ключей, ни загрузки, ни чтения диска у него нет: редактор рисует на
 * холсте, а что делать с результатом, решает главный процесс.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('puuushEditor', {
  onInit(cb) {
    ipcRenderer.on('puuush:editor-init', (_e, payload) => cb(payload));
  },
  // action: send | copy | cancel. png — data:image/png;base64 для send и copy.
  finish(action, png) {
    ipcRenderer.send('puuush:editor-done', { action, png: png || null });
  },
});
