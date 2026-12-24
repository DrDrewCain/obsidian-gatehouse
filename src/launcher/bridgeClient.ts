import { readdirSync, realpathSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { ERROR_CODES, LIMITS, PROTOCOL_VERSION } from '../shared/protocol';
import type { BridgeError, ClientInfo, ErrorCode, HelloParams, Method, ResponseFrame } from '../shared/protocol';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { readDescriptor } from '../transport/descriptor';
import { createFrameDecoder, encodeFrame } from '../transport/frames';
import { checkOwnedSocket, checkRuntimeDir, checkSocketPath, descriptorPathFor, socketPathFor, vaultKeyFor } from '../transport/runtimeDir';
import { BRIDGE_DROPPED_CHANGE_TEXT, BRIDGE_DROPPED_TEXT, BRIDGE_UNAVAILABLE_TEXT } from './tools';

export type BridgeFailure = { readonly kind: 'unavailable'; readonly message: string } | { readonly kind: 'refused'; readonly error: BridgeError };
export type BridgeClientOptions = { readonly runtimeDir: string; readonly uid: number; readonly vaultPath: string | null; readonly client: () => ClientInfo };
export type BridgeClient = { readonly call: (method: Exclude<Method, 'hello'>, params: unknown) => Promise<Result<unknown, BridgeFailure>>; readonly close: () => void };

type CallMethod = Exclude<Method, 'hello'>;
type Unavailable = Extract<BridgeFailure, { readonly kind: 'unavailable' }>;
type Located = { readonly socketPath: string; readonly token: string };
type Reply = { readonly kind: 'frame'; readonly frame: ResponseFrame } | { readonly kind: 'lost' } | { readonly kind: 'unsent' } | { readonly kind: 'too-large' };
type Waiting = { readonly id: number; readonly resolve: (reply: Reply) => void };
type Connection = {
  readonly isOpen: () => boolean;
  readonly connected: Promise<boolean>;
  readonly greeted: () => void;
  readonly send: (method: string, params: unknown, limitMs: number | null) => Promise<Reply>;
  readonly destroy: () => void;
};

const DESCRIPTOR_FILE = /^([0-9a-f]{16})\.json$/u;
const LONE_SURROGATE = /\p{Surrogate}/gu;
const FALLBACK_NAME = 'mcp-client';
const FALLBACK_VERSION = '0';
const HELLO = 'hello';
const FIRST_ID = 1;
const SMALLEST_ID = 0;
const LINE_FEED_BYTES = 1;
const SHOWN_NAME_LENGTH = 64;
const HIGH_SURROGATE_FIRST = 0xd800;
const HIGH_SURROGATE_LAST = 0xdbff;
const TOO_LARGE_MESSAGE = 'The request is too large to send.';
const NOT_AN_OBJECT_MESSAGE = 'request.params: must be an object';
const CHANGING_METHODS: readonly CallMethod[] = ['notes.create', 'notes.append', 'notes.insertAfterHeading', 'notes.replace', 'notes.setProperty', 'changes.undo', 'lessons.remember', 'lessons.mark'];
const KNOWN_CODES: readonly string[] = ERROR_CODES;

const UNAVAILABLE: Unavailable = { kind: 'unavailable', message: BRIDGE_UNAVAILABLE_TEXT };
const DROPPED: Unavailable = { kind: 'unavailable', message: BRIDGE_DROPPED_TEXT };
const DROPPED_CHANGE: Unavailable = { kind: 'unavailable', message: BRIDGE_DROPPED_CHANGE_TEXT };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isErrorCode = (value: unknown): value is ErrorCode => typeof value === 'string' && KNOWN_CODES.includes(value);

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
};

const isWholeNumber = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

const errorOf = (value: unknown): BridgeError | undefined => {
  if (!isRecord(value) || !hasExactKeys(value, ['code', 'message'])) return undefined;
  const { code, message } = value;
  if (!isErrorCode(code) || typeof message !== 'string') return undefined;
  return { code, message };
};

const responseOf = (value: unknown): ResponseFrame | undefined => {
  if (!isRecord(value)) return undefined;
  const { id, ok: succeeded } = value;
  if (succeeded === true && hasExactKeys(value, ['id', 'ok', 'result']) && isWholeNumber(id)) {
    return { id, ok: true, result: value['result'] };
  }
  if (succeeded !== false || !hasExactKeys(value, ['id', 'ok', 'error'])) return undefined;
  if (id !== null && !isWholeNumber(id)) return undefined;
  const error = errorOf(value['error']);
  return error === undefined ? undefined : { id, ok: false, error };
};

const parseResponse = (line: string | null): ResponseFrame | undefined => {
  if (line === null) return undefined;
  try {
    const value: unknown = JSON.parse(line);
    return responseOf(value);
  } catch {
    return undefined;
  }
};

const requestLine = (id: number, method: string, params: unknown): string => encodeFrame({ id, method, params });

const fitsInFrame = (line: string): boolean => Buffer.byteLength(line, 'utf8') - LINE_FEED_BYTES <= LIMITS.maxFrameBytes;

const openConnection = (socketPath: string, helloLimitMs: number): Connection => {
  const socket: Socket = createConnection({ path: socketPath });
  const decoder = createFrameDecoder(LIMITS.maxFrameBytes);
  let open = true;
  let greeted = false;
  let issued = 0;
  let waiting: Waiting | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settleConnected: (connected: boolean) => void = () => undefined;
  const connected = new Promise<boolean>((resolve) => {
    settleConnected = resolve;
  });

  const stopTimer = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const lose = (): void => {
    if (!open) return;
    open = false;
    stopTimer();
    settleConnected(false);
    const pending = waiting;
    waiting = null;
    socket.destroy();
    pending?.resolve({ kind: 'lost' });
  };

  const abandon = (id: number): void => {
    const pending = waiting;
    if (pending !== null && pending.id === id) {
      waiting = null;
      pending.resolve({ kind: 'unsent' });
    }
    lose();
  };

  const startTimer = (limitMs: number): void => {
    stopTimer();
    timer = setTimeout(lose, limitMs);
  };

  const deliver = (pending: Waiting, frame: ResponseFrame): void => {
    stopTimer();
    waiting = null;
    pending.resolve({ kind: 'frame', frame });
  };

  const handleLine = (line: string | null): void => {
    const frame = parseResponse(line);
    const pending = waiting;
    if (frame === undefined || pending === null) {
      lose();
      return;
    }
    if (!frame.ok && !greeted) {
      deliver(pending, frame);
      lose();
      return;
    }
    if (frame.id !== pending.id) {
      lose();
      return;
    }
    deliver(pending, frame);
  };

  const handleChunk = (chunk: Buffer): void => {
    if (!open) return;
    const lines = decoder.push(chunk);
    if (!lines.ok) {
      lose();
      return;
    }
    for (const line of lines.value) {
      if (!open) return;
      handleLine(line);
    }
  };

  const send = (method: string, params: unknown, limitMs: number | null): Promise<Reply> => {
    if (!open) return Promise.resolve({ kind: 'lost' });
    const id = issued + FIRST_ID;
    const line = requestLine(id, method, params);
    if (!fitsInFrame(line)) return Promise.resolve({ kind: 'too-large' });
    issued = id;
    return new Promise<Reply>((resolve) => {
      waiting = { id, resolve };
      socket.write(line, (error) => {
        if (error === null || error === undefined) return;
        abandon(id);
      });
      if (limitMs !== null) startTimer(limitMs);
    });
  };

  startTimer(helloLimitMs);
  socket.on('connect', () => settleConnected(true));
  socket.on('data', handleChunk);
  socket.on('error', lose);
  socket.on('end', lose);
  socket.on('close', lose);

  return {
    isOpen: () => open,
    connected,
    greeted: () => {
      greeted = true;
    },
    send,
    destroy: lose,
  };
};

const nativeRealPath = (vaultPath: string): string => {
  try {
    return realpathSync.native(vaultPath);
  } catch {
    return vaultPath;
  }
};

const descriptorKeysIn = (runtimeDir: string): readonly string[] | undefined => {
  try {
    return readdirSync(runtimeDir)
      .map((name) => DESCRIPTOR_FILE.exec(name)?.[1])
      .filter((key): key is string => key !== undefined)
      .sort();
  } catch {
    return undefined;
  }
};

const shownName = (name: string): string =>
  Array.from(name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' '))
    .slice(0, SHOWN_NAME_LENGTH)
    .join('');

const vaultNamesOf = (options: BridgeClientOptions, keys: readonly string[]): readonly string[] =>
  keys.flatMap((key) => {
    const descriptor = readDescriptor(descriptorPathFor(options.runtimeDir, key), options.uid);
    return descriptor.ok ? [shownName(descriptor.value.vaultName)] : [];
  });

const severalVaultsMessage = (names: readonly string[]): string =>
  `Gatehouse is on for several vaults: ${names.join(', ')}. Ask the person which one to use, and start the launcher with --vault followed by the absolute path of that vault.`;

const onlyKey = (options: BridgeClientOptions): Result<string, Unavailable> => {
  const keys = descriptorKeysIn(options.runtimeDir);
  const [first] = keys ?? [];
  if (keys === undefined || first === undefined) return err(UNAVAILABLE);
  if (keys.length === 1) return ok(first);
  const names = vaultNamesOf(options, keys);
  if (names.length === 0) return err(UNAVAILABLE);
  return err({ kind: 'unavailable', message: severalVaultsMessage(names) });
};

const vaultKeyOf = (options: BridgeClientOptions): Result<string, Unavailable> =>
  options.vaultPath === null ? onlyKey(options) : ok(vaultKeyFor(nativeRealPath(options.vaultPath)));

const locate = (options: BridgeClientOptions): Result<Located, Unavailable> => {
  if (!checkRuntimeDir(options.runtimeDir, options.uid).ok) return err(UNAVAILABLE);
  const key = vaultKeyOf(options);
  if (!key.ok) return key;
  const descriptor = readDescriptor(descriptorPathFor(options.runtimeDir, key.value), options.uid);
  if (!descriptor.ok) return err(UNAVAILABLE);
  const socketPath = socketPathFor(options.runtimeDir, key.value);
  const { vaultKey, protocol, token } = descriptor.value;
  if (vaultKey !== key.value || protocol !== PROTOCOL_VERSION) return err(UNAVAILABLE);
  if (descriptor.value.socketPath !== socketPath || !checkSocketPath(socketPath).ok) return err(UNAVAILABLE);
  if (!checkOwnedSocket(socketPath, options.uid).ok) return err(UNAVAILABLE);
  return ok({ socketPath, token });
};

const fitted = (text: string, maxLength: number, fallback: string): string => {
  const whole = text.replace(LONE_SURROGATE, '');
  const cut = whole.slice(0, maxLength);
  const last = cut.charCodeAt(cut.length - 1);
  const safe = last >= HIGH_SURROGATE_FIRST && last <= HIGH_SURROGATE_LAST ? cut.slice(0, -1) : cut;
  return safe === '' ? fallback : safe;
};

const helloParams = (token: string, client: ClientInfo): HelloParams => ({
  protocol: PROTOCOL_VERSION,
  token,
  client: {
    name: fitted(client.name, LIMITS.clientNameMax, FALLBACK_NAME),
    version: fitted(client.version, LIMITS.clientVersionMax, FALLBACK_VERSION),
  },
});

const refused = (error: BridgeError): Result<never, BridgeFailure> => err({ kind: 'refused', error });

const fitsWhenWritten = (method: CallMethod, params: unknown): boolean => {
  try {
    return fitsInFrame(requestLine(SMALLEST_ID, method, params));
  } catch {
    return false;
  }
};

const localRefusal = (params: unknown, method: CallMethod): Result<never, BridgeFailure> | undefined => {
  if (!isRecord(params)) return refused({ code: 'BAD_REQUEST', message: NOT_AN_OBJECT_MESSAGE });
  return fitsWhenWritten(method, params) ? undefined : refused({ code: 'TOO_LARGE', message: TOO_LARGE_MESSAGE });
};

const lostFailure = (method: CallMethod): Unavailable => (CHANGING_METHODS.includes(method) ? DROPPED_CHANGE : DROPPED);

const replyResult = (reply: Reply, method: CallMethod): Result<unknown, BridgeFailure> => {
  if (reply.kind === 'unsent') return err(UNAVAILABLE);
  if (reply.kind === 'lost') return err(lostFailure(method));
  if (reply.kind === 'too-large') return refused({ code: 'TOO_LARGE', message: TOO_LARGE_MESSAGE });
  return reply.frame.ok ? ok(reply.frame.result) : refused(reply.frame.error);
};

const greet = async (connection: Connection, located: Located, client: ClientInfo): Promise<Result<Connection, BridgeFailure>> => {
  const reply = await connection.send(HELLO, helloParams(located.token, client), null);
  if (reply.kind !== 'frame') {
    connection.destroy();
    return err(UNAVAILABLE);
  }
  if (!reply.frame.ok) {
    connection.destroy();
    return refused(reply.frame.error);
  }
  connection.greeted();
  return ok(connection);
};

export const createBridgeClient = (options: BridgeClientOptions): BridgeClient => {
  let current: Connection | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  const establish = async (): Promise<Result<Connection, BridgeFailure>> => {
    const located = locate(options);
    if (!located.ok) return located;
    const connection = openConnection(located.value.socketPath, LIMITS.clientHelloTimeoutMs);
    current = connection;
    if (!(await connection.connected)) {
      connection.destroy();
      return err(UNAVAILABLE);
    }
    return greet(connection, located.value, options.client());
  };

  const acquire = async (): Promise<Result<Connection, BridgeFailure>> => {
    if (current !== null && current.isOpen()) return ok(current);
    return establish();
  };

  const perform = async (method: CallMethod, params: unknown): Promise<Result<unknown, BridgeFailure>> => {
    const connection = await acquire();
    if (!connection.ok) return connection;
    if (!connection.value.isOpen()) return err(UNAVAILABLE);
    return replyResult(await connection.value.send(method, params, LIMITS.clientReplyTimeoutMs), method);
  };

  const call = (method: CallMethod, params: unknown): Promise<Result<unknown, BridgeFailure>> => {
    const rejected = localRefusal(params, method);
    if (rejected !== undefined) return Promise.resolve(rejected);
    const run = tail.then(() => perform(method, params));
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const close = (): void => {
    current?.destroy();
    current = null;
  };

  return { call, close };
};
