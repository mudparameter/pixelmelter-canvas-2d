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
| `autoplay`  | off     | Start melting as soon as a picture opens (skipped with reduced motion) |
| `theme`     | `light` | `light`, `dark`, or `auto` (follow the OS) |
| `max-size`  | `1600`  | Pictures are scaled so their longest side is at most this |

```html
<pixel-melter src="/images/foo.jpg" randomize autoplay></pixel-melter>
```

`element.randomize()` does the same as the "shuffle settings" button.

### Styling

CSS variables on the element: `--pm-font`, `--pm-font-size` (15px), `--pm-bg`,
`--pm-surface`, `--pm-fg`, `--pm-muted`, `--pm-line`, `--pm-accent`,
`--pm-accent-fg`, `--pm-control` (sliders and checkboxes; defaults to the accent),
`--pm-radius` (frame, buttons, inputs), `--pm-shadow`, `--pm-bar-shadow`,
`--pm-thumb-radius`.

Parts, for `pixel-melter::part(name)`: `frame`, `stage`, `picture`, `actions`,
`status`, `panel`, `heading`, `button`, `button-primary`, `range`, `select`, `link`.

```css
pixel-melter { --pm-radius: 0; --pm-shadow: none; --pm-control: #000080; }
pixel-melter::part(button) { border: 2px solid; border-color: #fff #404040 #404040 #fff; }
```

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
