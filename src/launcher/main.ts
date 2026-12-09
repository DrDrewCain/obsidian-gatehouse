import { createInterface } from 'node:readline';
import { createMcpServer } from './mcpServer';
import type { ToolOutcome } from './mcpServer';
import { BRIDGE_UNAVAILABLE_TEXT, INSTRUCTIONS, TOOLS } from './tools';

export type LauncherIo = {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
  readonly argv: readonly string[];
  readonly env: NodeJS.ProcessEnv;
};

const bridgeUnavailable = (): Promise<ToolOutcome> =>
  Promise.resolve({ content: [{ type: 'text', text: BRIDGE_UNAVAILABLE_TEXT }], isError: true });

export const runLauncher = async (io: LauncherIo): Promise<void> => {
  const server = createMcpServer({
    serverInfo: { name: 'gatehouse', version: '0.1.0' },
    instructions: INSTRUCTIONS,
    tools: TOOLS,
    callTool: bridgeUnavailable,
  });
  const lines = createInterface({ input: io.input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') continue;
    const reply = await server.handleLine(line);
    if (reply !== null) io.output.write(`${reply}\n`);
  }
};

if (require.main === module) {
  void runLauncher({ input: process.stdin, output: process.stdout, argv: process.argv.slice(2), env: process.env });
}
