/**
 * Bundelt de bridge (src/bridge/main.ts) tot één ESM-bestand voor in de macOS-app.
 *   node macos/bundle-bridge.ts <uitvoerbestand>
 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const out = process.argv[2];
if (!out) throw new Error('gebruik: node macos/bundle-bridge.ts <uitvoer.mjs>');

await build({
  entryPoints: [fileURLToPath(new URL('../src/bridge/main.ts', import.meta.url))],
  outfile: out,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['bufferutil', 'utf-8-validate'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
