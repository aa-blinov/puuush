 'use strict';
/**
 * The bridge for the recording page.
 *
 * A separate preload, like the region picker window has: the recording page
 * needs neither the write key, nor the server address, nor the upload of an
 * arbitrary file. What is here is exactly what the recording needs: the
 * screen layout, file chunks and commands.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('puuush', {
  /** The screen layout, the audio flags and where to put everything. */
  recLayout: () => ipcRenderer.invoke('puuush:rec-layout'),

  /** A chunk of the recorded file. invoke waits until main has taken it. */
  recChunk: (bytes) => ipcRenderer.invoke('puuush:rec-chunk', bytes),

  /** The recording has started; info tells which audio sources went in. */
  recStarted: (info) => ipcRenderer.invoke('puuush:rec-started', info),

  /** The recording has stopped. */
  recStopped: () => ipcRenderer.invoke('puuush:rec-stopped'),

  /** A recording error. */
  recError: (message) => ipcRenderer.invoke('puuush:rec-error', message),

  /** The "stop" command. */
  onStop: (cb) => ipcRenderer.on('puuush:rec-stop', () => cb()),

  /** Pause and resume: MediaRecorder does that on its own. */
  onPause: (cb) => ipcRenderer.on('puuush:rec-pause', () => cb()),
  onResume: (cb) => ipcRenderer.on('puuush:rec-resume', () => cb()),

  fps: 30,
});
