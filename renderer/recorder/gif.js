/**
 * The GIF encoder: frames come in as pixels, a finished stream goes out.
 *
 * Why our own: the browser can play GIF but cannot encode it.
 * MediaRecorder gives WebM, and there is nothing to turn WebM into GIF:
 * the app has no decoder, and dragging in a hundred megabytes of ffmpeg
 * for that is not worth it.
 *
 * Every frame has its own palette: a GIF has only 256 colours, and one
 * palette for a whole desktop recording with text and pictures gives mush
 * right away. The 6x7x6 grid gives 252 cells and lets the colour index
 * be got with two shifts. Going through 256 shades for every pixel or for
 * all 32768 cells of the LUT cost more than the recording itself and
 * did not hold 30 frames per second.
 */

const HEADER_MIN_CODE_SIZE = 8;
const MAX_COLORS = 256;
// The index of a "prefix, next colour" pair fits in a million cells:
// 4096 * 256. A plain array is faster than a Map on every pixel of a frame.
const DICT_SIZE = 1 << 20;
const RED_LEVELS = 6;
const GREEN_LEVELS = 7;
const BLUE_LEVELS = 6;
const PALETTE_COLORS = RED_LEVELS * GREEN_LEVELS * BLUE_LEVELS;

/**
 * The palette of a frame: the mean colour of the pixels that fell in a cell.
 *
 * Unlike a nearest-colour search over the top 256 of a histogram, the index
 * is known right away when the pixel is read. Empty cells are filled with
 * the centre of their range, so the table is always complete.
 */
function buildPalette(rgba) {
  const counts = new Uint32Array(PALETTE_COLORS);
  const sums = new Uint32Array(PALETTE_COLORS * 3);
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const key = paletteIndex(r, g, b);
    counts[key] += 1;
    sums[key * 3] += r;
    sums[key * 3 + 1] += g;
    sums[key * 3 + 2] += b;
  }

  const palette = new Uint8Array(MAX_COLORS * 3);
  for (let key = 0; key < PALETTE_COLORS; key++) {
    const n = counts[key];
    if (n) {
      palette[key * 3] = Math.round(sums[key * 3] / n);
      palette[key * 3 + 1] = Math.round(sums[key * 3 + 1] / n);
      palette[key * 3 + 2] = Math.round(sums[key * 3 + 2] / n);
    } else {
      const ri = Math.floor(key / (GREEN_LEVELS * BLUE_LEVELS));
      const gi = Math.floor(key / BLUE_LEVELS) % GREEN_LEVELS;
      const bi = key % BLUE_LEVELS;
      palette[key * 3] = Math.round(((ri + 0.5) * 255) / RED_LEVELS);
      palette[key * 3 + 1] = Math.round(((gi + 0.5) * 255) / GREEN_LEVELS);
      palette[key * 3 + 2] = Math.round(((bi + 0.5) * 255) / BLUE_LEVELS);
    }
  }
  // The other four slots of the palette are unused, but the GIF table has
  // to be 256 colours long: there will be no indices for the black tail.
  return { palette, colors: PALETTE_COLORS };
}

/** The colour index in the palette: three bits for red and blue, seven shades of green. */
function paletteIndex(r, g, b) {
  const ri = Math.min(RED_LEVELS - 1, (r * RED_LEVELS) >> 8);
  const gi = Math.min(GREEN_LEVELS - 1, (g * GREEN_LEVELS) >> 8);
  const bi = Math.min(BLUE_LEVELS - 1, (b * BLUE_LEVELS) >> 8);
  return (ri * GREEN_LEVELS + gi) * BLUE_LEVELS + bi;
}
/** The colour indices of a frame: one byte per pixel. */
function indexFrame(rgba) {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j++) {
    out[j] = paletteIndex(rgba[i], rgba[i + 1], rgba[i + 2]);
  }
  return out;
}

/** LZW packing: the dictionary by indices, the codes of variable length. */
function lzwEncode(indices, minCodeSize, dictionary, output) {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let nextCode = endCode + 1;
  let codeSize = minCodeSize + 1;
  const dict = dictionary;
  dict.fill(-1);
  const bytes = output;
  let length = 0;
  let cur = 0;
  let curBits = 0;

  const emit = (code) => {
    cur |= code << curBits;
    curBits += codeSize;
    while (curBits >= 8) {
      bytes[length++] = cur & 0xff;
      cur >>= 8;
      curBits -= 8;
    }
  };

  emit(clearCode);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const known = dict[key];
    if (known >= 0) {
      prefix = known;
      continue;
    }
    emit(prefix);
    if (nextCode < 4096) {
      dict[key] = nextCode;
      nextCode += 1;
      if (nextCode > 1 << codeSize && codeSize < 12) codeSize += 1;
    } else {
      emit(clearCode);
      dict.fill(-1);
      nextCode = endCode + 1;
      codeSize = minCodeSize + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(endCode);
  if (curBits > 0) bytes[length++] = cur & 0xff;
  return bytes.subarray(0, length);
}

/** A piece of LZW in GIF sub-blocks: no more than 255 bytes in each. */
function subBlocks(bytes) {
  const chunks = Math.ceil(bytes.length / 255);
  const out = new Uint8Array(bytes.length + chunks + 1);
  let p = 0;
  for (let i = 0; i < bytes.length; i += 255) {
    const n = Math.min(255, bytes.length - i);
    out[p++] = n;
    out.set(bytes.subarray ? bytes.subarray(i, i + n) : bytes.slice(i, i + n), p);
    p += n;
  }
  out[p] = 0;
  return out;
}

export class GifEncoder {
  /**
   * @param {number} width
   * @param {number} height
   * @param {number} fps the rate the frames were taken at
   */
  constructor(width, height, fps) {
    this.width = width;
    this.height = height;
    // GIF keeps the delay in hundredths of a second.
    this.delay = Math.max(1, Math.round(100 / fps));
    this.delayCarry = 0;
    this.first = true;
    this.frames = 0;
    this.dict = new Int16Array(DICT_SIZE);
    this.scratch = new Uint8Array(Math.max(4096, width * height * 2 + 1024));
  }

  header() {
    const head = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]; // GIF89a
    // The logical screen: there is no global palette, every frame has its own.
    head.push(this.width & 0xff, (this.width >> 8) & 0xff);
    head.push(this.height & 0xff, (this.height >> 8) & 0xff);
    head.push(0x70, 0, 0);
    if (this.first) {
      // Looping: without this the GIF plays once and freezes.
      head.push(
        0x21, 0xff, 0x0b,
        // NETSCAPE2.0 without Buffer: the page lives without Node, and there is no Buffer there.
        0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
        0x03, 0x01, 0x00, 0x00, 0x00
      );
    }
    return head;
  }

  /**
   * A frame. Returns the finished bytes: they can go straight to disk, without
   * waiting for the end of the recording.
   */
  addFrame(rgba, delayCs = null) {
    const { palette } = buildPalette(rgba);
    const indices = indexFrame(rgba);
    // The header is written once, in the first frame: otherwise the file after
    // the first frame becomes unreadable, because "GIF89a" and the screen
    // description come again in the middle of the data.
    const head = this.first ? this.header() : [];
    // The delay can be set per frame: if the encoder cannot keep up with the
    // chosen rate, the player has to run at the same speed as the recording,
    // and not stretch the rare frames over the original step.
    let delay = this.delay;
    if (delayCs) {
      // In 60 frames a second that gives 1.67 hundredths per frame. Rounding
      // every frame to two would give 50 frames, so the fraction is carried
      // to the next one: the delays go 2, 1, 2 and match the recording on average.
      const exact = Math.max(1, Math.min(65535, delayCs)) + this.delayCarry;
      delay = Math.max(1, Math.round(exact));
      this.delayCarry = exact - delay;
    }
    this.first = false;
    const blocks = subBlocks(lzwEncode(indices, HEADER_MIN_CODE_SIZE, this.dict, this.scratch));

    // The frame is put into one buffer: unpacking megabytes through push(...)
    // is not possible, on a big frame it overflows the call stack.
    const size = head.length + 8 + 10 + MAX_COLORS * 3 + 1 + blocks.length;
    const out = new Uint8Array(size);
    let p = 0;
    out.set(head, p); p += head.length;
    // The graphic control: the delay and "leave as is" (disposal 1).
    out.set([0x21, 0xf9, 0x04, 0x04, delay & 0xff, (delay >> 8) & 0xff, 0x00, 0x00], p);
    p += 8;
    // The frame descriptor with a local palette of 256 colours.
    out.set([0x2c, 0, 0, 0, 0, this.width & 0xff, (this.width >> 8) & 0xff,
      this.height & 0xff, (this.height >> 8) & 0xff, 0x87], p);
    p += 10;
    out.set(palette, p); p += MAX_COLORS * 3;
    out[p] = HEADER_MIN_CODE_SIZE;
    p += 1;
    out.set(blocks, p);
    this.frames += 1;
    return out;
  }

  /** The end of the file: one byte. */
  finish() {
    return Uint8Array.from([0x3b]);
  }
}
