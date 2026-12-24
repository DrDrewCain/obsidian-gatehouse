import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { INTERNAL_MESSAGE, LIMITS } from '../shared/protocol';
import type { ClientInfo } from '../shared/protocol';
import { runtimeDirIn } from '../transport/runtimeDir';
import { createBridgeClient } from './bridgeClient';
import type { BridgeClient } from './bridgeClient';
import { createLineSplitter } from './lineSplitter';
import type { LineEvent } from './lineSplitter';
import { createMcpServer, UNREADABLE_LINE_REPLY } from './mcpServer';
import type { McpServer, ToolOutcome } from './mcpServer';
import { toOutcome } from './outcome';
import { INSTRUCTIONS, TOOLS } from './tools';

export type LauncherIo = {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
  readonly errorOutput: NodeJS.WritableStream;
  readonly argv: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly uid: number | null;
};

export const USAGE_LINE = 'gatehouse launcher: usage: launcher.js [--vault <absolute path>]\n';
export const RELATIVE_VAULT_LINE = 'gatehouse launcher: the vault path must be absolute\n';
export const UNSUPPORTED_PLATFORM_LINE = 'gatehouse launcher: this platform is not supported\n';

const INTERNAL_ERROR_LINE = 'gatehouse launcher: internal error\n';
const VAULT_FLAG = '--vault';
const VAULT_VARIABLE = 'GATEHOUSE_VAULT';
const REFUSED_EXIT_CODE = 2;
const INTERNAL_OUTCOME: ToolOutcome = { content: [{ type: 'text', text: INTERNAL_MESSAGE }], isError: true };

type Start = { readonly kind: 'start'; readonly uid: number; readonly vaultPath: string | null } | { readonly kind: 'refuse'; readonly line: string };

const vaultFlagValue = (argv: readonly string[]): string | null | undefined => {
  if (argv.length === 0) return null;
  const [flag, value] = argv;
  return argv.length === 2 && flag === VAULT_FLAG && value !== undefined ? value : undefined;
};

const vaultFromEnvironment = (env: NodeJS.ProcessEnv): string | null => {
  const value = env[VAULT_VARIABLE];
  return value === undefined || value === '' ? null : value;
};

const planStart = (io: LauncherIo): Start => {
  if (io.uid === null) return { kind: 'refuse', line: UNSUPPORTED_PLATFORM_LINE };
  const given = vaultFlagValue(io.argv);
  if (given === undefined) return { kind: 'refuse', line: USAGE_LINE };
  const vaultPath = given ?? vaultFromEnvironment(io.env);
  if (vaultPath !== null && !isAbsolute(vaultPath)) return { kind: 'refuse', line: RELATIVE_VAULT_LINE };
  return { kind: 'start', uid: io.uid, vaultPath };
};

const writeRefusal = (stream: NodeJS.WritableStream, line: string): Promise<number> =>
  new Promise((resolve) => {
    stream.on('error', () => undefined);
    stream.write(line, () => resolve(REFUSED_EXIT_CODE));
  });

const toBuffer = (chunk: string | Buffer): Buffer => (typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);

const replyTo = (server: McpServer, event: LineEvent): Promise<string | null> =>
  event.kind === 'line' ? server.handleLine(event.text) : Promise.resolve(UNREADABLE_LINE_REPLY);

const createWriter = (output: NodeJS.WritableStream): ((text: string) => Promise<boolean>) => {
  let broken = false;
  output.on('error', () => {
    broken = true;
  });
  return (text) =>
    new Promise((resolve) => {
      if (broken) {
        resolve(false);
        return;
      }
      output.write(text, (error) => {
        if (error !== null && error !== undefined) broken = true;
        resolve(!broken);
      });
    });
};

const bridgedServer = (bridge: BridgeClient, onClient: (client: ClientInfo) => void): McpServer =>
  createMcpServer({
    serverInfo: { name: 'gatehouse', version: GATEHOUSE_VERSION },
    instructions: INSTRUCTIONS,
    tools: TOOLS,
    callTool: async (tool, args, client) => {
      const { method } = tool;
      if (method === 'hello') return INTERNAL_OUTCOME;
      onClient(client);
      return toOutcome(tool, await bridge.call(method, args));
    },
  });

const serve = async (io: LauncherIo, start: Extract<Start, { readonly kind: 'start' }>): Promise<number> => {
  let latestClient: ClientInfo = { name: '', version: '' };
  const bridge = createBridgeClient({
    runtimeDir: runtimeDirIn(io.homeDir),
    uid: start.uid,
    vaultPath: start.vaultPath,
    client: () => latestClient,
  });
  const server = bridgedServer(bridge, (client) => {
    latestClient = client;
  });
  const splitter = createLineSplitter(LIMITS.maxFrameBytes);
  const write = createWriter(io.output);

  const answer = async (events: readonly LineEvent[]): Promise<boolean> => {
    for (const event of events) {
      const reply = await replyTo(server, event);
      if (reply !== null && !(await write(`${reply}\n`))) return false;
    }
    return true;
  };

  try {
    for await (const chunk of io.input) {
      if (!(await answer(splitter.push(toBuffer(chunk))))) return 0;
    }
    await answer(splitter.end());
    return 0;
  } finally {
    bridge.close();
  }
};

export const runLauncher = (io: LauncherIo): Promise<number> => {
  const start = planStart(io);
  if (start.kind === 'refuse') return writeRefusal(io.errorOutput, start.line);
  return serve(io, start);
};

const exitCodeFor = (error: unknown): number => {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED' ? 0 : 1;
};

const userId = (): number | null => (typeof process.getuid === 'function' ? process.getuid() : null);

const runAsEntry = async (): Promise<void> => {
  try {
    const code = await runLauncher({
      input: process.stdin,
      output: process.stdout,
      errorOutput: process.stderr,
      argv: process.argv.slice(2),
      env: process.env,
      homeDir: homedir(),
      uid: userId(),
    });
    process.exit(code);
  } catch (error) {
    const code = exitCodeFor(error);
    if (code !== 0) process.stderr.write(INTERNAL_ERROR_LINE);
    process.exit(code);
  }
};

if (require.main === module) {
  void runAsEntry();
}
