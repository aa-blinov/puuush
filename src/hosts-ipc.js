'use strict';
/**
 * Хостинги в настройках: список, экраны, замер скорости и проверка своего
 * сервера. Вынесено из main.js: всё это отвечает окну настроек и не трогает
 * ни трей, ни запись.
 */
const { screen } = require('electron');
const upload = require('./upload');
const { HOSTS, request } = upload;
const { t } = require('./i18n');

function registerHostsIpc(handle, { store, broadcast }) {
  // Подписи хостингов переводит окно: список один, а язык в нём может
  // отличаться от языка главного процесса в тот самый момент.
  handle('puuush:hosts', () => HOSTS.map((h) => ({ name: h.name, temp: h.temp, max: h.max })));
  // Список экранов для окна настроек. Идентификатор строкой: IPC не обязан
  // сохранять тип, а сравнение с Electron всё равно идёт по String(id).
  handle('puuush:displays', () => {
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d, i) => ({
      id: String(d.id),
      name: d.label || '',
      width: d.size.width,
      height: d.size.height,
      scaleFactor: d.scaleFactor || 1,
      primary: d.id === primary,
      index: i + 1,
    }));
  });
  // Проверка скорости: меряет загрузку с этой машины и сохраняет порядок.
  // Из разных регионов быстрее оказываются разные хостинги, и угадать это
  // заранее нельзя.
  handle('puuush:test-hosts', async () => {
    const s = store.getSettings();
    broadcast('puuush:progress', { state: 'step', message: t('speed.testing') });
    const results = await upload.speedTest({ own: s.own, s3: s.s3, order: s.hostOrder });
    const fast = results
      .filter((r) => r.ok && r.name !== 'own')
      .sort((a, b) => a.ms - b.ms)
      .map((r) => r.name);
    if (fast.length) {
      try {
        store.setSettings({ hostOrder: fast });
      } catch (e) {
        /* порядок — подсказка, а не обязательство: отказ не ломает проверку */
      }
    }
    // В окне быстрые должны быть сверху: человек выбирает глазами.
    const shown = results.slice().sort((a, b) => {
      if (a.ok !== b.ok) return a.ok ? -1 : 1;
      return a.ms - b.ms;
    });
    return { results: shown, order: fast };
  });
  handle('puuush:verify-server', async (_e, cfg) => {
    // Берём то, что человек видит в полях прямо сейчас. Поля сохраняются по
    // уходу фокуса, поэтому клик по «Проверить» успевал проверить старый адрес.
    const own = (cfg && cfg.base_url !== undefined) ? cfg : (store.getSettings().own || {});
    if (!own.base_url || !own.write_key) {
      throw new Error(t('verify.notFilled'));
    }
    // Те же проверки, что и в настоящей загрузке. Без них кнопка показывала бы
    // зелёный ответ там, где загрузка упала бы с «Invalid character in header
    // content» или с требованием https.
    const why = upload.validateOwn(own);
    if (why) throw new Error(why);
    let res;
    try {
      res = await request(`${own.base_url.replace(/\/+$/, '')}/v1/ping`, {
        headers: { Authorization: 'Bearer ' + own.write_key },
        timeout: 10000,
      });
    } catch (e) {
      // Причины отказа переводим в человеческие: человеку нужно знать, что
      // делать, а не код сетевой ошибки.
      if (e.code === 'ENOTFOUND') throw new Error(t('verify.domainNotFound'));
      if (e.code === 'ECONNREFUSED') throw new Error(t('verify.noResponse'));
      if (e.code === 'CERT_HAS_EXPIRED') throw new Error(t('verify.certExpired'));
      throw new Error(t('verify.unreachable', { error: e.message }));
    }
    if (res.status === 401) throw new Error(t('verify.rejectedKey'));
    if (res.status !== 200) throw new Error(t('verify.status', { status: res.status }));

    // Любой 200 раньше считался успехом, включая HTML-заглушку прокси и
    // чужой ответ с {ok:false}. Требуем ровно наш протокол.
    let info;
    try {
      info = JSON.parse(res.body.toString('utf8'));
    } catch (e) {
      throw new Error(t('verify.notPuuush'));
    }
    if (!info || info.service !== 'puuush-server' || info.ok !== true) {
      throw new Error(t('verify.notPuuush'));
    }
    return info;
  });
}

module.exports = { registerHostsIpc };
