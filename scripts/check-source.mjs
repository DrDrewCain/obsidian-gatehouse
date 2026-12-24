import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE = 'src';
const SKIPPED_NAMES = ['.DS_Store'];
const SUPPRESSION_WORDS = ['eslint-disable', 'oxlint-disable', '@ts-ignore', '@ts-expect-error', '@ts-nocheck'];

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
};

const coveredFileCount = (text) => {
  try {
    const count = JSON.parse(text).number_of_files;
    return typeof count === 'number' ? count : undefined;
  } catch {
    return undefined;
  }
};

const walk = async (directory) => {
  const files = [];
  const problems = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      const inner = await walk(path);
      files.push(...inner.files);
      problems.push(...inner.problems);
    } else if (entry.isFile() && SKIPPED_NAMES.includes(entry.name)) {
      continue;
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(path);
    } else {
      problems.push(`${path}: not a directory or a .ts file`);
    }
  }
  return { files, problems };
};

const DECLARE_WORD = /\bdeclare\b/;

const declareProblems = (path, text) =>
  !path.endsWith('.d.ts') && DECLARE_WORD.test(text) ? [`${path}: contains declare`] : [];

const THREE_HOME = join(SOURCE, 'brain', '/');
const THREE_IMPORT = /\b(?:from|import|require)\s*\(?\s*(['"`])three(?:\/[^'"`]*)?\1/;

const threeProblems = (path, text) =>
  !path.startsWith(THREE_HOME) && THREE_IMPORT.test(text) ? [`${path}: imports three outside src/brain/`] : [];

const DYNAMIC_IMPORT = /\bimport\s*\(/;

const dynamicImportProblems = (path, text) => (DYNAMIC_IMPORT.test(text) ? [`${path}: contains a dynamic import`] : []);

const SOCKET_CALL_WITHOUT_PATH = /(?:\bcreateConnection|\.connect|\.listen)\s*\((?!\s*\{\s*path\b)/;

const socketProblems = (path, text) =>
  SOCKET_CALL_WITHOUT_PATH.test(text) ? [`${path}: gives a socket call something other than { path }`] : [];

const LAUNCHER_HOME = join(SOURCE, 'launcher', '/');
const TIMER_METHOD_CALL = /\.(?:unref|refresh|hasRef)\s*\(/;

const timerProblems = (path, text) =>
  !path.startsWith(LAUNCHER_HOME) && TIMER_METHOD_CALL.test(text) ? [`${path}: calls a timer method that Obsidian's timers do not have`] : [];

export const sourceProblems = (path, text) => {
  const lowered = text.toLowerCase();
  const suppressions = SUPPRESSION_WORDS.filter((word) => lowered.includes(word)).map((word) => `${path}: contains ${word}`);
  return [...suppressions, ...declareProblems(path, text), ...threeProblems(path, text), ...dynamicImportProblems(path, text), ...socketProblems(path, text), ...timerProblems(path, text)];
};

const main = async () => {
  const { files, problems } = await walk(SOURCE);
  for (const path of files) problems.push(...sourceProblems(path, await readFile(path, 'utf8')));
  const covered = coveredFileCount(await readStdin());
  if (covered === undefined) problems.push('lint report has no file count');
  else if (covered !== files.length) problems.push(`lint covered ${covered} files but ${SOURCE}/ holds ${files.length}`);
  if (problems.length === 0) return;
  console.error(problems.join('\n'));
  process.exitCode = 1;
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
