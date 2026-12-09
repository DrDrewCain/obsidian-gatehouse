import { describe, expect, it } from 'vitest';
import { createDispatcher } from '../../src/core/dispatcher';
import type { Dispatcher, DispatcherDeps, Handled } from '../../src/core/dispatcher';
import { PERSON } from '../../src/core/events';
import type { LiveEvent } from '../../src/core/events';
import { sha256Hex } from '../../src/core/hash';
import { DEFAULT_PROTECTED_NAMES } from '../../src/core/pathPolicy';
import type { PathPolicyConfig } from '../../src/core/pathPolicy';
import type { VaultPort } from '../../src/core/ports';
import { utf8Length } from '../../src/core/utf8';
import { INTERNAL_MESSAGE, LIMITS, PROTOCOL_VERSION } from '../../src/shared/protocol';
import type { BridgeError, ErrorCode, Level } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';
import { createFakeRealPath } from './fakeRealPath';
import { createFakeVault } from './fakeVault';
import type { FakeVault } from './fakeVault';

const ROOT = '/vault';
const START = Date.UTC(2026, 0, 2, 3, 4, 5);
const START_ISO = new Date(START).toISOString();
const CLIENT = 'agent-one';
const PLUGIN_VERSION = '0.1.0';
const NOTE = '# A\n\nalpha\n\n# B\n\nbeta\n';
const INTERNAL = { code: 'INTERNAL', message: INTERNAL_MESSAGE } as const;
const DEFAULT_POLICY: PathPolicyConfig = {
  configDir: '.obsidian',
  protectedNames: DEFAULT_PROTECTED_NAMES,
  protectedPaths: [],
  readableLinkedFolders: [],
};
const LINKED = { '/vault/Linked': '/outside/linked' };

type ManualClock = { readonly now: () => number; readonly advance: (ms: number) => void };
type State = { level: Level; policy: PathPolicyConfig };
type Hooks = { listener: (event: LiveEvent) => void };
type Options = {
  readonly notes?: Readonly<Record<string, string>>;
  readonly files?: readonly string[];
  readonly links?: Readonly<Record<string, string>>;
  readonly level?: Level;
  readonly readMs?: number;
  readonly deps?: (deps: DispatcherDeps) => DispatcherDeps;
};
type World = {
  readonly clock: ManualClock;
  readonly vault: FakeVault;
  readonly state: State;
  readonly events: LiveEvent[];
  readonly hooks: Hooks;
  readonly dispatcher: Dispatcher;
  readonly handle: (method: string, params: unknown, client?: string) => Promise<Handled>;
};

const createClock = (): ManualClock => {
  let time = START;
  return {
    now: () => time,
    advance: (ms) => {
      time += ms;
    },
  };
};

const createWorld = (options: Options = {}): World => {
  const clock = createClock();
  const notes = options.notes ?? {};
  const readMs = options.readMs;
  const vault = createFakeVault(notes, clock, readMs === undefined ? undefined : () => clock.advance(readMs));
  const files = options.files ?? Object.keys(notes).map((path) => `${ROOT}/${path}`);
  const fs = createFakeRealPath({ root: ROOT, files, links: options.links ?? {} });
  const state: State = { level: options.level ?? 'edit', policy: DEFAULT_POLICY };
  const events: LiveEvent[] = [];
  const hooks: Hooks = { listener: () => undefined };
  let ids = 0;
  const deps: DispatcherDeps = {
    vault,
    fs,
    clock,
    policy: () => state.policy,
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
  return { clock, vault, state, events, hooks, dispatcher, handle: (method, params, client = CLIENT) => dispatcher.handle(client, method, params) };
};

const codeOfResult = (outcome: Result<unknown, BridgeError>): ErrorCode | null => (outcome.ok ? null : outcome.error.code);

const codeOf = (handled: Handled): ErrorCode | null => codeOfResult(handled.outcome);

const withVault = (change: Partial<VaultPort>) => (deps: DispatcherDeps): DispatcherDeps => ({ ...deps, vault: { ...deps.vault, ...change } });

const vaultInfo = (world: World, level: Level, noteCount: number) =>
  ok({
    vaultName: world.vault.name,
    level,
    pluginVersion: PLUGIN_VERSION,
    protocol: PROTOCOL_VERSION,
    noteCount,
    limits: { maxNoteBytes: LIMITS.maxNoteBytes, listMax: LIMITS.listMax, searchMax: LIMITS.searchMax },
  });

const changeIdOf = (handled: Handled): string => {
  if (handled.changeId === null) throw new Error('No change was made.');
  return handled.changeId;
};

const writeResult = (path: string, handled: Handled, content: string) => ok({ path, changeId: handled.changeId, sha256: sha256Hex(content) });

const listed = (path: string, content: string) => ({ path, size: utf8Length(content), mtime: START });

const portFailure = (): never => {
  throw new Error('The port failed at /home/someone/vault/Notes/a.md holding alpha.');
};

const onlyLooked = (calls: readonly string[]): boolean => calls.every((name) => name === 'stat' || name === 'exists');

const noteOfBytes = (bytes: number): string => 'x'.repeat(bytes);

describe('the method', () => {
  it('is BAD_REQUEST when it is unknown', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const handled = await world.handle('notes.delete', { path: 'Notes/a.md' });
    expect(codeOf(handled)).toBe('BAD_REQUEST');
    expect(handled.path).toBeNull();
    expect(world.vault.calls()).toEqual([]);
  });

  it('is BAD_REQUEST for hello', async () => {
    const world = createWorld();
    const handled = await world.handle('hello', { protocol: PROTOCOL_VERSION, token: 'a'.repeat(64), client: { name: 'x', version: '1' } });
    expect(codeOf(handled)).toBe('BAD_REQUEST');
  });

  it('gives a fixed message that does not repeat the method', async () => {
    const world = createWorld();
    const handled = await world.handle('notes.zebra', {});
    expect(handled.outcome.ok || handled.outcome.error.message.includes('zebra')).toBe(false);
  });
});

describe('the level', () => {
  const editRequests = [
    { method: 'notes.create', params: { path: 'Notes/new.md', content: 'x' } },
    { method: 'notes.append', params: { path: 'Notes/a.md', content: 'x' } },
    { method: 'notes.insertAfterHeading', params: { path: 'Notes/a.md', heading: 'A', content: 'x' } },
    { method: 'notes.replace', params: { path: 'Notes/a.md', oldText: 'alpha', newText: 'omega' } },
    { method: 'notes.setProperty', params: { path: 'Notes/a.md', key: 'tag', value: 'x' } },
    { method: 'changes.undo', params: { id: 'abcdefabcdef' } },
  ];

  it.each(editRequests)('refuses $method at level read with LEVEL_TOO_LOW, and the vault is unchanged', async ({ method, params }) => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE }, level: 'read' });
    expect(codeOf(await world.handle(method, params))).toBe('LEVEL_TOO_LOW');
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
    expect(world.vault.calls()).toEqual([]);
  });

  it.each(editRequests)('refuses $method at level read with LEVEL_TOO_LOW, even with malformed params', async ({ method }) => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE }, level: 'read' });
    expect(codeOf(await world.handle(method, { bogus: true }))).toBe('LEVEL_TOO_LOW');
    expect(codeOf(await world.handle(method, 'not an object'))).toBe('LEVEL_TOO_LOW');
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
  });

  it('refuses vault.info at level off with LEVEL_TOO_LOW', async () => {
    const world = createWorld({ level: 'off' });
    expect(codeOf(await world.handle('vault.info', {}))).toBe('LEVEL_TOO_LOW');
  });

  it.each(['vault.info', 'notes.list', 'notes.search', 'notes.read', 'notes.open', 'changes.list'])('refuses %s at level off', async (method) => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE }, level: 'off' });
    expect(codeOf(await world.handle(method, {}))).toBe('LEVEL_TOO_LOW');
    expect(world.vault.calls()).toEqual([]);
  });

  it('checks the params of a method the level allows', async () => {
    const world = createWorld({ level: 'read' });
    expect(codeOf(await world.handle('notes.read', { bogus: true }))).toBe('BAD_REQUEST');
  });
});

describe('vault.info', () => {
  it('gives the vault name, level, version, protocol, note count and limits', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE, 'Notes/b.md': 'b', 'board.canvas': '{}', 'Notes/data.txt': 'd' }, level: 'read' });
    expect((await world.handle('vault.info', {})).outcome).toEqual(vaultInfo(world, 'read', 3));
  });

  it('counts a note under a linked folder that is not allowed', async () => {
    const world = createWorld({
      notes: { 'Notes/a.md': NOTE, 'Linked/x.md': 'x' },
      files: ['/vault/Notes/a.md', '/outside/linked/x.md'],
      links: LINKED,
    });
    expect((await world.handle('vault.info', {})).outcome).toEqual(vaultInfo(world, 'edit', 2));
    expect(codeOf(await world.handle('notes.read', { path: 'Linked/x.md' }))).toBe('FORBIDDEN_PATH');
  });
});

describe('notes.list', () => {
  const five = { 'Notes/e.md': 'e', 'Notes/b.md': 'b', 'Notes/d.md': 'd', 'Notes/a.md': 'a', 'Notes/c.md': 'c' };

  it('lists notes in path order', async () => {
    const world = createWorld({ notes: five });
    expect((await world.handle('notes.list', {})).outcome).toEqual(
      ok({ notes: ['a', 'b', 'c', 'd', 'e'].map((name) => listed(`Notes/${name}.md`, name)) }),
    );
  });

  it('gives two notes and a nextCursor for limit 2 over five notes, and the next page starts after it', async () => {
    const world = createWorld({ notes: five });
    expect((await world.handle('notes.list', { limit: 2 })).outcome).toEqual(
      ok({ notes: [listed('Notes/a.md', 'a'), listed('Notes/b.md', 'b')], nextCursor: 'Notes/b.md' }),
    );
    expect((await world.handle('notes.list', { limit: 2, cursor: 'Notes/b.md' })).outcome).toEqual(
      ok({ notes: [listed('Notes/c.md', 'c'), listed('Notes/d.md', 'd')], nextCursor: 'Notes/d.md' }),
    );
    expect((await world.handle('notes.list', { limit: 2, cursor: 'Notes/d.md' })).outcome).toEqual(ok({ notes: [listed('Notes/e.md', 'e')] }));
  });

  it('gives no nextCursor when the page is full and no note comes after it', async () => {
    const world = createWorld({ notes: five });
    expect((await world.handle('notes.list', { limit: 5 })).outcome).toEqual(
      ok({ notes: ['a', 'b', 'c', 'd', 'e'].map((name) => listed(`Notes/${name}.md`, name)) }),
    );
    expect((await world.handle('notes.list', { limit: 1, cursor: 'Notes/d.md' })).outcome).toEqual(ok({ notes: [listed('Notes/e.md', 'e')] }));
  });

  it('gives direct children only for a folder with recursive false', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a', 'Notes/Sub/b.md': 'b', 'Notes2/c.md': 'c', 'top.md': 't' } });
    expect((await world.handle('notes.list', { folder: 'Notes', recursive: false })).outcome).toEqual(ok({ notes: [listed('Notes/a.md', 'a')] }));
    expect((await world.handle('notes.list', { folder: 'Notes' })).outcome).toEqual(
      ok({ notes: [listed('Notes/Sub/b.md', 'b'), listed('Notes/a.md', 'a')] }),
    );
    expect((await world.handle('notes.list', { recursive: false })).outcome).toEqual(ok({ notes: [listed('top.md', 't')] }));
  });

  it('leaves out a note under a linked folder that is not allowed, and includes it once the folder is readable', async () => {
    const world = createWorld({
      notes: { 'Notes/a.md': 'a', 'Linked/x.md': 'x' },
      files: ['/vault/Notes/a.md', '/outside/linked/x.md'],
      links: LINKED,
    });
    expect((await world.handle('notes.list', {})).outcome).toEqual(ok({ notes: [listed('Notes/a.md', 'a')] }));
    world.state.policy = { ...DEFAULT_POLICY, readableLinkedFolders: ['Linked'] };
    expect((await world.handle('notes.list', {})).outcome).toEqual(ok({ notes: [listed('Linked/x.md', 'x'), listed('Notes/a.md', 'a')] }));
  });

  it('orders by UTF-16 code unit, so B.md comes before a.md', async () => {
    const world = createWorld({ notes: { 'a.md': 'a', 'B.md': 'b' } });
    expect((await world.handle('notes.list', {})).outcome).toEqual(ok({ notes: [listed('B.md', 'b'), listed('a.md', 'a')] }));
    expect((await world.handle('notes.list', { cursor: 'C.md' })).outcome).toEqual(ok({ notes: [listed('a.md', 'a')] }));
  });

  it('only compares the cursor with note paths: a cursor of ../x gives no error and both notes', async () => {
    const world = createWorld({ notes: { 'a.md': 'a', 'B.md': 'b' } });
    expect((await world.handle('notes.list', { cursor: '../x' })).outcome).toEqual(ok({ notes: [listed('B.md', 'b'), listed('a.md', 'a')] }));
  });

  it('is FORBIDDEN_PATH for the folder .obsidian', async () => {
    const world = createWorld({ notes: { '.obsidian/x.md': 'x' } });
    const handled = await world.handle('notes.list', { folder: '.obsidian' });
    expect(codeOf(handled)).toBe('FORBIDDEN_PATH');
    expect(world.vault.calls()).toEqual([]);
  });

  it('gives an empty list for a folder with no notes under it', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a' } });
    expect((await world.handle('notes.list', { folder: 'Empty' })).outcome).toEqual(ok({ notes: [] }));
  });

  it('leaves out a note whose stored name holds a backslash, and succeeds', async () => {
    const world = createWorld({ notes: { 'Notes/we\\ird.md': 'w', 'Notes/a.md': 'a' } });
    expect((await world.handle('notes.list', {})).outcome).toEqual(ok({ notes: [listed('Notes/a.md', 'a')] }));
  });

  it('gives a nextCursor when the page is full and every later note is refused, and the next page is empty', async () => {
    const world = createWorld({
      notes: { 'A.md': 'a', 'B.md': 'b', 'Linked/x.md': 'x', 'Linked/y.md': 'y' },
      files: ['/vault/A.md', '/vault/B.md', '/outside/linked/x.md', '/outside/linked/y.md'],
      links: LINKED,
    });
    expect((await world.handle('notes.list', { limit: 2 })).outcome).toEqual(ok({ notes: [listed('A.md', 'a'), listed('B.md', 'b')], nextCursor: 'B.md' }));
    expect((await world.handle('notes.list', { limit: 2, cursor: 'B.md' })).outcome).toEqual(ok({ notes: [] }));
  });

  it('asks as many questions in a vault of 1,000 notes as in a vault of 10, with limit 2', async () => {
    const questionsFor = async (count: number): Promise<number> => {
      let asked = 0;
      const notes = Object.fromEntries(Array.from({ length: count }, (_, index) => [`Notes/n${String(index).padStart(4, '0')}.md`, 'n']));
      const world = createWorld({
        notes,
        deps: (deps) => ({
          ...deps,
          fs: {
            ...deps.fs,
            locate: (path) => {
              asked += 1;
              return deps.fs.locate(path);
            },
          },
        }),
      });
      expect(codeOf(await world.handle('notes.list', { limit: 2 }))).toBeNull();
      return asked;
    };
    const small = await questionsFor(10);
    expect(small).toBeGreaterThan(0);
    expect(await questionsFor(1000)).toBe(small);
  });
});

describe('notes.search', () => {
  const notes = { 'Notes/alpha.md': 'nothing here\n', 'Notes/b.md': 'first\nhas alpha inside\n', 'Notes/c.md': 'none\n' };

  it('finds notes by content and by path', async () => {
    const world = createWorld({ notes });
    expect((await world.handle('notes.search', { query: 'ALPHA' })).outcome).toEqual(
      ok({
        matches: [
          { path: 'Notes/alpha.md', lines: [] },
          { path: 'Notes/b.md', lines: [{ line: 2, text: 'has alpha inside' }] },
        ],
        truncated: false,
      }),
    );
  });

  it('honours limit and sets truncated when more remain', async () => {
    const world = createWorld({ notes });
    expect((await world.handle('notes.search', { query: 'alpha', limit: 1 })).outcome).toEqual(
      ok({ matches: [{ path: 'Notes/alpha.md', lines: [] }], truncated: true }),
    );
  });

  it('is not truncated when the last note gives the last match', async () => {
    const world = createWorld({ notes: { 'a.md': 'alpha', 'b.md': 'alpha' } });
    expect((await world.handle('notes.search', { query: 'alpha', limit: 2 })).outcome).toEqual(
      ok({
        matches: [
          { path: 'a.md', lines: [{ line: 1, text: 'alpha' }] },
          { path: 'b.md', lines: [{ line: 1, text: 'alpha' }] },
        ],
        truncated: false,
      }),
    );
  });

  it('stops once 2,000 ms have passed, with truncated true', async () => {
    const many = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`n${index}.md`, 'alpha']));
    const world = createWorld({ notes: many, readMs: 600 });
    expect((await world.handle('notes.search', { query: 'alpha' })).outcome).toEqual(
      ok({ matches: [0, 1, 2, 3].map((index) => ({ path: `n${index}.md`, lines: [{ line: 1, text: 'alpha' }] })), truncated: true }),
    );
    expect(world.vault.calls().filter((name) => name === 'read')).toHaveLength(4);
  });

  it('stops after LIMITS.searchMaxNotes notes, with truncated true', async () => {
    const many = Object.fromEntries(Array.from({ length: LIMITS.searchMaxNotes + 1 }, (_, index) => [`n${String(index).padStart(5, '0')}.md`, 'x']));
    const world = createWorld({ notes: many });
    expect((await world.handle('notes.search', { query: 'alpha' })).outcome).toEqual(ok({ matches: [], truncated: true }));
    expect(world.vault.calls().filter((name) => name === 'read')).toHaveLength(LIMITS.searchMaxNotes);
  });

  it('skips a note over LIMITS.maxNoteBytes without reading it', async () => {
    const world = createWorld({ notes: { 'Notes/big.md': `alpha${noteOfBytes(LIMITS.maxNoteBytes)}`, 'Notes/small.md': 'alpha' } });
    expect((await world.handle('notes.search', { query: 'alpha' })).outcome).toEqual(
      ok({ matches: [{ path: 'Notes/small.md', lines: [{ line: 1, text: 'alpha' }] }], truncated: false }),
    );
    expect(world.vault.calls().filter((name) => name === 'read')).toHaveLength(1);
  });

  it('skips notes the policy refuses', async () => {
    const world = createWorld({
      notes: { 'Linked/x.md': 'alpha', 'Notes/a.md': 'alpha' },
      files: ['/vault/Notes/a.md', '/outside/linked/x.md'],
      links: LINKED,
    });
    expect((await world.handle('notes.search', { query: 'alpha' })).outcome).toEqual(
      ok({ matches: [{ path: 'Notes/a.md', lines: [{ line: 1, text: 'alpha' }] }], truncated: false }),
    );
    expect(world.vault.calls().filter((name) => name === 'read')).toHaveLength(1);
  });

  it('searches only under a folder', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'alpha', 'Other/b.md': 'alpha' } });
    expect((await world.handle('notes.search', { query: 'alpha', folder: 'Notes' })).outcome).toEqual(
      ok({ matches: [{ path: 'Notes/a.md', lines: [{ line: 1, text: 'alpha' }] }], truncated: false }),
    );
  });

  it('is FORBIDDEN_PATH for the folder .obsidian', async () => {
    const world = createWorld({ notes: { '.obsidian/x.md': 'alpha' } });
    expect(codeOf(await world.handle('notes.search', { query: 'alpha', folder: '.obsidian' }))).toBe('FORBIDDEN_PATH');
    expect(world.vault.calls()).toEqual([]);
  });

  it('skips a note whose stored name holds a backslash, and succeeds', async () => {
    const world = createWorld({ notes: { 'Notes/we\\ird.md': 'alpha', 'Notes/a.md': 'alpha' } });
    expect((await world.handle('notes.search', { query: 'alpha' })).outcome).toEqual(
      ok({ matches: [{ path: 'Notes/a.md', lines: [{ line: 1, text: 'alpha' }] }], truncated: false }),
    );
  });

  it('finds nothing and reads nothing in a vault whose only note is over LIMITS.maxNoteBytes', async () => {
    const world = createWorld({ notes: { 'Notes/big.md': `alpha${noteOfBytes(LIMITS.maxNoteBytes)}` } });
    expect((await world.handle('notes.search', { query: 'alpha' })).outcome).toEqual(ok({ matches: [], truncated: false }));
    expect(world.vault.calls()).not.toContain('read');
  });
});

describe('notes.read', () => {
  it('gives the content, size, mtime and sha256', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect((await world.handle('notes.read', { path: 'Notes/a.md' })).outcome).toEqual(
      ok({ path: 'Notes/a.md', content: NOTE, truncated: false, size: utf8Length(NOTE), mtime: START, sha256: sha256Hex(NOTE) }),
    );
  });

  it('gives the section of a heading, with the size and sha256 of the whole note', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect((await world.handle('notes.read', { path: 'Notes/a.md', heading: 'B' })).outcome).toEqual(
      ok({ path: 'Notes/a.md', content: '# B\n\nbeta\n', truncated: false, size: utf8Length(NOTE), mtime: START, sha256: sha256Hex(NOTE) }),
    );
  });

  it('is NOT_FOUND for an unknown heading', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect(codeOf(await world.handle('notes.read', { path: 'Notes/a.md', heading: 'C' }))).toBe('NOT_FOUND');
  });

  it('is CONFLICT for a heading that occurs twice', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': '# A\n# A\n' } });
    expect(codeOf(await world.handle('notes.read', { path: 'Notes/a.md', heading: 'A' }))).toBe('CONFLICT');
  });

  it('cuts the content to maxBytes', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect((await world.handle('notes.read', { path: 'Notes/a.md', maxBytes: 3 })).outcome).toEqual(
      ok({ path: 'Notes/a.md', content: '# A', truncated: true, size: utf8Length(NOTE), mtime: START, sha256: sha256Hex(NOTE) }),
    );
  });

  it('is NOT_FOUND for a missing note', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect(codeOf(await world.handle('notes.read', { path: 'Notes/missing.md' }))).toBe('NOT_FOUND');
  });

  it('is NOT_FOUND for a folder whose name ends in .md', async () => {
    const world = createWorld({ notes: { 'Folder.md/a.md': NOTE } });
    expect(codeOf(await world.handle('notes.read', { path: 'Folder.md' }))).toBe('NOT_FOUND');
    expect(world.vault.calls()).not.toContain('read');
  });

  it('is FORBIDDEN_PATH for .obsidian/app.json, and the vault is never read', async () => {
    const world = createWorld({ notes: { '.obsidian/app.json': '{}' } });
    expect(codeOf(await world.handle('notes.read', { path: '.obsidian/app.json' }))).toBe('FORBIDDEN_PATH');
    expect(world.vault.calls()).not.toContain('read');
  });

  it('cuts a note of LIMITS.maxNoteBytes + 10 bytes to LIMITS.maxNoteBytes when there is no maxBytes', async () => {
    const whole = noteOfBytes(LIMITS.maxNoteBytes + 10);
    const world = createWorld({ notes: { 'Notes/big.md': whole } });
    expect((await world.handle('notes.read', { path: 'Notes/big.md' })).outcome).toEqual(
      ok({
        path: 'Notes/big.md',
        content: noteOfBytes(LIMITS.maxNoteBytes),
        truncated: true,
        size: LIMITS.maxNoteBytes + 10,
        mtime: START,
        sha256: sha256Hex(whole),
      }),
    );
  });
});

describe('notes.open', () => {
  it('passes an existing note to the vault with its heading', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect((await world.handle('notes.open', { path: 'Notes/a.md', heading: 'B' })).outcome).toEqual(ok({ path: 'Notes/a.md', opened: true }));
    expect(world.vault.opened()).toEqual(['Notes/a.md#B']);
  });

  it('passes null when there is no heading', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect((await world.handle('notes.open', { path: 'Notes/a.md' })).outcome).toEqual(ok({ path: 'Notes/a.md', opened: true }));
    expect(world.vault.opened()).toEqual(['Notes/a.md']);
  });

  it('is NOT_FOUND for a missing note, only looks, and changes nothing', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect(codeOf(await world.handle('notes.open', { path: 'Notes/missing.md', heading: 'B' }))).toBe('NOT_FOUND');
    expect(onlyLooked(world.vault.calls())).toBe(true);
    expect(world.vault.calls()).not.toContain('open');
    expect(world.vault.opened()).toEqual([]);
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
  });
});

describe('notes.create', () => {
  it('creates the note, journals it and gives the hash of the content', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const handled = await world.handle('notes.create', { path: 'Notes/new.md', content: 'fresh\n' });
    expect(handled.outcome).toEqual(writeResult('Notes/new.md', handled, 'fresh\n'));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE, 'Notes/new.md': 'fresh\n' });
    expect(world.dispatcher.changes(10)).toEqual([
      { id: changeIdOf(handled), time: START_ISO, client: CLIENT, method: 'notes.create', path: 'Notes/new.md', undoable: true, undone: false },
    ]);
  });

  it('is ALREADY_EXISTS for an existing note', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect(codeOf(await world.handle('notes.create', { path: 'Notes/a.md', content: 'x' }))).toBe('ALREADY_EXISTS');
    expect(world.vault.calls()).not.toContain('create');
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
  });

  it('is ALREADY_EXISTS for an existing folder', async () => {
    const world = createWorld({ notes: { 'Folder.md/a.md': NOTE } });
    expect(codeOf(await world.handle('notes.create', { path: 'Folder.md', content: 'x' }))).toBe('ALREADY_EXISTS');
    expect(world.vault.calls()).not.toContain('create');
  });

  it('is FORBIDDEN_PATH for AGENTS.md', async () => {
    const world = createWorld();
    expect(codeOf(await world.handle('notes.create', { path: 'AGENTS.md', content: 'x' }))).toBe('FORBIDDEN_PATH');
    expect(world.vault.calls()).toEqual([]);
  });

  it('is ALREADY_EXISTS when the real path holds a file the vault does not know', async () => {
    const world = createWorld({ notes: {}, files: ['/vault/Notes/ghost.md'] });
    expect(codeOf(await world.handle('notes.create', { path: 'Notes/ghost.md', content: 'x' }))).toBe('ALREADY_EXISTS');
    expect(world.vault.calls()).not.toContain('create');
    expect(world.vault.contents()).toEqual({});
  });
});

describe('notes.append, notes.insertAfterHeading and notes.replace', () => {
  const changes = [
    { method: 'notes.append', params: { path: 'Notes/a.md', content: 'more' }, expected: '# A\n\nalpha\n\n# B\n\nbeta\nmore\n' },
    {
      method: 'notes.insertAfterHeading',
      params: { path: 'Notes/a.md', heading: 'A', content: 'more' },
      expected: '# A\n\nalpha\n\nmore\n\n# B\n\nbeta\n',
    },
    {
      method: 'notes.insertAfterHeading',
      params: { path: 'Notes/a.md', heading: 'B', content: 'more', position: 'start' },
      expected: '# A\n\nalpha\n\n# B\n\nmore\n\nbeta\n',
    },
    { method: 'notes.replace', params: { path: 'Notes/a.md', oldText: 'alpha', newText: 'omega' }, expected: '# A\n\nomega\n\n# B\n\nbeta\n' },
    {
      method: 'notes.replace',
      params: { path: 'Notes/a.md', oldText: 'alpha', newText: 'omega', expectedSha256: sha256Hex(NOTE).toUpperCase() },
      expected: '# A\n\nomega\n\n# B\n\nbeta\n',
    },
  ];

  it.each(changes)('$method changes the note, journals the earlier content and gives the new hash', async ({ method, params, expected }) => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const handled = await world.handle(method, params);
    expect(handled.outcome).toEqual(writeResult('Notes/a.md', handled, expected));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': expected });
    expect(world.dispatcher.changes(10)).toEqual([
      { id: changeIdOf(handled), time: START_ISO, client: CLIENT, method, path: 'Notes/a.md', undoable: true, undone: false },
    ]);
    expect(await world.dispatcher.undo(changeIdOf(handled))).toEqual(ok({ id: changeIdOf(handled), path: 'Notes/a.md', restored: 'content' }));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
  });

  const full = `# A\n${noteOfBytes(LIMITS.maxNoteBytes - '# A\n'.length)}`;

  it.each([
    { method: 'notes.append', params: { path: 'Notes/a.md', content: 'y' } },
    { method: 'notes.insertAfterHeading', params: { path: 'Notes/a.md', heading: 'A', content: 'y' } },
    { method: 'notes.replace', params: { path: 'Notes/a.md', oldText: '# A', newText: '# AB' } },
  ])('$method is TOO_LARGE when the result is over LIMITS.maxNoteBytes, and nothing is written', async ({ method, params }) => {
    const world = createWorld({ notes: { 'Notes/a.md': full } });
    const handled = await world.handle(method, params);
    expect(codeOf(handled)).toBe('TOO_LARGE');
    expect(handled.changeId).toBeNull();
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': full });
    expect(world.dispatcher.changes(10)).toEqual([]);
  });

  it('notes.replace is CONFLICT for a wrong expectedSha256, and nothing is written', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const handled = await world.handle('notes.replace', { path: 'Notes/a.md', oldText: 'alpha', newText: 'omega', expectedSha256: 'f'.repeat(64) });
    expect(codeOf(handled)).toBe('CONFLICT');
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
    expect(world.dispatcher.changes(10)).toEqual([]);
  });

  it.each([
    { method: 'notes.append', params: { path: 'Notes/missing.md', content: 'y' } },
    { method: 'notes.insertAfterHeading', params: { path: 'Notes/missing.md', heading: 'A', content: 'y' } },
    { method: 'notes.replace', params: { path: 'Notes/missing.md', oldText: 'a', newText: 'b' } },
  ])('$method is NOT_FOUND for a missing note', async ({ method, params }) => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect(codeOf(await world.handle(method, params))).toBe('NOT_FOUND');
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
  });

  it.each([
    { method: 'notes.append', params: { path: 'AGENTS.md', content: 'y' } },
    { method: 'notes.insertAfterHeading', params: { path: 'Notes/CLAUDE.md', heading: 'A', content: 'y' } },
    { method: 'notes.replace', params: { path: '.obsidian/a.md', oldText: 'a', newText: 'b' } },
  ])('$method is FORBIDDEN_PATH for a path the policy refuses, and the vault is not touched', async ({ method, params }) => {
    const world = createWorld({ notes: { 'AGENTS.md': NOTE, 'Notes/CLAUDE.md': NOTE, '.obsidian/a.md': NOTE } });
    expect(codeOf(await world.handle(method, params))).toBe('FORBIDDEN_PATH');
    expect(world.vault.calls()).toEqual([]);
  });

  it('refuses a change to a note that a protected link leads to', async () => {
    const world = createWorld({ notes: { 'Notes/guide.md': NOTE }, files: ['/vault/Notes/guide.md'], links: { '/vault/AGENTS.md': '/vault/Notes/guide.md' } });
    expect(codeOf(await world.handle('notes.append', { path: 'Notes/guide.md', content: 'y' }))).toBe('FORBIDDEN_PATH');
    expect(world.vault.contents()).toEqual({ 'Notes/guide.md': NOTE });
  });
});

describe('notes.setProperty', () => {
  it('calls the vault and journals the earlier content', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const handled = await world.handle('notes.setProperty', { path: 'Notes/a.md', key: 'tags', value: ['x', 'y'] });
    const after = `tags=["x","y"]\n${NOTE}`;
    expect(handled.outcome).toEqual(writeResult('Notes/a.md', handled, after));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': after });
    expect(world.vault.calls()).toContain('setProperty');
    expect(await world.dispatcher.undo(changeIdOf(handled))).toEqual(ok({ id: changeIdOf(handled), path: 'Notes/a.md', restored: 'content' }));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
  });

  it('is NOT_FOUND for a missing note', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect(codeOf(await world.handle('notes.setProperty', { path: 'Notes/missing.md', key: 'tag', value: 'x' }))).toBe('NOT_FOUND');
    expect(world.vault.calls()).not.toContain('setProperty');
  });

  it('accepts a note of exactly LIMITS.maxNoteBytes - LIMITS.maxAdditionBytes bytes', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': noteOfBytes(LIMITS.maxNoteBytes - LIMITS.maxAdditionBytes) } });
    expect(codeOf(await world.handle('notes.setProperty', { path: 'Notes/a.md', key: 'tag', value: 'x' }))).toBeNull();
  });

  it('is TOO_LARGE for a note one byte larger, and the vault is not asked to set it', async () => {
    const before = noteOfBytes(LIMITS.maxNoteBytes - LIMITS.maxAdditionBytes + 1);
    const world = createWorld({ notes: { 'Notes/a.md': before } });
    expect(codeOf(await world.handle('notes.setProperty', { path: 'Notes/a.md', key: 'tag', value: 'x' }))).toBe('TOO_LARGE');
    expect(world.vault.calls()).not.toContain('setProperty');
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': before });
  });
});

describe('changes.list', () => {
  it('gives summaries newest first, with the name of each client', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE, 'Notes/b.md': NOTE } });
    const first = await world.handle('notes.append', { path: 'Notes/a.md', content: 'x' }, 'agent-one');
    const second = await world.handle('notes.append', { path: 'Notes/b.md', content: 'y' }, 'agent-two');
    const summary = (handled: Handled, client: string, path: string) => ({
      id: changeIdOf(handled),
      time: START_ISO,
      client,
      method: 'notes.append',
      path,
      undoable: true,
      undone: false,
    });
    expect((await world.handle('changes.list', {})).outcome).toEqual(
      ok({ changes: [summary(second, 'agent-two', 'Notes/b.md'), summary(first, 'agent-one', 'Notes/a.md')] }),
    );
    expect((await world.handle('changes.list', { limit: 1 })).outcome).toEqual(ok({ changes: [summary(second, 'agent-two', 'Notes/b.md')] }));
  });
});

describe('changes.undo', () => {
  const appended = async (world: World, path = 'Notes/a.md', content = 'more'): Promise<string> =>
    changeIdOf(await world.handle('notes.append', { path, content }));

  it('restores the earlier content of an append and marks it undone', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const id = await appended(world);
    expect((await world.handle('changes.undo', { id })).outcome).toEqual(ok({ id, path: 'Notes/a.md', restored: 'content' }));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
    expect(world.dispatcher.changes(10).map((change) => [change.id, change.undone, change.undoable])).toEqual([[id, true, false]]);
  });

  it('is CONFLICT when undone again', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const id = await appended(world);
    expect(codeOf(await world.handle('changes.undo', { id }))).toBeNull();
    expect(codeOf(await world.handle('changes.undo', { id }))).toBe('CONFLICT');
  });

  it('is CONFLICT for an undone change even when the note holds its result again', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const id = await appended(world);
    expect(codeOf(await world.handle('changes.undo', { id }))).toBeNull();
    await appended(world);
    const now = world.vault.contents();
    expect(codeOf(await world.handle('changes.undo', { id }))).toBe('CONFLICT');
    expect(world.vault.contents()).toEqual(now);
  });

  it('is CONFLICT after the note changed again, and nothing is written', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const id = await appended(world);
    await appended(world, 'Notes/a.md', 'again');
    const now = world.vault.contents();
    expect(codeOf(await world.handle('changes.undo', { id }))).toBe('CONFLICT');
    expect(world.vault.contents()).toEqual(now);
  });

  it('trashes a created note and gives restored trashed', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const id = changeIdOf(await world.handle('notes.create', { path: 'Notes/new.md', content: 'fresh' }));
    expect((await world.handle('changes.undo', { id })).outcome).toEqual(ok({ id, path: 'Notes/new.md', restored: 'trashed' }));
    expect(world.vault.trashed()).toEqual(['Notes/new.md']);
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
  });

  it('is NOT_FOUND for an unknown id', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    await appended(world);
    expect(codeOf(await world.handle('changes.undo', { id: 'abcdefabcdef' }))).toBe('NOT_FOUND');
  });

  it('is CONFLICT for a change whose earlier content was dropped', async () => {
    const base = noteOfBytes(LIMITS.maxNoteBytes - 10);
    const count = Math.floor(LIMITS.journalMaxBytes / utf8Length(base)) + 1;
    const paths = Array.from({ length: count }, (_, index) => `Notes/n${index}.md`);
    const world = createWorld({ notes: Object.fromEntries(paths.map((path) => [path, base])) });
    const ids: string[] = [];
    for (const path of paths) ids.push(await appended(world, path, 'y'));
    expect(world.dispatcher.changes(count).at(-1)?.undoable).toBe(false);
    const now = world.vault.contents();
    expect(codeOf(await world.handle('changes.undo', { id: ids[0] }))).toBe('CONFLICT');
    expect(world.vault.contents()).toEqual(now);
  });

  it('is FORBIDDEN_PATH when the path is now refused for write', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const id = await appended(world);
    const now = world.vault.contents();
    world.state.policy = { ...DEFAULT_POLICY, protectedPaths: ['Notes/a.md'] };
    expect(codeOf(await world.handle('changes.undo', { id }))).toBe('FORBIDDEN_PATH');
    expect(world.vault.contents()).toEqual(now);
    expect(world.dispatcher.changes(10).map((change) => change.undone)).toEqual([false]);
  });

  it('is CONFLICT for a create whose note changed since, trashes nothing and leaves the entry not undone', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const id = changeIdOf(await world.handle('notes.create', { path: 'Notes/new.md', content: 'fresh' }));
    await appended(world, 'Notes/new.md', 'edited');
    expect(codeOf(await world.handle('changes.undo', { id }))).toBe('CONFLICT');
    expect(world.vault.trashed()).toEqual([]);
    expect(world.dispatcher.changes(10).find((change) => change.id === id)?.undone).toBe(false);
  });

  it.each([
    { name: 'an append', notes: { 'Notes/a.md': NOTE, 'Notes/b.md': 'b' }, make: (world: World) => appended(world) },
    {
      name: 'a create',
      notes: { 'Notes/b.md': 'b' },
      make: async (world: World) => changeIdOf(await world.handle('notes.create', { path: 'Notes/a.md', content: NOTE })),
    },
  ])('is NOT_FOUND for $name whose note was removed, writes nothing and leaves the entry not undone', async ({ notes, make }) => {
    const world = createWorld({ notes });
    const id = await make(world);
    await world.vault.trash('Notes/a.md');
    const now = world.vault.contents();
    const trashed = world.vault.trashed();
    expect(codeOf(await world.handle('changes.undo', { id }))).toBe('NOT_FOUND');
    expect(world.vault.contents()).toEqual(now);
    expect(world.vault.trashed()).toEqual(trashed);
    expect(world.dispatcher.changes(10).find((change) => change.id === id)?.undone).toBe(false);
  });

  it('adds modify and no read to the calls when it undoes an append', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const id = await appended(world);
    const before = world.vault.calls().length;
    expect(codeOf(await world.handle('changes.undo', { id }))).toBeNull();
    const added = world.vault.calls().slice(before);
    expect(added).toContain('modify');
    expect(added).not.toContain('read');
  });
});

describe('undo and undoLatest', () => {
  const twoChanges = async (world: World): Promise<readonly [string, string]> => [
    changeIdOf(await world.handle('notes.append', { path: 'Notes/a.md', content: 'one' })),
    changeIdOf(await world.handle('notes.append', { path: 'Notes/b.md', content: 'two' })),
  ];

  it('undoLatest undoes the newest undoable change', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n', 'Notes/b.md': 'b\n' } });
    const [, second] = await twoChanges(world);
    expect(await world.dispatcher.undoLatest()).toEqual(ok({ id: second, path: 'Notes/b.md', restored: 'content' }));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\none\n', 'Notes/b.md': 'b\n' });
  });

  it('undo undoes the change with the given id', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n', 'Notes/b.md': 'b\n' } });
    const [first] = await twoChanges(world);
    expect(await world.dispatcher.undo(first)).toEqual(ok({ id: first, path: 'Notes/a.md', restored: 'content' }));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\n', 'Notes/b.md': 'b\ntwo\n' });
  });

  it('both work at level read', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n', 'Notes/b.md': 'b\n' } });
    const [first] = await twoChanges(world);
    world.state.level = 'read';
    expect(await world.dispatcher.undo(first)).toEqual(ok({ id: first, path: 'Notes/a.md', restored: 'content' }));
    expect(codeOfResult(await world.dispatcher.undoLatest())).toBeNull();
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\n', 'Notes/b.md': 'b\n' });
  });

  it('both work at level off', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n', 'Notes/b.md': 'b\n' } });
    const [first] = await twoChanges(world);
    world.state.level = 'off';
    expect(codeOfResult(await world.dispatcher.undo(first))).toBeNull();
    expect(codeOfResult(await world.dispatcher.undoLatest())).toBeNull();
  });

  it('both are FORBIDDEN_PATH when the path is now protected', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n', 'Notes/b.md': 'b\n' } });
    const [first] = await twoChanges(world);
    const now = world.vault.contents();
    world.state.policy = { ...DEFAULT_POLICY, protectedPaths: ['Notes'] };
    expect(codeOfResult(await world.dispatcher.undo(first))).toBe('FORBIDDEN_PATH');
    expect(codeOfResult(await world.dispatcher.undoLatest())).toBe('FORBIDDEN_PATH');
    expect(world.vault.contents()).toEqual(now);
  });

  it('two undoLatest calls started together undo the two newest changes, and both succeed', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n', 'Notes/b.md': 'b\n' } });
    const [first, second] = await twoChanges(world);
    const latest = world.dispatcher.undoLatest();
    const next = world.dispatcher.undoLatest();
    expect(await latest).toEqual(ok({ id: second, path: 'Notes/b.md', restored: 'content' }));
    expect(await next).toEqual(ok({ id: first, path: 'Notes/a.md', restored: 'content' }));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\n', 'Notes/b.md': 'b\n' });
  });

  it('undoLatest is NOT_FOUND when nothing can be undone', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n' } });
    expect(codeOfResult(await world.dispatcher.undoLatest())).toBe('NOT_FOUND');
  });

  it('undo is NOT_FOUND for an unknown id', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n' } });
    expect(codeOfResult(await world.dispatcher.undo('abcdefabcdef'))).toBe('NOT_FOUND');
  });

  it('clear empties the journal', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n', 'Notes/b.md': 'b\n' } });
    await twoChanges(world);
    world.dispatcher.clear();
    expect(world.dispatcher.changes(10)).toEqual([]);
  });
});

describe('events', () => {
  it('raises a request then a result for a successful notes.read with a heading', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    await world.handle('notes.read', { path: 'Notes/a.md', heading: 'B' });
    expect(world.events).toEqual([
      { kind: 'request', time: START_ISO, origin: 'agent', client: CLIENT, method: 'notes.read', path: 'Notes/a.md', heading: 'B' },
      { kind: 'result', time: START_ISO, origin: 'agent', client: CLIENT, method: 'notes.read', path: 'Notes/a.md', ok: true, code: null, changeId: null },
    ]);
  });

  it.each([
    { name: 'its level', level: 'read', method: 'notes.append', params: { path: 'Notes/a.md', content: 'x' }, code: 'LEVEL_TOO_LOW' },
    { name: 'its shape', level: 'edit', method: 'notes.read', params: { path: 'Notes/a.md', extra: 1 }, code: 'BAD_REQUEST' },
    { name: 'its path', level: 'edit', method: 'notes.read', params: { path: '.obsidian/app.json' }, code: 'FORBIDDEN_PATH' },
  ] as const)('raises only a result with the code for a request refused for $name', async ({ level, method, params, code }) => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE }, level });
    await world.handle(method, params);
    expect(world.events).toEqual([{ kind: 'result', time: START_ISO, origin: 'agent', client: CLIENT, method, path: null, ok: false, code, changeId: null }]);
  });

  it.each(['notes.delete', 'hello'])('raises a result whose method is unknown for %s', async (method) => {
    const world = createWorld();
    await world.handle(method, {});
    expect(world.events).toEqual([
      { kind: 'result', time: START_ISO, origin: 'agent', client: CLIENT, method: 'unknown', path: null, ok: false, code: 'BAD_REQUEST', changeId: null },
    ]);
  });

  it('carries the changeId of a successful change in its result', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const handled = await world.handle('notes.append', { path: 'Notes/a.md', content: 'x' });
    expect(world.events).toEqual([
      { kind: 'request', time: START_ISO, origin: 'agent', client: CLIENT, method: 'notes.append', path: 'Notes/a.md', heading: null },
      {
        kind: 'result',
        time: START_ISO,
        origin: 'agent',
        client: CLIENT,
        method: 'notes.append',
        path: 'Notes/a.md',
        ok: true,
        code: null,
        changeId: changeIdOf(handled),
      },
    ]);
  });

  it('raises a request and a failed result for a change refused after its checks', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    await world.handle('notes.insertAfterHeading', { path: 'Notes/a.md', heading: 'Z', content: 'x' });
    expect(world.events).toEqual([
      { kind: 'request', time: START_ISO, origin: 'agent', client: CLIENT, method: 'notes.insertAfterHeading', path: 'Notes/a.md', heading: 'Z' },
      {
        kind: 'result',
        time: START_ISO,
        origin: 'agent',
        client: CLIENT,
        method: 'notes.insertAfterHeading',
        path: 'Notes/a.md',
        ok: false,
        code: 'NOT_FOUND',
        changeId: null,
      },
    ]);
  });

  it('raises a result with origin person and client you for undo and undoLatest', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE, 'Notes/b.md': NOTE } });
    const first = changeIdOf(await world.handle('notes.append', { path: 'Notes/a.md', content: 'x' }));
    await world.handle('notes.append', { path: 'Notes/b.md', content: 'y' });
    const from = world.events.length;
    await world.dispatcher.undo(first);
    await world.dispatcher.undoLatest();
    const personResult = (path: string) => ({
      kind: 'result',
      time: START_ISO,
      origin: 'person',
      client: PERSON,
      method: 'changes.undo',
      path,
      ok: true,
      code: null,
      changeId: null,
    });
    expect(world.events.slice(from)).toEqual([personResult('Notes/a.md'), personResult('Notes/b.md')]);
    expect(PERSON).toBe('you');
  });

  it('raises a refused result with origin person for an undo the policy refuses', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const id = changeIdOf(await world.handle('notes.append', { path: 'Notes/a.md', content: 'x' }));
    world.state.policy = { ...DEFAULT_POLICY, protectedPaths: ['Notes/a.md'] };
    const from = world.events.length;
    await world.dispatcher.undo(id);
    expect(world.events.slice(from)).toEqual([
      { kind: 'result', time: START_ISO, origin: 'person', client: PERSON, method: 'changes.undo', path: null, ok: false, code: 'FORBIDDEN_PATH', changeId: null },
    ]);
  });

  it('gives the origin agent to every event of handle, even for the client name you', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    await world.handle('notes.read', { path: 'Notes/a.md' }, PERSON);
    await world.handle('notes.read', { path: '.obsidian/a.md' }, PERSON);
    expect(world.events.map((event) => [event.origin, event.client])).toEqual([
      ['agent', PERSON],
      ['agent', PERSON],
      ['agent', PERSON],
    ]);
  });

  it('gives every event exactly the keys of its type and no note content or search text', async () => {
    const secret = 'quokka secret body';
    const world = createWorld({ notes: { 'Notes/a.md': `# A\n\n${secret}\n` } });
    await world.handle('notes.read', { path: 'Notes/a.md', heading: 'A' });
    await world.handle('notes.search', { query: 'quokka' });
    await world.handle('notes.append', { path: 'Notes/a.md', content: 'narwhal tusk' });
    await world.handle('notes.replace', { path: 'Notes/a.md', oldText: 'narwhal', newText: 'walrus' });
    await world.handle('notes.create', { path: 'Notes/new.md', content: 'narwhal' });
    await world.handle('notes.setProperty', { path: 'Notes/new.md', key: 'mood', value: 'narwhal' });
    await world.handle('notes.replace', { path: 'Notes/a.md', oldText: 'missing narwhal', newText: 'walrus' });
    const requestKeys = ['client', 'heading', 'kind', 'method', 'origin', 'path', 'time'];
    const resultKeys = ['changeId', 'client', 'code', 'kind', 'method', 'ok', 'origin', 'path', 'time'];
    expect(world.events.length).toBeGreaterThan(0);
    for (const event of world.events) expect(Object.keys(event).sort()).toEqual(event.kind === 'request' ? requestKeys : resultKeys);
    const text = JSON.stringify(world.events);
    for (const word of ['quokka', 'narwhal', 'walrus', 'secret', 'mood']) expect(text).not.toContain(word);
  });

  it('keeps the outcome and later events when a listener throws', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    world.hooks.listener = () => {
      throw new Error('listener failed');
    };
    const handled = await world.handle('notes.read', { path: 'Notes/a.md', heading: 'B' });
    expect(codeOf(handled)).toBeNull();
    expect(world.events.map((event) => event.kind)).toEqual(['request', 'result']);
    expect(codeOf(await world.handle('notes.append', { path: 'Notes/a.md', content: 'x' }))).toBeNull();
    expect(world.events.map((event) => event.kind)).toEqual(['request', 'result', 'request', 'result']);
  });

  it('takes the time of every event from the clock', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    world.clock.advance(1500);
    await world.handle('notes.read', { path: 'Notes/a.md' });
    expect(world.events.map((event) => event.time)).toEqual([new Date(START + 1500).toISOString(), new Date(START + 1500).toISOString()]);
  });
});

describe('the queue of changes', () => {
  it('lands two appends started together in call order, with earlier contents that chain', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n' } });
    const first = world.handle('notes.append', { path: 'Notes/a.md', content: 'one' });
    const second = world.handle('notes.append', { path: 'Notes/a.md', content: 'two' });
    const [one, two] = [await first, await second];
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\none\ntwo\n' });
    expect(world.dispatcher.changes(10).map((change) => change.id)).toEqual([changeIdOf(two), changeIdOf(one)]);
    expect(await world.dispatcher.undo(changeIdOf(two))).toEqual(ok({ id: changeIdOf(two), path: 'Notes/a.md', restored: 'content' }));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\none\n' });
    expect(await world.dispatcher.undo(changeIdOf(one))).toEqual(ok({ id: changeIdOf(one), path: 'Notes/a.md', restored: 'content' }));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\n' });
  });

  it('reads the level inside the turn of each change', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n' } });
    world.hooks.listener = (event) => {
      if (event.kind === 'result') world.state.level = 'read';
    };
    const first = world.handle('notes.append', { path: 'Notes/a.md', content: 'one' });
    const second = world.handle('notes.append', { path: 'Notes/a.md', content: 'two' });
    expect(codeOf(await first)).toBeNull();
    expect(codeOf(await second)).toBe('LEVEL_TOO_LOW');
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\none\n' });
  });

  it('reads the path policy inside the turn of each change', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n' } });
    world.hooks.listener = (event) => {
      if (event.kind === 'result') world.state.policy = { ...DEFAULT_POLICY, protectedPaths: ['Notes/a.md'] };
    };
    const first = world.handle('notes.append', { path: 'Notes/a.md', content: 'one' });
    const second = world.handle('notes.append', { path: 'Notes/a.md', content: 'two' });
    expect(codeOf(await first)).toBeNull();
    expect(codeOf(await second)).toBe('FORBIDDEN_PATH');
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\none\n' });
  });

  it.each([
    { name: 'throws', fail: (): Promise<never> => portFailure() },
    { name: 'returns a rejected promise', fail: (): Promise<never> => Promise.reject(new Error('rejected')) },
  ])('carries on after a modify that $name', async ({ fail }) => {
    let modifies = 0;
    const world = createWorld({
      notes: { 'Notes/a.md': 'a\n' },
      deps: (deps) => ({
        ...deps,
        vault: {
          ...deps.vault,
          modify: (path, change) => {
            modifies += 1;
            return modifies === 1 ? fail() : deps.vault.modify(path, change);
          },
        },
      }),
    });
    const first = world.handle('notes.append', { path: 'Notes/a.md', content: 'one' });
    const second = world.handle('notes.append', { path: 'Notes/a.md', content: 'two' });
    expect((await first).outcome).toEqual(err(INTERNAL));
    expect(codeOf(await second)).toBeNull();
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\ntwo\n' });
  });

  it('runs an undo of the person in the same queue as the changes', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': 'a\n' } });
    const id = changeIdOf(await world.handle('notes.append', { path: 'Notes/a.md', content: 'one' }));
    const change = world.handle('notes.append', { path: 'Notes/a.md', content: 'two' });
    const undone = world.dispatcher.undo(id);
    expect(codeOf(await change)).toBeNull();
    expect(codeOfResult(await undone)).toBe('CONFLICT');
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': 'a\none\ntwo\n' });
  });
});

describe('a port or a dependency that throws', () => {
  it.each([
    { name: 'listNotes', change: { listNotes: portFailure }, method: 'vault.info', params: {} },
    { name: 'listNotes', change: { listNotes: portFailure }, method: 'notes.list', params: {} },
    { name: 'read', change: { read: portFailure }, method: 'notes.search', params: { query: 'alpha' } },
    { name: 'stat', change: { stat: portFailure }, method: 'notes.read', params: { path: 'Notes/a.md' } },
    { name: 'read', change: { read: portFailure }, method: 'notes.read', params: { path: 'Notes/a.md' } },
    { name: 'stat', change: { stat: portFailure }, method: 'notes.open', params: { path: 'Notes/a.md' } },
    { name: 'open', change: { open: portFailure }, method: 'notes.open', params: { path: 'Notes/a.md' } },
    { name: 'exists', change: { exists: portFailure }, method: 'notes.create', params: { path: 'Notes/new.md', content: 'x' } },
    { name: 'create', change: { create: portFailure }, method: 'notes.create', params: { path: 'Notes/new.md', content: 'x' } },
    { name: 'stat', change: { stat: portFailure }, method: 'notes.append', params: { path: 'Notes/a.md', content: 'x' } },
    { name: 'modify', change: { modify: portFailure }, method: 'notes.append', params: { path: 'Notes/a.md', content: 'x' } },
    { name: 'modify', change: { modify: portFailure }, method: 'notes.replace', params: { path: 'Notes/a.md', oldText: 'alpha', newText: 'omega' } },
    { name: 'setProperty', change: { setProperty: portFailure }, method: 'notes.setProperty', params: { path: 'Notes/a.md', key: 'tag', value: 'x' } },
  ])('gives INTERNAL with the fixed message when the vault $name throws for $method', async ({ change, method, params }) => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE }, deps: withVault(change) });
    const handled = await world.handle(method, params);
    expect(handled.outcome).toEqual(err(INTERNAL));
    expect(handled.changeId).toBeNull();
    expect(world.dispatcher.changes(10)).toEqual([]);
  });

  it('gives INTERNAL when the vault trash throws for changes.undo, and leaves the entry not undone', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE }, deps: withVault({ trash: portFailure }) });
    const id = changeIdOf(await world.handle('notes.create', { path: 'Notes/new.md', content: 'x' }));
    expect((await world.handle('changes.undo', { id })).outcome).toEqual(err(INTERNAL));
    expect(world.dispatcher.changes(10).map((change) => change.undone)).toEqual([false]);
  });

  it('gives INTERNAL when locate throws', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE }, deps: (deps) => ({ ...deps, fs: { ...deps.fs, locate: portFailure } }) });
    expect((await world.handle('notes.read', { path: 'Notes/a.md' })).outcome).toEqual(err(INTERNAL));
  });

  it('gives INTERNAL when listedPaths throws for an append to an existing note, and writes nothing', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE }, deps: (deps) => ({ ...deps, fs: { ...deps.fs, listedPaths: portFailure } }) });
    expect((await world.handle('notes.append', { path: 'Notes/a.md', content: 'x' })).outcome).toEqual(err(INTERNAL));
    expect(world.vault.contents()).toEqual({ 'Notes/a.md': NOTE });
  });

  it('gives INTERNAL when locate throws for the check that something is at a new path', async () => {
    const asked = new Set<string>();
    const world = createWorld({
      notes: { 'Notes/a.md': NOTE },
      deps: (deps) => ({
        ...deps,
        fs: {
          ...deps.fs,
          locate: (path) => {
            if (asked.has(path)) return portFailure();
            asked.add(path);
            return deps.fs.locate(path);
          },
        },
      }),
    });
    expect((await world.handle('notes.create', { path: 'Notes/new.md', content: 'x' })).outcome).toEqual(err(INTERNAL));
    expect(world.vault.calls()).not.toContain('create');
  });

  it('gives INTERNAL when the policy throws', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE }, deps: (deps) => ({ ...deps, policy: portFailure }) });
    expect((await world.handle('notes.read', { path: 'Notes/a.md' })).outcome).toEqual(err(INTERNAL));
  });

  it('gives INTERNAL when the level throws', async () => {
    const world = createWorld({ deps: (deps) => ({ ...deps, level: portFailure }) });
    expect((await world.handle('vault.info', {})).outcome).toEqual(err(INTERNAL));
  });

  it('gives INTERNAL to the person when the vault throws during an undo', async () => {
    let failingNow = false;
    const world = createWorld({
      notes: { 'Notes/a.md': NOTE },
      deps: (deps) => withVault({ modify: (path, change) => (failingNow ? portFailure() : deps.vault.modify(path, change)) })(deps),
    });
    const id = changeIdOf(await world.handle('notes.append', { path: 'Notes/a.md', content: 'x' }));
    failingNow = true;
    expect(await world.dispatcher.undo(id)).toEqual(err(INTERNAL));
    expect(await world.dispatcher.undoLatest()).toEqual(err(INTERNAL));
    expect(world.dispatcher.changes(10).map((change) => change.undone)).toEqual([false]);
  });
});

describe('Handled', () => {
  it('holds the normalised path of an accepted path', async () => {
    const world = createWorld({ notes: { 'Caf\u00e9.md': 'x' } });
    const handled = await world.handle('notes.read', { path: 'Cafe\u0301.md' });
    expect(handled.path).toBe('Caf\u00e9.md');
    expect(codeOf(handled)).toBeNull();
  });

  it.each(['Notes\\a.md', 'Notes//a.md', '/Notes/a.md', '.obsidian/a.md'])('holds null for the refused path %s', async (path) => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect((await world.handle('notes.read', { path })).path).toBeNull();
  });

  it('keeps the path when the work fails after the policy accepted it', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const handled = await world.handle('notes.read', { path: 'Notes/missing.md' });
    expect(codeOf(handled)).toBe('NOT_FOUND');
    expect(handled.path).toBe('Notes/missing.md');
  });

  it('holds the folder of a list, or null', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    expect((await world.handle('notes.list', { folder: 'Notes' })).path).toBe('Notes');
    expect((await world.handle('notes.list', {})).path).toBeNull();
  });

  it('holds a changeId only when a change was made', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const change = await world.handle('notes.append', { path: 'Notes/a.md', content: 'x' });
    expect(change.changeId).toMatch(/^[0-9a-f]{12}$/u);
    expect(change.outcome).toEqual(writeResult('Notes/a.md', change, `${NOTE}x\n`));
    expect((await world.handle('notes.append', { path: 'Notes/missing.md', content: 'x' })).changeId).toBeNull();
    expect((await world.handle('notes.read', { path: 'Notes/a.md' })).changeId).toBeNull();
    expect((await world.handle('changes.undo', { id: changeIdOf(change) })).changeId).toBeNull();
  });
});
