import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { fileURLToPath } from 'node:url';

const page = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Twee apps uit één codebasis: de monitor-app op / en de admin op /admin.
// Dev: `npm run web:dev` met de bridge op :8080. Build: `npm run web:build` → web/dist,
// die de bridge zelf serveert.
export default defineConfig({
  root: 'web',
  plugins: [preact()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: { input: { monitor: page('web/index.html'), admin: page('web/admin/index.html') } },
  },
  server: {
    proxy: {
      '/ws': { target: 'ws://localhost:8080', ws: true },
      '/health': 'http://localhost:8080',
    },
  },
});
