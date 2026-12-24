import { readFileSync, realpathSync, rmSync } from 'node:fs';
import type { Dispatcher } from '../core/dispatcher';
import type { LiveEvent } from '../core/events';
import type { Clock } from '../core/ports';
import { LIMITS, PROTOCOL_VERSION } from '../shared/protocol';
import type { Level } from '../shared/protocol';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { createActivityLog } from '../transport/activityLog';
import { writeDescriptor } from '../transport/descriptor';
import type { Descriptor } from '../transport/descriptor';
import { checkOwnedFile, checkRuntimeDir, descriptorPathFor, ensureRuntimeDir, launcherPathFor, logPathFor, runtimeDirIn, socketPathFor, vaultKeyFor, writeOwnedFile } from '../transport/runtimeDir';
import { clearStaleSocket, createBridgeServer, newToken } from '../transport/server';
import type { BridgeServer } from '../transport/server';
import { createQueue } from './queue';

export type BridgeState = { readonly running: boolean; readonly problem: string | null; readonly clients: readonly string[] };
export type BridgeDeps = { readonly homeDir: string; readonly uid: number | null; readonly vaultBasePath: string; readonly vaultName: string; readonly pluginVersion: string; readonly launcherSource: string; readonly level: () => Level; readonly dispatcher: Dispatcher; readonly clock: Clock; readonly onState: (state: BridgeState) => void; readonly onEvent: (event: LiveEvent) => void };
export type Bridge = { readonly apply: () => Promise<void>; readonly stop: () => Promise<void>; readonly state: () => BridgeState; readonly launcherCommand: () => string };

const PLATFORM_PROBLEM = 'This platform is not supported.';
const NO_VAULT_PROBLEM = 'The vault folder could not be found.';
const LOG_PROBLEM = 'The activity log could not be written.';
const LAUNCHER_PROBLEM = 'The launcher file could not be written.';
const DESCRIPTOR_PROBLEM = 'The session descriptor could not be written.';
const DESCRIPTOR_LEFT_PROBLEM = 'The session descriptor could not be removed.';

type Session = { readonly server: BridgeServer; readonly descriptorPath: string; readonly descriptor: Descriptor };

const attempt = (action: () => void, problem: string): Result<true, string> => {
  try {
    action();
    return ok(true);
  } catch {
    return err(problem);
  }
};

const realPathOf = (path: string): string | undefined => {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
};

const holdsText = (file: string, uid: number, text: string): boolean => {
  if (!checkOwnedFile(file, uid).ok) return false;
  try {
    return readFileSync(file, 'utf8') === text;
  } catch {
    return false;
  }
};

const installLauncher = (file: string, uid: number, source: string): Result<true, string> =>
  holdsText(file, uid, source) ? ok(true) : attempt(() => writeOwnedFile(file, source), LAUNCHER_PROBLEM);

const removeDescriptor = (file: string): Result<true, string> => attempt(() => rmSync(file, { force: true }), DESCRIPTOR_LEFT_PROBLEM);

const inSingleQuotes = (path: string): string => `'${path.replaceAll("'", String.raw`'\''`)}'`;

const sameState = (left: BridgeState, right: BridgeState): boolean =>
  left.running === right.running &&
  left.problem === right.problem &&
  left.clients.length === right.clients.length &&
  left.clients.every((name, index) => name === right.clients[index]);

export const createBridge = (deps: BridgeDeps): Bridge => {
  const runtimeDir = runtimeDirIn(deps.homeDir);
  const inTurn = createQueue();
  let current: BridgeState = { running: false, problem: null, clients: [] };
  let session: Session | null = null;

  const publish = (next: BridgeState): void => {
    if (sameState(current, next)) return;
    current = next;
    deps.onState(next);
  };

  const createSession = (vaultPath: string): Session => {
    const vaultKey = vaultKeyFor(vaultPath);
    const socketPath = socketPathFor(runtimeDir, vaultKey);
    const token = newToken();
    const whileOpen = (change: Partial<BridgeState>): void => {
      if (session === created) publish({ ...current, ...change });
    };
    const created: Session = {
      server: createBridgeServer({
        socketPath,
        token,
        pluginVersion: deps.pluginVersion,
        vaultName: deps.vaultName,
        level: deps.level,
        dispatcher: deps.dispatcher,
        activity: createActivityLog(logPathFor(runtimeDir, vaultKey), LIMITS.logMaxBytes, LIMITS.logMemoryEntries, () => whileOpen({ problem: LOG_PROBLEM })),
        clock: deps.clock,
        onEvent: deps.onEvent,
        onClientsChanged: (clients) => whileOpen({ clients }),
      }),
      descriptorPath: descriptorPathFor(runtimeDir, vaultKey),
      descriptor: {
        protocol: PROTOCOL_VERSION,
        vaultKey,
        vaultName: deps.vaultName,
        vaultPath,
        socketPath,
        token,
        pid: process.pid,
        startedAt: new Date(deps.clock.now()).toISOString(),
      },
    };
    return created;
  };

  const serve = async ({ server, descriptorPath, descriptor }: Session): Promise<Result<true, string>> => {
    const started = await server.start();
    if (!started.ok) return started;
    const written = attempt(() => writeDescriptor(descriptorPath, descriptor), DESCRIPTOR_PROBLEM);
    if (!written.ok) await server.stop();
    return written;
  };

  const start = async (): Promise<Result<true, string>> => {
    if (deps.uid === null) return err(PLATFORM_PROBLEM);
    const vaultPath = realPathOf(deps.vaultBasePath);
    if (vaultPath === undefined) return err(NO_VAULT_PROBLEM);
    const ready = ensureRuntimeDir(runtimeDir, deps.uid);
    if (!ready.ok) return ready;
    const installed = installLauncher(launcherPathFor(runtimeDir), deps.uid, deps.launcherSource);
    if (!installed.ok) return installed;
    session = createSession(vaultPath);
    const served = await serve(session);
    if (!served.ok) session = null;
    return served;
  };

  const open = async (): Promise<void> => {
    if (session !== null) return;
    current = { ...current, problem: null };
    const started = await start();
    publish(started.ok ? { ...current, running: true } : { running: false, problem: started.error, clients: [] });
  };

  const endSession = async ({ server, descriptorPath }: Session): Promise<Result<true, string>> => {
    const removed = removeDescriptor(descriptorPath);
    await server.stop();
    session = null;
    return removed;
  };

  const removeLeftFiles = async (): Promise<Result<true, string>> => {
    const vaultPath = realPathOf(deps.vaultBasePath);
    if (deps.uid === null || vaultPath === undefined || !checkRuntimeDir(runtimeDir, deps.uid).ok) return ok(true);
    const vaultKey = vaultKeyFor(vaultPath);
    const cleared = await clearStaleSocket(socketPathFor(runtimeDir, vaultKey), LIMITS.staleSocketProbeMs);
    return cleared.ok ? removeDescriptor(descriptorPathFor(runtimeDir, vaultKey)) : ok(true);
  };

  const settle = (ended: Result<true, string>): void => {
    const kept = current.problem === LOG_PROBLEM ? LOG_PROBLEM : null;
    publish({ running: false, problem: ended.ok ? kept : ended.error, clients: [] });
  };

  const close = async (): Promise<void> => settle(session === null ? ok(true) : await endSession(session));

  const turnOff = async (): Promise<void> => (session === null ? settle(await removeLeftFiles()) : close());

  return {
    apply: () => inTurn(() => (deps.level() === 'off' ? turnOff() : open())),
    stop: () => inTurn(close),
    state: () => current,
    launcherCommand: () => {
      const launcher = inSingleQuotes(launcherPathFor(runtimeDir));
      const vault = inSingleQuotes(realPathOf(deps.vaultBasePath) ?? deps.vaultBasePath);
      return `claude mcp add gatehouse -- node ${launcher} --vault ${vault}`;
    },
  };
};
