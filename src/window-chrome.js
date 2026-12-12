'use strict';
/**
 * Оформление окон: страницы из сборки, фон до первой отрисовки, полоса
 * заголовка в цвет темы. Вынесено из main.js: к трею и хоткеям это не
 * относится, а окна настроек, галереи и редактора берут отсюда одно и то же.
 */
const path = require('node:path');
const fs = require('node:fs');
const { nativeTheme } = require('electron');

/** Pick a Vite output page, never its source HTML with unresolved modules. */
function builtRendererPage(name) {
  const candidates = [
    path.join(__dirname, 'renderer', name),
    path.join(__dirname, 'src', 'renderer', name),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.readFileSync(candidate, 'utf8').includes('./assets/')) return candidate;
    } catch (e) {
      /* try the other app layout */
    }
  }
  return null;
}

// Фон окна до первой отрисовки: без него окно мигнуло бы чужим цветом перед
// темой. Значения — --ui-bg грувбокс-темы кита в тёмном и светлом режимах:
// окно ни на кадр не показывает цвет, которого нет в палитре. Показываем окно
// только когда содержимое готово.
function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? '#282828' : '#fbf1c7';
}

/**
 * Полоса заголовка окон настроек и галереи.
 *
 * Кнопки сворачивания и закрытия рисует Windows, а фон полосы задаём мы:
 * нативная рамка красит полосу системным акцентом, и на тёмной теме она
 * выглядит чужой светлой плашкой поверх окна. Цвета — те же --ui-bg и
 * --ui-ink темы, что у содержимого, поэтому полоса не видна как отдельная.
 */
function titleBarOverlay() {
  const dark = nativeTheme.shouldUseDarkColors;
  return {
    color: dark ? '#282828' : '#fbf1c7',
    symbolColor: dark ? '#ebdbb2' : '#3c3836',
    height: 40,
  };
}

let overlayRefreshBound = false;

/** Системная тема сменилась на ходу: полоса заголовка идёт за содержимым. */
function bindTitleBarOverlayRefresh(getWindows) {
  if (overlayRefreshBound) return;
  overlayRefreshBound = true;
  nativeTheme.on('updated', () => {
    const overlay = titleBarOverlay();
    for (const win of getWindows()) {
      if (win && !win.isDestroyed()) win.setTitleBarOverlay(overlay);
    }
  });
}

/** Выбор темы из настроек: system следует за ОС, иначе фиксируем сторону. */
function applyTheme(theme) {
  nativeTheme.themeSource = theme || 'system';
}

module.exports = { builtRendererPage, windowBackground, titleBarOverlay, bindTitleBarOverlayRefresh, applyTheme };
