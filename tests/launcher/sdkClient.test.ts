import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../build.mjs';
import { BRIDGE_UNAVAILABLE_TEXT } from '../../src/launcher/tools';

const LAUNCHER_PATH = 'dist/launcher.js';

const startClient = () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [LAUNCHER_PATH] });
  const client = new Client({ name: 'conformance-probe', version: '1.0.0' });
  return { client, transport };
};

describe('launcher with the official SDK client', () => {
  let closeClient: () => Promise<void> = () => Promise.resolve();

  beforeAll(async () => {
    await buildAll();
  });

  afterEach(async () => {
    await closeClient();
  });

  it('connects, lists vault_info and reports the bridge as unavailable', async () => {
    const { client, transport } = startClient();
    closeClient = () => client.close();
    await client.connect(transport);

    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual(['vault_info']);

    const called = await client.callTool({ name: 'vault_info', arguments: {} });
    expect(called.isError).toBe(true);
    expect(called.content).toEqual([{ type: 'text', text: BRIDGE_UNAVAILABLE_TEXT }]);
  });

  it('ends the process when the client closes', async () => {
    const { client, transport } = startClient();
    closeClient = () => Promise.resolve();
    await client.connect(transport);
    const pid = transport.pid;
    expect(pid).not.toBeNull();

    await client.close();

    const alive = (): boolean => {
      try {
        process.kill(pid ?? 0, 0);
        return true;
      } catch {
        return false;
      }
    };
    const deadline = Date.now() + 5000;
    while (alive() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(alive()).toBe(false);
  });
});
