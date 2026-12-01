// Melting pictures from code, without the app. For example, to melt every
// picture in a collage when the page opens:
//
//   import { meltImg } from '/apps/pixel-melter/pixelmelter-core.js';
//   for (const img of document.querySelectorAll('.collage img')) meltImg(img, { smart: true });
//
// or, from a plain <script> after loading either file: window.PixelMelter.meltImg(...)
//
// The app (<pixel-melter src=... recipe=...>) loads and melts through the same
// loadPicture → rasterize → meltPixels steps, so a recipe gives the same pixels in both.
import { DEFAULT_SETTINGS, DIRECTIONS, type Direction, type MeltSettings } from '../core/melt.ts';
import { randomSettings, smartSettings } from '../core/presets.ts';
import { meltPixels, type MeltOptions } from '../core/recipe.ts';

export { DEFAULT_SETTINGS, DIRECTIONS, meltPixels, randomSettings, smartSettings };
export type { Direction, MeltOptions, MeltSettings };

export type ImageSource = string | URL | Blob | HTMLImageElement | HTMLCanvasElement | ImageBitmap;
export type Drawable = HTMLCanvasElement | ImageBitmap;

export interface MeltResult {
  /** The melted picture. */
  canvas: HTMLCanvasElement;
  /** The settings that were used. */
  settings: MeltSettings;
  /** With smart: what was picked and why. */
  reason?: string;
}

/**
 * Loads anything picture-like at its real size. URLs are fetched with CORS, so
 * the pixels can be read. The app opens `src` with this too, so a picture loads
 * the same way in both.
 */
export async function loadPicture(src: ImageSource): Promise<Drawable> {
  if (src instanceof HTMLCanvasElement || (typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap)) return src;
  if (src instanceof Blob) return createImageBitmap(src, { imageOrientation: 'from-image' });
  let img: HTMLImageElement;
  if (src instanceof HTMLImageElement) {
    img = src;
  } else {
    img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = String(src);
  }
  if (!img.complete || img.naturalWidth === 0) await img.decode();
  // A bitmap has the picture's real size, not the size an <img> is shown at.
  return createImageBitmap(img);
}

/**
 * The picture's pixels, scaled so the longest side is at most `maxSize`. The app
 * and meltImage() both get their pixels here, so the scaling is the same:
 * a CPU canvas, high-quality smoothing.
 */
export function rasterize(pic: Drawable, maxSize = 1600): ImageData {
  const scale = Math.min(1, maxSize / Math.max(pic.width, pic.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(pic.width * scale));
  canvas.height = Math.max(1, Math.round(pic.height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(pic, 0, 0, canvas.width, canvas.height);
  try {
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    throw new Error('PixelMelter: that picture is on another site that does not allow reading it (CORS).');
  }
}

/** Melts a picture and returns it on a new canvas. Nothing is shown on the page. */
export async function meltImage(source: ImageSource, opts: MeltOptions = {}): Promise<MeltResult> {
  const pic = await loadPicture(source);
  let data: ImageData;
  try {
    data = rasterize(pic, opts.maxSize ?? 1600);
  } finally {
    if (pic instanceof ImageBitmap && pic !== source) pic.close();
  }
  const { settings, reason } = meltPixels(new Uint32Array(data.data.buffer), data.width, data.height, opts);
  const canvas = document.createElement('canvas');
  canvas.width = data.width;
  canvas.height = data.height;
  canvas.getContext('2d')!.putImageData(data, 0, 0);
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

export const PixelMelter = { meltImage, meltImg, restoreImg, meltPixels, smartSettings, randomSettings, DIRECTIONS, DEFAULT_SETTINGS };

declare global {
  interface Window {
    PixelMelter?: typeof PixelMelter;
  }
}
if (typeof window !== 'undefined') window.PixelMelter ??= PixelMelter;
