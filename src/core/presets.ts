// Ready-made settings: random ones, and "smart" ones chosen from the picture's
// own colours. No DOM here, so the page, the worker and the API can all use it.
import { compileFilter, DEFAULT_SETTINGS, filterCoverage, type Direction, type MeltSettings } from './melt.ts';

export interface RandomOptions {
  /** Longer drips, for when the picture is melted only once (one short step barely shows). */
  once?: boolean;
  /** Keep this direction instead of choosing one. */
  direction?: Direction;
  random?: () => number;
}

/**
 * Random drip and filter settings. Given the picture's pixels, tries until at
 * least a quarter of it will melt, so the result always visibly changes.
 */
export function randomSettings(px?: Uint32Array | null, opts: RandomOptions = {}): MeltSettings {
  const r = opts.random ?? Math.random;
  const span = (minWidth: number): [number, number] => {
    const w = minWidth + r() * (100 - minWidth);
    const lo = r() * (100 - w);
    return [Math.round(lo), Math.round(lo + w)];
  };
  const pick = (): MeltSettings => {
    const dripMax = opts.once ? 0.15 + r() * 0.25 : 0.05 + r() * 0.3;
    const dripMin = dripMax * (opts.once ? 0.2 + r() * 0.4 : r() * 0.6);
    const hueStart = Math.floor(r() * 360);
    const hueEnd = (hueStart + 60 + Math.floor(r() * 200)) % 360;
    return {
      // Rounded to the slider's half-percent steps.
      drip: [Math.round(dripMin * 200) / 200, Math.round(dripMax * 200) / 200],
      hue: r() < 0.5 ? [0, 360] : [hueStart, hueEnd],
      sat: r() < 0.5 ? [0, 100] : span(35),
      val: r() < 0.5 ? [0, 100] : span(35),
      direction: opts.direction ?? 'down',
    };
  };
  let next = pick();
  for (let tries = 1; px && tries < 40; tries++) {
    // A little over 25%, since the check only samples the picture.
    if (filterCoverage(px, compileFilter(next)) >= 0.28) return next;
    next = tries < 39 ? pick() : { ...next, hue: [0, 360], sat: [0, 100], val: [0, 100] };
  }
  return next;
}

export interface SmartResult {
  settings: MeltSettings;
  /** One line saying what was picked and why, for the status bar. */
  reason: string;
  /** How much of the picture the filter lets melt, 0..1. */
  coverage: number;
}

const HUE_NAMES: [number, string][] = [
  [15, 'reds'], [45, 'oranges'], [70, 'yellows'], [160, 'greens'], [200, 'cyans'],
  [260, 'blues'], [290, 'purples'], [335, 'pinks'], [360, 'reds'],
];
const hueName = (h: number) => HUE_NAMES.find(([end]) => h < end)?.[1] ?? 'reds';

/**
 * Looks at the picture's colours and suggests settings that melt one clear part
 * of it: the main colour if there is one, otherwise the highlights or the
 * shadows. Drips run away from where that part sits, into the space beyond it.
 */
export function smartSettings(px: Uint32Array, width: number, height: number): SmartResult {
  const BINS = 36; // 10° each
  const hist = new Float64Array(BINS);
  const vals = new Uint32Array(101);
  let n = 0;
  let colourful = 0;
  // Sample a grid of about 40 000 pixels.
  const stride = Math.max(1, Math.floor(Math.sqrt((width * height) / 40_000)));
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const p = px[y * width + x]!;
      if (p >>> 24 < 128) continue; // see-through
      const r = p & 0xff, g = (p >>> 8) & 0xff, b = (p >>> 16) & 0xff;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), c = max - min;
      const v = Math.round((max / 255) * 100);
      vals[v]!++;
      n++;
      const s = max === 0 ? 0 : c / max;
      if (s < 0.25 || v < 20) continue;
      let h = max === r ? (g - b) / c : max === g ? 2 + (b - r) / c : 4 + (r - g) / c;
      h = (h * 60 + 360) % 360;
      // Weigh vivid pixels more: they are what the eye sees as "the colour".
      hist[Math.floor(h / 10) % BINS]! += s;
      colourful++;
    }
  }
  if (n === 0) return { settings: { ...DEFAULT_SETTINGS }, reason: 'Nothing to go on: melting everything', coverage: 1 };

  /** Brightness at the given fraction of pixels, 0..100. */
  const percentile = (q: number) => {
    let seen = 0;
    for (let v = 0; v <= 100; v++) if ((seen += vals[v]!) >= q * n) return v;
    return 100;
  };

  const candidates: { s: MeltSettings; reason: string }[] = [];
  if (colourful / n > 0.12) {
    // The strongest hue, widened to its neighbours while they're at least a third as strong.
    let peak = 0;
    for (let i = 1; i < BINS; i++) if (hist[i]! > hist[peak]!) peak = i;
    let a = peak, b = peak;
    const strong = (i: number) => hist[(i + BINS) % BINS]! >= hist[peak]! / 3;
    for (let k = 0; k < 8 && strong(a - 1); k++) a--;
    for (let k = 0; k < 8 && strong(b + 1); k++) b++;
    const h0 = ((a + BINS) % BINS) * 10;
    const h1 = (((b + 1) % BINS) * 10) || 360;
    const name = hueName(((peak + 0.5) * 10) % 360);
    candidates.push({ s: { ...DEFAULT_SETTINGS, hue: [h0, h1], sat: [20, 100], val: [15, 100] }, reason: `Melting the ${name}` });
    candidates.push({ s: { ...DEFAULT_SETTINGS, sat: [Math.max(30, percentile(0.5)), 100] }, reason: 'Melting the most colourful parts' });
  }
  const hiCut = percentile(0.6);
  const loCut = percentile(0.4);
  candidates.push({ s: { ...DEFAULT_SETTINGS, val: [Math.min(hiCut, 95), 100] }, reason: 'Melting the highlights' });
  candidates.push({ s: { ...DEFAULT_SETTINGS, val: [0, Math.max(loCut, 5)] }, reason: 'Melting the shadows' });

  // Best: the one closest to melting 40% of the picture (enough to see, not all of it).
  // Colour picks come first, so they win ties.
  let best = candidates[0]!;
  let bestCov = 0;
  let bestScore = Infinity;
  for (const c of candidates) {
    const cov = filterCoverage(px, compileFilter(c.s), 5);
    const score = Math.abs(cov - 0.4) + (cov < 0.12 ? 1 : 0);
    if (score < bestScore - 0.05) {
      best = c;
      bestCov = cov;
      bestScore = score;
    }
  }

  // Where is the picked part? Melt it towards the side with more room.
  const filter = compileFilter(best.s);
  let sx = 0, sy = 0, m = 0;
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      if (filter === null || filter(px[y * width + x]!)) {
        sx += x;
        sy += y;
        m++;
      }
    }
  }
  const cx = m ? sx / m / width : 0.5;
  const cy = m ? sy / m / height : 0.5;
  let direction: Direction;
  let where: string;
  if (Math.abs(cy - 0.5) >= Math.abs(cx - 0.5) || Math.abs(cy - 0.5) < 0.04) {
    direction = cy <= 0.5 ? 'down' : 'up';
    where = cy <= 0.5 ? 'downwards' : 'upwards';
  } else {
    direction = cx <= 0.5 ? 'right' : 'left';
    where = cx <= 0.5 ? 'to the right' : 'to the left';
  }

  // Busier pictures (more of them melting) get shorter drips, so they don't turn to mush.
  const dripMax = Math.round((0.32 - 0.2 * Math.min(1, bestCov)) * 200) / 200;
  const settings: MeltSettings = { ...best.s, drip: [Math.round(dripMax * 0.25 * 200) / 200, dripMax], direction };
  return { settings, reason: `${best.reason}, ${where}`, coverage: bestCov };
}
