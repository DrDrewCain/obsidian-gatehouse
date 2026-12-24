import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { RELATIVE_VAULT_LINE, UNSUPPORTED_PLATFORM_LINE, USAGE_LINE, runLauncher } from '../../src/launcher/main';
import type { LauncherIo } from '../../src/launcher/main';
import { BRIDGE_UNAVAILABLE_TEXT } from '../../src/launcher/tools';
import { LIMITS, PROTOCOL_VERSION } from '../../src/shared/protocol';
import { writeDescriptor } from '../../src/transport/descriptor';
import { createFrameDecoder, encodeFrame } from '../../src/transport/frames';
import { descriptorPathFor, runtimeDirIn, socketPathFor } from '../../src/transport/runtimeDir';

const UID = typeof process.getuid === 'function' ? process.getuid() : -1;

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const emptyHome = (): string => {
  const home = mkdtempSync('/tmp/gh-');
  homes.push(home);
  return home;
};

const callMessage = (id: number, text: string): string =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'vault_info', arguments: { text } } });

const pingMessage = (id: number): string => JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' });

const collect = (): { readonly output: Writable; readonly text: () => string } => {
  const chunks: Buffer[] = [];
  const output = new Writable({
    write: (chunk: unknown, _encoding, done) => {
      if (!Buffer.isBuffer(chunk)) {
        done(new Error('unexpected chunk'));
        return;
      }
      chunks.push(chunk);
      done();
    },
  });
  return { output, text: () => Buffer.concat(chunks).toString('utf8') };
};

type Run = { readonly code: number; readonly output: string; readonly errors: string };
type Overrides = { readonly argv?: readonly string[]; readonly env?: NodeJS.ProcessEnv; readonly uid?: number | null };

const runWith = async (inputChunks: readonly (string | Buffer)[], overrides: Overrides = {}): Promise<Run> => {
  const input = new PassThrough();
  const stdout = collect();
  const stderr = collect();
  const io: LauncherIo = {
    input,
    output: stdout.output,
    errorOutput: stderr.output,
    argv: overrides.argv ?? [],
    env: overrides.env ?? {},
    homeDir: emptyHome(),
    uid: overrides.uid === undefined ? UID : overrides.uid,
  };
  const finished = runLauncher(io);
  for (const chunk of inputChunks) input.write(chunk);
  input.end();
  const code = await finished;
  return { code, output: stdout.text(), errors: stderr.text() };
};

const outputLines = (text: string): string[] => text.split('\n').slice(0, -1);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const resultOf = (line: string | undefined): unknown => {
  const parsed: unknown = JSON.parse(line ?? '');
  return isRecord(parsed) ? parsed['result'] : undefined;
};

describe('runLauncher as it was', () => {
  it('answers a call holding U+2028 and U+2029 with exactly one reply', async () => {
    const run = await runWith([`${callMessage(11, 'one \u2028 two \u2029 three')}\n`]);
    const lines = outputLines(run.output);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ id: 11, result: { isError: true } });
    expect(run.code).toBe(0);
    expect(run.errors).toBe('');
  });

  it('answers an unreadable line with a parse error without an id and goes on', async () => {
    const run = await runWith([Buffer.from([0xff, 0xfe, 0x0a]), `${pingMessage(2)}\n`]);
    const [first, second] = outputLines(run.output).map((line): unknown => JSON.parse(line));
    expect(first).toEqual({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' } });
    expect(second).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
    expect(run.code).toBe(0);
    expect(run.errors).toBe('');
  });

  it('writes every reply as one line and answers a last request without a line feed', async () => {
    const run = await runWith([`${pingMessage(1)}\n`, pingMessage(2)]);
    expect(run.output.endsWith('\n')).toBe(true);
    const lines = outputLines(run.output);
    expect(lines).toHaveLength(2);
    expect(lines.map((line): unknown => JSON.parse(line))).toEqual([
      { jsonrpc: '2.0', id: 1, result: {} },
      { jsonrpc: '2.0', id: 2, result: {} },
    ]);
    expect(run.code).toBe(0);
    expect(run.errors).toBe('');
  });

  it('refuses a line over the frame limit and answers the next request', async () => {
    const request = pingMessage(3);
    const padding = Buffer.alloc(LIMITS.maxFrameBytes + 1 - request.length, 0x20);
    const run = await runWith([request, padding, '\n', `${request}\n`]);
    const [first, second] = outputLines(run.output).map((line): unknown => JSON.parse(line));
    expect(first).toEqual({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' } });
    expect(second).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
    expect(run.code).toBe(0);
    expect(run.errors).toBe('');
  });

  it('resolves with 0 when the input ends with nothing written', async () => {
    const run = await runWith([]);
    expect(run).toEqual({ code: 0, output: '', errors: '' });
  });

  it('resolves with 0 without throwing when writing fails', async () => {
    const input = new PassThrough();
    const stderr = collect();
    const output = new Writable({
      write: (_chunk, _encoding, done) => {
        done(new Error('broken pipe'));
      },
    });
    const finished = runLauncher({ input, output, errorOutput: stderr.output, argv: [], env: {}, homeDir: emptyHome(), uid: UID });
    input.write(`${pingMessage(1)}\n`);
    await expect(finished).resolves.toBe(0);
    expect(stderr.text()).toBe('');
  });
});

describe('runLauncher refusing to start', () => {
  const waitingRequest = [`${pingMessage(1)}\n`];

  it('resolves with 2 and writes UNSUPPORTED_PLATFORM_LINE when uid is null, and answers nothing', async () => {
    const run = await runWith(waitingRequest, { uid: null });
    expect(run).toEqual({ code: 2, output: '', errors: UNSUPPORTED_PLATFORM_LINE });
  });

  it('reads nothing from the input when it refuses', async () => {
    const input = new PassThrough();
    const stdout = collect();
    const stderr = collect();
    input.write(`${pingMessage(1)}\n`);
    const code = await runLauncher({ input, output: stdout.output, errorOutput: stderr.output, argv: ['--other'], env: {}, homeDir: emptyHome(), uid: UID });
    expect(code).toBe(2);
    expect(input.readableLength).toBeGreaterThan(0);
    expect(input.readableFlowing).not.toBe(true);
    expect(stdout.text()).toBe('');
  });

  it('checks the user id before the arguments', async () => {
    const run = await runWith(waitingRequest, { uid: null, argv: ['--other'] });
    expect(run.errors).toBe(UNSUPPORTED_PLATFORM_LINE);
  });

  it('checks the arguments before the vault path', async () => {
    const run = await runWith(waitingRequest, { argv: ['--vault=notes'], env: { GATEHOUSE_VAULT: 'notes' } });
    expect(run.errors).toBe(USAGE_LINE);
  });

  const badArguments: readonly (readonly string[])[] = [['--vault'], ['--vault', '/a', 'x'], ['--vault', '/a', '--vault', '/b'], ['--other'], ['--vault=/a'], ['/a']];

  for (const argv of badArguments) {
    it(`resolves with 2 and writes exactly USAGE_LINE for ${JSON.stringify(argv)}`, async () => {
      const run = await runWith(waitingRequest, { argv });
      expect(run).toEqual({ code: 2, output: '', errors: USAGE_LINE });
    });
  }

  const relativeVaults: readonly (readonly [string, Overrides])[] = [
    ['--vault notes', { argv: ['--vault', 'notes'] }],
    ['--vault with an empty value', { argv: ['--vault', ''] }],
    ['no argument and GATEHOUSE_VAULT set to notes', { env: { GATEHOUSE_VAULT: 'notes' } }],
  ];

  for (const [title, overrides] of relativeVaults) {
    it(`resolves with 2 and writes exactly RELATIVE_VAULT_LINE for ${title}`, async () => {
      const run = await runWith(waitingRequest, overrides);
      expect(run).toEqual({ code: 2, output: '', errors: RELATIVE_VAULT_LINE });
      expect(run.errors).not.toContain('notes');
    });
  }

  it('resolves with 2 only after the line has been written', async () => {
    const events: string[] = [];
    const stderr = new Writable({
      write: (_chunk, _encoding, done) => {
        setImmediate(() => {
          events.push('written');
          done();
        });
      },
    });
    const code = await runLauncher({ input: new PassThrough(), output: collect().output, errorOutput: stderr, argv: ['--other'], env: {}, homeDir: emptyHome(), uid: UID });
    events.push(`resolved ${code}`);
    expect(events).toEqual(['written', 'resolved 2']);
  });

  it('resolves with 2 when the line cannot be written', async () => {
    const stderr = new Writable({
      write: (_chunk, _encoding, done) => {
        done(new Error('broken pipe'));
      },
    });
    const code = await runLauncher({ input: new PassThrough(), output: collect().output, errorOutput: stderr, argv: ['--other'], env: {}, homeDir: emptyHome(), uid: UID });
    expect(code).toBe(2);
  });
});

describe('runLauncher starting', () => {
  it('answers a ping and resolves with 0 for no argument and GATEHOUSE_VAULT set to the empty string', async () => {
    const run = await runWith([`${pingMessage(4)}\n`], { env: { GATEHOUSE_VAULT: '' } });
    expect(run).toEqual({ code: 0, output: `${JSON.stringify({ jsonrpc: '2.0', id: 4, result: {} })}\n`, errors: '' });
  });

  it('answers a ping and resolves with 0 for --vault /a when GATEHOUSE_VAULT is set to notes', async () => {
    const run = await runWith([`${pingMessage(5)}\n`], { argv: ['--vault', '/a'], env: { GATEHOUSE_VAULT: 'notes' } });
    expect(run).toEqual({ code: 0, output: `${JSON.stringify({ jsonrpc: '2.0', id: 5, result: {} })}\n`, errors: '' });
  });

  it('returns the unavailable text for a vault_info call when the home holds no bridge', async () => {
    const message = JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'vault_info', arguments: {} } });
    const run = await runWith([`${message}\n`]);
    expect(run.code).toBe(0);
    const [line] = outputLines(run.output);
    expect(resultOf(line)).toEqual({ content: [{ type: 'text', text: BRIDGE_UNAVAILABLE_TEXT }], isError: true });
    expect(run.errors).toBe('');
  });

  it('answers arguments that are not an object with the refusal of the bridge client', async () => {
    const message = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'read_note', arguments: 'a.md' } });
    const run = await runWith([`${message}\n`]);
    const [line] = outputLines(run.output);
    expect(resultOf(line)).toEqual({ content: [{ type: 'text', text: 'BAD_REQUEST: request.params: must be an object' }], isError: true });
  });

  it('names a client that sent no initialize mcp-client with the version 0 in the hello', async () => {
    const home = emptyHome();
    const runtimeDir = runtimeDirIn(home);
    mkdirSync(runtimeDir, { mode: 0o700 });
    chmodSync(runtimeDir, 0o700);
    const key = 'a'.repeat(16);
    const socketPath = socketPathFor(runtimeDir, key);
    const token = 'b'.repeat(64);
    const hellos: unknown[] = [];
    const sockets: Socket[] = [];
    const stub = createServer((socket) => {
      sockets.push(socket);
      const decoder = createFrameDecoder(LIMITS.maxFrameBytes);
      socket.on('error', () => undefined);
      socket.on('data', (chunk: Buffer) => {
        const lines = decoder.push(chunk);
        if (!lines.ok) return;
        for (const line of lines.value) {
          const frame: unknown = JSON.parse(line ?? 'null');
          if (!isRecord(frame)) continue;
          if (frame['method'] === 'hello') hellos.push(frame['params']);
          const id = frame['id'];
          if (typeof id !== 'number') continue;
          socket.write(encodeFrame({ id, ok: true, result: {} }));
        }
      });
    });
    await new Promise<void>((resolve) => {
      stub.listen({ path: socketPath }, resolve);
    });
    chmodSync(socketPath, 0o600);
    writeDescriptor(descriptorPathFor(runtimeDir, key), {
      protocol: PROTOCOL_VERSION,
      vaultKey: key,
      vaultName: 'Vault',
      vaultPath: '/vault',
      socketPath,
      token,
      pid: 1,
      startedAt: '2026-01-01T00:00:00.000Z',
    });
    const input = new PassThrough();
    const stdout = collect();
    const finished = runLauncher({ input, output: stdout.output, errorOutput: collect().output, argv: [], env: {}, homeDir: home, uid: UID });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'vault_info', arguments: {} } })}\n`);
    input.end();
    try {
      expect(await finished).toBe(0);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => {
        stub.close(() => resolve());
      });
    }
    expect(hellos).toEqual([{ protocol: PROTOCOL_VERSION, token, client: { name: 'mcp-client', version: '0' } }]);
  });
});
