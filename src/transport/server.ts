import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, lstatSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import type { Asker, Dispatcher, Handled } from '../core/dispatcher';
import type { LiveEvent, ResultEvent } from '../core/events';
import type { Clock } from '../core/ports';
import { isMethod, parseHello, parseRequestFrame } from '../core/schemas';
import { INTERNAL_MESSAGE, LIMITS, PROTOCOL_VERSION, SESSION_ID_LENGTH } from '../shared/protocol';
import type { BridgeError, ErrorCode, HelloResult, Level, RequestFrame, ResponseFrame } from '../shared/protocol';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import type { ActivityEntry, ActivityLog } from './activityLog';
import { UNKNOWN_CLIENT, cleanClientName } from './clientName';
import { createFrameDecoder, encodeFrame } from './frames';
import { createTokenBucket, createWindow } from './rateLimit';
import { checkSocketPath } from './runtimeDir';

export type ServerLimits = { readonly maxFrameBytes: number; readonly maxConnections: number; readonly helloTimeoutMs: number; readonly maxQueuedRequests: number; readonly rateCapacity: number; readonly rateRefillPerSecond: number; readonly staleSocketProbeMs: number; readonly acceptedHellosPerWindow: number; readonly helloWindowMs: number };

export const DEFAULT_SERVER_LIMITS: ServerLimits = {
  maxFrameBytes: LIMITS.maxFrameBytes,
  maxConnections: LIMITS.maxConnections,
  helloTimeoutMs: LIMITS.helloTimeoutMs,
  maxQueuedRequests: LIMITS.maxQueuedRequests,
  rateCapacity: LIMITS.rateCapacity,
  rateRefillPerSecond: LIMITS.rateRefillPerSecond,
  staleSocketProbeMs: LIMITS.staleSocketProbeMs,
  acceptedHellosPerWindow: LIMITS.acceptedHellosPerWindow,
  helloWindowMs: LIMITS.helloWindowMs,
};

export type BridgeServerOptions = {
  readonly socketPath: string;
  readonly token: string;
  readonly pluginVersion: string;
  readonly vaultName: string;
  readonly level: () => Level;
  readonly dispatcher: Pick<Dispatcher, 'handle'>;
  readonly activity: ActivityLog;
  readonly clock: Clock;
  readonly onClientsChanged: (clients: readonly string[]) => void;
  readonly onEvent: (event: LiveEvent) => void;
  readonly limits?: ServerLimits;
};

export type BridgeServer = { readonly start: () => Promise<Result<true, string>>; readonly stop: () => Promise<void>; readonly clients: () => readonly string[] };

const TOKEN_BYTES = 32;
const HEX_DIGITS_PER_BYTE = 2;
const SOCKET_MODE = 0o600;
const HELLO = 'hello';
const UNKNOWN_METHOD = 'unknown';
const REFUSAL_EVENT_MS = 1000;
const UNAUTHORIZED_MESSAGE = 'The first request must be hello with the current token.';
const HELLO_AGAIN: BridgeError = { code: 'BAD_REQUEST', message: 'hello is sent only once, when the connection opens.' };
const NOT_UTF8: BridgeError = { code: 'BAD_REQUEST', message: 'The request is not valid UTF-8.' };
const OVER_RATE: BridgeError = { code: 'RATE_LIMITED', message: 'Too many requests. Wait a moment and try again.' };
const QUEUE_FULL: BridgeError = { code: 'RATE_LIMITED', message: 'Too many requests are waiting on this connection.' };
const HELLOS_MESSAGE = 'Too many connections in a short time. Wait a moment and try again.';
const CONNECTIONS_MESSAGE = 'Too many connections are open.';
const TOO_LARGE_MESSAGE = 'The reply is too large to send. Ask for less.';
const STARTS_ONCE_MESSAGE = 'A bridge server starts once. Create a new one to start again.';
const STOPPED_MESSAGE = 'The bridge was stopped while it was starting.';

type Incoming = { readonly kind: 'line'; readonly text: string } | { readonly kind: 'unreadable' } | { readonly kind: 'overflow' };
type EntryBase = { readonly client: string; readonly method: string; readonly path?: string; readonly changeId?: string };
type RaiseRefusal = (client: string, method: ResultEvent['method'], code: ErrorCode) => void;
type Refused = { readonly method: string; readonly code: ErrorCode };
type Settled = { readonly reply: ResponseFrame; readonly base: EntryBase };
type Sent = { readonly frame: ResponseFrame; readonly line: string };
type Verdict = { readonly kind: 'welcome'; readonly id: number; readonly name: string } | { readonly kind: 'refuse'; readonly id: number | null; readonly base: EntryBase };
type Phase = 'greeting' | 'open' | 'closing' | 'closed';
type Fifo<T> = { readonly push: (item: T) => void; readonly shift: () => T | undefined; readonly size: () => number; readonly clear: () => void };
type Connection = { readonly drop: () => void };
type Context = {
  readonly options: BridgeServerOptions;
  readonly limits: ServerLimits;
  readonly joined: (socket: Socket, name: string) => string;
  readonly left: (socket: Socket) => void;
  readonly mayGreet: (name: string) => boolean;
};

const OVERFLOW: Incoming = { kind: 'overflow' };
const UNREADABLE: Incoming = { kind: 'unreadable' };
const NOBODY: Asker = { name: UNKNOWN_CLIENT, session: '' };

const ignore = (): void => undefined;

const digest = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest();

export const newToken = (): string => randomBytes(TOKEN_BYTES).toString('hex');

const newSession = (): string => randomBytes(SESSION_ID_LENGTH / HEX_DIGITS_PER_BYTE).toString('hex');

export const tokensMatch = (given: string, expected: string): boolean => timingSafeEqual(digest(given), digest(expected));

const createFifo = <T>(): Fifo<T> => {
  const items = new Map<number, T>();
  let head = 0;
  let tail = 0;
  const push = (item: T): void => {
    items.set(tail, item);
    tail += 1;
  };
  const shift = (): T | undefined => {
    if (head === tail) return undefined;
    const item = items.get(head);
    items.delete(head);
    head += 1;
    return item;
  };
  const clear = (): void => {
    items.clear();
    head = tail;
  };
  return { push, shift, size: () => items.size, clear };
};

const methodName = (method: string): string => (isMethod(method) ? method : UNKNOWN_METHOD);

const eventMethod = (method: string): ResultEvent['method'] => (isMethod(method) && method !== HELLO ? method : UNKNOWN_METHOD);

const success = (id: number, result: unknown): ResponseFrame => ({ id, ok: true, result });

const failure = (id: number | null, code: ErrorCode, message: string): ResponseFrame => ({ id, ok: false, error: { code, message } });

const failureFrom = (id: number | null, error: BridgeError): ResponseFrame => failure(id, error.code, error.message);

const encodeSafely = (frame: ResponseFrame): Sent => {
  try {
    return { frame, line: encodeFrame(frame) };
  } catch {
    const internal = failure(frame.id, 'INTERNAL', INTERNAL_MESSAGE);
    return { frame: internal, line: encodeFrame(internal) };
  }
};

const fitted = (frame: ResponseFrame, maxFrameBytes: number): Sent => {
  const sent = encodeSafely(frame);
  if (Buffer.byteLength(sent.line, 'utf8') - 1 <= maxFrameBytes) return sent;
  const replaced = failure(frame.id, 'TOO_LARGE', TOO_LARGE_MESSAGE);
  return { frame: replaced, line: encodeFrame(replaced) };
};

const entryFor = (clock: Clock, base: EntryBase, frame: ResponseFrame): ActivityEntry => ({
  time: new Date(clock.now()).toISOString(),
  client: base.client,
  method: base.method,
  ...(base.path === undefined ? {} : { path: base.path }),
  ok: frame.ok,
  ...(frame.ok ? {} : { code: frame.error.code }),
  ...(base.changeId === undefined ? {} : { changeId: base.changeId }),
});

const refuse = (id: number | null, client: string, method: string): Verdict => ({ kind: 'refuse', id, base: { client, method } });

const judgeHello = (incoming: Incoming, token: string): Verdict => {
  if (incoming.kind !== 'line') return refuse(null, UNKNOWN_CLIENT, UNKNOWN_METHOD);
  const frame = parseRequestFrame(incoming.text);
  if (!frame.ok) return refuse(null, UNKNOWN_CLIENT, UNKNOWN_METHOD);
  const { id, method, params } = frame.value;
  if (method !== HELLO) return refuse(id, UNKNOWN_CLIENT, methodName(method));
  const hello = parseHello(params);
  if (!hello.ok) return refuse(id, UNKNOWN_CLIENT, HELLO);
  const name = cleanClientName(hello.value.client.name);
  if (!tokensMatch(hello.value.token, token)) return refuse(id, name, HELLO);
  return { kind: 'welcome', id, name };
};

const readRequest = (incoming: Incoming): Result<RequestFrame, BridgeError> => {
  if (incoming.kind === 'line') return parseRequestFrame(incoming.text);
  return err(NOT_UTF8);
};

const settledFrom = (client: string, request: RequestFrame, handled: Handled): Settled => ({
  reply: handled.outcome.ok ? success(request.id, handled.outcome.value) : failureFrom(request.id, handled.outcome.error),
  base: {
    client,
    method: methodName(request.method),
    ...(handled.path === null ? {} : { path: handled.path }),
    ...(handled.changeId === null ? {} : { changeId: handled.changeId }),
  },
});

const settle = async (dispatcher: Pick<Dispatcher, 'handle'>, asker: Asker, request: RequestFrame): Promise<Settled> => {
  try {
    const handled = await dispatcher.handle(asker, request.method, request.params);
    return settledFrom(asker.name, request, handled);
  } catch {
    return { reply: failure(request.id, 'INTERNAL', INTERNAL_MESSAGE), base: { client: asker.name, method: methodName(request.method) } };
  }
};

const destroyAfterFlush = (socket: Socket, line: string, deadlineMs: number): void => {
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  const deadline = setTimeout(() => socket.destroy(), deadlineMs);
  socket.once('close', () => clearTimeout(deadline));
  socket.write(line, () => socket.destroy());
};

const endThenWait = (socket: Socket, line: string, deadlineMs: number): void => {
  const deadline = setTimeout(() => socket.destroy(), deadlineMs);
  socket.once('close', () => clearTimeout(deadline));
  socket.resume();
  socket.end(line);
};

const createRefusalEvents = ({ clock, onEvent }: BridgeServerOptions): RaiseRefusal => {
  const raisedAt = new Map<ErrorCode, number>();
  return (client, method, code) => {
    const now = clock.now();
    const last = raisedAt.get(code);
    if (last !== undefined && now >= last && now - last < REFUSAL_EVENT_MS) return;
    raisedAt.set(code, now);
    try {
      onEvent({ kind: 'result', time: new Date(now).toISOString(), origin: 'agent', client, method, path: null, ok: false, code, changeId: null });
    } catch {
      return;
    }
  };
};

const openConnection = (socket: Socket, context: Context): Connection => {
  const { options, limits } = context;
  const decoder = createFrameDecoder(limits.maxFrameBytes);
  const bucket = createTokenBucket(limits.rateCapacity, limits.rateRefillPerSecond, options.clock);
  const inbox = createFifo<Incoming>();
  const queue = createFifo<RequestFrame>();
  const raiseRefusal = createRefusalEvents(options);
  let phase: Phase = 'greeting';
  let asker = NOBODY;
  let busy = false;
  let blocked = false;
  let helloTimer: ReturnType<typeof setTimeout> | undefined;

  const record = (base: EntryBase, frame: ResponseFrame): void => options.activity.record(entryFor(options.clock, base, frame));

  const raise = ({ method, code }: Refused): void => raiseRefusal(asker.name, eventMethod(method), code);

  const clearHelloTimer = (): void => {
    clearTimeout(helloTimer);
    helloTimer = undefined;
  };

  const stopServing = (next: Phase): void => {
    phase = next;
    clearHelloTimer();
    inbox.clear();
    queue.clear();
  };

  const write = (line: string): void => {
    if (!socket.writable || socket.write(line)) return;
    blocked = true;
    socket.pause();
  };

  const respond = (frame: ResponseFrame, base: EntryBase | null): void => {
    const sent = fitted(frame, limits.maxFrameBytes);
    if (base !== null) record(base, sent.frame);
    write(sent.line);
  };

  const closeWith = (frame: ResponseFrame, base: EntryBase): void => {
    if (phase === 'closing' || phase === 'closed') return;
    const sent = fitted(frame, limits.maxFrameBytes);
    record(base, sent.frame);
    stopServing('closing');
    destroyAfterFlush(socket, sent.line, limits.helloTimeoutMs);
  };

  const turnDown = (id: number | null, error: BridgeError, method: string): void => {
    respond(failureFrom(id, error), { client: asker.name, method: methodName(method) });
    raise({ method, code: error.code });
  };

  const helloResult = (): HelloResult => ({ protocol: PROTOCOL_VERSION, pluginVersion: options.pluginVersion, vaultName: options.vaultName, level: options.level() });

  const welcome = (id: number, name: string): void => {
    clearHelloTimer();
    phase = 'open';
    asker = { name: context.joined(socket, name), session: newSession() };
    respond(success(id, helloResult()), null);
  };

  const greet = (incoming: Incoming): void => {
    const verdict = judgeHello(incoming, options.token);
    if (verdict.kind === 'welcome' && context.mayGreet(verdict.name)) welcome(verdict.id, verdict.name);
    else if (verdict.kind === 'welcome') closeWith(failure(verdict.id, 'RATE_LIMITED', HELLOS_MESSAGE), { client: verdict.name, method: HELLO });
    else closeWith(failure(verdict.id, 'UNAUTHORIZED', UNAUTHORIZED_MESSAGE), verdict.base);
  };

  const onSilence = (): void => {
    helloTimer = undefined;
    if (phase !== 'greeting') return;
    closeWith(failure(null, 'UNAUTHORIZED', UNAUTHORIZED_MESSAGE), { client: UNKNOWN_CLIENT, method: UNKNOWN_METHOD });
  };

  const finish = (settled: Settled): void => {
    busy = false;
    const sent = fitted(settled.reply, limits.maxFrameBytes);
    record(settled.base, sent.frame);
    if (phase === 'open') write(sent.line);
    pump();
  };

  const start = (request: RequestFrame): void => {
    busy = true;
    settle(options.dispatcher, asker, request)
      .then(finish)
      .catch(() => socket.destroy());
  };

  const canStart = (): boolean => phase === 'open' && !busy && !blocked && !socket.destroyed;

  const pump = (): void => {
    while (canStart()) {
      const request = queue.shift();
      if (request === undefined) return;
      if (request.method === HELLO) turnDown(request.id, HELLO_AGAIN, HELLO);
      else start(request);
    }
  };

  const admit = (incoming: Incoming): void => {
    if (incoming.kind === 'overflow') {
      closeWith(failure(null, 'BAD_REQUEST', `The request is longer than ${limits.maxFrameBytes} bytes.`), { client: asker.name, method: UNKNOWN_METHOD });
      raise({ method: UNKNOWN_METHOD, code: 'BAD_REQUEST' });
      return;
    }
    const request = readRequest(incoming);
    if (!request.ok) {
      turnDown(null, request.error, UNKNOWN_METHOD);
      return;
    }
    const { id, method } = request.value;
    if (!bucket.take()) turnDown(id, OVER_RATE, method);
    else if (queue.size() >= limits.maxQueuedRequests) turnDown(id, QUEUE_FULL, method);
    else {
      queue.push(request.value);
      pump();
    }
  };

  const canRead = (): boolean => !blocked && (phase === 'greeting' || phase === 'open');

  const advance = (): void => {
    while (canRead()) {
      const incoming = inbox.shift();
      if (incoming === undefined) break;
      if (phase === 'greeting') greet(incoming);
      else admit(incoming);
    }
    pump();
  };

  const receive = (chunk: Buffer): void => {
    if (phase !== 'greeting' && phase !== 'open') return;
    const decoded = decoder.push(chunk);
    if (!decoded.ok) inbox.push(OVERFLOW);
    else for (const line of decoded.value) inbox.push(line === null ? UNREADABLE : { kind: 'line', text: line });
    advance();
  };

  const onDrain = (): void => {
    if (phase !== 'open') return;
    blocked = false;
    advance();
    if (!blocked && phase === 'open') socket.resume();
  };

  const onClose = (): void => {
    stopServing('closed');
    context.left(socket);
  };

  socket.on('data', receive);
  socket.on('drain', onDrain);
  socket.on('close', onClose);
  helloTimer = setTimeout(onSilence, limits.helloTimeoutMs);

  return { drop: () => stopServing('closing') };
};

const statQuietly = (path: string): Result<boolean, string> => {
  try {
    return ok(lstatSync(path, { throwIfNoEntry: false }) !== undefined);
  } catch {
    return err(`${path} cannot be examined.`);
  }
};

const answers = (socketPath: string, probeMs: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createConnection({ path: socketPath });
    const timer = setTimeout(() => conclude(false), probeMs);
    const conclude = (answered: boolean): void => {
      clearTimeout(timer);
      probe.destroy();
      resolve(answered);
    };
    probe.on('error', () => conclude(false));
    probe.once('connect', () => conclude(true));
  });

const removeEntry = (socketPath: string): Result<true, string> => {
  try {
    unlinkSync(socketPath);
    return ok(true);
  } catch {
    return err(`${socketPath} exists, nothing answers on it, and it cannot be removed.`);
  }
};

export const clearStaleSocket = async (socketPath: string, probeMs: number): Promise<Result<true, string>> => {
  const exists = statQuietly(socketPath);
  if (!exists.ok) return exists;
  if (!exists.value) return ok(true);
  if (await answers(socketPath, probeMs)) return err(`Another instance is listening on ${socketPath}.`);
  return removeEntry(socketPath);
};

const listen = (server: Server, socketPath: string): Promise<Result<true, string>> =>
  new Promise((resolve) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      resolve(err(`The socket cannot be opened: ${error.message}`));
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve(ok(true));
    };
    server.once('error', onError);
    server.once('listening', onListening);
    try {
      server.listen({ path: socketPath });
    } catch (error) {
      server.off('listening', onListening);
      server.off('error', onError);
      resolve(err(`The socket cannot be opened: ${error instanceof Error ? error.message : String(error)}`));
    }
  });

const closeServer = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

const restrictSocket = async (server: Server, socketPath: string): Promise<Result<true, string>> => {
  try {
    chmodSync(socketPath, SOCKET_MODE);
    return ok(true);
  } catch {
    await closeServer(server);
    return err(`The mode of ${socketPath} cannot be set.`);
  }
};

export const createBridgeServer = (options: BridgeServerOptions): BridgeServer => {
  const limits = options.limits ?? DEFAULT_SERVER_LIMITS;
  const server = createServer();
  const places = new Map<Socket, Connection>();
  const names = new Map<Socket, string>();
  const closings = new Map<Socket, Promise<void>>();
  const waiting = new Set<Socket>();
  let begun = false;
  let stopped = false;
  let starting: Promise<unknown> = Promise.resolve();

  const clients = (): readonly string[] => [...names.values()];

  const freeName = (name: string): string => {
    const taken = new Set(names.values());
    let number = 2;
    let candidate = name;
    while (taken.has(candidate)) {
      candidate = `${name} ${number}`;
      number += 1;
    }
    return candidate;
  };

  const notifyClients = (): void => {
    try {
      options.onClientsChanged(clients());
    } catch {
      return;
    }
  };

  const hellos = createWindow(limits.acceptedHellosPerWindow, limits.helloWindowMs, options.clock);
  const raiseRefusal = createRefusalEvents(options);

  const mayGreet = (name: string): boolean => {
    if (hellos.take()) return true;
    raiseRefusal(name, HELLO, 'RATE_LIMITED');
    return false;
  };

  const context: Context = {
    mayGreet,
    options,
    limits,
    joined: (socket, name) => {
      const given = freeName(name);
      names.set(socket, given);
      notifyClients();
      return given;
    },
    left: (socket) => {
      places.delete(socket);
      if (names.delete(socket)) notifyClients();
    },
  };

  const track = (socket: Socket): void => {
    const closed = new Promise<void>((resolve) => {
      socket.once('close', () => {
        closings.delete(socket);
        resolve();
      });
    });
    closings.set(socket, closed);
  };

  const turnAway = (socket: Socket): void => {
    const line = encodeFrame(failure(null, 'RATE_LIMITED', CONNECTIONS_MESSAGE));
    const stillWaiting = [...waiting].filter((held) => !held.destroyed);
    if (stillWaiting.length >= limits.maxConnections) {
      destroyAfterFlush(socket, line, limits.helloTimeoutMs);
      return;
    }
    waiting.add(socket);
    socket.once('close', () => waiting.delete(socket));
    endThenWait(socket, line, limits.helloTimeoutMs);
  };

  const accept = (socket: Socket): void => {
    socket.on('error', ignore);
    track(socket);
    socket.on('end', () => socket.destroy());
    if (places.size >= limits.maxConnections) {
      turnAway(socket);
      return;
    }
    places.set(socket, openConnection(socket, context));
  };

  server.on('error', ignore);
  server.on('connection', accept);

  const open = async (): Promise<Result<true, string>> => {
    const length = checkSocketPath(options.socketPath);
    if (!length.ok) return length;
    const cleared = await clearStaleSocket(options.socketPath, limits.staleSocketProbeMs);
    if (!cleared.ok) return cleared;
    if (stopped) return err(STOPPED_MESSAGE);
    const listening = await listen(server, options.socketPath);
    if (!listening.ok) return listening;
    if (!stopped) return restrictSocket(server, options.socketPath);
    await closeServer(server);
    return err(STOPPED_MESSAGE);
  };

  const start = (): Promise<Result<true, string>> => {
    if (begun) return Promise.resolve(err(STARTS_ONCE_MESSAGE));
    begun = true;
    const started = open().catch(() => err(`The socket cannot be opened on ${options.socketPath}.`));
    starting = started;
    return started;
  };

  const stop = async (): Promise<void> => {
    begun = true;
    stopped = true;
    await starting;
    const serverClosed = closeServer(server);
    for (const connection of places.values()) connection.drop();
    for (const socket of closings.keys()) socket.destroy();
    await Promise.all([serverClosed, ...closings.values()]);
  };

  return { start, stop, clients };
};
