'use strict';
/**
 * Микрофон для проверок на машине, где его нет.
 *
 * У раннера CI нет ни одного звукового устройства, и getUserMedia отвечает
 * «Requested device not found»: запись падала раньше, чем проверка успевала
 * что-то проверить. Chromium умеет подставлять поддельное устройство; на
 * настоящей машине с микрофоном (переменной CI нет) проверки остаются на нём.
 */
const { app } = require('electron');

if (process.env.CI) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}
