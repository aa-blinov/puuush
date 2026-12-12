'use strict';
/**
 * Runs the Electron checks one by one.
 *
 * The chain of `&&` in package.json stopped at the first one that fell, and
 * the rest of the checks showed nothing. Here all of them that fell do fall,
 * and at the end there is a list. A run that hung without having checked
 * anything is handled separately: on the CI runner Electron under xvfb
 * sometimes does not start, and such a run is repeated once. A check that
 * managed to say anything and fell is not repeated: that is a real failure.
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
  // A run that hung before it checked anything is one that printed no progress
  // marker at all and still failed. The marker is what the checks print when
  // a step passes, and only that: the failure lines carry "FAIL", and a run
  // that hung prints its own failure line, so matching it here would hide a
  // hang behind a real failure.
  const marker = /\sOK\s/;
  return { ok: r.status === 0, silent: !marker.test(out) && /ETIMEDOUT|did not fit/.test(out + String(r.error || '')) };
}

const failed = [];
for (const rel of CHECKS) {
  const file = path.join(__dirname, '..', rel);
  console.log('\n== ' + rel);
  let res = run(file);
  if (!res.ok && res.silent) {
    console.log('  the run hung before the first check, repeating it once');
    res = run(file);
  }
  if (!res.ok) failed.push(rel);
}
if (failed.length) {
  console.error('\nThese checks fell:\n  ' + failed.join('\n  '));
  process.exit(1);
}
console.log('\nAll the Electron checks passed');
