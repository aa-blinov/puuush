'use strict';
/**
 * The gallery: the list of files and the actions on them.
 *
 * Taken out of main.js together with its own table of ids. The gallery
 * window gets only ids, and the path to the file is restored here: an
 * arbitrary path on the disk never comes from the window.
 */
const path = require('node:path');
const fs = require('node:fs');
const { shell, dialog, nativeImage, BrowserWindow } = require('electron');
const { t } = require('./i18n');

function registerGalleryIpc(handle, { store, clip, getLocalServer, localLink, deliverToClipboard, copyFileToClipboard }) {
  // The ids handed to the gallery resolve only to files from its folder or
  // from the history.
  const galleryEntries = new Map();
  const galleryId = (entry) => `${entry.at || 0}|${entry.url || ''}|${entry.file || ''}`;

  handle('puuush:get-gallery', () => {
    galleryEntries.clear();
    const history = store.getHistory().filter((entry) => entry && typeof entry === 'object');
    const byFile = new Map();
    for (const entry of history) {
      if (typeof entry.file !== 'string' || !entry.file) continue;
      const key = path.resolve(entry.file);
      if (!byFile.has(key)) byFile.set(key, entry);
    }

    const localFiles = [];
    try {
      for (const name of fs.readdirSync(store.shotsDir())) {
        const file = path.join(store.shotsDir(), name);
        const ext = path.extname(name).toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.webm', '.mp4', '.mov', '.mkv', '.m4v', '.avi'].includes(ext)) continue;
        try {
          const stat = fs.statSync(file);
          if (stat.isFile()) localFiles.push({ file, at: stat.mtimeMs });
        } catch (e) {
          /* the file may have gone while the gallery was refreshing */
        }
      }
    } catch (e) {
      /* the link history is still available, even if the shots folder is not */
    }
    localFiles.sort((a, b) => b.at - a.at);

    const entries = [];
    const seenFiles = new Set();
    // Thumbnails in the payload — only for the freshest ones: further down
    // the files are given by the local server as files themselves, not as
    // base64 in every IPC.
    let thumbBudget = 50;
    const addEntry = (entry, file, fallbackAt = 0) => {
      const resolved = file ? path.resolve(file) : '';
      const ext = path.extname(file || '').toLowerCase();
      const image = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'].includes(ext);
      const video = ['.webm', '.mp4', '.mov', '.mkv', '.m4v', '.avi'].includes(ext);
      const exists = !!resolved && fs.existsSync(resolved);
      const id = entry ? galleryId(entry) : `local:${Math.round(fallbackAt)}:${resolved}`;
      let thumbnail = '';
      if (exists && image && ext !== '.gif' && thumbBudget > 0) {
        try {
          const preview = nativeImage.createFromPath(resolved);
          if (!preview.isEmpty()) {
            // The proportion is kept: flattening it to 3:2 distorted every
            // screenshot and lied about the shape of the file. The long side
            // is limited.
            const sz = preview.getSize();
            const wide = sz.width >= sz.height;
            const fitted = preview.resize(
              wide ? { width: 480, quality: 'good' } : { height: 480, quality: 'good' }
            );
            thumbnail = fitted.toJPEG(78).toString('base64');
            thumbBudget -= 1;
          }
        } catch (e) {
          /* the picture stays reachable through the file or the link */
        }
      }
      galleryEntries.set(id, { entry, file: resolved, inHistory: !!entry });
      entries.push({
        id,
        at: entry && entry.at ? entry.at : fallbackAt,
        name: resolved ? path.basename(resolved) : (entry.source || entry.url || ''),
        kind: image ? (ext === '.gif' ? 'gif' : 'image') : video ? 'video' : 'file',
        url: entry && typeof entry.url === 'string' ? entry.url : '',
        file: resolved,
        exists,
        thumbnail,
        mediaUrl: '',
        host: entry && typeof entry.host === 'string' ? entry.host : '',
        temp: !!(entry && entry.temp),
        expiresAt: entry && entry.expiresAt ? entry.expiresAt : null,
      });
      if (resolved) seenFiles.add(resolved);
    };

    for (const local of localFiles) {
      const resolved = path.resolve(local.file);
      addEntry(byFile.get(resolved) || null, resolved, local.at);
    }
    for (const entry of history) {
      const file = typeof entry.file === 'string' ? path.resolve(entry.file) : '';
      if (file && seenFiles.has(file)) continue;
      addEntry(entry, file, entry.at || 0);
    }

    entries.sort((a, b) => b.at - a.at);
    // All the records are given: the search and the grid see the whole
    // history. Videos, gifs and pictures without a thumbnail (older than the
    // first fifty) go as files through the local server — the gallery shows
    // and opens them from the same URL.
    const localServer = getLocalServer();
    if (localServer) {
      for (const item of entries) {
        if (!item.exists) continue;
        if (item.kind !== 'video' && item.kind !== 'gif' && item.thumbnail) continue;
        const media = localServer.add(item.file);
        if (media) item.mediaUrl = media.url;
      }
    }
    return { items: entries, total: entries.length };
  });
  handle('puuush:gallery-action', async (event, id, action) => {
    const indexed = galleryEntries.get(String(id));
    if (!indexed) return { ok: false, reason: 'missing' };
    const entry = indexed.entry || {};
    const file = indexed.file && fs.existsSync(indexed.file) ? indexed.file : '';
    if (action === 'copy-link' && /^https?:\/\//.test(String(entry.url || ''))) {
      const copied = await deliverToClipboard(entry.url);
      return copied ? { ok: true } : { ok: false, reason: 'clipboard' };
    }
    if (action === 'open-link' && /^https?:\/\//.test(String(entry.url || ''))) {
      await shell.openExternal(entry.url);
      return { ok: true };
    }
    if (action === 'open-file' && file) {
      const reason = await shell.openPath(file);
      if (reason) throw new Error(reason);
      return { ok: true };
    }
    if (action === 'show-file' && file) {
      shell.showItemInFolder(file);
      return { ok: true };
    }
    if (action === 'copy-file' && file) {
      const ext = path.extname(file).toLowerCase();
      if (['.png', '.jpg', '.jpeg', '.webp', '.bmp'].includes(ext)) {
        const image = nativeImage.createFromPath(file);
        if (!image.isEmpty()) {
          if (await clip.writeImage(image.toPNG())) return { ok: true };
        }
      }
      if (await copyFileToClipboard(file)) return { ok: true };
      const copied = await deliverToClipboard(file);
      return copied ? { ok: true } : { ok: false, reason: 'clipboard' };
    }
    if (action === 'save-copy' && file) {
      const parent = BrowserWindow.fromWebContents(event.sender);
      const result = await dialog.showSaveDialog(parent, { defaultPath: path.basename(file) });
      if (result.canceled || !result.filePath) return { ok: false, cancelled: true };
      if (path.resolve(result.filePath) === path.resolve(file)) return { ok: false, reason: 'same-folder' };
      await fs.promises.copyFile(file, result.filePath);
      return { ok: true, path: result.filePath };
    }
    if (action === 'move-file' && file) {
      const parent = BrowserWindow.fromWebContents(event.sender);
      const choice = await dialog.showOpenDialog(parent, {
        properties: ['openDirectory', 'createDirectory'],
        title: t('ui.gallery.moveTitle'),
      });
      if (choice.canceled || !choice.filePaths[0]) return { ok: false, cancelled: true };
      const destinationDir = choice.filePaths[0];
      if (path.resolve(destinationDir) === path.dirname(path.resolve(file))) {
        return { ok: false, reason: 'same-folder' };
      }
      const base = path.basename(file);
      const ext = path.extname(base);
      const stem = base.slice(0, base.length - ext.length);
      let destination = path.join(destinationDir, base);
      for (let suffix = 2; fs.existsSync(destination); suffix += 1) {
        destination = path.join(destinationDir, `${stem} (${suffix})${ext}`);
      }
      await fs.promises.copyFile(file, destination);
      if (indexed.inHistory) {
        const local = entry.localUrl ? localLink(destination) : null;
        try {
          if (!store.updateHistoryEntry(id, {
            file: destination,
            localUrl: local ? local.url : null,
          })) throw new Error(t('ui.gallery.unavailable'));
        } catch (e) {
          try { await fs.promises.unlink(destination); } catch (ignored) { /* keeping both copies is safer */ }
          throw e;
        }
      }
      try {
        await fs.promises.unlink(file);
        return { ok: true, path: destination };
      } catch (e) {
        return { ok: true, path: destination, sourceRemains: true };
      }
    }
    return { ok: false, reason: 'unavailable' };
  });
}

module.exports = { registerGalleryIpc };
