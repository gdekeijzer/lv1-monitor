import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// Dev: `npm run web:dev` met de bridge op :8080. Build: `npm run web:build` → web/dist,
// die de bridge zelf serveert.
export default defineConfig({
  root: 'web',
  plugins: [preact()],
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  server: {
    proxy: {
      '/ws': { target: 'ws://localhost:8080', ws: true },
      '/health': 'http://localhost:8080',
    },
  },
});
