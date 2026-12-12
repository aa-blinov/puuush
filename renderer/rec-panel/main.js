/**
 * The recording panel: the time, the pause and the stop.
 *
 * The theme styles come before the paint, as in the other windows: the
 * window is transparent, and its look is given by the kit's tokens and not
 * by named colours.
 */
import '../rec-panel.css';
import App from './App.svelte';

const app = new App({ target: document.getElementById('app') });

export default app;
