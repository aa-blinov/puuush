import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = dirname(fileURLToPath(import.meta.url));

/**
 * The build of all the interface windows: the settings, the region picker and
 * the recording.
 *
 * The sources live in renderer/, the built files in src/renderer/ next to the
 * main process: electron-builder takes the whole src directory, and exactly
 * what is built here goes into the application.
 *
 * base: './' is required: the windows are opened through loadFile, that is,
 * over file://, and absolute paths to the build would not resolve.
 */
export default defineConfig({
  // The root of the build is the directory of the interface sources. Thanks
  // to this renderer/settings.html is built into src/renderer/settings.html,
  // and not into src/renderer/renderer/settings.html.
  root: resolve(root, 'renderer'),
  base: './',
  plugins: [svelte()],
  build: {
    outDir: resolve(root, 'src/renderer'),
    emptyOutDir: true,
    assetsDir: 'assets',
    target: 'chrome120',
    // No file is inlined into the CSS as a data:. The fonts stay files, and
    // the security policy of the window can forbid data: altogether.
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        settings: resolve(root, 'renderer/settings.html'),
        gallery: resolve(root, 'renderer/gallery.html'),
        overlay: resolve(root, 'renderer/overlay.html'),
        editor: resolve(root, 'renderer/editor.html'),
        recorder: resolve(root, 'renderer/recorder/recorder.html'),
        // The frame on the recorded screen and the panel with the timer: two
        // small windows, without which the recording would run unseen.
        recFrame: resolve(root, 'renderer/rec-frame.html'),
        recPanel: resolve(root, 'renderer/rec-panel.html'),
      },
    },
  },
});
