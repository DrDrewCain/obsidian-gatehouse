import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { Socket, createConnection, createServer } from 'node:net';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex, getDefaultHighWaterMark } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asker, Handled } from '../../src/core/dispatcher';
import type { LiveEvent } from '../../src/core/events';
import type { Clock } from '../../src/core/ports';
import { INTERNAL_MESSAGE, LIMITS, SESSION_ID_LENGTH } from '../../src/shared/protocol';
import type { BridgeError, ErrorCode, Level } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';
import { createActivityLog } from '../../src/transport/activityLog';
import type { ActivityEntry, ActivityLog } from '../../src/transport/activityLog';
import { DEFAULT_SERVER_LIMITS, createBridgeServer, newToken, tokensMatch } from '../../src/transport/server';
import type { BridgeServer, ServerLimits } from '../../src/transport/server';

const TOKEN = '0123456789abcdef'.repeat(4);
const WRONG_TOKEN = 'f'.repeat(64);
const START_TIME = Date.UTC(2026, 0, 1);
const START_ISO = new Date(START_TIME).toISOString();
const SOCKET_PATH_MAX = 100;
const WAIT_MS = 5000;

const UNAUTHORIZED_MESSAGE = 'The first request must be hello with the current token.';
const HELLO_AGAIN_MESSAGE = 'hello is sent only once, when the connection opens.';
const NOT_JSON_MESSAGE = 'The request is not valid JSON.';
const NOT_UTF8_MESSAGE = 'The request is not valid UTF-8.';
const RATE_MESSAGE = 'Too many requests. Wait a moment and try again.';
const QUEUE_MESSAGE = 'Too many requests are waiting on this connection.';
const CONNECTIONS_MESSAGE = 'Too many connections are open.';
const TOO_LARGE_MESSAGE = 'The reply is too large to send. Ask for less.';
const STARTS_ONCE_MESSAGE = 'A bridge server starts once. Create a new one to start again.';
const NOT_ABSOLUTE_MESSAGE = 'The socket path must be an absolute path.';

type Call = { readonly client: string; readonly method: string; readonly params: unknown };
type Answer = (call: Call, index: number) => Promise<Handled>;

const signal = () => {
  let listeners: (() => void)[] = [];
  const notify = (): void => {
    const waiting = listeners;
    listeners = [];
    for (const listener of waiting) listener();
  };
  const until = (condition: () => boolean, what: string, ms: number = WAIT_MS): Promise<void> =>
    within(
      new Promise<void>((resolve) => {
        const check = (): void => {
          if (condition()) resolve();
          else listeners.push(check);
        };
        check();
      }),
      ms,
      what,
    );
  return { notify, until };
};

const within = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${what} within ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (reason: unknown) => {
        clearTimeout(timer);
        reject(reason instanceof Error ? reason : new Error(String(reason)));
      },
    );
  });

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const turnsUntil = async (condition: () => boolean, ms: number): Promise<boolean> => {
  const end = performance.now() + ms;
  while (!condition() && performance.now() < end) await nextTurn();
  return condition();
};

const gate = () => {
  let release = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, open: (): void => release() };
};

const pathOf = (params: unknown): unknown => (typeof params === 'object' && params !== null && 'path' in params ? params.path : undefined);

const handled = (outcome: Result<unknown, BridgeError>, path: string | null = null, changeId: string | null = null): Handled => ({ outcome, path, changeId });

const echo: Answer = (call) => Promise.resolve(handled(ok({ echo: call.method })));

const holdingFirst =
  (held: { readonly opened: Promise<void> }): Answer =>
  (call, index) =>
    index === 0 ? held.opened.then(() => handled(ok({ held: true }))) : echo(call, index);

const manualClock = () => {
  let now = START_TIME;
  const clock: Clock = { now: () => now };
  return {
    clock,
    advance: (ms: number): void => {
      now += ms;
    },
  };
};

const stubDispatcher = (answer: Answer) => {
  const calls: Call[] = [];
  const changed = signal();
  const sessions: string[] = [];
  const handle = (client: Asker, method: string, params: unknown): Promise<Handled> => {
    const call = { client: client.name, method, params };
    calls.push(call);
    sessions.push(client.session);
    changed.notify();
    return answer(call, calls.length - 1);
  };
  return { calls, sessions, handle, until: (count: number) => changed.until(() => calls.length >= count, `${count} dispatcher calls`) };
};

const recordingLog = (file: string) => {
  const log = createActivityLog(file, LIMITS.logMaxBytes, LIMITS.logMemoryEntries, () => undefined);
  const changed = signal();
  const activity: ActivityLog = {
    record: (entry) => {
      log.record(entry);
      changed.notify();
    },
    recent: log.recent,
  };
  return {
    activity,
    file,
    entries: log.recent,
    until: (count: number, ms: number = WAIT_MS) => changed.until(() => log.recent().length >= count, `${count} activity entries`, ms),
  };
};

const clientsRecorder = () => {
  const calls: (readonly string[])[] = [];
  const changed = signal();
  return {
    calls,
    record: (clients: readonly string[]): void => {
      calls.push([...clients]);
      changed.notify();
    },
    until: (condition: (latest: readonly string[] | undefined) => boolean, what: string) => changed.until(() => condition(calls.at(-1)), what),
  };
};

type EntryExtra = { readonly path?: string; readonly changeId?: string };

const entry = (client: string, method: string, outcome: { readonly ok: true } | { readonly ok: false; readonly code: ErrorCode }, extra: EntryExtra = {}): ActivityEntry => ({
  time: START_ISO,
  client,
  method,
  ...extra,
  ...outcome,
});

const helloFrame = (id: number, token: string, name = 'Claude Code') => ({ id, method: 'hello', params: { protocol: 1, token, client: { name, version: '1.0.0' } } });

const helloOk = (id: number, level: Level) => ({ id, ok: true, result: { protocol: 1, pluginVersion: '0.1.0', vaultName: 'Vault', level } });

const requestFrame = (id: number, method = 'notes.read', params: unknown = { path: 'a.md' }) => ({ id, method, params });

const failure = (id: number | null, code: string, message: string) => ({ id, ok: false, error: { code, message } });

const lineOf = (value: unknown): string => `${JSON.stringify(value)}\n`;

const idOf = (value: unknown): unknown => (typeof value === 'object' && value !== null && 'id' in value ? value.id : undefined);

let dir = '';
let cleanups: (() => Promise<void> | void)[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ghs-'));
  cleanups = [];
});

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  rmSync(dir, { recursive: true, force: true });
});

const shortPath = (name: string): string => {
  const path = join(dir, name);
  const bytes = Buffer.byteLength(path);
  if (bytes > SOCKET_PATH_MAX) throw new Error(`the test socket path is ${bytes} bytes, over the ${SOCKET_PATH_MAX} a socket path may have: shorten the temporary directory`);
  return path;
};

type TestClient = {
  readonly socket: Socket;
  readonly send: (value: unknown) => void;
  readonly sendRaw: (data: string | Buffer) => void;
  readonly nextLine: (what?: string) => Promise<string>;
  readonly next: (what?: string) => Promise<unknown>;
  readonly connected: () => Promise<void>;
  readonly closed: (ms?: number) => Promise<void>;
  readonly gone: (ms?: number) => Promise<void>;
  readonly isClosed: () => boolean;
};

const connect = (path: string, allowHalfOpen = false): TestClient => {
  const socket = allowHalfOpen ? createConnection({ path, allowHalfOpen: true }) : createConnection(path);
  const lines: string[] = [];
  const changed = signal();
  let pending: Buffer[] = [];
  let read = 0;
  let isConnected = false;
  let isClosed = false;
  let isGone = false;
  const markClosed = (): void => {
    isClosed = true;
    changed.notify();
  };
  socket.on('error', markClosed);
  socket.on('end', markClosed);
  socket.on('close', () => {
    isGone = true;
    markClosed();
  });
  socket.on('connect', () => {
    isConnected = true;
    changed.notify();
  });
  socket.on('data', (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(0x0a); end !== -1; end = chunk.indexOf(0x0a, start)) {
      lines.push(Buffer.concat([...pending, chunk.subarray(start, end)]).toString('utf8'));
      pending = [];
      start = end + 1;
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
    changed.notify();
  });
  cleanups.push(() => {
    socket.destroy();
  });
  const sendRaw = (data: string | Buffer): void => {
    socket.write(data);
  };
  const nextLine = async (what = 'reply'): Promise<string> => {
    await changed.until(() => lines.length > read || isClosed, what);
    const line = lines[read];
    if (line === undefined) throw new Error(`the connection closed before the ${what} arrived`);
    read += 1;
    return line;
  };
  return {
    socket,
    send: (value) => sendRaw(lineOf(value)),
    sendRaw,
    nextLine,
    next: async (what) => {
      const value: unknown = JSON.parse(await nextLine(what));
      return value;
    },
    connected: () => changed.until(() => isConnected, 'connection'),
    closed: (ms = WAIT_MS) => changed.until(() => isClosed, 'close of the connection', ms),
    gone: (ms = WAIT_MS) => changed.until(() => isGone, 'close of the socket', ms),
    isClosed: () => isClosed,
  };
};

const codeOf = (error: Error): string => ('code' in error && typeof error.code === 'string' ? error.code : error.message);

const writeOutcome = (socket: Socket, data: string): Promise<string> =>
  within(
    new Promise<string>((resolve) => {
      socket.write(data, (error) => resolve(error instanceof Error ? codeOf(error) : 'written'));
    }),
    WAIT_MS,
    'outcome of a write',
  );

const greet = async (client: TestClient, name = 'Claude Code', level: Level = 'read'): Promise<void> => {
  client.send(helloFrame(1, TOKEN, name));
  expect(await client.next('hello reply')).toEqual(helloOk(1, level));
};

type Setup = {
  readonly socketPath?: string;
  readonly limits?: Partial<ServerLimits>;
  readonly level?: () => Level;
  readonly answer?: Answer;
  readonly clock?: Clock;
  readonly onEvent?: (event: LiveEvent) => void;
};

const TEST_LIMITS: ServerLimits = { ...DEFAULT_SERVER_LIMITS, helloTimeoutMs: 2000 };

const createBridge = (setup: Setup = {}) => {
  const socketPath = setup.socketPath ?? shortPath('s.sock');
  const dispatcher = stubDispatcher(setup.answer ?? echo);
  const log = recordingLog(join(dir, 'a.log'));
  const clients = clientsRecorder();
  const events: LiveEvent[] = [];
  const server: BridgeServer = createBridgeServer({
    socketPath,
    token: TOKEN,
    pluginVersion: '0.1.0',
    vaultName: 'Vault',
    level: setup.level ?? (() => 'read'),
    dispatcher,
    activity: log.activity,
    clock: setup.clock ?? manualClock().clock,
    onClientsChanged: clients.record,
    onEvent: setup.onEvent ?? ((event) => events.push(event)),
    limits: { ...TEST_LIMITS, ...setup.limits },
  });
  cleanups.push(() => server.stop());
  return { server, socketPath, dispatcher, log, clients, events };
};

const startBridge = async (setup: Setup = {}) => {
  const bridge = createBridge(setup);
  expect(await bridge.server.start()).toEqual({ ok: true, value: true });
  return bridge;
};

const listenPlain = (path: string): Promise<Server> =>
  new Promise((resolve, reject) => {
    const plain = createServer((socket) => socket.destroy());
    plain.on('error', reject);
    cleanups.push(() => new Promise<void>((done) => plain.close(() => done())));
    plain.listen(path, () => resolve(plain));
  });

const closePlain = (plain: Server): Promise<void> => new Promise((resolve) => plain.close(() => resolve()));

const staleSocketAt = async (socketPath: string): Promise<void> => {
  const elsewhere = shortPath('o.sock');
  const plain = await listenPlain(elsewhere);
  renameSync(elsewhere, socketPath);
  await closePlain(plain);
  expect(lstatSync(socketPath).isSocket()).toBe(true);
};

const microtasks = async (count: number): Promise<void> => {
  for (let turn = 0; turn < count; turn += 1) await Promise.resolve();
};

const nothingListens = (path: string): Promise<boolean> =>
  within(
    new Promise<boolean>((resolve) => {
      const probe = createConnection({ path });
      probe.on('error', () => resolve(true));
      probe.on('connect', () => {
        probe.destroy();
        resolve(false);
      });
    }),
    WAIT_MS,
    'outcome of a connection',
  );

describe('server limits', () => {
  it('builds the default limits from LIMITS', () => {
    expect(DEFAULT_SERVER_LIMITS).toEqual({
      maxFrameBytes: LIMITS.maxFrameBytes,
      maxConnections: LIMITS.maxConnections,
      helloTimeoutMs: LIMITS.helloTimeoutMs,
      maxQueuedRequests: LIMITS.maxQueuedRequests,
      rateCapacity: LIMITS.rateCapacity,
      rateRefillPerSecond: LIMITS.rateRefillPerSecond,
      staleSocketProbeMs: LIMITS.staleSocketProbeMs,
      acceptedHellosPerWindow: LIMITS.acceptedHellosPerWindow,
      helloWindowMs: LIMITS.helloWindowMs,
    });
  });
});

describe('start and stop', () => {
  it('after start the socket file exists with mode 0600; after stop it is gone and open connections are closed', async () => {
    const { server, socketPath } = await startBridge();
    const stats = lstatSync(socketPath);
    expect(stats.isSocket()).toBe(true);
    expect(stats.mode & 0o777).toBe(0o600);
    const greeted = connect(socketPath);
    await greet(greeted);
    const silent = connect(socketPath);
    await silent.connected();
    await within(server.stop(), WAIT_MS, 'stop');
    expect(existsSync(socketPath)).toBe(false);
    await greeted.closed();
    await silent.closed();
  });

  it('stop resolves while the dispatcher holds a request, and that request still gets its activity entry', async () => {
    const held = gate();
    const { server, socketPath, dispatcher, log } = await startBridge({ answer: () => held.opened.then(() => handled(ok({}), 'a.md')) });
    const client = connect(socketPath);
    await greet(client);
    client.send(requestFrame(2));
    await dispatcher.until(1);
    await within(server.stop(), WAIT_MS, 'stop');
    await client.closed();
    expect(log.entries()).toEqual([]);
    held.open();
    await log.until(1);
    expect(log.entries()).toEqual([entry('Claude Code', 'notes.read', { ok: true }, { path: 'a.md' })]);
  });

  it('replaces a stale socket file that nothing listens on', async () => {
    const socketPath = shortPath('s.sock');
    const plain = await listenPlain(shortPath('o.sock'));
    renameSync(shortPath('o.sock'), socketPath);
    await closePlain(plain);
    expect(lstatSync(socketPath).isSocket()).toBe(true);
    await startBridge({ socketPath });
    expect(lstatSync(socketPath).mode & 0o777).toBe(0o600);
    await greet(connect(socketPath));
  });

  it('removes a link left at the socket path and leaves its target alone', async () => {
    const socketPath = shortPath('s.sock');
    const target = join(dir, 'target');
    writeFileSync(target, 'kept');
    symlinkSync(target, socketPath);
    await startBridge({ socketPath });
    expect(readFileSync(target, 'utf8')).toBe('kept');
    expect(lstatSync(socketPath).isSocket()).toBe(true);
    await greet(connect(socketPath));
  });

  it('refuses to start over a directory at the socket path and leaves it alone', async () => {
    const socketPath = shortPath('s.sock');
    mkdirSync(socketPath);
    writeFileSync(join(socketPath, 'inside'), 'kept');
    const { server } = createBridge({ socketPath });
    expect((await server.start()).ok).toBe(false);
    expect(readFileSync(join(socketPath, 'inside'), 'utf8')).toBe('kept');
  });

  it('returns an error when another server is listening on the path, and the other server keeps working', async () => {
    const first = await startBridge();
    const second = createBridge({ socketPath: first.socketPath });
    const started = await second.server.start();
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error).toContain('Another instance');
    await second.server.stop();
    expect(lstatSync(first.socketPath).isSocket()).toBe(true);
    await greet(connect(first.socketPath));
  });

  it('returns an error that says the path is too long for a socket path of 101 bytes', async () => {
    const prefix = Buffer.byteLength(join(dir, 'x')) - 1;
    const socketPath = join(dir, 'x'.repeat(101 - prefix));
    expect(Buffer.byteLength(socketPath)).toBe(101);
    const { server } = createBridge({ socketPath });
    const started = await server.start();
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error).toContain('too long');
    expect(existsSync(socketPath)).toBe(false);
  });

  it('refuses socket paths that are not absolute with one sentence, never rejects, and makes no file in the working directory', async () => {
    const before = readdirSync('.');
    for (const socketPath of ['0', ' 0 ', '0x0', '65536', '1e9', 'relative/k.sock', '']) {
      const { server } = createBridge({ socketPath });
      await expect(server.start()).resolves.toEqual(err(NOT_ABSOLUTE_MESSAGE));
    }
    expect(readdirSync('.')).toEqual(before);
  });

  it('resolves with an error, and does not reject, for an absolute socket path that holds a NUL character', async () => {
    const { server } = createBridge({ socketPath: join(dir, 'a\u0000b.sock') });
    const started = await server.start();
    expect(started.ok).toBe(false);
  });

  it('refuses as too long a socket path of 90 characters and 102 bytes', async () => {
    const twoByteCharacters = 12 - (Buffer.byteLength(dir) - dir.length);
    const socketPath = join(dir, `${'\u00e9'.repeat(twoByteCharacters)}${'x'.repeat(90 - dir.length - 1 - twoByteCharacters)}`);
    expect(socketPath).toHaveLength(90);
    expect(Buffer.byteLength(socketPath)).toBe(102);
    const { server } = createBridge({ socketPath });
    expect(await server.start()).toEqual(err('The socket path is too long: 102 bytes, at most 100.'));
    expect(existsSync(socketPath)).toBe(false);
  });

  it('starts on a socket path of exactly 100 bytes', async () => {
    const prefix = Buffer.byteLength(join(dir, 'x')) - 1;
    const socketPath = join(dir, 'x'.repeat(100 - prefix));
    expect(Buffer.byteLength(socketPath)).toBe(100);
    await startBridge({ socketPath });
    await greet(connect(socketPath));
  });
});

describe('starting and stopping', () => {
  const startThenStop = async (socketPath: string, turns: number): Promise<Result<true, string>> => {
    const { server } = createBridge({ socketPath });
    const started = server.start();
    await microtasks(turns);
    const stopped = server.stop();
    const result = await within(started, 1000, `start with stop ${turns} microtask turns after it`);
    await within(stopped, 1000, 'stop');
    return result;
  };

  it('start and stop in the same turn, or stop 1 to 20 microtask turns later: start resolves with an error, nothing listens and no socket file is left', async () => {
    for (const turns of [0, 1, 2, 3, 5, 8, 20]) {
      const socketPath = shortPath(`t${turns}.sock`);
      expect((await startThenStop(socketPath, turns)).ok).toBe(false);
      expect(await nothingListens(socketPath)).toBe(true);
      expect(existsSync(socketPath)).toBe(false);
    }
  });

  it('with a stale socket file, stop while start waits for its probe: start resolves with an error and nothing listens', async () => {
    for (const turns of [0, 1, 5, 20]) {
      const socketPath = shortPath(`p${turns}.sock`);
      await staleSocketAt(socketPath);
      expect((await startThenStop(socketPath, turns)).ok).toBe(false);
      expect(await nothingListens(socketPath)).toBe(true);
    }
  });

  it('a second start after one that succeeded, and a start after stop, resolve with the starts-once sentence and touch nothing; a new server then starts', async () => {
    const { server, socketPath } = await startBridge();
    const inode = lstatSync(socketPath).ino;
    expect(await server.start()).toEqual(err(STARTS_ONCE_MESSAGE));
    expect(lstatSync(socketPath).ino).toBe(inode);
    await greet(connect(socketPath));
    await server.stop();
    expect(await server.start()).toEqual(err(STARTS_ONCE_MESSAGE));
    expect(existsSync(socketPath)).toBe(false);
    await startBridge({ socketPath });
    await greet(connect(socketPath), 'Again');
  });

  it('a second start after one refused because another server listened resolves with the starts-once sentence, also once that server has stopped', async () => {
    const socketPath = shortPath('s.sock');
    const plain = await listenPlain(socketPath);
    const { server } = createBridge({ socketPath });
    expect((await server.start()).ok).toBe(false);
    expect(await server.start()).toEqual(err(STARTS_ONCE_MESSAGE));
    await closePlain(plain);
    expect(await server.start()).toEqual(err(STARTS_ONCE_MESSAGE));
    expect(existsSync(socketPath)).toBe(false);
    await startBridge({ socketPath });
    await greet(connect(socketPath));
  });

  it('a start after stop resolves with the starts-once sentence also when no start came before', async () => {
    const { server, socketPath } = createBridge();
    await server.stop();
    expect(await server.start()).toEqual(err(STARTS_ONCE_MESSAGE));
    expect(existsSync(socketPath)).toBe(false);
  });
});

describe('hello', () => {
  it('returns the protocol, plugin version, vault name and level, reports and lists the cleaned name, and removes it on disconnect', async () => {
    const { server, socketPath, clients } = await startBridge();
    const client = connect(socketPath);
    client.send(helloFrame(1, TOKEN, 'Claude <Code>'));
    expect(await client.next()).toEqual(helloOk(1, 'read'));
    expect(clients.calls).toEqual([['Claude Code']]);
    expect(server.clients()).toEqual(['Claude Code']);
    client.socket.end();
    await clients.until((latest) => latest?.length === 0, 'removal of the client');
    expect(clients.calls).toEqual([['Claude Code'], []]);
    expect(server.clients()).toEqual([]);
  });

  it('lists one name for each connection, in connection order, with a number added to a name already open', async () => {
    const { server, socketPath } = await startBridge();
    await greet(connect(socketPath), 'First');
    await greet(connect(socketPath), 'Second');
    await greet(connect(socketPath), 'First');
    expect(server.clients()).toEqual(['First', 'Second', 'First 2']);
  });

  it('with level off, a correct hello succeeds and holds off, and a request after it reaches the stub dispatcher', async () => {
    const { socketPath, dispatcher } = await startBridge({ level: () => 'off' });
    const client = connect(socketPath);
    await greet(client, 'Claude Code', 'off');
    client.send(requestFrame(2));
    expect(await client.next()).toEqual({ id: 2, ok: true, result: { echo: 'notes.read' } });
    expect(dispatcher.calls).toEqual([{ client: 'Claude Code', method: 'notes.read', params: { path: 'a.md' } }]);
  });

  it('reports the level as it is when each hello is answered', async () => {
    let level: Level = 'read';
    const { socketPath } = await startBridge({ level: () => level });
    await greet(connect(socketPath), 'First', 'read');
    level = 'edit';
    await greet(connect(socketPath), 'Second', 'edit');
  });

  it('lists a hello with the name you as agent', async () => {
    const { server, socketPath } = await startBridge();
    await greet(connect(socketPath), 'you');
    expect(server.clients()).toEqual(['agent']);
  });

  it('two clients named same are same and same 2 everywhere, and a later same takes the name that was freed', async () => {
    const { server, socketPath, dispatcher, log, clients } = await startBridge();
    const first = connect(socketPath);
    await greet(first, 'same');
    const second = connect(socketPath);
    await greet(second, 'same');
    expect(server.clients()).toEqual(['same', 'same 2']);
    expect(clients.calls.at(-1)).toEqual(['same', 'same 2']);
    second.send(requestFrame(2));
    expect(await second.next()).toEqual({ id: 2, ok: true, result: { echo: 'notes.read' } });
    expect(dispatcher.calls).toEqual([{ client: 'same 2', method: 'notes.read', params: { path: 'a.md' } }]);
    expect(log.entries()).toEqual([entry('same 2', 'notes.read', { ok: true })]);
    first.socket.end();
    await clients.until((latest) => latest?.length === 1, 'removal of the first client');
    await greet(connect(socketPath), 'same');
    expect(server.clients()).toEqual(['same 2', 'same']);
  });

  it('with same 2 open first and then two named same, the list is same 2, same, same 3; a wrong token under the name same is logged as same', async () => {
    const { server, socketPath, log } = await startBridge();
    await greet(connect(socketPath), 'same 2');
    await greet(connect(socketPath), 'same');
    await greet(connect(socketPath), 'same');
    expect(server.clients()).toEqual(['same 2', 'same', 'same 3']);
    const refused = connect(socketPath);
    refused.send(helloFrame(1, WRONG_TOKEN, 'same'));
    expect(await refused.next()).toEqual(failure(1, 'UNAUTHORIZED', UNAUTHORIZED_MESSAGE));
    await refused.closed();
    expect(log.entries()).toEqual([entry('same', 'hello', { ok: false, code: 'UNAUTHORIZED' })]);
  });
});

describe('refusals before hello', () => {
  const refusedBeforeHello = async (send: (client: TestClient) => void, id: number | null, limits: Partial<ServerLimits> = {}) => {
    const bridge = await startBridge({ limits });
    const client = connect(bridge.socketPath);
    send(client);
    expect(await client.next('refusal')).toEqual(failure(id, 'UNAUTHORIZED', UNAUTHORIZED_MESSAGE));
    await client.closed();
    expect(bridge.dispatcher.calls).toEqual([]);
    expect(bridge.clients.calls).toEqual([]);
    return bridge;
  };

  it('a wrong token gets UNAUTHORIZED and the connection closes', async () => {
    const { log } = await refusedBeforeHello((client) => client.send(helloFrame(1, WRONG_TOKEN, 'Claude <Code>')), 1);
    expect(log.entries()).toEqual([entry('Claude Code', 'hello', { ok: false, code: 'UNAUTHORIZED' })]);
  });

  it('a first request that is not hello gets UNAUTHORIZED and the connection closes', async () => {
    const { log } = await refusedBeforeHello((client) => client.send(requestFrame(7)), 7);
    expect(log.entries()).toEqual([entry('unknown', 'notes.read', { ok: false, code: 'UNAUTHORIZED' })]);
  });

  it('a first line that is not JSON gets UNAUTHORIZED and the connection closes', async () => {
    const { log } = await refusedBeforeHello((client) => client.sendRaw('not json\n'), null);
    expect(log.entries()).toEqual([entry('unknown', 'unknown', { ok: false, code: 'UNAUTHORIZED' })]);
  });

  it('a first line that is empty gets UNAUTHORIZED and the connection closes', async () => {
    const { log } = await refusedBeforeHello((client) => client.sendRaw('\n'), null);
    expect(log.entries()).toEqual([entry('unknown', 'unknown', { ok: false, code: 'UNAUTHORIZED' })]);
  });

  it('a first line that is not valid UTF-8 gets UNAUTHORIZED and the connection closes', async () => {
    const { log } = await refusedBeforeHello((client) => client.sendRaw(Buffer.from([0xff, 0xfe, 0x0a])), null);
    expect(log.entries()).toEqual([entry('unknown', 'unknown', { ok: false, code: 'UNAUTHORIZED' })]);
  });

  it('a first line over maxFrameBytes gets UNAUTHORIZED and the connection closes', async () => {
    const { log } = await refusedBeforeHello((client) => client.sendRaw(`${'x'.repeat(1025)}\n`), null, { maxFrameBytes: 1024 });
    expect(log.entries()).toEqual([entry('unknown', 'unknown', { ok: false, code: 'UNAUTHORIZED' })]);
  });

  it('a hello whose params do not parse gets UNAUTHORIZED under the name unknown', async () => {
    const malformed = { id: 3, method: 'hello', params: { protocol: 1, token: TOKEN, client: { name: 'Claude Code', version: '1.0.0' }, extra: true } };
    const { log } = await refusedBeforeHello((client) => client.send(malformed), 3);
    expect(log.entries()).toEqual([entry('unknown', 'hello', { ok: false, code: 'UNAUTHORIZED' })]);
  });

  it('silence past the timeout gets UNAUTHORIZED and the connection closes', async () => {
    const { log } = await refusedBeforeHello(() => undefined, null, { helloTimeoutMs: 100 });
    expect(log.entries()).toEqual([entry('unknown', 'unknown', { ok: false, code: 'UNAUTHORIZED' })]);
  });

  it('a connection that closes without sending a line gets no activity entry', async () => {
    const { socketPath, log, clients } = await startBridge();
    const client = connect(socketPath);
    await client.connected();
    client.socket.end();
    await client.closed();
    const second = connect(socketPath);
    await greet(second);
    expect(log.entries()).toEqual([]);
    expect(clients.calls).toEqual([['Claude Code']]);
  });

  it('no activity entry and no reply on any path contains the token', async () => {
    const { socketPath, log } = await startBridge({ answer: () => Promise.resolve(handled(err({ code: 'NOT_FOUND', message: 'No such note.' }), 'a.md')) });
    const replies: string[] = [];
    const refusals: unknown[] = [
      helloFrame(1, WRONG_TOKEN),
      requestFrame(2),
      { id: 3, method: 'hello', params: { protocol: 1, token: TOKEN, client: { name: 'x', version: '1' }, extra: true } },
      { id: 4, method: 'hello', params: { protocol: 2, token: TOKEN, client: { name: 'x', version: '1' } } },
    ];
    for (const refusal of refusals) {
      const client = connect(socketPath);
      client.send(refusal);
      replies.push(await client.nextLine());
      await client.closed();
    }
    const client = connect(socketPath);
    await greet(client);
    client.send(helloFrame(5, TOKEN));
    replies.push(await client.nextLine());
    client.send(requestFrame(6));
    replies.push(await client.nextLine());
    client.sendRaw(`{"id":7,"method":"notes.read","params":{},"${TOKEN}":1}\n`);
    replies.push(await client.nextLine());
    expect(log.entries()).toHaveLength(7);
    expect(JSON.stringify(log.entries())).not.toContain(TOKEN);
    expect(readFileSync(log.file, 'utf8')).not.toContain(TOKEN);
    expect(replies.slice(0, 6).join('\n')).not.toContain(TOKEN);
  });
});

describe('a second hello', () => {
  it('gets BAD_REQUEST with its id, whether its token is right or wrong; the dispatcher, the client list and onClientsChanged are not touched', async () => {
    const { server, socketPath, dispatcher, log, clients } = await startBridge();
    const client = connect(socketPath);
    await greet(client, 'First');
    client.send(helloFrame(2, TOKEN, 'Second'));
    expect(await client.next()).toEqual(failure(2, 'BAD_REQUEST', HELLO_AGAIN_MESSAGE));
    client.send(helloFrame(3, WRONG_TOKEN, 'Third'));
    expect(await client.next()).toEqual(failure(3, 'BAD_REQUEST', HELLO_AGAIN_MESSAGE));
    client.send(requestFrame(4));
    expect(await client.next()).toEqual({ id: 4, ok: true, result: { echo: 'notes.read' } });
    expect(dispatcher.calls).toEqual([{ client: 'First', method: 'notes.read', params: { path: 'a.md' } }]);
    expect(server.clients()).toEqual(['First']);
    expect(clients.calls).toEqual([['First']]);
    expect(log.entries()).toEqual([
      entry('First', 'hello', { ok: false, code: 'BAD_REQUEST' }),
      entry('First', 'hello', { ok: false, code: 'BAD_REQUEST' }),
      entry('First', 'notes.read', { ok: true }),
    ]);
  });
});

describe('a second hello in its turn', () => {
  it('a second hello behind a request the stub holds gets no reply until the stub lets go', async () => {
    const held = gate();
    const { socketPath, dispatcher } = await startBridge({ answer: holdingFirst(held) });
    const client = connect(socketPath);
    await greet(client);
    client.send(requestFrame(2));
    await dispatcher.until(1);
    client.send(helloFrame(3, TOKEN));
    client.sendRaw('\n');
    expect(await client.next('reply to the empty line')).toEqual(failure(null, 'BAD_REQUEST', NOT_JSON_MESSAGE));
    held.open();
    expect(await client.next()).toEqual({ id: 2, ok: true, result: { held: true } });
    expect(await client.next()).toEqual(failure(3, 'BAD_REQUEST', HELLO_AGAIN_MESSAGE));
  });

  it('with rateCapacity 3, a request, a second hello and a request leave nothing for a fourth, which gets RATE_LIMITED', async () => {
    const held = gate();
    const { socketPath, dispatcher } = await startBridge({ limits: { rateCapacity: 3 }, answer: holdingFirst(held) });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw([requestFrame(2), helloFrame(3, TOKEN), requestFrame(4), requestFrame(5)].map((frame) => lineOf(frame)).join(''));
    await dispatcher.until(1);
    held.open();
    const replies = [await client.next(), await client.next(), await client.next(), await client.next()];
    expect(replies.find((reply) => idOf(reply) === 5)).toEqual(failure(5, 'RATE_LIMITED', RATE_MESSAGE));
    expect(replies.filter((reply) => idOf(reply) !== 5)).toEqual([
      { id: 2, ok: true, result: { held: true } },
      failure(3, 'BAD_REQUEST', HELLO_AGAIN_MESSAGE),
      { id: 4, ok: true, result: { echo: 'notes.read' } },
    ]);
  });
});

describe('a client that connects again and again', () => {
  const HELLOS_MESSAGE = 'Too many connections in a short time. Wait a moment and try again.';

  const visit = async (socketPath: string, token = TOKEN, name = 'churn'): Promise<unknown> => {
    const client = connect(socketPath);
    client.send(helloFrame(1, token, name));
    const reply = await client.next('hello reply');
    client.socket.destroy();
    await client.gone();
    return reply;
  };

  const visits = async (socketPath: string, count: number, token = TOKEN): Promise<readonly unknown[]> => {
    const replies: unknown[] = [];
    for (let index = 0; index < count; index += 1) replies.push(await visit(socketPath, token));
    return replies;
  };

  const accepted = (replies: readonly unknown[]): number => replies.filter((reply) => typeof reply === 'object' && reply !== null && 'ok' in reply && reply.ok === true).length;

  it('is let in ten times in ten seconds and then refused, logged and closed', async () => {
    const { socketPath, log, clients } = await startBridge({ limits: { acceptedHellosPerWindow: 10 } });
    expect(accepted(await visits(socketPath, 10))).toBe(10);
    const joins = clients.calls.filter((names) => names.length === 1).length;
    const client = connect(socketPath);
    client.sendRaw([helloFrame(7, TOKEN, 'churn <x>'), requestFrame(8)].map(lineOf).join(''));
    expect(await client.next()).toEqual(failure(7, 'RATE_LIMITED', HELLOS_MESSAGE));
    await client.closed();
    expect(log.entries()).toEqual([entry('churn x', 'hello', { ok: false, code: 'RATE_LIMITED' })]);
    expect([joins, clients.calls.filter((names) => names.length === 1).length]).toEqual([10, 10]);
  });

  it('is let in again once the first of the ten is ten seconds old', async () => {
    const time = manualClock();
    const { socketPath } = await startBridge({ clock: time.clock, limits: { acceptedHellosPerWindow: 2 } });
    await visits(socketPath, 1);
    time.advance(6000);
    await visits(socketPath, 1);
    time.advance(3999);
    expect(accepted(await visits(socketPath, 1))).toBe(0);
    time.advance(1);
    expect(accepted(await visits(socketPath, 2))).toBe(1);
    time.advance(6000);
    expect(accepted(await visits(socketPath, 2))).toBe(1);
  });

  it('is counted by the hellos that were accepted, and a wrong token is told nothing else', async () => {
    const { socketPath } = await startBridge({ limits: { acceptedHellosPerWindow: 1 } });
    await visits(socketPath, 3, WRONG_TOKEN);
    expect(accepted(await visits(socketPath, 1))).toBe(1);
    expect(await visits(socketPath, 1, WRONG_TOKEN)).toEqual([failure(1, 'UNAUTHORIZED', UNAUTHORIZED_MESSAGE)]);
  });

  it('raises one event a second for those refusals, under the name of the first client turned away', async () => {
    const time = manualClock();
    const { socketPath, events } = await startBridge({ clock: time.clock, limits: { acceptedHellosPerWindow: 1 } });
    await visits(socketPath, 1);
    await visit(socketPath, TOKEN, 'other <x>');
    await visits(socketPath, 3);
    time.advance(999);
    await visits(socketPath, 2);
    time.advance(1);
    await visits(socketPath, 2);
    const refusal = (ms: number, client: string): LiveEvent => ({ kind: 'result', time: new Date(START_TIME + ms).toISOString(), origin: 'agent', client, method: 'hello', path: null, ok: false, code: 'RATE_LIMITED', changeId: null });
    expect(events).toEqual([refusal(0, 'other x'), refusal(1000, 'churn')]);
  });
});

describe('the live events of what the server refuses itself', () => {
  const refused = (code: ErrorCode, method: 'notes.read' | 'unknown', time = START_ISO): LiveEvent => ({ kind: 'result', time, origin: 'agent', client: 'Claude Code', method, path: null, ok: false, code, changeId: null });

  it.each([
    { name: 'a second hello', line: lineOf(helloFrame(2, TOKEN)), event: refused('BAD_REQUEST', 'unknown') },
    { name: 'a line that is not JSON', line: 'not json\n', event: refused('BAD_REQUEST', 'unknown') },
    { name: 'a line that is not UTF-8', line: Buffer.from([0x7b, 0xff, 0x7d, 0x0a]), event: refused('BAD_REQUEST', 'unknown') },
    { name: 'a line that is too long', line: `${'x'.repeat(1025)}\n`, event: refused('BAD_REQUEST', 'unknown') },
  ])('raise one for $name', async ({ line, event }) => {
    const { socketPath, events, dispatcher } = await startBridge({ limits: { maxFrameBytes: 1024 } });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw(line);
    expect(await client.next()).toMatchObject({ ok: false });
    expect(events).toEqual([event]);
    for (const session of dispatcher.sessions) expect(JSON.stringify(events)).not.toContain(session);
  });

  it('raise one for the rate limit and one for the full queue, with the method of the line', async () => {
    const hold = { answer: () => new Promise<Handled>(() => undefined) };
    for (const limits of [{ rateCapacity: 1 }, { maxQueuedRequests: 0 }]) {
      const { socketPath, events } = await startBridge({ ...hold, limits, socketPath: shortPath(`${Object.keys(limits).join('')}.s`) });
      const client = connect(socketPath);
      await greet(client);
      client.sendRaw([requestFrame(2), requestFrame(3)].map(lineOf).join(''));
      expect(await client.next()).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } });
      expect(events).toEqual([refused('RATE_LIMITED', 'notes.read')]);
    }
  });

  it('raise one for each code in each second and each connection, while every refusal is answered and logged', async () => {
    const time = manualClock();
    const { socketPath, events, log } = await startBridge({ clock: time.clock });
    const [client, other] = [connect(socketPath), connect(socketPath)];
    await greet(client);
    await greet(other, 'other');
    const refuse = async (from: TestClient, count: number): Promise<void> => {
      from.sendRaw('x\n'.repeat(count));
      for (let index = 0; index < count; index += 1) expect(await from.next()).toMatchObject({ ok: false });
    };
    await refuse(client, 40);
    time.advance(999);
    await refuse(client, 1);
    await refuse(other, 2);
    time.advance(1);
    await refuse(client, 2);
    const at = (ms: number): string => new Date(START_TIME + ms).toISOString();
    expect(events).toEqual([refused('BAD_REQUEST', 'unknown'), { ...refused('BAD_REQUEST', 'unknown', at(999)), client: 'other' }, refused('BAD_REQUEST', 'unknown', at(1000))]);
    expect(log.entries()).toHaveLength(45);
  });

  it('raise none before a hello is accepted, and a listener that throws changes nothing', async () => {
    const { socketPath, events } = await startBridge({ limits: { maxFrameBytes: 1024, rateCapacity: 1 } });
    for (const line of ['not json\n', `${'x'.repeat(1025)}\n`, [requestFrame(1), requestFrame(2), requestFrame(3)].map(lineOf).join('')]) {
      const early = connect(socketPath);
      early.sendRaw(line);
      expect(await early.next()).toMatchObject({ ok: false });
      await early.closed();
    }
    expect(events).toEqual([]);
    const failing = await startBridge({
      socketPath: shortPath('t.s'),
      onEvent: () => {
        throw new Error('listener');
      },
    });
    const client = connect(failing.socketPath);
    await greet(client);
    client.sendRaw('not json\n');
    expect(await client.next()).toEqual(failure(null, 'BAD_REQUEST', NOT_JSON_MESSAGE));
    client.send(requestFrame(2));
    expect(await client.next()).toMatchObject({ id: 2, ok: true });
  });
});

describe('requests after hello', () => {
  it('reach the dispatcher with the cleaned client name, and the reply carries the same id', async () => {
    const { socketPath, dispatcher } = await startBridge();
    const client = connect(socketPath);
    await greet(client, 'Claude <Code>');
    client.send(requestFrame(42, 'notes.read', { path: 'Notes/a.md' }));
    expect(await client.next()).toEqual({ id: 42, ok: true, result: { echo: 'notes.read' } });
    expect(dispatcher.calls).toEqual([{ client: 'Claude Code', method: 'notes.read', params: { path: 'Notes/a.md' } }]);
  });

  it('carry the session of their connection: 12 hexadecimal characters, the same for each request and another for each connection', async () => {
    const { socketPath, dispatcher, server, log, clients } = await startBridge();
    for (const turn of [1, 2]) {
      const client = connect(socketPath);
      await greet(client, 'same');
      client.send(requestFrame(2));
      client.send(requestFrame(3));
      expect([idOf(await client.next()), idOf(await client.next())]).toEqual([2, 3]);
      expect(dispatcher.sessions).toHaveLength(turn * 2);
    }
    const [first, second, third, fourth] = dispatcher.sessions;
    expect(first).toMatch(/^[0-9a-f]+$/u);
    expect(dispatcher.sessions.map((session) => session.length)).toEqual(Array.from({ length: 4 }, () => SESSION_ID_LENGTH));
    expect([second, fourth]).toEqual([first, third]);
    expect(third).not.toBe(first);
    for (const session of dispatcher.sessions) expect(TOKEN).not.toContain(session);
    const shown = JSON.stringify([server.clients(), clients.calls, log.entries(), readFileSync(log.file, 'utf8')]);
    for (const session of dispatcher.sessions) expect(shown).not.toContain(session);
  });

  it('write an activity entry with the path and change id from the dispatcher, and pass its error on', async () => {
    const answers: Handled[] = [
      handled(ok({ path: 'a.md', changeId: '0123456789ab', sha256: 'x' }), 'a.md', '0123456789ab'),
      handled(err({ code: 'FORBIDDEN_PATH', message: 'That path is protected.' }), '.obsidian/app.json'),
    ];
    const { socketPath, log } = await startBridge({ answer: (_call, index) => Promise.resolve(answers[index] ?? handled(ok({}))) });
    const client = connect(socketPath);
    await greet(client);
    client.send(requestFrame(2, 'notes.append', { path: 'a.md', content: 'x' }));
    expect(await client.next()).toEqual({ id: 2, ok: true, result: { path: 'a.md', changeId: '0123456789ab', sha256: 'x' } });
    client.send(requestFrame(3));
    expect(await client.next()).toEqual(failure(3, 'FORBIDDEN_PATH', 'That path is protected.'));
    expect(log.entries()).toEqual([
      entry('Claude Code', 'notes.append', { ok: true }, { path: 'a.md', changeId: '0123456789ab' }),
      entry('Claude Code', 'notes.read', { ok: false, code: 'FORBIDDEN_PATH' }, { path: '.obsidian/app.json' }),
    ]);
  });

  it('log a method that is not known as unknown', async () => {
    const { socketPath, dispatcher, log } = await startBridge();
    const client = connect(socketPath);
    await greet(client);
    client.send(requestFrame(2, 'notes.delete', {}));
    expect(await client.next()).toEqual({ id: 2, ok: true, result: { echo: 'notes.delete' } });
    expect(dispatcher.calls).toEqual([{ client: 'Claude Code', method: 'notes.delete', params: {} }]);
    expect(log.entries()).toEqual([entry('Claude Code', 'unknown', { ok: true })]);
  });

  it('invalid JSON, an empty line, bytes that are not UTF-8 and string params get BAD_REQUEST with id null; the connection stays open and the rate limit is untouched', async () => {
    const { socketPath, dispatcher, log } = await startBridge({ limits: { rateCapacity: 2 } });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw('{"id":2,\n');
    expect(await client.next()).toEqual(failure(null, 'BAD_REQUEST', NOT_JSON_MESSAGE));
    client.sendRaw('\n');
    expect(await client.next()).toEqual(failure(null, 'BAD_REQUEST', NOT_JSON_MESSAGE));
    client.sendRaw(Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a]));
    expect(await client.next()).toEqual(failure(null, 'BAD_REQUEST', NOT_UTF8_MESSAGE));
    client.send(requestFrame(3, 'notes.read', 'a.md'));
    expect(await client.next()).toEqual(failure(null, 'BAD_REQUEST', 'request.params: must be an object'));
    expect(dispatcher.calls).toEqual([]);
    client.send(requestFrame(4));
    expect(await client.next()).toEqual({ id: 4, ok: true, result: { echo: 'notes.read' } });
    expect(dispatcher.calls).toHaveLength(1);
    const unreadable = entry('Claude Code', 'unknown', { ok: false, code: 'BAD_REQUEST' });
    expect(log.entries()).toEqual([unreadable, unreadable, unreadable, unreadable, entry('Claude Code', 'notes.read', { ok: true })]);
  });

  it('a line over maxFrameBytes gets BAD_REQUEST with id null and the connection closes', async () => {
    const { socketPath, dispatcher, log } = await startBridge({ limits: { maxFrameBytes: 1024 } });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw(`${'x'.repeat(1025)}\n`);
    expect(await client.next()).toEqual(failure(null, 'BAD_REQUEST', 'The request is longer than 1024 bytes.'));
    await client.closed();
    expect(dispatcher.calls).toEqual([]);
    expect(log.entries()).toEqual([entry('Claude Code', 'unknown', { ok: false, code: 'BAD_REQUEST' })]);
  });

  it('three requests written together are handled one at a time, in order, even when the first finishes last', async () => {
    const events: string[] = [];
    const first = gate();
    const answer: Answer = (call, index) => {
      const name = JSON.stringify(call.params);
      events.push(`start ${name}`);
      const done = index === 0 ? first.opened : Promise.resolve();
      return done.then(() => {
        events.push(`finish ${name}`);
        return handled(ok({ index }));
      });
    };
    const { socketPath, dispatcher } = await startBridge({ answer });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw([11, 12, 13].map((id) => lineOf(requestFrame(id, 'notes.read', { path: `${id}.md` }))).join(''));
    await dispatcher.until(1);
    await nextTurn();
    expect(dispatcher.calls).toHaveLength(1);
    first.open();
    const replies = [await client.next(), await client.next(), await client.next()];
    expect(replies).toEqual([
      { id: 11, ok: true, result: { index: 0 } },
      { id: 12, ok: true, result: { index: 1 } },
      { id: 13, ok: true, result: { index: 2 } },
    ]);
    expect(events).toEqual([
      'start {"path":"11.md"}',
      'finish {"path":"11.md"}',
      'start {"path":"12.md"}',
      'finish {"path":"12.md"}',
      'start {"path":"13.md"}',
      'finish {"path":"13.md"}',
    ]);
  });

  it('with maxQueuedRequests 2 and a dispatcher that does not finish, the fourth request written gets RATE_LIMITED', async () => {
    const { socketPath, dispatcher, log } = await startBridge({ limits: { maxQueuedRequests: 2 }, answer: () => new Promise<Handled>(() => undefined) });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw([1, 2, 3, 4].map((n) => lineOf(requestFrame(10 + n))).join(''));
    expect(await client.next()).toEqual(failure(14, 'RATE_LIMITED', QUEUE_MESSAGE));
    expect(dispatcher.calls).toHaveLength(1);
    expect(log.entries()).toEqual([entry('Claude Code', 'notes.read', { ok: false, code: 'RATE_LIMITED' })]);
  });

  it('with rateCapacity 4, maxQueuedRequests 1 and a stub that holds, five requests get: held, waiting, the queue sentence twice, then the rate sentence', async () => {
    const held = gate();
    const { socketPath } = await startBridge({ limits: { rateCapacity: 4, maxQueuedRequests: 1 }, answer: holdingFirst(held) });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw([2, 3, 4, 5, 6].map((id) => lineOf(requestFrame(id))).join(''));
    expect([await client.next(), await client.next(), await client.next()]).toEqual([
      failure(4, 'RATE_LIMITED', QUEUE_MESSAGE),
      failure(5, 'RATE_LIMITED', QUEUE_MESSAGE),
      failure(6, 'RATE_LIMITED', RATE_MESSAGE),
    ]);
    held.open();
    expect([await client.next(), await client.next()]).toEqual([
      { id: 2, ok: true, result: { held: true } },
      { id: 3, ok: true, result: { echo: 'notes.read' } },
    ]);
  });

  it('with rateCapacity 2, the third request in a burst gets RATE_LIMITED and the connection stays open', async () => {
    const time = manualClock();
    const { socketPath, dispatcher, log } = await startBridge({ limits: { rateCapacity: 2 }, clock: time.clock });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw([21, 22, 23].map((id) => lineOf(requestFrame(id))).join(''));
    const replies = [await client.next(), await client.next(), await client.next()];
    expect(replies.find((reply) => idOf(reply) === 23)).toEqual(failure(23, 'RATE_LIMITED', RATE_MESSAGE));
    expect(replies.filter((reply) => idOf(reply) !== 23)).toEqual([
      { id: 21, ok: true, result: { echo: 'notes.read' } },
      { id: 22, ok: true, result: { echo: 'notes.read' } },
    ]);
    expect(dispatcher.calls).toHaveLength(2);
    expect(log.entries()).toContainEqual(entry('Claude Code', 'notes.read', { ok: false, code: 'RATE_LIMITED' }));
    time.advance(1000);
    client.send(requestFrame(24));
    expect(await client.next()).toEqual({ id: 24, ok: true, result: { echo: 'notes.read' } });
  });
});

describe('connections', () => {
  it('with maxConnections 1, a second connection gets RATE_LIMITED with id null and is closed', async () => {
    const { socketPath, log } = await startBridge({ limits: { maxConnections: 1 } });
    const first = connect(socketPath);
    await greet(first);
    const second = connect(socketPath);
    expect(await second.next()).toEqual(failure(null, 'RATE_LIMITED', CONNECTIONS_MESSAGE));
    await second.closed();
    first.send(requestFrame(2));
    expect(await first.next()).toEqual({ id: 2, ok: true, result: { echo: 'notes.read' } });
    expect(log.entries()).toEqual([entry('Claude Code', 'notes.read', { ok: true })]);
  });

  it('with maxConnections 1, a refused client that writes hello on connect has the refusal when its socket closes within 1 second, in each of 50 tries; one that sends nothing too', async () => {
    const { server, socketPath, dispatcher, log } = await startBridge({ limits: { maxConnections: 1, helloTimeoutMs: 5000 } });
    await greet(connect(socketPath));
    const refusal = failure(null, 'RATE_LIMITED', CONNECTIONS_MESSAGE);
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const eager = connect(socketPath);
      eager.socket.on('connect', () => eager.send(helloFrame(1, TOKEN, 'Eager')));
      await eager.gone(1000);
      expect(await eager.next(`refusal in try ${attempt + 1}`)).toEqual(refusal);
      expect(server.clients()).toEqual(['Claude Code']);
    }
    const silent = connect(socketPath);
    const refusedAndGone = async (): Promise<void> => {
      expect(await silent.next('refusal')).toEqual(refusal);
      await silent.gone();
    };
    await within(refusedAndGone(), 1000, 'refusal and close of a silent client');
    expect(dispatcher.calls).toEqual([]);
    expect(server.clients()).toEqual(['Claude Code']);
    expect(log.entries()).toEqual([]);
  });

  it('with helloTimeoutMs 400, a refused half-open client has the refusal at once; a byte it writes 200 ms later is taken and one 700 ms later fails with EPIPE', async () => {
    const { socketPath } = await startBridge({ limits: { maxConnections: 1, helloTimeoutMs: 400 } });
    await greet(connect(socketPath));
    const waiting = connect(socketPath, true);
    expect(await waiting.next('refusal')).toEqual(failure(null, 'RATE_LIMITED', CONNECTIONS_MESSAGE));
    await pause(200);
    expect(await writeOutcome(waiting.socket, 'x')).toBe('written');
    await pause(500);
    expect(await writeOutcome(waiting.socket, 'x')).toBe('EPIPE');
  });

  it('only one refused client waits with maxConnections 1: a further one is let go once its refusal is flushed and the waiting one is not; stop resolves within 1 second', async () => {
    const { server, socketPath } = await startBridge({ limits: { maxConnections: 1, helloTimeoutMs: 5000 } });
    await greet(connect(socketPath));
    const refusal = failure(null, 'RATE_LIMITED', CONNECTIONS_MESSAGE);
    const waiting = connect(socketPath, true);
    expect(await waiting.next('refusal of the waiting client')).toEqual(refusal);
    const further = connect(socketPath, true);
    expect(await further.next('refusal of the further client')).toEqual(refusal);
    await pause(300);
    expect(await writeOutcome(further.socket, 'x')).toBe('EPIPE');
    expect(await writeOutcome(waiting.socket, 'x')).toBe('written');
    await within(server.stop(), 1000, 'stop');
  });

  it('a client that ends its side while the stub holds its request is closed by the server within 1 second, and the request is still logged', async () => {
    const held = gate();
    const { server, socketPath, dispatcher, log, clients } = await startBridge({
      limits: { maxConnections: 1, helloTimeoutMs: 5000 },
      answer: (_call, index) => (index === 0 ? held.opened.then(() => handled(ok({}), 'a.md')) : echo(_call, index)),
    });
    const halfOpen = connect(socketPath, true);
    await greet(halfOpen);
    halfOpen.send(requestFrame(2));
    await dispatcher.until(1);
    halfOpen.socket.end();
    await halfOpen.closed(1000);
    await clients.until((latest) => latest?.length === 0, 'removal of the client');
    expect(server.clients()).toEqual([]);
    await greet(connect(socketPath), 'Second');
    held.open();
    await log.until(1);
    expect(log.entries()).toEqual([entry('Claude Code', 'notes.read', { ok: true }, { path: 'a.md' })]);
  });

  it('a client that leaves a large reply untaken and ends its side has its place freed within 1 second', async () => {
    const big = 'a'.repeat(1024 * 1024);
    const { socketPath, dispatcher, log, clients } = await startBridge({
      limits: { maxConnections: 1, helloTimeoutMs: 5000 },
      answer: () => Promise.resolve(handled(ok({ text: big }))),
    });
    const halfOpen = connect(socketPath, true);
    await greet(halfOpen);
    halfOpen.socket.pause();
    halfOpen.send(requestFrame(2));
    await dispatcher.until(1);
    await log.until(1);
    halfOpen.socket.end();
    const freed = async (): Promise<void> => {
      await clients.until((latest) => latest?.length === 0, 'removal of the client');
      await greet(connect(socketPath), 'Second');
    };
    await within(freed(), 1000, 'second hello');
  });

  it('with maxConnections 1, after a half-open client sends a wrong token, a second client completes hello within 1 second', async () => {
    const { socketPath } = await startBridge({ limits: { maxConnections: 1, helloTimeoutMs: 5000 } });
    const halfOpen = connect(socketPath, true);
    halfOpen.send(helloFrame(1, WRONG_TOKEN));
    expect(await halfOpen.next()).toEqual(failure(1, 'UNAUTHORIZED', UNAUTHORIZED_MESSAGE));
    const recovered = async (): Promise<void> => {
      await halfOpen.closed();
      await greet(connect(socketPath), 'Second');
    };
    await within(recovered(), 1000, 'second hello');
  });

  it('with maxConnections 1, after a half-open client sends a first line over maxFrameBytes, a second client completes hello within 1 second', async () => {
    const { socketPath } = await startBridge({ limits: { maxConnections: 1, helloTimeoutMs: 5000, maxFrameBytes: 1024 } });
    const halfOpen = connect(socketPath, true);
    halfOpen.sendRaw(`${'x'.repeat(1025)}\n`);
    expect(await halfOpen.next()).toEqual(failure(null, 'UNAUTHORIZED', UNAUTHORIZED_MESSAGE));
    const recovered = async (): Promise<void> => {
      await halfOpen.closed();
      await greet(connect(socketPath), 'Second');
    };
    await within(recovered(), 1000, 'second hello');
  });

  it('with a half-open client connected after hello, stop resolves within 1 second', async () => {
    const { server, socketPath } = await startBridge({ limits: { maxConnections: 1, helloTimeoutMs: 5000 } });
    const halfOpen = connect(socketPath, true);
    await greet(halfOpen);
    await within(server.stop(), 1000, 'stop');
    await halfOpen.closed();
  });

  it('a client that destroys its socket while its request is in the dispatcher causes no error, and a new connection completes hello', async () => {
    const held = gate();
    const { socketPath, dispatcher, log, clients } = await startBridge({
      answer: (_call, index) => (index === 0 ? held.opened.then(() => handled(ok({}))) : echo(_call, index)),
    });
    const leaving = connect(socketPath);
    await greet(leaving);
    leaving.send(requestFrame(2));
    await dispatcher.until(1);
    leaving.socket.destroy();
    await clients.until((latest) => latest?.length === 0, 'removal of the client');
    held.open();
    await log.until(1);
    await greet(connect(socketPath), 'Second');
  });

  it('a client that connects and destroys its socket at once causes no error, and a new connection completes hello', async () => {
    const { socketPath } = await startBridge();
    connect(socketPath).socket.destroy();
    const connected = connect(socketPath);
    await connected.connected();
    connected.socket.destroy();
    await greet(connect(socketPath));
  });

  it('a client that goes away in the middle of a large reply causes no error, and a new connection completes hello', async () => {
    const big = 'a'.repeat(1024 * 1024);
    const { socketPath, dispatcher } = await startBridge({ answer: () => Promise.resolve(handled(ok({ text: big }))) });
    const leaving = connect(socketPath);
    await greet(leaving);
    const firstChunk = new Promise<void>((resolve) => leaving.socket.once('data', () => resolve()));
    leaving.send(requestFrame(2));
    await within(firstChunk, WAIT_MS, 'first chunk of the reply');
    leaving.socket.destroy();
    expect(dispatcher.calls).toHaveLength(1);
    await greet(connect(socketPath), 'Second');
  });

  it('three requests in one chunk while the stub holds the first, then the client destroys its socket: one call and one activity entry', async () => {
    const held = gate();
    const { socketPath, dispatcher, log, clients } = await startBridge({
      answer: (_call, index) => (index === 0 ? held.opened.then(() => handled(ok({}))) : echo(_call, index)),
    });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw([2, 3, 4].map((id) => lineOf(requestFrame(id))).join(''));
    await dispatcher.until(1);
    client.socket.destroy();
    await clients.until((latest) => latest?.length === 0, 'removal of the client');
    held.open();
    await log.until(1);
    await nextTurn();
    expect(dispatcher.calls).toHaveLength(1);
    expect(log.entries()).toEqual([entry('Claude Code', 'notes.read', { ok: true })]);
  });
});

describe('after the socket is destroyed', () => {
  const releaseWhenTheServerDestroys = (clientSocket: Socket, release: () => void): void => {
    const spy = vi.spyOn(Socket.prototype, 'destroy').mockImplementation(function (this: Socket, error?: Error): Socket {
      Duplex.prototype.destroy.call(this, error);
      if (this !== clientSocket) release();
      return this;
    });
    cleanups.push(() => spy.mockRestore());
  };

  const threeHeldThenGone = async (leave: (client: TestClient) => void): Promise<void> => {
    const held = gate();
    const { socketPath, dispatcher, log, clients } = await startBridge({
      answer: (call, index) => (index === 0 ? held.opened.then(() => handled(ok({}))) : echo(call, index)),
    });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw([2, 3, 4].map((id) => lineOf(requestFrame(id))).join(''));
    await dispatcher.until(1);
    releaseWhenTheServerDestroys(client.socket, held.open);
    leave(client);
    await clients.until((latest) => latest?.length === 0, 'removal of the client');
    await log.until(1);
    await nextTurn();
    expect(dispatcher.calls).toHaveLength(1);
    expect(log.entries()).toEqual([entry('Claude Code', 'notes.read', { ok: true })]);
  };

  it('a held request let go in the turn in which the server destroys the socket of a client that ended its side starts nothing more', () =>
    threeHeldThenGone((client) => client.socket.end()));

  it('a held request let go in the turn in which the server destroys the socket of a client that destroyed its own starts nothing more', () =>
    threeHeldThenGone((client) => client.socket.destroy()));
});

describe('replies', () => {
  const padTo = (bytes: number): string => '\u00e9'.repeat(Math.floor(bytes / 2)) + 'a'.repeat(bytes % 2);

  it('a reply of exactly maxFrameBytes arrives as it is; one byte more arrives as TOO_LARGE with the same id', async () => {
    const maxFrameBytes = 300;
    const encodedBytes = (id: number, text: string): number => Buffer.byteLength(JSON.stringify({ id, ok: true, result: { text } }));
    const exact = padTo(maxFrameBytes - encodedBytes(2, ''));
    const over = padTo(maxFrameBytes + 1 - encodedBytes(3, ''));
    expect(encodedBytes(2, exact)).toBe(maxFrameBytes);
    expect(encodedBytes(3, over)).toBe(maxFrameBytes + 1);
    expect(exact.length).toBeLessThan(maxFrameBytes);
    const texts = [exact, over];
    const { socketPath, log } = await startBridge({
      limits: { maxFrameBytes },
      answer: (_call, index) => Promise.resolve(handled(ok({ text: texts[index] }), 'a.md')),
    });
    const client = connect(socketPath);
    await greet(client);
    client.send(requestFrame(2));
    const line = await client.nextLine();
    expect(Buffer.byteLength(line)).toBe(maxFrameBytes);
    const parsed: unknown = JSON.parse(line);
    expect(parsed).toEqual({ id: 2, ok: true, result: { text: exact } });
    client.send(requestFrame(3));
    expect(await client.next()).toEqual(failure(3, 'TOO_LARGE', TOO_LARGE_MESSAGE));
    expect(log.entries()).toEqual([
      entry('Claude Code', 'notes.read', { ok: true }, { path: 'a.md' }),
      entry('Claude Code', 'notes.read', { ok: false, code: 'TOO_LARGE' }, { path: 'a.md' }),
    ]);
  });

  it('back-pressure: a client that does not read makes the server start few requests, and gets every reply in order once it reads', async () => {
    const big = 'a'.repeat(256 * 1024);
    const { socketPath, dispatcher } = await startBridge({
      limits: { maxQueuedRequests: 100, rateCapacity: 1000 },
      answer: () => Promise.resolve(handled(ok({ text: big }))),
    });
    const client = connect(socketPath);
    await greet(client);
    client.socket.pause();
    const ids = Array.from({ length: 50 }, (_, index) => 100 + index);
    client.sendRaw(ids.map((id) => lineOf(requestFrame(id))).join(''));
    await pause(300);
    expect(dispatcher.calls.length).toBeLessThan(25);
    client.socket.resume();
    const received: unknown[] = [];
    for (const id of ids) received.push(idOf(await client.next(`reply ${id}`)));
    expect(received).toEqual(ids);
    expect(dispatcher.calls).toHaveLength(50);
  });

  it('a client that stops reading its replies and keeps writing finds its later lines not taken, and a request after it reads again is answered', async () => {
    const mebibyte = 1024 * 1024;
    const big = 'a'.repeat(mebibyte);
    const { socketPath, log } = await startBridge({
      answer: (call) => Promise.resolve(handled(ok(pathOf(call.params) === 'big.md' ? { text: big } : { fine: true }))),
    });
    const client = connect(socketPath);
    await greet(client);
    client.socket.pause();
    client.send(requestFrame(2, 'notes.read', { path: 'big.md' }));
    await log.until(1);
    const pad = 'p'.repeat(mebibyte);
    client.sendRaw([3, 4, 5, 6, 7, 8, 9, 10].map((id) => lineOf(requestFrame(id, 'notes.read', { path: 'f.md', pad }))).join(''));
    await pause(300);
    expect(client.socket.writableLength).toBeGreaterThanOrEqual(4 * mebibyte);
    client.socket.resume();
    client.send(requestFrame(11));
    let reply = await client.next('reply 2');
    while (idOf(reply) !== 11) reply = await client.next('reply 11');
    expect(reply).toEqual({ id: 11, ok: true, result: { fine: true } });
  });

  const untakenText = 'a'.repeat(Math.floor(getDefaultHighWaterMark(false) * 0.9));

  const untakenRepliesThenTooLong = async (client: TestClient, log: ReturnType<typeof recordingLog>, count: number): Promise<void> => {
    client.socket.pause();
    let flowing = true;
    for (let index = 0; index < count; index += 1) {
      const id = 2 + index;
      const readBefore = client.socket.bytesRead;
      client.send(requestFrame(id));
      if (!flowing) continue;
      flowing = await log.until(index + 1, 600).then(
        () => true,
        () => false,
      );
      if (!flowing || index === count - 1) continue;
      const replyBytes = Buffer.byteLength(lineOf({ id, ok: true, result: { text: untakenText } }));
      flowing = await turnsUntil(() => client.socket.bytesRead >= readBefore + replyBytes, 600);
      await nextTurn();
    }
    client.sendRaw(`${'x'.repeat(65_537)}\n`);
  };

  it('the flush deadline: when the refusal of a line that is too long is logged within 600 ms, the place is free within 1 second of it', async () => {
    const logged: number[] = [];
    for (const count of [1, 2, 3, 4]) {
      const { socketPath, log, clients } = await startBridge({
        socketPath: shortPath(`d${count}.sock`),
        limits: { helloTimeoutMs: 400, maxConnections: 1, maxFrameBytes: 65_536 },
        answer: () => Promise.resolve(handled(ok({ text: untakenText }))),
      });
      const client = connect(socketPath);
      await greet(client);
      await untakenRepliesThenTooLong(client, log, count);
      const refused = await log.until(count + 1, 600).then(
        () => true,
        () => false,
      );
      if (refused) {
        logged.push(count);
        await within(clients.until((latest) => latest?.length === 0, 'removal of the client'), 1000, `free place after ${count} untaken replies`);
      }
    }
    expect(logged).toContain(1);
  });

  it('stop while a connection is closing, with two replies untaken and a line that is too long, resolves within 1 second', async () => {
    const { server, socketPath, log } = await startBridge({
      limits: { helloTimeoutMs: 5000, maxFrameBytes: 65_536 },
      answer: () => Promise.resolve(handled(ok({ text: untakenText }))),
    });
    const client = connect(socketPath);
    await greet(client);
    await untakenRepliesThenTooLong(client, log, 2);
    await pause(100);
    await within(server.stop(), 1000, 'stop');
  });

  it('a dispatcher that rejects, then throws, then answers gives INTERNAL, INTERNAL and the result', async () => {
    const answer: Answer = (_call, index) => {
      if (index === 0) return Promise.reject(new Error('rejected at /secret/path'));
      if (index === 1) throw new Error('thrown at /secret/path');
      return Promise.resolve(handled(ok({ fine: true })));
    };
    const { socketPath, log } = await startBridge({ answer });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw([31, 32, 33].map((id) => lineOf(requestFrame(id))).join(''));
    const replies = [await client.next(), await client.next(), await client.next()];
    expect(replies).toEqual([
      failure(31, 'INTERNAL', INTERNAL_MESSAGE),
      failure(32, 'INTERNAL', INTERNAL_MESSAGE),
      { id: 33, ok: true, result: { fine: true } },
    ]);
    expect(log.entries()).toEqual([
      entry('Claude Code', 'notes.read', { ok: false, code: 'INTERNAL' }),
      entry('Claude Code', 'notes.read', { ok: false, code: 'INTERNAL' }),
      entry('Claude Code', 'notes.read', { ok: true }),
    ]);
  });

  it('a result that cannot be encoded gives INTERNAL and the queue carries on', async () => {
    const answer: Answer = (_call, index) => Promise.resolve(handled(ok(index === 0 ? { size: 1n } : { fine: true }), 'a.md'));
    const { socketPath, log } = await startBridge({ answer });
    const client = connect(socketPath);
    await greet(client);
    client.sendRaw([41, 42].map((id) => lineOf(requestFrame(id))).join(''));
    expect([await client.next(), await client.next()]).toEqual([failure(41, 'INTERNAL', INTERNAL_MESSAGE), { id: 42, ok: true, result: { fine: true } }]);
    expect(log.entries()).toEqual([
      entry('Claude Code', 'notes.read', { ok: false, code: 'INTERNAL' }, { path: 'a.md' }),
      entry('Claude Code', 'notes.read', { ok: true }, { path: 'a.md' }),
    ]);
  });
});

describe('tokens', () => {
  it('tokensMatch is true for equal tokens', () => {
    expect(tokensMatch(TOKEN, '0123456789abcdef'.repeat(4))).toBe(true);
  });

  it('tokensMatch is false for different tokens', () => {
    expect(tokensMatch(TOKEN, WRONG_TOKEN)).toBe(false);
  });

  it('tokensMatch is false for tokens of different lengths', () => {
    expect(tokensMatch(TOKEN, TOKEN.slice(0, -1))).toBe(false);
    expect(tokensMatch('', TOKEN)).toBe(false);
  });

  it('newToken gives 64 lowercase hex characters, new each time', () => {
    const first = newToken();
    expect(first).toMatch(/^[0-9a-f]{64}$/u);
    expect(newToken()).not.toBe(first);
  });
});
