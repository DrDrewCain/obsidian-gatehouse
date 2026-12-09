import { INTERNAL_MESSAGE } from '../shared/protocol';
import type { ClientInfo, Method } from '../shared/protocol';

export type JsonSchema = { readonly [key: string]: unknown };
export type ToolAnnotations = {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: false;
};
export type ToolDefinition = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly annotations: ToolAnnotations;
  readonly method: Method;
};
export type ContentBlock = { readonly type: 'text'; readonly text: string };
export type ToolOutcome = { readonly content: readonly ContentBlock[]; readonly isError: boolean };
export type McpServerDeps = {
  readonly serverInfo: ClientInfo;
  readonly instructions: string;
  readonly tools: readonly ToolDefinition[];
  readonly callTool: (tool: ToolDefinition, args: unknown, client: ClientInfo) => Promise<ToolOutcome>;
};
export type McpServer = { readonly handleLine: (line: string) => Promise<string | null> };

export const SUPPORTED_MCP_VERSIONS: readonly string[] = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
  '2024-10-07',
];

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

const UNKNOWN_CLIENT: ClientInfo = { name: 'unknown', version: '0' };

type RequestId = string | number;
type Reply = { readonly result: unknown } | { readonly error: { readonly code: number; readonly message: string } };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isRequestId = (value: unknown): value is string | number =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

const encode = (id: RequestId | undefined, reply: Reply): string =>
  JSON.stringify(id === undefined ? { jsonrpc: '2.0', ...reply } : { jsonrpc: '2.0', id, ...reply });

const failure = (code: number, message: string): Reply => ({ error: { code, message } });

const readClientInfo = (params: unknown): ClientInfo => {
  if (!isRecord(params)) return UNKNOWN_CLIENT;
  const info = params['clientInfo'];
  if (!isRecord(info)) return UNKNOWN_CLIENT;
  const { name, version } = info;
  if (typeof name !== 'string' || typeof version !== 'string') return UNKNOWN_CLIENT;
  return { name, version };
};

const negotiateVersion = (params: unknown): string => {
  const newest = SUPPORTED_MCP_VERSIONS[0] ?? '';
  if (!isRecord(params)) return newest;
  const requested = params['protocolVersion'];
  if (typeof requested !== 'string') return newest;
  return SUPPORTED_MCP_VERSIONS.includes(requested) ? requested : newest;
};

const describeTool = (tool: ToolDefinition) => ({
  name: tool.name,
  title: tool.title,
  description: tool.description,
  inputSchema: tool.inputSchema,
  annotations: tool.annotations,
});

export const UNREADABLE_LINE_REPLY: string = encode(undefined, failure(PARSE_ERROR, 'Parse error'));

const INTERNAL_OUTCOME: ToolOutcome = {
  content: [{ type: 'text', text: INTERNAL_MESSAGE }],
  isError: true,
};

export const createMcpServer = (deps: McpServerDeps): McpServer => {
  let client = UNKNOWN_CLIENT;

  const runTool = async (tool: ToolDefinition, args: unknown): Promise<ToolOutcome> => {
    try {
      const outcome = await deps.callTool(tool, args, client);
      return { content: outcome.content, isError: outcome.isError };
    } catch {
      return INTERNAL_OUTCOME;
    }
  };

  const callToolRequest = async (params: unknown): Promise<Reply> => {
    if (!isRecord(params) || typeof params['name'] !== 'string') {
      return failure(INVALID_PARAMS, 'Invalid params');
    }
    const name = params['name'];
    const tool = deps.tools.find((candidate) => candidate.name === name);
    if (tool === undefined) return failure(INVALID_PARAMS, 'Unknown tool');
    return { result: await runTool(tool, params['arguments'] ?? {}) };
  };

  const dispatch = async (method: string, params: unknown): Promise<Reply> => {
    switch (method) {
      case 'initialize':
        client = readClientInfo(params);
        return {
          result: {
            protocolVersion: negotiateVersion(params),
            capabilities: { tools: {} },
            serverInfo: deps.serverInfo,
            instructions: deps.instructions,
          },
        };
      case 'ping':
        return { result: {} };
      case 'tools/list':
        return { result: { tools: deps.tools.map(describeTool) } };
      case 'tools/call':
        return callToolRequest(params);
      default:
        return failure(METHOD_NOT_FOUND, 'Method not found');
    }
  };

  const invalidRequest = (id: unknown): string =>
    encode(isRequestId(id) ? id : undefined, failure(INVALID_REQUEST, 'Invalid Request'));

  const isReplyShaped = (message: Record<string, unknown>): boolean =>
    message['method'] === undefined && message['id'] !== undefined && ('result' in message || 'error' in message);

  const handleMessage = async (message: unknown): Promise<string | null> => {
    if (!isRecord(message) || message['jsonrpc'] !== '2.0') {
      return invalidRequest(isRecord(message) ? message['id'] : undefined);
    }
    if (isReplyShaped(message)) return null;
    const { id, method, params } = message;
    if (typeof method !== 'string') return invalidRequest(id);
    if (id === undefined) return null;
    if (!isRequestId(id)) return invalidRequest(id);
    return encode(id, await dispatch(method, params));
  };

  const handleLine = async (line: string): Promise<string | null> => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return encode(undefined, failure(PARSE_ERROR, 'Parse error'));
    }
    return handleMessage(message);
  };

  return { handleLine };
};
