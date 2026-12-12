<script>
  /**
   * Окно настроек.
   *
   * Три правила, которые это окно обязано соблюдать:
   * 1. Окно не имеет права сказать «готово», когда операция не удалась.
   * 2. Любой отказ IPC обязан вернуть интерфейс в исходное состояние, а не
   *    оставить его в вечном ожидании.
   * 3. Всё, что можно сделать мышью, должно делаться с клавиатуры.
   *
   * Разметка собрана на ките @monos/ui: значения цветов не названы ни разу,
   * всё поведение живёт в состоянии, а разметка только показывает его.
   *
   * Слова приходят из словаря: $t('ui.close'). Язык по умолчанию английский,
   * русский включается здесь же, в первом разделе.
   */
  import {
    Accordion,
    Badge,
    Button,
    Checkbox,
    Container,
    FileUpload,
    FormField,
    List,
    Notice,
    PageHeader,
    PasswordField,
    SegmentedControl,
    SelectField,
    ShortcutsDialog,
    TextField,
  } from '@monos/ui';
  import SectionBlock from './lib/SectionBlock.svelte';
  import { fieldValue } from './lib/dom.js';
  import { keyFromEvent, prettyCombo } from './lib/hotkey.js';
  import { LANGS, lang, setLang, t } from '../shared/i18n.js';
  import { applyThemeMode } from '../shared/theme-mode.js';
  import { segmentedArrows } from '../shared/segmented.js';
  import appInfo from '../../package.json';

  const bridge = window.puuush;
  const isMac = bridge.platform === 'darwin';
  // Автозапуск Electron умеет только на macOS и Windows: на Linux чекбокс
  // обещал бы то, чего не будет.
  const canLaunchAtLogin = isMac || bridge.platform === 'win32';

  /** Настройки целиком: то, что сервер вернул на последний запрос. */
  let settings = {};

  /** Список хостингов и варианты выпадающего списка. */
  let hosts = [];
  let hostOptions = [];

  /** Подключённые экраны для выбора того, что записывать. */
  let displays = [];
  let screenOptions = [];

  /** Почему файл настроек не прочитан. Пусто — значит, всё в порядке. */
  let brokenReason = '';

  /** Строка состояния операции: что делаем и чем кончилось. */
  let status = { kind: '', text: '', url: '' };

  /** Ответ на проверку своего сервера. */
  let serverState = { kind: '', text: '' };

  /** Проверка скорости облачных хостингов. */
  let speedTesting = false;
  let speedResults = [];

  /** Локальная ссылка на последний файл: работает, пока открыто приложение. */
  let localUrl = '';

  /** Идёт ли запись экрана прямо сейчас. */
  let recording = false;
  let recordingBusy = false;

  /** Поля формы. Тексты двух комбинаций: сама комбинация или подсказка про запись. */
  let hotkeyTexts = { hotkey: '', imageHotkey: '', recordHotkey: '', pauseHotkey: '' };
  /** Поле, которое ждёт новую комбинацию, либо null. */
  let listening = null;
  /** Поле, чья последняя комбинация не прошла проверку модификатора. */
  let hotkeyInvalidField = '';
  /** Адрес своего сервера не парсится как URL (в отличие от «не отвечает»). */
  let ownUrlMalformed = false;
  let s3EndpointInvalid = false;
  let theme = 'system';
  let shortcutsOpen = false;
  let recordingDetailsOpen = [];
  let s3SectionOpen = [];
  let host = 'auto';
  let ownUrl = '';
  let ownKey = '';
  /** Поля S3/MinIO. Пустой публичный адрес значит «endpoint вместе с бакетом». */
  let s3Endpoint = '';
  let s3Bucket = '';
  let s3Region = '';
  let s3Access = '';
  let s3Secret = '';
  let s3PublicBase = '';
  let saveDir = '';
  let openAfterUpload = false;
  let keepLocalCopy = true;
  let editor = true;
  let launchAtLogin = false;
  let recordMicrophone = true;
  let recordSystemAudio = true;
  let recordScreen = 'cursor';
  let videoMode = 'link';
  let photoMode = 'link';
  let recordArea = 'screen';
  let recordFormat = 'video';
  let recordFps = '30';
  let recordMicGain = '1';
  /** Можно ли записать системный звук на этой системе. */
  const systemAudioPossible = bridge.platform === 'win32';

  /** Служебное. */
  let ownUrlInvalid = false;
  let verifying = false;
  /** Файл, взятый перетаскиванием или диалогом. */
  let picked = [];

  // -------------------------------------------------------------------------
  // Производные значения
  // -------------------------------------------------------------------------

  $: ownVisible = host === 'own' || host === 'auto';
  $: if (typeof document !== 'undefined') document.title = $t('tray.settingsTitle');
  $: document.documentElement.lang = $lang;
  $: ownReady = Boolean(ownUrl.trim() && ownKey.trim());
  // S3 и свой сервер — равноправные приватные цели: обе показываются в авто.
  $: s3Visible = host === 's3' || host === 'auto';
  $: s3Ready = Boolean(s3Endpoint.trim() && s3Bucket.trim() && s3Access.trim() && s3Secret.trim());
  $: nextTarget = describeNextTarget(host, ownReady, s3Ready, hosts, $t);
  $: stateTag = describeStateTag(status.kind, $t);
  $: hostOptions = buildHostOptions(hosts, $t, settings.hostOrder, ownReady, s3Ready);
  $: themeOptions = [
    { value: 'system', label: $t('ui.theme.auto') },
    { value: 'light', label: $t('ui.theme.light') },
    { value: 'dark', label: $t('ui.theme.dark') },
  ];
  $: recordingDetailItems = [{ id: 'details', title: $t('ui.recording.details') }];
  $: s3DetailItems = [{ id: 's3', title: $t('ui.s3.details') }];
  $: if (host === 's3' && !s3SectionOpen.includes('s3')) s3SectionOpen = ['s3'];
  $: screenOptions = buildScreenOptions(displays, $t, recordScreen);
  $: speedListItems = speedResults.map((r) => ({
    id: r.name,
    label: hostLabel(r.name),
    meta: r.ok ? speedText(r.ms) : $t('ui.speed.unreachable'),
    ok: r.ok,
  }));
  // Куда девать готовую запись и с каким усилением писать микрофон.
  $: targetOptions = buildTargetOptions($t);
  $: photoOptions = buildPhotoOptions($t);
  $: areaOptions = buildAreaOptions($t);
  $: formatOptions = buildFormatOptions($t);
  $: fpsOptions = buildFpsOptions($t);
  $: gainOptions = buildGainOptions($t);

  /**
   * Подпись хостинга для человека.
   *
   * Внутри приложения хостинг зовется коротким именем, а человек видит
   * понятное: свой сервер, catbox, uguu.
   */
  function hostLabel(name) {
    // Старая история хранила «свой box» до того, как у своего сервера
    // появилось внутреннее имя. Старые строки не должны выглядеть по-русски
    // в английском окне.
    const id = name === 'свой box' ? 'own' : name;
    const key = `host.${id}`;
    const label = $t(key);
    return label === key ? id : label;
  }

  /** Куда девать готовую запись. */
  function buildTargetOptions(tr) {
    return [
      { value: 'link', label: tr('ui.option.video.link') },
      { value: 'clipboard', label: tr('ui.option.video.clipboard') },
      { value: 'disk', label: tr('ui.option.video.disk') },
    ];
  }

  /** Что делать со снимком. */
  function buildPhotoOptions(tr) {
    return [
      { value: 'link', label: tr('ui.option.photo.link') },
      { value: 'clipboard', label: tr('ui.option.photo.clipboard') },
    ];
  }

  /** Область записи. */
  function buildAreaOptions(tr) {
    return [
      { value: 'screen', label: tr('ui.option.area.screen') },
      { value: 'region', label: tr('ui.option.area.region') },
      { value: 'all', label: tr('ui.option.area.all') },
    ];
  }

  /** Формат: видео со звуком или GIF без звука. */
  function buildFormatOptions(tr) {
    return [
      { value: 'video', label: tr('ui.option.format.video') },
      { value: 'gif', label: tr('ui.option.format.gif') },
    ];
  }

  function buildFpsOptions(tr) {
    return [
      { value: '30', label: tr('ui.option.fps.30') },
      { value: '60', label: tr('ui.option.fps.60') },
    ];
  }

  /** Усиление микрофона: тихий голос на записи лечится здесь. */
  function buildGainOptions(tr) {
    return [
      { value: '1', label: tr('ui.option.gain.100') },
      { value: '1.5', label: tr('ui.option.gain.150') },
      { value: '2', label: tr('ui.option.gain.200') },
    ];
  }

  /** Выбор экрана: курсор, конкретный монитор или все мониторы в одном кадре. */
  function buildScreenOptions(list, tr, current) {
    const options = [
      { value: 'cursor', label: tr('ui.screen.cursor') },
      { value: 'all', label: tr('ui.screen.all') },
    ];
    for (const d of list) {
      const name = d.name || tr('ui.screen.displayN', { n: d.index || '' });
      const shape = `${d.width}×${d.height}`;
      options.push({
        value: String(d.id),
        label: d.primary
          ? tr('ui.screen.primary', { name, shape })
          : tr('ui.screen.display', { name, shape }),
      });
    }
    if (current && current !== 'cursor' && current !== 'all' && !list.some((d) => String(d.id) === current)) {
      options.push({ value: current, label: tr('ui.screen.missing') });
    }
    return options;
  }

  /** Акселератор Electron — в формат кита (`mod+shift+s`) для диалога помощи. */
  function toKitKeys(accel) {
    if (!accel) return '';
    return String(accel)
      .split('+')
      .map((p) => {
        const k = p.trim().toLowerCase();
        if (k === 'commandorcontrol' || k === 'cmdorctrl') return 'mod';
        if (k === 'command' || k === 'cmd' || k === 'meta') return 'meta';
        if (k === 'control' || k === 'ctrl') return 'ctrl';
        if (k === 'alt' || k === 'option') return 'alt';
        if (k === 'shift') return 'shift';
        if (k === 'return') return 'enter';
        if (k === 'escape') return 'esc';
        return k;
      })
      .join('+');
  }

  $: shortcutEntries = [
    { keys: toKitKeys(settings.hotkey), label: $t('ui.field.snapshot'), group: $t('ui.section.hotkey') },
    { keys: toKitKeys(settings.imageHotkey), label: $t('ui.field.image'), group: $t('ui.section.hotkey') },
    { keys: toKitKeys(settings.recordHotkey), label: $t('ui.field.recordHotkey'), group: $t('ui.section.hotkey') },
    ...(settings.pauseHotkey
      ? [{ keys: toKitKeys(settings.pauseHotkey), label: $t('ui.field.pauseHotkey'), group: $t('ui.section.hotkey') }]
      : []),
    { keys: 'mod+w', label: $t('ui.close'), group: $t('ui.section.hotkey') },
  ];

  function buildHostOptions(list, tr, order, ownIsReady, s3IsReady) {
    // В режиме «авто» первым будет тот хостинг, который измерила проверка
    // скорости. Показывать при этом статический список — значит обещать не
    // тот порядок, в котором приложение действительно пойдёт.
    const byName = new Map(list.map((h) => [h.name, h]));
    const names = [];
    for (const name of Array.isArray(order) ? order : []) {
      if (byName.has(name) && !names.includes(name)) names.push(name);
    }
    for (const h of list) if (!names.includes(h.name)) names.push(h.name);
    const notSet = (ready) => (ready ? '' : ` (${tr('ui.hostNotSet')})`);
    return [
      { value: 'auto', label: tr('ui.hostAuto', { hosts: names.join(', ') }) },
      { value: 'own', label: tr('ui.hostOwnOnly') + notSet(ownIsReady) },
      { value: 's3', label: tr('ui.hostS3Only') + notSet(s3IsReady) },
      ...names.map((name) => {
        const h = byName.get(name);
        return {
          value: h.name,
          // Потолок файла виден прямо в списке: у временных хостингов он
          // больше, чем у постоянных, и для записи встречи это важно.
          label: h.max
            ? `${tr(`host.${h.name}`)} — ${Math.round(h.max / 1048576)} ${tr('ui.size.mb')}`
            : tr(`host.${h.name}`),
        };
      }),
    ];
  }

  /**
   * Проверка скорости облачных хостингов.
   *
   * Задержка до одного и того же хостинга из разных регионов разная, и
   * угадать её нельзя. Проверка загружает маленький файл в каждый хостинг,
   * показывает время и сохраняет порядок: в режиме «авто» быстрые
   * пробуются первыми.
   */
  async function testHosts() {
    if (speedTesting) return;
    speedTesting = true;
    speedResults = [];
    setStatus($t('ui.speed.testing'), 'busy');
    try {
      const r = await bridge.testHosts();
      speedResults = (r && r.results) || [];
      const ok = speedResults.filter((x) => x.ok).length;
      setStatus(
        ok
          ? $t('ui.speed.done', { count: ok })
          : $t('ui.speed.none'),
        ok ? 'ok' : 'bad'
      );
    } catch (e) {
      fail(e && e.message ? e.message : $t('ui.speed.failed'));
    } finally {
      speedTesting = false;
    }
  }

  /** Время для человека: миллисекунды, секунды для долгих ответов. */
  function speedText(ms) {
    if (ms == null) return '';
    if (ms < 1000) return `${ms} ${$t('ui.speed.ms')}`;
    return `${(ms / 1000).toFixed(1)} ${$t('ui.speed.sec')}`;
  }

  /**
   * Куда уйдёт следующий снимок.
   *
   * Свою приватность обещать можно только когда сервер реально настроен.
   * В режиме «авто» пустой сервер молча пропускается, и файл уходит на
   * публичный хостинг — раньше здесь стояло «уйдёт на свой сервер», и на
   * чистой установке это была ложь ровно в том месте, где продукт обещает
   * человеку приватность.
   */
  function describeNextTarget(currentHost, ownIsReady, s3IsReady, list, tr) {
    if (currentHost === 'own') {
      return {
        text: ownIsReady ? tr('ui.next.ownReady') : tr('ui.next.ownMissing'),
        warn: false,
      };
    }
    if (currentHost === 's3') {
      return {
        text: s3IsReady ? tr('ui.next.s3Ready') : tr('ui.next.s3Missing'),
        warn: false,
      };
    }
    if (currentHost === 'auto') {
      // Авто пробует приватные цели по очереди, и человек должен видеть,
      // какая из них сегодня первая: иначе обещание адреса не совпадёт
      // с тем, куда файл уйдёт на самом деле.
      if (ownIsReady) return { text: tr('ui.next.autoReady'), warn: false };
      if (s3IsReady) return { text: tr('ui.next.autoS3Ready'), warn: false };
      return { text: tr('ui.next.autoMissing'), warn: true };
    }
    const option = list.find((item) => item.name === currentHost);
    const name = option ? tr(`host.${option.name}`) : tr('ui.status.host');
    return { text: tr('ui.next.public', { host: name }), warn: true };
  }

  /** Слово состояния операции: цвет несёт точка, слово остаётся читаемым. */
  function describeStateTag(kind, tr) {
    if (kind === 'bad') return { label: tr('ui.state.bad'), tone: 'danger' };
    if (kind === 'ok') return { label: tr('ui.state.ok'), tone: 'success' };
    if (kind === 'busy') return { label: tr('ui.state.busy'), tone: 'accent' };
    return { label: tr('ui.state.ready'), tone: 'neutral' };
  }

  // -------------------------------------------------------------------------
  // Статус
  // -------------------------------------------------------------------------

  let statusRevertTimer = null;
  function setStatus(text, kind = '', url = '') {
    status = { kind, text, url };
    if (statusRevertTimer) clearTimeout(statusRevertTimer);
    // Бейдж READY — исходное состояние: итог операции не должен висеть на нём
    // до следующей операции. Текст результата при этом остаётся.
    if (kind === 'ok' || kind === 'bad') {
      statusRevertTimer = setTimeout(() => {
        status = { ...status, kind: '' };
      }, 6000);
    }
  }

  function clearStatus() {
    setStatus('');
  }

  function fail(message) {
    setStatus(message, 'bad');
  }

  // -------------------------------------------------------------------------
  // Сохранение
  // -------------------------------------------------------------------------

  /** Раскладывает настройки по полям формы. */
  function applySettings(next) {
    settings = next;
    hotkeyTexts = {
      hotkey: prettyCombo(next.hotkey, isMac),
      imageHotkey: prettyCombo(next.imageHotkey, isMac),
      recordHotkey: prettyCombo(next.recordHotkey, isMac),
      pauseHotkey: prettyCombo(next.pauseHotkey || '', isMac),
    };
    host = next.host;
    ownUrl = (next.own && next.own.base_url) || '';
    ownKey = (next.own && next.own.write_key) || '';
    s3Endpoint = (next.s3 && next.s3.endpoint) || '';
    s3Bucket = (next.s3 && next.s3.bucket) || '';
    s3Region = (next.s3 && next.s3.region) || '';
    s3Access = (next.s3 && next.s3.access_key) || '';
    s3Secret = (next.s3 && next.s3.secret_key) || '';
    s3PublicBase = (next.s3 && next.s3.public_base) || '';
    openAfterUpload = !!next.openAfterUpload;
    keepLocalCopy = next.keepLocalCopy !== false;
    editor = next.editor !== false;
    launchAtLogin = !!next.launchAtLogin;
    recordMicrophone = next.recordMicrophone !== false;
    recordSystemAudio = next.recordSystemAudio !== false;
    recordScreen = typeof next.recordScreen === 'string' && next.recordScreen
      ? next.recordScreen
      : (next.recordAllScreens === true ? 'all' : 'cursor');
    videoMode = next.videoMode === 'clipboard' || next.videoMode === 'disk' ? next.videoMode : 'link';
    photoMode = next.photoMode === 'clipboard' ? 'clipboard' : 'link';
    recordArea = next.recordArea === 'region' || next.recordArea === 'all' ? next.recordArea : 'screen';
    recordFormat = next.recordFormat === 'gif' ? 'gif' : 'video';
    recordFps = Number(next.recordFps) === 60 ? '60' : '30';
    recordMicGain = String(Number(next.recordMicGain) === 2 ? 2 : Number(next.recordMicGain) === 1.5 ? 1.5 : 1);
    saveDir = next.saveDir || '';
    // Язык меняем вместе с настройками: окно перерисовывается само, а
    // главный процесс узнаёт о новом языке из сохранения.
    if (next.lang) setLang(next.lang);
    theme = next.theme || 'system';
    applyThemeMode(theme);
  }

  /**
   * Сохраняет правку.
   *
   * При отказе поля возвращаются к тому, что действительно лежит на диске:
   * показывать несохранённое значение нельзя, после перезапуска всё откатится.
   */
  async function save(patch) {
    try {
      settings = await bridge.saveSettings(patch);
      return true;
    } catch (e) {
      fail(e && e.message ? e.message : $t('ui.saveFailed'));
      try {
        applySettings(await bridge.getSettings());
      } catch (ignored) {
        /* файл настроек недоступен целиком, баннер об этом уже показан */
      }
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Язык
  // -------------------------------------------------------------------------

  /**
   * Переключение языка.
   *
   * Язык сохраняется тем же запросом, что и остальные настройки: отдельный
   * канал означал бы, что язык может разойтись с остальным файлом.
   */
  async function onLangChange(event) {
    const next = event && event.detail ? event.detail.value : $lang;
    setLang(next);
    if (!(await save({ lang: next }))) {
      // Сохранение не вышло: язык возвращается к тому, что на диске.
      applySettings(settings);
      return;
    }
    // Список хостингов приходит с подписями главного процесса, а значит
    // тоже должен быть перечитан на новом языке.
    await initHosts();
  }

  /** Оформление: выбор применяется сразу, а сохранение откатывает при отказе. */
  async function onThemeChange(event) {
    const next = event && event.detail ? event.detail.value : theme;
    theme = next;
    applyThemeMode(next);
    if (!(await save({ theme: next }))) {
      applySettings(settings);
    }
  }

  // -------------------------------------------------------------------------
  // Хоткей
  // -------------------------------------------------------------------------

  function startListening(field) {
    listening = field;
    hotkeyInvalidField = '';
    hotkeyTexts = { ...hotkeyTexts, [field]: $t('ui.hotkey.listening') };
  }

  function stopListening() {
    if (!listening) return;
    const field = listening;
    listening = null;
    hotkeyTexts = { ...hotkeyTexts, [field]: prettyCombo(settings[field], isMac) };
  }

  async function onWindowKeydown(event) {
    if (listening) {
      // Tab должен уводить с поля. Раньше preventDefault срабатывал на любую
      // клавишу, и из режима прослушивания нельзя было выйти с клавиатуры.
      if (event.key === 'Tab') return stopListening();
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') return stopListening();
      if (event.key === 'Backspace' || event.key === 'Delete') {
        const f = listening;
        stopListening();
        // У необязательной паузы Backspace ещё и очищает значение.
        if (f === 'pauseHotkey') {
          await save({ pauseHotkey: '' });
          hotkeyTexts = { ...hotkeyTexts, pauseHotkey: '' };
        }
        return;
      }
      const combo = keyFromEvent(event);
      // Обязателен хотя бы один модификатор. Без него globalShortcut забирает
      // клавишу у всех приложений сразу: Enter перестаёт работать везде,
      // включая это окно, из которого его только что выбрали.
      // Shift один не считается: Shift+A отнял бы заглавную A у всех программ.
      if (!combo || !combo.split('+').slice(0, -1).some((p) => p !== 'Shift')) {
        // Отказ должен быть виден: молчащее поле выглядело как «не слушает».
        hotkeyInvalidField = listening;
        return;
      }
      const field = listening;
      stopListening();
      const ok = await save({ [field]: combo });
      // Флаг применения называется по полю: hotkeyApplied, imageHotkeyApplied.
      const taken = ok && settings && settings[`${field}Applied`] === false;
      if (taken) {
        // Главный процесс откатил поле на прежнюю комбинацию и занял её заново:
        // в поле остаётся она, а не та, что занята.
        fail($t('ui.hotkeyTaken', { hotkey: prettyCombo(combo, isMac) }));
      }
      if (!ok || taken) {
        // save() при отказе перечитал настоящие настройки, но оптимистично
        // присвоенное значение комбинации затирало их обратно: поле показывало
        // комбинацию, которой на самом деле нет.
        hotkeyTexts = { ...hotkeyTexts, [field]: prettyCombo(settings[field], isMac) };
        return;
      }
      hotkeyTexts = { ...hotkeyTexts, [field]: prettyCombo(combo, isMac) };
      return;
    }
    // Escape занят записью хоткея и закрывать не должен; вне записи он
    // закрывает окно, если фокус не в поле ввода.
    if (event.key === 'Escape') {
      const t = event.target;
      const inField = t instanceof Element && t.closest('input, select, textarea');
      if (!inField) bridge.closeSelf();
    }
    if (event.key === 'w' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      bridge.closeSelf();
    }
  }

  async function testHotkey() {
    try {
      const applied = await bridge.reapplyHotkey();
      const fields = ['hotkey', 'imageHotkey', 'recordHotkey', 'pauseHotkey'].filter((f) => settings[f]);
      const shown = fields.map((f) => prettyCombo(settings[f], isMac));
      const taken = fields.filter((f) => !applied[f]).map((f) => prettyCombo(settings[f], isMac));
      setStatus(
        taken.length
          ? $t('ui.hotkeyTaken', { hotkey: taken.join(', ') })
          : $t('ui.hotkeyOk', { hotkey: shown.join(', ') }),
        taken.length ? 'bad' : 'ok'
      );
    } catch (e) {
      fail(e && e.message ? e.message : $t('ui.hotkeyCheckFailed'));
    }
  }

  // -------------------------------------------------------------------------
  // Хостинг
  // -------------------------------------------------------------------------

  async function onHostChange(event) {
    await save({ host: fieldValue(event, host) });
  }

  async function onOwnUrlChange(event) {
    serverState = { kind: '', text: '' };
    const value = fieldValue(event, ownUrl.trim());
    ownUrlInvalid = false;
    ownUrlMalformed = false;
    if (value) {
      try { new URL(value); } catch { ownUrlMalformed = true; }
    }
    await save({ own: { base_url: value } });
  }

  async function onOwnKeyChange(event) {
    serverState = { kind: '', text: '' };
    const value = fieldValue(event, ownKey.trim());
    await save({ own: { write_key: value } });
  }

  /**
   * Поля S3 пишутся по одному обработчику: ид поля из разметки превращается
   * в имя настройки по табличке, и имя не может разойтись со схемой — store
   * не примет ключа, которого в схеме нет.
   */
  async function onS3Change(event) {
    const source = event && event.detail && event.detail.target ? event.detail : event;
    const id = source && source.target ? source.target.id : '';
    const byId = {
      s3Endpoint: 'endpoint',
      s3Bucket: 'bucket',
      s3Region: 'region',
      s3Access: 'access_key',
      s3Secret: 'secret_key',
      s3PublicBase: 'public_base',
    };
    const name = byId[id];
    if (!name) return;
    if (id === 's3Endpoint') {
      const v = fieldValue(event, '');
      s3EndpointInvalid = false;
      if (v) {
        try { new URL(v); } catch { s3EndpointInvalid = true; }
      }
    }
    await save({ s3: { [name]: fieldValue(event, '') } });
  }

  /**
   * Склонение числительного: 1 файл, 2 файла, 5 файлов.
   *
   * Правило разное: в русском после 1 идёт один, после 2-4 — два, после
   * остальных — много; в английском после 1 один, после остальных много.
   */
  function plural(n) {
    const one = $t('ui.files.one');
    const few = $t('ui.files.few');
    const many = $t('ui.files.many');
    if ($lang === 'ru') {
      const m10 = n % 10;
      const m100 = n % 100;
      if (m10 === 1 && m100 !== 11) return one;
      if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
      return many;
    }
    return n === 1 ? one : many;
  }

  /** Размер для человека: килобайты до мегабайта, потом мегабайты. */
  function humanSize(bytes) {
    if (bytes < 1048576) {
      return `${Math.max(1, Math.round(bytes / 1024))} ${$t('ui.size.kb')}`;
    }
    return `${Math.round(bytes / 1048576)} ${$t('ui.size.mb')}`;
  }

  async function checkServer() {
    ownUrlInvalid = false;
    serverState = { kind: '', text: $t('ui.server.checking') };
    verifying = true;
    const own = { base_url: ownUrl.trim(), write_key: ownKey.trim() };
    try {
      // Сохраняем раньше проверки: поля пишутся по уходу фокуса, и без этого
      // проверка ушла бы на старый адрес. Отказ сохранения проверку отменяет,
      // иначе рядом встанут зелёная и красная строки о разных вещах.
      if (!(await save({ own }))) {
        serverState = { kind: 'bad', text: $t('ui.server.saveFailed') };
        return;
      }
      try {
        const r = await bridge.verifyServer(own);
        const files = r && r.files != null ? r.files : null;
        const size = r && r.bytes != null ? humanSize(r.bytes) : null;
        serverState = {
          kind: 'ok',
          text:
            files == null
              ? $t('ui.server.ok')
              : $t('ui.server.okFiles', {
                  count: files,
                  word: plural(files),
                  size,
                }),
        };
        brokenReason = '';
      } catch (e) {
        // Поле адреса помечается, когда проверка провалилась: красный контур видно
        // без чтения строки.
        ownUrlInvalid = true;
        // Electron добавляет к ошибке IPC служебный префикс: пользователю он не нужен.
        const raw = e && e.message ? e.message : String(e);
        const detail = raw.replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
        serverState = { kind: 'bad', text: $t('ui.server.bad', { detail }) };
      }
    } finally {
      // Пока проверка идёт, кнопка заблокирована: повторный клик слал бы второй запрос.
      verifying = false;
    }
  }

  // -------------------------------------------------------------------------
  // Поведение
  // -------------------------------------------------------------------------

  async function onOpenAfterUploadChange() {
    await save({ openAfterUpload });
  }

  async function onEditorChange() {
    await save({ editor });
  }

  async function onKeepLocalCopyChange() {
    await save({ keepLocalCopy });
  }

  async function onLaunchAtLoginChange() {
    await save({ launchAtLogin });
  }

  async function onRecordMicrophoneChange() {
    await save({ recordMicrophone });
  }

  async function onRecordSystemAudioChange() {
    await save({ recordSystemAudio });
  }

  async function onVideoModeChange() {
    await save({ videoMode });
  }

  async function onPhotoModeChange() {
    await save({ photoMode });
  }

  async function onRecordAreaChange() {
    await save({ recordArea });
  }

  async function onRecordFormatChange() {
    await save({ recordFormat });
  }

  async function onRecordFpsChange() {
    await save({ recordFps: Number(recordFps) || 30 });
  }

  async function onRecordMicGainChange() {
    // В настройках лежит число, а поле выбора работает со строками.
    await save({ recordMicGain: Number(recordMicGain) || 1 });
  }

  async function onRecordScreenChange() {
    // Старый boolean пишем рядом: если человек откроет эту же папку в
    // предыдущей версии, она поймёт хотя бы режим «все экраны».
    await save({ recordScreen, recordAllScreens: recordScreen === 'all' });
  }

  /**
   * Запись экрана из окна настроек.
   *
   * Та же команда, что и по хоткею: запись идёт, а файл уходит на сервер
   * после остановки. Кнопка показывает, что происходит, потому что запись
   * идёт минуту и молчать в это время неправильно.
   */
  async function toggleRecording() {
    if (recordingBusy) return;
    recordingBusy = true;
    try {
      if (recording) {
        await bridge.stopRecording();
      } else {
        // Обещание живёт до конца загрузки файла, поэтому ждём здесь.
        const r = await bridge.startRecording();
        if (r && r.cancelled) setStatus($t('ui.status.recordCancelled'), 'bad');
      }
    } catch (e) {
      fail($t('rec.failed', { error: e && e.message ? e.message : e }));
    } finally {
      recordingBusy = false;
    }
  }

  async function onSaveDirChange(event) {
    const value = fieldValue(event, saveDir.trim());
    await save({ saveDir: value });
  }

  async function pickDir() {
    try {
      const dir = await bridge.chooseDir();
      if (!dir) return;
      saveDir = dir;
      await save({ saveDir: dir });
    } catch (e) {
      fail(e && e.message ? e.message : $t('ui.chooseFailed'));
    }
  }

  /** Папка настроек — та же папка данных приложения, где лежит settings.json. */
  async function openShotsDir() {
    try {
      await bridge.openShotsDir();
    } catch (e) {
      fail(e && e.message ? e.message : $t('ui.chooseFailed'));
    }
  }

  /** Перечитать файл настроек с диска: баннер битого файла должен сниматься. */
  async function retrySettings() {
    try {
      const broken = await bridge.brokenSettings();
      brokenReason = broken || '';
      applySettings(await bridge.getSettings());
      if (!broken) clearStatus();
    } catch (e) {
      fail(e && e.message ? e.message : $t('ui.readFailed'));
    }
  }

  // -------------------------------------------------------------------------
  // Загрузка: три равноправных пути
  // -------------------------------------------------------------------------

  async function runUpload(label, run) {
    clearStatus();
    setStatus(label, 'busy');
    try {
      const r = await run();
      if (!r || !r.url) {
        fail($t('ui.status.noUrl', { label }));
        return null;
      }
      // Тот же разбор, что и в onProgress: ручные пути не должны быть мягче
      // хоткей-пути. Раньше privacyDowngraded здесь просто игнорировался.
      const downgraded = r.privacyDowngraded;
      const head = downgraded
        ? $t('ui.status.downgraded', { host: hostLabel(r.host) })
        : (r.copied === false ? $t('ui.status.clipboardBusy') : hostLabel(r.host));
      localUrl = r.localUrl || '';
      setStatus(
        `${head}${r.temp ? $t('ui.status.temp') : ''}` +
          (r.copied === false ? $t('ui.status.copyNote') : $t('ui.status.copiedNote')),
        r.copied === false || downgraded ? 'bad' : 'ok',
        r.url
      );
      return r;
    } catch (e) {
      // Раньше здесь исключение пролетало мимо, и метка навсегда зависала
      // на «загружаю…»: второй клик не помогал, состояние не восстанавливалось.
      fail($t('ui.status.failed', { label, error: e && e.message ? e.message : e }));
      return null;
    }
  }

  async function uploadClipboard() {
    await runUpload($t('ui.status.uploadingClipboard'), () => bridge.uploadClipboardImage());
  }

  /** Файл выбран перетаскиванием или диалогом: сразу уходит в загрузку. */
  async function onFilesPicked(event) {
    const list = (event && event.detail) || [];
    // Список в поле вкладки нужен только чтобы показать, что файл взяли;
    // после загрузки он снова пуст.
    picked = [];
    // Все файлы по очереди: раньше брался только первый, остальные терялись.
    // Битый путь одного файла больше не бросает остальные.
    let failed = 0;
    let noPath = false;
    for (const file of list) {
      const path = bridge.pathForFile(file);
      if (!path) {
        failed++;
        noPath = true;
        continue;
      }
      const r = await runUpload($t('ui.status.uploadingFile'), () => bridge.uploadFile(path));
      if (!r) failed++;
    }
    if (failed && list.length > 1) fail($t('ui.status.someFailed', { count: failed }));
    else if (noPath) fail($t('ui.status.noPath'));
  }

  // -------------------------------------------------------------------------
  // Статусы из главного процесса
  // -------------------------------------------------------------------------

  bridge.onProgress((p) => {
    if (!p) return;
    if (p.state === 'step') {
      // Главный процесс шлёт сюда человеческие причины («сервер отверг ключ»,
      // «ссылка не вывозит файл»). Раньше они уходили в никуда.
      if (p.message) setStatus(p.message, 'busy');
    } else if (p.state === 'recording') {
      recording = true;
      setStatus($t('ui.status.recording'), 'busy');
    } else if (p.state === 'idle') {
      recording = false;
    } else if (p.state === 'capturing') setStatus($t('ui.status.progressCapturing'), 'busy');
    else if (p.state === 'captured') setStatus($t('ui.status.progressCaptured'), 'busy');
    else if (p.state === 'copied') setStatus($t('note.imageInClipboard'), 'ok');
    else if (p.state === 'error') fail(p.message);
    else if (p.state === 'done' && p.host === 'disk') {
      recording = false;
      setStatus($t('ui.status.recordOnDisk') + (p.file ? ': ' + p.file : ''), 'ok');
    } else if (p.state === 'done') {
      // Главный процесс уже знает, копировалась ли ссылка и не уехала ли она
      // на публичный хостинг. Раньше эти поля игнорировались, и окно врало.
      const head = p.privacyDowngraded
        ? $t('ui.status.downgraded', { host: hostLabel(p.host) })
        : (p.copied === false ? $t('ui.status.clipboardBusy') : hostLabel(p.host));
      localUrl = p.localUrl || '';
      setStatus(
        `${head}${p.temp ? $t('ui.status.temp') : ''}` +
          (p.copied === false ? $t('ui.status.copyNote') : $t('ui.status.copiedNote')),
        p.copied === false || p.privacyDowngraded ? 'bad' : 'ok',
        p.url
      );
    }
  });

  // -------------------------------------------------------------------------
  // Старт
  // -------------------------------------------------------------------------

  async function initHosts() {
    hosts = await bridge.hosts();
  }

  async function initDisplays() {
    displays = await bridge.displays();
  }

  (async function init() {
    try {
      const broken = await bridge.brokenSettings();
      if (broken) brokenReason = broken;
    } catch (e) {
      /* канал мог не ответить, покажем это отдельно */
    }

    try {
      applySettings(await bridge.getSettings());
    } catch (e) {
      // Раньше исключение уходило в консоль, и форма выглядела готовой с
      // пустыми полями. Теперь это видно.
      brokenReason = $t('ui.brokenReason', { error: e && e.message ? e.message : e });
      fail($t('ui.readFailed'));
      return;
    }

    try {
      await initHosts();
    } catch (e) {
      fail($t('ui.hostsFailed', { error: e && e.message ? e.message : e }));
      return;
    }

    try {
      await initDisplays();
    } catch (e) {
      fail($t('ui.displaysFailed', { error: e && e.message ? e.message : e }));
    }

  })();
</script>

<!-- Файл, брошенный мимо зоны загрузки, иначе открылся бы в самом окне. -->
<svelte:window on:keydown={onWindowKeydown} on:dragover|preventDefault on:drop|preventDefault />

<div class="flex h-screen min-h-0 flex-col overflow-hidden bg-bg">
  <div class="window-drag" aria-hidden="true"></div>
  <div class="min-h-0 flex-1 overflow-y-auto">
  <Container size="sm" class="page page-pad">
  <PageHeader
    class="[&>div:last-child]:ms-auto [&>div:last-child]:justify-end"
    title={$t('ui.settingsTitle')}
    description={$t('ui.description')}
  >
    <svelte:fragment slot="actions">
      <Button variant="quiet" on:click={() => (shortcutsOpen = true)}>
        {$t('ui.shortcuts.open')}
      </Button>
      <span class="app-version" aria-label={$t('ui.version', { version: appInfo.version })}>
        <Badge tone="neutral">v{appInfo.version}</Badge>
      </span>
      <Button variant="primary" on:click={() => bridge.openGallery()}>
        {$t('ui.gallery.open')}
      </Button>
    </svelte:fragment>
  </PageHeader>

  {#if status.text || status.url}
    <div class="sticky top-10 z-20 mt-roomy">
      <Notice
        tone={status.kind === 'bad' ? 'danger' : status.kind === 'ok' ? 'success' : 'info'}
      >
        {#if status.url}
          <p class="break-url text-ink">{status.url}</p>
        {/if}
        {#if status.text}
          <p class={status.url ? 'mt-1' : ''}>{status.text}</p>
        {/if}
        {#if localUrl}
          <p class="mt-1 break-url">
            {$t('ui.local.label')}: {localUrl}
          </p>
        {/if}
      </Notice>
    </div>
  {/if}

  {#if brokenReason}
    <Notice class="mt-comfortable" tone="danger" title={$t('ui.brokenTitle')}>
      <p>{brokenReason}</p>
      <p class="mt-1">{$t('ui.brokenBody')}</p>
      <div class="mt-2 flex flex-wrap gap-3">
        <Button variant="secondary" size="sm" on:click={openShotsDir}>{$t('ui.broken.openFolder')}</Button>
        <Button variant="quiet" size="sm" on:click={retrySettings}>{$t('ui.broken.retry')}</Button>
      </div>
    </Notice>
  {/if}

  <main class="mt-roomy">
    <SectionBlock title={$t('ui.section.language')} first>
      <FormField hint={$t('ui.hint.language')}>
        <!-- svelte-ignore a11y-no-static-element-interactions -->
        <div on:keydown={segmentedArrows}>
          <SegmentedControl
            label={$t('ui.section.language')}
            options={LANGS}
            value={$lang}
            on:change={onLangChange}
          />
        </div>
      </FormField>
      <!-- svelte-ignore a11y-no-static-element-interactions -->
      <div on:keydown={segmentedArrows}>
        <SegmentedControl
          label={$t('ui.field.theme')}
          options={themeOptions}
          bind:value={theme}
          on:change={onThemeChange}
        />
      </div>
    </SectionBlock>

    <SectionBlock title={$t('ui.section.hotkey')}>
      <TextField
        id="hotkey"
        label={$t('ui.field.snapshot')}
        value={hotkeyTexts.hotkey}
        readonly
        hint={$t('ui.hint.hotkeyShort')}
        error={hotkeyInvalidField === 'hotkey' ? $t('ui.hint.hotkeyShort') : ''}
        spellcheck="false"
        class="text-center tabular-nums"
        on:focus={() => startListening('hotkey')}
        on:blur={stopListening}
      />
      <TextField
        id="imageHotkey"
        label={$t('ui.field.image')}
        value={hotkeyTexts.imageHotkey}
        readonly
        hint={$t('ui.hint.hotkeyShort')}
        error={hotkeyInvalidField === 'imageHotkey' ? $t('ui.hint.hotkeyShort') : ''}
        spellcheck="false"
        class="text-center tabular-nums"
        on:focus={() => startListening('imageHotkey')}
        on:blur={stopListening}
      />
      <SelectField
        id="photoMode"
        label={$t('ui.field.photoMode')}
        bind:value={photoMode}
        options={photoOptions}
        on:change={onPhotoModeChange}
      />
      <div class="space-y-base">
        <div class="settings-action flex justify-end">
          <Button variant="secondary" on:click={testHotkey}>
            {$t('ui.button.check')}
          </Button>
        </div>
        <p class="text-xs leading-relaxed text-ink-soft">{$t('ui.hint.hotkey')}</p>
      </div>
    </SectionBlock>

    <SectionBlock title={$t('ui.section.recording')}>
      <TextField
        id="recordHotkey"
        label={$t('ui.field.recordHotkey')}
        value={hotkeyTexts.recordHotkey}
        readonly
        hint={$t('ui.hint.hotkeyShort')}
        error={hotkeyInvalidField === 'recordHotkey' ? $t('ui.hint.hotkeyShort') : ''}
        spellcheck="false"
        class="text-center tabular-nums"
        on:focus={() => startListening('recordHotkey')}
        on:blur={stopListening}
      />
      <TextField
        id="pauseHotkey"
        label={$t('ui.field.pauseHotkey')}
        value={hotkeyTexts.pauseHotkey}
        readonly
        spellcheck="false"
        hint={$t('ui.hint.pauseHotkey')}
        error={hotkeyInvalidField === 'pauseHotkey' ? $t('ui.hint.hotkeyShort') : ''}
        class="text-center tabular-nums"
        on:focus={() => startListening('pauseHotkey')}
        on:blur={stopListening}
      />

      <div class="settings-action flex justify-end">
        <Button variant="secondary" loading={recordingBusy} on:click={toggleRecording}>
          {recording ? $t('ui.button.stopRecord') : $t('ui.button.startRecord')}
        </Button>
      </div>

      <SelectField
        id="recordFormat"
        label={$t('ui.field.recordFormat')}
        bind:value={recordFormat}
        options={formatOptions}
        hint={$t(recordFormat === 'gif' ? 'ui.hint.format.gif' : 'ui.hint.format.video')}
        on:change={onRecordFormatChange}
      />

      <div class="space-y-base">
        <div>
          <Checkbox
            id="recordMicrophone"
            bind:checked={recordMicrophone}
            disabled={recordFormat === 'gif'}
            on:change={onRecordMicrophoneChange}
          >
            {$t('ui.check.recordMicrophone')}
          </Checkbox>
        </div>
        {#if systemAudioPossible}
          <FormField hint={$t('ui.hint.recordSystemAudio')}>
            <Checkbox
              id="recordSystemAudio"
              bind:checked={recordSystemAudio}
              disabled={recordFormat === 'gif'}
              on:change={onRecordSystemAudioChange}
            >
              {$t('ui.check.recordSystemAudio')}
            </Checkbox>
          </FormField>
        {/if}
      </div>

      <SelectField
        id="videoMode"
        label={$t('ui.field.videoMode')}
        bind:value={videoMode}
        options={targetOptions}
        hint={$t(`ui.hint.videoMode.${videoMode}`)}
        on:change={onVideoModeChange}
      />

      <SelectField
        id="recordArea"
        label={$t('ui.field.recordArea')}
        bind:value={recordArea}
        options={areaOptions}
        hint={$t('ui.hint.recordArea')}
        on:change={onRecordAreaChange}
      />
      <Accordion items={recordingDetailItems} bind:open={recordingDetailsOpen}>
        <svelte:fragment slot="default" let:item>
          {#if item.id === 'details'}
            <div class="space-y-comfortable">
              <SelectField
                id="recordFps"
                label={$t('ui.field.recordFps')}
                bind:value={recordFps}
                options={fpsOptions}
                hint={$t('ui.hint.recordFps')}
                on:change={onRecordFpsChange}
              />
              <SelectField
                id="recordMicGain"
                label={$t('ui.field.recordMicGain')}
                bind:value={recordMicGain}
                options={gainOptions}
                hint={$t('ui.hint.recordMicGain')}
                disabled={recordFormat === 'gif' || !recordMicrophone}
                on:change={onRecordMicGainChange}
              />
              <SelectField
                id="recordScreen"
                label={$t('ui.field.recordScreen')}
                bind:value={recordScreen}
                options={screenOptions}
                hint={$t('ui.hint.recordScreen')}
                disabled={recordArea !== 'screen'}
                on:change={onRecordScreenChange}
              />
            </div>
          {/if}
        </svelte:fragment>
      </Accordion>
      <p class="text-xs leading-relaxed text-ink-soft">{$t('ui.hint.recording')}</p>
    </SectionBlock>

    <SectionBlock title={$t('ui.section.hosting')}>
      <div class="space-y-field">
        <SelectField
          id="host"
          label={$t('ui.field.hosting')}
          bind:value={host}
          options={hostOptions}
          on:change={onHostChange}
        />
        {#if nextTarget.warn}
          <Notice tone="warning">{nextTarget.text}</Notice>
        {:else}
          <p class="text-xs leading-relaxed text-ink-soft" aria-live="polite">{nextTarget.text}</p>
        {/if}
      </div>

      {#if host === 'auto'}
      <div class="settings-action flex justify-end">
        <Button variant="secondary" loading={speedTesting} on:click={testHosts}>
          {$t('ui.speed.button')}
        </Button>
      </div>
      <p class="text-xs leading-relaxed text-ink-soft">{$t('ui.speed.hint')}</p>

      {#if speedResults.length}
        <List items={speedListItems} compact>
          <svelte:fragment slot="meta" let:item>
            <Badge tone={item.ok ? 'success' : 'danger'}>
              {$t(item.ok ? 'ui.speed.reachable' : 'ui.speed.unreachable')}
            </Badge>
          </svelte:fragment>
        </List>
      {/if}
      {/if}

      <div id="ownBox" class="space-y-comfortable" style:display={ownVisible ? 'block' : 'none'}>
          <TextField
          id="ownUrl"
          label={$t('ui.field.ownServer')}
          placeholder={$t('ui.field.ownUrlPlaceholder')}
          bind:value={ownUrl}
          error={ownUrlMalformed
            ? $t('ui.field.urlInvalid')
            : ownUrlInvalid
              ? $t('ui.field.ownInvalid')
              : ''}
          on:change={onOwnUrlChange}
        />

        <PasswordField
          id="ownKey"
          label={$t('ui.field.writeKey')}
          autocomplete="off"
          spellcheck="false"
          placeholder={$t('ui.field.writeKeyPlaceholder')}
          hint={$t(host === 'own' ? 'ui.hint.keyOwn' : 'ui.hint.key', { method: 'POST /v1/uploads' })}
          bind:value={ownKey}
          showLabel={$t('ui.button.show')}
          on:change={onOwnKeyChange}
        />

        <div class="settings-action flex justify-end">
          <Button
            variant="secondary"
            loading={verifying}
            on:click={checkServer}
          >
            {$t('ui.button.checkServer')}
          </Button>
        </div>

        {#if serverState.text}
          <Notice
            tone={serverState.kind === 'bad' ? 'danger' : serverState.kind === 'ok' ? 'success' : 'info'}
          >
            {serverState.text}
          </Notice>
        {/if}
      </div>

      <Accordion items={s3DetailItems} bind:open={s3SectionOpen}>
        <svelte:fragment slot="default" let:item>
          {#if item.id === 's3'}
      <div id="s3Box" class="space-y-comfortable" style:display={s3Visible ? 'block' : 'none'}>
        <TextField
          id="s3Endpoint"
          label={$t('ui.field.s3Endpoint')}
          placeholder={$t('ui.field.s3EndpointPlaceholder')}
          bind:value={s3Endpoint}
          spellcheck="false"
          error={s3EndpointInvalid ? $t('ui.field.urlInvalid') : ''}
          on:change={onS3Change}
        />

        <TextField
          id="s3Bucket"
          label={$t('ui.field.s3Bucket')}
          bind:value={s3Bucket}
          spellcheck="false"
          on:change={onS3Change}
        />

        <TextField
          id="s3Region"
          label={$t('ui.field.s3Region')}
          placeholder={$t('ui.field.s3RegionPlaceholder')}
          bind:value={s3Region}
          spellcheck="false"
          on:change={onS3Change}
        />

        <TextField
          id="s3Access"
          label={$t('ui.field.s3AccessKey')}
          autocomplete="off"
          spellcheck="false"
          bind:value={s3Access}
          on:change={onS3Change}
        />

        <PasswordField
          id="s3Secret"
          label={$t('ui.field.s3SecretKey')}
          autocomplete="off"
          spellcheck="false"
          bind:value={s3Secret}
          showLabel={$t('ui.button.show')}
          on:change={onS3Change}
        />

        <TextField
          id="s3PublicBase"
          label={$t('ui.field.s3PublicBase')}
          placeholder={$t('ui.field.s3PublicBasePlaceholder')}
          bind:value={s3PublicBase}
          spellcheck="false"
          hint={$t('ui.hint.s3')}
          on:change={onS3Change}
        />
      </div>
          {/if}
        </svelte:fragment>
      </Accordion>
    </SectionBlock>

    <SectionBlock title={$t('ui.section.behaviour')}>
      <div class="space-y-base">
        <div>
          <Checkbox id="openAfterUpload" bind:checked={openAfterUpload} on:change={onOpenAfterUploadChange}>
            {$t('ui.check.openInBrowser')}
          </Checkbox>
        </div>
        <FormField hint={$t('ui.hint.editor')}>
          <Checkbox id="editor" bind:checked={editor} on:change={onEditorChange}>
            {$t('ui.check.editor')}
          </Checkbox>
        </FormField>
        <FormField hint={$t('ui.hint.keepLocalCopy')}>
          <Checkbox id="keepLocalCopy" bind:checked={keepLocalCopy} on:change={onKeepLocalCopyChange}>
            {$t('ui.check.keepLocalCopy')}
          </Checkbox>
        </FormField>
        {#if canLaunchAtLogin}
          <div class="space-y-field">
            <div>
              <Checkbox id="launchAtLogin" bind:checked={launchAtLogin} on:change={onLaunchAtLoginChange}>
                {$t('ui.check.launchAtLogin')}
              </Checkbox>
            </div>
            <p class="text-xs leading-relaxed text-ink-soft">{$t('ui.hint.launchAtLogin')}</p>
          </div>
        {/if}
      </div>

      <TextField
        id="saveDir"
        label={$t('ui.field.saveDir')}
        placeholder={$t('ui.field.saveDirPlaceholder')}
        bind:value={saveDir}
        hint={$t('ui.hint.behaviour')}
        on:change={onSaveDirChange}
      />
      <div class="settings-action flex justify-end">
        <Button variant="secondary" on:click={pickDir}>
          {$t('ui.button.choose')}
        </Button>
      </div>
    </SectionBlock>

    <SectionBlock title={$t('ui.section.upload')}>
      <svelte:fragment slot="actions">
        <Badge tone={stateTag.tone} dot>{stateTag.label}</Badge>
      </svelte:fragment>
      <FileUpload
        label={$t('ui.upload.label')}
        chooseLabel={$t('ui.upload.chooseLabel')}
        bind:files={picked}
        on:change={onFilesPicked}
      />
      <div class="settings-action flex justify-end">
        <Button variant="secondary" on:click={uploadClipboard}>
          {$t('ui.button.fromClipboard')}
        </Button>
      </div>


    </SectionBlock>

  </main>

  <ShortcutsDialog
    bind:open={shortcutsOpen}
    shortcuts={shortcutEntries}
    title={$t('ui.shortcuts.title')}
    searchLabel={$t('ui.shortcuts.search')}
    emptyLabel={$t('ui.shortcuts.empty')}
    closeLabel={$t('ui.close')}
  />
  </Container>
  </div>
</div>
