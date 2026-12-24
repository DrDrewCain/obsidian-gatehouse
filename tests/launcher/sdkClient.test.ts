import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../build.mjs';
import { BRIDGE_UNAVAILABLE_TEXT } from '../../src/launcher/tools';

const TOOL_NAMES = [
  'vault_info',
  'list_notes',
  'search_notes',
  'read_note',
  'open_note',
  'create_note',
  'append_to_note',
  'insert_after_heading',
  'replace_in_note',
  'set_property',
  'list_changes',
  'undo_change',
  'recall_lessons',
  'remember_lesson',
  'mark_lesson',
  'review_lessons',
];
const LAUNCHER_PATH = 'dist/launcher.js';
const MAX_CLOSE_MS = 1000;
const EXIT_POLL_MS = 25;

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitForExit = async (pid: number, deadline: number): Promise<void> => {
  while (processAlive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_MS));
  }
};

describe('launcher with the official SDK client', () => {
  const cleanups: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    await buildAll();
  });

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  const startClient = (): { readonly client: Client; readonly transport: StdioClientTransport } => {
    const home = mkdtempSync('/tmp/gh-');
    const transport = new StdioClientTransport({ command: process.execPath, args: [LAUNCHER_PATH], env: { HOME: home } });
    const client = new Client({ name: 'conformance-probe', version: '1.0.0' });
    cleanups.push(() => client.close());
    cleanups.push(() => {
      rmSync(home, { recursive: true, force: true });
      return Promise.resolve();
    });
    return { client, transport };
  };

  it('connects, lists the sixteen tools and reports the bridge as unavailable', async () => {
    const { client, transport } = startClient();
    await client.connect(transport);

    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual(TOOL_NAMES);

    const called = await client.callTool({ name: 'vault_info', arguments: {} });
    expect(called.isError).toBe(true);
    expect(called.content).toEqual([{ type: 'text', text: BRIDGE_UNAVAILABLE_TEXT }]);
  });

  it('gives the version of the manifest, which the build defines', async () => {
    const { client, transport } = startClient();
    await client.connect(transport);
    const manifest: unknown = JSON.parse(readFileSync('manifest.json', 'utf8'));
    expect(manifest).toMatchObject({ version: client.getServerVersion()?.version });
    expect(readFileSync('src/launcher/main.ts', 'utf8')).toContain('version: GATEHOUSE_VERSION');
  });

  it('answers a call whose argument holds U+2028 and U+2029', async () => {
    const { client, transport } = startClient();
    await client.connect(transport);

    const called = await client.callTool({ name: 'vault_info', arguments: { text: 'one two three' } }, undefined, {
      timeout: 5000,
    });
    expect(called.isError).toBe(true);
    expect(called.content).toEqual([{ type: 'text', text: BRIDGE_UNAVAILABLE_TEXT }]);
  });

  it('ends the process promptly when the client closes', async () => {
    const { client, transport } = startClient();
    await client.connect(transport);
    const pid = transport.pid;
    expect(pid).not.toBeNull();
    if (pid === null) return;

    const started = Date.now();
    await client.close();
    await waitForExit(pid, started + MAX_CLOSE_MS);

    expect(processAlive(pid)).toBe(false);
    expect(Date.now() - started).toBeLessThan(MAX_CLOSE_MS);
  });
});
