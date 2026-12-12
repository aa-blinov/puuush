'use strict';
/**
 * The look of the windows: the pages from the build, the background before
 * the first paint, the titlebar strip in the colour of the theme. Taken out
 * of main.js: it has nothing to do with the tray and the hotkeys, and the
 * settings, gallery and editor windows take the same thing from here.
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

// The window background before the first paint: without it the window would
// flash a foreign colour before the theme. The values are the --ui-bg of the
// gruvbox theme in dark and light mode: the window shows no colour that is
// not in the palette even for a frame. We show the window only when the
// content is ready.
function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? '#282828' : '#fbf1c7';
}

/**
 * The titlebar strip of the settings and gallery windows.
 *
 * Windows draws the minimize and close buttons, and we set the background of
 * the strip ourselves: the native frame paints the strip with the system
 * accent, and on a dark theme it looks like a foreign light patch over the
 * window. The colours are the same --ui-bg and --ui-ink of the theme as the
 * content has, so the strip is not visible as a separate thing.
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

/** The system theme changed on the fly: the titlebar strip follows the content. */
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

/** The theme choice from the settings: system follows the OS, otherwise we pin the side. */
function applyTheme(theme) {
  nativeTheme.themeSource = theme || 'system';
}

module.exports = { builtRendererPage, windowBackground, titleBarOverlay, bindTitleBarOverlayRefresh, applyTheme };
