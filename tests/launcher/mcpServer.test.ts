import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it, vi } from 'vitest';
import { createMcpServer, SUPPORTED_MCP_VERSIONS } from '../../src/launcher/mcpServer';
import type { McpServerDeps, ToolDefinition, ToolOutcome } from '../../src/launcher/mcpServer';
import { INTERNAL_MESSAGE } from '../../src/shared/protocol';
import type { ClientInfo } from '../../src/shared/protocol';

const tool: ToolDefinition = {
  name: 'vault_info',
  title: 'Vault info',
  description: 'Describe the vault.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  method: 'vault.info',
};

const okOutcome: ToolOutcome = { content: [{ type: 'text', text: 'hello' }], isError: false };

const makeServer = (overrides: Partial<McpServerDeps> = {}) =>
  createMcpServer({
    serverInfo: { name: 'gatehouse', version: '0.1.0' },
    instructions: 'Be careful.',
    tools: [tool],
    callTool: () => Promise.resolve(okOutcome),
    ...overrides,
  });

type Parsed = { readonly id?: unknown; readonly result?: unknown; readonly error?: { readonly code?: unknown } };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseReply = (reply: string | null): Parsed => {
  const parsed: unknown = JSON.parse(reply ?? 'null');
  if (!isRecord(parsed)) throw new Error('reply is not an object');
  return parsed;
};

const send = async (server: ReturnType<typeof createMcpServer>, message: unknown): Promise<Parsed> => {
  const reply = await server.handleLine(JSON.stringify(message));
  if (reply === null) throw new Error('no reply');
  return parseReply(reply);
};

const initialize = (version: string, clientInfo: ClientInfo = { name: 'probe', version: '9.9' }) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: version, capabilities: {}, clientInfo },
});

describe('createMcpServer', () => {
  it('answers initialize with the requested supported version', async () => {
    const requested = SUPPORTED_MCP_VERSIONS[1] ?? '';
    const reply = await send(makeServer(), initialize(requested));
    expect(reply.result).toEqual({
      protocolVersion: requested,
      capabilities: { tools: {} },
      serverInfo: { name: 'gatehouse', version: '0.1.0' },
      instructions: 'Be careful.',
    });
  });

  it('answers initialize with the newest version for an unknown one', async () => {
    const reply = await send(makeServer(), initialize('1999-01-01'));
    expect(reply.result).toMatchObject({ protocolVersion: SUPPORTED_MCP_VERSIONS[0] });
  });

  it('lists the versions the installed SDK supports', () => {
    expect(SUPPORTED_MCP_VERSIONS).toEqual(SUPPORTED_PROTOCOL_VERSIONS);
  });

  it('lists tools without the method field', async () => {
    const reply = await send(makeServer(), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(reply.result).toEqual({
      tools: [
        {
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: tool.annotations,
        },
      ],
    });
  });

  it('calls a known tool with the client sent at initialize', async () => {
    const callTool = vi.fn<McpServerDeps['callTool']>(() => Promise.resolve(okOutcome));
    const server = makeServer({ callTool });
    await send(server, initialize(SUPPORTED_MCP_VERSIONS[0] ?? '', { name: 'probe', version: '9.9' }));
    const reply = await send(server, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'vault_info', arguments: { a: 1 } },
    });
    expect(reply.result).toEqual({ content: okOutcome.content, isError: false });
    expect(callTool).toHaveBeenCalledWith(tool, { a: 1 }, { name: 'probe', version: '9.9' });
  });

  it('rejects an unknown tool with invalid params', async () => {
    const reply = await send(makeServer(), {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'nope', arguments: {} },
    });
    expect(reply.error?.code).toBe(-32602);
  });

  it('answers ping with an empty result', async () => {
    const reply = await send(makeServer(), { jsonrpc: '2.0', id: 5, method: 'ping' });
    expect(reply.result).toEqual({});
  });

  it('answers an unknown method with method not found', async () => {
    const reply = await send(makeServer(), { jsonrpc: '2.0', id: 6, method: 'resources/list' });
    expect(reply.error?.code).toBe(-32601);
  });

  it('returns null for a message without an id', async () => {
    const reply = await makeServer().handleLine(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    );
    expect(reply).toBeNull();
  });

  it('answers invalid JSON with a parse error and a null id', async () => {
    const reply = await makeServer().handleLine('{nope');
    expect(parseReply(reply)).toMatchObject({ id: null, error: { code: -32700 } });
  });

  it('answers a JSON array with invalid request', async () => {
    const reply = await makeServer().handleLine('[]');
    expect(parseReply(reply)).toMatchObject({ id: null, error: { code: -32600 } });
  });

  it('answers an object without the jsonrpc marker with invalid request', async () => {
    const reply = await makeServer().handleLine(JSON.stringify({ id: 7, method: 'ping' }));
    expect(parseReply(reply)).toMatchObject({ error: { code: -32600 } });
  });

  it('turns a rejecting callTool into a generic error result', async () => {
    const server = makeServer({ callTool: () => Promise.reject(new Error('secret detail')) });
    const reply = await server.handleLine(
      JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'vault_info', arguments: {} } }),
    );
    expect(parseReply(reply)).toMatchObject({
      result: { content: [{ type: 'text', text: INTERNAL_MESSAGE }], isError: true },
    });
    expect(reply).not.toContain('secret detail');
  });
});
