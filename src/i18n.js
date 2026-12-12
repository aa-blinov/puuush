'use strict';
/**
 * The language of the main process.
 *
 * The words live in src/locales/*.json, and two different worlds read them:
 * the main process (this file) and the interface windows
 * (renderer/shared/i18n.js). One copy of the dictionaries for both, otherwise
 * a line about "the buffer is busy" would appear in two places and drift
 * apart.
 *
 * The default language is English. Russian is switched on by the person in
 * the settings, and the choice lies in settings.json next to the rest.
 */
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, 'locales');
const LANGS = ['en', 'ru'];
const DEFAULT_LANG = 'en';

const dicts = {};
for (const lang of LANGS) {
  try {
    dicts[lang] = JSON.parse(fs.readFileSync(path.join(DIR, `${lang}.json`), 'utf8'));
  } catch (e) {
    // There are no dictionaries: the app must still start and show keys
    // instead of text, not fall over on reading the file.
    dicts[lang] = {};
  }
}

let current = DEFAULT_LANG;

/** Switches the language. Returns the one that actually took effect. */
function setLang(lang) {
  current = LANGS.includes(lang) ? lang : DEFAULT_LANG;
  return current;
}

function getLang() {
  return current;
}

/**
 * A string by key.
 *
 * An unknown key is returned as is: it is visible at once, and a copy of the
 * text is visible in the interface, not an empty place.
 */
function t(key, vars) {
  const dict = dicts[current] || dicts[DEFAULT_LANG] || {};
  let s = dict[key];
  if (s === undefined) s = (dicts[DEFAULT_LANG] || {})[key];
  if (s === undefined) return key;
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, name) =>
    vars[name] === undefined || vars[name] === null ? m : String(vars[name])
  );
}

module.exports = { t, setLang, getLang, LANGS, DEFAULT_LANG };
