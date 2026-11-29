import { defineConfig } from 'vite';

export default defineConfig({
  root: '.',
  base: process.env.VITE_BASE ?? '/',
  build: {
    outDir: 'dist',
    target: 'es2020',
  },
  optimizeDeps: {
    // Pre-bundle libredwg-web in dev. The app always loads its own vendored copy of the
    // wasm (src/dwg/libredwg.ts), so the build must emit exactly one .wasm asset.
    include: ['clipper-lib', 'dxf-parser', 'localforage', '@mlightcad/libredwg-web'],
  },
});
