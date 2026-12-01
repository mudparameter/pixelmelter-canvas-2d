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
//   recipe='{"seed":1,"steps":3,...}'  replay a melt made with meltImage(src, recipe) from
//                                     pixelmelter-core.js: the same src and recipe give exactly
//                                     the same pixels. JSON of MeltOptions (steps, settings,
//                                     randomize, smart, direction, seed, maxSize). Applies to the
//                                     src picture only and wins over smart/randomize/melt/autoplay;
//                                     Undo and Reset bring back the unmelted picture
//   smart                             choose settings from the picture's colours each time a
//                                     picture opens (also: element.smart(), or the Smart button)
//   melt                              melt once, visibly, as soon as a picture opens (Undo brings
//                                     the original back); with randomize, drips are longer
//   autoplay                          start playing as soon as a picture opens (not when the
//                                     visitor prefers reduced motion; ignored if melt is set)
//   max-size="1600"                   longest side pictures are scaled to, in pixels
//
// Loading this file also gives the melting functions without the app (meltImage, meltImg,
// restoreImg...): import them from it, or use window.PixelMelter. See api.ts.
//
// It looks like a Windows 98 window. Styling from the page, CSS variables on the element:
//   --pm-font, --pm-font-size (12px), --pm-face (#c0c0c0), --pm-hilight, --pm-light,
//   --pm-shade, --pm-dark (the four bevel colours), --pm-field (white inputs), --pm-text,
//   --pm-select (navy: progress, sliders, drip), --pm-title, --pm-title-2 (title bar
//   gradient), --pm-workspace (grey behind the picture), --pm-desktop (teal, fullscreen)
// and parts, for pixel-melter::part(name):
//   frame, titlebar, actions, stage, picture, panel, group, heading, button,
//   button-primary, range, select, statusbar, status
import css from './style.css?inline';
import {
  compileFilter,
  DEFAULT_SETTINGS,
  DIRECTIONS,
  directionStep,
  filterCoverage,
  makeRandom,
  melt,
  type Direction,
  type MeltSettings,
  type PixelFilter,
} from '../core/melt.ts';
import { randomSettings, smartSettings } from '../core/presets.ts';
import { meltPixels, parseRecipe, type MeltOptions } from '../core/recipe.ts';
import { loadPicture, rasterize, type Drawable } from './api.ts';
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
  format: (a: number, b: number, s: MeltSettings) => string;
}

const RANGES: RangeSpec[] = [
  {
    key: 'drip',
    label: 'Length',
    min: 0,
    max: 50,
    step: 0.5,
    scale: 100,
    format: (a, b, s) => `${fmt(Math.min(a, b))}–${fmt(Math.max(a, b))}% of ${sideName(s.direction)}`,
  },
  {
    key: 'hue',
    label: 'Hue',
    min: 0,
    max: 360,
    step: 1,
    wraps: true,
    format: (a, b) =>
      (a <= 0 && b >= 360) || a === b + 360 ? 'all' : a > b ? `${a}°–360°, 0°–${b}°` : `${a}°–${b}°`,
  },
  {
    key: 'sat',
    label: 'Saturation',
    min: 0,
    max: 100,
    step: 1,
    format: (a, b) => (Math.min(a, b) <= 0 && Math.max(a, b) >= 100 ? 'all' : `${Math.min(a, b)}–${Math.max(a, b)}%`),
  },
  {
    key: 'val',
    label: 'Brightness',
    min: 0,
    max: 100,
    step: 1,
    format: (a, b) => (Math.min(a, b) <= 0 && Math.max(a, b) >= 100 ? 'all' : `${Math.min(a, b)}–${Math.max(a, b)}%`),
  },
];

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
/** What drip lengths are measured against, for each direction. */
const sideName = (d?: Direction) => {
  const [dx, dy] = directionStep(d);
  return dx === 0 ? 'height' : dy === 0 ? 'width' : 'short side';
};

const ARROWS: Record<Direction, string> = {
  'up-left': '↖', up: '↑', 'up-right': '↗', left: '←', right: '→', 'down-left': '↙', down: '↓', 'down-right': '↘',
};
const DIRECTION_LABEL = (d: Direction) => d[0]!.toUpperCase() + d.slice(1).replace('-', ' and ');
const COMPASS = DIRECTIONS.map(
  (d) =>
    `<label class="dir" title="${DIRECTION_LABEL(d)}"><input type="radio" name="dir" value="${d}" aria-label="${DIRECTION_LABEL(d)}"><span aria-hidden="true">${ARROWS[d]}</span></label>`,
);
COMPASS.splice(4, 0, '<span class="dir-center" aria-hidden="true"></span>');

/** iPhones and iPads (which call themselves Macs) save shared pictures with "Save Image". */
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const SHARE_LABEL = IS_IOS ? 'Save to Photos...' : 'Share...';
const CAN_SHARE_FILES = (() => {
  try {
    return !!navigator.canShare?.({ files: [new File([new Uint8Array(1)], 'x.png', { type: 'image/png' })] });
  } catch {
    return false;
  }
})();

// 16×16 pixel-art icons, drawn with hard edges like the real thing.
const ICON_APP =
  '<svg viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><path fill="#ffff00" d="M1 1h14v6h-2v5h-2V9H9v6H7V8H5v3H3V7H1z"/><path fill="#ff0000" d="M1 1h14v2H1z"/><path fill="#000" d="M0 0h16v1H0zM0 1h1v7H0zM15 1h1v7h-1z"/></svg>';
const ICON_MAX =
  '<svg viewBox="0 0 9 9" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 0h9v9H0zM1 2v6h7V2z"/></svg>';
const ICON_RESTORE =
  '<svg viewBox="0 0 9 9" shape-rendering="crispEdges" aria-hidden="true"><path d="M2 0h7v6H7V2H2zM0 3h7v6H0zM1 5v3h5V5z"/></svg>';

const TEMPLATE = `
<div class="pm" part="frame">
  <div class="titlebar" part="titlebar">
    <span class="title-icon">${ICON_APP}</span>
    <span class="title">PixelMelter</span>
    <button type="button" class="tb-btn" data-act="fullscreen" title="Full screen" aria-label="Full screen" hidden>${ICON_MAX}</button>
  </div>

  <div class="actions" part="actions" role="toolbar" aria-label="Melting">
    <button type="button" part="button button-primary" class="btn primary" data-act="melt" data-needs-image title="Melt once (M)"><u>M</u>elt</button>
    <button type="button" part="button" class="btn" data-act="play" data-needs-image aria-pressed="false" title="Keep melting (P)"><u>P</u>lay</button>
    <span class="sep" aria-hidden="true"></span>
    <button type="button" part="button" class="btn" data-act="undo" data-needs-image title="Undo (Ctrl+Z)">Undo</button>
    <button type="button" part="button" class="btn" data-act="reset" data-needs-image title="Back to the original">Reset</button>
    <span class="sep" aria-hidden="true"></span>
    <button type="button" part="button" class="btn" data-act="shuffle" title="Random settings">Shuffle</button>
    <button type="button" part="button" class="btn" data-act="smart" data-needs-image title="Choose settings from the picture's colours">Smart</button>
  </div>

  <div class="stage" part="stage" tabindex="0" aria-label="Picture. Drop or paste a picture here.">
    <canvas class="view" part="picture" hidden></canvas>
    <div class="empty">
      <p>Drop a picture here, or paste one.</p>
      <div class="row center">
        <button type="button" part="button button-primary" class="btn primary" data-act="open">Open...</button>
        <button type="button" part="button" class="btn" data-act="sample">Sample</button>
      </div>
    </div>
    <div class="dropping" hidden>Drop to open</div>
  </div>

  <div class="panel" part="panel">
    <fieldset part="group">
      <legend part="heading">Drips</legend>
      <div class="direction">
        <span>Direction</span>
        <div class="compass" role="radiogroup" aria-label="Direction">${COMPASS.join('')}</div>
      </div>
      <div class="ranges" data-group="drip"></div>
      <label class="single" part="range">
        <span class="range-head"><span>Speed</span><output data-out="fps"></output></span>
        <input type="range" data-opt="fps" min="2" max="30" step="1" value="12">
      </label>
    </fieldset>

    <fieldset part="group">
      <legend part="heading">Melt only</legend>
      <div class="ranges" data-group="filters"></div>
      <div class="row between">
        <label class="check"><input type="checkbox" data-opt="mask"> Highlight</label>
        <button type="button" part="button" class="btn" data-act="filters-reset" disabled>All pixels</button>
      </div>
    </fieldset>

    <fieldset part="group">
      <legend part="heading">Save</legend>
      <div class="row">
        <button type="button" part="button" class="btn share" data-act="png-share" data-needs-image hidden title="Share, or save to your photos">${SHARE_LABEL}</button>
        <button type="button" part="button" class="btn" data-act="png" data-needs-image>Save PNG...</button>
        <button type="button" part="button" class="btn" data-act="open">Open...</button>
      </div>
      <div class="gif-opts">
        <label><span>Frames:</span>
          <select part="select" data-opt="frames"><option>24</option><option selected>45</option><option>90</option><option>150</option></select>
        </label>
        <label><span>Size:</span>
          <select part="select" data-opt="gif-size"><option value="320">Small</option><option value="480" selected>Medium</option><option value="720">Large</option></select>
        </label>
        <label class="check"><input type="checkbox" data-opt="boomerang" checked> Loop back and forth</label>
      </div>
      <button type="button" part="button" class="btn wide" data-act="gif" data-needs-image>Make GIF</button>
      <div class="progress" hidden><div class="progress-fill"></div></div>
      <figure class="gif-out" hidden>
        <div class="shot"><img alt="Animated GIF of the picture melting"></div>
        <figcaption></figcaption>
        <div class="row">
          <button type="button" part="button" class="btn" data-act="gif-save">Save GIF...</button>
          <button type="button" part="button" class="btn share" data-act="gif-share" hidden title="Share, or save to your photos">${SHARE_LABEL}</button>
        </div>
      </figure>
    </fieldset>
  </div>

  <div class="statusbar" part="statusbar">
    <p class="status" part="status" role="status" aria-live="polite">Ready</p>
    <p class="size"></p>
    <p class="coverage"></p>
  </div>
  <input type="file" accept="image/*" hidden>
</div>`;

export class PixelMelterElement extends HTMLElement {
  static observedAttributes = ['src', 'recipe'];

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

    this.canvas = this.$('canvas.view');
    this.ctx = this.canvas.getContext('2d')!;
    this.buildRanges();
    this.bind();
    this.drawDirection();
    this.updateButtons();
    this.showCoverage();
    const src = this.getAttribute('src');
    if (src) void this.loadUrl(src);
  }

  disconnectedCallback() {
    this.stop();
    this.cancelGif();
  }

  attributeChangedCallback(name: string, old: string | null, value: string | null) {
    // Loaded here once started; connecting loads the first one. A new recipe replays on src.
    if (!this.started || value === old) return;
    const src = this.getAttribute('src');
    if (src && (name === 'src' || name === 'recipe')) void this.loadUrl(src);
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
    el.querySelector('output')!.textContent = spec.format(va, vb, this.settings);
  }

  private settingsChanged(filterChanged: boolean) {
    if (filterChanged) this.filter = compileFilter(this.settings);
    this.$<HTMLButtonElement>('[data-act="filters-reset"]').disabled = this.filter === null;
    this.showCoverage();
  }

  /** Status bar: how much of the picture the filter lets melt. */
  private showCoverage() {
    this.$('.coverage').textContent =
      this.filter === null ? 'All pixels melt' : this.px ? `${Math.round(filterCoverage(this.px, this.filter) * 100)}% melts` : 'Some pixels melt';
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
      smart: () => this.smart(),
      'png-share': () => this.sharePng(),
      fullscreen: () => (document.fullscreenElement === this ? document.exitFullscreen() : this.requestFullscreen()),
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
      fpsOut.textContent = `${this.fps} per second`;
    };
    fps.addEventListener('input', readFps);
    readFps();

    this.$<HTMLInputElement>('[data-opt="mask"]').addEventListener('change', () => this.queuePaint());

    this.$('.compass').addEventListener('change', (e) => {
      this.settings.direction = (e.target as HTMLInputElement).value as Direction;
      this.drawRange(RANGES[0]!); // the drip label names the side it's measured on
    });
    this.$('[data-act="png-share"]').hidden = !CAN_SHARE_FILES;

    const full = this.$('[data-act="fullscreen"]');
    full.hidden = !document.fullscreenEnabled;
    document.addEventListener('fullscreenchange', () => {
      const on = document.fullscreenElement === this;
      full.innerHTML = on ? ICON_RESTORE : ICON_MAX;
      full.title = on ? 'Restore' : 'Full screen';
      full.setAttribute('aria-label', full.title);
    });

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
      else this.say('That is not a picture.');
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
    play.innerHTML = this.playing ? '<u>P</u>ause' : '<u>P</u>lay';
    this.$('.pm').classList.toggle('has-image', has);
  }

  private say(msg: string) {
    this.$('.status').textContent = msg || 'Ready';
  }

  // ---- Loading ------------------------------------------------------------

  private async loadBlob(blob: Blob) {
    const token = ++this.loadToken;
    this.say('Opening...');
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
      this.say('Could not open that picture. Try a JPEG, PNG, WebP or GIF.');
    }
  }

  /** Bumped on every load, so a slow earlier one can't replace a newer picture. */
  private loadToken = 0;

  /** Opens `src`, the same way meltImage() does, and replays the recipe if there is one. */
  private async loadUrl(url: string) {
    const token = ++this.loadToken;
    const rawRecipe = this.getAttribute('recipe');
    const recipe = rawRecipe ? parseRecipe(rawRecipe) : null;
    this.say('Opening...');
    try {
      const pic = await loadPicture(url);
      if (token !== this.loadToken) return void (pic instanceof ImageBitmap && pic.close());
      const u = new URL(url, location.href);
      // next/image URLs keep the real file name in ?url=.
      const path = u.searchParams.get('url') ?? u.pathname;
      const name = decodeURIComponent(path.split('/').pop() || 'picture');
      try {
        this.loadSource(pic, name, recipe ?? undefined);
      } finally {
        if (pic instanceof ImageBitmap) pic.close();
      }
      if (rawRecipe && !recipe) this.say('Ignored the recipe: it is not valid JSON');
    } catch {
      if (token === this.loadToken) this.say('Could not open that picture.');
    }
  }

  /**
   * Picks random drip and filter settings (keeping the direction), and moves the
   * sliders to match. With a picture open, tries until at least a quarter of it will melt.
   */
  randomize(): MeltSettings {
    this.applySettings(randomSettings(this.px, { once: this.hasAttribute('melt'), direction: this.settings.direction }));
    return structuredClone(this.settings);
  }

  /** Chooses settings from the picture's colours, and says why in the status bar. */
  smart(): MeltSettings | null {
    if (!this.px || !this.current) return null;
    const { settings, reason } = smartSettings(this.px, this.current.width, this.current.height);
    this.applySettings(settings);
    this.say(reason);
    return structuredClone(this.settings);
  }

  /** Uses these settings and moves every control to match. */
  private applySettings(next: MeltSettings) {
    this.settings = { ...DEFAULT_SETTINGS, ...next };
    for (const spec of RANGES) this.drawRange(spec);
    this.drawDirection();
    this.settingsChanged(true);
    this.queuePaint();
  }

  private drawDirection() {
    const d = this.settings.direction ?? 'down';
    for (const r of this.root.querySelectorAll<HTMLInputElement>('input[name="dir"]')) r.checked = r.value === d;
  }

  /**
   * Shows a new picture. Its pixels come from rasterize(), like meltImage()'s, so
   * a recipe melts exactly the same pixels here as there.
   */
  private loadSource(src: Drawable, name: string, recipe?: MeltOptions) {
    this.stop();
    const max = recipe?.maxSize ?? (Number(this.getAttribute('max-size')) || DEFAULT_MAX_SIZE);
    this.original = rasterize(src, max);
    const { width: w, height: h } = this.original;
    this.canvas.width = w;
    this.canvas.height = h;
    this.current = new ImageData(new Uint8ClampedArray(this.original.data), w, h);
    this.px = new Uint32Array(this.current.data.buffer);
    this.maskImage = null;
    this.undo = [];
    this.canvas.hidden = false;
    this.updateButtons();
    this.paint();
    this.say(name === 'sample' ? 'Ready' : name);
    this.$('.size').textContent = `${w} x ${h}`;
    this.showCoverage();
    if (recipe) {
      // Undo goes back to the picture as it was before the recipe.
      this.pushUndo();
      const { settings, reason } = meltPixels(this.px, w, h, recipe);
      this.applySettings(settings);
      this.paint();
      this.updateButtons();
      if (reason) this.say(reason);
      return;
    }
    if (this.hasAttribute('smart')) this.smart();
    else if (this.hasAttribute('randomize')) this.randomize();
    if (this.hasAttribute('melt')) this.meltOnce(true);
    else if (this.hasAttribute('autoplay') && !matchMedia('(prefers-reduced-motion: reduce)').matches) this.play();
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
    this.say('Back to the original');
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
    this.showCoverage();
    if (!masking) {
      this.ctx.putImageData(cur, 0, 0);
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
    const bar = this.$('.progress');
    const fill = this.$('.progress-fill');
    let worker: Worker;
    try {
      worker = new Worker(new URL('../core/gif.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      this.say('This browser cannot make GIFs here.');
      return;
    }
    this.gifWorker = worker;
    btn.textContent = 'Cancel';
    bar.hidden = false;
    fill.style.width = '0%';
    this.say('Making GIF...');
    const started = performance.now();

    worker.onmessage = (e: MessageEvent<GifMessage>) => {
      const m = e.data;
      if (m.type === 'progress') {
        fill.style.width = `${(m.done / m.total) * 100}%`;
        this.say(`Making GIF... frame ${m.done} of ${m.total}`);
        return;
      }
      this.cancelGif();
      if (m.type === 'error') {
        this.say(`Could not make the GIF: ${m.message}`);
        return;
      }
      this.showGif(new Blob([m.bytes as Uint8Array<ArrayBuffer>], { type: 'image/gif' }), width, height, performance.now() - started);
    };
    worker.onerror = () => {
      this.cancelGif();
      this.say('Could not make the GIF.');
    };
    const job: GifJob = { rgba: data, width, height, frames, fps: this.fps, boomerang, settings: this.settings };
    worker.postMessage(job, [data.buffer]);
  }

  private cancelGif() {
    if (!this.gifWorker) return;
    this.gifWorker.terminate();
    this.gifWorker = null;
    this.$('[data-act="gif"]').textContent = 'Make GIF';
    this.$('.progress').hidden = true;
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
      `${w} x ${h}, ${(blob.size / 1024).toFixed(0)} KB, ${(ms / 1000).toFixed(1)} sec`;
    const file = new File([blob], 'melted.gif', { type: 'image/gif' });
    this.$('[data-act="gif-share"]').hidden = !navigator.canShare?.({ files: [file] });
    this.say('GIF done');
    fig.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  private shareGif() {
    if (!this.gifBlob) return;
    this.share(new File([this.gifBlob], 'melted.gif', { type: 'image/gif' }));
  }

  /**
   * Opens the phone's share sheet, where "Save Image" (iOS) or Photos (Android)
   * puts it in the camera roll. The picture is made without waiting, because
   * phones only allow sharing straight after a tap.
   */
  private sharePng() {
    if (!this.current) return;
    const url = this.snapshot().toDataURL('image/png');
    const bin = atob(url.slice(url.indexOf(',') + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    this.share(new File([bytes], 'melted.png', { type: 'image/png' }));
  }

  private share(file: File) {
    navigator.share({ files: [file] }).then(
      () => this.say(IS_IOS ? 'Saved or shared' : 'Shared'),
      (e: unknown) => {
        // Cancelling is fine; anything else falls back to a download.
        if ((e as Error)?.name === 'AbortError') return;
        download(file, file.name, this.root);
      },
    );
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

export * from './api.ts';

if (!customElements.get('pixel-melter')) customElements.define('pixel-melter', PixelMelterElement);

declare global {
  interface HTMLElementTagNameMap {
    'pixel-melter': PixelMelterElement;
  }
}
