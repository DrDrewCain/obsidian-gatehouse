import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const DIST = 'dist';

const LAUNCHER_EXTERNALS = ['crypto', 'fs', 'fs/promises', 'net', 'os', 'path'];

const ALLOWED_EXTERNALS = {
  launcher: LAUNCHER_EXTERNALS,
  main: ['obsidian', ...LAUNCHER_EXTERNALS],
};

const BUNDLES_WITH_THREE = ['main'];
const THREE_IMPORTERS = 'src/brain/';

const DEMO_FILES = {
  main: ['src/brain/harness.ts', 'src/brain/sample.ts'],
};

const bareName = (specifier) => specifier.replace(/^node:/, '');

const bundleName = (metaPath) => basename(metaPath, '.meta.json');

const isOfThree = (input, pinned) => {
  const folder = `node_modules/.pnpm/three@${pinned}/node_modules/three/`;
  return input.startsWith(folder) && !input.slice(folder.length).includes('node_modules/');
};

const isAllowedInput = (name, input, pinned) => input.startsWith('src/') || (BUNDLES_WITH_THREE.includes(name) && isOfThree(input, pinned));

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

const metaFiles = async () => {
  const names = await readdir(DIST);
  return names.filter((name) => name.endsWith('.meta.json')).map((name) => join(DIST, name));
};

const outsideProblems = (metaPath, meta, pinned) =>
  Object.keys(meta.inputs)
    .filter((input) => !isAllowedInput(bundleName(metaPath), input, pinned))
    .map((input) => `${metaPath}: bundled input outside src/: ${input}`);

const threeProblems = (metaPath, meta, pinned) =>
  Object.entries(meta.inputs)
    .filter(([file, { imports }]) => !file.startsWith(THREE_IMPORTERS) && !isOfThree(file, pinned) && imports.some(({ path }) => isOfThree(path, pinned)))
    .map(([file]) => `${metaPath}: ${file} imports three, which only ${THREE_IMPORTERS} may`);

const demoProblems = (metaPath, meta) =>
  (DEMO_FILES[bundleName(metaPath)] ?? [])
    .filter((input) => input in meta.inputs)
    .map((input) => `${metaPath}: holds ${input}, which belongs to the demo page`);

const externalImports = (meta) => {
  const found = [];
  for (const [file, entry] of [...Object.entries(meta.inputs), ...Object.entries(meta.outputs)]) {
    for (const item of entry.imports) {
      if (item.external === true) found.push({ file, module: item.path });
    }
  }
  return found;
};

const importProblems = (metaPath, meta) => {
  const allowed = ALLOWED_EXTERNALS[bundleName(metaPath)];
  if (allowed === undefined) return [`${metaPath}: no import list for bundle ${bundleName(metaPath)}`];
  return externalImports(meta)
    .filter(({ module }) => !allowed.includes(bareName(module)))
    .map(({ file, module }) => `${metaPath}: ${file} imports ${module}, which is not on the list`);
};

export const bundleProblems = (metaPath, meta, pinnedThree) => [...outsideProblems(metaPath, meta, pinnedThree), ...threeProblems(metaPath, meta, pinnedThree), ...demoProblems(metaPath, meta), ...importProblems(metaPath, meta)];

const missingBundles = (metas) => {
  const built = metas.map(bundleName);
  return Object.keys(ALLOWED_EXTERNALS).filter((name) => !built.includes(name));
};

const main = async () => {
  const failures = [];
  const metas = await metaFiles();
  const { dependencies = {}, devDependencies = {} } = await readJson('package.json');
  for (const name of missingBundles(metas)) failures.push(`no metafile for bundle ${name} in ${DIST}`);
  for (const metaPath of metas) failures.push(...bundleProblems(metaPath, await readJson(metaPath), devDependencies.three));
  for (const name of Object.keys(dependencies)) {
    failures.push(`package.json: dependencies must be empty, found ${name}`);
  }
  if (failures.length === 0) return;
  console.error(failures.join('\n'));
  process.exitCode = 1;
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
