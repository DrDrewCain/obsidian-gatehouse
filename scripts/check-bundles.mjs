import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const DIST = 'dist';

const LAUNCHER_EXTERNALS = ['crypto', 'fs', 'fs/promises', 'net', 'os', 'path'];

const ALLOWED_EXTERNALS = {
  launcher: LAUNCHER_EXTERNALS,
  main: ['obsidian', ...LAUNCHER_EXTERNALS],
};

const ALLOWED_PACKAGE_FILES = {
  main: /^node_modules\/(?:\.pnpm\/three@[^/]+\/node_modules\/)?three\/(?!.*node_modules\/)/,
};

const DEMO_FILES = {
  main: ['src/brain/harness.ts', 'src/brain/sample.ts'],
};

const bareName = (specifier) => specifier.replace(/^node:/, '');

const bundleName = (metaPath) => basename(metaPath, '.meta.json');

const isAllowedInput = (name, input) => input.startsWith('src/') || ALLOWED_PACKAGE_FILES[name]?.test(input) === true;

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

const metaFiles = async () => {
  const names = await readdir(DIST);
  return names.filter((name) => name.endsWith('.meta.json')).map((name) => join(DIST, name));
};

const outsideProblems = (metaPath, meta) =>
  Object.keys(meta.inputs)
    .filter((input) => !isAllowedInput(bundleName(metaPath), input))
    .map((input) => `${metaPath}: bundled input outside src/: ${input}`);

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

export const bundleProblems = (metaPath, meta) => [...outsideProblems(metaPath, meta), ...demoProblems(metaPath, meta), ...importProblems(metaPath, meta)];

const missingBundles = (metas) => {
  const built = metas.map(bundleName);
  return Object.keys(ALLOWED_EXTERNALS).filter((name) => !built.includes(name));
};

const declaredDependencies = async () => {
  const pkg = await readJson('package.json');
  return Object.keys(pkg.dependencies ?? {});
};

const main = async () => {
  const failures = [];
  const metas = await metaFiles();
  for (const name of missingBundles(metas)) failures.push(`no metafile for bundle ${name} in ${DIST}`);
  for (const metaPath of metas) failures.push(...bundleProblems(metaPath, await readJson(metaPath)));
  for (const name of await declaredDependencies()) {
    failures.push(`package.json: dependencies must be empty, found ${name}`);
  }
  if (failures.length === 0) return;
  console.error(failures.join('\n'));
  process.exitCode = 1;
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
