// The dashboard's page, built into dist/ as the Y1 serves it: index.html, app.js and app.css, with
// no other files (the Y1's server stamps those three names, shell/dashboard_server.cpp), plus .gz
// copies it sends to browsers that take them. `npm run dev` serves it on the Mac with /api, /lang and
// /fonts passed to a Rondo: RONDO=http://<its address>:8080 (default: adb forward tcp:18080 tcp:8080).
import { gzipSync } from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';
import solid from '@solidjs/vite-plugin';

const rondo = process.env.RONDO || 'http://127.0.0.1:18080';

// index.html as the Y1 expects it: <html lang="en">, href="app.css", src="app.js" (no ./ or /), and
// each file's gzip beside it
function asTheY1ServesIt(): Plugin {
  return {
    name: 'rondo-y1',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml: (html) =>
      html
        .replace(/<script type="module" crossorigin src="[^"]*app\.js"><\/script>/, '<script type="module" src="app.js"></script>')
        .replace(/<link rel="stylesheet" crossorigin href="[^"]*app\.css">/, '<link rel="stylesheet" href="app.css">'),
    generateBundle(_, bundle) {
      for (const [name, file] of Object.entries(bundle)) {
        if (name.endsWith('.html')) continue;  // the Y1 stamps index.html as it sends it
        const text = file.type === 'chunk' ? file.code : file.source;
        this.emitFile({ type: 'asset', fileName: `${name}.gz`, source: gzipSync(typeof text === 'string' ? Buffer.from(text) : Buffer.from(text), { level: 9 }) });
      }
    },
  };
}

export default defineConfig({
  plugins: [solid(), asTheY1ServesIt()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    cssCodeSplit: false,
    modulePreload: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: { entryFileNames: 'app.js', assetFileNames: 'app.css', inlineDynamicImports: true },
    },
  },
  server: {
    port: 5173,
    proxy: { '/api': rondo, '/lang': rondo, '/fonts': rondo },
  },
});
