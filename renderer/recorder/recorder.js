/**
 * The recording page.
 *
 * It lives in an invisible window and does three things: takes the screen
 * streams, takes the sound and encodes everything into one file.
 *
 * Why a page and not the main process: MediaRecorder is in Chromium, and
 * the microphone with the system sound is only available from there. The
 * main process gets the finished chunks of the file and writes them to disk.
 *
 * Several screens are glued onto a canvas. If there is more than one,
 * the picture is squeezed to a sensible width: encoding a canvas of 5760
 * points is expensive, and nothing can be read on it anyway.
 */

import { GifEncoder } from './gif.js';
import en from '../../src/locales/en.json';
import ru from '../../src/locales/ru.json';

const bridge = window.puuush;

const dicts = { en, ru };
let dict = dicts.en;

/**
 * The wording of the page.
 *
 * The page has a few messages of its own, and they have to be in the language
 * of the application like everything else. The language comes with the
 * layout, because the page never sees the settings.
 */
function setDict(lang) {
  dict = dicts[lang] || dicts.en;
  document.documentElement.lang = lang || 'en';
}

/** The maximum width of the recording frame: wider is not needed and is expensive. */
const MAX_FRAME_WIDTH = 2560;

/**
 * The width limit for GIF.
 *
 * At 30 frames the encoder keeps up with a 1600 point frame, and the
 * desktop stays readable on it. At 60 the margin in time is half as big,
 * so the width drops to 960: a smooth frame without drops is better than
 * an exact copy of the monitor the encoder cannot hand over in time.
 */
const MAX_GIF_WIDTH_30 = 1600;
const MAX_GIF_WIDTH_60 = 960;

/**
 * How to ask for the microphone.
 *
 * The processing is turned off in all three places. Chromium otherwise
 * turns on echo cancellation and automatic gain: they cut the quiet
 * places and level the voice, and on a recording of a meeting that is
 * heard as a squeezed sound. The rate of 48 kHz and mono: enough for the
 * voice, Opus encodes mono anyway.
 */
const MIC_CONSTRAINTS = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 1,
  sampleRate: 48000,
};

/**
 * How many bits per second to give the video.
 *
 * For a screen and a presentation that is enough, and an hour of
 * recording comes to roughly a gigabyte. It is computed from the size of
 * the frame, so a small frame does not take too much and a big one does
 * not turn into mush.
 */
function videoBitrate(width, height, fps) {
  const bits = width * height * fps * 0.03;
  return Math.round(Math.min(6_000_000, Math.max(1_200_000, bits)));
}

/** The size of the recording frame after the squeeze. Even: encoders like even sizes. */
function frameSize(canvas, maxWidth = MAX_FRAME_WIDTH) {
  const scale = Math.min(1, maxWidth / Math.max(1, canvas.width));
  return {
    scale,
    width: Math.max(2, Math.round((canvas.width * scale) / 2) * 2),
    height: Math.max(2, Math.round((canvas.height * scale) / 2) * 2),
  };
}

/**
 * The chunks of the recording go to the main process one by one and in the
 * same order in which MediaRecorder handed them over.
 *
 * This is not only about saving memory. The last chunk arrives after the
 * call of stop(), and if it is sent right after the "stopped" signal, the
 * main process will have closed the file earlier. Then the recording of
 * the meeting stays without its last cluster: it opens, but breaks off
 * in the middle.
 *
 * The chain of promises keeps the order, and invoke waits until the main
 * process has taken the chunk — that also keeps IPC from piling up
 * megabytes in memory.
 */
let chunkChain = Promise.resolve();
let chunkFailure = null;

function sendChunk(blob) {
  chunkChain = chunkChain.then(async () => {
    if (chunkFailure) return;
    const buf = await blob.arrayBuffer();
    if (buf.byteLength) await bridge.recChunk(new Uint8Array(buf));
  }).catch((e) => {
    chunkFailure = e;
  });
  return chunkChain;
}

async function main() {
  const cfg = await bridge.recLayout();
  setDict(cfg.lang);
  const layout = cfg.layout;
  const streams = [];
  const videos = [];

  // The first request takes the system sound as well: the loopback output
  // device comes with the screen and cannot be got on its own.
  for (let i = 0; i < layout.displays.length; i++) {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: cfg.fps },
      audio: i === 0 && cfg.systemAudio,
    });
    streams.push(stream);
    const v = document.createElement('video');
    v.srcObject = stream;
    v.muted = true;
    v.playsInline = true;
    await v.play().catch(() => {});
    videos.push(v);
  }

  // The microphone: a request of its own, the permission for it is given by the main process.
  let mic = null;
  if (cfg.microphone) {
    mic = await navigator.mediaDevices.getUserMedia({
      audio: MIC_CONSTRAINTS,
    });
  }

  const gifWidth = cfg.fps === 60 ? MAX_GIF_WIDTH_60 : MAX_GIF_WIDTH_30;
  const size = frameSize(layout.canvas, cfg.format === 'gif' ? gifWidth : MAX_FRAME_WIDTH);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  // willReadFrequently: the GIF reads the canvas every frame, and without this
  // flag Chromium pushes the pixels through video memory and warns in the console.
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: cfg.format === 'gif' });

  // The frame is drawn when the picture on the screen changes, but no more
  // often than the encoder needs it: extra frames are extra processor work.
  let last = 0;
  const step = 1000 / cfg.fps;
  const draw = (now) => {
    requestAnimationFrame(draw);
    if (now - last < step - 1) return;
    last = now;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < videos.length; i++) {
      const d = layout.displays[i];
      const v = videos[i];
      if (!v.videoWidth) continue;
      ctx.drawImage(
        v,
        d.left * size.scale,
        d.top * size.scale,
        d.width * size.scale,
        d.height * size.scale
      );
    }
  };
  requestAnimationFrame(draw);

  // GIF: neither MediaRecorder nor sound. The frames are taken from the canvas
  // and encoded on the spot, because the browser cannot encode GIF at all.
  if (cfg.format === 'gif') {
    await runGif(canvas, ctx, cfg);
    return;
  }

  const out = canvas.captureStream(cfg.fps);

  // The sound is mixed into one track.
  //
  // The microphone and the system sound are separate tracks from different
  // streams. MediaRecorder can write several tracks, but players and
  // meeting services understand such a recording every other time, and
  // sometimes play only the first. Mixing into one stream gives exactly
  // what is needed: both the person and what plays on the machine, in one track.
  const audio = await mixAudio(streams, mic, cfg.micGain);

  if (audio) {
    if (audio.mixed) out.addTrack(audio.mixed);
    else for (const track of audio.tracks) out.addTrack(track);
  }

  const mime = pickMime();
  const options = { videoBitsPerSecond: videoBitrate(canvas.width, canvas.height, cfg.fps) };
  if (mime) options.mimeType = mime;
  // 160 kbit/s per Opus track: at 128 the voice sounds squeezed in places,
  // and the difference in file size for an hour of recording is small.
  if (out.getAudioTracks().length) options.audioBitsPerSecond = 160_000;

  const recorder = new MediaRecorder(out, options);
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size) sendChunk(e.data);
  };
  recorder.onerror = (e) => {
    const detail = (e && e.error && e.error.message) || (e && e.message) || '';
    bridge.recError(detail || dict['rec.frame.error']).catch(() => {});
  };
  recorder.start(1000);

  // The main process gets not only "it started" but also the makeup of the
  // sound. That way the check can make sure the microphone and the system
  // sound really were mixed into one track and did not stay a lone microphone.
  await bridge.recStarted({
    audioTracks: out.getAudioTracks().length,
    audioSources: audio ? audio.tracks.length : 0,
    mixed: !!(audio && audio.mixed),
    microphone: !!mic,
    micGain: Number(cfg.micGain) || 1,
    systemAudio: streams.some((stream) => stream.getAudioTracks().length > 0),
  });

  // The stop comes as a message: the main process cannot stop a
  // MediaRecorder in another process directly.
  let stopping = false;
  const stopTracks = () => {
    for (const stream of streams) for (const t of stream.getTracks()) t.stop();
    if (mic) for (const t of mic.getAudioTracks()) t.stop();
    for (const t of out.getTracks()) t.stop();
    if (audio && audio.ctx) audio.ctx.close().catch(() => {});
  };

  // Pause and resume: MediaRecorder knows both on its own, and while paused
  // the chunks simply do not appear. The main process counts the recording time.
  bridge.onPause(() => {
    if (recorder.state === 'recording') recorder.pause();
  });
  bridge.onResume(() => {
    if (recorder.state === 'paused') recorder.resume();
  });

  bridge.onStop(async () => {
    if (stopping) return;
    stopping = true;
    try {
      // stop() only asks MediaRecorder to finish: the last dataavailable
      // and the stop event come asynchronously. We wait for the stop itself,
      // otherwise the main process closes the file before the last chunk.
      if (recorder.state !== 'inactive') {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(dict['rec.notFinished'])), 10000);
          recorder.addEventListener('stop', () => {
            clearTimeout(timer);
            resolve();
          }, { once: true });
          try {
            recorder.stop();
          } catch (e) {
            clearTimeout(timer);
            reject(e);
          }
        });
      }
      // All the chunks, including the last, have already gone to the main
      // process: the invoke above waits for the confirmation of the write to disk.
      await chunkChain;
      if (chunkFailure) throw chunkFailure;
      stopTracks();
      await bridge.recStopped();
    } catch (e) {
      stopTracks();
      await bridge.recError(String((e && e.message) || e)).catch(() => {});
    }
  });
}

/**
 * The GIF recording: the frames are taken from the canvas by a timer and
 * encoded right away.
 *
 * A timer, not requestAnimationFrame: the frame rate of the GIF is set by
 * the setting, and it does not have to match the rate of the monitor. If
 * the encoder does not keep up, the frame is skipped, and the delay of the
 * next one is counted from the real time: the player does not stretch the
 * recording over extra minutes.
 */
async function runGif(canvas, ctx, cfg) {
  const encoder = new GifEncoder(canvas.width, canvas.height, cfg.fps);
  await bridge.recStarted({
    audioTracks: 0,
    audioSources: 0,
    mixed: false,
    microphone: false,
    micGain: 1,
    systemAudio: false,
    format: 'gif',
  });

  let paused = false;
  let stopping = false;
  let busy = false;
  let last = 0;
  let chain = Promise.resolve();
  let failure = null;

  let timer = null;
  const interval = Math.max(8, Math.round(1000 / cfg.fps));
  const tick = async () => {
    if (stopping) return;
    const started = performance.now();
    if (!paused && !busy) {
      busy = true;
      try {
        const delay = last ? (started - last) / 10 : 100 / cfg.fps;
        last = started;
        const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const bytes = encoder.addFrame(frame.data, delay);
        chain = chain.then(() => bridge.recChunk(bytes));
        await chain;
      } catch (e) {
        failure = e;
      } finally {
        busy = false;
      }
    }
    // The next frame is counted from the start of the current one, not from
    // the end of the write to disk. Otherwise the encoding time is added to
    // the interval, and instead of 30 frames there are 20. If the encoder
    // still lags, the next tick goes right away and the recording catches
    // up with the chosen rate.
    if (!stopping) {
      timer = setTimeout(tick, Math.max(1, interval - (performance.now() - started)));
    }
  };
  timer = setTimeout(tick, interval);

  bridge.onPause(() => { paused = true; });
  bridge.onResume(() => { paused = false; last = 0; });

  await new Promise((resolve) => {
    bridge.onStop(async () => {
      if (stopping) return;
      stopping = true;
      clearTimeout(timer);
      try {
        await chain;
        if (failure) throw failure;
        await bridge.recChunk(encoder.finish());
        await bridge.recStopped();
      } catch (e) {
        await bridge.recError(String((e && e.message) || e)).catch(() => {});
      }
      resolve();
    });
  });
}

/**
 * Mixes the microphone and the system sound into one track.
 *
 * Returns null if there is no sound at all: then the recording goes without
 * a sound track instead of failing. If Web Audio did not start, the tracks
 * are added as they are — two tracks are better than none.
 */
async function mixAudio(streams, mic, micGain = 1) {
  const tracks = [];
  // The microphone goes with its own gain, the system sound as it is: the
  // person has already set the volume of the system, and raising it along
  // with the microphone would overload the track.
  const inputs = [];
  for (const stream of streams) {
    for (const track of stream.getAudioTracks()) { tracks.push(track); inputs.push({ track, gain: 1 }); }
  }
  if (mic) {
    for (const track of mic.getAudioTracks()) {
      tracks.push(track);
      inputs.push({ track, gain: Number(micGain) > 0 ? Number(micGain) : 1 });
    }
  }
  if (!tracks.length) return null;

  try {
    const ctx = new AudioContext();
    if (ctx.state === 'suspended') await ctx.resume();
    const dest = ctx.createMediaStreamDestination();
    for (const input of inputs) {
      const src = ctx.createMediaStreamSource(new MediaStream([input.track]));
      if (input.gain === 1) {
        src.connect(dest);
      } else {
        const amp = ctx.createGain();
        amp.gain.value = input.gain;
        src.connect(amp);
        amp.connect(dest);
      }
    }
    const mixed = dest.stream.getAudioTracks()[0];
    if (mixed) return { mixed, tracks, ctx };
  } catch (e) {
    // Web Audio did not start: then we write the tracks as they are. Two
    // tracks that not every player understands are better than a recording
    // without sound.
  }
  return { mixed: null, tracks, ctx: null };
}

/**
 * The format of the recording.
 *
 * VP9 and Opus give a good quality and a small file, but old builds of
 * Chromium do not take them, so there are fallbacks, and the last one is
 * plain WebM, which everything understands.
 */
function pickMime() {
  const list = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  for (const m of list) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
  }
  return '';
}

main().catch((e) => {
  bridge.recError(String((e && e.message) || e));
});
