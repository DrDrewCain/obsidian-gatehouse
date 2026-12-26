import { App } from 'obsidian';
import { describe, expect, it } from 'vitest';
import { createAdoptedLessons } from '../../src/core/adoption';
import { createDispatcher } from '../../src/core/dispatcher';
import type { RealLocation, RealPathPort, VaultPort } from '../../src/core/ports';
import { createObsidianVault } from '../../src/plugin/obsidianVault';
import type { BridgeError } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import { controlsOf } from '../fakes/obsidian';
import type { AppControls, Call } from '../fakes/obsidian';

const BASE = '/vault';
const NBSP = String.fromCodePoint(0xa0);
const COMBINING_ACUTE = String.fromCodePoint(0x301);
const E_ACUTE = String.fromCodePoint(0xe9);
const CAFE_COMPOSED = `Caf${E_ACUTE}`;
const CAFE_DECOMPOSED = `Cafe${COMBINING_ACUTE}`;

const SENTENCES = {
  fileScheme: 'A path that begins with file: is never handed to the app.',
  rewritten: 'A path that the app would rewrite is never handed to the app.',
  otherFile: 'The app found a file under another path than the one asked for.',
  otherPlace: 'The app would act on another place than the path names.',
  noNote: 'No note is at the path.',
  alreadyThere: 'Something is already at the path.',
  fileInTheWay: 'A file is where a folder would be made.',
  notRemoved: 'The app did not remove the note.',
  notOnDisk: 'The vault is not kept on a local disk.',
} as const;

type Sentence = keyof typeof SENTENCES;

const real = (path: string): RealLocation => ({ kind: 'real', path });
const UNRESOLVED: RealLocation = { kind: 'unresolved' };
const ABSENT: RealLocation = { kind: 'absent' };

type Port = RealPathPort & { readonly asked: () => readonly string[] };

const portAnswering = (answers: ReadonlyMap<string, RealLocation>): Port => {
  const asked: string[] = [];
  return {
    vaultRoot: BASE,
    locate: (absolutePath) => {
      asked.push(absolutePath);
      return answers.get(absolutePath) ?? real(absolutePath);
    },
    listedPaths: () => [],
    asked: () => [...asked],
  };
};

const sameEverywhere = (): Port => portAnswering(new Map<string, RealLocation>());

type SetUp = { readonly controls: AppControls; readonly vault: VaultPort };

const NOTE_A = 'alpha\n';
const NOTE_B = 'beta\n';

const setUp = (fs: RealPathPort = sameEverywhere()): SetUp => {
  const app = new App();
  const controls = controlsOf(app);
  controls.addNote('Notes/a.md', NOTE_A, 10);
  controls.addNote('Notes/b.md', NOTE_B, 20);
  return { controls, vault: createObsidianVault(app, fs) };
};

type Use = (vault: VaultPort, path: string) => Promise<unknown>;

const USES = {
  stat: async (vault, path) => vault.stat(path),
  exists: async (vault, path) => vault.exists(path),
  read: (vault, path) => vault.read(path),
  modify: (vault, path) => vault.modify(path, (current) => ok(`${current}more\n`)),
  setProperty: (vault, path) => vault.setProperty(path, 'status', 'done'),
  trash: (vault, path) => vault.trash(path),
  open: (vault, path) => vault.open(path, null),
  show: (vault, path) => vault.show(path),
  create: (vault, path) => vault.create(path, 'new\n'),
} as const satisfies Readonly<Record<string, Use>>;

type UseName = keyof typeof USES;

const EVERY_USE: readonly UseName[] = ['stat', 'exists', 'read', 'modify', 'setProperty', 'trash', 'open', 'show', 'create'];
const USES_OF_A_NOTE: readonly UseName[] = ['stat', 'read', 'modify', 'setProperty', 'trash', 'open', 'show'];

const READS_AND_WRITES = [
  'read',
  'cachedRead',
  'create',
  'createFolder',
  'modify',
  'append',
  'process',
  'delete',
  'trash',
  'rename',
  'processFrontMatter',
  'trashFile',
  'createNewNote',
  'openFile',
  'openLinkText',
  'save',
];

const readsAndWrites = (calls: readonly Call[]): readonly Call[] => calls.filter((call) => READS_AND_WRITES.includes(call.method));

const call = (method: string, path: string | null, detail: string | null = null): Call => ({ method, path, detail });

const expectThrows = async (use: UseName, vault: VaultPort, path: string, sentence: Sentence): Promise<void> => {
  await expect(USES[use](vault, path)).rejects.toThrow(new Error(SENTENCES[sentence]));
};

describe('createObsidianVault: a path that begins with file: is never handed to the app', () => {
  it.each(EVERY_USE)('%s of file:/outside/secret.md throws, and the stand-in recorded no lookup, no read and no write', async (use) => {
    const { controls, vault } = setUp();
    await expectThrows(use, vault, 'file:/outside/secret.md', 'fileScheme');
    expect(controls.calls()).toStrictEqual([]);
  });

  it.each(EVERY_USE)('%s of file:Notes/a.md throws, and the stand-in recorded no call', async (use) => {
    const { controls, vault } = setUp();
    await expectThrows(use, vault, 'file:Notes/a.md', 'fileScheme');
    expect(controls.calls()).toStrictEqual([]);
  });
});

describe('createObsidianVault: a path the app would rewrite is never handed to the app', () => {
  const REWRITTEN: readonly { readonly name: string; readonly path: string }[] = [
    { name: 'Notes//a.md', path: 'Notes//a.md' },
    { name: 'Notes/a, U+00A0, b.md', path: `Notes/a${NBSP}b.md` },
    { name: 'a name in decomposed form', path: `Notes/${CAFE_DECOMPOSED}.md` },
  ];

  const cases = REWRITTEN.flatMap(({ name, path }) => EVERY_USE.map((use) => ({ use, name, path })));

  it.each(cases)('$use of $name throws before any call to the vault', async ({ use, path }) => {
    const { controls, vault } = setUp();
    await expectThrows(use, vault, path, 'rewritten');
    expect(controls.calls()).toStrictEqual([]);
  });
});

describe('createObsidianVault: a file found must bear the path asked for', () => {
  it.each(EVERY_USE)('%s throws when the lookup returns a file whose path is not the one asked for, and reads and writes nothing', async (use) => {
    const { controls, vault } = setUp();
    controls.answerLookup('Notes/A.md', 'Notes/a.md');
    await expectThrows(use, vault, 'Notes/A.md', 'otherFile');
    expect(controls.calls()).toStrictEqual([call('getFullPath', 'Notes/A.md'), call('getAbstractFileByPath', 'Notes/A.md')]);
    expect(controls.content('Notes/a.md')).toBe(NOTE_A);
  });

  it('create throws when the lookup of a parent folder returns a folder of another path, and makes nothing', async () => {
    const { controls, vault } = setUp();
    controls.answerLookup('Notes/Sub', 'Notes');
    await expectThrows('create', vault, 'Notes/Sub/new.md', 'otherFile');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
    expect(controls.paths()).toStrictEqual(['Notes', 'Notes/a.md', 'Notes/b.md']);
  });
});

describe('createObsidianVault: the full path the app will use leads to the place the path names', () => {
  const elsewhere = (): Port =>
    portAnswering(
      new Map<string, RealLocation>([
        ['/vault/Other/a.md', real('/elsewhere/a.md')],
        ['/vault/Notes/a.md', real('/vault/Notes/a.md')],
      ]),
    );

  it.each(USES_OF_A_NOTE)(
    '%s throws, and nothing was read or written, when a stored name leads elsewhere: getFullPath gives Other/a.md and the two real paths differ',
    async (use) => {
      const { controls, vault } = setUp(elsewhere());
      controls.storeAs('Notes/a.md', '/vault/Other/a.md');
      await expectThrows(use, vault, 'Notes/a.md', 'otherPlace');
      expect(controls.calls()).toStrictEqual([call('getFullPath', 'Notes/a.md')]);
      expect(controls.content('Notes/a.md')).toBe(NOTE_A);
    },
  );

  it('exists throws the same way when a stored name leads elsewhere', async () => {
    const { controls, vault } = setUp(elsewhere());
    controls.storeAs('Notes/a.md', '/vault/Other/a.md');
    await expectThrows('exists', vault, 'Notes/a.md', 'otherPlace');
    expect(controls.calls()).toStrictEqual([call('getFullPath', 'Notes/a.md')]);
  });

  it('read throws when the stored name is the other Unicode form of a second file on a volume that keeps the forms apart', async () => {
    const fs = portAnswering(new Map<string, RealLocation>([[`/vault/Notes/${CAFE_DECOMPOSED}.md`, real(`/vault/Notes/${CAFE_DECOMPOSED}.md`)]]));
    const { controls, vault } = setUp(fs);
    controls.addNote(`Notes/${CAFE_COMPOSED}.md`, 'composed\n');
    controls.storeAs(`Notes/${CAFE_COMPOSED}.md`, `/vault/Notes/${CAFE_DECOMPOSED}.md`);
    await expectThrows('read', vault, `Notes/${CAFE_COMPOSED}.md`, 'otherPlace');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
  });

  it('read throws when the stored name holds a no-break space beside a folder with a plain space and leads outside', async () => {
    const fs = portAnswering(new Map<string, RealLocation>([[`/vault/Lin${NBSP}ked/a.md`, real('/outside/a.md')]]));
    const { controls, vault } = setUp(fs);
    controls.addNote('Lin ked/a.md', 'inside\n');
    controls.storeAs('Lin ked/a.md', `/vault/Lin${NBSP}ked/a.md`);
    await expectThrows('read', vault, 'Lin ked/a.md', 'otherPlace');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
  });

  it('create of Notes/new.md throws before any folder or file is made when getFullPath gives a path under Other', async () => {
    const fs = portAnswering(
      new Map<string, RealLocation>([
        ['/vault/Other/new.md', ABSENT],
        ['/vault/Other', real('/elsewhere')],
        ['/vault/Notes/new.md', ABSENT],
      ]),
    );
    const { controls, vault } = setUp(fs);
    controls.storeAs('Notes/new.md', '/vault/Other/new.md');
    await expectThrows('create', vault, 'Notes/new.md', 'otherPlace');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
    expect(controls.paths()).toStrictEqual(['Notes', 'Notes/a.md', 'Notes/b.md']);
  });

  it('create of Notes/Deep/new.md throws before the missing folder is made when getFullPath gives a path under Other', async () => {
    const fs = portAnswering(
      new Map<string, RealLocation>([
        ['/vault/Other/Deep/new.md', ABSENT],
        ['/vault/Other/Deep', ABSENT],
        ['/vault/Other', real('/elsewhere')],
        ['/vault/Notes/Deep/new.md', ABSENT],
        ['/vault/Notes/Deep', ABSENT],
      ]),
    );
    const { controls, vault } = setUp(fs);
    controls.storeAs('Notes/Deep/new.md', '/vault/Other/Deep/new.md');
    await expectThrows('create', vault, 'Notes/Deep/new.md', 'otherPlace');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
    expect(controls.paths()).toStrictEqual(['Notes', 'Notes/a.md', 'Notes/b.md']);
  });

  it.each(EVERY_USE)('%s throws when fs answers unresolved for the full path the stand-in gives', async (use) => {
    const path = use === 'create' ? 'Notes/new.md' : 'Notes/a.md';
    const stored = use === 'create' ? '/vault/Stored/new.md' : '/vault/Stored/a.md';
    const { controls, vault } = setUp(portAnswering(new Map<string, RealLocation>([[stored, UNRESOLVED]])));
    controls.storeAs(path, stored);
    await expectThrows(use, vault, path, 'otherPlace');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
    expect(controls.paths()).toStrictEqual(['Notes', 'Notes/a.md', 'Notes/b.md']);
  });

  it('read throws when fs answers unresolved for a leading part of the full path the stand-in gives', async () => {
    const fs = portAnswering(
      new Map<string, RealLocation>([
        ['/vault/Stored/a.md', ABSENT],
        ['/vault/Stored', UNRESOLVED],
      ]),
    );
    const { controls, vault } = setUp(fs);
    controls.storeAs('Notes/a.md', '/vault/Stored/a.md');
    await expectThrows('read', vault, 'Notes/a.md', 'otherPlace');
  });

  it('read throws when fs answers unresolved for the base path joined with the path', async () => {
    const fs = portAnswering(new Map<string, RealLocation>([['/vault/Notes/a.md', UNRESOLVED]]));
    const { controls, vault } = setUp(fs);
    controls.storeAs('Notes/a.md', '/vault/Stored/a.md');
    await expectThrows('read', vault, 'Notes/a.md', 'otherPlace');
  });

  it('read throws when fs finds nothing on the way to the full path the stand-in gives', async () => {
    const fs = portAnswering(
      new Map<string, RealLocation>([
        ['/vault/Stored/a.md', ABSENT],
        ['/vault/Stored', ABSENT],
        ['/vault', ABSENT],
      ]),
    );
    const { controls, vault } = setUp(fs);
    controls.storeAs('Notes/a.md', '/vault/Stored/a.md');
    await expectThrows('read', vault, 'Notes/a.md', 'otherPlace');
  });

  it('asks fs nothing when the full path equals the base path joined with the path', async () => {
    const fs = sameEverywhere();
    const { vault } = setUp(fs);
    await expect(vault.read('Notes/a.md')).resolves.toBe(NOTE_A);
    expect(fs.asked()).toStrictEqual([]);
  });

  it('finds the real place as the longest leading part that is not absent, plus the rest', async () => {
    const fs = portAnswering(
      new Map<string, RealLocation>([
        ['/vault/Stored/a.md', ABSENT],
        ['/vault/Stored', real('/vault/Notes')],
      ]),
    );
    const { controls, vault } = setUp(fs);
    controls.storeAs('Notes/a.md', '/vault/Stored/a.md');
    await expect(vault.read('Notes/a.md')).resolves.toBe(NOTE_A);
    expect(fs.asked()).toStrictEqual(['/vault/Stored/a.md', '/vault/Stored', '/vault/Notes/a.md']);
  });
});

describe('createObsidianVault: a stored name that leads to the same place', () => {
  const sameCafe = (): Port =>
    portAnswering(
      new Map<string, RealLocation>([
        [`/vault/Notes/${CAFE_COMPOSED}.md`, real(`/vault/Notes/${CAFE_DECOMPOSED}.md`)],
        [`/vault/Notes/${CAFE_DECOMPOSED}.md`, real(`/vault/Notes/${CAFE_DECOMPOSED}.md`)],
      ]),
    );

  const cafeSetUp = (withNote: boolean): SetUp => {
    const set = setUp(sameCafe());
    if (withNote) set.controls.addNote(`Notes/${CAFE_COMPOSED}.md`, 'cafe\n', 30);
    set.controls.storeAs(`Notes/${CAFE_COMPOSED}.md`, `/vault/Notes/${CAFE_DECOMPOSED}.md`);
    return set;
  };

  const path = `Notes/${CAFE_COMPOSED}.md`;

  it('stat works', () => {
    const { vault } = cafeSetUp(true);
    expect(vault.stat(path)).toStrictEqual({ path, size: 5, mtime: 30 });
  });

  it('exists works', () => {
    const { vault } = cafeSetUp(true);
    expect(vault.exists(path)).toBe(true);
  });

  it('read works', async () => {
    const { vault } = cafeSetUp(true);
    await expect(vault.read(path)).resolves.toBe('cafe\n');
  });

  it('modify works', async () => {
    const { controls, vault } = cafeSetUp(true);
    await expect(vault.modify(path, (current) => ok(`${current}more\n`))).resolves.toStrictEqual(ok({ before: 'cafe\n', after: 'cafe\nmore\n' }));
    expect(controls.content(path)).toBe('cafe\nmore\n');
  });

  it('setProperty works', async () => {
    const { controls, vault } = cafeSetUp(true);
    await expect(vault.setProperty(path, 'status', 'done')).resolves.toStrictEqual({ before: 'cafe\n', after: '---\nstatus: "done"\n---\ncafe\n' });
    expect(controls.content(path)).toBe('---\nstatus: "done"\n---\ncafe\n');
  });

  it('trash works', async () => {
    const { controls, vault } = cafeSetUp(true);
    await vault.trash(path);
    expect(controls.paths()).toStrictEqual(['Notes', 'Notes/a.md', 'Notes/b.md']);
  });

  it('open works', async () => {
    const { controls, vault } = cafeSetUp(true);
    await vault.open(path, null);
    expect(readsAndWrites(controls.calls())).toStrictEqual([call('openFile', path, '{"active":false}')]);
  });

  it('create works', async () => {
    const { controls, vault } = cafeSetUp(false);
    await vault.create(path, 'cafe\n');
    expect(controls.content(path)).toBe('cafe\n');
  });
});

describe('createObsidianVault: Review Focus 3', () => {
  it('stat finds a note whose stored name is the decomposed form when asked with the composed form', () => {
    const fs = portAnswering(new Map<string, RealLocation>([[`/vault/Notes/${CAFE_COMPOSED}.md`, real(`/vault/Notes/${CAFE_DECOMPOSED}.md`)]]));
    const { controls, vault } = setUp(fs);
    controls.addNote(`Notes/${CAFE_COMPOSED}.md`, 'cafe\n', 30);
    controls.storeAs(`Notes/${CAFE_COMPOSED}.md`, `/vault/Notes/${CAFE_DECOMPOSED}.md`);
    expect(vault.stat(`Notes/${CAFE_COMPOSED}.md`)).toStrictEqual({ path: `Notes/${CAFE_COMPOSED}.md`, size: 5, mtime: 30 });
    expect(fs.asked()).toStrictEqual([`/vault/Notes/${CAFE_DECOMPOSED}.md`, `/vault/Notes/${CAFE_COMPOSED}.md`]);
  });
});

describe('createObsidianVault: listNotes', () => {
  it('returns the files with the three readable extensions only, with size and mtime, and makes no check', () => {
    const fs = sameEverywhere();
    const { controls, vault } = setUp(fs);
    controls.addNote('board.canvas', '{}', 30);
    controls.addNote('Tables/all.base', 'x', 40);
    controls.addNote('Upper.MD', 'up', 50);
    controls.addNote('Notes/data.txt', 'data', 60);
    controls.addNote('image.png', 'png', 70);
    controls.addNote('md', 'no dot', 80);
    controls.addFolder('Folder.md');
    controls.storeAs('Notes/a.md', '/vault/Elsewhere/a.md');
    const notes = [...vault.listNotes()].sort((left, right) => (left.path < right.path ? -1 : 1));
    expect(notes).toStrictEqual([
      { path: 'Notes/a.md', size: 6, mtime: 10 },
      { path: 'Notes/b.md', size: 5, mtime: 20 },
      { path: 'Tables/all.base', size: 1, mtime: 40 },
      { path: 'Upper.MD', size: 2, mtime: 50 },
      { path: 'board.canvas', size: 2, mtime: 30 },
    ]);
    expect(controls.calls()).toStrictEqual([call('getFiles', null)]);
    expect(fs.asked()).toStrictEqual([]);
  });
});

describe('createObsidianVault: stat and exists', () => {
  it('stat of a note gives its path, size and mtime', () => {
    const { controls, vault } = setUp();
    expect(vault.stat('Notes/a.md')).toStrictEqual({ path: 'Notes/a.md', size: 6, mtime: 10 });
    expect(controls.calls()).toStrictEqual([call('getFullPath', 'Notes/a.md'), call('getAbstractFileByPath', 'Notes/a.md')]);
  });

  it('stat of a missing path is null', () => {
    const { vault } = setUp();
    expect(vault.stat('Notes/none.md')).toBeNull();
  });

  it.each(['Notes', 'Folder.md'])('stat on the folder %s is null', (path) => {
    const { controls, vault } = setUp();
    controls.addFolder('Folder.md');
    expect(vault.stat(path)).toBeNull();
  });

  it.each([
    { path: 'Notes/a.md', expected: true },
    { path: 'Notes', expected: true },
    { path: 'Notes/none.md', expected: false },
  ])('exists of $path is $expected', ({ path, expected }) => {
    const { vault } = setUp();
    expect(vault.exists(path)).toBe(expected);
  });
});

describe('createObsidianVault: read', () => {
  it('reads the note through the vault', async () => {
    const { controls, vault } = setUp();
    await expect(vault.read('Notes/b.md')).resolves.toBe(NOTE_B);
    expect(readsAndWrites(controls.calls())).toStrictEqual([call('read', 'Notes/b.md')]);
  });

  it.each(['Notes/none.md', 'Notes'])('rejects for %s, where no note is', async (path) => {
    const { vault } = setUp();
    await expectThrows('read', vault, path, 'noNote');
  });
});

describe('createObsidianVault: open', () => {
  it('opens an existing note in a leaf and passes the heading', async () => {
    const { controls, vault } = setUp();
    await vault.open('Notes/a.md', 'State');
    expect(controls.calls()).toStrictEqual([
      call('getFullPath', 'Notes/a.md'),
      call('getAbstractFileByPath', 'Notes/a.md'),
      call('getLeaf', null, '"tab"'),
      call('openFile', 'Notes/a.md', '{"active":false,"eState":{"subpath":"#State"}}'),
      call('getAbstractFileByPath', 'Notes/a.md'),
    ]);
  });

  it('opens an existing note with no place in it when no heading is given', async () => {
    const { controls, vault } = setUp();
    await vault.open('Notes/a.md', null);
    expect(readsAndWrites(controls.calls())).toStrictEqual([call('openFile', 'Notes/a.md', '{"active":false}')]);
  });

  it('rejects on a missing path, and nothing was created: no create function and no link-opening function was called', async () => {
    const { controls, vault } = setUp();
    await expectThrows('open', vault, 'Notes/none.md', 'noNote');
    expect(controls.calls()).toStrictEqual([call('getFullPath', 'Notes/none.md'), call('getAbstractFileByPath', 'Notes/none.md')]);
    expect(controls.paths()).toStrictEqual(['Notes', 'Notes/a.md', 'Notes/b.md']);
  });

  it('rejects on a folder', async () => {
    const { vault } = setUp();
    await expectThrows('open', vault, 'Notes', 'noNote');
  });
});

describe('createObsidianVault: the one tab Gatehouse opens notes in', () => {
  const PERSONS_TAB = { path: 'Notes/mine.md', active: true };

  const working = (): SetUp => {
    const set = setUp();
    set.controls.addNote('Notes/mine.md', 'mine\n');
    set.controls.showInView('Notes/mine.md', null);
    set.controls.activateTab('Notes/mine.md');
    return set;
  };

  it('open leaves the active tab active and showing what it showed', async () => {
    const { controls, vault } = working();
    await vault.open('Notes/a.md', null);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/a.md', active: false }]);
  });

  it('open puts the person back in their tab before the note is opened in the new one', async () => {
    const { controls, vault } = working();
    const opening = vault.open('Notes/a.md', null);
    expect(controls.whereabouts()).toStrictEqual({ active: 'Notes/mine.md', shown: 'Notes/mine.md' });
    await opening;
    expect(controls.whereabouts()).toStrictEqual({ active: 'Notes/mine.md', shown: 'Notes/mine.md' });
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/a.md', active: false }]);
    expect(controls.calls().filter(({ method }) => ['getLeaf', 'setActiveLeaf', 'openFile'].includes(method))).toStrictEqual([
      call('getLeaf', null, '"tab"'),
      call('setActiveLeaf', 'Notes/mine.md', '{"focus":true}'),
      call('openFile', 'Notes/a.md', '{"active":false}'),
    ]);
  });

  it('open leaves the person in a side panel there, with their tab still shown', async () => {
    const { controls, vault } = working();
    controls.activateSidebar();
    await vault.open('Notes/a.md', null);
    expect(controls.whereabouts()).toStrictEqual({ active: 'empty', shown: 'Notes/mine.md' });
    expect(controls.tabs()).toStrictEqual([{ ...PERSONS_TAB, active: false }, { path: 'Notes/a.md', active: false }]);
    expect(controls.calls().filter(({ method }) => method === 'setActiveLeaf')).toStrictEqual([
      call('setActiveLeaf', 'Notes/mine.md', '{"focus":false}'),
      call('setActiveLeaf', null, '{"focus":true}'),
    ]);
  });

  it('open leaves the person in a side panel there when the main area has no tab', async () => {
    const { controls, vault } = setUp();
    controls.activateSidebar();
    await vault.open('Notes/a.md', null);
    expect(controls.whereabouts().active).toBe('empty');
    expect(controls.tabs()).toStrictEqual([{ path: 'Notes/a.md', active: false }]);
  });

  it('open succeeds when there is no leaf to go back to', async () => {
    const { controls, vault } = setUp();
    await vault.open('Notes/a.md', null);
    expect(controls.tabs().map(({ path }) => path)).toStrictEqual(['Notes/a.md']);
    expect(controls.calls().filter(({ method }) => method === 'setActiveLeaf')).toStrictEqual([]);
  });

  it('a second open uses the tab again and moves nobody', async () => {
    const { controls, vault } = working();
    await vault.open('Notes/a.md', null);
    const before = controls.calls().length;
    await vault.open('Notes/b.md', null);
    expect(controls.whereabouts()).toStrictEqual({ active: 'Notes/mine.md', shown: 'Notes/mine.md' });
    expect(controls.calls().slice(before).filter(({ method }) => ['getLeaf', 'setActiveLeaf'].includes(method))).toStrictEqual([]);
  });

  it('show takes the person to the note, in a new tab and in the kept one', async () => {
    const { controls, vault } = working();
    await vault.show('Notes/a.md');
    expect(controls.whereabouts()).toStrictEqual({ active: 'Notes/a.md', shown: 'Notes/a.md' });
    controls.activateTab('Notes/mine.md');
    await vault.show('Notes/b.md');
    expect(controls.whereabouts()).toStrictEqual({ active: 'Notes/b.md', shown: 'Notes/b.md' });
  });

  it('open at a heading leaves the active tab active', async () => {
    const { controls, vault } = working();
    await vault.open('Notes/a.md', 'State');
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/a.md', active: false }]);
  });

  it('two opens use one tab', async () => {
    const { controls, vault } = working();
    await vault.open('Notes/a.md', null);
    await vault.open('Notes/b.md', null);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/b.md', active: false }]);
  });

  it('ten opens at once leave one tab', async () => {
    const { controls, vault } = working();
    await Promise.all(Array.from({ length: 10 }, (_, index) => vault.open(index % 2 === 0 ? 'Notes/a.md' : 'Notes/b.md', null)));
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/b.md', active: false }]);
  });

  it('open leaves the kept tab alone while the person is in it, and the next opens reuse one new tab', async () => {
    const { controls, vault } = working();
    await vault.open('Notes/a.md', null);
    controls.activateTab('Notes/a.md');
    const taken = [{ ...PERSONS_TAB, active: false }, { path: 'Notes/a.md', active: true }];
    await vault.open('Notes/b.md', null);
    expect(controls.tabs()).toStrictEqual([...taken, { path: 'Notes/b.md', active: false }]);
    await vault.open('Notes/mine.md', null);
    expect(controls.tabs()).toStrictEqual([...taken, { path: 'Notes/mine.md', active: false }]);
  });

  it('ten opens at once while the person is in the kept tab make one new tab', async () => {
    const { controls, vault } = working();
    await vault.show('Notes/a.md');
    await Promise.all(Array.from({ length: 10 }, () => vault.open('Notes/b.md', null)));
    expect(controls.tabs()).toStrictEqual([{ ...PERSONS_TAB, active: false }, { path: 'Notes/a.md', active: true }, { path: 'Notes/b.md', active: false }]);
  });

  it('open leaves the kept tab alone when the person went from it to a sidebar', async () => {
    const { controls, vault } = working();
    await vault.show('Notes/a.md');
    controls.activateSidebar();
    await vault.open('Notes/b.md', null);
    expect(controls.tabs().map(({ path }) => path)).toStrictEqual(['Notes/mine.md', 'Notes/a.md', 'Notes/b.md']);
  });

  it('open leaves the kept tab alone when the person moved it to a sidebar and is in it', async () => {
    const { controls, vault } = working();
    await vault.show('Notes/a.md');
    controls.moveToSidebar('Notes/a.md');
    await vault.open('Notes/b.md', null);
    expect(controls.tabs().map(({ path }) => path)).toStrictEqual(['Notes/mine.md', 'Notes/b.md']);
  });

  it('show uses the kept tab while the person is in it', async () => {
    const { controls, vault } = working();
    await vault.show('Notes/a.md');
    await vault.show('Notes/b.md');
    expect(controls.tabs()).toStrictEqual([{ ...PERSONS_TAB, active: false }, { path: 'Notes/b.md', active: true }]);
  });

  it.each(['open', 'show'] as const)('%s leaves the kept tab to the person who went to another note in it and moved away, and one new tab is used from then on', async (use) => {
    const { controls, vault } = working();
    controls.addNote('Notes/own.md', 'own\n');
    await vault.show('Notes/a.md');
    controls.navigateTab('Notes/a.md', 'Notes/own.md');
    controls.activateTab('Notes/mine.md');
    await (use === 'open' ? vault.open('Notes/b.md', null) : vault.show('Notes/b.md'));
    expect(controls.tabs().map(({ path }) => path)).toStrictEqual(['Notes/mine.md', 'Notes/own.md', 'Notes/b.md']);
    controls.activateTab('Notes/mine.md');
    await vault.open('Notes/a.md', null);
    expect(controls.tabs().map(({ path }) => path)).toStrictEqual(['Notes/mine.md', 'Notes/own.md', 'Notes/a.md']);
  });

  it('show leaves the kept tab to the person who is in it at another note', async () => {
    const { controls, vault } = working();
    await vault.show('Notes/a.md');
    controls.navigateTab('Notes/a.md', 'Notes/mine.md');
    await vault.show('Notes/b.md');
    expect(controls.tabs().map(({ path }) => path)).toStrictEqual(['Notes/mine.md', 'Notes/mine.md', 'Notes/b.md']);
  });

  it('open leaves the kept tab to the person who emptied it', async () => {
    const { controls, vault } = working();
    await vault.open('Notes/a.md', null);
    controls.emptyTab('Notes/a.md');
    await vault.open('Notes/b.md', null);
    expect(controls.tabs().map(({ path }) => path)).toStrictEqual(['Notes/mine.md', null, 'Notes/b.md']);
  });

  it('open keeps its tab when the note in it was renamed', async () => {
    const { controls, vault } = working();
    await vault.open('Notes/a.md', null);
    controls.renameNote('Notes/a.md', 'Notes/renamed.md');
    await vault.open('Notes/b.md', null);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/b.md', active: false }]);
  });

  it('opens of a note the app does not show in a tab use one tab', async () => {
    const { controls, vault } = working();
    controls.refuseToShow('Notes/a.md');
    await vault.open('Notes/a.md', null);
    await vault.open('Notes/a.md', null);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: null, active: false }]);
  });

  it('a tab the person closed is replaced by one new tab', async () => {
    const { controls, vault } = working();
    await vault.open('Notes/a.md', null);
    controls.closeTab('Notes/a.md');
    await vault.open('Notes/a.md', null);
    await vault.open('Notes/b.md', null);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/b.md', active: false }]);
  });

  it('open does not take a tab of the person that shows the same note', async () => {
    const { controls, vault } = working();
    await vault.open('Notes/mine.md', null);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/mine.md', active: false }]);
  });

  it('show makes the tab active, brings it to the front and leaves the tab of the person as it was', async () => {
    const { controls, vault } = working();
    await vault.show('Notes/a.md');
    expect(controls.tabs()).toStrictEqual([{ ...PERSONS_TAB, active: false }, { path: 'Notes/a.md', active: true }]);
    expect(controls.calls().slice(-3)).toStrictEqual([call('openFile', 'Notes/a.md', '{"active":true}'), call('getAbstractFileByPath', 'Notes/a.md'), call('revealLeaf', null, 'markdown')]);
  });

  it('show uses the tab that open made', async () => {
    const { controls, vault } = working();
    await vault.open('Notes/a.md', null);
    await vault.show('Notes/b.md');
    expect(controls.tabs()).toStrictEqual([{ ...PERSONS_TAB, active: false }, { path: 'Notes/b.md', active: true }]);
  });

  it.each(['open', 'show'] as const)('%s of a missing note makes no note and no tab', async (use) => {
    const { controls, vault } = working();
    const before = controls.paths();
    await expectThrows(use, vault, 'Notes/none.md', 'noNote');
    expect(controls.paths()).toStrictEqual(before);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB]);
  });
});

describe('createObsidianVault: modify', () => {
  it('saves every open Markdown view showing the file before the atomic process call, and no view showing another file (Review Focus 1)', async () => {
    const { controls, vault } = setUp();
    controls.showInView('Notes/b.md', 'beta typed\n');
    controls.showInView('Notes/a.md', 'alpha typed\n');
    controls.showInView('Notes/a.md', null);
    const outcome = await vault.modify('Notes/a.md', (current) => ok(`${current}more\n`));
    expect(outcome).toStrictEqual(ok({ before: 'alpha typed\n', after: 'alpha typed\nmore\n' }));
    expect(readsAndWrites(controls.calls())).toStrictEqual([call('save', 'Notes/a.md'), call('save', 'Notes/a.md'), call('process', 'Notes/a.md')]);
    expect(controls.content('Notes/a.md')).toBe('alpha typed\nmore\n');
    expect(controls.content('Notes/b.md')).toBe(NOTE_B);
  });

  it('when change fails, the callback returns the content unchanged and that very failure is returned', async () => {
    const { controls, vault } = setUp();
    const failure = err<BridgeError>({ code: 'NOT_FOUND', message: 'The text was not found.' });
    const seen: string[] = [];
    const outcome = await vault.modify('Notes/a.md', (current) => {
      seen.push(current);
      return failure;
    });
    expect(outcome).toBe(failure);
    expect(seen).toStrictEqual([NOTE_A]);
    expect(controls.content('Notes/a.md')).toBe(NOTE_A);
    expect(readsAndWrites(controls.calls())).toStrictEqual([call('process', 'Notes/a.md')]);
  });

  it('throws when process throws an Error whose text holds a path, and returns nothing that holds the text', async () => {
    const { controls, vault } = setUp();
    const failure = new Error('Could not write /vault/Notes/a.md');
    controls.failProcess(failure);
    const settled = await vault.modify('Notes/a.md', (current) => ok(`${current}more\n`)).then(
      (value) => ({ returned: true, value }),
      (error: unknown) => ({ returned: false, value: error }),
    );
    expect(settled).toStrictEqual({ returned: false, value: failure });
  });

  it.each(['Notes/none.md', 'Notes'])('rejects for %s, where no note is, and calls nothing that writes', async (path) => {
    const { controls, vault } = setUp();
    await expectThrows('modify', vault, path, 'noNote');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
  });
});

describe('createObsidianVault: create', () => {
  it('makes missing parent folders first, outermost first', async () => {
    const { controls, vault } = setUp();
    await vault.create('Deep/Er/new.md', 'new\n');
    expect(readsAndWrites(controls.calls())).toStrictEqual([
      call('createFolder', 'Deep'),
      call('createFolder', 'Deep/Er'),
      call('create', 'Deep/Er/new.md'),
    ]);
    expect(controls.content('Deep/Er/new.md')).toBe('new\n');
  });

  it('makes only the parent folders that are missing', async () => {
    const { controls, vault } = setUp();
    await vault.create('Notes/Sub/new.md', 'new\n');
    expect(readsAndWrites(controls.calls())).toStrictEqual([call('createFolder', 'Notes/Sub'), call('create', 'Notes/Sub/new.md')]);
  });

  it('makes a note at the top of the vault with no folder', async () => {
    const { controls, vault } = setUp();
    await vault.create('top.md', 'top\n');
    expect(readsAndWrites(controls.calls())).toStrictEqual([call('create', 'top.md')]);
  });

  it('rejects on a path that already holds a file, and the file content is as it was', async () => {
    const { controls, vault } = setUp();
    await expectThrows('create', vault, 'Notes/a.md', 'alreadyThere');
    expect(controls.content('Notes/a.md')).toBe(NOTE_A);
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
  });

  it('rejects on a path that already holds a folder', async () => {
    const { controls, vault } = setUp();
    await expectThrows('create', vault, 'Notes', 'alreadyThere');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
  });

  it('rejects when a file is where a folder would be made, and makes nothing', async () => {
    const { controls, vault } = setUp();
    await expectThrows('create', vault, 'Notes/a.md/Deep/new.md', 'fileInTheWay');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
    expect(controls.paths()).toStrictEqual(['Notes', 'Notes/a.md', 'Notes/b.md']);
  });

  it('checks every folder it would make before it makes one', async () => {
    const fs = portAnswering(
      new Map<string, RealLocation>([
        ['/vault/Stored/Er', UNRESOLVED],
        ['/vault/Deep/Er', ABSENT],
        ['/vault/Deep', ABSENT],
      ]),
    );
    const { controls, vault } = setUp(fs);
    controls.storeAs('Deep/Er', '/vault/Stored/Er');
    await expectThrows('create', vault, 'Deep/Er/new.md', 'otherPlace');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
  });
});

describe('createObsidianVault: setProperty', () => {
  const WITH_PROPERTIES = '---\nstatus: "draft"\ntags: ["a"]\n---\nbody\n';

  it('goes through the file manager front matter call and gives the content before and after', async () => {
    const { controls, vault } = setUp();
    controls.addNote('Notes/p.md', WITH_PROPERTIES);
    const outcome = await vault.setProperty('Notes/p.md', 'status', 'done');
    expect(outcome).toStrictEqual({ before: WITH_PROPERTIES, after: '---\nstatus: "done"\ntags: ["a"]\n---\nbody\n' });
    expect(readsAndWrites(controls.calls())).toStrictEqual([call('read', 'Notes/p.md'), call('processFrontMatter', 'Notes/p.md'), call('read', 'Notes/p.md')]);
  });

  it('deletes the key for a null value', async () => {
    const { controls, vault } = setUp();
    controls.addNote('Notes/p.md', WITH_PROPERTIES);
    const outcome = await vault.setProperty('Notes/p.md', 'status', null);
    expect(outcome).toStrictEqual({ before: WITH_PROPERTIES, after: '---\ntags: ["a"]\n---\nbody\n' });
  });

  it.each([
    { name: 'a number', value: 3, line: 'count: 3' },
    { name: 'a boolean', value: true, line: 'count: true' },
    { name: 'a list of strings', value: ['x', 'y'], line: 'count: ["x","y"]' },
  ])('sets $name', async ({ value, line }) => {
    const { controls, vault } = setUp();
    controls.addNote('Notes/p.md', 'body\n');
    const outcome = await vault.setProperty('Notes/p.md', 'count', value);
    expect(outcome).toStrictEqual({ before: 'body\n', after: `---\n${line}\n---\nbody\n` });
  });

  it('saves every open Markdown view showing the file before the front matter call', async () => {
    const { controls, vault } = setUp();
    controls.showInView('Notes/a.md', 'alpha typed\n');
    const outcome = await vault.setProperty('Notes/a.md', 'status', 'done');
    expect(outcome).toStrictEqual({ before: 'alpha typed\n', after: '---\nstatus: "done"\n---\nalpha typed\n' });
    expect(readsAndWrites(controls.calls())).toStrictEqual([
      call('save', 'Notes/a.md'),
      call('read', 'Notes/a.md'),
      call('processFrontMatter', 'Notes/a.md'),
      call('read', 'Notes/a.md'),
    ]);
  });
});

describe('createObsidianVault: trash', () => {
  it('goes through the file manager trash call, never a delete call', async () => {
    const { controls, vault } = setUp();
    await vault.trash('Notes/b.md');
    expect(readsAndWrites(controls.calls())).toStrictEqual([call('trashFile', 'Notes/b.md')]);
    expect(controls.paths()).toStrictEqual(['Notes', 'Notes/a.md']);
  });

  it.each(['true', 'nothing'] as const)('is done when the call resolves to %s and the note is gone', async (answer) => {
    const { controls, vault } = setUp();
    controls.answerTrash(answer);
    await expect(vault.trash('Notes/b.md')).resolves.toBeUndefined();
    expect(controls.paths()).toStrictEqual(['Notes', 'Notes/a.md']);
  });

  it('rejects when the call resolves to false', async () => {
    const { controls, vault } = setUp();
    controls.answerTrash('false');
    await expectThrows('trash', vault, 'Notes/b.md', 'notRemoved');
    expect(controls.paths()).toStrictEqual(['Notes', 'Notes/a.md', 'Notes/b.md']);
  });

  it('rejects when the call resolves to false, wherever the file is', async () => {
    const { controls, vault } = setUp(portAnswering(new Map<string, RealLocation>([['/vault/Notes/b.md', ABSENT]])));
    controls.answerTrash('false');
    await expectThrows('trash', vault, 'Notes/b.md', 'notRemoved');
  });

  it('rejects when the call resolves and the note is still there', async () => {
    const { controls, vault } = setUp();
    controls.answerTrash('kept');
    await expectThrows('trash', vault, 'Notes/b.md', 'notRemoved');
  });

  it('is done when the file has left the disk and the app still lists it', async () => {
    const { controls, vault } = setUp(portAnswering(new Map<string, RealLocation>([['/vault/Notes/b.md', ABSENT]])));
    controls.answerTrash('kept');
    await expect(vault.trash('Notes/b.md')).resolves.toBeUndefined();
  });

  it('rejects when the call rejects', async () => {
    const { controls, vault } = setUp();
    controls.answerTrash('rejects');
    await expect(vault.trash('Notes/b.md')).rejects.toThrow(new Error('The stand-in could not move the file.'));
  });

  it('lets an undo of a created note succeed, and be recorded as undone, when the call resolves to nothing', async () => {
    const app = new App();
    const controls = controlsOf(app);
    controls.answerTrash('nothing');
    const fs: RealPathPort = {
      vaultRoot: BASE,
      locate: (absolute) => (absolute === BASE || controls.paths().includes(absolute.slice(BASE.length + 1)) ? real(absolute) : ABSENT),
      listedPaths: () => [],
    };
    const dispatcher = createDispatcher({
      vault: createObsidianVault(app, fs),
      fs,
      clock: { now: () => 0 },
      policy: () => ({ configDir: '.obsidian', protectedNames: [], protectedPaths: [], readableLinkedFolders: [] }),
      lessonsFolder: () => 'Lessons',
      adopted: createAdoptedLessons([], { save: () => Promise.resolve(), changed: () => undefined }),
      level: () => 'edit',
      pluginVersion: '0.1.0',
      newId: () => '000000000001',
      onEvent: () => undefined,
    });
    const created = await dispatcher.handle({ name: 'agent', session: 'aaaaaaaaaaaa' }, 'notes.create', { path: 'Notes/new.md', content: 'new' });
    expect(created).toMatchObject({ outcome: { ok: true }, changeId: '000000000001' });
    expect(controls.paths()).toContain('Notes/new.md');
    await expect(dispatcher.undo('000000000001')).resolves.toStrictEqual(ok({ id: '000000000001', path: 'Notes/new.md', restored: 'trashed' }));
    expect(controls.paths()).not.toContain('Notes/new.md');
    expect(dispatcher.changes(5)).toMatchObject([{ path: 'Notes/new.md', undone: true }]);
  });

  it('rejects on a folder and trashes nothing', async () => {
    const { controls, vault } = setUp();
    await expectThrows('trash', vault, 'Notes', 'noNote');
    expect(readsAndWrites(controls.calls())).toStrictEqual([]);
  });
});

describe('createObsidianVault: the vault', () => {
  it('is named as the app names it', () => {
    const { vault } = setUp();
    expect(vault.name).toBe('Stand-in vault');
  });

  it.each(EVERY_USE)('%s throws when the vault is not kept on a local disk', async (use) => {
    const { controls, vault } = setUp();
    controls.useAdapterOtherThanDisk();
    await expectThrows(use, vault, 'Notes/a.md', 'notOnDisk');
    expect(controls.calls()).toStrictEqual([]);
  });
});

describe('createObsidianVault: telling that the kept tab has shown a note', () => {
  it.each(['open', 'show'] as const)('%s tells it once the note is in the tab', async (use) => {
    const app = new App();
    const controls = controlsOf(app);
    controls.addNote('Notes/a.md', NOTE_A, 10);
    const told: (readonly (string | null)[])[] = [];
    const vault = createObsidianVault(app, sameEverywhere(), () => told.push(controls.tabs().map(({ path }) => path)));
    const using = use === 'open' ? vault.open('Notes/a.md', null) : vault.show('Notes/a.md');
    expect(told).toStrictEqual([]);
    await using;
    expect(told).toStrictEqual([['Notes/a.md']]);
  });
});

describe('createObsidianVault: the tab of follow mode', () => {
  const PERSONS_TAB = { path: 'Notes/mine.md', active: true };
  const EMPTY_TAB = { path: null, active: false };

  const working = (onShown: () => void = () => undefined) => {
    const app = new App();
    const controls = controlsOf(app);
    controls.addNote('Notes/a.md', NOTE_A, 10);
    controls.addNote('Notes/b.md', NOTE_B, 20);
    controls.addNote('Notes/mine.md', 'mine\n');
    controls.addNote('Notes/own.md', 'own\n');
    controls.showInView('Notes/mine.md', null);
    controls.activateTab('Notes/mine.md');
    const vault = createObsidianVault(app, sameEverywhere(), onShown);
    return { controls, vault, follow: vault.follow };
  };

  const made = (controls: AppControls): readonly Call[] => controls.calls().filter(({ method }) => method === 'getLeaf');
  const opened = (controls: AppControls): readonly Call[] => controls.calls().filter(({ method }) => method === 'openFile');
  const pathsOf = (controls: AppControls): readonly (string | null)[] => controls.tabs().map(({ path }) => path);

  it('is not there until it is made, and the tab of open is not it', async () => {
    const { vault, follow } = working();
    await vault.open('Notes/a.md', null);
    expect(follow.exists()).toBe(false);
    follow.make();
    expect(follow.exists()).toBe(true);
  });

  it('is made in a split beside the tab of the person, which stays active', () => {
    const { controls, follow } = working();
    follow.make();
    expect(made(controls)).toStrictEqual([call('getLeaf', null, '"split"')]);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, EMPTY_TAB]);
    expect(controls.whereabouts()).toStrictEqual({ active: 'Notes/mine.md', shown: 'Notes/mine.md' });
    expect(controls.calls().filter(({ method }) => method === 'setActiveLeaf')).toStrictEqual([call('setActiveLeaf', 'Notes/mine.md', '{"focus":true}')]);
  });

  it('leaves the person in a side panel there when it is made', () => {
    const { controls, follow } = working();
    controls.activateSidebar();
    follow.make();
    expect(controls.whereabouts()).toStrictEqual({ active: 'empty', shown: 'Notes/mine.md' });
  });

  it('of an earlier turn is used where it is, whatever it shows', async () => {
    const { controls, follow } = working();
    follow.make();
    await follow.show('Notes/a.md', null);
    controls.navigateTab('Notes/a.md', 'Notes/own.md');
    follow.make();
    expect(made(controls)).toHaveLength(1);
  });

  it('is made anew when that of an earlier turn was closed', async () => {
    const { controls, follow } = working();
    follow.make();
    await follow.show('Notes/a.md', null);
    controls.closeTab('Notes/a.md');
    follow.make();
    expect(made(controls)).toHaveLength(2);
    expect(follow.exists()).toBe(true);
  });

  it('is apart from the tab of open, which goes on as before', async () => {
    const { controls, vault, follow } = working();
    follow.make();
    await follow.show('Notes/a.md', null);
    await vault.open('Notes/a.md', null);
    await vault.open('Notes/b.md', null);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/a.md', active: false }, { path: 'Notes/b.md', active: false }]);
  });

  it('is not used by show', async () => {
    const { controls, vault, follow } = working();
    follow.make();
    await vault.show('Notes/b.md');
    expect(pathsOf(controls)).toStrictEqual(['Notes/mine.md', null, 'Notes/b.md']);
  });

  it('shows a note at a heading without becoming active', async () => {
    const { controls, follow } = working();
    follow.make();
    await follow.show('Notes/a.md', 'State');
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/a.md', active: false }]);
    expect(opened(controls)).toStrictEqual([call('openFile', 'Notes/a.md', '{"active":false,"eState":{"subpath":"#State"}}')]);
    expect(controls.whereabouts()).toStrictEqual({ active: 'Notes/mine.md', shown: 'Notes/mine.md' });
  });

  it('is left as it is for the note it shows already, unless a heading is asked for', async () => {
    const { controls, follow } = working();
    follow.make();
    await follow.show('Notes/a.md', 'State');
    await follow.show('Notes/a.md', null);
    expect(opened(controls)).toHaveLength(1);
    await follow.show('Notes/a.md', 'State');
    expect(opened(controls)).toHaveLength(2);
  });

  it.each([
    ['is active in it', (controls: AppControls) => controls.activateTab('Notes/a.md')],
    ['went from it to a sidebar', (controls: AppControls) => {
      controls.activateTab('Notes/a.md');
      controls.activateSidebar();
    }],
  ])('shows nothing while the person %s', async (_name, enter) => {
    const { controls, follow } = working();
    follow.make();
    await follow.show('Notes/a.md', null);
    enter(controls);
    const before = controls.calls().length;
    await follow.show('Notes/b.md', null);
    expect(controls.calls().slice(before)).toStrictEqual([]);
  });

  it('shows again once the person has left it, whatever note they took it to, and makes no split', async () => {
    const { controls, follow } = working();
    follow.make();
    await follow.show('Notes/a.md', null);
    controls.activateTab('Notes/a.md');
    controls.navigateTab('Notes/a.md', 'Notes/own.md');
    await follow.show('Notes/b.md', null);
    expect(pathsOf(controls)).toStrictEqual(['Notes/mine.md', 'Notes/own.md']);
    controls.activateTab('Notes/mine.md');
    await follow.show('Notes/b.md', null);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/b.md', active: false }]);
    expect(made(controls)).toHaveLength(1);
  });

  it('is still the follow tab when the app has emptied it', async () => {
    const { controls, follow } = working();
    follow.make();
    await follow.show('Notes/a.md', null);
    controls.emptyTab('Notes/a.md');
    expect(follow.exists()).toBe(true);
    await follow.show('Notes/b.md', null);
    expect(pathsOf(controls)).toStrictEqual(['Notes/mine.md', 'Notes/b.md']);
    expect(made(controls)).toHaveLength(1);
  });

  it('is gone when it is closed, and no tab is made to show a note in', async () => {
    const { controls, follow } = working();
    follow.make();
    await follow.show('Notes/a.md', null);
    controls.closeTab('Notes/a.md');
    expect(follow.exists()).toBe(false);
    await follow.show('Notes/b.md', null);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB]);
  });

  it.each(['Notes/none.md', 'Notes'])('shows nothing for %s, and makes no note', async (path) => {
    const { controls, follow } = working();
    follow.make();
    const before = controls.paths();
    await expect(follow.show(path, null)).rejects.toThrow(new Error(SENTENCES.noNote));
    expect(controls.paths()).toStrictEqual(before);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, EMPTY_TAB]);
  });

  it('tells it once the note is in the tab', async () => {
    let told = 0;
    const { follow } = working(() => {
      told += 1;
    });
    follow.make();
    await follow.show('Notes/a.md', null);
    expect(told).toBe(1);
  });
});

describe('createObsidianVault: a deleted note and the keyboard', () => {
  const PERSONS_TAB = { path: 'Notes/mine.md', active: true };
  const NEW = 'Notes/new.md';
  const REACTION_MS = 60;
  const GUARD_MS = 500;

  const working = () => {
    const app = new App();
    const controls = controlsOf(app);
    for (const path of ['Notes/a.md', 'Notes/b.md', 'Notes/mine.md', 'Notes/other.md', NEW]) controls.addNote(path, 'text\n');
    controls.showInView('Notes/mine.md', null);
    controls.activateTab('Notes/mine.md');
    const vault = createObsidianVault(app, sameEverywhere());
    return { app, controls, vault, follow: vault.follow, win: controls.mainWindow() };
  };

  const personsSecondTab = (controls: AppControls): void => {
    controls.showInView('Notes/a.md', null);
    controls.navigateTab('Notes/a.md', NEW);
  };

  const pathsOf = (controls: AppControls): readonly (string | null)[] => controls.tabs().map(({ path }) => path);
  const count = (controls: AppControls, method: string): number => controls.calls().filter((made) => made.method === method).length;
  const emptyingAndTrashing = (controls: AppControls): readonly string[] =>
    controls.calls().map(({ method }) => method).filter((method) => method === 'setViewState' || method === 'trashFile');

  it('is taken by the app into a tab that is not active when the app itself deletes the note', async () => {
    const { app, controls, win } = working();
    personsSecondTab(controls);
    const file = app.vault.getFileByPath(NEW);
    if (file === null) throw new Error('no file');
    await app.fileManager.trashFile(file);
    expect([controls.keyboardIn(), pathsOf(controls)]).toStrictEqual(['Notes/mine.md', ['Notes/mine.md', NEW]]);
    win.runTimers(REACTION_MS);
    expect([controls.keyboardIn(), pathsOf(controls), controls.whereabouts().active]).toStrictEqual(['Notes/a.md', ['Notes/mine.md', 'Notes/a.md'], 'Notes/mine.md']);
  });

  it('empties the follow tab before the note is trashed, and shows the next note in it', async () => {
    const { controls, vault, follow, win } = working();
    follow.make();
    await follow.show('Notes/a.md', null);
    await follow.show(NEW, null);
    await vault.trash(NEW);
    expect(emptyingAndTrashing(controls)).toStrictEqual(['setViewState', 'trashFile']);
    win.runTimers();
    expect([pathsOf(controls), controls.keyboardIn(), follow.exists()]).toStrictEqual([['Notes/mine.md', null], 'Notes/mine.md', true]);
    await follow.show('Notes/b.md', null);
    expect(pathsOf(controls)).toStrictEqual(['Notes/mine.md', 'Notes/b.md']);
    expect(count(controls, 'getLeaf')).toBe(1);
  });

  it.each(['follow', 'open'] as const)('empties the tab of %s when it is still loading the note', async (use) => {
    const { controls, vault, follow, win } = working();
    follow.make();
    if (use === 'follow') await follow.show('Notes/a.md', null);
    else await vault.open('Notes/a.md', null);
    const loading = use === 'follow' ? follow.show(NEW, null) : vault.open(NEW, null);
    await Promise.all([loading, vault.trash(NEW)]);
    win.runTimers();
    expect([pathsOf(controls).includes(NEW), pathsOf(controls).includes('Notes/a.md'), controls.keyboardIn()]).toStrictEqual([false, false, 'Notes/mine.md']);
  });

  it('does not open in the follow tab a note that is being trashed', async () => {
    const { controls, vault, follow } = working();
    follow.make();
    await follow.show('Notes/a.md', null);
    const trashing = vault.trash(NEW);
    await follow.show(NEW, null);
    await trashing;
    expect(controls.calls().filter(({ method, path }) => method === 'openFile' && path === NEW)).toStrictEqual([]);
  });

  it('empties the tab of open, which the next open uses again', async () => {
    const { controls, vault, win } = working();
    await vault.open('Notes/a.md', null);
    await vault.open(NEW, null);
    await vault.trash(NEW);
    expect(emptyingAndTrashing(controls)).toStrictEqual(['setViewState', 'trashFile']);
    win.runTimers();
    expect([pathsOf(controls), controls.keyboardIn()]).toStrictEqual([['Notes/mine.md', null], 'Notes/mine.md']);
    await vault.open('Notes/b.md', null);
    expect(controls.tabs()).toStrictEqual([PERSONS_TAB, { path: 'Notes/b.md', active: false }]);
    expect(count(controls, 'getLeaf')).toBe(1);
  });

  it('empties no tab of open that the person took to the note, and guards the keyboard from it', async () => {
    const { controls, vault, win } = working();
    await vault.open('Notes/a.md', null);
    controls.navigateTab('Notes/a.md', NEW);
    await vault.trash(NEW);
    expect(count(controls, 'setViewState')).toBe(0);
    win.runTimers(REACTION_MS);
    expect([pathsOf(controls), controls.keyboardIn()]).toStrictEqual([['Notes/mine.md', 'Notes/a.md'], 'Notes/mine.md']);
  });

  it.each(['follow', 'open'] as const)('leaves a tab of %s that the person is in to the app', async (use) => {
    const { controls, vault, follow, win } = working();
    follow.make();
    if (use === 'follow') {
      await follow.show('Notes/a.md', null);
      await follow.show(NEW, null);
    } else {
      await vault.open('Notes/a.md', null);
      await vault.open(NEW, null);
    }
    controls.activateTab(NEW);
    await vault.trash(NEW);
    expect([count(controls, 'setViewState'), controls.focusListeners(), win.timers()]).toStrictEqual([0, 0, [REACTION_MS]]);
    win.runTimers();
    expect(controls.keyboardIn()).toBe('Notes/a.md');
  });

  it('gives the keyboard back when a tab of the person that is not active takes it, without holding the trash back', async () => {
    const { controls, vault, win } = working();
    personsSecondTab(controls);
    await vault.trash(NEW);
    expect([controls.focusListeners(), win.timers()]).toStrictEqual([1, [REACTION_MS, GUARD_MS]]);
    win.runTimers(REACTION_MS);
    expect([controls.keyboardIn(), controls.whereabouts().active, pathsOf(controls)]).toStrictEqual(['Notes/mine.md', 'Notes/mine.md', ['Notes/mine.md', 'Notes/a.md']]);
    expect(controls.calls().filter(({ method }) => method === 'setActiveLeaf')).toStrictEqual([call('setActiveLeaf', 'Notes/mine.md', '{"focus":true}')]);
  });

  it('guards a tab the person was last in while they are in a side panel', async () => {
    const { controls, vault, win } = working();
    personsSecondTab(controls);
    controls.activateTab(NEW);
    controls.activateSidebar();
    await vault.trash(NEW);
    win.runTimers(REACTION_MS);
    expect(controls.keyboardIn()).toBe('empty');
  });

  it('leaves the keyboard where the person takes it in the half second', async () => {
    const { controls, vault } = working();
    controls.showInView('Notes/other.md', null);
    personsSecondTab(controls);
    await vault.trash(NEW);
    controls.activateTab('Notes/other.md');
    expect(controls.keyboardIn()).toBe('Notes/other.md');
  });

  it('ends the guard after half a second', async () => {
    const { controls, vault, win } = working();
    personsSecondTab(controls);
    await vault.trash(NEW);
    win.runTimers(GUARD_MS);
    expect([controls.focusListeners(), win.timers()]).toStrictEqual([0, []]);
  });

  it('ends the guard when it is disposed of, and sets no other afterwards', async () => {
    const { controls, vault, win } = working();
    personsSecondTab(controls);
    await vault.trash(NEW);
    vault.dispose();
    expect([controls.focusListeners(), win.timers()]).toStrictEqual([0, [REACTION_MS]]);
    controls.showInView('Notes/b.md', null);
    await vault.trash('Notes/b.md');
    expect(controls.focusListeners()).toBe(0);
  });

  it('sets no guard when no tab of the person shows the note', async () => {
    const { controls, vault, follow, win } = working();
    follow.make();
    await follow.show(NEW, null);
    await vault.trash(NEW);
    expect([controls.focusListeners(), win.timers()]).toStrictEqual([0, []]);
  });

  it.each(['rejects', 'false', 'kept'] as const)('leaves no listener behind when the trash call ends as %s', async (answer) => {
    const { controls, vault, win } = working();
    personsSecondTab(controls);
    controls.answerTrash(answer);
    await expect(vault.trash(NEW)).rejects.toThrow();
    expect([controls.focusListeners(), win.timers()]).toStrictEqual([0, []]);
  });

  const guarded = async () => {
    const set = working();
    personsSecondTab(set.controls);
    return set;
  };

  const givenBack = (controls: AppControls): number => controls.calls().filter(({ method }) => method === 'setActiveLeaf').length;

  it('is taken with no focus event while the window is not focused, and the app then reports a change of its tabs', async () => {
    const { app, controls, win } = await guarded();
    let focuses = 0;
    const layouts: (string | null)[] = [];
    app.workspace.containerEl.ownerDocument.addEventListener('focusin', () => {
      focuses += 1;
    });
    app.workspace.on('layout-change', () => layouts.push(controls.keyboardIn()));
    controls.unfocusWindow();
    const file = app.vault.getFileByPath(NEW);
    if (file === null) throw new Error('no file');
    await app.fileManager.trashFile(file);
    win.runTimers(REACTION_MS);
    expect([focuses, layouts]).toStrictEqual([0, ['Notes/a.md']]);
  });

  it('gives the keyboard back at the change of the tabs when no focus event is raised', async () => {
    const { controls, vault, win } = await guarded();
    controls.unfocusWindow();
    await vault.trash(NEW);
    win.runTimers(REACTION_MS);
    expect([controls.keyboardIn(), givenBack(controls), win.timers()]).toStrictEqual(['Notes/mine.md', 1, [GUARD_MS]]);
  });

  it('gives the keyboard back at the focus event when no change of the tabs is reported', async () => {
    const { controls, vault, win } = await guarded();
    controls.withholdLayoutChange();
    await vault.trash(NEW);
    win.runTimers(REACTION_MS);
    expect([controls.keyboardIn(), givenBack(controls)]).toStrictEqual(['Notes/mine.md', 1]);
  });

  it('gives the keyboard back when the half second ends and neither was raised', async () => {
    const { controls, vault, win } = await guarded();
    controls.unfocusWindow();
    controls.withholdLayoutChange();
    await vault.trash(NEW);
    win.runTimers(REACTION_MS);
    expect([controls.keyboardIn(), givenBack(controls)]).toStrictEqual(['Notes/a.md', 0]);
    win.runTimers(GUARD_MS);
    expect([controls.keyboardIn(), givenBack(controls), controls.focusListeners(), controls.listeners()]).toStrictEqual(['Notes/mine.md', 1, 0, 0]);
  });

  it('listens for the change of the tabs for half a second only', async () => {
    const { controls, vault, win } = await guarded();
    await vault.trash(NEW);
    expect(controls.listeners()).toBe(1);
    win.runTimers(GUARD_MS);
    expect(controls.listeners()).toBe(0);
  });

  it('stops listening for the change of the tabs when it is disposed of, and looks no more', async () => {
    const { controls, vault, win } = await guarded();
    controls.unfocusWindow();
    controls.withholdLayoutChange();
    await vault.trash(NEW);
    win.runTimers(REACTION_MS);
    vault.dispose();
    expect([controls.listeners(), controls.keyboardIn(), givenBack(controls), win.timers()]).toStrictEqual([0, 'Notes/a.md', 0, []]);
  });

  it.each(['rejects', 'false', 'kept'] as const)('stops listening for the change of the tabs when the trash call ends as %s', async (answer) => {
    const { controls, vault } = await guarded();
    controls.answerTrash(answer);
    await expect(vault.trash(NEW)).rejects.toThrow();
    expect([controls.listeners(), givenBack(controls)]).toStrictEqual([0, 0]);
  });

  it.each([
    ['a focus event', (app: App) => app.workspace.containerEl.ownerDocument.dispatchEvent(new Event('focusin'))],
    ['a change of the tabs', (app: App) => app.workspace.trigger('layout-change')],
    ['the end of the half second', (app: App) => controlsOf(app).mainWindow().runTimers(GUARD_MS)],
  ])('leaves the keyboard where the person took it at %s', async (_moment, happen) => {
    const { app, controls, vault } = working();
    controls.showInView('Notes/other.md', null);
    personsSecondTab(controls);
    controls.unfocusWindow();
    controls.withholdLayoutChange();
    await vault.trash(NEW);
    controlsOf(app).mainWindow().runTimers(REACTION_MS);
    controls.activateTab('Notes/other.md');
    happen(app);
    expect([controls.keyboardIn(), givenBack(controls)]).toStrictEqual(['Notes/other.md', 0]);
  });
});
