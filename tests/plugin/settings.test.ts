import { describe, expect, it } from 'vitest';
import { DEFAULT_PROTECTED_NAMES } from '../../src/core/pathPolicy';
import type { PathPolicyConfig } from '../../src/core/pathPolicy';
import { DEFAULT_SETTINGS, acceptedLessonsFolder, entriesThatCannotMatch, parseAdopted, parseList, parseSettings, unmatchedFolders } from '../../src/plugin/settings';
import type { GatehouseSettings } from '../../src/plugin/settings';
import { LIMITS } from '../../src/shared/protocol';
import { createFakeRealPath } from '../core/fakeRealPath';

const NBSP = String.fromCodePoint(0xa0);
const NNBSP = String.fromCodePoint(0x202f);
const BOM = String.fromCodePoint(0xfeff);
const COMBINING_ACUTE = String.fromCodePoint(0x301);
const E_ACUTE = String.fromCodePoint(0xe9);

describe('DEFAULT_SETTINGS', () => {
  it('is level off, the default protected names and two empty lists, and the folder Lessons', () => {
    const expected: GatehouseSettings = { level: 'off', protectedNames: DEFAULT_PROTECTED_NAMES, protectedPaths: [], readableLinkedFolders: [], lessonsFolder: 'Lessons' };
    expect(DEFAULT_SETTINGS).toStrictEqual(expected);
  });
});

describe('parseSettings', () => {
  it.each([
    { name: 'undefined', stored: undefined },
    { name: "'x'", stored: 'x' },
    { name: '{}', stored: {} },
  ])('gives DEFAULT_SETTINGS for $name', ({ stored }) => {
    expect(parseSettings(stored)).toStrictEqual(DEFAULT_SETTINGS);
  });

  it.each([{ level: 'control' }, { level: 'EDIT' }, { level: 7 }])('turns a stored level of $level into off', ({ level }) => {
    expect(parseSettings({ level })).toStrictEqual(DEFAULT_SETTINGS);
  });

  it.each([
    { name: 'a string', protectedNames: 'AGENTS.md' },
    { name: 'a list holding a number', protectedNames: ['AGENTS.md', 7] },
    { name: 'null', protectedNames: null },
    { name: 'an object', protectedNames: { 0: 'AGENTS.md' } },
  ])('gives the default protected names for a protectedNames that is $name', ({ protectedNames }) => {
    expect(parseSettings({ level: 'read', protectedNames })).toStrictEqual({ ...DEFAULT_SETTINGS, level: 'read' });
  });

  it('keeps every valid field', () => {
    const stored: GatehouseSettings = {
      level: 'edit',
      protectedNames: ['RULES.md'],
      protectedPaths: ['Private', 'Journal/today.md'],
      readableLinkedFolders: ['Linked'],
      lessonsFolder: 'Brain/Lessons',
    };
    expect(parseSettings(stored)).toStrictEqual(stored);
  });

  it.each(['off', 'read', 'edit'] as const)('keeps the level %s', (level) => {
    expect(parseSettings({ level }).level).toBe(level);
  });

  it('trims every entry of the three lists, no-break spaces and a byte order mark included, and drops an entry left empty', () => {
    const stored = {
      protectedNames: [' AGENTS.md', `CLAUDE.md${NBSP}`, '  ', `${BOM}GEMINI.md`],
      protectedPaths: [`${NNBSP}Private `, ''],
      readableLinkedFolders: [` Linked${NBSP}`],
    };
    expect(parseSettings(stored)).toStrictEqual({
      level: 'off',
      protectedNames: ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'],
      protectedPaths: ['Private'],
      readableLinkedFolders: ['Linked'],
      lessonsFolder: 'Lessons',
    });
  });

  it('turns a stored protectedNames of one blank entry into the empty list, not the default', () => {
    expect(parseSettings({ protectedNames: ['  '] })).toStrictEqual({ ...DEFAULT_SETTINGS, protectedNames: [] });
  });
});

describe('the stored set of adopted lessons', () => {
  it.each([
    { name: 'nothing is stored', stored: null, adopted: [] },
    { name: 'the list is missing', stored: {}, adopted: [] },
    { name: 'it is not a list', stored: { adoptedLessons: 'Lessons/a.md' }, adopted: [] },
    { name: 'some entries are not strings', stored: { adoptedLessons: ['Lessons/a.md', 7, null, ['x'], 'Lessons/b.md'] }, adopted: ['Lessons/a.md', 'Lessons/b.md'] },
  ])('is $adopted when $name', ({ stored, adopted }) => {
    expect(parseAdopted(stored)).toEqual(adopted);
  });

  it('is cut at the limit', () => {
    const paths = Array.from({ length: LIMITS.adoptedLessons + 1 }, (_entry, index) => `Lessons/${index}.md`);
    expect(parseAdopted({ adoptedLessons: [1, ...paths] })).toEqual(paths.slice(0, LIMITS.adoptedLessons));
  });
});

describe('the lessons folder', () => {
  it.each([
    { stored: ` Brain/Lessons${NBSP}`, lessonsFolder: 'Brain/Lessons' },
    { stored: ' Brain/Lessons/ // ', lessonsFolder: 'Brain/Lessons' },
    { stored: '/Lessons', lessonsFolder: 'Lessons' },
    { stored: ' / /Brain/Lessons', lessonsFolder: 'Brain/Lessons' },
    { stored: '/', lessonsFolder: '' },
    { stored: '', lessonsFolder: '' },
    { stored: '  ', lessonsFolder: '' },
    { stored: 7, lessonsFolder: 'Lessons' },
    { stored: null, lessonsFolder: 'Lessons' },
  ])('is read from $stored as "$lessonsFolder"', ({ stored, lessonsFolder }) => {
    expect(parseSettings({ lessonsFolder: stored })).toStrictEqual({ ...DEFAULT_SETTINGS, lessonsFolder });
  });

  it.each([
    { folder: 'Lessons', accepted: 'Lessons' },
    { folder: 'Not/There yet', accepted: 'Not/There yet' },
    { folder: '', accepted: null },
    { folder: '../up', accepted: null },
    { folder: '.obsidian', accepted: null },
    { folder: 'Lessons/', accepted: null },
    { folder: 'Outside', accepted: null },
  ])('is $accepted for "$folder" once the policy has judged it', ({ folder, accepted }) => {
    const policy: PathPolicyConfig = { configDir: '.obsidian', protectedNames: [], protectedPaths: [], readableLinkedFolders: [] };
    const fs = createFakeRealPath({ root: '/vault', files: ['/vault/Lessons/a.md'], links: { '/vault/Outside': '/elsewhere' } });
    expect(acceptedLessonsFolder(folder, policy, fs)).toBe(accepted);
  });
});

describe('parseList', () => {
  it('splits on line breaks only, trims each line and drops empty ones', () => {
    expect(parseList('a, b\n\n c \r\nd')).toStrictEqual(['a, b', 'c', 'd']);
  });

  it('trims no-break spaces at either end and keeps one inside an entry', () => {
    expect(parseList(`${NBSP}AGENTS.md${NNBSP}\n My${NBSP}Notes `)).toStrictEqual(['AGENTS.md', `My${NBSP}Notes`]);
  });
});

describe('entriesThatCannotMatch', () => {
  it('names the protected paths that no path gets past the other rules for', () => {
    const entries = ['Private', 'Private/', '/Private', 'a\\b', './a.md', '../x', '/', 'Notes/CLAUDE.md', 'Private.', 'Private ', '.git', 'Journal/today.md', '~/x'];
    expect(entriesThatCannotMatch(entries, 'protectedPaths', '.obsidian')).toStrictEqual([
      'a\\b',
      './a.md',
      '../x',
      '/',
      'Private.',
      'Private ',
      '.git',
      '~/x',
    ]);
  });

  it('names the protected names that no path gets past the other rules for', () => {
    const entries = ['AGENTS.md', 'agents.MD', 'Sub/b.md', 'AGENTS.md ', 'Templates', './AGENTS.md', '.env.md', 'notes.txt', ''];
    expect(entriesThatCannotMatch(entries, 'protectedNames', '.obsidian')).toStrictEqual([
      'AGENTS.md ',
      'Templates',
      './AGENTS.md',
      '.env.md',
      'notes.txt',
      '',
    ]);
  });

  it('names the linked folders that no path gets past the other rules for', () => {
    const entries = ['Linked', 'Linked/inner', '.linked', 'Linked.', '../up', 'a\\b'];
    expect(entriesThatCannotMatch(entries, 'readableLinkedFolders', '.obsidian')).toStrictEqual(['.linked', 'Linked.', '../up', 'a\\b']);
  });

  it('names the protected paths inside the configuration folder config', () => {
    expect(entriesThatCannotMatch(['config/x.md', 'Config/x.md', 'Notes/config/x.md'], 'protectedPaths', 'config')).toStrictEqual([
      'config/x.md',
      'Config/x.md',
    ]);
  });

  it('probes a protected path with its no-break space read as a space, and names one that begins with file:', () => {
    expect(entriesThatCannotMatch([`Private${NBSP}Stuff`, 'file:x'], 'protectedPaths', '.obsidian')).toStrictEqual(['file:x']);
  });

  it('probes a protected name with its narrow no-break space read as a space', () => {
    expect(entriesThatCannotMatch([`Agent${NNBSP}Rules.md`], 'protectedNames', '.obsidian')).toStrictEqual([]);
  });

  it('names a linked folder with a no-break space and one that is file:', () => {
    expect(entriesThatCannotMatch([`Linked${NBSP}Folder`, 'file:'], 'readableLinkedFolders', '.obsidian')).toStrictEqual([
      `Linked${NBSP}Folder`,
      'file:',
    ]);
  });
});

describe('unmatchedFolders', () => {
  it('names the entries with no folder of the same segments, comparing in NFC with case kept', () => {
    const entries = ['Linked', 'Linked/', 'linked', 'Missing', `Caf${E_ACUTE}`];
    expect(unmatchedFolders(entries, ['Linked', `Cafe${COMBINING_ACUTE}`, 'Notes'])).toStrictEqual(['linked', 'Missing']);
  });
});
