import { createAdoptedLessons } from '../../src/core/adoption';
import type { AdoptedLessons } from '../../src/core/adoption';
import { createDispatcher } from '../../src/core/dispatcher';
import type { Asker, Dispatcher, DispatcherDeps, Handled } from '../../src/core/dispatcher';
import type { LiveEvent } from '../../src/core/events';
import { sha256Hex } from '../../src/core/hash';
import { DEFAULT_PROTECTED_NAMES } from '../../src/core/pathPolicy';
import type { PathPolicyConfig } from '../../src/core/pathPolicy';
import type { BridgeError, ErrorCode, Level } from '../../src/shared/protocol';
import type { Result } from '../../src/shared/result';
import { createFakeRealPath } from './fakeRealPath';
import { createFakeVault } from './fakeVault';
import type { FakeVault } from './fakeVault';

export const ROOT = '/vault';
export const START = Date.UTC(2026, 0, 2, 3, 4, 5);
export const CLIENT = 'agent-one';
export const PLUGIN_VERSION = '0.1.0';
export const DEFAULT_POLICY: PathPolicyConfig = {
  configDir: '.obsidian',
  protectedNames: DEFAULT_PROTECTED_NAMES,
  protectedPaths: [],
  readableLinkedFolders: [],
};

export type ManualClock = { readonly now: () => number; readonly advance: (ms: number) => void };
export type State = { level: Level; policy: PathPolicyConfig; lessonsFolder: string | null };
export type Hooks = { listener: (event: LiveEvent) => void };
export type Options = {
  readonly notes?: Readonly<Record<string, string>>;
  readonly files?: readonly string[];
  readonly links?: Readonly<Record<string, string>>;
  readonly level?: Level;
  readonly lessonsFolder?: string | null;
  readonly adopted?: readonly string[];
  readonly saveAdopted?: () => Promise<void>;
  readonly readMs?: number;
  readonly deps?: (deps: DispatcherDeps) => DispatcherDeps;
};
export type World = {
  readonly clock: ManualClock;
  readonly vault: FakeVault;
  readonly adopted: AdoptedLessons;
  readonly state: State;
  readonly events: LiveEvent[];
  readonly hooks: Hooks;
  readonly dispatcher: Dispatcher;
  readonly handle: (method: string, params: unknown, client?: string | Asker) => Promise<Handled>;
};

export const sessionOf = (name: string): string => sha256Hex(name).slice(0, 12);

const askerOf = (client: string | Asker): Asker => (typeof client === 'string' ? { name: client, session: sessionOf(client) } : client);

export const createClock = (): ManualClock => {
  let time = START;
  return {
    now: () => time,
    advance: (ms) => {
      time += ms;
    },
  };
};

export const createWorld = (options: Options = {}): World => {
  const clock = createClock();
  const notes = options.notes ?? {};
  const readMs = options.readMs;
  const vault = createFakeVault(notes, clock, readMs === undefined ? undefined : () => clock.advance(readMs));
  const files = options.files ?? Object.keys(notes).map((path) => `${ROOT}/${path}`);
  const fs = createFakeRealPath({ root: ROOT, files, links: options.links ?? {} });
  const state: State = { level: options.level ?? 'edit', policy: DEFAULT_POLICY, lessonsFolder: options.lessonsFolder === undefined ? 'Lessons' : options.lessonsFolder };
  const adopted = createAdoptedLessons(options.adopted ?? Object.keys(notes).filter((path) => path.startsWith(`${state.lessonsFolder ?? ''}/`)), {
    save: options.saveAdopted ?? (() => Promise.resolve()),
    changed: () => undefined,
  });
  const events: LiveEvent[] = [];
  const hooks: Hooks = { listener: () => undefined };
  let ids = 0;
  const deps: DispatcherDeps = {
    vault,
    fs,
    clock,
    policy: () => state.policy,
    lessonsFolder: () => state.lessonsFolder,
    adopted,
    level: () => state.level,
    pluginVersion: PLUGIN_VERSION,
    newId: () => {
      ids += 1;
      return ids.toString(16).padStart(12, '0');
    },
    onEvent: (event) => {
      events.push(event);
      hooks.listener(event);
    },
  };
  const dispatcher = createDispatcher(options.deps === undefined ? deps : options.deps(deps));
  return { clock, vault, adopted, state, events, hooks, dispatcher, handle: (method, params, client = CLIENT) => dispatcher.handle(askerOf(client), method, params) };
};

export const codeOfResult = (outcome: Result<unknown, BridgeError>): ErrorCode | null => (outcome.ok ? null : outcome.error.code);

export const codeOf = (handled: Handled): ErrorCode | null => codeOfResult(handled.outcome);
