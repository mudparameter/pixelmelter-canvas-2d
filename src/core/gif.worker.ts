// Renders and encodes a melting GIF off the main thread, so the page stays responsive.
//
// Melting only copies pixels that are already in the picture, it never makes new
// colours, so the palette made from the first frame fits every frame. That means
// the slow step (choosing 256 colours) runs once instead of once per frame.
import { applyPalette, GIFEncoder, quantize } from 'gifenc';
import { compileFilter, makeRandom, melt, type MeltSettings } from './melt.ts';

export interface GifJob {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  frames: number;
  fps: number;
  /** Play forwards then backwards, so the loop has no jump. */
  boomerang: boolean;
  settings: MeltSettings;
}

export type GifMessage =
  | { type: 'progress'; done: number; total: number }
  | { type: 'done'; bytes: Uint8Array }
  | { type: 'error'; message: string };

const post = (m: GifMessage, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(m, transfer);

self.onmessage = (e: MessageEvent<GifJob>) => {
  try {
    const { rgba, width, height, frames, fps, boomerang, settings } = e.data;
    const px = new Uint32Array(rgba.buffer, rgba.byteOffset, width * height);

    // Any see-through pixels? Then keep 1-bit transparency.
    let hasAlpha = false;
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i]! < 128) {
        hasAlpha = true;
        break;
      }
    }
    const format = hasAlpha ? 'rgba4444' : 'rgb565';
    const palette = quantize(rgba, 256, { format, oneBitAlpha: hasAlpha });
    const transparentIndex = hasAlpha ? Math.max(0, palette.findIndex((c) => c[3] === 0)) : 0;

    const delay = Math.round(1000 / fps);
    const total = boomerang ? frames * 2 - 2 : frames;
    const gif = GIFEncoder({ initialCapacity: width * height * total });
    const filter = compileFilter(settings);
    const random = makeRandom();
    const kept: Uint8Array[] = [];
    let written = 0;
    const write = (index: Uint8Array) => {
      gif.writeFrame(index, width, height, {
        palette: written === 0 ? palette : undefined,
        delay,
        transparent: hasAlpha,
        transparentIndex,
      });
      written++;
      if (written % 3 === 0 || written === total) post({ type: 'progress', done: written, total });
    };

    for (let f = 0; f < frames; f++) {
      if (f > 0) melt(px, width, height, settings, random, filter);
      const index = applyPalette(rgba, palette, format);
      if (boomerang) kept.push(index);
      write(index);
    }
    // Back again, skipping the two ends so they don't show twice.
    for (let f = kept.length - 2; f > 0; f--) write(kept[f]!);

    gif.finish();
    const bytes = gif.bytes();
    post({ type: 'done', bytes }, [bytes.buffer]);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
