# pixelmelter

Melt the pixels of any picture, then save it as a PNG or an animated GIF.
Everything runs in the browser; nothing is uploaded.

## Running it

```sh
npm install
npm run dev        # http://127.0.0.1:5180, reloads as you edit
npm test           # the melting algorithm
npm run typecheck
```

## Putting it on a website

```sh
npm run build:web  # → out/web/
```

Copy everything in `out/web/` to a folder on your site (any path works), then:

```html
<script type="module" src="/apps/pixelmelter/pixelmelter.js"></script>
<pixel-melter></pixel-melter>
```

`pixelmelter.js` always has that name; the GIF worker sits beside it in `assets/`
and is found relative to the script, so keep the folder together and serve it
from the same origin as the page. `out/web/index.html` is a standalone page you
can skip copying.

The element runs in a shadow root, so it and the page can't break each other's
styles. It adapts to the width it's given (stacked on phones, picture + sidebar
when wider than 780px).

| Attribute   | Default | |
|-------------|---------|---|
| `src`       |         | A picture URL to open (on load, and again whenever it changes) |
| `randomize` | off     | Pick random settings that are sure to visibly melt whenever a picture opens |
| `smart`     | off     | Choose settings from the picture's colours whenever a picture opens |
| `melt`      | off     | Melt once, visibly, when a picture opens (Undo brings the original back) |
| `autoplay`  | off     | Keep melting once a picture opens (skipped with reduced motion, or if `melt` is set) |
| `max-size`  | `1600`  | Pictures are scaled so their longest side is at most this |

```html
<pixel-melter src="/images/foo.jpg" randomize melt></pixel-melter>
```

`element.randomize()` and `element.smart()` do the same as the Shuffle and
Smart buttons. Smart looks at the picture's colours and melts one clear part of
it (its main colour, or else the highlights or shadows), away from where that
part sits; the status bar says what it picked.

Pictures can melt in eight directions (the compass in the Drips box). On phones
and tablets that can share files, a Share button (iOS: "Save to Photos...")
opens the share sheet, where "Save Image" puts the picture in the camera roll.

## Melting pictures from code (no app)

`pixelmelter-core.js` (about 3 KB gzipped) melts pictures without the app, for
example every picture in a collage when the page opens. `meltImg` changes an
`<img>` in place: it keeps its size, classes and styles.

```html
<script type="module">
  import { meltImg } from '/apps/pixel-melter/pixelmelter-core.js';
  for (const img of document.querySelectorAll('.collage img')) {
    meltImg(img, { smart: true });          // or { randomize: true }, or { settings: {...} }
  }
</script>
```

Loading either script also sets `window.PixelMelter`, and `pixelmelter.js`
exports the same functions.

| Function | |
|---|---|
| `meltImg(img, options)` | Melts an `<img>` in place; resolves to `{ canvas, settings, reason }`. Calling it again starts from the original. |
| `restoreImg(img)` | Puts the original picture back. |
| `meltImage(source, options)` | Melts a URL, Blob, `<img>`, canvas or ImageBitmap; resolves to `{ canvas, settings, reason }` without touching the page. |
| `smartSettings(pixels, width, height)` / `randomSettings(pixels?, options)` | Just the settings. |

Options: `steps` (default 1), `smart`, `randomize`, `direction` (`up`, `down`,
`left`, `right`, `up-left`, `up-right`, `down-left`, `down-right`), `settings`
(`{ drip: [min, max], hue: [from, to], sat: [lo, hi], val: [lo, hi], direction }`,
drips as fractions of the picture's length in that direction), `maxSize`
(default 1600), `seed`; for `meltImg` also `type` and `quality` of the melted
picture. Pictures from other sites need CORS headers, or the browser won't let
them be read.

### Styling

It looks like a Windows 98 window out of the box. To adjust it from the page,
set CSS variables on the element: `--pm-font`, `--pm-font-size` (12px),
`--pm-face` (#c0c0c0), the bevel colours `--pm-hilight`, `--pm-light`,
`--pm-shade`, `--pm-dark`, plus `--pm-field` (input backgrounds), `--pm-text`,
`--pm-select` (navy highlights), `--pm-title` / `--pm-title-2` (title bar
gradient), `--pm-workspace` (grey behind the picture) and `--pm-desktop` (teal,
behind the window in full screen).

Parts, for `pixel-melter::part(name)`: `frame`, `titlebar`, `actions`, `stage`,
`picture`, `panel`, `group`, `heading`, `button`, `button-primary`, `range`,
`select`, `statusbar`, `status`.

## Hosting the app by itself

`npm run build && npm start` serves `out/web` with Express (on Heroku this
happens automatically on deploy).

## How it works

`src/core/melt.ts` walks down each column of pixels. When a pixel passes the
colour filter, it's copied over a random number of pixels below it (the drip),
and the walk continues under the drip. Running that again and again makes the
picture melt. GIFs are made in a web worker (`src/core/gif.worker.ts`) with
[gifenc](https://github.com/mattdesl/gifenc); because melting never creates new
colours, the palette is worked out once from the first frame and reused.
