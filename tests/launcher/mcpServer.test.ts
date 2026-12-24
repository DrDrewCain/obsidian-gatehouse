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

type Parsed = {
  readonly hasId: boolean;
  readonly id: unknown;
  readonly result: unknown;
  readonly errorCode: unknown;
  readonly errorMessage: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseReply = (reply: string | null): Parsed => {
  const parsed: unknown = JSON.parse(reply ?? 'null');
  if (!isRecord(parsed)) throw new Error('reply is not an object');
  const error = parsed['error'];
  return {
    hasId: 'id' in parsed,
    id: parsed['id'],
    result: parsed['result'],
    errorCode: isRecord(error) ? error['code'] : undefined,
    errorMessage: isRecord(error) ? error['message'] : undefined,
  };
};

const send = async (server: ReturnType<typeof createMcpServer>, message: unknown): Promise<Parsed> => {
  const reply = await server.handleLine(JSON.stringify(message));
  if (reply === null) throw new Error('no reply');
  return parseReply(reply);
};

const callToolMessage = (id: unknown, name: string) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: {} },
});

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

  describe('a client that named nothing usable', () => {
    const callWith = async (initializeMessage: unknown): Promise<unknown> => {
      const callTool = vi.fn<McpServerDeps['callTool']>(() => Promise.resolve(okOutcome));
      const server = makeServer({ callTool });
      if (initializeMessage !== undefined) await send(server, initializeMessage);
      await send(server, callToolMessage(3, 'vault_info'));
      return callTool.mock.calls[0]?.[2];
    };

    const withClientInfo = (clientInfo: unknown): unknown => ({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: SUPPORTED_MCP_VERSIONS[0], capabilities: {}, clientInfo },
    });

    it('hands on the empty name and the empty version when there was no initialize', async () => {
      expect(await callWith(undefined)).toEqual({ name: '', version: '' });
    });

    it('hands on the empty name and the empty version when initialize has no clientInfo', async () => {
      const message = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: SUPPORTED_MCP_VERSIONS[0], capabilities: {} } };
      expect(await callWith(message)).toEqual({ name: '', version: '' });
    });

    it('hands on the empty name and the version when the name is a number', async () => {
      expect(await callWith(withClientInfo({ name: 7, version: '1.2' }))).toEqual({ name: '', version: '1.2' });
    });

    it('hands on the empty name and the version when the name is empty', async () => {
      expect(await callWith(withClientInfo({ name: '', version: '1.2' }))).toEqual({ name: '', version: '1.2' });
    });

    it('hands on the name and the empty version when there is no version', async () => {
      expect(await callWith(withClientInfo({ name: 'x' }))).toEqual({ name: 'x', version: '' });
    });

    it('hands on the name and the empty version when the version is empty', async () => {
      expect(await callWith(withClientInfo({ name: 'x', version: '' }))).toEqual({ name: 'x', version: '' });
    });
  });

  it('rejects an unknown tool with a fixed message that omits the name', async () => {
    const server = makeServer();
    const reply = await server.handleLine(JSON.stringify(callToolMessage(4, 'secret_tool_name')));
    const parsed = parseReply(reply);
    expect(parsed.errorCode).toBe(-32602);
    expect(parsed.errorMessage).toBe('Unknown tool');
    expect(reply).not.toContain('secret_tool_name');
  });

  it('answers ping with an empty result', async () => {
    const reply = await send(makeServer(), { jsonrpc: '2.0', id: 5, method: 'ping' });
    expect(reply.result).toEqual({});
  });

  it('answers an unknown method with method not found', async () => {
    const reply = await send(makeServer(), { jsonrpc: '2.0', id: 6, method: 'resources/list' });
    expect(reply.errorCode).toBe(-32601);
    expect(reply.id).toBe(6);
  });

  it('returns null for a message without an id', async () => {
    const reply = await makeServer().handleLine(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    );
    expect(reply).toBeNull();
  });

  it('does not run a tool called as a notification', async () => {
    const callTool = vi.fn<McpServerDeps['callTool']>(() => Promise.resolve(okOutcome));
    const notification = { jsonrpc: '2.0', method: 'tools/call', params: { name: 'vault_info', arguments: {} } };
    const reply = await makeServer({ callTool }).handleLine(JSON.stringify(notification));
    expect(reply).toBeNull();
    expect(callTool).not.toHaveBeenCalled();
  });

  it('answers invalid JSON with a parse error and no id member', async () => {
    const parsed = parseReply(await makeServer().handleLine('{nope'));
    expect(parsed.errorCode).toBe(-32700);
    expect(parsed.hasId).toBe(false);
  });

  it('answers a JSON array with invalid request and no id member', async () => {
    const parsed = parseReply(await makeServer().handleLine('[]'));
    expect(parsed.errorCode).toBe(-32600);
    expect(parsed.hasId).toBe(false);
  });

  it('answers a missing jsonrpc marker with invalid request carrying a string id', async () => {
    const parsed = parseReply(await makeServer().handleLine(JSON.stringify({ id: 'abc', method: 'ping' })));
    expect(parsed.errorCode).toBe(-32600);
    expect(parsed.id).toBe('abc');
  });

  it('answers a missing jsonrpc marker with invalid request carrying a numeric id', async () => {
    const parsed = parseReply(await makeServer().handleLine(JSON.stringify({ id: 7, method: 'ping' })));
    expect(parsed.errorCode).toBe(-32600);
    expect(parsed.id).toBe(7);
  });

  it.each([[null], [true], [{}], [[1]]])('refuses an id of an unusable type %j', async (id) => {
    const parsed = parseReply(await makeServer().handleLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' })));
    expect(parsed.errorCode).toBe(-32600);
    expect(parsed.hasId).toBe(false);
  });

  it('refuses an id that is not a finite number', async () => {
    const parsed = parseReply(
      await makeServer().handleLine('{"jsonrpc":"2.0","id":1e999,"method":"ping"}'),
    );
    expect(parsed.errorCode).toBe(-32600);
    expect(parsed.hasId).toBe(false);
  });

  it('answers a missing jsonrpc marker with no id member when the id is unusable', async () => {
    const parsed = parseReply(await makeServer().handleLine(JSON.stringify({ id: null, method: 'ping' })));
    expect(parsed.errorCode).toBe(-32600);
    expect(parsed.hasId).toBe(false);
  });

  it('gives no answer to a reply-shaped message', async () => {
    const server = makeServer();
    expect(await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 9, result: {} }))).toBeNull();
    expect(
      await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 9, error: { code: -1, message: 'x' } })),
    ).toBeNull();
  });

  it('turns a rejecting callTool into a generic error result', async () => {
    const server = makeServer({ callTool: () => Promise.reject(new Error('secret detail')) });
    const reply = await server.handleLine(JSON.stringify(callToolMessage(8, 'vault_info')));
    expect(parseReply(reply).result).toEqual({
      content: [{ type: 'text', text: INTERNAL_MESSAGE }],
      isError: true,
    });
    expect(reply).not.toContain('secret detail');
  });
});
