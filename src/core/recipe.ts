// A "recipe": everything needed to melt a picture the same way twice. The
// homepage melts with meltImage(src, recipe) and the app replays the same recipe
// on the same src, so both must go through meltPixels() here. No DOM.
import { compileFilter, DEFAULT_SETTINGS, makeRandom, melt, type Direction, type MeltSettings } from './melt.ts';
import { randomSettings, smartSettings } from './presets.ts';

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
  /** Same seed (and same picture), same melt. */
  seed?: number;
}

export interface MeltOutcome {
  /** The settings that were used, after randomize / smart and overrides. */
  settings: MeltSettings;
  /** With smart: what was picked and why. */
  reason?: string;
}

/**
 * Picks the settings for `opts` and melts `px` with them, in place. Given the
 * same pixels and a seed, the result is always the same: the one random stream
 * is used first to choose settings (randomize), then for every melt step.
 */
export function meltPixels(px: Uint32Array, width: number, height: number, opts: MeltOptions = {}): MeltOutcome {
  const steps = Math.max(0, Math.round(opts.steps ?? 1));
  const random = makeRandom(opts.seed);

  let settings: MeltSettings = { ...DEFAULT_SETTINGS };
  let reason: string | undefined;
  if (opts.smart) {
    ({ settings, reason } = smartSettings(px, width, height));
  } else if (opts.randomize) {
    settings = randomSettings(px, { once: steps <= 2, random, direction: opts.direction ?? opts.settings?.direction });
  }
  settings = { ...settings, ...opts.settings };
  if (opts.direction) settings.direction = opts.direction;

  const filter = compileFilter(settings);
  for (let i = 0; i < steps; i++) melt(px, width, height, settings, random, filter);
  return { settings, reason };
}

/** Reads a recipe from JSON (an attribute, say). Null if it isn't one. */
export function parseRecipe(json: string): MeltOptions | null {
  try {
    const v: unknown = JSON.parse(json);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as MeltOptions) : null;
  } catch {
    return null;
  }
}
