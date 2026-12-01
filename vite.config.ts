// The website build: a folder of static files to put on any web server, under
// any path. Pages load pixelmelter.js and use the <pixel-melter> element, or
// load pixelmelter-core.js to melt pictures from code without the app;
// index.html is a ready page with just the app on it.
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/web',
  // Relative, so the folder works wherever it is put.
  base: './',
  publicDir: false,
  server: { host: '127.0.0.1', port: 5180 },
  preview: { host: '127.0.0.1', port: 5180 },
  worker: { format: 'es' },
  build: {
    outDir: resolve('out/web'),
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      // Keep each entry's exports, so pages can import { meltImg } from them.
      preserveEntrySignatures: 'exports-only',
      input: {
        index: resolve('src/web/index.html'),
        pixelmelter: resolve('src/web/element.ts'),
        'pixelmelter-core': resolve('src/web/core.ts'),
      },
      // Names that stay the same, for pages to load; everything else is hashed.
      output: {
        entryFileNames: (c) => (c.name.startsWith('pixelmelter') ? '[name].js' : 'assets/[name]-[hash].js'),
      },
    },
  },
});
