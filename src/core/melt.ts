// The pixel-melting algorithm. No DOM here: it runs on the page and in the GIF worker.
//
// The picture is cut into lines running in the melt direction (columns for down,
// rows for left, diagonals for down-left...), and each line is melted on its
// own. Walking along a line, a pixel is "sampled": if it passes the colour
// filter, it is dragged over the next k pixels (k random, between the drip
// lengths), and the walk carries on after the drip. Pixels that fail the filter
// are left alone.
//
// Pixels are handled as packed 32-bit ints (one read/write per pixel instead of
// four), and each drip is a tight strided fill.

export type Direction = 'up' | 'down' | 'left' | 'right' | 'up-left' | 'up-right' | 'down-left' | 'down-right';

export const DIRECTIONS: readonly Direction[] = [
  'up-left', 'up', 'up-right', 'left', 'right', 'down-left', 'down', 'down-right',
];

/** The step, in pixels, that each direction moves: [dx, dy], y downwards. */
export function directionStep(d: Direction = 'down'): [number, number] {
  const dx = d.endsWith('left') ? -1 : d.endsWith('right') ? 1 : 0;
  const dy = d.startsWith('up') ? -1 : d.startsWith('down') ? 1 : 0;
  return [dx, dy];
}

/** What the controls choose. Lengths are fractions of the picture's size along
 *  the melt direction, so a setting looks the same at any size (the preview and
 *  the GIF differ). */
export interface MeltSettings {
  /** Shortest and longest drip, as a fraction of the picture's length in the
   *  melt direction (height for up/down, width for left/right, the shorter side
   *  for diagonals), 0..1. */
  drip: [number, number];
  /** Hue in degrees, 0..360. If from > to, the range wraps through red (e.g. 330..30). */
  hue: [number, number];
  /** Saturation in percent, 0..100. */
  sat: [number, number];
  /** Brightness (HSV value) in percent, 0..100. */
  val: [number, number];
  /** Which way pixels run. Down if left out. */
  direction?: Direction;
}

export const DEFAULT_SETTINGS: MeltSettings = {
  drip: [0, 0.1],
  hue: [0, 360],
  sat: [0, 100],
  val: [0, 100],
  direction: 'down',
};

/** Tests a pixel packed as 0xAABBGGRR (a little-endian Uint32 view of RGBA bytes). */
export type PixelFilter = (p: number) => boolean;

/** Turns the filter settings into one test, or null when every pixel passes. */
export function compileFilter(s: MeltSettings): PixelFilter | null {
  const [h0, h1] = s.hue;
  const anyHue = (h0 <= 0 && h1 >= 360) || Math.abs(h1 - h0) >= 360;
  const sLo = Math.min(s.sat[0], s.sat[1]);
  const sHi = Math.max(s.sat[0], s.sat[1]);
  const vLo = Math.min(s.val[0], s.val[1]);
  const vHi = Math.max(s.val[0], s.val[1]);
  const anySat = sLo <= 0 && sHi >= 100;
  const anyVal = vLo <= 0 && vHi >= 100;
  if (anyHue && anySat && anyVal) return null;

  // Compare in integers where possible: value is max(r,g,b) on 0..255,
  // saturation is chroma / max.
  const vLo255 = vLo * 255;
  const vHi255 = vHi * 255;
  const wraps = h0 > h1;

  return (p) => {
    const r = p & 0xff;
    const g = (p >>> 8) & 0xff;
    const b = (p >>> 16) & 0xff;
    const max = r > g ? (r > b ? r : b) : g > b ? g : b;
    const min = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (!anyVal) {
      const v100 = max * 100;
      if (v100 < vLo255 || v100 > vHi255) return false;
    }
    const c = max - min;
    if (!anySat) {
      // s% = c / max * 100, with s = 0 for black.
      const c100 = c * 100;
      if (max === 0 ? sLo > 0 : c100 < sLo * max || c100 > sHi * max) return false;
    }
    if (!anyHue) {
      let h = 0;
      if (c !== 0) {
        if (max === r) h = (g - b) / c;
        else if (max === g) h = 2 + (b - r) / c;
        else h = 4 + (r - g) / c;
        h *= 60;
        if (h < 0) h += 360;
      }
      if (wraps ? h < h0 && h > h1 : h < h0 || h > h1) return false;
    }
    return true;
  };
}

/** A small, fast seedable random number generator (mulberry32). Returns [0, 1). */
export function makeRandom(seed = (Math.random() * 2 ** 32) >>> 0): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Drip lengths in pixels for a `width` × `height` picture. */
export function dripPixels(s: MeltSettings, width: number, height: number): [number, number] {
  const [dx, dy] = directionStep(s.direction);
  const extent = dx === 0 ? height : dy === 0 ? width : Math.min(width, height);
  const a = Math.round(Math.min(s.drip[0], s.drip[1]) * extent);
  const b = Math.round(Math.max(s.drip[0], s.drip[1]) * extent);
  return [a, b];
}

/**
 * Melts `px` (width × height pixels, 0xAABBGGRR) once, in place, in
 * `settings.direction`. Wrap an ImageData as `new Uint32Array(imageData.data.buffer)`.
 */
export function melt(
  px: Uint32Array,
  width: number,
  height: number,
  settings: MeltSettings,
  random: () => number = Math.random,
  filter: PixelFilter | null = compileFilter(settings),
): void {
  const [lo, hi] = dripPixels(settings, width, height);
  if (hi === 0) return;
  const span = hi - lo + 1;
  const [dx, dy] = directionStep(settings.direction);
  const step = dy * width + dx;

  // One line, starting at (x, y), until it leaves the picture.
  const line = (x: number, y: number) => {
    const nx = dx > 0 ? width - x : dx < 0 ? x + 1 : Infinity;
    const ny = dy > 0 ? height - y : dy < 0 ? y + 1 : Infinity;
    const n = Math.min(nx, ny); // pixels on this line
    let i = y * width + x;
    let t = 0;
    while (t < n) {
      const p = px[i]!;
      if (filter !== null && !filter(p)) {
        i += step;
        t++;
        continue;
      }
      // Drag p over the k pixels after it; the next sample is the one after that.
      const k = Math.min(lo + ((random() * span) | 0), n - t - 1);
      for (let j = i + step, m = 0; m < k; m++, j += step) px[j] = p;
      i += (k + 1) * step;
      t += k + 1;
    }
  };

  // Lines start wherever the pixel before them would be off the picture: the
  // edge the melt flows away from (a row, a column, or for diagonals both).
  if (dy !== 0) {
    const y0 = dy > 0 ? 0 : height - 1;
    for (let x = 0; x < width; x++) line(x, y0);
  }
  if (dx !== 0) {
    const x0 = dx > 0 ? 0 : width - 1;
    // Skip the corner row already started above.
    const [from, to] = dy > 0 ? [1, height] : dy < 0 ? [0, height - 1] : [0, height];
    for (let y = from; y < to; y++) line(x0, y);
  }
}

/** How many of the pixels pass the filter, from 0 to 1. Samples on a grid for speed. */
export function filterCoverage(px: Uint32Array, filter: PixelFilter | null, step = 7): number {
  if (filter === null) return 1;
  let hit = 0;
  let n = 0;
  for (let i = 0; i < px.length; i += step, n++) if (filter(px[i]!)) hit++;
  return n === 0 ? 0 : hit / n;
}
