import preset from '@monos/ui/tailwind-preset';

/**
 * Tailwind on top of the preset of the kit.
 *
 * The directory of the kit must be in content: its components are written
 * with Tailwind utilities, and without scanning their sources the build has
 * neither bg-surface nor text-ink-soft.
 */
export default {
  presets: [preset],
  content: [
    './renderer/**/*.{svelte,js,html}',
    './node_modules/@monos/ui/src/**/*.{svelte,js}',
  ],
};
