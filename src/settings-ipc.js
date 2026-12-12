'use strict';
/**
 * Сохранение настроек из окна: запись, язык, тема, хоткеи, автозапуск.
 *
 * Вынесено из main.js вместе со всеми побочными эффектами сохранения, потому
 * что порядок важен: сначала файл, потом хоткеи, и только то, что занять не
 * вышло, откатывается на диске. Всё, что трогает Electron, приходит
 * аргументами, поэтому функцию можно гонять в тесте без окна.
 */
function saveSettings(patch, { store, getLang, setLang, applyTheme, applyHotkeys, applyLogin }) {
  // Две комбинации на одну клавишу не займутся обе. Отказ второй выглядел бы
  // как «занято другим приложением», хотя занято собой: отсекаем на входе.
  // Три комбинации на одну клавишу не займутся. Проверка живёт в store,
  // потому что настройки пишутся ещё и из командной строки, и правило
  // должно быть одно.
  const keys = ['hotkey', 'imageHotkey', 'recordHotkey', 'pauseHotkey'];
  const before = store.getSettings();
  let next = store.setSettings(patch || {});
  // Язык поменяли: главный процесс переводит вслух, трей и меню должны
  // заговорить на нём же сразу, а не после перезапуска.
  if (next.lang !== getLang()) setLang(next.lang);
  if (patch && patch.theme !== undefined) applyTheme();
  // Файл снова читается и пишется, значит поломки больше нет: баннер в
  // окне и строка об ошибке в трее не должны жить вечно после первого же
  // сохранения. Функция была объявлена и нигде не вызывалась.
  store.clearBroken();
  // Если комбинацию держат другие, на диске лежит новая, а работает старая.
  // Окну обязательно нужно знать, что сохранённое значение не применено.
  let applied = applyHotkeys();
  // applyHotkeys снимает ВСЕ комбинации перед занятием, поэтому отказ новой
  // оставлял без хоткея и прежнюю рабочую. Откатываем на диске только то, что
  // занять не вышло, и занимаем прежнюю заново.
  const back = {};
  for (const k of keys) {
    if (!applied[k] && patch && patch[k] !== undefined && patch[k] !== before[k]) back[k] = before[k];
  }
  if (Object.keys(back).length) {
    next = store.setSettings(back);
    const again = applyHotkeys();
    applied = {};
    for (const k of keys) {
      // Откат означает, что новую комбинацию занять не вышло. Человеку
      // надо сказать об этом, а не «всё хорошо»: в поле стоит прежняя
      // комбинация, и без сообщения он подумает, что задал новую.
      applied[k] = back[k] === undefined ? !!again[k] : false;
    }
  }
  applyLogin(next);
  return {
    ...next,
    hotkeyApplied: applied.hotkey,
    imageHotkeyApplied: applied.imageHotkey,
    recordHotkeyApplied: applied.recordHotkey,
    pauseHotkeyApplied: applied.pauseHotkey,
  };
}

module.exports = { saveSettings };
