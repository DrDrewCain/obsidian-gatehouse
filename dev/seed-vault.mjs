import { mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const USAGE = 'usage: node dev/seed-vault.mjs <absolute folder>';
const NOTES_ALLOWED = 20;
const APP_FOLDER = '.obsidian';
const LESSONS_FOLDER = 'Lessons';
const MARKER = '.gatehouse-sample-vault';
const MARKER_TEXT = 'The Gatehouse sample script made this folder and may write sample notes into it.\n';
const OPENED = 'The folder is a vault that the app has opened.';
const INSIDE = 'The folder is inside a vault.';
const HOLDS_LINK = 'The folder holds a link to another place.';
const NOT_OURS = 'The folder is not empty, and this script did not make it.';
const TOO_MANY = `The folder holds more than ${NOTES_ALLOWED} Markdown files.`;

const fromHere = (path) => fileURLToPath(new URL(path, import.meta.url));

const loadSample = async () => {
  await build({ entryPoints: [fromHere('../src/brain/sample.ts')], outfile: fromHere('./dist/sample.mjs'), bundle: true, format: 'esm', platform: 'node', logLevel: 'warning' });
  const { sampleVault } = await import('./dist/sample.mjs');
  return sampleVault();
};

const isMissing = (error) => error.code === 'ENOENT';

const orWhenMissing = async (action, fallback) => {
  try {
    return await action;
  } catch (error) {
    if (isMissing(error)) return fallback;
    throw error;
  }
};

const exists = async (path) => (await orWhenMissing(stat(path), null)) !== null;

const nearestReal = async (path) => (await orWhenMissing(realpath(path), null)) ?? nearestReal(dirname(path));

const isInVault = async (folder) => {
  if (await exists(join(folder, APP_FOLDER))) return true;
  return dirname(folder) !== folder && isInVault(dirname(folder));
};

const isInsideVault = async (folder) => {
  if (await exists(folder)) return isInVault(dirname(await realpath(folder)));
  return isInVault(await nearestReal(folder));
};

const refusalFor = async (folder) => {
  if (await exists(join(folder, APP_FOLDER, 'workspace.json'))) return OPENED;
  if (await isInsideVault(folder)) return INSIDE;
  const entries = await orWhenMissing(readdir(folder, { recursive: true, withFileTypes: true }), []);
  const appFolder = join(folder, APP_FOLDER);
  const isOfTheApp = ({ parentPath }) => parentPath === appFolder || parentPath.startsWith(`${appFolder}/`);
  if (entries.some((entry) => entry.isSymbolicLink() && !isOfTheApp(entry))) return HOLDS_LINK;
  const notes = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'));
  if (notes.length > NOTES_ALLOWED) return TOO_MANY;
  const isOurs = entries.some((entry) => entry.isFile() && entry.name === MARKER && entry.parentPath === folder);
  return entries.length === 0 || isOurs ? null : NOT_OURS;
};

const targetOf = (path) => path.replace(/\.md$/u, '');

const titleOf = (path) => targetOf(path).split('/').at(-1);

const textOf = (path, links) => {
  const lines = links.map((to) => `- [[${targetOf(to)}|${titleOf(to)}]]`);
  return [`# ${titleOf(path)}`, '', 'A sample note.', ...(lines.length === 0 ? [] : ['', ...lines]), ''].join('\n');
};

const notesOf = ({ nodes, links }) => {
  const targets = new Map(nodes.filter(({ kind }) => kind === 'note').map(({ id }) => [id, new Set()]));
  for (const { from, to } of links) if (targets.has(from) && targets.has(to)) targets.get(from).add(to);
  return [...targets].map(([path, to]) => ({ path, text: textOf(path, [...to]) }));
};

const writeNew = async (file, text) => {
  try {
    await writeFile(file, text, { flag: 'wx' });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
};

export const seedVault = async (folder, sample) => {
  const refusal = await refusalFor(folder);
  if (refusal !== null) return { refusal };
  const notes = notesOf(sample);
  await mkdir(join(folder, LESSONS_FOLDER), { recursive: true });
  await writeNew(join(folder, MARKER), MARKER_TEXT);
  let written = 0;
  for (const { path, text } of notes) {
    const file = join(folder, path);
    await mkdir(dirname(file), { recursive: true });
    if (await writeNew(file, text)) written += 1;
  }
  return { refusal: null, written, kept: notes.length - written };
};

const main = async () => {
  const [folder, ...others] = process.argv.slice(2);
  if (folder === undefined || others.length > 0 || !isAbsolute(folder)) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const seeded = await seedVault(folder, await loadSample());
  if (seeded.refusal !== null) {
    console.error(`${seeded.refusal} Nothing was written.`);
    process.exitCode = 1;
    return;
  }
  console.log(`${seeded.written} notes written, ${seeded.kept} files left as they were`);
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
