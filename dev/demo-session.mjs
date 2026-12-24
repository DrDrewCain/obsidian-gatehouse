import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const USAGE = 'usage: node dev/demo-session.mjs <absolute vault path> [--two | --lessons]';
const PAUSE_MS = 1500;
const CODE = /^[A-Z]+(?:_[A-Z]+)*(?=\W)/u;
const FIRST_CLIENT = 'demo-agent';
const SECOND_CLIENT = 'second-demo-agent';
const FLAGS = ['--two', '--lessons'];
const FIXED_NOTES = { first: 'Notes/Welcome.md', second: 'Notes/Plan.md', heading: 'Today' };
const SEEDED_NOTES = { first: 'Projects/Harbour, decisions.md', second: 'Projects/Harbour, plan.md' };
const RECALL = ['recall_lessons', { query: 'dates titles' }];
const LESSONS = [
  { title: 'Put dates in titles', statement: 'Notes with dates in their titles sort well and are found again.' },
  { title: 'Keep dates out of the text', statement: 'Dates buried in the text of notes are not found again; titles are.' },
];

const firstText = (result) => result.content.find((block) => block.type === 'text')?.text ?? '';

const outcomeOf = (result) => {
  if (result.isError !== true) return 'worked';
  const code = CODE.exec(firstText(result))?.[0];
  return code === undefined || code.length < 4 ? 'did not work' : `did not work (${code})`;
};

const callTool = async (client, name, args) => {
  const result = await client.callTool({ name, arguments: args });
  console.log(`${name}: ${outcomeOf(result)}`);
  return result;
};

const levelOf = (result) => (result.isError === true ? 'unknown' : JSON.parse(firstText(result)).level);

const notesFor = (vaultPath) => {
  const holds = ({ first, second }) => [first, second].every((path) => existsSync(join(vaultPath, path)));
  return !holds(FIXED_NOTES) && holds(SEEDED_NOTES) ? SEEDED_NOTES : FIXED_NOTES;
};

const readingOf = ({ first, second, heading }) => [
  ['list_notes', {}],
  ['search_notes', { query: 'idea' }],
  ['read_note', { path: first }],
  ['read_note', { path: second, ...(heading === undefined ? {} : { heading }) }],
];

const editingOf = ({ second }) => [['append_to_note', { path: second, content: '\n- A line from the demo session.\n' }]];

const callAfterPause = async (client, [tool, args]) => {
  await wait(PAUSE_MS);
  return callTool(client, tool, args);
};

const callEach = async (client, calls) => {
  const results = [];
  for (const call of calls) results.push(await callAfterPause(client, call));
  return results;
};

const withClient = async (vaultPath, name, work) => {
  const launcher = join(homedir(), '.obsidian-gatehouse', 'launcher.js');
  const transport = new StdioClientTransport({ command: process.execPath, args: [launcher, '--vault', vaultPath], stderr: 'ignore' });
  const client = new Client({ name, version: '1.0.0' });
  try {
    await client.connect(transport);
    console.log(`${name}: connected to the launcher`);
    const level = levelOf(await callTool(client, 'vault_info', {}));
    const outcome = await work(client, level);
    await wait(PAUSE_MS);
    return outcome;
  } finally {
    await client.close();
  }
};

const runSession = (vaultPath, name) => {
  const notes = notesFor(vaultPath);
  return withClient(vaultPath, name, (client, level) => callEach(client, level === 'edit' ? [...readingOf(notes), ...editingOf(notes)] : readingOf(notes)));
};

const keepLessons = (vaultPath) =>
  withClient(vaultPath, FIRST_CLIENT, async (client, level) => {
    await callEach(client, readingOf(notesFor(vaultPath)));
    if (level !== 'edit') return null;
    const [, ...kept] = await callEach(client, [RECALL, ...LESSONS.map((lesson) => ['remember_lesson', lesson])]);
    return kept.filter((result) => result.isError !== true).map((result) => JSON.parse(firstText(result)).path);
  });

const markLesson = (vaultPath, path) =>
  withClient(vaultPath, SECOND_CLIENT, (client) => callEach(client, [['mark_lesson', { path, verdict: 'helped' }], ['review_lessons', {}]]));

const runLessons = async (vaultPath) => {
  const kept = await keepLessons(vaultPath);
  if (kept === null) {
    console.error('The lessons need the level Edit.');
    process.exitCode = 1;
    return;
  }
  if (kept.length === 0) {
    console.error('No lesson was kept. The two of an earlier run may still be there: move them out of the lessons folder.');
    process.exitCode = 1;
    return;
  }
  await markLesson(vaultPath, kept[0]);
};

const main = async () => {
  const args = process.argv.slice(2);
  const flags = args.filter((arg) => FLAGS.includes(arg));
  const [vaultPath, ...others] = args.filter((arg) => !FLAGS.includes(arg));
  if (vaultPath === undefined || others.length > 0 || flags.length > 1 || !isAbsolute(vaultPath)) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (flags.includes('--lessons')) {
    await runLessons(vaultPath);
    return;
  }
  const names = flags.includes('--two') ? [FIRST_CLIENT, SECOND_CLIENT] : [FIRST_CLIENT];
  for (const name of names) await runSession(vaultPath, name);
};

try {
  await main();
} catch {
  console.error('The demo could not reach the launcher. Turn Gatehouse on in Obsidian first.');
  process.exitCode = 1;
}
