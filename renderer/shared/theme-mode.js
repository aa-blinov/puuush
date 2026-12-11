/**
 * Режим темы окна: system следует за ОС через prefers-color-scheme в CSS кита,
 * light/dark фиксируют выбор человека поверх системного.
 */
export function applyThemeMode(theme) {
  document.documentElement.dataset.mode = !theme || theme === 'system' ? 'system' : theme;
}
