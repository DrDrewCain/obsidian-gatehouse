import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const DIST = 'dist';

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

const declaredDependencies = async () => {
  const pkg = await readJson('package.json');
  return Object.keys(pkg.dependencies ?? {});
};

const main = async () => {
  const failures = [];
  const metas = await metaFiles();
  if (metas.length === 0) failures.push(`no metafiles found in ${DIST}`);
  for (const metaPath of metas) {
    for (const input of await offendingInputs(metaPath)) {
      failures.push(`${metaPath}: bundled input outside src/: ${input}`);
    }
  }
  for (const name of await declaredDependencies()) {
    failures.push(`package.json: dependencies must be empty, found ${name}`);
  }
  if (failures.length === 0) return;
  console.error(failures.join('\n'));
  process.exitCode = 1;
};

await main();
