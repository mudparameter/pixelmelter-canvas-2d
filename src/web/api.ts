// Melting pictures from code, without the app. For example, to melt every
// picture in a collage when the page opens:
//
//   import { meltImg } from '/apps/pixel-melter/pixelmelter-core.js';
//   for (const img of document.querySelectorAll('.collage img')) meltImg(img, { randomize: true });
//
// or, from a plain <script> after loading either file: window.PixelMelter.meltImg(...)
import {
  compileFilter,
  DEFAULT_SETTINGS,
  DIRECTIONS,
  makeRandom,
  melt,
  type Direction,
  type MeltSettings,
} from '../core/melt.ts';
import { randomSettings, smartSettings } from '../core/presets.ts';

export { DEFAULT_SETTINGS, DIRECTIONS, randomSettings, smartSettings };
export type { Direction, MeltSettings };

export type ImageSource = string | URL | Blob | HTMLImageElement | HTMLCanvasElement | ImageBitmap;

export interface MeltOptions {
  /** How many times to melt. Default 1. */
  steps?: number;
  /** Settings to use; anything left out comes from the defaults (or from randomize / smart). */
  settings?: Partial<MeltSettings>;
  /** Random settings that are sure to show (longer drips when steps is 1 or 2). */
  randomize?: boolean;
  /** Settings chosen from the picture's colours. Wins over randomize. */
  smart?: boolean;
  /** Shortcut for settings.direction. */
  direction?: Direction;
  /** Longest side to work at, in pixels. Default 1600. */
  maxSize?: number;
  /** Same seed, same melt. */
  seed?: number;
}

export interface MeltResult {
  /** The melted picture. */
  canvas: HTMLCanvasElement;
  /** The settings that were used. */
  settings: MeltSettings;
  /** With smart: what was picked and why. */
  reason?: string;
}

/** Loads anything picture-like into something a canvas can draw. */
async function load(src: ImageSource): Promise<CanvasImageSource & { width: number; height: number }> {
  if (src instanceof HTMLImageElement) {
    if (!src.complete || src.naturalWidth === 0) await src.decode();
    // A bitmap has the picture's real size, not the size the <img> is shown at.
    return createImageBitmap(src);
  }
  if (src instanceof HTMLCanvasElement || (typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap)) return src;
  if (src instanceof Blob) return createImageBitmap(src, { imageOrientation: 'from-image' });
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = String(src);
  await img.decode();
  return createImageBitmap(img);
}

/** Melts a picture and returns it on a new canvas. Nothing is shown on the page. */
export async function meltImage(source: ImageSource, opts: MeltOptions = {}): Promise<MeltResult> {
  const pic = await load(source);
  const max = opts.maxSize ?? 1600;
  const scale = Math.min(1, max / Math.max(pic.width, pic.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(pic.width * scale));
  canvas.height = Math.max(1, Math.round(pic.height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(pic, 0, 0, canvas.width, canvas.height);
  if (pic instanceof ImageBitmap && pic !== source) pic.close();

  let data: ImageData;
  try {
    data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    throw new Error('PixelMelter: that picture is on another site that does not allow reading it (CORS).');
  }
  const px = new Uint32Array(data.data.buffer);
  const steps = Math.max(0, Math.round(opts.steps ?? 1));
  const random = makeRandom(opts.seed);

  let settings: MeltSettings = { ...DEFAULT_SETTINGS };
  let reason: string | undefined;
  if (opts.smart) {
    const smart = smartSettings(px, canvas.width, canvas.height);
    settings = smart.settings;
    reason = smart.reason;
  } else if (opts.randomize) {
    settings = randomSettings(px, { once: steps <= 2, random, direction: opts.direction ?? opts.settings?.direction });
  }
  settings = { ...settings, ...opts.settings };
  if (opts.direction) settings.direction = opts.direction;

  const filter = compileFilter(settings);
  for (let i = 0; i < steps; i++) melt(px, canvas.width, canvas.height, settings, random, filter);
  ctx.putImageData(data, 0, 0);
  return { canvas, settings, reason };
}

export interface MeltImgOptions extends MeltOptions {
  /** Picture format for the melted version. Default image/jpeg, or image/png if the original is a PNG/GIF/SVG. */
  type?: string;
  /** For JPEG/WebP, 0..1. Default 0.9. */
  quality?: number;
}

const originals = new WeakMap<HTMLImageElement, { src: string; srcset: string | null; url: string }>();

/**
 * Melts an <img> on the page in place: it keeps its size, classes and styles,
 * and only its picture changes. restoreImg() puts the original back. Calling it
 * again melts the original afresh, not the melted one.
 */
export async function meltImg(img: HTMLImageElement, opts: MeltImgOptions = {}): Promise<MeltResult> {
  let saved = originals.get(img);
  const original = saved?.src ?? (img.currentSrc || img.src);
  // Start from the original picture every time.
  const source = saved ? original : img;
  const result = await meltImage(source, opts);
  const type = opts.type ?? (/\.(png|gif|svg)(\?|#|$)/i.test(original) ? 'image/png' : 'image/jpeg');
  const blob = await new Promise<Blob | null>((ok) => result.canvas.toBlob(ok, type, opts.quality ?? 0.9));
  if (!blob) throw new Error('PixelMelter: could not encode the melted picture.');

  saved = originals.get(img);
  if (!saved) {
    saved = { src: original, srcset: img.getAttribute('srcset'), url: '' };
    originals.set(img, saved);
  } else if (saved.url) {
    URL.revokeObjectURL(saved.url);
  }
  saved.url = URL.createObjectURL(blob);
  // srcset would win over src, so it goes while the melted picture shows.
  img.removeAttribute('srcset');
  img.src = saved.url;
  return result;
}

/** Puts back the picture an <img> had before meltImg(). */
export function restoreImg(img: HTMLImageElement): void {
  const saved = originals.get(img);
  if (!saved) return;
  originals.delete(img);
  URL.revokeObjectURL(saved.url);
  if (saved.srcset !== null) img.setAttribute('srcset', saved.srcset);
  img.src = saved.src;
}

export const PixelMelter = { meltImage, meltImg, restoreImg, smartSettings, randomSettings, DIRECTIONS, DEFAULT_SETTINGS };

declare global {
  interface Window {
    PixelMelter?: typeof PixelMelter;
  }
}
if (typeof window !== 'undefined') window.PixelMelter ??= PixelMelter;
