import { LIMITS } from '../shared/protocol';
import { createLineSplitter } from './lineSplitter';
import type { LineEvent } from './lineSplitter';
import { createMcpServer, UNREADABLE_LINE_REPLY } from './mcpServer';
import type { McpServer, ToolOutcome } from './mcpServer';
import { BRIDGE_UNAVAILABLE_TEXT, INSTRUCTIONS, TOOLS } from './tools';

export type LauncherIo = {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
  readonly argv: readonly string[];
  readonly env: NodeJS.ProcessEnv;
};

const INTERNAL_ERROR_LINE = 'gatehouse launcher: internal error\n';

const bridgeUnavailable = (): Promise<ToolOutcome> =>
  Promise.resolve({ content: [{ type: 'text', text: BRIDGE_UNAVAILABLE_TEXT }], isError: true });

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

export const runLauncher = async (io: LauncherIo): Promise<void> => {
  const server = createMcpServer({
    serverInfo: { name: 'gatehouse', version: '0.1.0' },
    instructions: INSTRUCTIONS,
    tools: TOOLS,
    callTool: bridgeUnavailable,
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

  for await (const chunk of io.input) {
    if (!(await answer(splitter.push(toBuffer(chunk))))) return;
  }
  await answer(splitter.end());
};

const exitCodeFor = (error: unknown): number => {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED' ? 0 : 1;
};

const runAsEntry = async (): Promise<void> => {
  try {
    await runLauncher({ input: process.stdin, output: process.stdout, argv: process.argv.slice(2), env: process.env });
    process.exit(0);
  } catch (error) {
    const code = exitCodeFor(error);
    if (code !== 0) process.stderr.write(INTERNAL_ERROR_LINE);
    process.exit(code);
  }
};

if (require.main === module) {
  void runAsEntry();
}
