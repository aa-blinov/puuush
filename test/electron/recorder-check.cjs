 'use strict';
/**
 * A check of the screen recording: a real MediaRecorder, a real screen
 * stream, a real file on the disk.
 *
 * The recording is checked by three signs: the file is created, it is not
 * empty and it is a real WebM (the EBML signature 1a45dfa3). Before there was
 * nothing to check the recording with: there was no recording code.
 *
 *     npm run test:electron
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, ipcMain, screen } = require('electron');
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
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'puuush-rec-'));
  app.setPath('userData', ud);
  // The screenshots and recordings of the checks must not get into the real "Pictures" folder.
  app.setPath('pictures', path.join(app.getPath('userData'), 'Pictures'));
  const store = require(path.join(SRC, 'store.js'));
  const { setLang, t } = require(path.join(SRC, 'i18n.js'));
  const { Recorder, registerRecorderIpc, canCaptureSystemAudio } = require(path.join(SRC, 'recorder.js'));
  setLang('ru');

  let rec = null;
  registerRecorderIpc(() => rec, { t, ipcMain });
  rec = new Recorder({ dir: store.shotsDir(), onStep: () => {} });

  const started = Date.now();
  // The start of the recording returns right away: the caller must not wait
  // for its end, otherwise the button in the settings would hang for an hour.
  const displays = screen.getAllDisplays();
  const chosen = displays[displays.length - 1];
  const systemAudio = canCaptureSystemAudio();
  await rec.start({ microphone: true, systemAudio, displayId: chosen.id });
  const readyMs = Date.now() - started;
  console.log(`  ${readyMs < 8000 ? 'OK  ' : 'FAIL'} the recording started in ${readyMs} ms`);
  const layout = rec.describe().layout;
  console.log(`  ${layout.displays.length === 1 && String(layout.displays[0].id) === String(chosen.id) ? 'OK  ' : 'FAIL'} the chosen screen got into the recording`);

  const info = rec.audioInfo || {};
  const sourcesWanted = systemAudio ? 2 : 1;
  const audioOk = info.audioTracks === 1 && info.mixed === true &&
    info.audioSources === sourcesWanted && info.microphone === true &&
    (systemAudio ? info.systemAudio === true : info.systemAudio === false);
  console.log(`  ${audioOk ? 'OK  ' : 'FAIL'} the sound is mixed into one track: ${info.audioSources || 0} sources, mixed=${info.mixed}`);

  const done = rec.whenDone();
  await sleep(6000);
  const stopped = await rec.stop();
  const result = await Promise.race([
    done,
    sleep(15000).then(() => null),
  ]);

  const ok = stopped && stopped.size > 0 && fs.existsSync(stopped.path);
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} the screen recording: ${ok ? stopped.size + ' bytes' : 'no file'}`);

  // A real WebM begins with the EBML signature.
  let webm = false;
  if (ok) {
    const head = fs.readFileSync(stopped.path).slice(0, 4).toString('hex');
    webm = head === '1a45dfa3';
  }
  console.log(`  ${webm ? 'OK  ' : 'FAIL'} the recording file is in the WebM format`);

  // The sound track: a meeting recording without sound is no good.
  let audio = false;
  if (ok) {
    const all = fs.readFileSync(stopped.path);
    audio = all.includes(Buffer.from('Opus'));
  }
  console.log(`  ${audio ? 'OK  ' : 'FAIL'} there is a sound track in the recording`);

  console.log(`  the recording took ${Math.round((Date.now() - started) / 1000)} s`);
  app.exit(ok && webm && audioOk && readyMs < 8000 ? 0 : 1);
});
