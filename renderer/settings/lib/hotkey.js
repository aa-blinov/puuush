/**
 * Hotkey entry.
 *
 * The pressed keys arrive as an event and are stored as a string of the form
 * "CommandOrControl+Shift+K". Both halves of that job live here: turning the
 * event into a string, and showing the string the way this system writes it.
 *
 * Kept apart from the window because these are pure functions: they can be
 * checked without Electron.
 */

export const MAC_SYMBOL = {
  Command: '⌘', Cmd: '⌘', CommandOrControl: '⌘', CmdOrCtrl: '⌘',
  Control: '⌃', Ctrl: '⌃', Alt: '⌥', Option: '⌥', AltGr: '⌥', Shift: '⇧',
  Space: 'Space', Backspace: '⌫',
};

/**
 * On Windows and Linux the person does not know the symbols ⌘ ⌥ ⇧, so the
 * words stay there: Ctrl+Alt+K. Nobody should have to guess what
 * CommandOrControl turns into.
 */
export const WORD_NAME = {
  CommandOrControl: 'Ctrl', CmdOrCtrl: 'Ctrl', Control: 'Ctrl', Ctrl: 'Ctrl',
  Command: 'Meta', Cmd: 'Meta', Alt: 'Alt', Option: 'Alt', AltGr: 'AltGr',
  Shift: 'Shift', Space: 'Space', Backspace: 'Backspace',
};

// Electron key names by event.code. Fixed names, not event.key: on a Russian
// layout key gives "Ы" instead of S, with Shift "!" instead of 1, on macOS
// with Option "ß", and Electron does not accept such an accelerator.
const CODE_NAME = {
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Space: 'Space', Enter: 'Return', Escape: 'Escape', Tab: 'Tab',
  Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home',
  End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  Minus: '-', Equal: '=', Backquote: '`', BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  // "+" in an accelerator only from the numeric keypad, otherwise it splits
  // the parts.
  NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv', NumpadDecimal: 'numdec',
};

function nameFromCode(code) {
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
  if ((m = /^Digit(\d)$/.exec(code))) return m[1];
  if ((m = /^Numpad(\d)$/.exec(code))) return 'num' + m[1];
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  return CODE_NAME[code] || null;
}

/**
 * A key press into a combination string.
 *
 * Returns null if the modifier itself is held down, or a key that is not in
 * the Electron accelerators: such a press is ignored.
 */
export function keyFromEvent(event) {
  const key = nameFromCode(event.code);
  if (!key) return null;
  const parts = [];
  if (event.ctrlKey) parts.push('Control');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Command');
  parts.push(key);
  return parts.join('+');
}

/** The combination the way this system writes it. */
export function prettyCombo(combo, isMac) {
  return String(combo || '')
    .split('+')
    .map((key) => {
      if (isMac) return MAC_SYMBOL[key] || (key.length === 1 ? key.toUpperCase() : key);
      return WORD_NAME[key] || (key.length === 1 ? key.toUpperCase() : key);
    })
    .join(isMac ? '' : '+');
}
