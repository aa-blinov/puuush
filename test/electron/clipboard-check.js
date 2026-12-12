/**
 * A check of the clipboard on a real Electron: the text goes out and is read
 * back, the picture goes out and is read back as a picture.
 *
 * It exists because Electron 44 moved the clipboard to promises, and the old
 * code compared a promise with a link. No check caught that: only the windows
 * touch the clipboard, and they did not check the result.
 *
 * Run: npm run test:electron
 */
const path = require('path');
const { app } = require('electron');

const clip = require(path.join(__dirname, '..', '..', 'src', 'clipboard.js'));

// A 1x1 picture, PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

/** A check that hangs is worse than a check that fails. */
setTimeout(() => {
  console.error('  FAIL: the check did not fit into a minute');
  app.exit(1);
}, 60000).unref?.();

app.whenReady().then(async () => {
  const results = [];
  const step = async (name, fn) => {
    try {
      const detail = await fn();
      results.push({ name, ok: true, detail: detail ?? '' });
    } catch (e) {
      results.push({ name, ok: false, detail: e.message });
    }
  };

  await step('the text is accepted and read back', async () => {
    if (!(await clip.writeText('puuush-clipboard-check'))) throw new Error('the clipboard returned another text');
  });

  await step('the picture is accepted by the clipboard', async () => {
    if (!(await clip.writeImage(PNG))) throw new Error('the clipboard did not accept the picture');
  });

  await step('the picture is read back', async () => {
    const img = await clip.readImage();
    if (!img || img.isEmpty()) throw new Error('there is no picture in the clipboard');
    const { width, height } = img.getSize();
    if (width !== 1 || height !== 1) throw new Error(`size ${width}x${height}, we expected 1x1`);
  });

  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed++;
    console.log(`  ${r.ok ? 'OK   ' : 'FAIL'} ${r.name}${r.detail ? ': ' + r.detail : ''}`);
  }
  console.log(failed ? `failed: ${failed}` : 'all checks passed');
  app.exit(failed ? 1 : 0);
});
