'use strict';
/**
 * puuush — a screenshot of a region, an upload, a link in the clipboard.
 *
 * The app lives in the tray and shows no main window: everything is done with
 * a hotkey and a menu. The settings window opens separately and by default
 * closes back into the tray.
 */

const path = require('node:path');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const {
  app,
  Tray,
  Menu,
  globalShortcut,
  Notification,
  shell,
  dialog,
  BrowserWindow,
  nativeImage,
  screen,
  ipcMain,
} = require('electron');

const store = require('./store');
const { t, setLang, getLang } = require('./i18n');
const upload = require('./upload');
const { publish, MAX_VIDEO_UPLOAD } = upload;
const { captureTo, pickArea } = require('./capture');
const clip = require('./clipboard');
const { hasModifier } = require('./hotkey');
const { runCli } = require('./cli');
const { showToast } = require('./toast');
const { openEditor } = require('./editor');
const { registerGalleryIpc } = require('./gallery-ipc');
const { registerHostsIpc } = require('./hosts-ipc');
const { saveSettings } = require('./settings-ipc');
const windowChrome = require('./window-chrome');
const { builtRendererPage, windowBackground, titleBarOverlay } = windowChrome;
const bindTitleBarOverlayRefresh = () => windowChrome.bindTitleBarOverlayRefresh(() => [settingsWin, galleryWin]);
const applyTheme = () => windowChrome.applyTheme(store.getSettings().theme);
const { runSelfTest } = require('./selftest');
const { Recorder, canCaptureSystemAudio, registerRecorderIpc } = require('./recorder');
const { LocalServer } = require('./local-server');
const { RecordingChrome } = require('./recording-chrome');

const ASSETS = path.join(__dirname, '..', 'assets');
const APP_ID = 'com.blinov.puuush';

// Windows and notifications take the application name and identity from the
// process. Without these lines a development build shows up as Electron, even
// though every visible label already says puuush.
app.setName('puuush');
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

let tray = null;

/**
 * Whether the system has a tray that will really show something.
 *
 * The `new Tray()` constructor without a system tray does not throw: it
 * quietly creates an object that draws nothing. If we trust it, the app
 * stays invisible, and there is no way to quit it. On Linux the tray icon
 * lives through StatusNotifier over the session DBus bus, so we check that
 * it is there.
 *
 * The blind case that the code honestly cannot cover: GNOME without the
 * AppIndicator extension. The DBus bus is there, the tray is not, and the
 * check will say "yes".
 */
function trayAvailable() {
  if (process.platform !== 'linux') return true;
  return !!(process.env.DBUS_SESSION_BUS_ADDRESS && process.env.XDG_CURRENT_DESKTOP);
}

let settingsWin = null;
let galleryWin = null;
// IDs returned to the gallery resolve only to files discovered in its folder
// or history. The renderer never supplies an arbitrary filesystem path.
let busy = false;

// Screen recording. There is only one: two recordings at once would share
// both the sound and the file, and the user only needs one anyway.
//
// Two flags, not one: the recorder lives while the finished file is going
// to the server, and recording says whether a recording is going on right
// now. The hotkey has to stop the recording, not wait for the upload to end.
let recorder = null;
let recording = false;
// The recording frame and panel, while it runs.
let chrome = null;
let chromeTimer = null;
let trayBlink = null;
// How many files are uploading right now: while there is at least one, the
// icon shows work.
let uploadsInFlight = 0;
// The recording is paused: the tray and the panel must show the same thing.
let recordingPaused = false;
// Between the hotkey press and the start there is the region pick: a second
// hotkey press in that time must not think a recording is already going on.
let recordingStarting = false;

// The local sharing of the fresh files: the link works right away, without
// waiting for the upload to the server.
let localServer = null;

// ---------------------------------------------------------------------------
// Uploading
// ---------------------------------------------------------------------------

// The last error and the last link. Notifications on a bare Linux without a
// notification-daemon are not shown at all, so the status has to be visible
// in the tray too: otherwise the user learns neither about the failure nor
// about where the screenshot went.
let lastError = null;
let lastUpload = null;

function noteError(msg) {
  lastError = String(msg);
  buildTrayMenu();
}

function clearError() {
  lastError = null;
  buildTrayMenu();
}

/** A notification, silently skipped where there is nothing to show it with. */
function notify(title, body) {
  try {
    if (!Notification.isSupported()) return;
    new Notification({ title, body, silent: true }).show();
  } catch (e) {
    // The notification is a courtesy, not the work: its failure must not
    // break the shot or the recording.
  }
}

/**
 * Puts the link into the clipboard, but never loses it because of the
 * clipboard.
 *
 * We have to check by reading it back, not by the fact of an exception. On
 * X11 without a clipboard manager `writeText` goes through without an error,
 * and the content of the selection dies right away: the app says "the link is
 * in the clipboard", and there is nothing to paste. macOS and Windows do not
 * do this, but the check is cheap and takes out a whole class of "silently
 * broken".
 */
async function deliverToClipboard(url, what = t('clipboard.what.link')) {
  let why = '';
  try {
    if (!(await clip.writeText(url))) why = t('clipboard.reason.accepted');
  } catch (e) {
    why = e.message;
  }

  if (!why) return true;

  noteError(t('note.clipboardFailed', { what }));
  notify('puuush', `${t('note.clipboardFailed', { what })}\n${url}`);
  // Not a modal dialog over someone else's window (it took the focus right
  // in the middle of a sentence): an interactive rescue plate hangs in the
  // corner until the link is copied with the button or closed by hand.
  showToast(t('clipboard.title'), t('clipboard.detail', { url, why }), 0, 'warning', {
    copyText: url,
    copyLabel: t('clipboard.copy'),
    closeLabel: t('clipboard.close'),
  });
  return false;
}

/**
 * The upload queues.
 *
 * Two uploads at once is a shot taken during the recording of a meeting, or
 * a double click on a file. The second used to simply refuse with "the
 * previous upload is still running", and the link to it was lost. Now the
 * shots and the recordings have separate queues: each gets its own link
 * sooner or later, but a long recording does not hold up a short shot.
 */
let quickUploadChain = Promise.resolve();
let videoUploadChain = Promise.resolve();

/** A recording of a meeting must not hold up the next shot. */
function uploadLane(filePath) {
  return /\.(webm|mp4|mkv|mov|m4v|avi)$/i.test(filePath)
    ? videoUploadChain
    : quickUploadChain;
}

/**
 * A local link to the file.
 *
 * The file is already on the disk, and the user can open it right now. This
 * is a safety net for the main link: if the upload to the server takes long
 * or the server is unreachable, the short local link still works.
 *
 * Returns null if the local server is not up: then there are no extra words.
 */
function localLink(filePath) {
  if (!localServer) return null;
  try {
    return localServer.add(filePath);
  } catch (e) {
    return null;
  }
}

function uploadAndDeliver(filePath, opts = {}) {
  // The shots and the recordings go into different queues. Otherwise a
  // screenshot taken during the upload of an hour-long meeting would wait
  // for hundreds of megabytes, and the link would appear minutes later —
  // exactly what a hotkey must not do.
  //
  // The order inside each queue is kept, and the failure of one upload does
  // not stop the next one. Two queues are no more than two transfers: your
  // own machine and the cloud hosts take them at the same time just fine.
  const isVideo = /\.(webm|mp4|mkv|mov|m4v|avi)$/i.test(filePath);
  const task = uploadLane(filePath).then(() => doUploadAndDeliver(filePath, opts));
  const next = task.catch(() => {});
  if (isVideo) videoUploadChain = next;
  else quickUploadChain = next;
  return task;
}

async function doUploadAndDeliver(filePath, { source = t('ui.field.snapshot'), maxBytes = 0 } = {}) {
  // The failure of the private targets: the own server or S3. The main
  // process uses it to find out that the file went off into the public
  // internet, if it did.
  let privFailed = null;
  beginUpload();
  try {
    // We read the settings first and look at the error afterwards. The order
    // was the other way round, and a breakage that happened after the start
    // slipped past the protection: the first run went to a public host, and
    // only the next one was blocked.
    const s = store.getSettings();
    if (store.brokenReason()) {
      throw new Error(t('upload.settingsBroken'));
    }

    notify('puuush', t('note.uploading'));
    const r = await publish(filePath, {
      host: s.host,
      own: s.own,
      s3: s.s3,
      order: s.hostOrder,
      // A recording of a meeting weighs hundreds of megabytes, and the
      // ceiling of the public hosts does not apply here: the own server
      // takes as much as it is configured for.
      ...(maxBytes ? { maxBytes } : {}),
      // The main process learns about the failure of the private targets
      // from the result of publish(), and not from the text of the step:
      // the text is translated, and the match would stop working. Here the
      // step is only shown to the user.
      onStep: (m) => broadcast('puuush:progress', { state: 'step', message: m }),
    });

    // The own server or S3 may have refused: publish() knows that by the
    // fact, and not by the text.
    privFailed = r.ownFailed || r.s3Failed || null;

    // The drop of privacy has to be noticeable. Otherwise the "auto" mode
    // quietly sends the screenshot into the public internet, and the user
    // does not know about it.
    if (privFailed && r.host !== 'own' && r.host !== 's3') {
      const msg = t('note.privacyDowngraded', { reason: privFailed, host: r.host });
      noteError(msg);
      notify('puuush', msg);
    } else {
      clearError();
    }

    const copied = await deliverToClipboard(r.url);
    lastUpload = { url: r.url, host: r.host, at: Date.now() };
    // The local link: the file is already on the disk, and it works right
    // now. If the local copies are not kept, the file will be gone soon,
    // and the link will be dead: it must not be shown.
    const local = store.getSettings().keepLocalCopy ? localLink(filePath) : null;
    store.addHistory({
      url: r.url, host: r.host, temp: r.temp, file: filePath, source,
      expiresAt: r.expiresAt || null,
      localUrl: local ? local.url : null,
    });
    buildTrayMenu();
    // A light "it is in the clipboard" instead of a system notification: it
    // is seen at once. The system one stays for the case where the
    // clipboard is busy and the link has to be picked up.
    if (copied) {
      const downgraded = !!(privFailed && r.host !== 'own' && r.host !== 's3');
      showToast(
        t('toast.link'),
        downgraded ? `${hostLabel(r.host)} — ${r.url}` : r.url,
        downgraded ? 5200 : undefined,
        downgraded ? 'warning' : 'success',
      );
    }
    else notify('puuush', `${t('note.linkReady', { source })}\n${r.url}`);
    broadcast('puuush:progress', {
      state: 'done',
      url: r.url,
      host: r.host,
      temp: r.temp,
      copied,
      privacyDowngraded: !!(privFailed && r.host !== 'own' && r.host !== 's3'),
      localUrl: local ? local.url : null,
    });
    if (s.openAfterUpload) shell.openExternal(r.url);
    // The settings window reads copied and privacyDowngraded. The result of
    // publish() used to go out, and it does not have those fields, so the
    // window wrote "copied" even after the system "clipboard is busy"
    // dialog.
    return {
      url: r.url, host: r.host, temp: !!r.temp, size: r.size,
      copied, privacyDowngraded: !!(privFailed && r.host !== 'own' && r.host !== 's3'),
      localUrl: local ? local.url : null,
    };
  } catch (e) {
    noteError(e.message);
    showToast(t('toast.failed'), e.message, 5200, 'error');
    notify('puuush', t('note.failed', { error: e.message }));
    broadcast('puuush:progress', { state: 'error', message: e.message });
    // The user has already got this message: the caller, which has its own
    // notifier (a shot by the hotkey), must not show it a second time.
    e.reported = true;
    throw e;
  } finally {
    endUpload();
  }
}

/**
 * The tray icon while the upload runs.
 *
 * While the file is going to the server, the user has to see that the work
 * is going on: for a recording of a meeting that is minutes, and a silent
 * icon reads as "nothing is happening". The recording matters more though:
 * while it runs, the icon blinks red.
 */
function beginUpload() {
  uploadsInFlight += 1;
  const alive = tray && !(typeof tray.isDestroyed === 'function' && tray.isDestroyed());
  if (alive && !recording && !trayBlink) tray.setImage(trayImage('busy'));
}

function endUpload() {
  uploadsInFlight = Math.max(0, uploadsInFlight - 1);
  if (uploadsInFlight) return;
  const alive = tray && !(typeof tray.isDestroyed === 'function' && tray.isDestroyed());
  if (alive && !recording && !trayBlink) tray.setImage(trayImage('idle'));
}

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    // The window could have closed between getAllWindows and send: the
    // picker window lives for seconds, and sending into it is a normal
    // thing. Without try/catch "Object has been destroyed" went into an
    // unhandled exception of the main process.
    try {
      if (!w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) {
        w.webContents.send(channel, payload);
      }
    } catch (e) {
      /* the window is already gone, and there is no one to send to */
    }
  }
}

/**
 * A screen shot -> region -> upload -> clipboard. The 'image' mode uploads
 * nothing and puts the picture itself into the clipboard: it has no link and
 * no history either.
 */
async function shoot(mode = 'link') {
  // The user chose in the settings what to do with a shot. The main hotkey
  // behaves the same way, and the second one stays an explicit "the picture
  // into the clipboard".
  if (mode === 'link' && store.getSettings().photoMode === 'clipboard') mode = 'image';
  if (busy) {
    // Only the region pick is busy. The upload of the previous shot does not
    // block the next one any more: the shot joins its own queue, and the
    // picker window can be opened right away.
    notify('puuush', t('note.shotStillPicking'));
    return;
  }
  busy = true;
  broadcast('puuush:progress', { state: 'capturing' });
  let shot = null;
  try {
    shot = await captureTo(store.shotsDir());
  } catch (e) {
    if (!(e && e.reported)) {
      const msg = String(e && e.message ? e.message : e);
      notify('puuush', t('note.shotFailed', { error: msg }));
      broadcast('puuush:progress', { state: 'error', message: msg });
    }
    return;
  } finally {
    // The flag is released right after the region pick. The shot then goes
    // to the server in the background, otherwise a busy network would lock
    // out the very possibility of taking the next frame.
    busy = false;
  }
  if (!shot) return; // Esc

  broadcast('puuush:progress', {
    state: 'captured',
    width: shot.width,
    height: shot.height,
  });
  try {
    // The editor opens before the upload and sends nothing itself: it
    // returns an action and puts the finished PNG in the place of the shot.
    // A cancel in it is a refusal of the shot, and not "send it as it is".
    const page = store.getSettings().editor !== false ? builtRendererPage('editor.html') : null;
    if (page) {
      const edited = await openEditor(shot.path, {
        page,
        background: windowBackground(),
        titleBarOverlay: titleBarOverlay(),
        theme: store.getSettings().theme,
        photoMode: mode === 'image' ? 'clipboard' : 'link',
      });
      if (!edited) {
        discard(shot.path);
        broadcast('puuush:progress', { state: 'idle' });
        return;
      }
      if (edited.action === 'copy') mode = 'image';
      shot.width = edited.width;
      shot.height = edited.height;
    }
    if (mode === 'image') {
      if (!(await clip.writeImage(fs.readFileSync(shot.path)))) {
        throw new Error(t('clipboard.imageRefused'));
      }
      if (store.getSettings().keepLocalCopy) {
        try {
          store.addHistory({ file: shot.path, source: t('ui.field.snapshot'), host: 'disk' });
          buildTrayMenu();
        } catch (e) {
          /* the shot is already in the clipboard; a failed index must not cancel it */
        }
      }
      showToast(t('toast.image'), `${shot.width} × ${shot.height}`);
      broadcast('puuush:progress', { state: 'copied' });
    } else {
      await uploadAndDeliver(shot.path, { source: t('ui.field.snapshot') });
    }
  } catch (e) {
    if (!(e && e.reported)) {
      const msg = String(e && e.message ? e.message : e);
      notify('puuush', t('note.shotFailed', { error: msg }));
      broadcast('puuush:progress', { state: 'error', message: msg });
    }
  } finally {
    // The copy used to be deleted only after a success, and the "keep the
    // local copies" option promised more than it did. Now the rule is one
    // for both cases: turned off — we always delete.
    if (!store.getSettings().keepLocalCopy) discard(shot.path);
  }
}

/** Deletes the local shot, without letting a failure wipe out the result. */
function discard(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (e) {
    /* the file is already gone, that is not an error */
  }
}

// ---------------------------------------------------------------------------
// Screen recording
// ---------------------------------------------------------------------------

/**
 * A recording of a meeting: the screen, the microphone and, where we can,
 * the system sound.
 *
 * The recording goes into a file, and not into the clipboard: a file
 * survives a restart of the app and lands in the same folder as the shots.
 */
async function startRecording() {
  if (recorder || recordingStarting) {
    notify('puuush', t('rec.alreadyRunning'));
    return { recording: true };
  }
  recordingStarting = true;
  const s = store.getSettings();
  const mine = new Recorder({
    dir: store.shotsDir(),
    onStep: (m) => broadcast('puuush:progress', { state: 'step', message: m }),
  });
  recorder = mine;
  recording = true;
  broadcast('puuush:progress', { state: 'recording' });
  // The tray menu shows "stop", and not "start".
  buildTrayMenu();

  try {
    // We wait only for the start of the recording. It used to wait for its
    // end here, and the button in the settings stayed busy for a whole
    // hour, and a second press of the hotkey could not stop the recording.
    const chosenScreen = s.recordScreen || (s.recordAllScreens === true ? 'all' : 'cursor');
    const area = s.recordArea || 'screen';
    // The region is picked by the same window as the shot: the user does
    // not have to learn a separate pick for the recording.
    let region = null;
    if (area === 'region') {
      region = await pickArea();
      if (!region) {
        // Esc in the picker window: that is a cancel, and not an error.
        recordingStarting = false;
        if (recorder === mine) recorder = null;
        recording = false;
        stopChrome();
        stopTrayBlink();
        broadcast('puuush:progress', { state: 'idle' });
        buildTrayMenu();
        return { recording: false, cancelled: true };
      }
    }
    await mine.start({
      microphone: s.recordMicrophone !== false,
      systemAudio: s.recordSystemAudio !== false ? canCaptureSystemAudio() : false,
      maxSeconds: Number(s.recordMaxSeconds) || 0,
      allScreens: area === 'all' || chosenScreen === 'all',
      displayId: region
        ? region.displayId
        : (chosenScreen === 'cursor' || chosenScreen === 'all' ? null : chosenScreen),
      micGain: Number(s.recordMicGain) || 1,
      region: region ? region.rect : null,
      format: s.recordFormat === 'gif' ? 'gif' : 'video',
      fps: Number(s.recordFps) === 60 ? 60 : 30,
    });
  } catch (e) {
    const msg = String((e && e.message) || e);
    recordingStarting = false;
    if (recorder === mine) recorder = null;
    recording = false;
    noteError(t('rec.failed', { error: msg }));
    notify('puuush', t('rec.failed', { error: msg }));
    broadcast('puuush:progress', { state: 'error', message: msg });
    broadcast('puuush:progress', { state: 'idle' });
    buildTrayMenu();
    throw e;
  }

  recordingStarting = false;
  notify('puuush', t('rec.started'));
  // The frame on the recorded screen and the panel with the timer: otherwise
  // it is unclear whether the recording runs, which screen made it into the
  // frame, and how to stop it without the hotkey.
  startChrome(mine);
  startTrayBlink();

  // Whoever holds the promise of the file uploads it. There is one promise:
  // the stop by the hotkey and the automatic stop by the timer lead to it as
  // well, and the file goes to the server exactly once.
  mine.whenDone()
    .then(async (r) => {
      if (!r) return;
      // The file is ready, the recording is over: the frame, the panel and
      // the blinking go away at once. We cannot wait for the upload: a
      // meeting of a gigabyte takes minutes, and all that time the user
      // would see a red frame around the screen.
      if (recorder === mine) recorder = null;
      recording = false;
      recordingPaused = false;
      stopChrome();
      stopTrayBlink();
      broadcast('puuush:progress', { state: 'idle' });
      buildTrayMenu();
      await deliverRecording(r.path, s);
    })
    .catch((e) => {
      const msg = String((e && e.message) || e);
      noteError(t('rec.failed', { error: msg }));
      notify('puuush', t('rec.failed', { error: msg }));
    })
    .finally(() => {
      if (recorder === mine) recorder = null;
      recording = false;
      broadcast('puuush:progress', { state: 'idle' });
      buildTrayMenu();
    });

  return { recording: true };
}

/** Stop the recording. The file is taken by the same branch as on the auto-stop. */
async function stopRecording() {
  if (recordingStarting) return;
  if (!recording || !recorder) return;
  const mine = recorder;
  try {
    // The file is saved and handed on by the same promise as on the
    // automatic stop by the timer. The upload happens exactly once: the one
    // who waits for the promise is the single uploader.
    await mine.stop();
  } catch (e) {
    const msg = String((e && e.message) || e);
    noteError(t('rec.failed', { error: msg }));
    notify('puuush', t('rec.failed', { error: msg }));
  } finally {
    // The recording is over: the tray offers to start again, not to stop.
    // The file still goes to the server in the background, but that is no
    // longer a recording, and the next recording must not wait for someone
    // else's upload.
    if (recorder === mine) recorder = null;
    recording = false;
    recordingPaused = false;
    stopChrome();
    stopTrayBlink();
    buildTrayMenu();
  }
}

/**
 * Where to put the finished recording.
 *
 * The recordTarget setting says what to do with the file: upload it and give
 * a link, leave it as a file on disk, or both. With 'disk' there is no link
 * at all, and the user is shown the path: the file is already in the folder
 * of the shots.
 */
async function deliverRecording(filePath, s) {
  const mode = s.videoMode === 'disk' || s.videoMode === 'clipboard' ? s.videoMode : 'link';
  if (mode === 'disk' || mode === 'clipboard') {
    // The file stays on the disk: there is no link here at all.
    let copied = false;
    if (mode === 'clipboard') copied = await copyFileToClipboard(filePath);
    // If the file could not be put into the clipboard (not Windows, or the
    // system refused), we at least copy the path: the user is not left with
    // nothing.
    if (!copied) await deliverToClipboard(filePath);
    try {
      store.addHistory({ file: filePath, source: t('ui.field.recording'), host: 'disk' });
      buildTrayMenu();
    } catch (e) {
      /* the recording is already saved; a failed index must not call it a failure */
    }
    showToast(t('toast.recordSaved'), path.basename(filePath));
    notify('puuush', t('rec.savedToDisk', { file: filePath }));
    broadcast('puuush:progress', { state: 'done', file: filePath, host: 'disk', copied });
    buildTrayMenu();
    return null;
  }
  const res = await uploadAndDeliver(filePath, {
    source: t('ui.field.recording'),
    maxBytes: MAX_VIDEO_UPLOAD,
  });
  // The cloud without a local copy: a recording of a meeting of a gigabyte
  // must not lie on the disk twice, if the user did not ask to keep a copy.
  if (!s.keepLocalCopy) discard(filePath);
  return res;
}

/**
 * Put the file into the clipboard as a file, and not as text.
 *
 * Electron cannot do that: clipboard.write() knows text, a picture and
 * markup, but not a list of files. On Windows that is done by Set-Clipboard
 * from PowerShell, which is started hidden: a console window over the
 * meeting would be worse than the missing feature.
 */
function copyFileToClipboard(filePath) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(false);
    const quoted = String(filePath).split("'").join("''");
    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
          "Set-Clipboard -LiteralPath '" + quoted + "'"],
        { windowsHide: true }
      );
      child.on('error', () => resolve(false));
      child.on('exit', (code) => resolve(code === 0));
    } catch (e) {
      resolve(false);
    }
  });
}

/** The recording frame and panel: show at the start, update until the end. */
function startChrome(mine) {
  stopChrome();
  const displays = typeof mine.frameBounds === 'function'
    ? mine.frameBounds()
    : (typeof mine.recordedDisplays === 'function' ? mine.recordedDisplays().map((d) => d.bounds) : []);
  chrome = new RecordingChrome({
    lang: getLang(),
    onAction: (name) => {
      if (name === 'pause') pauseRecording();
      else if (name === 'resume') resumeRecording();
      else if (name === 'stop') stopRecording();
    },
  });
  chrome.show(displays.length ? displays : screen.getAllDisplays().slice(0, 1));
  chrome.update('recording', 0);
  chromeTimer = setInterval(() => {
    if (!chrome || !recorder) return;
    chrome.update(recordingPaused ? 'paused' : 'recording', recorder.elapsedMs());
  }, 1000);
}

function stopChrome() {
  if (chromeTimer) {
    clearInterval(chromeTimer);
    chromeTimer = null;
  }
  if (chrome) {
    chrome.hide();
    chrome = null;
  }
}

/** The tray icon blinks while the recording runs. */
function startTrayBlink() {
  stopTrayBlink();
  if (!tray || (typeof tray.isDestroyed === 'function' && tray.isDestroyed())) return;
  let lit = true;
  tray.setImage(trayImage('recording'));
  trayBlink = setInterval(() => {
    if (!tray || (typeof tray.isDestroyed === 'function' && tray.isDestroyed())) return;
    lit = !lit;
    tray.setImage(trayImage(lit ? 'recording' : 'idle'));
  }, 700);
}

function stopTrayBlink() {
  if (trayBlink) {
    clearInterval(trayBlink);
    trayBlink = null;
  }
  if (tray && !(typeof tray.isDestroyed === 'function' && tray.isDestroyed())) {
    tray.setImage(trayImage(uploadsInFlight ? 'busy' : 'idle'));
  }
}

/** Pause: the recording is open, but no chunks are written and the time does not grow. */
function pauseRecording() {
  if (!recorder || !recording || recordingPaused) return false;
  if (!recorder.pause()) return false;
  recordingPaused = true;
  if (chrome) chrome.update('paused', recorder.elapsedMs());
  broadcast('puuush:progress', { state: 'paused' });
  buildTrayMenu();
  return true;
}

function resumeRecording() {
  if (!recorder || !recording || !recordingPaused) return false;
  if (!recorder.resume()) return false;
  recordingPaused = false;
  if (chrome) chrome.update('recording', recorder.elapsedMs());
  broadcast('puuush:progress', { state: 'recording' });
  buildTrayMenu();
  return true;
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------

function trayImage(state = 'idle') {
  const mac = process.platform === 'darwin';
  const suffix = state === 'recording' ? '-rec' : state === 'busy' ? '-busy' : '';
  const file = mac ? 'trayTemplate' + suffix + '.png' : 'tray' + suffix + '.png';
  const p = path.join(ASSETS, file);
  if (fs.existsSync(p)) {
    const img = nativeImage.createFromPath(p);
    if (mac) img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(path.join(ASSETS, 'icon.png'));
}

function historyMenu() {
  const all = store.getHistory().filter((item) => item.url);
  const items = all.slice(0, 5);
  if (!items.length) return [{ label: t('tray.historyEmpty'), enabled: false }];
  const loc = getLang() === 'ru' ? 'ru-RU' : 'en-GB';
  const menu = items.map((h) => {
    // The label is the file name and the time, and not a URL: in a chat it
    // is visible what you are pasting. Not today's — with the date: "14:02"
    // yesterday and today cannot be told apart.
    const name = h.file ? path.basename(h.file) : h.url;
    const d = new Date(h.at);
    const when = d.toDateString() === new Date().toDateString()
      ? d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleString(loc, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    return {
      label: `${name}, ${when} (${hostLabel(h.host)})`,
      toolTip: h.url,
      click: async () => {
        if (await deliverToClipboard(h.url, t('clipboard.what.history'))) {
          showToast(t('toast.link'), h.url);
        }
      },
    };
  });
  if (all.length > items.length) {
    menu.push({ label: t('tray.gallery'), click: openGallery });
  }
  menu.push({ type: 'separator' });
  // The clearing takes the links away — that is the product of the app; the
  // files on the disk stay. The confirmation here is mandatory, and not a
  // courtesy.
  menu.push({
    label: t('tray.historyClear'),
    click: async () => {
      const r = await dialog.showMessageBox({
        type: 'warning',
        buttons: [t('clipboard.close'), t('tray.historyClear')],
        defaultId: 0,
        cancelId: 0,
        message: t('ui.history.confirmClear'),
      });
      if (r.response === 1) {
        store.clearHistory();
        buildTrayMenu();
      }
    },
  });
  return menu;
}

/**
 * The name of the host for the user.
 *
 * The internal names of the hosts are not translated, but the user sees
 * them: in the tray, in the history and in the message about the drop of
 * privacy.
 */
function hostLabel(name) {
  const key = `host.${name}`;
  const label = t(key);
  return label === key ? name : label;
}

/** The combination for the user in the tray hint: the Electron accelerator is not read aloud. */
function prettyHotkey(h) {
  return String(h || '').replaceAll('CommandOrControl', process.platform === 'darwin' ? 'Cmd' : 'Ctrl');
}

function buildTrayMenu() {
  if (!tray) return;
  // The tray could have been destroyed by the system (a restart of the
  // shell, a change of the session).
  if (typeof tray.isDestroyed === 'function' && tray.isDestroyed()) {
    tray = null;
    return;
  }
  const s = store.getSettings();
  tray.setToolTip(t('tray.tooltip', {
    hotkey: prettyHotkey(s.hotkey),
    imageHotkey: prettyHotkey(s.imageHotkey),
    recordHotkey: prettyHotkey(s.recordHotkey),
  }));

  const status = [];
  if (lastError) {
    const errText = lastError;
    status.push({
      label: t('tray.error', { error: errText }),
      click: () => {
        openSettings();
        broadcast('puuush:progress', { state: 'error', message: errText });
      },
    });
  }
  if (lastUpload) {
    const when = new Date(lastUpload.at).toLocaleTimeString(getLang() === 'ru' ? 'ru-RU' : 'en-GB', {
      hour: '2-digit', minute: '2-digit',
    });
    status.push({
      label: t('tray.lastUpload', { host: hostLabel(lastUpload.host), when }),
      enabled: false,
    });
  }

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t('tray.shoot'), accelerator: s.hotkey, click: () => shoot('link') },
      { label: t('tray.shootImage'), accelerator: s.imageHotkey, click: () => shoot('image') },
      ...(recording
        ? [
            {
              label: recordingPaused ? t('tray.resumeRecord') : t('tray.pauseRecord'),
              accelerator: s.pauseHotkey || undefined,
              click: () => (recordingPaused ? resumeRecording() : pauseRecording()),
            },
            { label: t('tray.stopRecord'), accelerator: s.recordHotkey, click: () => stopRecording() },
          ]
        : [{ label: t('tray.startRecord'), accelerator: s.recordHotkey, click: () => startRecording() }]),
      ...(status.length ? [{ type: 'separator' }, ...status] : []),
      { type: 'separator' },
      { label: t('tray.gallery'), click: openGallery },
      { label: t('tray.settings'), click: openSettings },
      { type: 'separator' },
      {
        label: t('tray.uploadFile'),
        click: async () => {
          const r = await dialog.showOpenDialog({
            properties: ['openFile', 'multiSelections'],
            title: t('tray.uploadDialogTitle'),
          });
          if (r.canceled) return;
          const uploaded = [];
          for (const f of r.filePaths) {
            const res = await uploadAndDeliver(f, { source: path.basename(f) }).catch(() => null);
            if (res && res.url) uploaded.push(res.url);
          }
          // The clipboard cannot hold one link per file: the last one wipes
          // out the others. Several files — the whole list in one paste and
          // an honest summary.
          if (uploaded.length > 1) {
            await deliverToClipboard(uploaded.join('\n'));
            showToast(t('tray.multiDone', { count: uploaded.length }), uploaded[uploaded.length - 1]);
          }
        },
      },
      {
        label: t('tray.fromClipboard'),
        click: async () => {
          const img = await clip.readImage();
          if (!img) return notify('puuush', t('tray.noImageInClipboard'));
          const f = path.join(store.shotsDir(), `clip-${Date.now()}.png`);
          fs.writeFileSync(f, img.toPNG());
          try {
            await uploadAndDeliver(f, { source: t('upload.fromClipboard') });
          } catch (e) {
            /* the link did not come out, but the shot is still of use to the user */
          } finally {
            if (!store.getSettings().keepLocalCopy) discard(f);
          }
        },
      },
      { type: 'separator' },
      { label: t('tray.history'), submenu: historyMenu() },
      { type: 'separator' },
      { label: t('tray.quit'), click: () => app.quit() },
    ])
  );
}

function startTray() {
  tray = new Tray(trayImage());
  // The left click on the icon used to do nothing: the menu opened only on
  // the right button, and the user decided the app had hung. Windows has no
  // separate left menu for the tray, so the left click shows the same.
  tray.on('click', () => {
    if (tray && !(typeof tray.isDestroyed === 'function' && tray.isDestroyed())) tray.popUpContextMenu();
  });
  buildTrayMenu();
}

function openSettings() {
  bindTitleBarOverlayRefresh();
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    return settingsWin;
  }
  const page = builtRendererPage('settings.html');
  if (!page) throw new Error(t('ui.rendererNotBuilt'));
  const win = new BrowserWindow({
    width: 760,
    height: 760,
    minWidth: 620,
    minHeight: 520,
    title: t('tray.settingsTitle'),
    icon: path.join(ASSETS, 'icon.ico'),
    autoHideMenuBar: true,
    roundedCorners: true,
    thickFrame: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlay(),
    show: false,
    backgroundColor: windowBackground(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  settingsWin = win;
  // The settings window has no Electron menu: the commands of the app stay
  // in the tray.
  win.setMenu(null);
  win.setMenuBarVisibility(false);
  // A file dropped outside the upload zone otherwise takes the window to
  // that file, and the interface disappears until a restart.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(page);
  win.on('closed', () => {
    if (settingsWin === win) settingsWin = null;
  });
  return win;
}

/** Opens the history of the files in a separate window, without a main window. */
function openGallery() {
  bindTitleBarOverlayRefresh();
  if (galleryWin && !galleryWin.isDestroyed()) {
    galleryWin.show();
    galleryWin.focus();
    return galleryWin;
  }
  const page = builtRendererPage('gallery.html');
  if (!page) throw new Error(t('ui.rendererNotBuilt'));
  const win = new BrowserWindow({
    width: 1040,
    height: 760,
    minWidth: 700,
    minHeight: 520,
    title: `puuush — ${t('ui.gallery.title')}`,
    icon: path.join(ASSETS, 'icon.ico'),
    autoHideMenuBar: true,
    roundedCorners: true,
    thickFrame: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlay(),
    show: false,
    backgroundColor: windowBackground(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  galleryWin = win;
  win.setMenu(null);
  win.setMenuBarVisibility(false);
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(page);
  win.on('closed', () => {
    if (galleryWin === win) galleryWin = null;
  });
  return win;
}

// ---------------------------------------------------------------------------
// Hotkey
// ---------------------------------------------------------------------------

/** The autostart exists only on macOS and Windows; on Linux the call stays silent. */
function applyLogin(s) {
  app.setLoginItemSettings({ openAtLogin: !!s.launchAtLogin });
}

/**
 * Takes both combinations: with a link and with a single picture. Returns
 * which of them took the key, so that the settings window does not show a
 * new combination as a working one.
 */
function applyHotkeys() {
  const { hotkey, imageHotkey, recordHotkey, pauseHotkey } = store.getSettings();
  globalShortcut.unregisterAll();
  const applied = {
    hotkey: takeHotkey(hotkey, () => shoot('link')),
    imageHotkey: takeHotkey(imageHotkey, () => shoot('image')),
    recordHotkey: takeHotkey(recordHotkey, () => {
      // The same hotkey both starts and ends: the user should not have to
      // look for a second combination to stop the recording.
      if (recording) stopRecording();
      else startRecording();
    }),
    // The pause is a separate, optional one: empty means "only from the
    // panel".
    pauseHotkey: pauseHotkey
      ? takeHotkey(pauseHotkey, () => {
          if (!recording) return;
          if (recordingPaused) resumeRecording();
          else pauseRecording();
        })
      : true,
  };
  buildTrayMenu();
  return applied;
}

/** Takes one combination. The refusal is not silent: the window and the notification know. */
function takeHotkey(hotkey, onPress) {
  // A hotkey without a modifier (just "A" or "Enter") intercepts the key
  // from every app at once. It is easy to type one into the settings field
  // and believe it, so we cut it off here, and not only in the interface.
  if (!hasModifier(hotkey)) {
    notify('puuush', t('note.noModifier', { hotkey }));
    return false;
  }

  let ok = false;
  try {
    ok = globalShortcut.register(hotkey, onPress);
  } catch (e) {
    ok = false;
  }
  if (!ok) {
    // We do not stay silent: a hotkey that does not work is exactly what
    // the reports are about later. We do not open the settings window here:
    // an app without a main window must not pop up on the screen on its
    // own. The reason is visible in the tray, in the notification and in
    // the open window, if there is one.
    noteError(t('note.hotkeyFailed', { hotkey }));
    notify('puuush', t('note.hotkeyTaken', { hotkey }));
    broadcast('puuush:progress', { state: 'error', message: t('note.hotkeyFailed', { hotkey }) });
  }
  return ok;
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function registerIpc() {
  const handle = (channel, fn) =>
    ipcMain.handle(channel, async (_e, ...args) => {
      try {
        return await fn(_e, ...args);
      } catch (err) {
        // We notify and pass it on, so that the renderer sees the refusal.
        // There used to be a null returned here: the server check showed a
        // green answer to any error, and a failure of saving the settings
        // looked like a success and broke the window until a restart.
        notify('puuush', String(err && err.message ? err.message : err));
        throw err;
      }
    });
  // A synchronous answer: the window needs the language before its first
  // paint.
  ipcMain.on('puuush:lang', (e) => { e.returnValue = getLang(); });
  handle('puuush:get-settings', () => store.getSettings());
  handle('puuush:broken-settings', () => store.brokenReason());
  handle('puuush:save-settings', (_e, patch) => saveSettings(patch, {
    store, getLang, setLang, applyTheme, applyHotkeys, applyLogin,
  }));
  handle('puuush:get-history', () => store.getHistory());
  handle('puuush:show-gallery', () => { openGallery(); return true; });
  handle('puuush:shoot', (_e, mode) => {
    shoot(mode === 'image' ? 'image' : 'link');
    return true;
  });
  handle('puuush:open-shots-dir', async () => {
    const reason = await shell.openPath(store.shotsDir());
    return !reason;
  });
  registerGalleryIpc(handle, {
    store, clip, getLocalServer: () => localServer, localLink,
    deliverToClipboard, copyFileToClipboard,
  });
  handle('puuush:clear-history', () => {
    store.clearHistory();
    buildTrayMenu();
    return true;
  });
  registerHostsIpc(handle, { store, broadcast });
  handle('puuush:reapply-hotkey', () => applyHotkeys());
  handle('puuush:choose-dir', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('puuush:upload-file', async (_e, p) => {
    if (!p) return null;
    return uploadAndDeliver(p, { source: path.basename(p) });
  });
  handle('puuush:upload-clipboard-image', async () => {
    // The same path as the item of the tray menu, but reachable from the
    // window: the product promises three equal ways, and the settings only
    // showed two.
    const img = await clip.readImage();
    if (!img) throw new Error(t('upload.noImageInClipboard'));
    const file = path.join(store.shotsDir(), `clip-${Date.now()}.png`);
    fs.writeFileSync(file, img.toPNG());
    try {
      return await uploadAndDeliver(file, { source: t('upload.fromClipboard') });
    } catch (e) {
      discard(file);
      throw e;
    } finally {
      // The same rule as for a shot by the hotkey: turned off "Keep the
      // shots" — the file does not stay, whatever the outcome.
      if (!store.getSettings().keepLocalCopy) discard(file);
    }
  });
  // --- screen recording ---
  // The channels of the recording page: the layout, the chunks of the file,
  // the commands. They are put into recorder.js, because they belong to the
  // recording, and not to the settings window.
  registerRecorderIpc(() => recorder, { t, ipcMain });
  handle('puuush:start-recording', () => startRecording());
  handle('puuush:stop-recording', () => stopRecording());
  handle('puuush:pause-recording', () => pauseRecording());
  handle('puuush:resume-recording', () => resumeRecording());

  handle('puuush:recording-state', () => ({
    recording,
    systemAudio: canCaptureSystemAudio(),
  }));
  // A local link to the last file: it works while the app is open.
  handle('puuush:last-local', () => {
    const last = store.getHistory()[0];
    return (last && last.localUrl) || null;
  });
  handle('puuush:close-self', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.close();
    return true;
  });
  handle('puuush:open-external', (_e, url) => {
    if (/^https?:\/\//.test(String(url))) shell.openExternal(url);
    return true;
  });
}


// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

// Outward — only for the checks: the settings window and the tray. The app
// gets nothing out of it, but the check can open the window itself and make
// sure it does not go to a dropped file.
module.exports = { openSettings, startTray, applyHotkeys, runtimeState, shoot };

/**
 * What happens to the recording: for the checks and for the self-diagnosis.
 *
 * Only reading goes out: no call from here changes anything.
 */
function runtimeState() {
  return {
    recording,
    paused: recordingPaused,
    trayBlinking: Boolean(trayBlink),
    chromeWindows: chrome ? chrome.frames.length + (chrome.panel ? 1 : 0) : 0,
  };
}

const cliIdx = process.argv.indexOf('--cli');
const testIdx = process.argv.indexOf('--selftest');

// The app lives in the tray, so closing the last window (the settings, the
// region picker, the test one) must not kill it. Without this handler
// Electron exits by itself, and the helper window does not get to finish.
app.on('window-all-closed', () => {});

// Quitting during a recording saves the file first.
//
// The recording window lives until the app is closed. If we let it vanish
// silently, the close handler counts the recording as failed and deletes the
// unfinished WebM. The user pressed "quit", and not "throw away the
// meeting", so the stop goes the same way as the one by the hotkey.
let quittingAfterRecording = false;
let stoppingForQuit = false;
app.on('before-quit', (event) => {
  if (quittingAfterRecording) return;
  if (!recording || !recorder) return;
  event.preventDefault();
  if (stoppingForQuit) return;
  stoppingForQuit = true;
  stopRecording()
    .catch(() => {})
    .finally(() => {
      quittingAfterRecording = true;
      app.quit();
    });
});

app.on('will-quit', () => {
  stopChrome();
  stopTrayBlink();
  // A second start of the app goes through app.quit() before it is ready,
  // and the call to globalShortcut at that stage throws an unhandled
  // exception: "globalShortcut cannot be used before the app is ready".
  // Reproduced by a double start. We check the readiness before touching
  // the API.
  if (app.isReady()) {
    try {
      globalShortcut.unregisterAll();
    } catch (e) {
      /* there is nothing to unregister, if nothing was taken */
    }
  }
  // The local sharing holds a socket and the files: we close it explicitly,
  // otherwise the port stays busy until the end of the process, and the map
  // of the files stays in memory.
  if (localServer) {
    localServer.close().catch(() => {});
    localServer = null;
  }
});

// A background utility in the tray: crashing because of someone else's
// handler is worse than surviving the error. An exception from a menu item
// handler arrives here under the native dispatch, and without this
// interception the app simply disappears: no icon, no window, a dead hotkey,
// and no way to tell why.
process.on('uncaughtException', (e) => {
  process.stderr.write(`uncaught exception: ${e && e.stack ? e.stack : e}\n`);
  try {
    noteError(t('note.internalError'));
    notify('puuush', t('note.failed', { error: e && e.message ? e.message : e }));
  } catch (ignored) {
    /* even reporting the error did not work, we silently go on living */
  }
});

// A rejected promise without a handler makes Electron show the same modal
// window "A JavaScript error occurred in the main process". The app in the
// tray must not throw such a window over someone else's work because of a
// closed picker window: we write the reason into the log and tell about the
// error in the tray.
process.on('unhandledRejection', (e) => {
  process.stderr.write(`unhandled rejection: ${e && e.stack ? e.stack : e}\n`);
  try {
    noteError(t('note.internalError'));
  } catch (ignored) {
    /* the tray might have been destroyed already */
  }
});

if (cliIdx !== -1 || testIdx !== -1) {
  // The service modes do not take the single-instance lock: otherwise a
  // start from a script, when the tray is already hanging, would silently
  // exit.
  //
  // Without a display Electron dies on the initialization of Ozone even
  // before whenReady(), and the user sees a stack of errors instead of a
  // clear explanation. We check it ourselves and say in plain words what to
  // run in such an environment.
  const headless = process.platform === 'linux' &&
    !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  if (headless && cliIdx !== -1) {
    process.stderr.write(t('cli.headless'));
    process.exit(2);
  }

  app.whenReady().then(() => {
    if (cliIdx !== -1) return runCli(process.argv.slice(cliIdx + 1));
    return runSelfTest({ registerIpc, startTray, trayImage, applyHotkeys, hostLabel });
  });
} else {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (tray) tray.popUpContextMenu();
    });

    app.whenReady().then(async () => {
      registerIpc();

      // The first run is decided before reading the settings: the file is not
      // there yet.
      const firstRun = !fs.existsSync(path.join(app.getPath('userData'), 'settings.json'));
      // The settings are read first: the error appears exactly when the file
      // is read, and a request before it always came back empty.
      const s = store.getSettings();
      // The language is switched on before the first line the user reads:
      // the tray, the menu and the notifications.
      setLang(s.lang);
      applyTheme();
      const broken = store.brokenReason();
      if (broken) {
        noteError(broken);
        notify('puuush', t('note.brokenSettings', { reason: broken }));
      }

      // The app lives in the tray. There may be no tray in the system, and
      // then there is no icon, no menu and no way to quit. In that case we
      // keep the settings window on the screen.
      //
      // `new Tray()` without a system tray does NOT throw, it quietly
      // creates an object that shows nothing. Trusting the constructor is
      // pointless. On Linux the icon lives through StatusNotifier over the
      // session DBus bus: no bus address, no tray.
      //
      // The blind case stays: GNOME without the AppIndicator extension. The
      // DBus bus is there, the tray is not, and the check will say "yes".
      // The app gets out with the hotkey, but the settings are out of reach.
      const noTray = !trayAvailable();
      if (noTray) {
        app.dock?.show?.();
        const w = openSettings();
        w.setAlwaysOnTop(true);
      } else {
        startTray();
        app.dock?.hide?.();
      }

      // The local sharing is always brought up: it costs nothing and gives
      // a link that works at once, even if the server is unreachable.
      try {
        localServer = new LocalServer({ dir: store.shotsDir() });
        await localServer.listen();
      } catch (e) {
        localServer = null;
        noteError(t('local.failed', { error: e.message }));
      }

      applyHotkeys();
      applyLogin(s);

      if (firstRun) {
        // Nobody finds a quiet app in the tray: we show the settings and the
        // plate with the main hotkey once, and after that — silence as
        // intended.
        showToast(t('toast.firstRun', { hotkey: prettyHotkey(s.hotkey) }));
        openSettings();
      }

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          if (tray) buildTrayMenu();
          else openSettings();
        }
      });
    });
  }
}
