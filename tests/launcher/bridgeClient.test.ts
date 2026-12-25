import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Asker, Handled } from '../../src/core/dispatcher';
import { createBridgeClient } from '../../src/launcher/bridgeClient';
import type { BridgeClient, BridgeFailure } from '../../src/launcher/bridgeClient';
import { BRIDGE_DROPPED_CHANGE_TEXT, BRIDGE_DROPPED_TEXT, BRIDGE_UNAVAILABLE_TEXT } from '../../src/launcher/tools';
import { LIMITS, PROTOCOL_VERSION } from '../../src/shared/protocol';
import type { BridgeError, ClientInfo, ErrorCode, Method } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';
import { createActivityLog } from '../../src/transport/activityLog';
import { writeDescriptor } from '../../src/transport/descriptor';
import type { Descriptor } from '../../src/transport/descriptor';
import { createFrameDecoder, encodeFrame } from '../../src/transport/frames';
import { descriptorPathFor, logPathFor, runtimeDirIn, socketPathFor, vaultKeyFor } from '../../src/transport/runtimeDir';
import { DEFAULT_SERVER_LIMITS, createBridgeServer, newToken } from '../../src/transport/server';
import type { ServerLimits } from '../../src/transport/server';

const WAIT_MS = 5000;
const STUB_TOKEN = 'c'.repeat(64);
const TOO_LARGE_TEXT = 'The request is too large to send.';
const NOT_AN_OBJECT_TEXT = 'request.params: must be an object';
const LINE_FEED_BYTES = 1;
const UID = typeof process.getuid === 'function' ? process.getuid() : -1;

type CallMethod = Exclude<Method, 'hello'>;
type CallResult = Result<unknown, BridgeFailure>;
type Call = { readonly client: string; readonly method: string; readonly params: unknown };
type Answer = (call: Call, index: number) => Promise<Handled>;
type StubFrame = { readonly id: unknown; readonly method: unknown; readonly params: unknown };
type Received = { readonly connection: number; readonly frame: StubFrame };
type Reaction = { readonly frame: StubFrame; readonly connection: number; readonly socket: Socket; readonly reply: (value: unknown) => void; readonly write: (data: string | Buffer) => void };

const signal = () => {
  let listeners: (() => void)[] = [];
  const notify = (): void => {
    const waiting = listeners;
    listeners = [];
    for (const listener of waiting) listener();
  };
  const until = (condition: () => boolean, what: string): Promise<void> =>
    within(
      new Promise<void>((resolve) => {
        const check = (): void => {
          if (condition()) resolve();
          else listeners.push(check);
        };
        check();
      }),
      WAIT_MS,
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

const gate = () => {
  let release = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, open: (): void => release() };
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const handled = (outcome: Result<unknown, BridgeError>): Handled => ({ outcome, path: null, changeId: null });

const echo: Answer = (call) => Promise.resolve(handled(ok({ echo: call.method })));

const refusal = (code: ErrorCode, message: string): BridgeError => ({ code, message });

let cleanups: (() => Promise<void> | void)[] = [];
let seenMessages: string[] = [];
let startedTokens: string[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  const messages = seenMessages;
  const tokens = [STUB_TOKEN, ...startedTokens];
  seenMessages = [];
  startedTokens = [];
  for (const message of messages) {
    for (const token of tokens) expect(message).not.toContain(token);
    expect(message).not.toContain('/tmp');
    expect(message).not.toContain('/private');
    expect(message).not.toContain('.sock');
    expect(message).not.toContain('.json');
  }
});

const makeHome = (): string => {
  const home = mkdtempSync('/tmp/gh-');
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  return home;
};

const makeRuntimeDir = (home: string): string => {
  const runtimeDir = runtimeDirIn(home);
  mkdirSync(runtimeDir, { mode: 0o700 });
  chmodSync(runtimeDir, 0o700);
  return runtimeDir;
};

const makeVault = (home: string, name: string): string => {
  const vault = join(home, name);
  mkdirSync(vault);
  return vault;
};

const keyOfVault = (vault: string): string => vaultKeyFor(realpathSync.native(vault));

type World = { readonly home: string; readonly runtimeDir: string; readonly vault: string; readonly key: string };

const makeWorld = (): World => {
  const home = makeHome();
  const runtimeDir = makeRuntimeDir(home);
  const vault = makeVault(home, 'vault');
  return { home, runtimeDir, vault, key: keyOfVault(vault) };
};

const descriptorFor = (runtimeDir: string, key: string, token: string, overrides: Partial<Descriptor> = {}): Descriptor => ({
  protocol: PROTOCOL_VERSION,
  vaultKey: key,
  vaultName: 'Vault',
  vaultPath: '/vault',
  socketPath: socketPathFor(runtimeDir, key),
  token,
  pid: 1,
  startedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const publish = (runtimeDir: string, key: string, token: string, overrides: Partial<Descriptor> = {}): void => {
  writeDescriptor(descriptorPathFor(runtimeDir, key), descriptorFor(runtimeDir, key, token, overrides));
};

const stubDispatcher = (answer: Answer) => {
  const calls: Call[] = [];
  const changed = signal();
  const handle = (client: Asker, method: string, params: unknown): Promise<Handled> => {
    const call = { client: client.name, method, params };
    calls.push(call);
    changed.notify();
    return answer(call, calls.length - 1);
  };
  return { calls, handle, until: (count: number) => changed.until(() => calls.length >= count, `${count} dispatcher calls`) };
};

type BridgeSetup = { readonly answer?: Answer; readonly limits?: Partial<ServerLimits> };

const startBridge = async (world: World, setup: BridgeSetup = {}) => {
  const token = newToken();
  startedTokens.push(token);
  const dispatcher = stubDispatcher(setup.answer ?? echo);
  const changed = signal();
  let joins = 0;
  let size = 0;
  const server = createBridgeServer({
    socketPath: socketPathFor(world.runtimeDir, world.key),
    token,
    pluginVersion: '0.1.0',
    vaultName: 'Vault',
    level: () => 'edit',
    dispatcher,
    activity: createActivityLog(logPathFor(world.runtimeDir, world.key), LIMITS.logMaxBytes, LIMITS.logMemoryEntries, () => undefined),
    clock: { now: () => Date.now() },
    onEvent: () => undefined,
    onClientsChanged: (clients) => {
      if (clients.length > size) joins += 1;
      size = clients.length;
      changed.notify();
    },
    limits: { ...DEFAULT_SERVER_LIMITS, ...setup.limits },
  });
  cleanups.push(() => server.stop());
  expect(await server.start()).toEqual({ ok: true, value: true });
  publish(world.runtimeDir, world.key, token);
  return {
    server,
    token,
    dispatcher,
    joins: () => joins,
    names: () => server.clients(),
    untilClients: (count: number) => changed.until(() => size === count, `${count} connected clients`),
  };
};

const AGENT: ClientInfo = { name: 'test-agent', version: '1.0.0' };

const makeClient = (world: World, vaultPath: string | null = world.vault, info: () => ClientInfo = () => AGENT): BridgeClient => {
  const client = createBridgeClient({ runtimeDir: world.runtimeDir, uid: UID, vaultPath, client: info });
  cleanups.push(() => client.close());
  return client;
};

const settled = (promise: Promise<CallResult>, what = 'call result'): Promise<CallResult> => within(promise, WAIT_MS, what);

const failureOf = (result: CallResult): BridgeFailure => {
  if (result.ok) throw new Error('expected a failure');
  return result.error;
};

const unavailableMessage = (result: CallResult): string => {
  const failure = failureOf(result);
  if (failure.kind !== 'unavailable') throw new Error(`expected unavailable, got a refusal ${failure.error.code}`);
  seenMessages.push(failure.message);
  return failure.message;
};

const expectUnavailable = (result: CallResult, message: string): void => {
  expect(unavailableMessage(result)).toBe(message);
};

const expectRefused = (result: CallResult, error: BridgeError): void => {
  expect(failureOf(result)).toEqual({ kind: 'refused', error });
};

const requestFrameOf = (value: unknown): StubFrame | undefined =>
  isRecord(value) && 'id' in value && 'method' in value && 'params' in value ? { id: value['id'], method: value['method'], params: value['params'] } : undefined;

const helloOk = (id: unknown) => ({ id, ok: true, result: { protocol: PROTOCOL_VERSION, pluginVersion: '0.1.0', vaultName: 'Vault', level: 'edit' } });

const answerAll = (reaction: Reaction): void => {
  const { frame, reply } = reaction;
  reply(frame.method === 'hello' ? helloOk(frame.id) : { id: frame.id, ok: true, result: { echo: frame.method } });
};

const startStub = async (socketPath: string, react: (reaction: Reaction) => void = answerAll) => {
  const received: Received[] = [];
  const sockets: Socket[] = [];
  const changed = signal();
  let connections = 0;
  let closedSockets = 0;
  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    const connection = connections;
    connections += 1;
    sockets.push(socket);
    const decoder = createFrameDecoder(LIMITS.maxFrameBytes);
    const write = (data: string | Buffer): void => {
      if (!socket.destroyed) socket.write(data);
    };
    socket.on('error', () => undefined);
    socket.on('end', () => changed.notify());
    socket.on('close', () => {
      closedSockets += 1;
      changed.notify();
    });
    socket.on('data', (chunk: Buffer) => {
      const lines = decoder.push(chunk);
      if (!lines.ok) {
        socket.destroy();
        return;
      }
      for (const line of lines.value) {
        if (line === null) continue;
        const parsed: unknown = JSON.parse(line);
        const frame = requestFrameOf(parsed);
        if (frame === undefined) continue;
        received.push({ connection, frame });
        changed.notify();
        react({ frame, connection, socket, reply: (value) => write(encodeFrame(asFrame(value))), write });
      }
    });
    changed.notify();
  });
  server.on('error', () => undefined);
  await within(
    new Promise<void>((resolve) => {
      server.listen({ path: socketPath }, resolve);
    }),
    WAIT_MS,
    'stub server listening',
  );
  chmodSync(socketPath, 0o600);
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });
  return {
    connections: () => connections,
    received: () => received,
    requests: () => received.filter((entry) => entry.frame.method !== 'hello'),
    hellos: () => received.filter((entry) => entry.frame.method === 'hello'),
    socketAt: (index: number): Socket => {
      const socket = sockets[index];
      if (socket === undefined) throw new Error(`no connection ${index}`);
      return socket;
    },
    untilReceived: (count: number) => changed.until(() => received.length >= count, `${count} frames at the stub`),
    untilConnections: (count: number) => changed.until(() => connections >= count, `${count} connections at the stub`),
    untilClosed: (count: number) => changed.until(() => closedSockets >= count, `${count} closed connections at the stub`),
    untilHalfClosed: (index: number) => changed.until(() => sockets[index]?.readableEnded === true || sockets[index]?.destroyed === true, `the client to end connection ${index}`),
  };
};

const asFrame = (value: unknown): Parameters<typeof encodeFrame>[0] => {
  if (!isRecord(value)) throw new Error('a frame must be an object');
  const id = value['id'];
  if (value['ok'] === true && typeof id === 'number') return { id, ok: true, result: value['result'] };
  const error = value['error'];
  if (value['ok'] === false && (typeof id === 'number' || id === null) && isRecord(error) && typeof error['code'] === 'string' && typeof error['message'] === 'string') {
    return { id, ok: false, error: { code: codeOf(error['code']), message: error['message'] } };
  }
  throw new Error('not a response frame');
};

const codeOf = (code: string): ErrorCode => {
  const known: readonly ErrorCode[] = ['BAD_REQUEST', 'UNAUTHORIZED', 'LEVEL_TOO_LOW', 'FORBIDDEN_PATH', 'NOT_FOUND', 'ALREADY_EXISTS', 'CONFLICT', 'TOO_LARGE', 'RATE_LIMITED', 'INTERNAL'];
  const found = known.find((candidate) => candidate === code);
  if (found === undefined) throw new Error(`unknown code ${code}`);
  return found;
};

const stubWorld = async (react?: (reaction: Reaction) => void) => {
  const world = makeWorld();
  const stub = await startStub(socketPathFor(world.runtimeDir, world.key), react);
  publish(world.runtimeDir, world.key, STUB_TOKEN);
  return { world, stub };
};

const countingWorld = async () => {
  const world = makeWorld();
  const stub = await startStub(socketPathFor(world.runtimeDir, world.key), () => undefined);
  return { world, stub };
};

const makeWorldWithHomeLength = (homeBytes: number): World => {
  const base = makeHome();
  const home = join(base, 'x'.repeat(homeBytes - base.length - 1));
  mkdirSync(home);
  const runtimeDir = makeRuntimeDir(home);
  const vault = makeVault(home, 'vault');
  return { home, runtimeDir, vault, key: keyOfVault(vault) };
};

const letters = (count: number): string => 'a'.repeat(count);

describe('createBridgeClient finding the bridge', () => {
  it('answers with the unavailable text when there is no runtime directory, and creates nothing', async () => {
    const home = makeHome();
    const vault = makeVault(home, 'vault');
    const runtimeDir = runtimeDirIn(home);
    const client = createBridgeClient({ runtimeDir, uid: UID, vaultPath: vault, client: () => AGENT });
    cleanups.push(() => client.close());
    expectUnavailable(await settled(client.call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    expect(existsSync(runtimeDir)).toBe(false);
    expect(readdirSync(home)).toEqual(['vault']);
  });

  it('answers unavailable when a descriptor is there and nothing listens', async () => {
    const world = makeWorld();
    publish(world.runtimeDir, world.key, STUB_TOKEN);
    expectUnavailable(await settled(makeClient(world).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
  });

  it('answers unavailable for a descriptor file with mode 0644, and attempts no connection', async () => {
    const { world, stub } = await countingWorld();
    publish(world.runtimeDir, world.key, STUB_TOKEN);
    chmodSync(descriptorPathFor(world.runtimeDir, world.key), 0o644);
    expectUnavailable(await settled(makeClient(world).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    expect(stub.connections()).toBe(0);
  });

  it('answers unavailable for a runtime directory that gives permission to others, and attempts no connection', async () => {
    const { world, stub } = await countingWorld();
    publish(world.runtimeDir, world.key, STUB_TOKEN);
    chmodSync(world.runtimeDir, 0o755);
    expectUnavailable(await settled(makeClient(world).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    expect(stub.connections()).toBe(0);
  });

  it('answers unavailable for a runtime directory that is a symbolic link, and attempts no connection', async () => {
    const world = makeWorld();
    const stub = await startStub(socketPathFor(world.runtimeDir, world.key), () => undefined);
    publish(world.runtimeDir, world.key, STUB_TOKEN);
    const linkHome = makeHome();
    const link = runtimeDirIn(linkHome);
    symlinkSync(world.runtimeDir, link);
    const client = createBridgeClient({ runtimeDir: link, uid: UID, vaultPath: world.vault, client: () => AGENT });
    cleanups.push(() => client.close());
    expectUnavailable(await settled(client.call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    expect(stub.connections()).toBe(0);
  });

  it('answers unavailable for a descriptor that names another socket, and attempts no connection to either', async () => {
    const { world, stub } = await countingWorld();
    const otherPath = join(world.runtimeDir, 'other.sock');
    const other = await startStub(otherPath, () => undefined);
    publish(world.runtimeDir, world.key, STUB_TOKEN, { socketPath: otherPath });
    expectUnavailable(await settled(makeClient(world).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    expect(stub.connections()).toBe(0);
    expect(other.connections()).toBe(0);
  });

  it('answers unavailable for a descriptor whose vaultKey differs from its file name, and attempts no connection', async () => {
    const { world, stub } = await countingWorld();
    publish(world.runtimeDir, world.key, STUB_TOKEN, { vaultKey: 'f'.repeat(16) });
    expectUnavailable(await settled(makeClient(world).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    expect(stub.connections()).toBe(0);
  });

  it('answers unavailable for a descriptor whose protocol is 2, and attempts no connection', async () => {
    const { world, stub } = await countingWorld();
    publish(world.runtimeDir, world.key, STUB_TOKEN, { protocol: 2 });
    expectUnavailable(await settled(makeClient(world).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    expect(stub.connections()).toBe(0);
  });

  it('answers unavailable for a socket path of 101 bytes, and attempts no connection', async () => {
    const world = makeWorldWithHomeLength(59);
    const socketPath = socketPathFor(world.runtimeDir, world.key);
    expect(Buffer.byteLength(socketPath)).toBe(101);
    const stub = await startStub(socketPath);
    publish(world.runtimeDir, world.key, STUB_TOKEN);
    expectUnavailable(await settled(makeClient(world).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    expect(stub.connections()).toBe(0);
  });

  it('connects to a socket path of 100 bytes', async () => {
    const world = makeWorldWithHomeLength(58);
    const socketPath = socketPathFor(world.runtimeDir, world.key);
    expect(Buffer.byteLength(socketPath)).toBe(100);
    const stub = await startStub(socketPath);
    publish(world.runtimeDir, world.key, STUB_TOKEN);
    expect(await settled(makeClient(world).call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(stub.hellos()).toHaveLength(1);
  });

  it('answers unavailable for a symbolic link at the socket path that leads to a stub elsewhere, and attempts no connection', async () => {
    const world = makeWorld();
    const elsewhere = makeHome();
    const stub = await startStub(join(elsewhere, 't.sock'));
    symlinkSync(join(elsewhere, 't.sock'), socketPathFor(world.runtimeDir, world.key));
    publish(world.runtimeDir, world.key, STUB_TOKEN);
    expectUnavailable(await settled(makeClient(world).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    expect(stub.connections()).toBe(0);
  });

  it('answers unavailable for a socket at the socket path with mode 0666, and attempts no connection', async () => {
    const { world, stub } = await countingWorld();
    chmodSync(socketPathFor(world.runtimeDir, world.key), 0o666);
    publish(world.runtimeDir, world.key, STUB_TOKEN);
    expectUnavailable(await settled(makeClient(world).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    expect(stub.connections()).toBe(0);
  });

  it('finds the descriptor written for the real path when vaultPath is a symbolic link to the vault folder', async () => {
    const world = makeWorld();
    const bridge = await startBridge(world);
    const link = join(world.home, 'link');
    symlinkSync(world.vault, link);
    const result = await settled(makeClient(world, link).call('vault.info', {}));
    expect(result).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(bridge.joins()).toBe(1);
  });

  it('computes the key from the path as given when the vault folder is not on disk', async () => {
    const world = makeWorld();
    const missing = join(world.home, 'missing-vault');
    const key = vaultKeyFor(missing);
    const stub = await startStub(socketPathFor(world.runtimeDir, key));
    publish(world.runtimeDir, key, STUB_TOKEN);
    const result = await settled(makeClient(world, missing).call('vault.info', {}));
    expect(result).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(stub.hellos()).toHaveLength(1);
  });
});

describe('createBridgeClient choosing a vault without a path', () => {
  it('uses the only descriptor when vaultPath is null, and ignores files that are not descriptors', async () => {
    const world = makeWorld();
    const bridge = await startBridge(world);
    writeFileSync(join(world.runtimeDir, 'launcher.js'), 'x');
    writeFileSync(join(world.runtimeDir, `${'f'.repeat(16)}.log`), 'x');
    writeFileSync(join(world.runtimeDir, 'notes.json'), 'x');
    writeFileSync(join(world.runtimeDir, `${'A'.repeat(16)}.json`), 'x');
    const result = await settled(makeClient(world, null).call('vault.info', {}));
    expect(result).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(bridge.joins()).toBe(1);
  });

  it('answers unavailable when vaultPath is null and there is no descriptor', async () => {
    const world = makeWorld();
    expectUnavailable(await settled(makeClient(world, null).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
  });

  it('lists both vault names and mentions --vault when vaultPath is null and there are two descriptors', async () => {
    const world = makeWorld();
    const second = makeVault(world.home, 'second');
    const secondKey = keyOfVault(second);
    publish(world.runtimeDir, world.key, STUB_TOKEN, { vaultName: 'Alpha Notes' });
    publish(world.runtimeDir, secondKey, STUB_TOKEN, { vaultName: 'Beta Notes' });
    const stub = await startStub(socketPathFor(world.runtimeDir, world.key), () => undefined);
    const message = unavailableMessage(await settled(makeClient(world, null).call('vault.info', {})));
    expect(message).toContain('Alpha Notes');
    expect(message).toContain('Beta Notes');
    expect(message).toContain('--vault');
    expect(message).not.toBe(BRIDGE_UNAVAILABLE_TEXT);
    expect(message).not.toContain(world.home);
    expect(stub.connections()).toBe(0);
  });

  it('reads only the descriptor for the key of vaultPath when it is set', async () => {
    const world = makeWorld();
    const bridge = await startBridge(world);
    const second = makeVault(world.home, 'second');
    const secondKey = keyOfVault(second);
    writeFileSync(descriptorPathFor(world.runtimeDir, secondKey), 'not a descriptor', { mode: 0o666 });
    chmodSync(descriptorPathFor(world.runtimeDir, secondKey), 0o666);
    const found = await settled(makeClient(world, world.vault).call('vault.info', {}));
    expect(found).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(bridge.joins()).toBe(1);
    expectUnavailable(await settled(makeClient(world, second).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
  });
});

describe('createBridgeClient speaking to a running bridge', () => {
  it('returns the dispatcher result, shows the name from client() and reuses the connection', async () => {
    const world = makeWorld();
    const bridge = await startBridge(world, { answer: (call) => Promise.resolve(handled(ok({ saw: call.method, params: call.params }))) });
    const client = makeClient(world);
    const first = await settled(client.call('notes.read', { path: 'a.md' }));
    expect(first).toEqual({ ok: true, value: { saw: 'notes.read', params: { path: 'a.md' } } });
    expect(bridge.names()).toEqual(['test-agent']);
    const second = await settled(client.call('vault.info', {}));
    expect(second).toEqual({ ok: true, value: { saw: 'vault.info', params: {} } });
    expect(bridge.joins()).toBe(1);
    expect(bridge.dispatcher.calls.map((call) => call.client)).toEqual(['test-agent', 'test-agent']);
  });

  it('returns a refusal of the bridge as refused with its code', async () => {
    const world = makeWorld();
    await startBridge(world, { answer: () => Promise.resolve(handled(err(refusal('NOT_FOUND', 'No note is at that path.')))) });
    const result = await settled(makeClient(world).call('notes.read', { path: 'a.md' }));
    expectRefused(result, refusal('NOT_FOUND', 'No note is at that path.'));
  });

  it('answers unavailable once the bridge stops, and succeeds after it starts again with a new token, without a new client', async () => {
    const world = makeWorld();
    const first = await startBridge(world);
    const client = makeClient(world);
    expect(await settled(client.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
    await first.server.stop();
    const afterStop = unavailableMessage(await settled(client.call('vault.info', {})));
    expect([BRIDGE_UNAVAILABLE_TEXT, BRIDGE_DROPPED_TEXT]).toContain(afterStop);
    expectUnavailable(await settled(client.call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    const second = await startBridge(world);
    expect(second.token).not.toBe(first.token);
    expect(await settled(client.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(second.joins()).toBe(1);
  });

  it('connects again with a second hello once the client has seen the connection closed from the server side', async () => {
    const { world, stub } = await stubWorld();
    const client = makeClient(world);
    expect(await settled(client.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
    stub.socketAt(0).end();
    await stub.untilHalfClosed(0);
    await stub.untilClosed(1);
    expect(await settled(client.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(stub.hellos()).toHaveLength(2);
    expect(stub.connections()).toBe(2);
  });

  it('loses at most one call when the server destroys the connection between two calls, and connects again with a second hello', async () => {
    const { world, stub } = await stubWorld();
    const client = makeClient(world);
    const read = (path: string): Promise<CallResult> => settled(client.call('notes.read', { path }));
    const answered = { ok: true, value: { echo: 'notes.read' } };
    expect(await read('first.md')).toEqual(answered);
    stub.socketAt(0).destroy();
    await stub.untilClosed(1);
    let succeeded = 'second.md';
    const second = await read(succeeded);
    if (!second.ok) {
      expect([BRIDGE_UNAVAILABLE_TEXT, BRIDGE_DROPPED_TEXT]).toContain(unavailableMessage(second));
      succeeded = 'third.md';
    }
    expect(second.ok ? second : await read(succeeded)).toEqual(answered);
    expect(stub.hellos()).toHaveLength(2);
    expect(stub.connections()).toBe(2);
    expect(stub.requests().map(({ connection, frame }) => [connection, frame.params])).toEqual([
      [0, { path: 'first.md' }],
      [1, { path: succeeded }],
    ]);
  });

  it('answers unavailable with the text for a change that may have been made when the connection is destroyed under a held notes.append, and sends nothing again', async () => {
    const world = makeWorld();
    const held = gate();
    const bridge = await startBridge(world, { answer: (call, index) => (index === 0 ? held.opened.then(() => handled(ok({ held: call.method }))) : echo(call, index)) });
    const client = makeClient(world);
    const pending = client.call('notes.append', { path: 'a.md', content: 'x' });
    await bridge.dispatcher.until(1);
    await bridge.server.stop();
    expectUnavailable(await settled(pending), BRIDGE_DROPPED_CHANGE_TEXT);
    held.open();
    expect(bridge.dispatcher.calls).toHaveLength(1);
    expect(bridge.joins()).toBe(1);
    const restarted = await startBridge(world);
    expect(await settled(client.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(restarted.dispatcher.calls).toHaveLength(1);
    expect(restarted.joins()).toBe(1);
  });

  it('answers unavailable with the plain dropped text for a notes.read under the same destruction, and connects again on the next call', async () => {
    const world = makeWorld();
    const held = gate();
    const bridge = await startBridge(world, { answer: (call, index) => (index === 0 ? held.opened.then(() => handled(ok({ held: call.method }))) : echo(call, index)) });
    const client = makeClient(world);
    const pending = client.call('notes.read', { path: 'a.md' });
    await bridge.dispatcher.until(1);
    await bridge.server.stop();
    expectUnavailable(await settled(pending), BRIDGE_DROPPED_TEXT);
    held.open();
    expect(bridge.dispatcher.calls).toHaveLength(1);
    expect(bridge.joins()).toBe(1);
    await startBridge(world);
    expect(await settled(client.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
  });

  it('names the text for a change that may have been made for each method that changes notes, and the plain text for each other', async () => {
    const changing: readonly CallMethod[] = ['notes.create', 'notes.append', 'notes.insertAfterHeading', 'notes.replace', 'notes.setProperty', 'changes.undo', 'lessons.remember', 'lessons.mark'];
    const reading: readonly CallMethod[] = ['vault.info', 'notes.list', 'notes.search', 'notes.read', 'notes.open', 'changes.list', 'lessons.recall', 'lessons.review'];
    for (const method of [...changing, ...reading]) {
      const { world, stub } = await stubWorld((reaction) => {
        if (reaction.frame.method === 'hello') answerAll(reaction);
        else reaction.socket.destroy();
      });
      const result = await settled(makeClient(world).call(method, {}), `result of ${method}`);
      expectUnavailable(result, changing.includes(method) ? BRIDGE_DROPPED_CHANGE_TEXT : BRIDGE_DROPPED_TEXT);
      expect(stub.requests()).toHaveLength(1);
    }
  });

  it('answers unavailable with the plain text for a request that could not be written, also for a change', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { world, stub } = await stubWorld((reaction) => {
        answerAll(reaction);
        if (reaction.frame.method !== 'hello') reaction.socket.destroy();
      });
      const client = makeClient(world);
      const first = client.call('vault.info', {});
      const second = client.call('notes.append', { path: 'a.md', content: 'x' });
      expect(await settled(first)).toEqual({ ok: true, value: { echo: 'vault.info' } });
      expectUnavailable(await settled(second), BRIDGE_UNAVAILABLE_TEXT);
      expect(stub.hellos()).toHaveLength(1);
      expect(stub.requests()).toHaveLength(1);
    }
  });

  it('shares one connection and one hello among five calls started together, and the dispatcher sees them in order', async () => {
    const world = makeWorld();
    const bridge = await startBridge(world);
    const client = makeClient(world);
    const results = await settled(Promise.all([1, 2, 3, 4, 5].map((n) => client.call('notes.read', { path: `${n}.md` }))).then((all) => ok(all)));
    expect(results.ok).toBe(true);
    expect(bridge.joins()).toBe(1);
    expect(bridge.dispatcher.calls.map((call) => call.params)).toEqual([1, 2, 3, 4, 5].map((n) => ({ path: `${n}.md` })));
  });

  it('writes each call only after the reply to the one before it', async () => {
    let unanswered = 0;
    const seenAtArrival: number[] = [];
    const { world, stub } = await stubWorld((reaction) => {
      if (reaction.frame.method === 'hello') {
        answerAll(reaction);
        return;
      }
      unanswered += 1;
      seenAtArrival.push(unanswered);
      setImmediate(() => {
        unanswered -= 1;
        answerAll(reaction);
      });
    });
    const client = makeClient(world);
    const all = await settled(Promise.all([1, 2, 3, 4, 5].map((n) => client.call('notes.read', { path: `${n}.md` }))).then((list) => ok(list)));
    expect(all.ok).toBe(true);
    expect(seenAtArrival).toEqual([1, 1, 1, 1, 1]);
    expect(stub.hellos()).toHaveLength(1);
    expect(stub.connections()).toBe(1);
    expect(stub.requests().map((entry) => entry.frame.params)).toEqual([1, 2, 3, 4, 5].map((n) => ({ path: `${n}.md` })));
  });

  it('numbers the requests of a connection from 1 upward, hello first', async () => {
    const { world, stub } = await stubWorld();
    const client = makeClient(world);
    await settled(client.call('vault.info', {}));
    await settled(client.call('notes.list', {}));
    await settled(client.call('changes.list', {}));
    expect(stub.received().map((entry) => entry.frame.id)).toEqual([1, 2, 3, 4]);
    expect(stub.received().map((entry) => entry.frame.method)).toEqual(['hello', 'vault.info', 'notes.list', 'changes.list']);
  });

  it('returns RATE_LIMITED as refused when the bridge allows one connection and another client holds it', async () => {
    const world = makeWorld();
    const bridge = await startBridge(world, { limits: { maxConnections: 1 } });
    const holder = makeClient(world);
    expect(await settled(holder.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
    const turned = makeClient(world);
    expectRefused(await settled(turned.call('vault.info', {})), refusal('RATE_LIMITED', 'Too many connections are open.'));
    expect(bridge.dispatcher.calls).toHaveLength(1);
    expect(bridge.joins()).toBe(1);
  });

  it('connects again after a refusal for too many connections once a place is free', async () => {
    const world = makeWorld();
    const bridge = await startBridge(world, { limits: { maxConnections: 1 } });
    const holder = makeClient(world);
    await settled(holder.call('vault.info', {}));
    const turned = makeClient(world);
    expectRefused(await settled(turned.call('vault.info', {})), refusal('RATE_LIMITED', 'Too many connections are open.'));
    holder.close();
    await bridge.untilClients(0);
    expect(await settled(turned.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
  });

  it('reads client() again at each connection', async () => {
    const { world, stub } = await stubWorld();
    let version = '1.0.0';
    const client = makeClient(world, world.vault, () => ({ name: 'test-agent', version }));
    await settled(client.call('vault.info', {}));
    stub.socketAt(0).end();
    await stub.untilClosed(1);
    version = '2.0.0';
    await settled(client.call('vault.info', {}));
    const versions = stub.hellos().map((entry) => (isRecord(entry.frame.params) && isRecord(entry.frame.params['client']) ? entry.frame.params['client']['version'] : undefined));
    expect(versions).toEqual(['1.0.0', '2.0.0']);
  });

  it('settles a waiting call as lost when close is called, and the next call connects again', async () => {
    const world = makeWorld();
    const held = gate();
    const bridge = await startBridge(world, { answer: (call, index) => (index === 0 ? held.opened.then(() => handled(ok({ held: call.method }))) : echo(call, index)) });
    const client = makeClient(world);
    const pending = client.call('notes.read', { path: 'a.md' });
    await bridge.dispatcher.until(1);
    client.close();
    expectUnavailable(await settled(pending), BRIDGE_DROPPED_TEXT);
    await bridge.untilClients(0);
    held.open();
    expect(await settled(client.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(bridge.joins()).toBe(2);
  });
});

describe('createBridgeClient fitting the name and the version', () => {
  const helloClientOf = async (info: ClientInfo): Promise<unknown> => {
    const { world, stub } = await stubWorld();
    await settled(makeClient(world, world.vault, () => info).call('vault.info', {}));
    const first = stub.hellos()[0];
    if (first === undefined) throw new Error('no hello arrived');
    return first.frame.params;
  };

  const helloWith = (name: string, version: string) => ({ protocol: PROTOCOL_VERSION, token: STUB_TOKEN, client: { name, version } });

  const rows: readonly (readonly [string, ClientInfo, string, string])[] = [
    ['sends the first 64 letters of a name of 80 letters', { name: letters(80), version: '1' }, letters(64), '1'],
    ['sends the 63 letters of a name of 63 letters and one character outside the Basic Multilingual Plane', { name: letters(63) + String.fromCodePoint(0x1f600), version: '1' }, letters(63), '1'],
    ['keeps a character outside the Basic Multilingual Plane that fits whole', { name: letters(62) + String.fromCodePoint(0x1f600), version: '1' }, letters(62) + String.fromCodePoint(0x1f600), '1'],
    ['sends mcp-client for a name that is one lone surrogate', { name: String.fromCharCode(0xd800), version: '1' }, 'mcp-client', '1'],
    ['removes lone surrogates before it cuts', { name: String.fromCharCode(0xdc00) + letters(70), version: '1' }, letters(64), '1'],
    ['sends mcp-client for an empty name', { name: '', version: '1' }, 'mcp-client', '1'],
    ['sends the first 32 characters of a version of 40 characters', { name: 'agent', version: '1'.repeat(40) }, 'agent', '1'.repeat(32)],
    ['sends 0 for an empty version', { name: 'agent', version: '' }, 'agent', '0'],
    ['sends 0 for a version that is one lone surrogate', { name: 'agent', version: String.fromCharCode(0xdbff) }, 'agent', '0'],
  ];

  for (const [title, info, name, version] of rows) {
    it(title, async () => {
      expect(await helloClientOf(info)).toEqual(helloWith(name, version));
    });
  }
});

describe('createBridgeClient reading replies', () => {
  const unknownId = (reaction: Reaction): void => {
    if (reaction.frame.method === 'hello') answerAll(reaction);
    else reaction.reply({ id: 999, ok: true, result: {} });
  };

  it('answers unavailable for an answer that is not JSON, and closes the connection', async () => {
    const { world, stub } = await stubWorld((reaction) => {
      if (reaction.frame.method === 'hello') answerAll(reaction);
      else reaction.write('this is not json\n');
    });
    const result = await settled(makeClient(world).call('notes.read', { path: 'a.md' }));
    expectUnavailable(result, BRIDGE_DROPPED_TEXT);
    await stub.untilHalfClosed(0);
  });

  it('answers unavailable for an answer with an id nobody asked for, and closes the connection', async () => {
    const { world, stub } = await stubWorld(unknownId);
    const result = await settled(makeClient(world).call('notes.append', { path: 'a.md', content: 'x' }));
    expectUnavailable(result, BRIDGE_DROPPED_CHANGE_TEXT);
    await stub.untilHalfClosed(0);
  });

  it('answers unavailable for an answer whose line is not valid UTF-8', async () => {
    const { world, stub } = await stubWorld((reaction) => {
      if (reaction.frame.method === 'hello') answerAll(reaction);
      else reaction.write(Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a]));
    });
    expectUnavailable(await settled(makeClient(world).call('notes.read', { path: 'a.md' })), BRIDGE_DROPPED_TEXT);
    await stub.untilHalfClosed(0);
  });

  it('answers unavailable for an answer that is not shaped as a response frame', async () => {
    const shapes: readonly unknown[] = [
      [],
      7,
      { id: 2, ok: true },
      { id: 2, ok: true, result: {}, extra: 1 },
      { id: 2, ok: false, error: { code: 'NOT_A_CODE', message: 'x' } },
      { id: 2, ok: false, error: { code: 'NOT_FOUND', message: 5 } },
      { id: 2.5, ok: true, result: {} },
      { id: '2', ok: true, result: {} },
      { id: 2, ok: 'yes', result: {} },
    ];
    for (const shape of shapes) {
      const { world, stub } = await stubWorld((reaction) => {
        if (reaction.frame.method === 'hello') answerAll(reaction);
        else reaction.write(`${JSON.stringify(shape)}\n`);
      });
      expectUnavailable(await settled(makeClient(world).call('notes.read', { path: 'a.md' }), `result for ${JSON.stringify(shape)}`), BRIDGE_DROPPED_TEXT);
      await stub.untilHalfClosed(0);
    }
  });

  it('answers unavailable for a line longer than the frame limit, and holds no more than that of it', async () => {
    const { world, stub } = await stubWorld((reaction) => {
      if (reaction.frame.method === 'hello') answerAll(reaction);
      else reaction.write(Buffer.alloc(LIMITS.maxFrameBytes + 1, 0x61));
    });
    expectUnavailable(await settled(makeClient(world).call('notes.read', { path: 'a.md' })), BRIDGE_DROPPED_TEXT);
    await stub.untilHalfClosed(0);
  });

  it('accepts a reply line of exactly the frame limit', async () => {
    const prefix = '{"id":2,"ok":true,"result":{"text":"';
    const suffix = '"}}';
    const filler = 'a'.repeat(LIMITS.maxFrameBytes - prefix.length - suffix.length);
    const { world } = await stubWorld((reaction) => {
      if (reaction.frame.method === 'hello') answerAll(reaction);
      else reaction.write(`${prefix}${filler}${suffix}\n`);
    });
    const result = await settled(makeClient(world).call('notes.read', { path: 'a.md' }));
    expect(result).toEqual({ ok: true, value: { text: filler } });
  });

  it('answers unavailable for an error reply with an id nobody asked for after hello, and an error with id null', async () => {
    for (const id of [999, null]) {
      const { world } = await stubWorld((reaction) => {
        if (reaction.frame.method === 'hello') answerAll(reaction);
        else reaction.reply({ id, ok: false, error: { code: 'NOT_FOUND', message: 'No.' } });
      });
      expectUnavailable(await settled(makeClient(world).call('notes.read', { path: 'a.md' })), BRIDGE_DROPPED_TEXT);
    }
  });

  it('answers an error that carries the id of the request as refused, and keeps the connection', async () => {
    const { world, stub } = await stubWorld((reaction) => {
      if (reaction.frame.method === 'hello') answerAll(reaction);
      else reaction.reply({ id: reaction.frame.id, ok: false, error: { code: 'CONFLICT', message: 'Twice.' } });
    });
    const client = makeClient(world);
    expectRefused(await settled(client.call('notes.replace', { path: 'a.md' })), refusal('CONFLICT', 'Twice.'));
    expectRefused(await settled(client.call('notes.replace', { path: 'a.md' })), refusal('CONFLICT', 'Twice.'));
    expect(stub.hellos()).toHaveLength(1);
  });

  it('closes the connection when a second reply arrives for an id already answered, and connects again on the next call', async () => {
    const { world, stub } = await stubWorld((reaction) => {
      answerAll(reaction);
      if (reaction.frame.method !== 'hello') answerAll(reaction);
    });
    const client = makeClient(world);
    expect(await settled(client.call('notes.read', { path: 'a.md' }))).toEqual({ ok: true, value: { echo: 'notes.read' } });
    await stub.untilHalfClosed(0);
    expect(await settled(client.call('notes.read', { path: 'a.md' }))).toEqual({ ok: true, value: { echo: 'notes.read' } });
    expect(stub.hellos()).toHaveLength(2);
  });

  it('answers a refusal that arrives before hello has completed as refused, whatever its id', async () => {
    for (const id of [1, 99, null]) {
      const { world } = await stubWorld((reaction) => {
        reaction.reply({ id, ok: false, error: { code: 'UNAUTHORIZED', message: 'Sorry.' } });
      });
      expectRefused(await settled(makeClient(world).call('notes.append', { path: 'a.md', content: 'x' })), refusal('UNAUTHORIZED', 'Sorry.'));
    }
  });

  it('closes its end of the connection after a refusal that arrives before hello', async () => {
    const { world, stub } = await stubWorld((reaction) => {
      reaction.reply({ id: null, ok: false, error: { code: 'RATE_LIMITED', message: 'Too many connections are open.' } });
    });
    expectRefused(await settled(makeClient(world).call('vault.info', {})), refusal('RATE_LIMITED', 'Too many connections are open.'));
    await stub.untilHalfClosed(0);
  });

  it('answers unavailable for a success reply to hello that carries another id', async () => {
    const { world, stub } = await stubWorld((reaction) => {
      reaction.reply(helloOk(77));
    });
    expectUnavailable(await settled(makeClient(world).call('vault.info', {})), BRIDGE_UNAVAILABLE_TEXT);
    await stub.untilHalfClosed(0);
  });

  it('answers unavailable with the plain text, and writes no request, when the connection closes as hello arrives', async () => {
    let count = 0;
    const { world, stub } = await stubWorld((reaction) => {
      if (reaction.frame.method !== 'hello') {
        answerAll(reaction);
        return;
      }
      count += 1;
      if (count === 1) reaction.socket.destroy();
      else answerAll(reaction);
    });
    const client = makeClient(world);
    expectUnavailable(await settled(client.call('notes.append', { path: 'a.md', content: 'x' })), BRIDGE_UNAVAILABLE_TEXT);
    expect(stub.requests()).toHaveLength(0);
    expect(await settled(client.call('notes.append', { path: 'a.md', content: 'x' }))).toEqual({ ok: true, value: { echo: 'notes.append' } });
    expect(stub.hellos()).toHaveLength(2);
    expect(stub.requests()).toHaveLength(1);
  });

  it('writes the request once only: a request on a connection the server destroyed is not sent again on the next connection', async () => {
    let connectionsSeen = 0;
    const { world, stub } = await stubWorld((reaction) => {
      if (reaction.frame.method === 'hello') {
        connectionsSeen += 1;
        answerAll(reaction);
        return;
      }
      if (reaction.connection === 0) reaction.socket.destroy();
      else answerAll(reaction);
    });
    const client = makeClient(world);
    expectUnavailable(await settled(client.call('notes.create', { path: 'a.md', content: 'x' })), BRIDGE_DROPPED_CHANGE_TEXT);
    expect(await settled(client.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(connectionsSeen).toBe(2);
    expect(stub.requests().map((entry) => entry.frame.method)).toEqual(['notes.create', 'vault.info']);
  });
});

describe('createBridgeClient refusing before it writes', () => {
  const lineBytes = (content: string): number => Buffer.byteLength(encodeFrame({ id: 2, method: 'notes.append', params: { path: 'a.md', content } })) - LINE_FEED_BYTES;

  it('refuses a request whose content is LIMITS.maxFrameBytes characters long with TOO_LARGE, and nothing reaches the server', async () => {
    const { world, stub } = await countingWorld();
    publish(world.runtimeDir, world.key, STUB_TOKEN);
    const result = await settled(makeClient(world).call('notes.append', { path: 'a.md', content: 'x'.repeat(LIMITS.maxFrameBytes) }));
    expectRefused(result, refusal('TOO_LARGE', TOO_LARGE_TEXT));
    expect(stub.connections()).toBe(0);
  });

  it('sends a request whose line is exactly LIMITS.maxFrameBytes bytes, and refuses one that is a byte longer', async () => {
    const { world, stub } = await stubWorld();
    const client = makeClient(world);
    const exact = 'x'.repeat(LIMITS.maxFrameBytes - lineBytes(''));
    expect(lineBytes(exact)).toBe(LIMITS.maxFrameBytes);
    expect(await settled(client.call('notes.append', { path: 'a.md', content: exact }))).toEqual({ ok: true, value: { echo: 'notes.append' } });
    expectRefused(await settled(client.call('notes.append', { path: 'a.md', content: `${exact}x` })), refusal('TOO_LARGE', TOO_LARGE_TEXT));
    expect(stub.requests()).toHaveLength(1);
    expect(stub.hellos()).toHaveLength(1);
  });

  it('counts the bytes of the line and not its characters', async () => {
    const { world, stub } = await countingWorld();
    publish(world.runtimeDir, world.key, STUB_TOKEN);
    const content = '\u00e9'.repeat(Math.floor(LIMITS.maxFrameBytes / 2));
    expect(lineBytes(content)).toBeGreaterThan(LIMITS.maxFrameBytes);
    expectRefused(await settled(makeClient(world).call('notes.append', { path: 'a.md', content })), refusal('TOO_LARGE', TOO_LARGE_TEXT));
    expect(stub.connections()).toBe(0);
  });

  const notObjects: readonly (readonly [string, unknown])[] = [
    ['a string', 'text'],
    ['a number', 7],
    ['a list', [1, 2]],
    ['null', null],
    ['undefined', undefined],
    ['true', true],
  ];

  for (const [title, params] of notObjects) {
    it(`refuses params that are ${title} with BAD_REQUEST, and nothing reaches the server`, async () => {
      const { world, stub } = await countingWorld();
      publish(world.runtimeDir, world.key, STUB_TOKEN);
      const result = await settled(makeClient(world).call('notes.read', params));
      expectRefused(result, refusal('BAD_REQUEST', NOT_AN_OBJECT_TEXT));
      expect(stub.connections()).toBe(0);
    });
  }

  it('refuses params nested 20,000 deep with TOO_LARGE without throwing, sends nothing, and answers the next call', async () => {
    const { world, stub } = await stubWorld();
    let nested: Record<string, unknown> = {};
    for (let depth = 0; depth < 20000; depth += 1) nested = { a: nested };
    const client = makeClient(world);
    let pending: Promise<CallResult> | undefined;
    expect(() => {
      pending = client.call('notes.append', nested);
    }).not.toThrow();
    if (pending === undefined) throw new Error('call did not return');
    expectRefused(await settled(pending), refusal('TOO_LARGE', TOO_LARGE_TEXT));
    expect(stub.connections()).toBe(0);
    expect(await settled(client.call('vault.info', {}))).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(stub.hellos()).toHaveLength(1);
  });

  it('refuses a request of the wrong shape locally also when no bridge is running', async () => {
    const world = makeWorld();
    expectRefused(await settled(makeClient(world).call('notes.read', 'text')), refusal('BAD_REQUEST', NOT_AN_OBJECT_TEXT));
  });
});

describe('createBridgeClient waiting', () => {
  const HELLO_LIMIT = LIMITS.clientHelloTimeoutMs;
  const REPLY_LIMIT = LIMITS.clientReplyTimeoutMs;

  const useFakeTimers = (): void => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    cleanups.push(() => {
      vi.useRealTimers();
    });
  };

  const track = (promise: Promise<CallResult>) => {
    const state: { result: CallResult | undefined } = { result: undefined };
    const finished = promise.then((result) => {
      state.result = result;
    });
    return { state, finished };
  };

  const realTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  const silentAfter = (answered: number) => (reaction: Reaction) => {
    if (reaction.frame.method === 'hello' && answered > 0) answerAll(reaction);
  };

  const resultOf = (state: { readonly result: CallResult | undefined }): CallResult => {
    if (state.result === undefined) throw new Error('the call is still waiting');
    return state.result;
  };

  it('answers unavailable once 10,000 ms have passed without an answer to hello, and not before', async () => {
    useFakeTimers();
    const { world, stub } = await stubWorld(silentAfter(0));
    const { state, finished } = track(makeClient(world).call('vault.info', {}));
    await stub.untilReceived(1);
    await vi.advanceTimersByTimeAsync(HELLO_LIMIT - 1);
    expect(state.result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await realTurn();
    expectUnavailable(resultOf(state), BRIDGE_UNAVAILABLE_TEXT);
    await finished;
    await stub.untilHalfClosed(0);
    expect(stub.received()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  const unansweredRequest = async (method: CallMethod, expected: string): Promise<void> => {
    useFakeTimers();
    const { world, stub } = await stubWorld(silentAfter(1));
    const { state, finished } = track(makeClient(world).call(method, { path: 'a.md', content: 'x' }));
    await stub.untilReceived(2);
    await vi.advanceTimersByTimeAsync(REPLY_LIMIT - 1);
    expect(state.result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await realTurn();
    expectUnavailable(resultOf(state), expected);
    await finished;
    expect(stub.requests()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  };

  it('answers the dropped text once 60,000 ms have passed without a reply to a notes.read, and not before', async () => {
    await unansweredRequest('notes.read', BRIDGE_DROPPED_TEXT);
  });

  it('answers the dropped text for a change once 60,000 ms have passed without a reply to a notes.append, and not before', async () => {
    await unansweredRequest('notes.append', BRIDGE_DROPPED_CHANGE_TEXT);
  });

  it('sends a call that waited behind on a new connection once the limit has passed', async () => {
    useFakeTimers();
    const { world, stub } = await stubWorld((reaction) => {
      if (reaction.frame.method === 'hello' || reaction.connection > 0) answerAll(reaction);
    });
    const client = makeClient(world);
    const first = track(client.call('notes.read', { path: 'a.md' }));
    const second = track(client.call('vault.info', {}));
    await stub.untilReceived(2);
    await vi.advanceTimersByTimeAsync(REPLY_LIMIT);
    await first.finished;
    await second.finished;
    expectUnavailable(resultOf(first.state), BRIDGE_DROPPED_TEXT);
    expect(resultOf(second.state)).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(stub.hellos()).toHaveLength(2);
    expect(stub.requests().filter((entry) => entry.frame.method === 'vault.info')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer after a call was answered', async () => {
    useFakeTimers();
    const { world } = await stubWorld();
    const { state, finished } = track(makeClient(world).call('vault.info', {}));
    await finished;
    expect(resultOf(state)).toEqual({ ok: true, value: { echo: 'vault.info' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer after the connection was lost with a call waiting', async () => {
    useFakeTimers();
    const { world } = await stubWorld((reaction) => {
      if (reaction.frame.method === 'hello') answerAll(reaction);
      else reaction.socket.destroy();
    });
    const { state, finished } = track(makeClient(world).call('notes.read', { path: 'a.md' }));
    await finished;
    expectUnavailable(resultOf(state), BRIDGE_DROPPED_TEXT);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer after close() with a call waiting', async () => {
    useFakeTimers();
    const { world, stub } = await stubWorld(silentAfter(1));
    const client = makeClient(world);
    const { state, finished } = track(client.call('notes.read', { path: 'a.md' }));
    await stub.untilReceived(2);
    expect(vi.getTimerCount()).toBe(1);
    client.close();
    await finished;
    expectUnavailable(resultOf(state), BRIDGE_DROPPED_TEXT);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('createBridgeClient and what it says', () => {
  it('holds neither the token nor a path in any unavailable message', async () => {
    const messages: string[] = [];
    const collect = (result: CallResult): void => {
      messages.push(unavailableMessage(result));
    };

    const missing = makeHome();
    collect(await settled(createBridgeClient({ runtimeDir: runtimeDirIn(missing), uid: UID, vaultPath: join(missing, 'v'), client: () => AGENT }).call('vault.info', {})));

    const idle = makeWorld();
    publish(idle.runtimeDir, idle.key, STUB_TOKEN);
    collect(await settled(makeClient(idle).call('vault.info', {})));

    const loose = makeWorld();
    publish(loose.runtimeDir, loose.key, STUB_TOKEN);
    chmodSync(descriptorPathFor(loose.runtimeDir, loose.key), 0o644);
    collect(await settled(makeClient(loose).call('vault.info', {})));

    const several = makeWorld();
    publish(several.runtimeDir, several.key, STUB_TOKEN, { vaultName: 'One' });
    publish(several.runtimeDir, 'e'.repeat(16), STUB_TOKEN, { vaultName: 'Two' });
    collect(await settled(makeClient(several, null).call('vault.info', {})));

    const dropped = await stubWorld((reaction) => {
      if (reaction.frame.method === 'hello') answerAll(reaction);
      else reaction.socket.destroy();
    });
    collect(await settled(makeClient(dropped.world).call('notes.append', { path: 'a.md', content: 'x' })));

    expect(messages).toHaveLength(5);
    for (const message of messages) {
      expect(message).not.toContain(STUB_TOKEN);
      expect(message).not.toContain('/tmp');
      expect(message).not.toContain('/private');
      expect(message).not.toContain('.sock');
      expect(message).not.toContain('.json');
    }
  });

  it('shows the token to nothing but the hello it sends', async () => {
    const { world, stub } = await stubWorld();
    const client = makeClient(world);
    const result = await settled(client.call('vault.info', {}));
    expect(JSON.stringify(result)).not.toContain(STUB_TOKEN);
    const frames = stub.received().map((entry) => JSON.stringify(entry.frame));
    expect(frames.filter((frame) => frame.includes(STUB_TOKEN))).toHaveLength(1);
  });
});
