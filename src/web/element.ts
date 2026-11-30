// <pixel-melter>: the whole app as one element, for putting in a page on your own
// site. It runs in a shadow root, so the page's styles and the app's never mix.
// Everything happens in the visitor's browser; nothing is uploaded.
//
//   <script type="module" src="/apps/pixelmelter/pixelmelter.js"></script>
//   <pixel-melter></pixel-melter>
//
// Attributes:
//   src="/images/foo.jpg"             a picture to open; loaded on connect and whenever it
//                                     changes (fetched with CORS, so it can't taint the canvas)
//   randomize                         pick random settings, sure to visibly melt, each time a
//                                     picture opens (also: element.randomize(), or "shuffle")
//   autoplay                          start playing as soon as a picture opens (not when the
//                                     visitor prefers reduced motion)
//   theme="light" | "dark" | "auto"   colours (default light; auto follows the OS)
//   max-size="1600"                   longest side pictures are scaled to, in pixels
//
// Styling from the page. CSS variables on the element:
//   --pm-font, --pm-font-size (15px), --pm-bg, --pm-surface, --pm-fg, --pm-muted, --pm-line,
//   --pm-accent, --pm-accent-fg, --pm-control (sliders/checkboxes; defaults to --pm-accent),
//   --pm-radius (frame, buttons, inputs), --pm-shadow, --pm-bar-shadow, --pm-thumb-radius
// and parts, for pixel-melter::part(name):
//   frame, stage, picture, actions, status, panel, heading, button, button-primary, range,
//   select, link
import css from './style.css?inline';
import {
  compileFilter,
  DEFAULT_SETTINGS,
  filterCoverage,
  makeRandom,
  melt,
  type MeltSettings,
  type PixelFilter,
} from '../core/melt.ts';
import type { GifJob, GifMessage } from '../core/gif.worker.ts';
import { drawSample } from './sample.ts';

const DEFAULT_MAX_SIZE = 1600;
const UNDO_LIMIT = 12;
const FILTER_KEYS = ['hue', 'sat', 'val'] as const;
type RangeKey = 'drip' | (typeof FILTER_KEYS)[number];

interface RangeSpec {
  key: RangeKey;
  label: string;
  min: number;
  max: number;
  step: number;
  /** For hue: from > to means the range wraps around through red. */
  wraps?: boolean;
  /** Slider units per setting unit (drip is stored 0..1, shown in percent). */
  scale?: number;
  format: (a: number, b: number) => string;
}

const RANGES: RangeSpec[] = [
  {
    key: 'drip',
    label: 'Drip length',
    min: 0,
    max: 50,
    step: 0.5,
    scale: 100,
    format: (a, b) => `${fmt(Math.min(a, b))}–${fmt(Math.max(a, b))}% of height`,
  },
  {
    key: 'hue',
    label: 'Colour',
    min: 0,
    max: 360,
    step: 1,
    wraps: true,
    format: (a, b) =>
      (a <= 0 && b >= 360) || a === b + 360 ? 'any' : a > b ? `${a}° → ${b}° (through red)` : `${a}°–${b}°`,
  },
  {
    key: 'sat',
    label: 'Saturation',
    min: 0,
    max: 100,
    step: 1,
    format: (a, b) => (Math.min(a, b) <= 0 && Math.max(a, b) >= 100 ? 'any' : `${Math.min(a, b)}–${Math.max(a, b)}%`),
  },
  {
    key: 'val',
    label: 'Brightness',
    min: 0,
    max: 100,
    step: 1,
    format: (a, b) => (Math.min(a, b) <= 0 && Math.max(a, b) >= 100 ? 'any' : `${Math.min(a, b)}–${Math.max(a, b)}%`),
  },
];

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

const ICONS = {
  drop: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.7S5.5 10 5.5 14.5a6.5 6.5 0 0 0 13 0C18.5 10 12 2.7 12 2.7z"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>',
  undo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12.5 8c-2.65 0-5.05 1-6.9 2.6L2 7v9h9l-3.62-3.62A7.95 7.95 0 0 1 20.1 16l2.37-.78A10.5 10.5 0 0 0 12.5 8z"/></svg>',
  dice: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2.5 3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm9 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM7.5 15a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm9 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z"/></svg>',
  reset: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4z"/></svg>',
};

const TEMPLATE = `
<div class="pm" part="frame">
  <div class="stage" part="stage" tabindex="0" aria-label="Image. Drop or paste a picture here.">
    <canvas class="view" part="picture" hidden></canvas>
    <div class="empty">
      <div class="empty-icon">${ICONS.drop}</div>
      <p class="empty-title">Drop a picture here</p>
      <p class="empty-sub">or paste one, or</p>
      <div class="row center">
        <button type="button" part="button button-primary" class="btn primary" data-act="open">Choose picture</button>
        <button type="button" part="button" class="btn" data-act="sample">Try a sample</button>
      </div>
    </div>
    <div class="dropping" hidden>Drop to open</div>
    <div class="badge" hidden></div>
  </div>

  <div class="actions" part="actions">
    <button type="button" part="button button-primary" class="btn primary grow" data-act="melt" data-needs-image title="Melt once (M)">
      ${ICONS.drop}<span>Melt</span>
    </button>
    <button type="button" part="button" class="btn grow" data-act="play" data-needs-image aria-pressed="false" title="Keep melting (P)">
      <span class="ico-play">${ICONS.play}</span><span class="ico-pause">${ICONS.pause}</span><span class="play-label">Play</span>
    </button>
    <button type="button" part="button" class="btn square" data-act="undo" data-needs-image title="Undo (Z)" aria-label="Undo">${ICONS.undo}</button>
    <button type="button" part="button" class="btn square" data-act="reset" data-needs-image title="Back to the original" aria-label="Back to the original">${ICONS.reset}</button>
    <p class="status" part="status" role="status" aria-live="polite"></p>
  </div>

  <div class="panel" part="panel">
    <section>
      <button type="button" part="button" class="btn wide shuffle" data-act="shuffle" title="Random drip and filter settings">
        ${ICONS.dice}<span>Shuffle settings</span>
      </button>
      <div class="ranges" data-group="drip"></div>
      <label class="single" part="range">
        <span class="range-head"><span>Speed</span><output data-out="fps"></output></span>
        <input type="range" data-opt="fps" min="2" max="30" step="1" value="12">
      </label>
    </section>

    <section>
      <h3 part="heading">Which pixels melt <button type="button" part="link" class="link" data-act="filters-reset">reset</button></h3>
      <p class="hint">Drag a slider to see what's picked: everything else stays put.</p>
      <div class="ranges" data-group="filters"></div>
      <label class="check"><input type="checkbox" data-opt="mask"> Keep highlighting what will melt</label>
    </section>

    <section>
      <h3 part="heading">Save</h3>
      <div class="row">
        <button type="button" part="button" class="btn" data-act="png" data-needs-image>Save picture</button>
        <button type="button" part="button" class="btn" data-act="open">Open another</button>
      </div>
      <div class="gif-opts">
        <label><span>Frames</span>
          <select part="select" data-opt="frames"><option>24</option><option selected>45</option><option>90</option><option>150</option></select>
        </label>
        <label><span>Size</span>
          <select part="select" data-opt="gif-size"><option value="320">Small</option><option value="480" selected>Medium</option><option value="720">Large</option></select>
        </label>
        <label class="check"><input type="checkbox" data-opt="boomerang" checked> Loop back</label>
      </div>
      <button type="button" part="button button-primary" class="btn primary wide" data-act="gif" data-needs-image>Make animated GIF</button>
      <progress class="gif-progress" max="1" value="0" hidden></progress>
      <figure class="gif-out" hidden>
        <img alt="Animated GIF of the picture melting">
        <figcaption></figcaption>
        <div class="row">
          <button type="button" part="button" class="btn" data-act="gif-save">Save GIF</button>
          <button type="button" part="button" class="btn" data-act="gif-share" hidden>Share</button>
        </div>
      </figure>
    </section>
  </div>
  <input type="file" accept="image/*" hidden>
</div>`;

export class PixelMelterElement extends HTMLElement {
  static observedAttributes = ['theme', 'src'];

  private root!: ShadowRoot;
  private $ = <T extends Element = HTMLElement>(sel: string) => this.root.querySelector(sel) as T;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;

  /** The picture as loaded, and as it is now. */
  private original: ImageData | null = null;
  private current: ImageData | null = null;
  private px: Uint32Array | null = null;
  private undo: Uint32Array[] = [];

  private settings: MeltSettings = structuredClone(DEFAULT_SETTINGS);
  private filter: PixelFilter | null = null;
  private random = makeRandom();
  private fps = 12;

  private playing = false;
  private raf = 0;
  private lastTick = 0;
  private maskUntil = 0;
  private maskTimer = 0;
  private maskImage: ImageData | null = null;
  private paintQueued = false;

  private gifWorker: Worker | null = null;
  private gifBlob: Blob | null = null;
  private gifUrl = '';
  private sources: Record<string, () => void> = {};
  private started = false;

  connectedCallback() {
    if (this.started) return;
    this.started = true;
    this.root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = css;
    const holder = document.createElement('template');
    holder.innerHTML = TEMPLATE;
    this.root.replaceChildren(style, holder.content);
    if (!this.hasAttribute('theme')) this.setAttribute('theme', 'light');

    this.canvas = this.$('canvas.view');
    this.ctx = this.canvas.getContext('2d')!;
    this.buildRanges();
    this.bind();
    this.updateButtons();
    const src = this.getAttribute('src');
    if (src) void this.loadUrl(src);
  }

  disconnectedCallback() {
    this.stop();
    this.cancelGif();
  }

  attributeChangedCallback(name: string, old: string | null, value: string | null) {
    // theme is styled from CSS; src is loaded here once started (connect loads the first one).
    if (name === 'src' && this.started && value && value !== old) void this.loadUrl(value);
  }

  // ---- Controls -----------------------------------------------------------

  private buildRanges() {
    for (const spec of RANGES) {
      const group = this.$(spec.key === 'drip' ? '[data-group="drip"]' : '[data-group="filters"]');
      const el = document.createElement('div');
      el.className = 'range';
      el.setAttribute('part', 'range');
      el.dataset.key = spec.key;
      el.innerHTML = `
        <div class="range-head"><span>${spec.label}</span><output></output></div>
        <div class="range-body">
          <div class="track track-${spec.key}"><div class="shade"></div><div class="shade"></div></div>
          <input type="range" min="${spec.min}" max="${spec.max}" step="${spec.step}" aria-label="${spec.label}, from">
          <input type="range" min="${spec.min}" max="${spec.max}" step="${spec.step}" aria-label="${spec.label}, to">
        </div>`;
      group.append(el);
      const [a, b] = el.querySelectorAll('input');
      const read = () => {
        const s = spec.scale ?? 1;
        this.settings[spec.key] = [Number(a!.value) / s, Number(b!.value) / s];
        this.drawRange(spec);
        this.settingsChanged(spec.key !== 'drip');
      };
      a!.addEventListener('input', read);
      b!.addEventListener('input', read);
      if (spec.key !== 'drip') {
        // Show what's picked while the slider is held, and a moment after.
        for (const input of [a!, b!]) {
          input.addEventListener('pointerdown', () => this.showMask(60_000));
          input.addEventListener('pointerup', () => this.showMask(900));
          input.addEventListener('keyup', () => this.showMask(900));
        }
      }
      this.drawRange(spec);
    }
  }

  /** Puts the slider thumbs and the shading where the settings say. */
  private drawRange(spec: RangeSpec) {
    const el = this.$(`.range[data-key="${spec.key}"]`);
    const [a, b] = el.querySelectorAll('input');
    const [shadeA, shadeB] = el.querySelectorAll<HTMLElement>('.shade');
    const s = spec.scale ?? 1;
    const [va, vb] = this.settings[spec.key].map((v) => v * s) as [number, number];
    a!.value = String(va);
    b!.value = String(vb);
    const pct = (v: number) => ((v - spec.min) / (spec.max - spec.min)) * 100;
    const place = (sh: HTMLElement, from: number, to: number) => {
      sh.style.left = `${from}%`;
      sh.style.width = `${Math.max(0, to - from)}%`;
    };
    if (spec.wraps && va > vb) {
      // Picked: from va up to the end, and from the start to vb.
      place(shadeA!, pct(vb), pct(va));
      place(shadeB!, 0, 0);
    } else {
      place(shadeA!, 0, pct(Math.min(va, vb)));
      place(shadeB!, pct(Math.max(va, vb)), 100);
    }
    el.querySelector('output')!.textContent = spec.format(va, vb);
  }

  private settingsChanged(filterChanged: boolean) {
    if (filterChanged) this.filter = compileFilter(this.settings);
    this.$('[data-act="filters-reset"]').hidden = this.filter === null;
  }

  private bind() {
    const fileInput = this.$<HTMLInputElement>('input[type=file]');
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) void this.loadBlob(file);
      fileInput.value = '';
    });

    this.sources = {
      open: () => fileInput.click(),
      sample: () => this.loadSource(drawSample(), 'sample'),
      shuffle: () => this.randomize(),
      melt: () => this.meltOnce(true),
      play: () => (this.playing ? this.stop() : this.play()),
      undo: () => this.undoStep(),
      reset: () => this.resetImage(),
      png: () => this.savePng(),
      gif: () => (this.gifWorker ? this.cancelGif() : this.makeGif()),
      'gif-save': () => this.gifBlob && download(this.gifBlob, 'melted.gif', this.root),
      'gif-share': () => this.shareGif(),
      'filters-reset': () => {
        for (const k of FILTER_KEYS) this.settings[k] = [...DEFAULT_SETTINGS[k]];
        for (const spec of RANGES) this.drawRange(spec);
        this.settingsChanged(true);
        this.queuePaint();
      },
    };
    this.root.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLElement>('[data-act]');
      if (btn && !(btn as HTMLButtonElement).disabled) this.sources[btn.dataset.act!]?.();
    });

    const fps = this.$<HTMLInputElement>('[data-opt="fps"]');
    const fpsOut = this.$('[data-out="fps"]');
    const readFps = () => {
      this.fps = Number(fps.value);
      fpsOut.textContent = `${this.fps} steps / second`;
    };
    fps.addEventListener('input', readFps);
    readFps();

    this.$<HTMLInputElement>('[data-opt="mask"]').addEventListener('change', () => this.queuePaint());

    // Drag and drop, and paste.
    const stage = this.$('.stage');
    const dropping = this.$('.dropping');
    let depth = 0;
    stage.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      depth++;
      dropping.hidden = false;
    });
    stage.addEventListener('dragover', (e) => e.preventDefault());
    stage.addEventListener('dragleave', () => {
      if (--depth <= 0) dropping.hidden = true;
    });
    stage.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      dropping.hidden = true;
      const file = [...(e.dataTransfer?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (file) void this.loadBlob(file);
      else this.say('That isn’t a picture.');
    });
    this.root.addEventListener('paste', (e) => {
      const item = [...((e as ClipboardEvent).clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (file) {
        e.preventDefault();
        void this.loadBlob(file);
      }
    });

    // Shortcuts, only while focus is inside the app.
    this.root.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.altKey || ke.defaultPrevented || !this.current) return;
      const tag = (ke.composedPath()[0] as Element).tagName;
      if (tag === 'SELECT' || tag === 'TEXTAREA') return;
      const key = ke.key.toLowerCase();
      const mod = ke.ctrlKey || ke.metaKey;
      if (key === 'z' && !ke.shiftKey) this.undoStep();
      else if (mod) return;
      else if (key === 'm') this.meltOnce(true);
      else if (key === 'p') this.sources.play!();
      else return;
      ke.preventDefault();
    });
  }

  private updateButtons() {
    const has = this.current !== null;
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-needs-image]')) b.disabled = !has;
    if (has) this.$<HTMLButtonElement>('[data-act="undo"]').disabled = this.undo.length === 0;
    const play = this.$('[data-act="play"]');
    play.setAttribute('aria-pressed', String(this.playing));
    play.querySelector('.play-label')!.textContent = this.playing ? 'Pause' : 'Play';
    this.$('.pm').classList.toggle('has-image', has);
  }

  private say(msg: string) {
    this.$('.status').textContent = msg;
  }

  // ---- Loading ------------------------------------------------------------

  private async loadBlob(blob: Blob) {
    const token = ++this.loadToken;
    this.say('Opening…');
    try {
      let bmp: ImageBitmap;
      try {
        bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      } catch {
        bmp = await createImageBitmap(await loadImg(blob));
      }
      if (token !== this.loadToken) return bmp.close();
      this.loadSource(bmp, 'name' in blob ? String((blob as File).name) : 'picture');
      bmp.close();
    } catch {
      this.say('Couldn’t open that picture. Try a JPEG, PNG, WebP or GIF.');
    }
  }

  /** Bumped on every load, so a slow earlier one can't replace a newer picture. */
  private loadToken = 0;

  private async loadUrl(url: string) {
    const token = ++this.loadToken;
    this.say('Opening…');
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.src = url;
      await img.decode();
      if (token !== this.loadToken) return;
      const name = decodeURIComponent(new URL(url, location.href).pathname.split('/').pop() || 'picture');
      this.loadSource(img, name);
    } catch {
      if (token === this.loadToken) this.say('Couldn’t open that picture.');
    }
  }

  /**
   * Picks random drip and filter settings, and moves the sliders to match. With a
   * picture open, tries until at least a quarter of it will melt.
   */
  randomize(): MeltSettings {
    const r = Math.random;
    const span = (min: number, max: number, minWidth: number): [number, number] => {
      const w = minWidth + r() * (max - min - minWidth);
      const lo = min + r() * (max - min - w);
      return [Math.round(lo), Math.round(lo + w)];
    };
    const pick = (): MeltSettings => {
      const dripMax = 0.05 + r() * 0.3;
      const dripMin = r() * dripMax * 0.6;
      const hueStart = Math.floor(r() * 360);
      const hueEnd = (hueStart + 60 + Math.floor(r() * 200)) % 360;
      return {
        // Rounded to the slider's half-percent steps.
        drip: [Math.round(dripMin * 200) / 200, Math.round(dripMax * 200) / 200],
        hue: r() < 0.5 ? [0, 360] : [hueStart, hueEnd],
        sat: r() < 0.5 ? [0, 100] : span(0, 100, 35),
        val: r() < 0.5 ? [0, 100] : span(0, 100, 35),
      };
    };
    let next = pick();
    for (let tries = 1; this.px && tries < 40; tries++) {
      if (filterCoverage(this.px, compileFilter(next)) >= 0.25) break;
      next = tries < 39 ? pick() : { ...next, hue: [0, 360], sat: [0, 100], val: [0, 100] };
    }
    this.settings = next;
    for (const spec of RANGES) this.drawRange(spec);
    this.settingsChanged(true);
    this.queuePaint();
    return structuredClone(next);
  }

  private loadSource(src: HTMLCanvasElement | ImageBitmap | HTMLImageElement, name: string) {
    this.stop();
    const max = Number(this.getAttribute('max-size')) || DEFAULT_MAX_SIZE;
    const scale = Math.min(1, max / Math.max(src.width, src.height));
    const w = Math.max(1, Math.round(src.width * scale));
    const h = Math.max(1, Math.round(src.height * scale));
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx.imageSmoothingQuality = 'high';
    this.ctx.clearRect(0, 0, w, h);
    this.ctx.drawImage(src, 0, 0, w, h);
    this.original = this.ctx.getImageData(0, 0, w, h);
    this.current = new ImageData(new Uint8ClampedArray(this.original.data), w, h);
    this.px = new Uint32Array(this.current.data.buffer);
    this.maskImage = null;
    this.undo = [];
    this.canvas.hidden = false;
    this.updateButtons();
    this.paint();
    this.say(`${name === 'sample' ? 'Sample' : 'Opened'} · ${w}×${h}. Press Melt, or Play to keep going.`);
    if (this.hasAttribute('randomize')) this.randomize();
    if (this.hasAttribute('autoplay') && !matchMedia('(prefers-reduced-motion: reduce)').matches) this.play();
  }

  // ---- Melting ------------------------------------------------------------

  private pushUndo() {
    if (!this.px) return;
    this.undo.push(this.px.slice());
    if (this.undo.length > UNDO_LIMIT) this.undo.shift();
  }

  private meltOnce(saveUndo: boolean) {
    if (!this.px || !this.current) return;
    if (saveUndo) {
      this.stop();
      this.pushUndo();
    }
    melt(this.px, this.current.width, this.current.height, this.settings, this.random, this.filter);
    this.paint();
    if (saveUndo) this.updateButtons();
  }

  private play() {
    if (!this.current || this.playing) return;
    this.pushUndo();
    this.playing = true;
    this.lastTick = 0;
    const tick = (t: number) => {
      if (!this.playing) return;
      if (t - this.lastTick >= 1000 / this.fps - 4) {
        this.lastTick = t;
        this.meltOnce(false);
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    this.updateButtons();
  }

  private stop() {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.updateButtons();
  }

  private undoStep() {
    const prev = this.undo.pop();
    if (!prev || !this.px) return;
    this.stop();
    this.px.set(prev);
    this.paint();
    this.updateButtons();
  }

  private resetImage() {
    if (!this.original || !this.current) return;
    this.stop();
    this.pushUndo();
    this.current.data.set(this.original.data);
    this.paint();
    this.updateButtons();
    this.say('Back to the original. Undo brings the melt back.');
  }

  // ---- Drawing ------------------------------------------------------------

  private showMask(ms: number) {
    this.maskUntil = performance.now() + ms;
    clearTimeout(this.maskTimer);
    this.maskTimer = window.setTimeout(() => this.queuePaint(), ms + 20);
    this.queuePaint();
  }

  private queuePaint() {
    if (this.paintQueued) return;
    this.paintQueued = true;
    requestAnimationFrame(() => {
      this.paintQueued = false;
      this.paint();
    });
  }

  /** Draws the picture, dimming what won't melt while the filter is being changed. */
  private paint() {
    const cur = this.current;
    if (!cur || !this.px) return;
    const masking =
      this.filter !== null &&
      (performance.now() < this.maskUntil || this.$<HTMLInputElement>('[data-opt="mask"]').checked);
    const badge = this.$('.badge');
    if (!masking) {
      this.ctx.putImageData(cur, 0, 0);
      badge.hidden = true;
      return;
    }
    if (!this.maskImage || this.maskImage.width !== cur.width || this.maskImage.height !== cur.height) {
      this.maskImage = new ImageData(cur.width, cur.height);
    }
    const out = new Uint32Array(this.maskImage.data.buffer);
    const src = this.px;
    const f = this.filter!;
    for (let i = 0; i < src.length; i++) {
      const p = src[i]!;
      if (f(p)) out[i] = p;
      else {
        // Dark grey version of the pixel.
        const l = (((p & 0xff) * 77 + ((p >>> 8) & 0xff) * 150 + ((p >>> 16) & 0xff) * 29) >>> 10) + 12;
        out[i] = 0xff000000 | (l << 16) | (l << 8) | l;
      }
    }
    this.ctx.putImageData(this.maskImage, 0, 0);
    badge.hidden = false;
    badge.textContent = `${Math.round(filterCoverage(src, f) * 100)}% of the picture will melt`;
  }

  // ---- Saving -------------------------------------------------------------

  /** The current picture on its own canvas (the visible one may be showing the highlight). */
  private snapshot(maxSide = Infinity): HTMLCanvasElement {
    const cur = this.current!;
    const full = document.createElement('canvas');
    full.width = cur.width;
    full.height = cur.height;
    full.getContext('2d')!.putImageData(cur, 0, 0);
    const scale = Math.min(1, maxSide / Math.max(cur.width, cur.height));
    if (scale === 1) return full;
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(cur.width * scale));
    small.height = Math.max(1, Math.round(cur.height * scale));
    const ctx = small.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(full, 0, 0, small.width, small.height);
    return small;
  }

  private savePng() {
    if (!this.current) return;
    this.snapshot().toBlob((blob) => blob && download(blob, 'melted.png', this.root), 'image/png');
  }

  private makeGif() {
    if (!this.current) return;
    this.stop();
    const size = Number(this.$<HTMLSelectElement>('[data-opt="gif-size"]').value);
    const frames = Number(this.$<HTMLSelectElement>('[data-opt="frames"]').value);
    const boomerang = this.$<HTMLInputElement>('[data-opt="boomerang"]').checked;
    const small = this.snapshot(size);
    const { data, width, height } = small.getContext('2d')!.getImageData(0, 0, small.width, small.height);

    const btn = this.$('[data-act="gif"]');
    const bar = this.$<HTMLProgressElement>('.gif-progress');
    let worker: Worker;
    try {
      worker = new Worker(new URL('../core/gif.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      this.say('This browser can’t make GIFs here.');
      return;
    }
    this.gifWorker = worker;
    btn.textContent = 'Cancel';
    bar.hidden = false;
    bar.value = 0;
    this.say('Making GIF…');
    const started = performance.now();

    worker.onmessage = (e: MessageEvent<GifMessage>) => {
      const m = e.data;
      if (m.type === 'progress') {
        bar.value = m.done / m.total;
        return;
      }
      this.cancelGif();
      if (m.type === 'error') {
        this.say(`Couldn’t make the GIF: ${m.message}`);
        return;
      }
      this.showGif(new Blob([m.bytes as Uint8Array<ArrayBuffer>], { type: 'image/gif' }), width, height, performance.now() - started);
    };
    worker.onerror = () => {
      this.cancelGif();
      this.say('Couldn’t make the GIF.');
    };
    const job: GifJob = { rgba: data, width, height, frames, fps: this.fps, boomerang, settings: this.settings };
    worker.postMessage(job, [data.buffer]);
  }

  private cancelGif() {
    if (!this.gifWorker) return;
    this.gifWorker.terminate();
    this.gifWorker = null;
    this.$('[data-act="gif"]').textContent = 'Make animated GIF';
    this.$('.gif-progress').hidden = true;
    this.say('');
  }

  private showGif(blob: Blob, w: number, h: number, ms: number) {
    if (this.gifUrl) URL.revokeObjectURL(this.gifUrl);
    this.gifBlob = blob;
    this.gifUrl = URL.createObjectURL(blob);
    const fig = this.$('.gif-out');
    fig.hidden = false;
    fig.querySelector('img')!.src = this.gifUrl;
    fig.querySelector('figcaption')!.textContent =
      `${w}×${h} · ${(blob.size / 1024 / 1024).toFixed(1)} MB · made in ${(ms / 1000).toFixed(1)} s`;
    const file = new File([blob], 'melted.gif', { type: 'image/gif' });
    this.$('[data-act="gif-share"]').hidden = !navigator.canShare?.({ files: [file] });
    this.say('GIF ready.');
    fig.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  private shareGif() {
    if (!this.gifBlob) return;
    const file = new File([this.gifBlob], 'melted.gif', { type: 'image/gif' });
    navigator.share({ files: [file] }).catch(() => {
      /* Cancelled. */
    });
  }
}

/** Fallback for browsers whose createImageBitmap can't read the file directly. */
async function loadImg(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function download(blob: Blob, name: string, root: ShadowRoot) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.hidden = true;
  root.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

if (!customElements.get('pixel-melter')) customElements.define('pixel-melter', PixelMelterElement);

declare global {
  interface HTMLElementTagNameMap {
    'pixel-melter': PixelMelterElement;
  }
}
