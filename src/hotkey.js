'use strict';
/**
 * Parsing of a hotkey string in the Electron syntax. Pure functions without
 * Electron: they are checked with an ordinary test.
 */

// The modifiers in the Electron syntax. The check goes by the parsing of the
// string, not by a regexp on the beginning: otherwise
// "CommandOrControl+Shift+S" is cut off as modifier-less, though there is a
// modifier in it.
const HOTKEY_MODIFIERS = new Set([
  'command', 'cmd', 'control', 'ctrl', 'commandorcontrol', 'cmdorctrl',
  'alt', 'option', 'altgr', 'shift', 'super', 'meta',
]);

function hasModifier(combo) {
  const parts = String(combo || '').split('+').map((p) => p.trim().toLowerCase());
  if (parts.length < 2) return false;
  // Everything except the last element must be a modifier.
  const last = parts[parts.length - 1];
  if (!last) return false;
  const mods = parts.slice(0, -1);
  // Shift alone is no good: Shift+A would intercept the typing of a capital
  // A in every app at once.
  return mods.every((p) => HOTKEY_MODIFIERS.has(p)) && mods.some((p) => p !== 'shift');
}

module.exports = { hasModifier };
