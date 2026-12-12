'use strict';
/**
 * The command line mode: puuush --cli file.png
 * Prints the link and exits. Convenient for scripts and for remote machines.
 */

const path = require('node:path');
const store = require('./store');
const { t, setLang } = require('./i18n');
const { publish } = require('./upload');

// ---------------------------------------------------------------------------
function runCli(argv) {
  const files = argv.filter((a) => !a.startsWith('--'));
  if (!files.length) {
    process.stderr.write(t('cli.usage'));
    process.exit(2);
  }
  const s = store.getSettings();
  // The CLI language is the same as the one of the window: the person chose
  // it in the settings.
  setLang(s.lang);
  (async () => {
    let code = 0;
    // The CLI went past the guard: when the settings were broken it sent
    // the file to a public host, while the window refused in the same
    // situation.
    if (store.brokenReason()) {
      process.stderr.write(t('cli.broken'));
      process.exit(2);
    }
    for (const f of files) {
      try {
        const r = await publish(path.resolve(f), {
          host: s.host,
          own: s.own,
          s3: s.s3,
          order: s.hostOrder,
          onStep: (m) => process.stderr.write(`  ${m}\n`),
        });
        process.stdout.write(r.url + '\n');
      } catch (e) {
        process.stderr.write(`puuush: ${e.message}\n`);
        code = 1;
      }
    }
    process.exit(code);
  })();
  return true;
}

module.exports = { runCli };
