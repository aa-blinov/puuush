/**
 * Окно настроек.
 *
 * Тема следует за системой без скрипта: data-mode="system" на <html> кит
 * переключает сам, через prefers-color-scheme, ещё до первой отрисовки.
 */
import '../shared/app.css';
import { setLang } from '../shared/i18n.js';
import App from './App.svelte';

// Язык ставится до отрисовки: окно не должно мигнуть по-английски.
setLang(window.puuush.lang());

const app = new App({ target: document.getElementById('app') });

export default app;
