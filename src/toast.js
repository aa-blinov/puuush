'use strict';
/**
 * The "it is in the clipboard" popup in the corner of the screen.
 *
 * A system notification is no good for this: on Windows the do-not-disturb
 * mode silences it, on a bare Linux it is not there at all, and the person
 * needs to know right away that they can paste. The window takes no focus
 * and lets the mouse through: it appears over somebody else's work and must
 * not get in its way. It is not the main window of the app: it lives a
 * couple of seconds and disappears on its own. The variant with buttons (to
 * rescue the link when the clipboard is busy) hangs until a button is
 * clicked, and still does not steal the focus.
 */

const path = require('node:path');
const { BrowserWindow, clipboard, ipcMain, nativeTheme, screen } = require('electron');

const WIDTH = 340;
const HEIGHT = 76;
const MARGIN = 20;
const SHOWN_MS = 2600;

let current = null;
/** The text for the rescue button in the interactive toast; it lives only in main. */
let pendingCopy = null;

ipcMain.on('puuush:toast-copy', () => {
  if (pendingCopy) clipboard.writeText(pendingCopy).catch(() => {});
  pendingCopy = null;
  if (current && !current.isDestroyed()) current.destroy();
});
ipcMain.on('puuush:toast-close', () => {
  pendingCopy = null;
  if (current && !current.isDestroyed()) current.destroy();
});

const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * The values of the roles of the gruvbox theme (--ui-surface, --ui-line,
 * --ui-ink, --ui-ink-soft). The page lives in a data: URL, and the tokens
 * cannot be attached to it from a file, so the values are the same but named
 * here; the choice of the set follows the system theme, as in the other
 * windows.
 */
const PALETTE = {
  dark: { surface: '#3c3836', line: '#504945', ink: '#ebdbb2', soft: '#b1a491', warn: '#fe8019', err: '#fb4934', onBright: '#282828' },
  light: { surface: '#ebdbb2', line: '#d5c4a1', ink: '#3c3836', soft: '#6a5e55', warn: '#d65d0e', err: '#cc241d', onBright: '#fbf1c7' },
};

/** The mark of the toast by tone: a checkmark of success, "!" of caution, "✕" of error. */
const TONES = {
  success: { mark: '✓', bg: (c) => c.ink, fg: (c) => c.surface },
  warning: { mark: '!', bg: (c) => c.warn, fg: (c) => c.onBright },
  error: { mark: '✕', bg: (c) => c.err, fg: (c) => c.onBright },
};

/** The whole page in a data: URL: a build of the windows for one toast is not needed. */
function page(title, detail, tone = 'success', actions = null) {
  const c = nativeTheme.shouldUseDarkColors ? PALETTE.dark : PALETTE.light;
  const badge = TONES[tone] || TONES.success;
  return `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:transparent;overflow:hidden;font:13px/1.4 'Medeo Mono',ui-monospace,Consolas,Menlo,monospace}
.t{box-sizing:border-box;width:${WIDTH}px;height:${HEIGHT}px;padding:14px 16px;border:1px solid ${c.line};border-radius:6px;
background:${c.surface};color:${c.ink};display:flex;gap:12px;align-items:center;animation:in .16s ease-out}
.ok{flex:none;width:26px;height:26px;border-radius:6px;background:${badge.bg(c)};color:${badge.fg(c)};display:grid;place-items:center;font-weight:700}
.x{flex:1;min-width:0}.h{font-weight:600}.d{margin-top:2px;color:${c.soft};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.btns{display:flex;gap:8px;flex:none}.btns button{font:inherit;font-size:12px;line-height:1.4;padding:5px 10px;border-radius:6px;border:1px solid ${c.line};background:transparent;color:${c.ink};cursor:pointer}
.btns #copy{background:${c.ink};color:${c.surface};border-color:${c.ink}}
@keyframes in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.t{animation:none}}
</style><div class="t"><div class="ok">${badge.mark}</div><div class="x"><div class="h">${esc(title)}</div>${
  detail ? `<div class="d">${esc(detail)}</div>` : ''}</div>${
  actions
    ? `<div class="btns"><button id="copy">${esc(actions.copyLabel)}</button><button id="close">${esc(actions.closeLabel)}</button></div>`
    : ''}</div>${
  actions
    ? `<script>document.getElementById('copy').addEventListener('click',()=>window.puuushToast.copy());document.getElementById('close').addEventListener('click',()=>window.puuushToast.close());</` + 'script>'
    : ''}`;
}

/**
 * Shows the toast and takes it away after a couple of seconds. A new one
 * replaces the old: three shots in a row must not pile up three windows.
 * With actions the toast is interactive (buttons) and with ms <= 0 it hangs
 * until a click, not on a timer.
 */
function showToast(title, detail = '', ms = SHOWN_MS, tone = 'success', actions = null) {
  if (current && !current.isDestroyed()) current.destroy();
  pendingCopy = actions ? actions.copyText : null;
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const win = new BrowserWindow({
    x: workArea.x + workArea.width - WIDTH - MARGIN,
    y: workArea.y + workArea.height - HEIGHT - MARGIN,
    width: WIDTH,
    height: HEIGHT,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    focusable: !!actions,
    ...(actions
      ? {
          webPreferences: {
            preload: path.join(__dirname, 'preload-toast.js'),
            contextIsolation: true,
            sandbox: true,
          },
        }
      : {}),
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
  });
  current = win;
  win.setIgnoreMouseEvents(!actions);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); });
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page(title, detail, tone, actions)))
    .catch(() => { if (!win.isDestroyed()) win.destroy(); });
  const timer = ms > 0 ? setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, ms) : null;
  timer?.unref?.();
  win.on('closed', () => {
    if (timer) clearTimeout(timer);
    if (current === win) {
      current = null;
      pendingCopy = null;
    }
  });
  return win;
}

module.exports = { showToast };
