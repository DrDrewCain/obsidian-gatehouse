import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const USAGE = 'usage: node dev/demo-session.mjs <absolute vault path> [--two]';
const PAUSE_MS = 1500;
const CODE = /^[A-Z]+(?:_[A-Z]+)*(?=\W)/u;
const FIRST_CLIENT = 'demo-agent';
const SECOND_CLIENT = 'second-demo-agent';
const READING = [
  ['list_notes', {}],
  ['search_notes', { query: 'idea' }],
  ['read_note', { path: 'Notes/Welcome.md' }],
  ['read_note', { path: 'Notes/Plan.md', heading: 'Today' }],
];
const EDITING = [['append_to_note', { path: 'Notes/Plan.md', content: '\n- A line from the demo session.\n' }]];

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

const runSession = async (vaultPath, name) => {
  const launcher = join(homedir(), '.obsidian-gatehouse', 'launcher.js');
  const transport = new StdioClientTransport({ command: process.execPath, args: [launcher, '--vault', vaultPath], stderr: 'ignore' });
  const client = new Client({ name, version: '1.0.0' });
  try {
    await client.connect(transport);
    console.log(`${name}: connected to the launcher`);
    const level = levelOf(await callTool(client, 'vault_info', {}));
    for (const [tool, args] of level === 'edit' ? [...READING, ...EDITING] : READING) {
      await wait(PAUSE_MS);
      await callTool(client, tool, args);
    }
    await wait(PAUSE_MS);
  } finally {
    await client.close();
  }
};

const main = async () => {
  const args = process.argv.slice(2);
  const [vaultPath, ...others] = args.filter((arg) => arg !== '--two');
  if (vaultPath === undefined || others.length > 0 || !isAbsolute(vaultPath)) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const names = args.includes('--two') ? [FIRST_CLIENT, SECOND_CLIENT] : [FIRST_CLIENT];
  for (const name of names) await runSession(vaultPath, name);
};

try {
  await main();
} catch {
  console.error('The demo could not reach the launcher. Turn Gatehouse on in Obsidian first.');
  process.exitCode = 1;
}
