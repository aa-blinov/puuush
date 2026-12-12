'use strict';
/**
 * The clipboard: text, the picture out of it and the picture into it.
 *
 * In Electron 44 the clipboard is asynchronous. writeText and readText return
 * a promise, and without await it cannot be read: the old check compared a
 * promise with a link, always disagreed, and declared every link not to have
 * got into the clipboard. There are neither clipboard.readImage nor
 * clipboard.writeImage: a picture is read by its MIME type, and written
 * through ClipboardItem.
 */

const { clipboard, ClipboardItem, nativeImage } = require('electron');

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/bmp'];

/**
 * Puts the text and reads it back. Returns false if the clipboard took
 * something else. The read is needed on X11 without a clipboard manager:
 * writeText goes through there without an error, and the content of the
 * selection dies right away.
 */
async function writeText(text) {
  await clipboard.writeText(text);
  return (await clipboard.readText()) === text;
}

/** The picture from the clipboard, or null if there is none. */
async function readImage() {
  const items = await clipboard.read();
  for (const type of IMAGE_TYPES) {
    const item = items.find((i) => i.types.includes(type));
    if (!item) continue;
    try {
      const blob = await item.getType(type);
      const img = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
      if (!img.isEmpty()) return img;
    } catch (e) {
      // the format is not supported by the system, we try the next one
    }
  }
  return null;
}

/** Puts a PNG into the clipboard as a picture. Returns false if the clipboard did not take it. */
async function writeImage(png) {
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  return clipboard.has('image/png');
}

module.exports = { writeText, readImage, writeImage };
