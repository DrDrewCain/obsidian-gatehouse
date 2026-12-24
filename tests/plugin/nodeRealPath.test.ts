import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { RealLocation } from '../../src/core/ports';
import { createNodeRealPath } from '../../src/plugin/nodeRealPath';

const NBSP = String.fromCodePoint(0xa0);
const COMBINING_ACUTE = String.fromCodePoint(0x301);
const E_ACUTE = String.fromCodePoint(0xe9);
const LONG_S = String.fromCodePoint(0x17f);
const CAFE_COMPOSED = `Caf${E_ACUTE}`;
const CAFE_DECOMPOSED = `Cafe${COMBINING_ACUTE}`;

const ABSENT: RealLocation = { kind: 'absent' };
const UNRESOLVED: RealLocation = { kind: 'unresolved' };
const real = (path: string): RealLocation => ({ kind: 'real', path });

type Area = { readonly vault: string; readonly outside: string; readonly base: string };

const makeArea = (): Area => {
  const base = mkdtempSync(join(tmpdir(), 'gatehouse-real-'));
  onTestFinished(() => {
    rmSync(base, { recursive: true, force: true });
  });
  const vault = join(base, 'vault');
  const outside = join(base, 'outside');
  mkdirSync(vault);
  mkdirSync(outside);
  return { vault, outside, base };
};

const joining =
  (basePath: string) =>
  (vaultPath: string): string =>
    `${basePath}/${vaultPath}`;

const throwing = (): string => {
  throw new Error('storedPath was asked.');
};

const recording = (basePath: string): { readonly storedPath: (vaultPath: string) => string; readonly asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    storedPath: (vaultPath) => {
      asked.push(vaultPath);
      return `${basePath}/${vaultPath}`;
    },
  };
};

const answering =
  (answers: ReadonlyMap<string, string>, basePath: string) =>
  (vaultPath: string): string =>
    answers.get(vaultPath) ?? `${basePath}/${vaultPath}`;

const writeFile = (path: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'text\n');
};

const ignoresCase = (folder: string): boolean => {
  writeFile(join(folder, 'Mixed.md'));
  return existsSync(join(folder, 'mixed.md'));
};

const isSuperuser = typeof process.getuid === 'function' && process.getuid() === 0;

describe('createNodeRealPath: stored names', () => {
  it('stored name with a no-break space: a folder stored as Private, U+00A0, Stuff is found under Private Stuff when storedPath says so, and absent with the joining storedPath', () => {
    const { vault } = makeArea();
    const stored = `Private${NBSP}Stuff`;
    writeFile(join(vault, stored, 'keep.md'));
    const storedPath = answering(
      new Map([
        ['Private Stuff', `${vault}/${stored}`],
        ['Private Stuff/keep.md', `${vault}/${stored}/keep.md`],
      ]),
      vault,
    );
    const port = createNodeRealPath(vault, storedPath);
    expect(port.locate(`${port.vaultRoot}/Private Stuff/keep.md`)).toStrictEqual(real(`${port.vaultRoot}/${stored}/keep.md`));
    expect(port.locate(`${port.vaultRoot}/Private Stuff`)).toStrictEqual(real(`${port.vaultRoot}/${stored}`));
    const plain = createNodeRealPath(vault, joining(vault));
    expect(plain.locate(`${plain.vaultRoot}/Private Stuff/keep.md`)).toStrictEqual(ABSENT);
    expect(plain.locate(`${plain.vaultRoot}/Private Stuff`)).toStrictEqual(ABSENT);
  });

  it('stored name with a no-break space that is a link to a folder outside the vault: the answer is real with the outside path', () => {
    const { vault, outside } = makeArea();
    const stored = `Private${NBSP}Stuff`;
    writeFile(join(outside, 'kept', 'keep.md'));
    symlinkSync(join(outside, 'kept'), join(vault, stored));
    const storedPath = answering(
      new Map([
        ['Private Stuff', `${vault}/${stored}`],
        ['Private Stuff/keep.md', `${vault}/${stored}/keep.md`],
      ]),
      vault,
    );
    const port = createNodeRealPath(vault, storedPath);
    const outsideFolder = realpathSync.native(join(outside, 'kept'));
    expect(port.locate(`${port.vaultRoot}/Private Stuff/keep.md`)).toStrictEqual(real(`${outsideFolder}/keep.md`));
    expect(port.locate(`${port.vaultRoot}/Private Stuff`)).toStrictEqual(real(outsideFolder));
  });

  it('stored name in the other Unicode form: a decomposed file asked about in composed form is real with the stored path, whatever the volume does with forms', () => {
    const { vault } = makeArea();
    writeFile(join(vault, `${CAFE_DECOMPOSED}.md`));
    const port = createNodeRealPath(vault, answering(new Map([[`${CAFE_COMPOSED}.md`, `${vault}/${CAFE_DECOMPOSED}.md`]]), vault));
    expect(port.locate(`${port.vaultRoot}/${CAFE_COMPOSED}.md`)).toStrictEqual(real(`${port.vaultRoot}/${CAFE_DECOMPOSED}.md`));
  });

  it('storedPath is not asked when something is at the path: an existing file is real and a link whose target is missing is unresolved', () => {
    const { vault, outside } = makeArea();
    writeFile(join(vault, 'a.md'));
    symlinkSync(join(outside, 'missing.md'), join(vault, 'gone.md'));
    const port = createNodeRealPath(vault, throwing);
    expect(port.locate(`${port.vaultRoot}/a.md`)).toStrictEqual(real(`${port.vaultRoot}/a.md`));
    expect(port.locate(`${port.vaultRoot}/gone.md`)).toStrictEqual(UNRESOLVED);
  });

  it('storedPath is asked when nothing is at the path, and when it throws locate throws', () => {
    const { vault } = makeArea();
    const port = createNodeRealPath(vault, throwing);
    expect(() => port.locate(`${port.vaultRoot}/new.md`)).toThrow(new Error('storedPath was asked.'));
  });

  it('gives storedPath the rest of a path under vaultRoot, and asks it once', () => {
    const { vault } = makeArea();
    const { storedPath, asked } = recording(vault);
    const port = createNodeRealPath(vault, storedPath);
    expect(port.locate(`${port.vaultRoot}/Notes/new.md`)).toStrictEqual(ABSENT);
    expect(asked).toStrictEqual(['Notes/new.md']);
  });

  it('nothing at the stored path either is absent', () => {
    const { vault } = makeArea();
    const port = createNodeRealPath(vault, () => `${vault}/elsewhere.md`);
    expect(port.locate(`${port.vaultRoot}/new.md`)).toStrictEqual(ABSENT);
  });

  it('a storedPath that answers with a link whose target is missing gives unresolved', () => {
    const { vault, outside } = makeArea();
    symlinkSync(join(outside, 'missing.md'), join(vault, 'gone.md'));
    const port = createNodeRealPath(vault, () => `${vault}/gone.md`);
    expect(port.locate(`${port.vaultRoot}/new.md`)).toStrictEqual(UNRESOLVED);
  });

  it('a path that does not lie under vaultRoot is never given to storedPath', () => {
    const { vault } = makeArea();
    const { storedPath, asked } = recording(vault);
    const port = createNodeRealPath(vault, storedPath);
    expect(port.locate(`${port.vaultRoot}-beside/new.md`)).toStrictEqual(ABSENT);
    expect(port.locate(`${dirname(port.vaultRoot)}/other/new.md`)).toStrictEqual(ABSENT);
    expect(asked).toStrictEqual([]);
  });
});

describe('createNodeRealPath: vaultRoot', () => {
  it('equals realpathSync.native of the base path', () => {
    const { vault } = makeArea();
    expect(createNodeRealPath(vault, joining(vault)).vaultRoot).toBe(realpathSync.native(vault));
  });

  it('differs from the base path when the base path goes through a link', () => {
    const { vault, base } = makeArea();
    const through = join(base, 'through');
    symlinkSync(vault, through);
    const port = createNodeRealPath(through, joining(through));
    expect(port.vaultRoot).toBe(realpathSync.native(vault));
    expect(port.vaultRoot).not.toBe(through);
  });

  it('has no / at its end, also when the base path is given with one', () => {
    const { vault } = makeArea();
    const port = createNodeRealPath(`${vault}/`, joining(vault));
    expect(port.vaultRoot).toBe(realpathSync.native(vault));
    expect(port.vaultRoot.endsWith('/')).toBe(false);
  });

  it('is the empty string, not /, for a base path of /', () => {
    expect(createNodeRealPath('/', joining('')).vaultRoot).toBe('');
  });
});

describe('createNodeRealPath: locate', () => {
  it('gives a file as real with its real path, with / between its segments', () => {
    const { vault } = makeArea();
    writeFile(join(vault, 'Notes', 'Sub', 'a.md'));
    const port = createNodeRealPath(vault, joining(vault));
    const location = port.locate(`${port.vaultRoot}/Notes/Sub/a.md`);
    expect(location).toStrictEqual(real(`${port.vaultRoot}/Notes/Sub/a.md`));
    expect(location.kind === 'real' && !location.path.includes('\\') && !location.path.includes('//')).toBe(true);
  });

  it('gives a path with nothing behind it as absent', () => {
    const { vault } = makeArea();
    const port = createNodeRealPath(vault, joining(vault));
    expect(port.locate(`${port.vaultRoot}/new.md`)).toStrictEqual(ABSENT);
  });

  it('gives a path beneath a regular file as absent', () => {
    const { vault } = makeArea();
    writeFile(join(vault, 'a.md'));
    const port = createNodeRealPath(vault, joining(vault));
    expect(port.locate(`${port.vaultRoot}/a.md/x.md`)).toStrictEqual(ABSENT);
  });

  it('gives a link to a folder outside the vault as real with the outside path, for the link itself and for a file beneath it', () => {
    const { vault, outside } = makeArea();
    writeFile(join(outside, 'linked', 'c.md'));
    symlinkSync(join(outside, 'linked'), join(vault, 'Linked'));
    const port = createNodeRealPath(vault, joining(vault));
    const target = realpathSync.native(join(outside, 'linked'));
    expect(port.locate(`${port.vaultRoot}/Linked`)).toStrictEqual(real(target));
    expect(port.locate(`${port.vaultRoot}/Linked/c.md`)).toStrictEqual(real(`${target}/c.md`));
  });

  it('gives a link whose target is missing as unresolved, and a path beneath it as absent', () => {
    const { vault, outside } = makeArea();
    symlinkSync(join(outside, 'nowhere'), join(vault, 'gone'));
    const port = createNodeRealPath(vault, joining(vault));
    expect(port.locate(`${port.vaultRoot}/gone`)).toStrictEqual(UNRESOLVED);
    expect(port.locate(`${port.vaultRoot}/gone/x.md`)).toStrictEqual(ABSENT);
  });

  it('gives two links that point at each other as unresolved', () => {
    const { vault } = makeArea();
    symlinkSync(join(vault, 'loop2'), join(vault, 'loop'));
    symlinkSync(join(vault, 'loop'), join(vault, 'loop2'));
    const port = createNodeRealPath(vault, joining(vault));
    expect(port.locate(`${port.vaultRoot}/loop`)).toStrictEqual(UNRESOLVED);
    expect(port.locate(`${port.vaultRoot}/loop/x.md`)).toStrictEqual(UNRESOLVED);
  });

  it('gives the stored spelling: mixed.md is real and ends in Mixed.md on a volume that ignores case, and absent on one that does not', () => {
    const { vault } = makeArea();
    const caseIgnored = ignoresCase(vault);
    const port = createNodeRealPath(vault, joining(vault));
    const expected = caseIgnored ? real(`${port.vaultRoot}/Mixed.md`) : ABSENT;
    expect(port.locate(`${port.vaultRoot}/mixed.md`)).toStrictEqual(expected);
  });

  it('gives the stored Unicode form: a decomposed file asked about in composed form, where it is found, comes back in its stored form', () => {
    const { vault } = makeArea();
    writeFile(join(vault, `${CAFE_DECOMPOSED}.md`));
    const formIgnored = existsSync(join(vault, `${CAFE_COMPOSED}.md`));
    const port = createNodeRealPath(vault, joining(vault));
    const expected = formIgnored ? real(`${port.vaultRoot}/${CAFE_DECOMPOSED}.md`) : ABSENT;
    expect(port.locate(`${port.vaultRoot}/${CAFE_COMPOSED}.md`)).toStrictEqual(expected);
  });

  it('folds a long s: AGENT, U+017F, .md is real and ends in AGENTS.md on a volume that ignores case', () => {
    const { vault } = makeArea();
    const caseIgnored = ignoresCase(vault);
    writeFile(join(vault, 'AGENTS.md'));
    const port = createNodeRealPath(vault, joining(vault));
    const expected = caseIgnored ? real(`${port.vaultRoot}/AGENTS.md`) : ABSENT;
    expect(port.locate(`${port.vaultRoot}/AGENT${LONG_S}.md`)).toStrictEqual(expected);
  });
});

const buildListedVault = (vault: string, outside: string): void => {
  writeFile(join(vault, 'note.md'));
  writeFile(join(vault, 'Folder', 'inside.md'));
  writeFile(join(vault, 'Sub', 'Deeper', 'x.md'));
  writeFile(join(vault, 'Notes', 'guide.md'));
  writeFile(join(outside, 'target.md'));
  symlinkSync(join(vault, 'note.md'), join(vault, 'note-link.md'));
  symlinkSync(join(vault, 'Folder'), join(vault, 'FolderLink'));
  symlinkSync(join(outside, 'missing.md'), join(vault, 'gone.md'));
  symlinkSync(join(outside, 'target.md'), join(vault, 'Sub', 'Deeper', 'sub-link.md'));
  mkdirSync(join(vault, '.claude'));
  symlinkSync(join(vault, 'Notes', 'guide.md'), join(vault, '.claude', 'CLAUDE.md'));
  symlinkSync(join(vault, 'loop2'), join(vault, 'loop'));
  symlinkSync(join(vault, 'loop'), join(vault, 'loop2'));
  symlinkSync(join(outside, 'target.md'), join(vault, 'Folder', 'inner-link.md'));
};

const LISTED = ['.claude/CLAUDE.md', 'Folder/inner-link.md', 'FolderLink', 'Sub/Deeper/sub-link.md', 'gone.md', 'loop', 'loop2', 'note-link.md'];

describe('createNodeRealPath: listedPaths', () => {
  it('lists exactly the links that lie in real folders of the vault, each once at its own path, and no note or folder', () => {
    const { vault, outside } = makeArea();
    buildListedVault(vault, outside);
    const port = createNodeRealPath(vault, throwing);
    expect([...port.listedPaths()].sort()).toStrictEqual(LISTED);
  });

  it('lists a link made after one call in the answer of the next call', () => {
    const { vault, outside } = makeArea();
    buildListedVault(vault, outside);
    const port = createNodeRealPath(vault, throwing);
    expect([...port.listedPaths()].sort()).toStrictEqual(LISTED);
    symlinkSync(join(vault, 'note.md'), join(vault, 'Notes', 'later.md'));
    expect([...port.listedPaths()].sort()).toStrictEqual([...LISTED, 'Notes/later.md'].sort());
  });

  it.skipIf(isSuperuser)('passes over a folder that cannot be read and still lists the links elsewhere', () => {
    const { vault, outside } = makeArea();
    buildListedVault(vault, outside);
    const locked = join(vault, 'Locked');
    writeFile(join(locked, 'hidden.md'));
    symlinkSync(join(vault, 'note.md'), join(locked, 'locked-link.md'));
    chmodSync(locked, 0o000);
    try {
      const port = createNodeRealPath(vault, throwing);
      expect([...port.listedPaths()].sort()).toStrictEqual(LISTED);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it('gives a link whose name is stored in decomposed form in decomposed form', () => {
    const { vault } = makeArea();
    writeFile(join(vault, 'note.md'));
    symlinkSync(join(vault, 'note.md'), join(vault, `${CAFE_DECOMPOSED}.md`));
    const port = createNodeRealPath(vault, throwing);
    expect(port.listedPaths()).toStrictEqual([`${CAFE_DECOMPOSED}.md`]);
  });
});
