/**
 * The settings window.
 *
 * The theme follows the system without a script: data-mode="system" on <html>
 * the kit switches itself, through prefers-color-scheme, before the first
 * paint.
 */
import '../shared/app.css';
import { setLang } from '../shared/i18n.js';
import App from './App.svelte';

// The language is set before the paint: the window must not flash in English.
setLang(window.puuush.lang());

const app = new App({ target: document.getElementById('app') });

export default app;
