/**
 * Bouwt het Electron-hoofdproces (desktop/main.ts + de bridge) tot één bestand met esbuild.
 * `npm run desktop` doet dit en start de app.
 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

await build({
  entryPoints: [here('./main.ts')],
  outfile: here('./dist/main.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // electron komt van de runtime; bufferutil/utf-8-validate zijn optionele extra's van ws.
  external: ['electron', 'bufferutil', 'utf-8-validate'],
  // Gebundelde CommonJS (ws) gebruikt require; geef ESM er een.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
console.log('desktop/dist/main.mjs gebouwd');
