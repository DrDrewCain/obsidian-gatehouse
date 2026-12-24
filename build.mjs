import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const LAUNCHER = 'dist/launcher.js';
const PLUGIN = 'main.js';

const writeWhole = async (file, name, contents) => {
  const temporary = `dist/${name}.${process.pid}.tmp`;
  await writeFile(temporary, contents);
  await rename(temporary, file);
};

const buildTarget = async ({ entry, name, outfile, target, external = [], define = {} }) => {
  const result = await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target,
    external,
    define,
    minify: false,
    sourcemap: false,
    metafile: true,
    write: false,
    logLevel: 'warning',
  });
  const [bundle] = result.outputFiles;
  await writeWhole(outfile, name, bundle.contents);
  await writeFile(`dist/${name}.meta.json`, JSON.stringify(result.metafile, null, 2));
  return bundle.text;
};

const manifestVersion = async () => JSON.parse(await readFile('manifest.json', 'utf8')).version;

export const buildAll = async () => {
  await mkdir('dist', { recursive: true });
  const version = { GATEHOUSE_VERSION: JSON.stringify(await manifestVersion()) };
  const launcherSource = await buildTarget({ entry: 'src/launcher/main.ts', name: 'launcher', outfile: LAUNCHER, target: 'node22', define: version });
  await buildTarget({
    entry: 'src/plugin/main.ts',
    name: 'main',
    outfile: PLUGIN,
    target: 'es2022',
    external: ['obsidian', 'electron'],
    define: {
      GATEHOUSE_LAUNCHER_SOURCE: JSON.stringify(launcherSource),
      ...version,
    },
  });
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildAll();
}
