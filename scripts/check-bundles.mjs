import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const DIST = 'dist';

const LAUNCHER_EXTERNALS = ['crypto', 'fs', 'fs/promises', 'net', 'os', 'path'];

const ALLOWED_EXTERNALS = {
  launcher: LAUNCHER_EXTERNALS,
  main: ['obsidian', ...LAUNCHER_EXTERNALS],
};

const bareName = (specifier) => specifier.replace(/^node:/, '');

const bundleName = (metaPath) => basename(metaPath, '.meta.json');

const outsideSource = (inputPath) => !inputPath.startsWith('src/');

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

const metaFiles = async () => {
  const names = await readdir(DIST);
  return names.filter((name) => name.endsWith('.meta.json')).map((name) => join(DIST, name));
};

const offendingInputs = async (metaPath) => {
  const meta = await readJson(metaPath);
  return Object.keys(meta.inputs).filter(outsideSource);
};

const externalImports = (meta) => {
  const found = [];
  for (const [file, entry] of [...Object.entries(meta.inputs), ...Object.entries(meta.outputs)]) {
    for (const item of entry.imports) {
      if (item.external === true) found.push({ file, module: item.path });
    }
  }
  return found;
};

const unlistedImports = async (metaPath) => {
  const allowed = ALLOWED_EXTERNALS[bundleName(metaPath)];
  if (allowed === undefined) return [`${metaPath}: no import list for bundle ${bundleName(metaPath)}`];
  const meta = await readJson(metaPath);
  return externalImports(meta)
    .filter(({ module }) => !allowed.includes(bareName(module)))
    .map(({ file, module }) => `${metaPath}: ${file} imports ${module}, which is not on the list`);
};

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
  for (const metaPath of metas) {
    for (const input of await offendingInputs(metaPath)) {
      failures.push(`${metaPath}: bundled input outside src/: ${input}`);
    }
  }
  for (const metaPath of metas) failures.push(...(await unlistedImports(metaPath)));
  for (const name of await declaredDependencies()) {
    failures.push(`package.json: dependencies must be empty, found ${name}`);
  }
  if (failures.length === 0) return;
  console.error(failures.join('\n'));
  process.exitCode = 1;
};

await main();
