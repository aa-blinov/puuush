/**
 * Галерея поверх мока моста (gallery-preload.cjs): скелетоны загрузки, сетка
 * и список пропавших файлов, предпросмотр картинке и видео — Modal и
 * VideoPlayer кита, закрытие по Esc, статус Notice после действия.
 *
 * Запуск: npm run test:electron
 */
const path = require('path');
const { app, BrowserWindow } = require('electron');

app.on('window-all-closed', () => {});
process.on('unhandledRejection', (e) => {
  console.error('  ПРОВАЛ необработанная ошибка: ' + (e && e.message ? e.message : e));
  process.exit(1);
});
setTimeout(() => { console.error('  ПРОВАЛ: проверка не уложилась в минуту'); process.exit(1); }, 60000).unref?.();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (ok, name, note = '') => { if (!ok) bad++; console.log(`  ${ok ? 'ОК   ' : 'ПРОВАЛ'} ${name} ${note}`); };

app.whenReady().then(async () => {
  const errors = [];
  const win = new BrowserWindow({
    width: 1000,
    height: 800,
    show: true,
    backgroundColor: '#282828',
    webPreferences: {
      preload: path.join(__dirname, 'gallery-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.on('console-message', (_event, level, message) => {
    // level 3 — error. Отказ загрузки фейкового clip.webm ошибкой проверки не считаем.
    if (level >= 3 && !/clip\.webm/.test(message)) errors.push(message);
  });
  const run = (js) => win.webContents.executeJavaScript(js);
  const waitFor = async (js, label) => {
    for (let i = 0; i < 60; i++) {
      if (await run(js)) return true;
      await sleep(150);
    }
    check(false, label);
    return false;
  };

  await win.loadFile(path.join(__dirname, '..', '..', 'src', 'renderer', 'gallery.html'));

  // Пока мост отвечает (700 мс в моке), видны скелетоны, а не пустая сетка.
  check(await waitFor(
    `document.querySelectorAll('.animate-pulse').length >= 3`,
    'скелетоны загрузки показаны',
  ), 'скелетоны загрузки показаны');

  await waitFor(`document.querySelectorAll('article').length === 2`, 'карточки загрузились');
  check(await run(`document.querySelectorAll('article').length`) === 2, 'две карточки в сетке');
  check(await run(`document.body.textContent.includes('gone.png')`), 'пропавший файл строкой под сеткой');
  // Ленивый плеер монтируется от пересечения; в перекрытом тестовом окне
  // наблюдатель молчит — наводим явно, как это сделал бы человек.
  await run(`(function () {
    var el = document.querySelector('[data-testid="video-thumb"]');
    if (el) el.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
  })()`);
  check(await waitFor(`!!document.querySelector('article [role="region"]')`, 'миниатюра видео — плеер кита'),
    'миниатюра видео — плеер кита');

  // Регрессия F2: обработчик карточки не перехватывает Enter у кнопок внутри
  // неё (иначе нативная активация кнопки умирает и превью открывается вместо
  // копирования). Проверяем контракт обработчика (defaultPrevented) и цепочку
  // клика: доверенный ввод в перекрытом тестовом окне Chromium не доводит до
  // активации, хотя в видимом окне у пользователя это работает.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('article button'))
      .find((x) => x.textContent.trim() === 'Copy link');
    if (b) b.focus();
  })()`);
  await sleep(300);
  check(await run(`(function () {
    var b = Array.from(document.querySelectorAll('article button'))
      .find((x) => x.textContent.trim() === 'Copy link');
    var ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    b.dispatchEvent(ev);
    return !ev.defaultPrevented;
  })()`), 'Enter на Copy link не перехвачен карточкой');
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('article button'))
      .find((x) => x.textContent.trim() === 'Copy link');
    if (b) b.click();
  })()`);
  await sleep(400);
  check(await run(`window.puuush.__actions().includes('img1:copy-link')`),
    'клик Copy link копирует');
  check(!(await run(`!!document.querySelector('[aria-modal="true"]')`)), 'превью после Enter на кнопке не открылось');

  // Предпросмотр картинки: Modal кита с именем файла и самой картинкой.
  await run(`(function () {
    var b = document.querySelector('button[aria-label="Preview shot-one.png"]');
    if (b) b.click();
  })()`);
  await waitFor(`!!document.querySelector('[aria-modal="true"]')`, 'Modal картинки открылся');
  check(await run(`document.querySelector('[aria-modal="true"] h2')?.textContent`) === 'shot-one.png',
    'заголовок Modal — имя файла');
  check(await run(`document.querySelector('[aria-modal="true"] img')?.naturalWidth`) === 1,
    'картинка в Modal доехала до экрана');

  // F5: из превью главное действие доступно сразу, без закрытия и поиска карточки.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('[aria-modal="true"] button'))
      .find((x) => x.textContent.trim() === 'Copy link');
    if (b) b.click();
  })()`);
  await waitFor(`document.body.textContent.includes('Link copied: shot-one.png')`, 'копирование из превью');

  // Закрытие кнопкой в подвале Modal.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('[aria-modal="true"] button'))
      .find((x) => x.textContent.trim() === 'Close');
    if (b) b.click();
  })()`);
  // Закрытие проверяем по состоянию: deactivate() Modal возвращает фокус
  // триггеру. Уход узла из DOM не проверяем — выходная анимация кита на
  // перекрытом окне не завершается (rAF на паузе), узел остаётся висеть.
  check(await waitFor(`document.activeElement?.textContent.trim() === 'Copy link'`, 'Modal закрылся по кнопке'),
    'Modal закрылся по кнопке');

  // Предпросмотр видео: Enter на карточке открывает Modal с VideoPlayer кита.
  // Сам файл недостижим (порт 9), поэтому проверяется плеер, а не кадр.
  await run(`(function () {
    var cards = document.querySelectorAll('article');
    var card = cards[1];
    if (card) card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  await waitFor(`!!document.querySelector('[aria-modal="true"]')`, 'Modal видео открылся');
  check(await run(`!!document.querySelector('[aria-modal="true"] [role="region"]')`),
    'видео играет плеером кита');

  // Esc закрывает Modal и возвращает мир карточкам.
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  check(await waitFor(`document.activeElement?.textContent.trim() === 'Copy link'`, 'Modal закрылся по Esc'),
    'Modal закрылся по Esc');

  // Длинное имя записи не переносится: text-wrap в стилях окна не должен
  // сбрасывать nowrap у truncate.
  check(await run(`(function () {
    var p = document.querySelectorAll('article p[title]')[1];
    return !!p && getComputedStyle(p).whiteSpace === 'nowrap' && p.scrollWidth <= p.clientWidth + 1;
  })()`), 'длинное имя обрезается, а не переносится');

  // «Ещё» — Menu кита: открывается, пункт выполняет действие, меню закрывается.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('article button'))
      .find((x) => x.textContent.trim() === 'More');
    if (b) b.click();
  })()`);
  await waitFor(`!!document.querySelector('[role="menu"]')`, 'Menu «Ещё» открылся');
  check(await run(`!!document.querySelector('[role="menuitem"]')`), 'пункты Menu на месте');
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((x) => x.textContent.trim() === 'Open file');
    if (b) b.click();
  })()`);
  await waitFor(`document.body.textContent.includes('Done')`, 'действие из Menu');
  check(await waitFor(
    `(function () {
      var b = Array.from(document.querySelectorAll('article button'))
        .find((x) => x.textContent.trim() === 'More');
      return !!b && b.getAttribute('aria-expanded') === 'false';
    })()`, 'Menu закрылся после выбора'), 'Menu закрылся после выбора');

  // Статус после действия — Notice кита со словами из словаря.
  await run(`(function () {
    var b = Array.from(document.querySelectorAll('article button'))
      .find((x) => x.textContent.trim() === 'Copy link');
    if (b) b.click();
  })()`);
  await waitFor(`document.body.textContent.includes('Link copied')`, 'статус после действия');
  check(await run(`!!document.querySelector('[role="status"]')`), 'статус показан Notice');

  check(errors.length === 0, 'в консоли нет ошибок', errors.join(' | ').slice(0, 200));
  console.log(bad ? `  провалено: ${bad}` : '  всё хорошо');
  app.exit(bad ? 1 : 0);
});
