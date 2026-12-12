'use strict';
/**
 * Saving the settings from the window: the file, the language, the theme,
 * the hotkeys, autostart.
 *
 * Taken out of main.js together with all the side effects of saving, because
 * the order matters: first the file, then the hotkeys, and only what failed
 * to be claimed is rolled back on the disk. Everything that touches Electron
 * comes in as arguments, so the function can be run in a test without a
 * window.
 */
function saveSettings(patch, { store, getLang, setLang, applyTheme, applyHotkeys, applyLogin }) {
  // Two combinations on one key will not both be claimed. The refusal of
  // the second would look like "taken by another app", though it is taken
  // by itself: we cut it off at the entrance.
  // Three combinations on one key will not be claimed. The check lives in
  // store, because the settings are written from the command line too, and
  // the rule must be one.
  const keys = ['hotkey', 'imageHotkey', 'recordHotkey', 'pauseHotkey'];
  const before = store.getSettings();
  let next = store.setSettings(patch || {});
  // The language changed: the main process speaks out loud, and the tray and
  // the menu must start speaking it right away, not after a restart.
  if (next.lang !== getLang()) setLang(next.lang);
  if (patch && patch.theme !== undefined) applyTheme();
  // The file is read and written again, so the breakdown is gone: the banner
  // in the window and the error line in the tray must not live forever after
  // the first save. The function was declared and never called.
  store.clearBroken();
  // If other apps hold the combination, the new one lies on the disk and
  // the old one works. The window must know that the saved value did not
  // take effect.
  let applied = applyHotkeys();
  // applyHotkeys clears ALL the combinations before claiming, so a refusal
  // of the new one left us with no hotkey and the old working one. We roll
  // back on the disk only what failed to be claimed, and claim the old one
  // again.
  const back = {};
  for (const k of keys) {
    if (!applied[k] && patch && patch[k] !== undefined && patch[k] !== before[k]) back[k] = before[k];
  }
  if (Object.keys(back).length) {
    next = store.setSettings(back);
    const again = applyHotkeys();
    applied = {};
    for (const k of keys) {
      // A rollback means the new combination could not be claimed. The
      // person must be told about it, not "all is well": the field holds
      // the old combination, and without a message he will think he set
      // the new one.
      applied[k] = back[k] === undefined ? !!again[k] : false;
    }
  }
  applyLogin(next);
  return {
    ...next,
    hotkeyApplied: applied.hotkey,
    imageHotkeyApplied: applied.imageHotkey,
    recordHotkeyApplied: applied.recordHotkey,
    pauseHotkeyApplied: applied.pauseHotkey,
  };
}

module.exports = { saveSettings };
