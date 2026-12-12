'use strict';
/**
 * Запускает проверки Electron по одной.
 *
 * Цепочка из `&&` в package.json останавливалась на первом упавшем, и
 * остальные проверки не показывали ничего. Здесь падают все, кто упал, а в
 * конце виден список. Отдельно обработан запуск, который завис, не успев
 * ничего проверить: на раннере CI Electron под xvfb изредка не стартует, и
 * такой запуск повторяется один раз. Проверка, которая успела сказать хоть
 * что-то и упала, не повторяется: это настоящий провал.
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const CHECKS = [
  "test/electron/region-check.js",
  "test/electron/thin-selection-check.js",
  "test/electron/settings-window-check.js",
  "test/electron/clipboard-check.js",
  "test/electron/mouse-drag-check.js",
  "test/electron/toast-check.js",
  "test/electron/recorder-check.cjs",
  "test/electron/system-audio-check.cjs",
  "test/electron/record-upload-check.cjs",
  "test/electron/app-recording-check.cjs",
  "test/electron/picker-race-check.cjs",
  "test/electron/recording-chrome-check.cjs",
  "test/electron/gif-recording-check.cjs",
  "test/electron/hotkey-check.js",
  "test/electron/gallery-check.js",
  "test/electron/editor-check.cjs",
  "test/electron/shoot-editor-check.cjs"
];
const electron = require('electron');

function run(file) {
  const r = spawnSync(electron, [file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 170000 });
  const out = (r.stdout || '') + (r.stderr || '');
  process.stdout.write(out);
  return { ok: r.status === 0, silent: !/\sОК\s/.test(out) && /не уложилась|ETIMEDOUT/.test(out + String(r.error || '')) };
}

const failed = [];
for (const rel of CHECKS) {
  const file = path.join(__dirname, '..', rel);
  console.log('\n== ' + rel);
  let res = run(file);
  if (!res.ok && res.silent) {
    console.log('  запуск завис до первой проверки, повторяю один раз');
    res = run(file);
  }
  if (!res.ok) failed.push(rel);
}
if (failed.length) {
  console.error('\nУпали проверки:\n  ' + failed.join('\n  '));
  process.exit(1);
}
console.log('\nВсе проверки Electron прошли');
