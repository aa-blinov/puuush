/**
 * The engine of the screenshot editor: shapes, their drawing, cursor hits, output.
 *
 * Everything is computed in the pixels of the screenshot itself, not of the
 * screen: a Retina shot stays a Retina shot, and the arrow neither fattens
 * nor thins with the zoom of the window. The module knows nothing about
 * Svelte and DOM events, so it can be run in a test.
 */

export const TOOLS = [
  'select', 'pen', 'marker', 'line', 'arrow', 'rect', 'ellipse', 'text', 'step', 'blur', 'crop',
];

/** The groobbox palette: the same as in the app windows, and readable on any background. */
export const COLORS = ['#fb4934', '#fabd2f', '#b8bb26', '#83a598', '#d3869b', '#ffffff', '#1d2021'];

/** The widths: thin, medium, bold, in fractions of the unit u. */
export const WIDTHS = [3, 5, 8];

/** The unit of width: it grows with the resolution, so annotations do not get lost on 4K. */
export function unit(imgW, imgH) {
  return Math.max(1, Math.min(imgW, imgH) / 900);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

/** A normalized rectangle from two corners. */
export function rectOf(s) {
  const x = Math.min(s.x1, s.x2);
  const y = Math.min(s.y1, s.y2);
  return { x, y, w: Math.abs(s.x2 - s.x1), h: Math.abs(s.y2 - s.y1) };
}

/** The font of a text annotation. The size comes from the width: there is no separate slider. */
export function fontSize(s, u) {
  return (s.w * 3 + 10) * u;
}

/** A light colour wants a dark digit, a dark one wants a light digit. */
function inkOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.6 ? '#1d2021' : '#ffffff';
}

/** The radius of the number. */
export function stepRadius(s, u) {
  return (s.w * 1.6 + 9) * u;
}

/** The next number: from the count of the ones already placed, but not below the maximum. */
export function nextStep(shapes) {
  let max = 0;
  for (const s of shapes) if (s.type === 'step') max = Math.max(max, s.n);
  return max + 1;
}

function drawArrow(ctx, s, u) {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const lw = s.w * u;
  const head = Math.min(len * 0.6, lw * 4 + 10 * u);
  const ang = Math.atan2(dy, dx);
  // The line ends at the base of the tip, otherwise a blunt end sticks out of the point.
  const bx = s.x2 - Math.cos(ang) * head * 0.8;
  const by = s.y2 - Math.sin(ang) * head * 0.8;
  ctx.beginPath();
  ctx.moveTo(s.x1, s.y1);
  ctx.lineTo(bx, by);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(s.x2, s.y2);
  ctx.lineTo(s.x2 - Math.cos(ang - 0.45) * head, s.y2 - Math.sin(ang - 0.45) * head);
  ctx.lineTo(s.x2 - Math.cos(ang + 0.45) * head, s.y2 - Math.sin(ang + 0.45) * head);
  ctx.closePath();
  ctx.fill();
}

function drawFree(ctx, pts) {
  if (!pts.length) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  if (pts.length === 1) ctx.lineTo(pts[0][0] + 0.01, pts[0][1]);
  // Quadratic curves through the midpoints of the segments: the hand shakes, the line does not.
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  if (pts.length > 1) ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  ctx.stroke();
}

/** A mosaic over the original picture: the block size from the size of the area and the resolution. */
function drawBlur(ctx, img, s, u) {
  const r = rectOf(s);
  if (r.w < 2 || r.h < 2) return;
  const block = Math.max(6 * u, Math.min(r.w, r.h) / 8);
  const tw = Math.max(1, Math.ceil(r.w / block));
  const th = Math.max(1, Math.ceil(r.h / block));
  const tmp = document.createElement('canvas');
  tmp.width = tw;
  tmp.height = th;
  const t = tmp.getContext('2d');
  t.imageSmoothingEnabled = true;
  t.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, tw, th);
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, tw, th, r.x, r.y, r.w, r.h);
  ctx.restore();
}

/** Draws one shape. The size of a text annotation goes into s._bw and s._bh for the hits. */
export function drawShape(ctx, img, s, u) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = s.w * u;
  switch (s.type) {
    case 'pen':
      drawFree(ctx, s.points);
      break;
    case 'marker':
      ctx.globalAlpha = 0.38;
      ctx.lineCap = 'butt';
      ctx.lineWidth = s.w * u * 3.2;
      drawFree(ctx, s.points);
      break;
    case 'line':
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
      break;
    case 'arrow':
      drawArrow(ctx, s, u);
      break;
    case 'rect': {
      const r = rectOf(s);
      ctx.lineJoin = 'miter';
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      break;
    }
    case 'ellipse': {
      const r = rectOf(s);
      ctx.beginPath();
      ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'text': {
      const size = fontSize(s, u);
      ctx.font = `600 ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textBaseline = 'top';
      const lines = String(s.text).split('\n');
      let width = 0;
      lines.forEach((line, i) => {
        width = Math.max(width, ctx.measureText(line).width);
        // An outline of the opposite colour keeps the annotation readable on any background.
        ctx.lineWidth = Math.max(2, size / 6);
        ctx.strokeStyle = inkOn(s.color);
        ctx.globalAlpha = 0.9;
        ctx.strokeText(line, s.x1, s.y1 + i * size * 1.25);
        ctx.globalAlpha = 1;
        ctx.fillText(line, s.x1, s.y1 + i * size * 1.25);
      });
      s._bw = width;
      s._bh = lines.length * size * 1.25;
      break;
    }
    case 'step': {
      const rad = stepRadius(s, u);
      ctx.beginPath();
      ctx.arc(s.x1, s.y1, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, u * 1.5);
      ctx.strokeStyle = inkOn(s.color);
      ctx.globalAlpha = 0.85;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = inkOn(s.color);
      ctx.font = `700 ${rad * 1.15}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(s.n), s.x1, s.y1 + rad * 0.06);
      break;
    }
    case 'blur':
      drawBlur(ctx, img, s, u);
      break;
    default:
      break;
  }
  ctx.restore();
}

/**
 * Draws the screenshot and the shapes. preview — the crop frame and the highlight
 * of the selection: they do not get into the finished file.
 */
export function render(ctx, img, state, u, preview = null) {
  const W = img.naturalWidth || img.width;
  const H = img.naturalHeight || img.height;
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(img, 0, 0);
  for (const s of state.shapes) drawShape(ctx, img, s, u);
  if (!preview) return;
  if (preview.selected) {
    const b = bounds(preview.selected, u);
    ctx.save();
    ctx.strokeStyle = '#83a598';
    ctx.lineWidth = 1.5 * u;
    ctx.setLineDash([6 * u, 4 * u]);
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    ctx.restore();
  }
  const c = preview.crop || state.crop;
  if (c && preview.showCrop) {
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.rect(c.x, c.y, c.w, c.h);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5 * u;
    ctx.strokeRect(c.x, c.y, c.w, c.h);
    ctx.restore();
  }
}

/** The bounds of a shape, with room for the width. */
export function bounds(s, u) {
  const pad = Math.max(4, s.w * u);
  if (s.points) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const [x, y] of s.points) {
      x1 = Math.min(x1, x); y1 = Math.min(y1, y);
      x2 = Math.max(x2, x); y2 = Math.max(y2, y);
    }
    const p = s.type === 'marker' ? pad * 1.7 : pad;
    return { x: x1 - p, y: y1 - p, w: x2 - x1 + 2 * p, h: y2 - y1 + 2 * p };
  }
  if (s.type === 'text') {
    return { x: s.x1 - 4, y: s.y1 - 4, w: (s._bw || 20) + 8, h: (s._bh || 20) + 8 };
  }
  if (s.type === 'step') {
    const r = stepRadius(s, u);
    return { x: s.x1 - r, y: s.y1 - r, w: r * 2, h: r * 2 };
  }
  const r = rectOf(s);
  return { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad };
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** A cursor hit on a shape. Lines are caught by distance, not by bounds. */
export function hit(s, x, y, u) {
  const tol = Math.max(8 * u, s.w * u);
  if (s.type === 'line' || s.type === 'arrow') {
    return distToSegment(x, y, s.x1, s.y1, s.x2, s.y2) <= tol;
  }
  if (s.points) {
    const pts = s.points;
    const t = s.type === 'marker' ? tol * 2 : tol;
    for (let i = 0; i < pts.length - 1; i++) {
      if (distToSegment(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) <= t) return true;
    }
    return pts.length === 1 && Math.hypot(x - pts[0][0], y - pts[0][1]) <= t;
  }
  const b = bounds(s, u);
  return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
}

/** The topmost shape under the point, or -1. */
export function pick(shapes, x, y, u) {
  for (let i = shapes.length - 1; i >= 0; i--) {
    if (hit(shapes[i], x, y, u)) return i;
  }
  return -1;
}

/** A shifted copy of a shape. */
export function moved(s, dx, dy) {
  const c = { ...s };
  if (s.points) c.points = s.points.map(([x, y]) => [x + dx, y + dy]);
  else {
    c.x1 += dx; c.y1 += dy; c.x2 += dx; c.y2 += dy;
  }
  return c;
}

/** Shift: a straight line at 45° for lines, a square and a circle for frames. */
export function constrain(type, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (type === 'line' || type === 'arrow') {
    const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const len = Math.hypot(dx, dy);
    return [x1 + Math.cos(ang) * len, y1 + Math.sin(ang) * len];
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return [x1 + Math.sign(dx || 1) * side, y1 + Math.sign(dy || 1) * side];
}

/** The crop frame: inside the screenshot and not smaller than a few pixels. */
export function normalizeCrop(x1, y1, x2, y2, W, H) {
  const x = clamp(Math.min(x1, x2), 0, W);
  const y = clamp(Math.min(y1, y2), 0, H);
  const w = clamp(Math.max(x1, x2), 0, W) - x;
  const h = clamp(Math.max(y1, y2), 0, H) - y;
  return w >= 8 && h >= 8 ? { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) } : null;
}

/** The finished PNG: the original picture plus the shapes, cut by the frame. */
export function exportPng(img, state, u) {
  const W = img.naturalWidth || img.width;
  const H = img.naturalHeight || img.height;
  const full = document.createElement('canvas');
  full.width = W;
  full.height = H;
  render(full.getContext('2d'), img, state, u);
  const c = state.crop;
  if (!c) return full.toDataURL('image/png');
  const out = document.createElement('canvas');
  out.width = c.w;
  out.height = c.h;
  out.getContext('2d').drawImage(full, c.x, c.y, c.w, c.h, 0, 0, c.w, c.h);
  return out.toDataURL('image/png');
}
