/**
 * The theme mode of the window: system follows the OS through
 * prefers-color-scheme in the kit's CSS, light/dark pin the person's choice
 * over the system one.
 */
export function applyThemeMode(theme) {
  document.documentElement.dataset.mode = !theme || theme === 'system' ? 'system' : theme;
}
