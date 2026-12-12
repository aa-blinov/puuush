'use strict';
/**
 * Settings and history. Everything in JSON next to the app, without a DB:
 * the amount of data is small, and moving to another computer is simple — copy
 * the file.
 */

const { t, LANGS } = require('./i18n');
const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');

const HISTORY_LIMIT = 30;
const HOST_NAMES = ['auto', 'own', 's3', 'catbox', 'litterbox', 'x0', 'uguu', 'pomf2'];
const RECORD_TARGETS = ['cloud', 'disk', 'both'];
const PHOTO_MODES = ['link', 'clipboard'];
const VIDEO_MODES = ['link', 'clipboard', 'disk'];
const RECORD_AREAS = ['screen', 'region', 'all'];
const RECORD_FORMATS = ['video', 'gif'];
const RECORD_FPS = [30, 60];
const RECORD_GAINS = [1, 1.5, 2];
const THEMES = ['system', 'light', 'dark'];

const DEFAULTS = {
  hotkey: 'CommandOrControl+Shift+S',
  // All three on Ctrl+Shift, with one hand: in browsers those letters are
  // free, and Ctrl+Alt on Windows collides with AltGr and breaks typing.
  imageHotkey: 'CommandOrControl+Shift+P', // the picture into the clipboard, no upload
  // Not Ctrl+Shift+R: in a browser that is a hard reload of the page.
  recordHotkey: 'CommandOrControl+Shift+M', // screen recording with sound
  pauseHotkey: '', // empty — pause only from the recording panel
  host: 'auto', // auto | own | s3 | catbox | litterbox | x0 | uguu | pomf2
  // The order of the cloud hosts, measured on this machine. Empty — the
  // default order. The region changes the latency, so it is not hardcoded.
  hostOrder: [],
  own: { base_url: '', write_key: '' },
  // S3/MinIO: the public address of the bucket the link is built from. Empty —
  // the endpoint with the bucket itself: a local MinIO serves the files from
  // there.
  s3: {
    endpoint: '',
    bucket: '',
    region: 'us-east-1',
    access_key: '',
    secret_key: '',
    public_base: '',
  },
  openAfterUpload: false,
  keepLocalCopy: true,
  // The editor between the region pick and the upload: arrows, text, pixels,
  // cropping.
  editor: true,
  saveDir: '', // empty -> Pictures/puuush
  launchAtLogin: false, // only macOS and Windows; on Linux Electron cannot do it
  lang: 'en', // the interface language; Russian is switched on in the settings
  theme: 'system', // the look: system, light or dark
  recordMicrophone: true, // the microphone in the recording
  recordSystemAudio: true, // the system sound in the recording (where the system can)
  recordAllScreens: false, // compatibility with old settings
  // cursor | all | the id of a particular screen. The new field matters more
  // than the old boolean.
  recordScreen: 'cursor',
  recordMaxSeconds: 0, // 0 -> no limit
  // Where to put the finished recording: cloud — upload and give a link, disk
  // — leave it as a file on disk, both — both of those. A shot is decided by
  // the keepLocalCopy setting, and a meeting recording the user chooses in
  // advance.
  recordTarget: 'cloud', // deprecated: old settings are moved into videoMode
  // What to do with the recording: link — upload and give a link, clipboard —
  // put the file into the clipboard as a file, disk — leave it as a file and
  // copy the path.
  videoMode: 'link', // link | clipboard | disk
  // What to do with a shot: a link, or the picture straight into the clipboard.
  photoMode: 'link', // link | clipboard
  // The area of the recording: the whole screen, a region picked with a
  // frame, or all the screens.
  recordArea: 'screen', // screen | region | all
  // The format of the recording: a video with sound or a GIF without it.
  recordFormat: 'video', // video | gif
  recordFps: 30, // 30 | 60
  // The microphone gain. The same microphone sounds different on different
  // machines, and a quiet recording of a meeting is a recording nobody
  // listens to.
  recordMicGain: 1, // 1 | 1.5 | 2
};

function file(name) {
  return path.join(app.getPath('userData'), name);
}

/**
 * Writes the file atomically: first a temporary one next to it, then a
 * rename.
 *
 * fs.writeFileSync breaks off halfway when the disk runs out or the power is
 * pulled. Then a truncated JSON is left, which on the next read quietly
 * turns into the default values. For the settings that is especially ugly:
 * the chosen "own server only" came back as "auto", and the next screenshot
 * went off to a public catbox without any warning.
 */
function writeJson(name, data) {
  const target = file(name);
  const tmp = `${target}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, target);
    return true;
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch (e2) {
      /* the temporary file may not have been there — not a problem */
    }
    return false;
  }
}

/**
 * The settings file did not read: broken JSON or no permissions.
 *
 * Silently taking the default values is dangerous: the user chose "own box
 * only" so that the screenshots would not go anywhere outside, and after a
 * restart the mode came back to "auto", and the next shot went off to a
 * public catbox. So the fact of the breakage is remembered, and the client
 * shows it in the tray and in the settings window.
 */
let settingsBroken = null;

const SETTINGS_FILE = 'settings.json';

/**
 * The broken mark is put only on the settings file.
 *
 * The history is read by the same general JSON reader, and the structure
 * check used to complain about it: the history is an array. Because of that
 * it was always read empty, and the broken-settings mark was set by the
 * history — that is, every load was blocked forever.
 */
function noteBroken(name, key, vars) {
  console.error(`${name}: ${t(key, vars)}`);
  // The key is stored, not the finished string: the read at startup happens
  // before setLang, and the translated text would stick to the language of
  // the moment of the read.
  if (name === SETTINGS_FILE) settingsBroken = { name, key, vars };
}

const validSettings = (d) =>
  !!d && typeof d === 'object' && !Array.isArray(d) &&
  (!d.host || HOST_NAMES.includes(d.host)) &&
  (!d.lang || LANGS.includes(d.lang));

const validHistory = (d) => Array.isArray(d);

/** Reads the JSON and lets the caller check the structure: the settings and history differ. */
function readJson(name, fallback, validate) {
  // The broken mark describes the last read, not any past one: otherwise a
  // file fixed by hand (or deleted) would block the uploads until a restart.
  // Every branch of the breakage below sets it anew.
  if (name === SETTINGS_FILE) settingsBroken = null;
  let raw;
  try {
    raw = fs.readFileSync(file(name), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return fallback; // the file is not there yet, that is normal
    noteBroken(name, 'store.notRead', { error: e.code || e.message });
    return fallback;
  }
  // An empty file used to quietly turn into the default values: the "own
  // server only" mode vanished without a trace. An empty file is a breakage.
  if (!raw.trim()) {
    noteBroken(name, 'store.empty');
    return fallback;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    // A clear reason goes into the window, the raw message of the parser
    // stays in the log.
    console.error(`${name}: ${e.message}`);
    noteBroken(name, 'store.broken');
    return fallback;
  }
  if (validate && !validate(data)) {
    noteBroken(name, 'store.unexpected');
    return fallback;
  }
  return data;
}

/** The settings are written and read again: the breakage is cleared. */
function clearBroken() {
  settingsBroken = null;
}

/** What broke in the settings, or null if everything is fine. */
function brokenReason() {
  return settingsBroken ? `${settingsBroken.name} ${t(settingsBroken.key, settingsBroken.vars)}` : null;
}

/** The default language follows the system locale: a Russian system gets Russian. */
function systemLang() {
  try {
    const loc = app && typeof app.getLocale === 'function' ? app.getLocale() : '';
    return loc && loc.toLowerCase().startsWith('ru') ? 'ru' : 'en';
  } catch {
    return 'en';
  }
}

// The secrets in the settings file: the write key of the own server and the
// S3 secret. Any program with access to the profile reads them as plain
// text, so on disk they lie encrypted with the OS key (DPAPI, Keychain,
// libsecret). Where there is no encryption, the old plain text stays: it
// cannot get worse than it was.
const ENC = 'enc:v1:';
const SECRET_FIELDS = [['own', 'write_key'], ['s3', 'secret_key'], ['s3', 'access_key']];

function canEncrypt() {
  try {
    return !!(safeStorage && safeStorage.isEncryptionAvailable());
  } catch {
    return false;
  }
}

function mapSecrets(settings, fn) {
  const out = { ...settings };
  for (const [group, key] of SECRET_FIELDS) {
    if (out[group] && typeof out[group][key] === 'string' && out[group][key]) {
      out[group] = { ...out[group], [key]: fn(out[group][key]) };
    }
  }
  return out;
}

function sealSecrets(settings) {
  if (!canEncrypt()) return settings;
  return mapSecrets(settings, (v) =>
    v.startsWith(ENC) ? v : ENC + safeStorage.encryptString(v).toString('base64'));
}

function openSecrets(settings) {
  return mapSecrets(settings, (v) => {
    if (!v.startsWith(ENC)) return v;
    try {
      return safeStorage.decryptString(Buffer.from(v.slice(ENC.length), 'base64'));
    } catch {
      // The profile was moved to another machine or another account: there
      // is nothing to decrypt with, and an empty key is more honest than
      // sending the ciphertext as a password.
      return '';
    }
  });
}

function getSettings() {
  const saved = openSecrets(readJson('settings.json', {}, validSettings));
  const merged = { ...DEFAULTS, ...saved };
  merged.own = { ...DEFAULTS.own, ...(saved.own || {}) };
  merged.s3 = { ...DEFAULTS.s3, ...(saved.s3 || {}) };
  if (!HOST_NAMES.includes(merged.host)) merged.host = 'auto';
  if (!RECORD_TARGETS.includes(merged.recordTarget)) merged.recordTarget = DEFAULTS.recordTarget;
  // Migration: "where to put the recording" used to live in recordTarget.
  if (!saved.videoMode) {
    // The old file knew only recordTarget: we move its value over.
    merged.videoMode = saved.recordTarget === 'disk' ? 'disk' : 'link';
  } else if (!VIDEO_MODES.includes(merged.videoMode)) {
    merged.videoMode = 'link';
  }
  if (!PHOTO_MODES.includes(merged.photoMode)) merged.photoMode = DEFAULTS.photoMode;
  if (!RECORD_AREAS.includes(merged.recordArea)) merged.recordArea = DEFAULTS.recordArea;
  if (!RECORD_FORMATS.includes(merged.recordFormat)) merged.recordFormat = DEFAULTS.recordFormat;
  if (!RECORD_FPS.includes(Number(merged.recordFps))) merged.recordFps = DEFAULTS.recordFps;
  if (!RECORD_GAINS.includes(Number(merged.recordMicGain))) merged.recordMicGain = DEFAULTS.recordMicGain;
  if (!LANGS.includes(merged.lang)) merged.lang = systemLang();
  else if (!saved.lang) merged.lang = systemLang();
  // Migration: Ctrl+Shift+R was the default for recording, but in a browser
  // that is a hard reload of the page, and the recording is more needed. The
  // old saved default moves over to the new one.
  if (saved.recordHotkey === 'CommandOrControl+Shift+R') merged.recordHotkey = DEFAULTS.recordHotkey;
  // Migration: the hotkeys of the picture and the recording used to live on
  // Ctrl+Alt+…, which is AltGr on Windows.
  if (saved.imageHotkey === 'CommandOrControl+Alt+S') merged.imageHotkey = DEFAULTS.imageHotkey;
  if (saved.recordHotkey === 'CommandOrControl+Alt+R') merged.recordHotkey = DEFAULTS.recordHotkey;
  // The default value is already in merged, so we look at the saved file
  // itself: the old version wrote only recordAllScreens.
  if (typeof saved.recordScreen !== 'string' || !saved.recordScreen) {
    merged.recordScreen = merged.recordAllScreens === true ? 'all' : 'cursor';
  }
  return merged;
}

/**
 * Saves the settings.
 *
 * Throws if the write failed. Silently returning "success" was dangerous:
 * the settings window would show the new value, and after a restart
 * everything would roll back, and the privacy mode would quietly come back
 * to "auto".
 *
 * The bad folder is cut off here, and not in the IPC handler: that way no
 * window and no other write path accepts it.
 */
function setSettings(patch) {
  checkPatch(patch);
  if (patch.saveDir !== undefined) checkShotsDir(patch.saveDir);
  const current = getSettings();
  const next = { ...current, ...patch };
  if (patch.own) next.own = { ...current.own, ...patch.own };
  if (patch.s3) next.s3 = { ...current.s3, ...patch.s3 };
  checkHotkeys(next);
  if (!writeJson('settings.json', sealSecrets(next))) {
    throw new Error(t('store.cannotWrite'));
  }
  return next;
}

const SETTING_TYPES = {
  hotkey: 'string', imageHotkey: 'string', recordHotkey: 'string',
  hostOrder: 'array',
  host: 'string', saveDir: 'string',
  lang: 'string', theme: 'string', pauseHotkey: 'string',
  openAfterUpload: 'boolean', keepLocalCopy: 'boolean', editor: 'boolean', launchAtLogin: 'boolean',
  recordMicrophone: 'boolean', recordSystemAudio: 'boolean', recordAllScreens: 'boolean',
  recordScreen: 'string', recordMaxSeconds: 'number',
  recordTarget: 'string', recordMicGain: 'number',
  videoMode: 'string', photoMode: 'string', recordArea: 'string',
  recordFormat: 'string', recordFps: 'number',
  own: 'object',
  s3: 'object',
};

/**
 * Three combinations on one key will not fit.
 *
 * The check lives here, and not in the IPC handler, because the settings are
 * written from the window as well as from the command line: the rule is one
 * and has to hold everywhere. The check used to stand only in the main
 * process, and the recording could get the same combination as the shot.
 */
function checkHotkeys(next) {
  const keys = ['hotkey', 'imageHotkey', 'recordHotkey', 'pauseHotkey'];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      if (next[keys[i]] && next[keys[i]] === next[keys[j]]) {
        throw new Error(t('note.sameHotkeys'));
      }
    }
  }
}

/**
 * A value that getSettings() would not accept later cannot be put on disk: a
 * file with host: 'bogus' is declared broken on the next read, and all the
 * uploads are blocked. Unknown keys are a refusal too, not a silent write.
 */
function checkPatch(patch) {
  for (const [key, value] of Object.entries(patch)) {
    const type = SETTING_TYPES[key];
    // An array has typeof "object", so it is checked separately. There used
    // to be a single comparison with typeof here, and hostOrder was never
    // saved: the order of the hosts stayed quietly empty.
    let ok = type !== undefined && value !== null &&
      (type === 'array' ? Array.isArray(value) : typeof value === type);
    if (ok && type === 'array') {
      ok = value.every((v) => typeof v === 'string');
    }
    ok = ok &&
      (key !== 'host' || HOST_NAMES.includes(value)) &&
      (key !== 'recordTarget' || RECORD_TARGETS.includes(value)) &&
      (key !== 'recordMicGain' || RECORD_GAINS.includes(Number(value))) &&
      (key !== 'videoMode' || VIDEO_MODES.includes(value)) &&
      (key !== 'photoMode' || PHOTO_MODES.includes(value)) &&
      (key !== 'recordArea' || RECORD_AREAS.includes(value)) &&
      (key !== 'recordFormat' || RECORD_FORMATS.includes(value)) &&
      (key !== 'recordFps' || RECORD_FPS.includes(Number(value))) &&
      (key !== 'lang' || LANGS.includes(value)) &&
      (key !== 'theme' || THEMES.includes(value));
    if (!ok) throw new Error(t('store.badValue', { key }));
  }
}

/**
 * The folder for the local copies. An empty string — Pictures/puuush. A leading
 * `~` is expanded on Windows too: people write `~\Shots` there as often as
 * `~/Shots`.
 */
function resolveShotsDir(saveDir) {
  return saveDir
    ? path.resolve(saveDir.replace(/^~(?=$|[\\/])/, app.getPath('home')))
    : path.join(app.getPath('pictures'), 'puuush');
}

/**
 * Checks the folder the user chose in the settings before it is saved.
 * Throws a clear error if files cannot be created in it: otherwise a bad
 * path surfaces only on the first screenshot, and the cause is lost.
 */
function checkShotsDir(saveDir) {
  const dir = resolveShotsDir(saveDir);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (e) {
    throw new Error(t('store.saveDirBad', { path: dir, error: e.code || e.message }));
  }
}

/** The folder for the local copies of the shots. Creates it if it is not there yet. */
function shotsDir() {
  const dir = resolveShotsDir(getSettings().saveDir);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    /* we could not — return it as it is, the caller will sort it out */
  }
  return dir;
}

function getHistory() {
  const h = readJson('history.json', [], validHistory);
  return Array.isArray(h) ? h : [];
}

function addHistory(entry) {
  const list = getHistory();
  list.unshift({ at: Date.now(), ...entry });
  // The history is auxiliary: losing it must not break the upload.
  writeJson('history.json', list.slice(0, HISTORY_LIMIT));
  return list.slice(0, HISTORY_LIMIT);
}

function clearHistory() {
  writeJson('history.json', []);
}

function historyEntryId(entry) {
  return `${entry.at || 0}|${entry.url || ''}|${entry.file || ''}`;
}

function updateHistoryEntry(id, patch) {
  const list = getHistory();
  const index = list.findIndex((entry) => entry && historyEntryId(entry) === id);
  if (index < 0) return false;
  list[index] = { ...list[index], ...patch };
  writeJson('history.json', list);
  return true;
}

module.exports = {
  RECORD_TARGETS, RECORD_GAINS, PHOTO_MODES, VIDEO_MODES, RECORD_AREAS, RECORD_FORMATS, RECORD_FPS,
  DEFAULTS,
  brokenReason,
  clearBroken,
  getSettings,
  setSettings,
  getHistory,
  addHistory,
  clearHistory,
  updateHistoryEntry,
  shotsDir,
  checkShotsDir,
};
