import { describe, expect, it } from 'vitest';
import type { SettingsList } from '../../src/plugin/settings';
import { LEVEL_SENTENCES, clientConfig, notesUnder, notesUnderLessonsFolder } from '../../src/plugin/settingsText';
import type { ListNote } from '../../src/plugin/settingsText';

const CONTEXT = { configDir: '.obsidian', folderPaths: ['Shared', 'Shared/Team'] };
const NO_EFFECT = 'These entries have no effect:';
const LINK_ONLY = 'These entries match no note or folder that can be changed, so each protects only what a link spelled that way leads to:';
const NO_FOLDER = 'The vault has no folder spelled exactly like these entries:';
const LINKS_PROTECT =
  'A protected name or path that is a link also protects what the link leads to. A file that an instruction file only names or imports is not protected until it is listed here.';

type Row = { readonly name: string; readonly list: SettingsList; readonly entries: readonly string[]; readonly notes: readonly ListNote[] };

const ROWS: readonly Row[] = [
  { name: 'protected names that can match', list: 'protectedNames', entries: ['CLAUDE.md'], notes: [] },
  { name: 'a protected name that cannot match', list: 'protectedNames', entries: ['CLAUDE.md', 'a\\b.md'], notes: [{ text: LINK_ONLY, entries: ['a\\b.md'] }] },
  { name: 'no protected paths', list: 'protectedPaths', entries: [], notes: [{ text: LINKS_PROTECT, entries: [] }] },
  {
    name: 'a protected path in a hidden folder',
    list: 'protectedPaths',
    entries: ['Private', '.claude/CLAUDE.md'],
    notes: [
      { text: LINKS_PROTECT, entries: [] },
      { text: LINK_ONLY, entries: ['.claude/CLAUDE.md'] },
    ],
  },
  { name: 'a protected path in the config folder of the vault', list: 'protectedPaths', entries: ['.obsidian/x.md'], notes: [{ text: LINKS_PROTECT, entries: [] }, { text: LINK_ONLY, entries: ['.obsidian/x.md'] }] },
  { name: 'linked folders that the vault has', list: 'readableLinkedFolders', entries: ['Shared', 'Shared/Team'], notes: [] },
  { name: 'a linked folder in another spelling', list: 'readableLinkedFolders', entries: ['shared'], notes: [{ text: NO_FOLDER, entries: ['shared'] }] },
  {
    name: 'a linked folder that cannot match',
    list: 'readableLinkedFolders',
    entries: ['Shared', '../outside'],
    notes: [
      { text: NO_EFFECT, entries: ['../outside'] },
      { text: NO_FOLDER, entries: ['../outside'] },
    ],
  },
];

describe('the notes under a list', () => {
  it.each(ROWS)('are right for $name', ({ list, entries, notes }) => {
    expect(notesUnder(list, entries, CONTEXT)).toEqual(notes);
  });
});

describe('the notes under the lessons folder', () => {
  const NOT_ACCEPTED = 'This is not a folder Gatehouse accepts, so lessons are off.';
  const twin = (folder: string): string => `The vault has a folder spelled ${folder}. Type it exactly so, or the lessons kept there will not be found.`;
  const FOLDERS = ['Lessons', 'Brain', 'Brain/Lessons', 'Caf\u00e9', 'Two', 'two', `Odd${String.fromCodePoint(0x202e)}`];

  it.each([
    { name: 'nothing', text: '', accepted: false, notes: [] },
    { name: 'blanks', text: '  ', accepted: false, notes: [] },
    { name: 'a folder that is there', text: 'Lessons', accepted: true, notes: [] },
    { name: 'a folder that is there, with a slash and a space at its end', text: ' Brain/Lessons/ ', accepted: true, notes: [] },
    { name: 'a folder that is there, in another Unicode form', text: 'Cafe\u0301', accepted: true, notes: [] },
    { name: 'a folder that is there and has a near twin', text: 'two', accepted: true, notes: [] },
    { name: 'a folder that does not exist yet', text: 'Learned', accepted: true, notes: [] },
    { name: 'a folder whose name only begins the same', text: 'lesson', accepted: true, notes: [] },
    { name: 'a folder that is not accepted', text: '../up', accepted: false, notes: [NOT_ACCEPTED] },
    { name: 'a slash alone', text: '/', accepted: false, notes: [NOT_ACCEPTED] },
    { name: 'one that is not accepted and has a near twin', text: 'lessons', accepted: false, notes: [NOT_ACCEPTED] },
    { name: 'another case', text: 'lessons', accepted: true, notes: [twin('Lessons')] },
    { name: 'another case in a folder above', text: 'brain/Lessons/', accepted: true, notes: [twin('Brain/Lessons')] },
    { name: 'an invisible character', text: 'Les\u200bsons', accepted: true, notes: [twin('Lessons')] },
    { name: 'a twin that holds a hidden character', text: 'odd', accepted: true, notes: [twin('Odd<U+202E>')] },
  ])('are right for $name', ({ text, accepted, notes }) => {
    expect(notesUnderLessonsFolder(text, accepted, FOLDERS)).toEqual(notes.map((note) => ({ text: note, entries: [] })));
  });
});

describe('the sentences on the levels', () => {
  it('are one for each level', () => {
    const sentences = Object.values(LEVEL_SENTENCES);
    expect(sentences.every((sentence) => /^[A-Z][^.]+\.$/u.test(sentence))).toBe(true);
    expect(new Set(sentences).size).toBe(3);
  });
});

describe('the block for other clients', () => {
  it('is JSON that holds both paths as they are', () => {
    const launcher = '/home/a "b"/launcher.js';
    const vault = `/home/c\\d $HOME 'e'`;
    expect(JSON.parse(clientConfig(launcher, vault))).toEqual({ mcpServers: { gatehouse: { command: 'node', args: [launcher, '--vault', vault] } } });
  });
});
