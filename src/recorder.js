'use strict';
/**
 * Screen recording with sound.
 *
 * What is recorded is not a picture and not a sound separately, but a
 * finished file: a WebM with a video track and an audio track. Both streams
 * are taken in one invisible window, which lives for as long as the recording
 * does.
 *
 * Why a window and not a frame-by-frame grab:
 * - MediaRecorder in Chromium encodes the video in hardware, and the
 *   recording goes on by itself while the app does not look at the frames;
 * - the microphone sound and the system sound land in the same stream, and
 *   the synchronisation is done by the browser, not by our own stitching;
 * - the window is invisible and does not steal the focus: recording a meeting
 *   must not distract.
 *
 * The system sound is taken only on Windows: there Chromium can hand over a
 * loopback output device. On other systems only the microphone is available,
 * and that is said to the user, not hidden.
 */

const path = require('node:path');
const fs = require('node:fs');
const { BrowserWindow, screen } = require('electron');
const { t, getLang } = require('./i18n');

/** Whether the system sound can be recorded on this system. */
function canCaptureSystemAudio() {
  return process.platform === 'win32';
}

/**
 * The layout of the screens: one big canvas and the place of each screen on
 * it.
 *
 * A canvas the size of the union of the screens: two monitors side by side
 * give a picture of 3840x1080, and the user sees exactly what was on the
 * desk.
 */
function layoutFor(displays) {
  const minX = Math.min(...displays.map((d) => d.bounds.x));
  const minY = Math.min(...displays.map((d) => d.bounds.y));
  const maxX = Math.max(...displays.map((d) => d.bounds.x + d.bounds.width));
  const maxY = Math.max(...displays.map((d) => d.bounds.y + d.bounds.height));
  const items = displays.map((d) => ({
    id: d.id,
    left: d.bounds.x - minX,
    top: d.bounds.y - minY,
    width: d.bounds.width,
    height: d.bounds.height,
    scale: d.scaleFactor || 1,
  }));
  return {
    canvas: { width: maxX - minX, height: maxY - minY },
    displays: items,
  };
}

/**
 * The recording goes on while the window is open: the window is the source of
 * the streams.
 *
 * The streams are handed out in the order of the screens: the first
 * getDisplayMedia request gets the first screen, and so on. The order
 * matters, otherwise the sound and the picture get separated across the
 * screens.
 */
class Recorder {
  constructor({ dir, onStep = () => {} } = {}) {
    this.dir = dir;
    this.onStep = onStep;
    this.win = null;
    this.file = null;
    this.stream = null;
    this.state = 'idle'; // idle | starting | recording | paused | stopping
    // The time accounting: a pause must not end up in the duration of the
    // recording.
    this.startedAt = 0;
    this.pausedAt = 0;
    this.pausedTotal = 0;
    this.displays = [];
    this.region = null;
    this.sources = [];
    this.nextSource = 0;
    this.audioInfo = null;
    // The chunks are written into the file as they arrive, and do not pile up
    // in memory: an hour-long recording of a meeting is hundreds of
    // megabytes, and holding them in RAM would mean taking the machine down.
    this.out = null;
    this.written = 0;
    this.flush = Promise.resolve();
    this.stopTimer = null;
    this.resolveDone = null;
    // Separate promises: one says "the recording has really started", the
    // other — "the file is ready". They used to be one, and the call that
    // started the recording waited for its end: the button in the settings
    // stayed busy for a whole hour.
    this.ready = null;
    this.readyResolve = null;
    this.readyReject = null;
    this.done = null;
  }

  /** The screens we record, and where each of them is. */
  layout(displays = screen.getAllDisplays()) {
    return layoutFor(displays);
  }

  /** The screens that end up in the recording. */
  displaysFor(allScreens, displayId = null) {
    if (allScreens) return screen.getAllDisplays();
    if (displayId != null && displayId !== '') {
      const chosen = screen.getAllDisplays().find((d) => String(d.id) === String(displayId));
      if (chosen) return [chosen];
    }
    // If no particular screen is chosen, the one the user is working on is
    // recorded: recording a meeting is one window, not three monitors in a
    // row. Three stitched monitors give a canvas of 5760 pixels, encoding it
    // is expensive, and the text on it is unreadable anyway.
    return [screen.getDisplayNearestPoint(screen.getCursorScreenPoint())];
  }

  /** The screens that made it into the recording: the frame is drawn by them. */
  recordedDisplays() {
    return Array.isArray(this.displays) ? this.displays.slice() : [];
  }

  /** The frame rectangles in screen coordinates: a screen or the picked region. */
  frameBounds() {
    const region = this.region;
    return (this.displays || []).map((d) => (region
      ? {
        x: Math.round(d.bounds.x + region.x),
        y: Math.round(d.bounds.y + region.y),
        width: Math.max(48, Math.round(region.width)),
        height: Math.max(48, Math.round(region.height)),
      }
      : { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height }));
  }

  /** What the recording page asks for before it starts. */
  describe() {
    // The layout is the same one computed at the start: if the screens
    // changed between the start and the page's request, the picture and the
    // sound would have gone off to different monitors.
    return {
      layout: this.config ? this.config.layout : this.layout(),
      microphone: this.config ? this.config.microphone : true,
      micGain: this.config ? this.config.micGain : 1,
      format: this.config ? this.config.format : 'video',
      fps: this.config ? this.config.fps : 30,
      systemAudio: this.config ? this.config.systemAudio : canCaptureSystemAudio(),
      // The page shows its own messages, and they have to be in the language
      // of the application like everything else.
      lang: getLang(),
    };
  }

  /**
   * Start the recording.
   *
   * Returns a promise that resolves with the path to the file. The recording
   * window is invisible: recording a meeting must not show through
   * anything.
   */
  async start({ microphone = true, systemAudio = null, maxSeconds = 0, allScreens = false, displayId = null, micGain = 1, region = null, format = 'video', fps = 30 } = {}) {
    if (this.state !== 'idle') throw new Error(t('rec.alreadyRunning'));
    this.state = 'starting';

    // A GIF is written without sound: this format has none anyway.
    const gif = format === 'gif';
    const withMic = gif ? false : microphone;
    const sys = gif ? false : (systemAudio === null ? canCaptureSystemAudio() : !!systemAudio);
    const displays = this.displaysFor(allScreens, displayId);
    // We remember the chosen screens: the frame is drawn by them, and they
    // cannot be taken again — the cursor may have moved to another one by
    // then.
    this.displays = displays;
    // The region in the logical pixels of the screen: the frame is drawn
    // shifted, so that the picked rectangle lands in the top left corner of
    // the canvas.
    this.region = region || null;
    const layout = this.layout(displays);
    if (region && displays.length === 1) {
      layout.canvas = {
        width: Math.max(1, Math.round(region.width)),
        height: Math.max(1, Math.round(region.height)),
      };
      layout.displays = [{
        ...layout.displays[0],
        left: layout.displays[0].left - region.x,
        top: layout.displays[0].top - region.y,
      }];
    }

    // The recording file: the name with milliseconds, so that two recordings
    // in a row do not overwrite each other.
    const name = 'record-' + new Date().toISOString().replace(/[:.]/g, '-') + '.' + (gif ? 'gif' : 'webm');
    this.file = path.join(this.dir, name);

    this.win = new BrowserWindow({
      show: false,
      width: 320,
      height: 240,
      webPreferences: {
        preload: path.join(__dirname, 'preload-recorder.js'),
        contextIsolation: true,
        nodeIntegration: false,
        // The AudioContext in a hidden window must not wait for a user
        // gesture: without this the microphone and the loopback could have
        // stayed two separate tracks.
        autoplayPolicy: 'no-user-gesture-required',
        // getDisplayMedia works fine in a window without a picture, but
        // Chromium asks for the microphone permission itself if there is no
        // permission handler. The handler below allows everything the
        // recording page asks for: it asks for nothing else anyway.
        backgroundThrottling: false,
      },
    });
    this.win.webContents.on('will-navigate', (e) => e.preventDefault());
    this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    // The screen sources are handed out one per request of the page. Only
    // the ones that belong to the recorded screens are taken:
    // desktopCapturer hands over all of them, and its order is not required
    // to match the order of the screens.
    const all = await require('electron').desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
      fetchWindowIcons: false,
    });
    this.sources = orderSources(all, displays);

    this.win.webContents.session.setDisplayMediaRequestHandler(
      (request, callback) => {
        const src = this.sources[this.nextSource];
        this.nextSource += 1;
        if (!src) return callback({ video: null });
        // The loopback gives the system sound: on Windows it is the only way
        // to record what plays on the speakers.
        callback({
          video: src,
          audio: sys && this.nextSource === 1 ? 'loopback' : undefined,
        });
      },
      { useSystemPicker: false }
    );

    // Permissions: the microphone and the screen capture are allowed,
    // everything else is not.
    this.win.webContents.session.setPermissionRequestHandler((_wc, permission, cb) => {
      cb(permission === 'media' || permission === 'audioCapture' || permission === 'display-capture');
    });
    this.win.webContents.session.setPermissionCheckHandler((_wc, permission) =>
      permission === 'media' || permission === 'audioCapture' || permission === 'display-capture'
    );

    this.config = {
      layout,
      microphone: withMic,
      systemAudio: sys,
      micGain: Number(micGain) || 1,
      format: gif ? 'gif' : 'video',
      fps: Number(fps) === 60 ? 60 : 30,
    };
    // The file is opened right away: the chunks are written into it as they
    // arrive.
    this.out = fs.createWriteStream(this.file);
    // The disk could have run out, the file could have landed on a detached
    // drive. Without an EventEmitter handler it throws into the main
    // process.
    this.out.on('error', (e) => {
      if (this.state !== 'idle') {
        this.fail(t('rec.failed', { error: e.message }));
      }
    });
    this.written = 0;
    this.done = new Promise((resolve, reject) => {
      this.resolveDone = resolve;
      this.rejectDone = reject;
    });
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });

    // The page vanished (crashed, closed): the recording cannot go on, and
    // waiting for its end is pointless. Without this the recording would
    // hang until the timer.
    this.win.webContents.on('render-process-gone', () => {
      this.fail(t('rec.windowGone'));
    });
    this.win.on('closed', () => {
      if (this.state === 'starting' || this.state === 'recording') {
        this.fail(t('rec.windowGone'));
      }
    });

    this.win.loadFile(path.join(__dirname, 'renderer', 'recorder', 'recorder.html')).catch((e) => {
      this.fail(t('rec.failed', { error: e.message }));
    });
    await new Promise((resolve, reject) => {
      this.win.webContents.once('did-finish-load', resolve);
      this.win.webContents.once('did-fail-load', (_e, code, desc) => reject(new Error(desc || code)));
    });

    // We wait until the page really starts the recording. Only after that
    // does the call return, and the user can stop the recording with the
    // same hotkey.
    //
    // The page may not answer at all (a hung MediaRecorder, a refused
    // permission without an exception). Without a limit the recording would
    // hang silently, and the app would think it was going on.
    const startGuard = setTimeout(() => {
      this.fail(t('rec.startTimeout'));
    }, 20000);
    if (startGuard.unref) startGuard.unref();
    try {
      await this.ready;
    } finally {
      clearTimeout(startGuard);
    }

    if (maxSeconds > 0) {
      this.stopTimer = setTimeout(() => this.stop(), maxSeconds * 1000);
      this.stopTimer.unref?.();
    }

    return { file: this.file, layout };
  }

  /** The promise of the finished file: it resolves when the recording stops. */
  whenDone() {
    return this.done;
  }

  /**
   * A chunk of the file from the recording page.
   *
   * The chunks are written into the file one after another, without waiting:
   * first the first, then the second. The order of the chunks matters — this
   * is the stream of a single file, and they cannot be rearranged.
   */
  writeChunk(bytes) {
    // The last chunk arrives already after stop(): the state at that moment
    // is "stopping", and it must not be dropped — the file would be left
    // without an end.
    if ((this.state !== 'recording' && this.state !== 'paused' && this.state !== 'stopping') || !bytes || !bytes.length) {
      return Promise.resolve(false);
    }
    const stream = this.out;
    if (!stream || stream.destroyed || stream.writableEnded) return Promise.resolve(false);

    const buf = Buffer.from(bytes);
    this.written += buf.length;
    const task = this.flush.then(() => new Promise((resolve, reject) => {
      try {
        stream.write(buf, (err) => {
          if (err) reject(err);
          else resolve(true);
        });
      } catch (e) {
        reject(e);
      }
    }));
    // The error is taken by whoever waits for this chunk. The queue has to
    // stay workable meanwhile: a reject in this.flush would jam all the
    // following chunks.
    this.flush = task.then(() => {}, () => {});
    return task;
  }

  /** The page reported that the recording started, and which sound sources it took. */
  markStarted(info = null) {
    this.audioInfo = info && typeof info === 'object' ? info : null;
    this.state = 'recording';
    this.startedAt = Date.now();
    this.pausedTotal = 0;
    this.pausedAt = 0;
    if (this.readyResolve) {
      const r = this.readyResolve;
      this.readyResolve = null;
      this.readyReject = null;
      r(true);
    }
    this.onStep(t('rec.started'));
  }

  /**
   * Pause and resume.
   *
   * MediaRecorder does both: during the pause the chunks do not appear, and
   * the recording time does not grow. A stop from a pause first resumes the
   * recording, otherwise MediaRecorder may not hand over the last chunk.
   */
  pause() {
    if (this.state !== 'recording') return false;
    this.state = 'paused';
    this.pausedAt = Date.now();
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('puuush:rec-pause');
    return true;
  }

  resume() {
    if (this.state !== 'paused') return false;
    this.state = 'recording';
    if (this.pausedAt) this.pausedTotal += Date.now() - this.pausedAt;
    this.pausedAt = 0;
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('puuush:rec-resume');
    return true;
  }

  /** How many milliseconds have been written so far, without the pauses. */
  elapsedMs() {
    if (!this.startedAt) return 0;
    const now = this.pausedAt || Date.now();
    return Math.max(0, now - this.startedAt - this.pausedTotal);
  }

  /** The page reported an error. */
  fail(message) {
    const err = new Error(message);
    const wasIdle = this.state === 'idle';
    this.state = 'idle';
    this.discardFile();
    this.cleanup();
    // Both promises get the refusal: one waits for the start of the
    // recording, the other — for the file. The refusal used to go only to
    // the second, and the call that started the recording hung.
    if (this.readyReject) {
      const r = this.readyReject;
      this.readyReject = null;
      this.readyResolve = null;
      r(err);
    }
    if (this.rejectDone) {
      const r = this.rejectDone;
      this.rejectDone = null;
      this.resolveDone = null;
      r(err);
    }
    if (!wasIdle) this.onStep(t('rec.failed', { error: message }));
  }

  /**
   * Stop the recording and save the file.
   *
   * First the page gets the "stop" command, it writes the last chunk and
   * answers. Only after that the file counts as ready.
   */
  async stop() {
    // The stop could have been pressed right after the start, while the page
    // was still bringing up the streams. We wait for the start of the
    // recording, and do not answer "there is nothing to stop": otherwise the
    // first press would have been lost.
    if (this.state === 'starting' && this.ready) {
      await this.ready.catch(() => {});
    }
    if (this.state !== 'recording' && this.state !== 'paused') return null;
    if (this.state === 'paused') this.resume();
    this.state = 'stopping';
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }

    const done = new Promise((resolve) => {
      this.onStopped = resolve;
    });
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('puuush:rec-stop');
    }
    // The page may not answer: the window closed, the tab crashed. Without
    // a time limit the recording would hang forever, and the file would stay
    // unclosed.
    const guard = setTimeout(() => {
      if (this.onStopped) this.markStopped();
    }, 10000);
    if (guard.unref) guard.unref();
    await done;
    clearTimeout(guard);

    const size = this.written;
    const file = this.file;
    // The file is closed before the answer: while it is not fully written, a
    // reader by the link would get a truncated recording.
    await this.flush;
    await new Promise((resolve) => {
      if (!this.out) return resolve();
      this.out.end(resolve);
    });
    this.out = null;
    this.cleanup();
    if (!size) {
      if (this.rejectDone) this.rejectDone(new Error(t('rec.empty')));
      this.resolveDone = null;
      this.rejectDone = null;
      return null;
    }
    this.state = 'idle';
    // The file is ready. The promise resolves here, and only its holder
    // uploads the file: the upload happens exactly once.
    if (this.resolveDone) {
      const r = this.resolveDone;
      this.resolveDone = null;
      this.rejectDone = null;
      r({ path: file, size });
    }
    return { path: file, size };
  }

  /** The page has written the last chunk. */
  markStopped() {
    if (this.onStopped) {
      const r = this.onStopped;
      this.onStopped = null;
      r();
    }
  }

  /** The window was closed, the page vanished: a recording without a result. */
  cleanup() {
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    if (this.win && !this.win.isDestroyed()) {
      try { this.win.destroy(); } catch (e) { /* already closed */ }
    }
    this.win = null;
    this.startedAt = 0;
    this.pausedAt = 0;
    this.pausedTotal = 0;
    this.sources = [];
    this.nextSource = 0;
  }

  /** The recording fell apart: the file is unfinished, it has to leave the disk. */
  discardFile() {
    if (this.out) {
      try { this.out.destroy(); } catch (e) { /* already closed */ }
      this.out = null;
    }
    if (this.file) {
      try { fs.unlinkSync(this.file); } catch (e) { /* the file might not have been there */ }
    }
  }
}

/**
 * The screen sources in the order of the recorded screens.
 *
 * desktopCapturer hands over all the screens in a row, and its order is not
 * required to match the order from screen.getAllDisplays. Mix them up, and
 * the recording starts on the wrong monitor. Here the source is matched to
 * the screen by the same signs as in a shot: identifier, name, proportions.
 */
function orderSources(sources, displays) {
  const used = new Set();
  const out = [];
  for (const display of displays) {
    let src = sources.find((s) => !used.has(s) && String(s.display_id) === String(display.id));
    if (!src) {
      src = sources.find((s) => !used.has(s) && s.name && display.name && s.name === display.name);
    }
    if (!src && sources.length === displays.length) {
      const free = sources.filter((s) => !used.has(s));
      src = free[0];
    }
    if (src) {
      used.add(src);
      out.push(src);
    }
  }
  // If the matching failed, it is better to record all the sources in order
  // than to record nothing.
  if (!out.length) return sources.slice();
  return out;
}

/**
 * The IPC channels of the recording page.
 *
 * They are put here, and not in main.js, because they belong to the
 * recording: both the main process and the recording check have to set them
 * up the same way. The recording page used to be dead without the main
 * process, and the "no handler" error surfaced only when the app started.
 */
function registerRecorderIpc(getRecorder, { t, ipcMain }) {
  const handle = (channel, fn) =>
    ipcMain.handle(channel, (_e, arg) => fn(_e, arg));

  /**
   * The message of a recording error.
   *
   * The page sends a dictionary key when it has no detail of its own, so
   * that the wording follows the language of the application. A real message
   * from the browser is passed through as it is: only the keys listed here
   * are translated, so a message that happens to look like a key stays as
   * the browser wrote it.
   */
  const ERROR_KEYS = new Set(['rec.frame.error', 'rec.notFinished']);
  const resolveMessage = (message) => {
    const text = String(message || '');
    if (!text) return '';
    return ERROR_KEYS.has(text) ? t(text) : text;
  };
  handle('puuush:rec-layout', () => {
    const rec = getRecorder();
    if (!rec) throw new Error(t('rec.notRunning'));
    return rec.describe();
  });
  handle('puuush:rec-started', (_e, info) => {
    const rec = getRecorder();
    if (rec) rec.markStarted(info);
    return true;
  });
  handle('puuush:rec-stopped', () => {
    const rec = getRecorder();
    if (rec) rec.markStopped();
    return true;
  });
  handle('puuush:rec-pause', () => {
    const rec = getRecorder();
    return rec ? rec.pause() : false;
  });
  handle('puuush:rec-resume', () => {
    const rec = getRecorder();
    return rec ? rec.resume() : false;
  });
  // The IPC event comes first, the message second: the event used to end up
  // here, and any recording error turned into "[object Object]".
  handle('puuush:rec-error', (_e, message) => {
    const rec = getRecorder();
    if (rec) rec.fail(String(resolveMessage(message) || t('rec.failed', { error: '' })));
    return true;
  });
  // A chunk of the file: invoke returns when the chunk has landed in the
  // write stream. There used to be a send without an answer here, and the
  // last chunk could arrive after the file was closed — the recording lost
  // its end.
  handle('puuush:rec-chunk', async (_e, bytes) => {
    const rec = getRecorder();
    if (!rec || !bytes) return false;
    return rec.writeChunk(Buffer.from(bytes));
  });
}

module.exports = {
  canCaptureSystemAudio, layoutFor, orderSources, Recorder, registerRecorderIpc,
};
