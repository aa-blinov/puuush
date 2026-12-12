'use strict';
/**
 * A check of the system sound separately from the microphone.
 *
 * The ordinary recording check takes the microphone, so the Opus track in the
 * file says nothing about the loopback yet. Here the microphone is off: if
 * Opus is there anyway, Chromium really gave out the system output sound.
 *
 * On systems without a loopback (not Windows) the check honestly skips
 * itself: the app promises only the microphone there.
 *
 *     npm run test:electron
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, ipcMain } = require('electron');
require('./fake-media.cjs');

const SRC = path.join(__dirname, '..', '..', 'src');
app.on('window-all-closed', () => {});
process.on('unhandledRejection', (e) => {
  console.error('  FAIL unhandled error: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
setTimeout(() => {
  console.error('  FAIL: the check did not fit into two minutes');
  process.exit(1);
}, 120000).unref?.();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const { canCaptureSystemAudio, Recorder, registerRecorderIpc } = require(path.join(SRC, 'recorder.js'));
  if (!canCaptureSystemAudio()) {
    console.log('  SKIP the system sound is available only on Windows');
    app.exit(0);
    return;
  }

  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-sysaudio-'));
  app.setPath('userData', ud);
  // The screenshots and recordings of the checks must not get into the real "Pictures" folder.
  app.setPath('pictures', path.join(app.getPath('userData'), 'Pictures'));
  const store = require(path.join(SRC, 'store.js'));
  const { setLang, t } = require(path.join(SRC, 'i18n.js'));
  setLang('ru');

  let rec = null;
  registerRecorderIpc(() => rec, { t, ipcMain });
  rec = new Recorder({ dir: store.shotsDir(), onStep: () => {} });

  await rec.start({ microphone: false, systemAudio: true });
  const info = rec.audioInfo || {};
  const mixed = info.audioTracks === 1 && info.mixed === true && info.audioSources === 1 &&
    info.microphone === false && info.systemAudio === true;
  console.log(`  ${mixed ? 'OK  ' : 'FAIL'} the loopback is mixed into one track`);
  const done = rec.whenDone();
  await sleep(3000);
  const stopped = await rec.stop();
  const result = await Promise.race([done, sleep(15000).then(() => null)]);

  const ok = !!(stopped && stopped.size > 0 && fs.existsSync(stopped.path));
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} the recording without a microphone: ${ok ? stopped.size + ' bytes' : 'no file'}`);

  let audio = false;
  if (ok) {
    const all = fs.readFileSync(stopped.path);
    audio = all.includes(Buffer.from('Opus'));
  }
  console.log(`  ${audio ? 'OK  ' : 'FAIL'} the system sound got into the recording`);

  if (ok) {
    try { fs.rmSync(path.dirname(stopped.path), { recursive: true, force: true }); } catch (e) {}
  }
  app.exit(ok && audio && mixed ? 0 : 1);
});
