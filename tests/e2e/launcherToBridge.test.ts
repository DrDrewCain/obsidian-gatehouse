import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createAdoptedLessons } from '../../src/core/adoption';
import { createDispatcher } from '../../src/core/dispatcher';
import { DEFAULT_PROTECTED_NAMES } from '../../src/core/pathPolicy';
import { RELATIVE_VAULT_LINE } from '../../src/launcher/main';
import { BRIDGE_DROPPED_TEXT, BRIDGE_UNAVAILABLE_TEXT } from '../../src/launcher/tools';
import { LIMITS, PROTOCOL_VERSION } from '../../src/shared/protocol';
import type { Level } from '../../src/shared/protocol';
import { createActivityLog } from '../../src/transport/activityLog';
import { writeDescriptor } from '../../src/transport/descriptor';
import { descriptorPathFor, logPathFor, runtimeDirIn, socketPathFor, vaultKeyFor } from '../../src/transport/runtimeDir';
import { DEFAULT_SERVER_LIMITS, createBridgeServer, newToken } from '../../src/transport/server';
import type { BridgeServer, ServerLimits } from '../../src/transport/server';
import { createFakeRealPath } from '../core/fakeRealPath';
import { createFakeVault } from '../core/fakeVault';
import type { FakeVault } from '../core/fakeVault';

const LAUNCHER_PATH = 'dist/launcher.js';
const WAIT_MS = 10000;
const COPY_OUTPUT_SCRIPT = '"$0" "$@" | tee "$STDOUT_COPY"';
const CONNECTIONS_SENTENCE = 'Too many connections are open.';
const NOTE = '# A\n\nalpha\n';
const TOOL_NAMES = [
  'vault_info',
  'list_notes',
  'search_notes',
  'read_note',
  'open_note',
  'create_note',
  'append_to_note',
  'insert_after_heading',
  'replace_in_note',
  'set_property',
  'list_changes',
  'undo_change',
  'recall_lessons',
  'remember_lesson',
  'mark_lesson',
  'review_lessons',
];

type Note = Readonly<Record<string, string>>;
type Reply = { readonly isError: boolean; readonly texts: readonly string[] };
type Launched = { readonly call: (name: string, args: Record<string, unknown>) => Promise<Reply>; readonly client: Client; readonly stderr: () => string; readonly stderrEnded: () => Promise<void> };
type World = {
  readonly home: string;
  readonly runtimeDir: string;
  readonly vaultPath: string;
  readonly key: string;
  readonly vault: FakeVault;
  readonly state: { level: Level };
  readonly tokens: string[];
  readonly stderrs: (() => string)[];
  readonly stdouts: string[];
  launches: number;
  connections: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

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

const expectOnlyProtocolMessages = (stdout: string): void => {
  const lines = stdout.split('\n');
  expect(lines.pop()).toBe('');
  for (const line of lines) expect(JSONRPCMessageSchema.safeParse(JSON.parse(line)).success, line).toBe(true);
};

let cleanups: (() => Promise<void> | void)[] = [];
let world: World | undefined;

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  const finished = world;
  world = undefined;
  if (finished === undefined) return;
  expect(finished.stdouts).toHaveLength(finished.launches);
  expect(finished.stdouts.filter((stdout) => stdout !== '').length).toBeGreaterThanOrEqual(finished.connections);
  for (const stdout of finished.stdouts) expectOnlyProtocolMessages(stdout);
  const everything = [...finished.stdouts, ...finished.stderrs.map((read) => read())].join('\n');
  expect(everything).not.toContain(finished.home);
  for (const token of finished.tokens) expect(everything).not.toContain(token);
});

const makeWorld = (initial: Note = { 'a.md': NOTE, '.obsidian/app.json': '{}' }): World => {
  const home = mkdtempSync('/tmp/gh-');
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const runtimeDir = runtimeDirIn(home);
  mkdirSync(runtimeDir, { mode: 0o700 });
  const vaultPath = join(home, 'fake-vault');
  const clock = { now: () => Date.now() };
  const created: World = {
    home,
    runtimeDir,
    vaultPath,
    key: vaultKeyFor(vaultPath),
    vault: createFakeVault(initial, clock),
    state: { level: 'edit' },
    tokens: [],
    stderrs: [],
    stdouts: [],
    launches: 0,
    connections: 0,
  };
  world = created;
  return created;
};

const newDispatcher = (made: World) => {
  let ids = 0;
  return createDispatcher({
    vault: made.vault,
    fs: createFakeRealPath({ root: made.vaultPath, files: Object.keys(made.vault.contents()).map((path) => `${made.vaultPath}/${path}`), links: {} }),
    clock: { now: () => Date.now() },
    policy: () => ({ configDir: '.obsidian', protectedNames: DEFAULT_PROTECTED_NAMES, protectedPaths: [], readableLinkedFolders: [] }),
    lessonsFolder: () => 'Lessons',
    adopted: createAdoptedLessons([], { save: () => Promise.resolve(), changed: () => undefined }),
    level: () => made.state.level,
    pluginVersion: '0.1.0',
    newId: () => {
      ids += 1;
      return ids.toString(16).padStart(12, '0');
    },
    onEvent: () => undefined,
  });
};

type Bridge = { readonly server: BridgeServer; readonly token: string; readonly untilClients: (count: number) => Promise<void> };

const startBridge = async (made: World, limits: Partial<ServerLimits> = {}, vaultName = 'Fake vault', key = made.key, dispatcher = newDispatcher(made)): Promise<Bridge> => {
  const token = newToken();
  made.tokens.push(token);
  const changed = signal();
  let size = 0;
  const socketPath = socketPathFor(made.runtimeDir, key);
  const server = createBridgeServer({
    socketPath,
    token,
    pluginVersion: '0.1.0',
    vaultName,
    level: () => made.state.level,
    dispatcher,
    activity: createActivityLog(logPathFor(made.runtimeDir, key), LIMITS.logMaxBytes, LIMITS.logMemoryEntries, () => undefined),
    clock: { now: () => Date.now() },
    onEvent: () => undefined,
    onClientsChanged: (clients) => {
      size = clients.length;
      changed.notify();
    },
    limits: { ...DEFAULT_SERVER_LIMITS, ...limits },
  });
  cleanups.push(() => server.stop());
  expect(await server.start()).toEqual({ ok: true, value: true });
  writeDescriptor(descriptorPathFor(made.runtimeDir, key), {
    protocol: PROTOCOL_VERSION,
    vaultKey: key,
    vaultName,
    vaultPath: made.vaultPath,
    socketPath,
    token,
    pid: process.pid,
    startedAt: '2026-01-01T00:00:00.000Z',
  });
  return { server, token, untilClients: (count) => changed.until(() => size === count, `${count} connected clients`) };
};

const textsOf = (result: unknown): readonly string[] => {
  if (!isRecord(result) || !Array.isArray(result['content'])) throw new Error('the result holds no content');
  return result['content'].flatMap((block: unknown) => (isRecord(block) && typeof block['text'] === 'string' ? [block['text']] : []));
};

const launcherTransport = (made: World, args: readonly string[], env: Readonly<Record<string, string>>) => {
  made.launches += 1;
  const copyPath = join(made.home, `stdout-${made.launches}`);
  const transport = new StdioClientTransport({
    command: '/bin/sh',
    args: ['-c', COPY_OUTPUT_SCRIPT, process.execPath, LAUNCHER_PATH, ...args],
    env: { HOME: made.home, STDOUT_COPY: copyPath, ...env },
    stderr: 'pipe',
  });
  cleanups.push(() => {
    made.stdouts.push(readFileSync(copyPath, 'utf8'));
  });
  const written: string[] = [];
  const ended = signal();
  let isEnded = false;
  transport.stderr?.on('data', (chunk: Buffer | string) => {
    written.push(chunk.toString());
  });
  transport.stderr?.on('end', () => {
    isEnded = true;
    ended.notify();
  });
  const stderr = (): string => written.join('');
  made.stderrs.push(stderr);
  return { transport, stderr, stderrEnded: () => ended.until(() => isEnded, 'the end of standard error') };
};

const launch = async (made: World, args: readonly string[] = [], env: Readonly<Record<string, string>> = {}, name = 'e2e-probe'): Promise<Launched> => {
  const { transport, stderr, stderrEnded } = launcherTransport(made, args, env);
  const client = new Client({ name, version: '1.0.0' });
  cleanups.push(() => client.close());
  await within(client.connect(transport), WAIT_MS, 'the launcher to connect');
  made.connections += 1;
  const call = async (tool: string, toolArguments: Record<string, unknown>): Promise<Reply> => {
    const result = await within(client.callTool({ name: tool, arguments: toolArguments }), WAIT_MS, `the result of ${tool}`);
    return { isError: isRecord(result) && result['isError'] === true, texts: textsOf(result) };
  };
  return { call, client, stderr, stderrEnded };
};

const fakeVaultArgs = (made: World): readonly string[] => ['--vault', made.vaultPath];

const holdSeat = (made: World, token: string, name: string): Promise<Socket> =>
  within(
    new Promise<Socket>((resolve, reject) => {
      const socket = createConnection(socketPathFor(made.runtimeDir, made.key));
      cleanups.push(() => {
        socket.destroy();
      });
      let received = '';
      socket.on('error', reject);
      socket.on('connect', () => {
        socket.write(`${JSON.stringify({ id: 1, method: 'hello', params: { protocol: PROTOCOL_VERSION, token, client: { name, version: '1' } } })}\n`);
      });
      socket.on('data', (chunk: Buffer) => {
        received += chunk.toString('utf8');
        if (!received.includes('\n')) return;
        const reply: unknown = JSON.parse(received.slice(0, received.indexOf('\n')));
        if (isRecord(reply) && reply['ok'] === true) resolve(socket);
        else reject(new Error('the hello of a seat was refused'));
      });
    }),
    WAIT_MS,
    `the seat ${name}`,
  );

const firstText = (reply: Reply): string => reply.texts[0] ?? '';

describe('the built launcher with a bridge', () => {
  it('lists the sixteen tools', async () => {
    const made = makeWorld();
    await startBridge(made);
    const launched = await launch(made, fakeVaultArgs(made));
    const listed = await launched.client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual(TOOL_NAMES);
  });

  it('returns the text of a note as the second block of read_note', async () => {
    const made = makeWorld();
    await startBridge(made);
    const launched = await launch(made, fakeVaultArgs(made));
    const reply = await launched.call('read_note', { path: 'a.md' });
    expect(reply.isError).toBe(false);
    expect(reply.texts).toHaveLength(2);
    expect(JSON.parse(firstText(reply))).toMatchObject({ path: 'a.md', truncated: false });
    expect(reply.texts[1]).toBe(NOTE);
  });

  it('refuses create_note at level read with LEVEL_TOO_LOW', async () => {
    const made = makeWorld();
    made.state.level = 'read';
    await startBridge(made);
    const launched = await launch(made, fakeVaultArgs(made));
    const reply = await launched.call('create_note', { path: 'new.md', content: 'text' });
    expect(reply.isError).toBe(true);
    expect(firstText(reply).startsWith('LEVEL_TOO_LOW')).toBe(true);
    expect(made.vault.contents()['new.md']).toBeUndefined();
  });

  it('creates a note at level edit, lists the change, and undoes it by trashing the note', async () => {
    const made = makeWorld();
    await startBridge(made);
    const launched = await launch(made, fakeVaultArgs(made));
    const created = await launched.call('create_note', { path: 'new.md', content: 'text' });
    expect(created.isError).toBe(false);
    expect(made.vault.contents()['new.md']).toBe('text');
    const listed = await launched.call('list_changes', {});
    const changes: unknown = JSON.parse(firstText(listed));
    const list: unknown = isRecord(changes) ? changes['changes'] : undefined;
    const first: unknown = Array.isArray(list) ? list[0] : undefined;
    expect(first).toMatchObject({ path: 'new.md', method: 'notes.create', undoable: true, undone: false });
    const id = isRecord(first) ? first['id'] : undefined;
    expect(typeof id).toBe('string');
    const undone = await launched.call('undo_change', { id });
    expect(undone.isError).toBe(false);
    expect(JSON.parse(firstText(undone))).toMatchObject({ restored: 'trashed', path: 'new.md' });
    expect(made.vault.contents()['new.md']).toBeUndefined();
  });

  it('refuses read_note on .obsidian/app.json with FORBIDDEN_PATH', async () => {
    const made = makeWorld();
    await startBridge(made);
    const launched = await launch(made, fakeVaultArgs(made));
    const reply = await launched.call('read_note', { path: '.obsidian/app.json' });
    expect(reply.isError).toBe(true);
    expect(firstText(reply).startsWith('FORBIDDEN_PATH')).toBe(true);
  });

  it('answers open_note on a missing path with NOT_FOUND and leaves the vault unchanged', async () => {
    const made = makeWorld();
    await startBridge(made);
    const launched = await launch(made, fakeVaultArgs(made));
    const before = { ...made.vault.contents() };
    const reply = await launched.call('open_note', { path: 'missing.md' });
    expect(reply.isError).toBe(true);
    expect(firstText(reply).startsWith('NOT_FOUND')).toBe(true);
    expect(made.vault.contents()).toEqual(before);
    expect(made.vault.opened()).toEqual([]);
  });

  it('answers unavailable once the bridge stops, and succeeds after it starts again with a new token', async () => {
    const made = makeWorld();
    const first = await startBridge(made);
    const launched = await launch(made, fakeVaultArgs(made));
    expect((await launched.call('read_note', { path: 'a.md' })).isError).toBe(false);
    await first.server.stop();
    const afterStop = await launched.call('read_note', { path: 'a.md' });
    expect(afterStop.isError).toBe(true);
    expect([BRIDGE_UNAVAILABLE_TEXT, BRIDGE_DROPPED_TEXT]).toContain(firstText(afterStop));
    const again = await launched.call('read_note', { path: 'a.md' });
    expect(again.isError).toBe(true);
    expect(again.texts).toEqual([BRIDGE_UNAVAILABLE_TEXT]);
    const second = await startBridge(made);
    expect(second.token).not.toBe(first.token);
    const restored = await launched.call('read_note', { path: 'a.md' });
    expect(restored.isError).toBe(false);
    expect(restored.texts[1]).toBe(NOTE);
  });

  it('tells the fifth session RATE_LIMITED in each of ten launchers, and connects again once a seat is free', async () => {
    const made = makeWorld();
    const bridge = await startBridge(made, { maxConnections: 4 });
    const seats: Socket[] = [];
    for (const name of ['seat-1', 'seat-2', 'seat-3', 'seat-4']) seats.push(await holdSeat(made, bridge.token, name));
    await bridge.untilClients(4);
    let last: Launched | undefined;
    for (let index = 0; index < 10; index += 1) {
      const launched = await launch(made, fakeVaultArgs(made));
      const reply = await launched.call('read_note', { path: 'a.md' });
      expect(reply.isError).toBe(true);
      expect(firstText(reply).startsWith('RATE_LIMITED')).toBe(true);
      expect(firstText(reply)).toContain(CONNECTIONS_SENTENCE);
      last = launched;
      if (index < 9) await launched.client.close();
    }
    const freed = seats[0];
    if (freed === undefined || last === undefined) throw new Error('no seat or no launcher');
    freed.destroy();
    await bridge.untilClients(3);
    const reply = await last.call('read_note', { path: 'a.md' });
    expect(reply.isError).toBe(false);
    expect(reply.texts[1]).toBe(NOTE);
  });

  it('remembers a lesson, recalls it, takes the marks of a second client and of a later session of the first, and recalls the counts', async () => {
    const made = makeWorld();
    const bridge = await startBridge(made);
    const writer = await launch(made, fakeVaultArgs(made), {}, 'writer');
    const reader = await launch(made, fakeVaultArgs(made), {}, 'reader');
    const remembered = await writer.call('remember_lesson', { title: 'Retry once', statement: 'A flaky call works the second time.', evidence: 'Seen twice.' });
    expect(JSON.parse(firstText(remembered))).toMatchObject({ path: 'Lessons/Retry once.md', level: 0 });
    const recalled = await reader.call('recall_lessons', { query: 'flaky' });
    expect(JSON.parse(firstText(recalled))).toMatchObject({ lessons: [{ path: 'Lessons/Retry once.md', by: 'writer', helped: 0, score: 0.25 }], truncated: false });
    const own = await writer.call('mark_lesson', { path: 'Lessons/Retry once.md', verdict: 'helped' });
    expect(firstText(own).startsWith('CONFLICT')).toBe(true);
    const marked = await reader.call('mark_lesson', { path: 'Lessons/Retry once.md', verdict: 'helped', note: 'Saved an hour.' });
    expect(JSON.parse(firstText(marked))).toMatchObject({ helped: 1, wrong: 0, retired: false });
    const again = await writer.call('recall_lessons', { query: 'flaky' });
    expect(JSON.parse(firstText(again))).toMatchObject({ lessons: [{ helped: 1, wrong: 0, score: 0.333 }] });
    const forged = await reader.call('set_property', { path: 'Lessons/Retry once.md', key: 'confirmed', value: true });
    expect(firstText(forged).startsWith('FORBIDDEN_PATH')).toBe(true);
    expect(JSON.parse(firstText(await reader.call('review_lessons', {})))).toEqual({ groups: [], nextLevel: 1, truncated: false });
    await writer.client.close();
    await bridge.untilClients(1);
    const later = await launch(made, fakeVaultArgs(made), {}, 'writer');
    const markedLater = await later.call('mark_lesson', { path: 'Lessons/Retry once.md', verdict: 'helped' });
    expect(JSON.parse(firstText(markedLater))).toMatchObject({ helped: 2, wrong: 0, retired: false });
  });

  it('writes nothing to standard error while it works', async () => {
    const made = makeWorld();
    await startBridge(made);
    const launched = await launch(made, fakeVaultArgs(made));
    await launched.call('read_note', { path: 'a.md' });
    await launched.call('read_note', { path: '.obsidian/app.json' });
    expect(launched.stderr()).toBe('');
  });
});

describe('the built launcher choosing a vault', () => {
  const SECOND_KEY_OF = (made: World): string => vaultKeyFor(join(made.home, 'second-vault'));

  const withTwoVaults = async () => {
    const made = makeWorld();
    await startBridge(made);
    const secondKey = SECOND_KEY_OF(made);
    writeDescriptor(descriptorPathFor(made.runtimeDir, secondKey), {
      protocol: PROTOCOL_VERSION,
      vaultKey: secondKey,
      vaultName: 'Second vault',
      vaultPath: join(made.home, 'second-vault'),
      socketPath: socketPathFor(made.runtimeDir, secondKey),
      token: 'd'.repeat(64),
      pid: process.pid,
      startedAt: '2026-01-01T00:00:00.000Z',
    });
    made.tokens.push('d'.repeat(64));
    return made;
  };

  it('uses GATEHOUSE_VAULT when there is no --vault', async () => {
    const made = await withTwoVaults();
    const launched = await launch(made, [], { GATEHOUSE_VAULT: made.vaultPath });
    const reply = await launched.call('vault_info', {});
    expect(reply.isError).toBe(false);
    expect(JSON.parse(firstText(reply))).toMatchObject({ vaultName: 'Fake vault', level: 'edit' });
  });

  it('prefers --vault to GATEHOUSE_VAULT when --vault names the vault that is on', async () => {
    const made = await withTwoVaults();
    const launched = await launch(made, fakeVaultArgs(made), { GATEHOUSE_VAULT: join(made.home, 'second-vault') });
    expect((await launched.call('vault_info', {})).isError).toBe(false);
  });

  it('prefers --vault to GATEHOUSE_VAULT when --vault names the vault that is off', async () => {
    const made = await withTwoVaults();
    const launched = await launch(made, ['--vault', join(made.home, 'second-vault')], { GATEHOUSE_VAULT: made.vaultPath });
    const reply = await launched.call('vault_info', {});
    expect(reply.isError).toBe(true);
    expect(reply.texts).toEqual([BRIDGE_UNAVAILABLE_TEXT]);
  });

  it('names both vaults and --vault when neither is given', async () => {
    const made = await withTwoVaults();
    const launched = await launch(made);
    const reply = await launched.call('vault_info', {});
    expect(reply.isError).toBe(true);
    const text = firstText(reply);
    expect(text).toContain('Fake vault');
    expect(text).toContain('Second vault');
    expect(text).toContain('--vault');
  });
});

describe('the built launcher refusing to start', () => {
  it('fails to connect for --vault notes and writes exactly RELATIVE_VAULT_LINE to standard error', async () => {
    const made = makeWorld();
    const { transport, stderr, stderrEnded } = launcherTransport(made, ['--vault', 'notes'], {});
    const client = new Client({ name: 'e2e-probe', version: '1.0.0' });
    cleanups.push(() => client.close());
    await expect(within(client.connect(transport), WAIT_MS, 'the connection to fail')).rejects.toThrow();
    await stderrEnded();
    expect(stderr()).toBe(RELATIVE_VAULT_LINE);
  });
});
