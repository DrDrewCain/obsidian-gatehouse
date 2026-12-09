import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const targets = [{ entry: 'src/launcher/main.ts', name: 'launcher' }];

const buildTarget = async ({ entry, name }) => {
  const result = await build({
    entryPoints: [entry],
    outfile: `dist/${name}.js`,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    minify: false,
    sourcemap: false,
    metafile: true,
    logLevel: 'warning',
  });
  await writeFile(`dist/${name}.meta.json`, JSON.stringify(result.metafile, null, 2));
};

export const buildAll = async () => {
  await mkdir('dist', { recursive: true });
  for (const target of targets) {
    await buildTarget(target);
  }
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildAll();
}
