import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Dispatcher, Handled } from '../../src/core/dispatcher';
import { createBridgeClient } from '../../src/launcher/bridgeClient';
import type { BridgeClient } from '../../src/launcher/bridgeClient';
import { createBridge } from '../../src/plugin/bridge';
import type { Bridge, BridgeDeps, BridgeState } from '../../src/plugin/bridge';
import { PROTOCOL_VERSION } from '../../src/shared/protocol';
import type { Level } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import { readDescriptor } from '../../src/transport/descriptor';
import type { Descriptor } from '../../src/transport/descriptor';
import { descriptorPathFor, launcherPathFor, logPathFor, runtimeDirIn, socketPathFor, vaultKeyFor } from '../../src/transport/runtimeDir';

const LAUNCHER_TEXT = 'launcher text\n';
const VAULT_NAME = 'Stand-in vault';
const START_TIME = Date.UTC(2026, 0, 1);
const WAIT_MS = 5000;
const LOG_PROBLEM = 'The activity log could not be written.';
const NO_VAULT_PROBLEM = 'The vault folder could not be found.';
const PLATFORM_PROBLEM = 'This platform is not supported.';
const DESCRIPTOR_PROBLEM = 'The session descriptor could not be written.';
const LAUNCHER_PROBLEM = 'The launcher file could not be written.';
const ANSWER = { answered: true };

type Reply = { readonly id: number | null; readonly ok: boolean };
type World = {
  readonly home: string;
  readonly runtimeDir: string;
  readonly vaultPath: string;
  readonly realVaultPath: string;
  readonly socketPath: string;
  readonly descriptorPath: string;
  readonly logPath: string;
  readonly launcherPath: string;
  readonly level: { current: Level };
  readonly states: BridgeState[];
  readonly bridge: Bridge;
  readonly another: (changes: Partial<BridgeDeps>) => Bridge;
  readonly descriptor: () => Descriptor;
};

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const userId = (): number => {
  if (typeof process.getuid !== 'function') throw new Error('The tests need a system with user ids.');
  return process.getuid();
};

const answered: Handled = { outcome: ok(ANSWER), path: null, changeId: null };

const stubDispatcher = (handle: Dispatcher['handle'] = () => Promise.resolve(answered)): Dispatcher => ({
  handle,
  changes: () => [],
  undo: () => Promise.resolve(err({ code: 'NOT_FOUND', message: 'none' })),
  undoLatest: () => Promise.resolve(err({ code: 'NOT_FOUND', message: 'none' })),
  unadopted: () => Promise.resolve({ count: 0, isWhole: true }),
  clear: () => undefined,
});

const makeWorld = (level: Level, changes: Partial<BridgeDeps> = {}, vaultFolder = 'vault'): World => {
  const home = mkdtempSync('/tmp/gh-');
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const vaultPath = join(home, vaultFolder);
  mkdirSync(vaultPath);
  const realVaultPath = realpathSync.native(vaultPath);
  const runtimeDir = runtimeDirIn(home);
  const key = vaultKeyFor(realVaultPath);
  const current = { current: level };
  const states: BridgeState[] = [];
  const another = (others: Partial<BridgeDeps>): Bridge => {
    const made = createBridge({
      homeDir: home,
      uid: userId(),
      vaultBasePath: vaultPath,
      vaultName: VAULT_NAME,
      pluginVersion: '0.0.0',
      launcherSource: LAUNCHER_TEXT,
      level: () => current.current,
      dispatcher: stubDispatcher(),
      clock: { now: () => START_TIME },
      onState: (state) => states.push(state),
      onEvent: () => undefined,
      ...changes,
      ...others,
    });
    cleanups.push(() => made.stop());
    return made;
  };
  const descriptorPath = descriptorPathFor(runtimeDir, key);
  const descriptor = (): Descriptor => {
    const read = readDescriptor(descriptorPath, userId());
    if (!read.ok) throw new Error(read.error);
    return read.value;
  };
  return {
    home,
    runtimeDir,
    vaultPath,
    realVaultPath,
    socketPath: socketPathFor(runtimeDir, key),
    descriptorPath,
    logPath: logPathFor(runtimeDir, key),
    launcherPath: launcherPathFor(runtimeDir),
    level: current,
    states,
    bridge: another({}),
    another,
    descriptor,
  };
};

const modeOf = (path: string): number => lstatSync(path).mode & 0o777;

const identityOf = (path: string): string => {
  const stats = lstatSync(path, { bigint: true });
  return `${stats.ino} ${stats.mtimeNs}`;
};

const connects = (socketPath: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection({ path: socketPath });
    socket.once('error', () => resolve(false));
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
  });

const isReply = (value: unknown): value is Reply => typeof value === 'object' && value !== null && 'id' in value && 'ok' in value && typeof value.ok === 'boolean';

const hello = (socketPath: string, token: string): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath });
    const timer = setTimeout(() => socket.destroy(new Error('no reply to hello')), WAIT_MS);
    let received = '';
    socket.once('close', () => clearTimeout(timer));
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write(`${JSON.stringify({ id: 1, method: 'hello', params: { protocol: PROTOCOL_VERSION, token, client: { name: 'probe', version: '1' } } })}\n`);
    });
    socket.on('data', (chunk: Buffer) => {
      received += chunk.toString('utf8');
      if (!received.includes('\n')) return;
      const reply: unknown = JSON.parse(received);
      socket.destroy();
      if (isReply(reply)) resolve(reply);
      else reject(new Error('the reply has another form'));
    });
  });

const clientOf = (world: World, vaultPath: string = world.vaultPath): BridgeClient => {
  const client = createBridgeClient({ runtimeDir: world.runtimeDir, uid: userId(), vaultPath, client: () => ({ name: 'probe', version: '1' }) });
  cleanups.push(() => client.close());
  return client;
};

const expectStopped = async (world: World): Promise<void> => {
  expect(existsSync(world.socketPath)).toBe(false);
  expect(existsSync(world.descriptorPath)).toBe(false);
  expect(world.bridge.state()).toEqual({ running: false, problem: null, clients: [] });
  expect(await connects(world.socketPath)).toBe(false);
};

describe('the bridge at a level', () => {
  it('makes no runtime directory at level off', async () => {
    const world = makeWorld('off');
    await world.bridge.apply();
    expect(existsSync(world.runtimeDir)).toBe(false);
    expect(world.bridge.state()).toEqual({ running: false, problem: null, clients: [] });
  });

  it('makes the directory, the socket, the descriptor and the launcher at level read', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    expect(world.bridge.state()).toEqual({ running: true, problem: null, clients: [] });
    expect(world.states).toEqual([{ running: true, problem: null, clients: [] }]);
    expect(modeOf(world.runtimeDir)).toBe(0o700);
    expect(lstatSync(world.socketPath).isSocket()).toBe(true);
    expect([world.socketPath, world.descriptorPath, world.launcherPath].map(modeOf)).toEqual([0o600, 0o600, 0o600]);
    expect(readFileSync(world.launcherPath, 'utf8')).toBe(LAUNCHER_TEXT);
    const { token, ...rest } = world.descriptor();
    expect(token).toMatch(/^[0-9a-f]{64}$/u);
    expect(rest).toEqual({
      protocol: PROTOCOL_VERSION,
      vaultKey: vaultKeyFor(world.realVaultPath),
      vaultName: VAULT_NAME,
      vaultPath: world.realVaultPath,
      socketPath: world.socketPath,
      pid: process.pid,
      startedAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('changes nothing on a second apply at the same level', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    const { token } = world.descriptor();
    const launcher = identityOf(world.launcherPath);
    await world.bridge.apply();
    expect(world.bridge.state().running).toBe(true);
    expect(world.descriptor().token).toBe(token);
    expect(identityOf(world.launcherPath)).toBe(launcher);
    expect(world.states).toHaveLength(1);
  });

  it('keeps the launcher file over a new start when its text is the same', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    const launcher = identityOf(world.launcherPath);
    await world.bridge.stop();
    await world.bridge.apply();
    expect(world.bridge.state().running).toBe(true);
    expect(identityOf(world.launcherPath)).toBe(launcher);
  });

  it('writes the launcher file again when its text differs', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    await world.bridge.stop();
    await world.another({ launcherSource: 'newer text\n' }).apply();
    expect(readFileSync(world.launcherPath, 'utf8')).toBe('newer text\n');
    expect(modeOf(world.launcherPath)).toBe(0o600);
  });

  it('writes the launcher file again when others may read it', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    await world.bridge.stop();
    chmodSync(world.launcherPath, 0o644);
    await world.bridge.apply();
    expect(modeOf(world.launcherPath)).toBe(0o600);
  });

  it('removes the socket and the descriptor at level off and keeps the launcher and the log', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    expect((await clientOf(world).call('vault.info', {})).ok).toBe(true);
    world.level.current = 'off';
    await world.bridge.apply();
    await expectStopped(world);
    expect(existsSync(world.launcherPath)).toBe(true);
    expect(readFileSync(world.logPath, 'utf8')).toContain('vault.info');
  });

  it('makes a new token for every start', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    const first = world.descriptor().token;
    await world.bridge.stop();
    await world.bridge.apply();
    expect(world.descriptor().token).not.toBe(first);
  });

  it('reports a client that joins and one that leaves', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    const client = clientOf(world);
    await client.call('vault.info', {});
    expect(world.bridge.state()).toEqual({ running: true, problem: null, clients: ['probe'] });
    expect(world.states.at(-1)).toEqual(world.bridge.state());
    await world.bridge.stop();
    expect(world.states.at(-1)).toEqual({ running: false, problem: null, clients: [] });
  });
});

describe('calls that overlap', () => {
  it('runs one bridge for two applies made together', async () => {
    const world = makeWorld('read');
    await Promise.all([world.bridge.apply(), world.bridge.apply()]);
    expect(world.bridge.state()).toEqual({ running: true, problem: null, clients: [] });
    expect(await hello(world.socketPath, world.descriptor().token)).toMatchObject({ id: 1, ok: true });
  });

  it('stops what a start under way has started', async () => {
    const world = makeWorld('read');
    await Promise.all([world.bridge.apply(), world.bridge.stop()]);
    expect(world.states.map((state) => state.running)).toEqual([true, false]);
    await expectStopped(world);
  });

  it('stops when the level goes to off while a start is under way', async () => {
    const world = makeWorld('read');
    const first = world.bridge.apply();
    await Promise.resolve();
    world.level.current = 'off';
    await Promise.all([first, world.bridge.apply()]);
    expect(world.states.map((state) => state.running)).toEqual([true, false]);
    await expectStopped(world);
  });
});

describe('a bridge that cannot start', () => {
  it('reports a system with no user ids and makes no directory', async () => {
    const world = makeWorld('read', { uid: null });
    await world.bridge.apply();
    expect(world.bridge.state()).toEqual({ running: false, problem: PLATFORM_PROBLEM, clients: [] });
    expect(world.states).toEqual([world.bridge.state()]);
    expect(existsSync(world.runtimeDir)).toBe(false);
    world.level.current = 'off';
    await world.bridge.apply();
    expect(world.bridge.state().problem).toBeNull();
  });

  it('has no problem at level off on a system with no user ids', async () => {
    const world = makeWorld('off', { uid: null });
    await world.bridge.apply();
    expect(world.bridge.state()).toEqual({ running: false, problem: null, clients: [] });
  });

  it('names the rule for a runtime directory that others may open', async () => {
    const world = makeWorld('read');
    mkdirSync(world.runtimeDir);
    chmodSync(world.runtimeDir, 0o755);
    await world.bridge.apply();
    expect(world.bridge.state()).toEqual({ running: false, problem: `${world.runtimeDir} must give no permission to group or others.`, clients: [] });
    expect(existsSync(world.launcherPath)).toBe(false);
  });

  it('reports a vault folder that is not there and makes no directory', async () => {
    const world = makeWorld('read');
    const bridge = world.another({ vaultBasePath: join(world.home, 'missing') });
    await bridge.apply();
    expect(bridge.state()).toEqual({ running: false, problem: NO_VAULT_PROBLEM, clients: [] });
    expect(existsSync(world.runtimeDir)).toBe(false);
  });

  it('reports a launcher file that cannot be written and opens no socket', async () => {
    const world = makeWorld('read');
    mkdirSync(world.launcherPath, { recursive: true });
    chmodSync(world.runtimeDir, 0o700);
    await world.bridge.apply();
    expect(world.bridge.state()).toEqual({ running: false, problem: LAUNCHER_PROBLEM, clients: [] });
    expect(existsSync(world.socketPath)).toBe(false);
  });

  it('stops the server when the descriptor cannot be written, and starts once it can', async () => {
    const world = makeWorld('read');
    mkdirSync(world.descriptorPath, { recursive: true });
    chmodSync(world.runtimeDir, 0o700);
    await world.bridge.apply();
    expect(world.bridge.state()).toEqual({ running: false, problem: DESCRIPTOR_PROBLEM, clients: [] });
    expect(await connects(world.socketPath)).toBe(false);
    rmSync(world.descriptorPath, { recursive: true });
    await world.bridge.apply();
    expect(world.bridge.state()).toEqual({ running: true, problem: null, clients: [] });
  });

  it('leaves the files of another instance that serves the same vault', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    const { token } = world.descriptor();
    const second = world.another({});
    await second.apply();
    expect(second.state()).toEqual({ running: false, problem: `Another instance is listening on ${world.socketPath}.`, clients: [] });
    await second.stop();
    expect(world.descriptor().token).toBe(token);
    expect(await hello(world.socketPath, token)).toMatchObject({ ok: true });
  });
});

describe('files left by an app that quit', () => {
  const leaveSocket = async (world: World): Promise<void> => {
    const other = join(world.runtimeDir, 'x');
    const server = createServer();
    await new Promise<void>((resolve) => {
      server.listen({ path: other }, resolve);
    });
    renameSync(other, world.socketPath);
    await new Promise((resolve) => server.close(resolve));
  };

  const leaveFiles = async (world: World): Promise<void> => {
    mkdirSync(world.runtimeDir, { mode: 0o700 });
    await leaveSocket(world);
    for (const path of [world.descriptorPath, world.launcherPath, world.logPath]) writeFileSync(path, 'left', { mode: 0o600 });
  };

  it('are removed at level off, and the launcher and the log remain', async () => {
    const world = makeWorld('off');
    await leaveFiles(world);
    expect(lstatSync(world.socketPath).isSocket()).toBe(true);
    await world.bridge.apply();
    expect([world.socketPath, world.descriptorPath, world.launcherPath, world.logPath].map(existsSync)).toEqual([false, false, true, true]);
    expect(world.bridge.state()).toEqual({ running: false, problem: null, clients: [] });
  });

  it('are replaced by a start', async () => {
    const world = makeWorld('read');
    await leaveFiles(world);
    await world.bridge.apply();
    expect(await hello(world.socketPath, world.descriptor().token)).toMatchObject({ ok: true });
  });

  it('are left alone when they belong to another vault', async () => {
    const world = makeWorld('off');
    await leaveFiles(world);
    const other = descriptorPathFor(world.runtimeDir, vaultKeyFor('/another vault'));
    writeFileSync(other, 'other', { mode: 0o600 });
    await world.bridge.apply();
    expect(readFileSync(other, 'utf8')).toBe('other');
    expect(existsSync(world.descriptorPath)).toBe(false);
  });

  it('are left alone while another instance answers on the socket', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    const { token } = world.descriptor();
    const second = world.another({ level: () => 'off' });
    await second.apply();
    expect(second.state().problem).toBeNull();
    expect(world.descriptor().token).toBe(token);
    expect(await hello(world.socketPath, token)).toMatchObject({ ok: true });
  });

  it('are left alone in a directory that others may open', async () => {
    const world = makeWorld('off');
    await leaveFiles(world);
    chmodSync(world.runtimeDir, 0o755);
    await world.bridge.apply();
    expect(existsSync(world.descriptorPath)).toBe(true);
  });
});

describe('an activity log that cannot be written', () => {
  const breakLog = (world: World): void => {
    rmSync(world.logPath, { force: true });
    mkdirSync(world.logPath);
  };

  it('reports it once, answers every request and keeps running', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    breakLog(world);
    const client = clientOf(world);
    expect(await client.call('vault.info', {})).toEqual(ok(ANSWER));
    const failed: BridgeState = { running: true, problem: LOG_PROBLEM, clients: ['probe'] };
    expect(world.bridge.state()).toEqual(failed);
    expect(world.states.at(-1)).toEqual(failed);
    const calls = world.states.length;
    expect(await client.call('vault.info', {})).toEqual(ok(ANSWER));
    expect(world.states).toHaveLength(calls);
    expect(world.bridge.state()).toEqual(failed);
  });

  it('keeps the problem until the bridge next starts', async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    breakLog(world);
    await clientOf(world).call('vault.info', {});
    await world.bridge.stop();
    expect(world.bridge.state()).toEqual({ running: false, problem: LOG_PROBLEM, clients: [] });
    rmSync(world.logPath, { recursive: true });
    await world.bridge.apply();
    expect(world.bridge.state()).toEqual({ running: true, problem: null, clients: [] });
  });

  it('says nothing about a request that ends after its bridge has stopped', async () => {
    let started: () => void = () => undefined;
    let finish: (handled: Handled) => void = () => undefined;
    const underWay = new Promise<void>((resolve) => {
      started = resolve;
    });
    const held = new Promise<Handled>((resolve) => {
      finish = resolve;
    });
    const dispatcher = stubDispatcher(() => {
      started();
      return held;
    });
    const world = makeWorld('read', { dispatcher });
    await world.bridge.apply();
    const call = clientOf(world).call('vault.info', {});
    await underWay;
    await world.bridge.stop();
    await call;
    breakLog(world);
    const calls = world.states.length;
    finish(answered);
    await new Promise((resolve) => setImmediate(resolve));
    expect(world.states).toHaveLength(calls);
    expect(world.bridge.state()).toEqual({ running: false, problem: null, clients: [] });
  });
});

describe('the command for Claude Code', () => {
  it('holds the launcher and the vault, each in single quotes', () => {
    const world = makeWorld('off');
    expect(world.bridge.launcherCommand()).toBe(`claude mcp add gatehouse -- node '${world.home}/.obsidian-gatehouse/launcher.js' --vault '${world.realVaultPath}'`);
  });

  it('changes only the single quote in a path', () => {
    const world = makeWorld('off', {}, `a b $HOME "c" \`d\` 'e`);
    const parent = realpathSync.native(world.home);
    expect(world.bridge.launcherCommand()).toBe(`claude mcp add gatehouse -- node '${world.home}/.obsidian-gatehouse/launcher.js' --vault '${parent}/a b $HOME "c" \`d\` '\\''e'`);
  });

  it('holds the path as given when the vault folder cannot be found', () => {
    const world = makeWorld('off');
    const missing = join(world.home, 'missing');
    expect(world.another({ vaultBasePath: missing }).launcherCommand().endsWith(` --vault '${missing}'`)).toBe(true);
  });
});

describe('a vault reached through a link', () => {
  const linkTo = (world: World): string => {
    const link = join(world.home, 'link');
    symlinkSync(world.vaultPath, link);
    return link;
  };

  it('puts the descriptor under the key of the real path', async () => {
    const world = makeWorld('read');
    const bridge = world.another({ vaultBasePath: linkTo(world) });
    await bridge.apply();
    expect(bridge.state().running).toBe(true);
    expect(world.descriptor().vaultPath).toBe(world.realVaultPath);
  });

  it("is found by the launcher's own client, by the folder and by the link", async () => {
    const world = makeWorld('read');
    await world.bridge.apply();
    expect(await clientOf(world).call('vault.info', {})).toEqual(ok(ANSWER));
    expect(await clientOf(world, linkTo(world)).call('vault.info', {})).toEqual(ok(ANSWER));
  });
});
