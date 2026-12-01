import { makeRandom } from '../core/melt.ts';

/** Draws a colourful made-up landscape, so there's something to melt without a photo. */
export function drawSample(width = 960, height = 640): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const rand = makeRandom(7);
  const horizon = height * 0.62;

  // An opaque base, so no half-covered rows are left see-through.
  ctx.fillStyle = '#120c2c';
  ctx.fillRect(0, 0, width, height);

  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, '#1b1446');
  sky.addColorStop(0.45, '#6b2c7a');
  sky.addColorStop(0.8, '#ee6a4c');
  sky.addColorStop(1, '#ffc46b');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, horizon);

  // Stars.
  ctx.fillStyle = '#fff';
  for (let i = 0; i < 90; i++) {
    const s = rand() * 2 + 0.5;
    ctx.globalAlpha = rand() * 0.8 + 0.2;
    ctx.fillRect(rand() * width, rand() * horizon * 0.5, s, s);
  }
  ctx.globalAlpha = 1;

  // Sun with glow.
  const sx = width * 0.66;
  const sy = horizon * 0.78;
  const sr = height * 0.16;
  const glow = ctx.createRadialGradient(sx, sy, sr * 0.6, sx, sy, sr * 2.4);
  glow.addColorStop(0, 'rgba(255,214,120,0.7)');
  glow.addColorStop(1, 'rgba(255,214,120,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, horizon);
  const sun = ctx.createLinearGradient(0, sy - sr, 0, sy + sr);
  sun.addColorStop(0, '#fff3a8');
  sun.addColorStop(1, '#ff7a3d');
  ctx.fillStyle = sun;
  ctx.beginPath();
  ctx.arc(sx, sy, sr, 0, Math.PI * 2);
  ctx.fill();

  // Title.
  ctx.fillStyle = '#ffffff';
  ctx.font = `900 ${Math.round(height * 0.15)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('MELT ME', width * 0.32, horizon * 0.42);

  // Three mountain ranges, far to near.
  const ranges = ['#4a2a6e', '#2f1d55', '#1a1238'];
  ranges.forEach((color, n) => {
    const base = horizon + n * height * 0.02;
    const peak = height * (0.22 - n * 0.05);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, base);
    for (let x = 0; x <= width; x += width / 14) ctx.lineTo(x, base - peak * (0.35 + rand() * 0.65));
    ctx.lineTo(width, base);
    ctx.closePath();
    ctx.fill();
  });

  // Water: the sky's colours in stripes.
  const water = ctx.createLinearGradient(0, horizon, 0, height);
  water.addColorStop(0, '#ff9a5a');
  water.addColorStop(0.3, '#b04a86');
  water.addColorStop(1, '#120c2c');
  ctx.fillStyle = water;
  ctx.fillRect(0, horizon + height * 0.04, width, height);
  ctx.fillStyle = 'rgba(255,240,170,0.75)';
  for (let y = horizon + height * 0.06; y < height; y += 9 + rand() * 10) {
    const w = sr * (1.6 - (y - horizon) / height) * (0.4 + rand() * 0.8);
    ctx.fillRect(sx - w / 2 + (rand() - 0.5) * 20, y, w, 2 + rand() * 3);
  }
  return canvas;
}
