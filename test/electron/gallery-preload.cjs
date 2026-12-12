'use strict';
/**
 * The gallery bridge for the check: the data is here, not in the main process,
 * so the window is checked on its own. The delay in getGallery is needed so
 * the test has time to see the loading skeletons.
 */
const { contextBridge } = require('electron');

const TINY_JPEG =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==';

const now = Date.now();
const items = [
  {
    id: 'img1',
    kind: 'image',
    name: 'shot-one.png',
    url: 'https://x.example/a.png',
    file: 'C:\\shots\\shot-one.png',
    exists: true,
    at: now,
    host: 'own',
    thumbnail: TINY_JPEG,
    mediaUrl: '',
  },
  {
    id: 'vid1',
    kind: 'video',
    name: 'record-2026-12-11T06-13-33-830Z.webm',
    url: '',
    file: 'C:\\shots\\clip.webm',
    exists: true,
    at: now,
    host: 'disk',
    thumbnail: null,
    mediaUrl: 'http://127.0.0.1:9/clip.webm',
  },
  {
    id: 'miss1',
    kind: 'image',
    name: 'gone.png',
    url: 'https://x.example/g.png',
    file: 'C:\\shots\\gone.png',
    exists: false,
    at: now,
    host: 'own',
    thumbnail: null,
    mediaUrl: '',
  },
];

const actions = [];
contextBridge.exposeInMainWorld('puuush', {
  platform: 'win32',
  lang: () => 'en',
  onProgress: () => {},
  getGallery: () => new Promise((resolve) => setTimeout(() => resolve(items), 700)),
  galleryAction: (id, action) => {
    actions.push(id + ':' + action);
    return Promise.resolve({ ok: true });
  },
  __actions: () => actions.slice(),
});
