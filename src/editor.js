'use strict';
/**
 * Редактор снимка: окно с холстом между выбором области и отправкой.
 *
 * Редактор ничего не отправляет сам. Он возвращает действие и кладёт готовый
 * PNG на место исходного файла, а дальше поток тот же, что у снимка без
 * редактора: загрузка, буфер, история. Так редактор не знает ни про хосты,
 * ни про настройки, и его можно выключить, ничего не сломав.
 */

const { BrowserWindow, ipcMain, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { getLang } = require('./i18n');

const PNG_PREFIX = 'data:image/png;base64,';
// Потолок на ответ окна: 8K-экран в PNG укладывается в десятки мегабайт, всё
// больше — ошибка или чужая рука, и держать это в памяти незачем.
const MAX_PNG_BYTES = 200 * 1024 * 1024;

/** Разбирает ответ окна. Возвращает буфер PNG или null, если это не он. */
function decodePng(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_PREFIX)) return null;
  const buf = Buffer.from(dataUrl.slice(PNG_PREFIX.length), 'base64');
  if (!buf.length || buf.length > MAX_PNG_BYTES) return null;
  // Сигнатура PNG: окно не должно подсунуть в файл снимка произвольные байты.
  if (buf.readUInt32BE(0) !== 0x89504e47) return null;
  return buf;
}

/**
 * Открывает редактор для файла и ждёт решения.
 *
 * @param {string} filePath PNG снимка. При send и copy перезаписывается.
 * @param {object} opts { page, background, titleBarOverlay, theme }
 * @returns {Promise<{action: 'send'|'copy', width: number, height: number}|null>}
 *          null — отмена: снимок не отправляется.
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

    // Сравнивается числовой id отправителя, а не win.webContents: к моменту
    // ответа окно может быть уже уничтожено.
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
      // Размер читается из заголовка PNG: IHDR лежит с 16-го байта.
      finish({ action, width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
    }
    ipcMain.on('puuush:editor-done', onDone);

    // Закрытие крестиком — отмена, но не исход, который теряет снимок молча:
    // файл остаётся на диске, пока хозяин решает про локальные копии.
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
