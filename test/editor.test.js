'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

// editor.js тянет electron только ради окна; для разбора PNG он не нужен.
const real = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === 'electron') return {};
  return real.call(this, req, parent, isMain);
};
const { decodePng } = require('../src/editor.js');
Module._load = real;

const PNG_1x1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('редактор принимает только настоящий PNG', () => {
  assert.ok(decodePng('data:image/png;base64,' + PNG_1x1));
  assert.equal(decodePng('data:image/png;base64,' + Buffer.from('not a png at all').toString('base64')), null);
  assert.equal(decodePng('data:image/jpeg;base64,' + PNG_1x1), null);
  assert.equal(decodePng(null), null);
  assert.equal(decodePng('data:image/png;base64,'), null);
});

test('движок: фигуры, попадания, обрезка', async () => {
  const e = await import('../renderer/editor/engine.js');
  const u = 1;
  assert.deepEqual(e.rectOf({ x1: 10, y1: 40, x2: 0, y2: 0 }), { x: 0, y: 0, w: 10, h: 40 });

  // Shift: линия липнет к 45°, рамка становится квадратом.
  const [lx, ly] = e.constrain('line', 0, 0, 100, 10);
  assert.ok(Math.abs(ly) < 1e-6 && lx > 99);
  const [sx, sy] = e.constrain('rect', 0, 0, 80, 30);
  assert.equal(sx, 80);
  assert.equal(sy, 80);

  // Обрезка зажимается в снимок, мелочь отбрасывается.
  assert.deepEqual(e.normalizeCrop(-20, -20, 50, 60, 100, 100), { x: 0, y: 0, w: 50, h: 60 });
  assert.equal(e.normalizeCrop(10, 10, 12, 12, 100, 100), null);

  // Верхняя фигура выигрывает, линия ловится по расстоянию, а не по габаритам.
  const shapes = [
    { type: 'rect', color: '#fff', w: 3, x1: 0, y1: 0, x2: 100, y2: 100 },
    { type: 'line', color: '#fff', w: 3, x1: 0, y1: 0, x2: 100, y2: 0 },
  ];
  assert.equal(e.pick(shapes, 50, 2, u), 1);
  assert.equal(e.pick(shapes, 50, 60, u), 0);
  assert.equal(e.pick(shapes, 500, 500, u), -1);
  assert.equal(e.hit(shapes[1], 50, 40, u), false);

  // Сдвиг не трогает исходную фигуру.
  const m = e.moved(shapes[0], 5, 6);
  assert.equal(m.x1, 5);
  assert.equal(shapes[0].x1, 0);

  assert.equal(e.nextStep([{ type: 'step', n: 1 }, { type: 'step', n: 4 }, { type: 'rect' }]), 5);
});
