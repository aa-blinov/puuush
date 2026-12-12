/**
 * The language of the interface windows.
 *
 * The same dictionaries as the main process has, but they are read here
 * differently: the window repaints itself when the language changes, so the
 * translator lives in a store and the text is fetched through $t('key').
 *
 *   import { t } from '../shared/i18n.js';
 *   <button>{$t('ui.close')}</button>
 */
import { writable, derived } from 'svelte/store';
import en from '../../src/locales/en.json';
import ru from '../../src/locales/ru.json';

export const LANGS = [
  { value: 'en', label: 'English' },
  { value: 'ru', label: 'Русский' },
];

export const DEFAULT_LANG = 'en';

const dicts = { en, ru };

/** The current language of the window. */
export const lang = writable(DEFAULT_LANG);

export function setLang(next) {
  lang.set(LANGS.some((l) => l.value === next) ? next : DEFAULT_LANG);
}

function translate(dict, key, vars) {
  const s = dict[key];
  if (s === undefined) return key;
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, name) =>
    vars[name] === undefined || vars[name] === null ? m : String(vars[name])
  );
}

/** The translator: $t('ui.close'). */
export const t = derived(lang, ($lang) => {
  const dict = dicts[$lang] || dicts[DEFAULT_LANG];
  return (key, vars) => translate(dict, key, vars);
});
