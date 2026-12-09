import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { runLauncher } from '../../src/launcher/main';
import { LIMITS } from '../../src/shared/protocol';

const callMessage = (id: number, text: string): string =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'vault_info', arguments: { text } } });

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

const runWith = async (inputChunks: readonly (string | Buffer)[]): Promise<string> => {
  const input = new PassThrough();
  const { output, text } = collect();
  const finished = runLauncher({ input, output, argv: [], env: {} });
  for (const chunk of inputChunks) input.write(chunk);
  input.end();
  await finished;
  return text();
};

const outputLines = (text: string): string[] => text.split('\n').slice(0, -1);

describe('runLauncher', () => {
  it('answers a call holding U+2028 and U+2029 with exactly one reply', async () => {
    const text = await runWith([`${callMessage(11, 'one two three')}\n`]);
    const lines = outputLines(text);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ id: 11, result: { isError: true } });
  });

  it('answers an unreadable line with a parse error without an id and goes on', async () => {
    const text = await runWith([Buffer.from([0xff, 0xfe, 0x0a]), `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`]);
    const [first, second] = outputLines(text).map((line): unknown => JSON.parse(line));
    expect(first).toEqual({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' } });
    expect(second).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
  });

  it('writes every reply as one line and answers a last request without a line feed', async () => {
    const ping = (id: number): string => JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' });
    const text = await runWith([`${ping(1)}\n`, ping(2)]);
    expect(text.endsWith('\n')).toBe(true);
    const lines = outputLines(text);
    expect(lines).toHaveLength(2);
    expect(lines.map((line): unknown => JSON.parse(line))).toEqual([
      { jsonrpc: '2.0', id: 1, result: {} },
      { jsonrpc: '2.0', id: 2, result: {} },
    ]);
  });

  it('refuses a line over the frame limit and answers the next request', async () => {
    const request = JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' });
    const padding = Buffer.alloc(LIMITS.maxFrameBytes + 1 - request.length, 0x20);
    const text = await runWith([request, padding, '\n', `${request}\n`]);
    const [first, second] = outputLines(text).map((line): unknown => JSON.parse(line));
    expect(first).toEqual({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' } });
    expect(second).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
  });

  it('resolves when the input ends with nothing written', async () => {
    expect(await runWith([])).toBe('');
  });

  it('resolves without throwing when writing fails', async () => {
    const input = new PassThrough();
    const output = new Writable({
      write: (_chunk, _encoding, done) => {
        done(new Error('broken pipe'));
      },
    });
    const finished = runLauncher({ input, output, argv: [], env: {} });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`);
    await expect(finished).resolves.toBeUndefined();
  });
});
