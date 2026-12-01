import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileFilter, DEFAULT_SETTINGS, DIRECTIONS, directionStep, filterCoverage, makeRandom, melt, type MeltSettings } from '../src/core/melt.ts';
import { randomSettings, smartSettings } from '../src/core/presets.ts';
import { meltPixels, parseRecipe } from '../src/core/recipe.ts';

const rgb = (r: number, g: number, b: number) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
const settings = (over: Partial<MeltSettings>): MeltSettings => ({ ...DEFAULT_SETTINGS, ...over });

/** A width × height image where every pixel is different. */
function image(width: number, height: number) {
  const px = new Uint32Array(width * height);
  for (let i = 0; i < px.length; i++) px[i] = rgb(i % 251, (i * 7) % 253, (i * 13) % 255);
  return px;
}

test('pixels only ever move straight down', () => {
  const w = 40, h = 60;
  const before = image(w, h);
  const px = before.slice();
  for (let n = 0; n < 5; n++) melt(px, w, h, settings({ drip: [0, 0.3] }), makeRandom(n));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = px[y * w + x];
      let found = false;
      for (let yy = 0; yy <= y && !found; yy++) found = before[yy * w + x] === p;
      assert.ok(found, `pixel at ${x},${y} came from another column or from below`);
    }
  }
  assert.equal(px[0], before[0], 'the top row never changes');
});

test('drips are exactly as long as asked', () => {
  const w = 1, h = 20;
  const px = image(w, h);
  const top = px[0];
  melt(px, w, h, settings({ drip: [0.25, 0.25] })); // 5 pixels
  assert.deepEqual([...px.slice(0, 6)], Array(6).fill(top));
  assert.notEqual(px[6], top, 'the drip stops after 5 pixels');
});

test('zero drip length leaves the picture alone', () => {
  const px = image(10, 10);
  const copy = px.slice();
  melt(px, 10, 10, settings({ drip: [0, 0] }));
  assert.deepEqual(px, copy);
});

test('pixels that fail the filter do not drip', () => {
  const w = 1, h = 10;
  const red = rgb(255, 0, 0), blue = rgb(0, 0, 255);
  const px = new Uint32Array(h).fill(blue);
  px[0] = red;
  // Only blues melt: the red at the top must not be dragged down.
  melt(px, w, h, settings({ drip: [0.5, 0.5], hue: [200, 260] }));
  assert.equal(px[0], red);
  assert.ok(px.slice(1).every((p) => p === blue));
});

test('the colour filter', () => {
  assert.equal(compileFilter(DEFAULT_SETTINGS), null, 'full ranges need no test');
  const blues = compileFilter(settings({ hue: [200, 260] }))!;
  assert.ok(blues(rgb(0, 0, 255)));
  assert.ok(!blues(rgb(255, 0, 0)));
  assert.ok(!blues(rgb(128, 128, 128)), 'greys have no hue');
  const reds = compileFilter(settings({ hue: [330, 30] }))!; // wraps through 0
  assert.ok(reds(rgb(255, 0, 0)));
  assert.ok(reds(rgb(255, 0, 40)));
  assert.ok(!reds(rgb(0, 255, 0)));
  const dark = compileFilter(settings({ val: [0, 20] }))!;
  assert.ok(dark(rgb(0, 0, 0)), 'black counts (the old version skipped it)');
  assert.ok(!dark(rgb(200, 200, 200)));
  const grey = compileFilter(settings({ sat: [0, 10] }))!;
  assert.ok(grey(rgb(255, 255, 255)) && grey(rgb(0, 0, 0)));
  assert.ok(!grey(rgb(255, 0, 0)));
});

test('every direction moves pixels only along itself, and leaves its starting edge alone', () => {
  const w = 23, h = 17;
  for (const direction of DIRECTIONS) {
    const [dx, dy] = directionStep(direction);
    const before = image(w, h);
    const px = before.slice();
    for (let n = 0; n < 4; n++) melt(px, w, h, settings({ drip: [0.1, 0.5], direction }), makeRandom(n));
    let changed = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = px[y * w + x];
        if (p !== before[y * w + x]) changed++;
        // It must have come from somewhere behind it on its line.
        let found = false;
        for (let t = 0, xx = x, yy = y; xx >= 0 && yy >= 0 && xx < w && yy < h && !found; t++, xx -= dx, yy -= dy) {
          found = before[yy * w + xx] === p;
        }
        assert.ok(found, `${direction}: pixel at ${x},${y} came from off its line`);
      }
    }
    assert.ok(changed > 0, `${direction} changed something`);
    // The edge the melt starts from keeps its pixels.
    if (dy > 0) for (let x = 0; x < w; x++) assert.equal(px[x], before[x], `${direction}: top row`);
    if (dx < 0) for (let y = 0; y < h; y++) assert.equal(px[y * w + w - 1], before[y * w + w - 1], `${direction}: right column`);
  }
});

test('left and right drips are measured on the width', () => {
  const w = 20, h = 1;
  const px = image(w, h);
  const right = px[0];
  melt(px, w, h, settings({ drip: [0.25, 0.25], direction: 'right' })); // 5 pixels
  assert.deepEqual([...px.slice(0, 6)], Array(6).fill(right));
  assert.notEqual(px[6], right);
  const up = image(1, 20);
  const bottom = up[19];
  melt(up, 1, 20, settings({ drip: [0.25, 0.25], direction: 'up' }));
  assert.deepEqual([...up.slice(14)], Array(6).fill(bottom));
});

test('random settings always melt a good part of the picture', () => {
  const px = image(60, 40);
  for (let i = 0; i < 50; i++) {
    const s = randomSettings(px, { random: makeRandom(i), direction: 'left' });
    assert.equal(s.direction, 'left');
    assert.ok(s.drip[1] >= 0.05);
    assert.ok(filterCoverage(px, compileFilter(s), 1) >= 0.25);
  }
});

test('smart settings pick out the main colour and melt away from it', () => {
  const w = 100, h = 100;
  // Grey picture with a blue band across the top fifth.
  const px = new Uint32Array(w * h).fill(rgb(120, 120, 120));
  for (let i = 0; i < w * 30; i++) px[i] = rgb(30, 60, 220);
  const { settings: s, reason, coverage } = smartSettings(px, w, h);
  assert.match(reason, /blue/);
  assert.equal(s.direction, 'down');
  const f = compileFilter(s)!;
  assert.ok(f(rgb(30, 60, 220)) && !f(rgb(120, 120, 120)));
  assert.ok(coverage > 0.25 && coverage < 0.35);

  // No colour at all: falls back to light or dark.
  const grey = new Uint32Array(w * h);
  for (let i = 0; i < grey.length; i++) { const v = (i * 7) % 256; grey[i] = rgb(v, v, v); }
  assert.match(smartSettings(grey, w, h).reason, /highlights|shadows/);
});

test('a recipe with a seed always gives the same pixels', () => {
  const w = 64, h = 48;
  const recipe = { seed: 1234, steps: 3, randomize: true, settings: { drip: [0.05, 0.2] as [number, number], direction: 'down-left' as const } };
  const a = image(w, h), b = image(w, h);
  const ra = meltPixels(a, w, h, recipe);
  const rb = meltPixels(b, w, h, structuredClone(recipe));
  assert.deepEqual(a, b);
  assert.deepEqual(ra, rb);
  assert.equal(ra.settings.direction, 'down-left');
  assert.deepEqual(ra.settings.drip, [0.05, 0.2], 'given settings win over random ones');
  assert.notDeepEqual(a, image(w, h), 'it melted');

  // Same as doing it by hand: settings first, then every step, all from one stream.
  const c = image(w, h);
  const random = makeRandom(1234);
  const s = { ...randomSettings(c, { once: false, random, direction: 'down-left' }), ...recipe.settings };
  for (let i = 0; i < 3; i++) melt(c, w, h, s, random);
  assert.deepEqual(c, a);

  const other = image(w, h);
  meltPixels(other, w, h, { ...recipe, seed: 99 });
  assert.notDeepEqual(other, a, 'a different seed melts differently');
});

test('recipes from JSON', () => {
  assert.deepEqual(parseRecipe('{"seed":1,"steps":2}'), { seed: 1, steps: 2 });
  assert.equal(parseRecipe('{oops'), null);
  assert.equal(parseRecipe('[1,2]'), null);
  assert.equal(parseRecipe('null'), null);
});

test('smart recipes: settings from the picture, then seeded steps', () => {
  const w = 80, h = 60;
  const recipe = { steps: 3, seed: 31337, smart: true, maxSize: 1600 };
  const a = image(w, h), b = image(w, h);
  const ra = meltPixels(a, w, h, recipe);
  meltPixels(b, w, h, { ...recipe });
  assert.deepEqual(a, b);
  // By hand: smart settings from the unmelted picture, then the steps on makeRandom(seed).
  const c = image(w, h);
  const { settings, reason } = smartSettings(c, w, h);
  const random = makeRandom(31337);
  for (let i = 0; i < 3; i++) melt(c, w, h, settings, random);
  assert.deepEqual(c, a);
  assert.deepEqual(ra, { settings, reason });
});
