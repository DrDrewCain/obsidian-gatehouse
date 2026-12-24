import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const fromHere = (path) => fileURLToPath(new URL(path, import.meta.url));
const outfile = fromHere('./dist/brain.js');

await build({
  entryPoints: [fromHere('../src/brain/harness.ts')],
  outfile,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome128',
  minify: true,
  legalComments: 'inline',
  sourcemap: false,
  logLevel: 'warning',
});

const { size } = await stat(outfile);
console.log(`${outfile} ${(size / 1024).toFixed(0)} KB`);
