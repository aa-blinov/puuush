'use strict';
/**
 * The hosts in the settings: the list, the screens, the speed measurement
 * and the check of our own server. Taken out of main.js: all of this answers
 * the settings window and touches neither the tray nor the recording.
 */
const { screen } = require('electron');
const upload = require('./upload');
const { HOSTS, request } = upload;
const { t } = require('./i18n');

function registerHostsIpc(handle, { store, broadcast }) {
  // The host names are translated by the window: the list is one, but the
  // language in it may differ from the language of the main process at that
  // very moment.
  handle('puuush:hosts', () => HOSTS.map((h) => ({ name: h.name, temp: h.temp, max: h.max })));
  // The list of screens for the settings window. The identifier as a string:
  // IPC is not obliged to keep the type, and the comparison with Electron
  // goes by String(id) anyway.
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
  // The speed check: it measures an upload from this machine and saves the
  // order. From different regions different hosts turn out faster, and this
  // cannot be guessed in advance.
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
        /* the order is a hint, not an obligation: a failure does not break the check */
      }
    }
    // The fast ones must be on top in the window: the person chooses with
    // their eyes.
    const shown = results.slice().sort((a, b) => {
      if (a.ok !== b.ok) return a.ok ? -1 : 1;
      return a.ms - b.ms;
    });
    return { results: shown, order: fast };
  });
  handle('puuush:verify-server', async (_e, cfg) => {
    // We take what the person sees in the fields right now. The fields are
    // saved on focus loss, so a click on "Check" used to check the old
    // address.
    const own = (cfg && cfg.base_url !== undefined) ? cfg : (store.getSettings().own || {});
    if (!own.base_url || !own.write_key) {
      throw new Error(t('verify.notFilled'));
    }
    // The same checks as in a real upload. Without them the button would
    // show a green answer where the upload would fall over with "Invalid
    // character in header content" or with the demand for https.
    const why = upload.validateOwn(own);
    if (why) throw new Error(why);
    let res;
    try {
      res = await request(`${own.base_url.replace(/\/+$/, '')}/v1/ping`, {
        headers: { Authorization: 'Bearer ' + own.write_key },
        timeout: 10000,
      });
    } catch (e) {
      // The reasons for the refusal are translated into human terms: the
      // person needs to know what to do, not a network error code.
      if (e.code === 'ENOTFOUND') throw new Error(t('verify.domainNotFound'));
      if (e.code === 'ECONNREFUSED') throw new Error(t('verify.noResponse'));
      if (e.code === 'CERT_HAS_EXPIRED') throw new Error(t('verify.certExpired'));
      throw new Error(t('verify.unreachable', { error: e.message }));
    }
    if (res.status === 401) throw new Error(t('verify.rejectedKey'));
    if (res.status !== 200) throw new Error(t('verify.status', { status: res.status }));

    // Any 200 used to count as a success, including an HTML stub of a proxy
    // and a foreign answer with {ok:false}. We demand exactly our protocol.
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
