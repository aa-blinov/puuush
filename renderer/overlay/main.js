/**
 * The region picker window.
 *
 * The dimming is made as a "hole" through the box-shadow of the frame and
 * not by a separate overlay: that way the picked area stays without fog
 * and without an extra layer of repainting.
 */
import './overlay.css';
import App from './App.svelte';

const app = new App({ target: document.getElementById('app') });

export default app;
