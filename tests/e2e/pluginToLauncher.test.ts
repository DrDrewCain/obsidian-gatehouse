import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../build.mjs';
import { createAdoptedLessons } from '../../src/core/adoption';
import { createDispatcher } from '../../src/core/dispatcher';
import { DEFAULT_PROTECTED_NAMES } from '../../src/core/pathPolicy';
import { TOOLS } from '../../src/launcher/tools';
import { createBridge } from '../../src/plugin/bridge';
import { createFakeRealPath } from '../core/fakeRealPath';
import { createFakeVault } from '../core/fakeVault';

const VAULT_FOLDER = `a b $HOME "c" \`echo d\` 'e'`;
const VAULT_NAME = 'Pasted vault';
const COMMAND_START = 'claude mcp add gatehouse -- ';
const TOOL_COUNT = 16;

const cleanups: (() => Promise<void> | void)[] = [];

beforeAll(async () => {
  await buildAll();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const userId = (): number => {
  if (typeof process.getuid !== 'function') throw new Error('The test needs a system with user ids.');
  return process.getuid();
};

describe('the command a person pastes', () => {
  it('is read by a shell and reaches the vault with the awkward name', async () => {
    const home = mkdtempSync('/tmp/gh-');
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const vaultPath = join(home, VAULT_FOLDER);
    mkdirSync(vaultPath);
    const clock = { now: () => Date.now() };
    const vault = { ...createFakeVault({ 'a.md': 'alpha\n' }, clock), name: VAULT_NAME };
    const dispatcher = createDispatcher({
      vault,
      fs: createFakeRealPath({ root: vaultPath, files: [`${vaultPath}/a.md`], links: {} }),
      clock,
      policy: () => ({ configDir: '.obsidian', protectedNames: DEFAULT_PROTECTED_NAMES, protectedPaths: [], readableLinkedFolders: [] }),
      lessonsFolder: () => 'Lessons',
      adopted: createAdoptedLessons([], { save: () => Promise.resolve(), changed: () => undefined }),
      level: () => 'read',
      pluginVersion: '0.1.0',
      newId: () => '000000000001',
      onEvent: () => undefined,
    });
    const bridge = createBridge({
      homeDir: home,
      uid: userId(),
      vaultBasePath: vaultPath,
      vaultName: VAULT_NAME,
      pluginVersion: '0.1.0',
      launcherSource: readFileSync('dist/launcher.js', 'utf8'),
      level: () => 'read',
      dispatcher,
      clock,
      onState: () => undefined,
      onEvent: () => undefined,
    });
    cleanups.push(() => bridge.stop());
    await bridge.apply();
    expect(bridge.state()).toEqual({ running: true, problem: null, clients: [] });

    const command = bridge.launcherCommand();
    expect(command.startsWith(COMMAND_START)).toBe(true);
    const transport = new StdioClientTransport({ command: '/bin/sh', args: ['-c', command.slice(COMMAND_START.length)], env: { PATH: process.env['PATH'] ?? '', HOME: home } });
    const client = new Client({ name: 'pasted', version: '1.0.0' });
    cleanups.push(() => client.close());
    await client.connect(transport);

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(TOOL_COUNT);
    expect(tools.map((tool) => tool.name)).toEqual(TOOLS.map((tool) => tool.name));
    const info = await client.callTool({ name: 'vault_info', arguments: {} });
    expect(info.isError ?? false).toBe(false);
    expect(JSON.stringify(info.content)).toContain(VAULT_NAME);
  });
});
