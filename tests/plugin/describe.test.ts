import { describe, expect, it } from 'vitest';
import type { RequestEvent } from '../../src/core/events';
import { describeRequest, describeResult, visible } from '../../src/plugin/describe';
import { requestEvent, resultEvent } from './liveEvents';

const RIGHT_TO_LEFT_OVERRIDE = String.fromCodePoint(0x202e);

type Row = { readonly method: RequestEvent['method']; readonly path: string | null; readonly request: string; readonly result: string };

const PATH = 'Notes/a.md';
const ROWS: readonly Row[] = [
  { method: 'vault.info', path: null, request: 'looking at the vault', result: 'looked at the vault' },
  { method: 'notes.list', path: null, request: 'listing notes', result: 'listed notes' },
  { method: 'notes.search', path: null, request: 'searching', result: 'searched' },
  { method: 'notes.read', path: PATH, request: 'reading Notes/a.md', result: 'read Notes/a.md' },
  { method: 'notes.open', path: PATH, request: 'opening Notes/a.md', result: 'opened Notes/a.md' },
  { method: 'notes.create', path: PATH, request: 'creating Notes/a.md', result: 'created Notes/a.md' },
  { method: 'notes.append', path: PATH, request: 'adding to Notes/a.md', result: 'added to Notes/a.md' },
  { method: 'notes.insertAfterHeading', path: PATH, request: 'adding under "State" in Notes/a.md', result: 'added to Notes/a.md' },
  { method: 'notes.replace', path: PATH, request: 'changing Notes/a.md', result: 'changed Notes/a.md' },
  { method: 'notes.setProperty', path: PATH, request: 'setting a property on Notes/a.md', result: 'set a property on Notes/a.md' },
  { method: 'changes.list', path: null, request: 'listing changes', result: 'listed changes' },
  { method: 'changes.undo', path: PATH, request: 'undoing a change', result: 'undid a change to Notes/a.md' },
  { method: 'lessons.recall', path: null, request: 'recalling lessons', result: 'recalled lessons' },
  { method: 'lessons.remember', path: 'Lessons/a.md', request: 'writing a lesson Lessons/a.md', result: 'wrote a lesson Lessons/a.md' },
  { method: 'lessons.mark', path: 'Lessons/a.md', request: 'marking a lesson Lessons/a.md', result: 'marked a lesson Lessons/a.md' },
  { method: 'lessons.review', path: null, request: 'reviewing lessons', result: 'reviewed lessons' },
];

describe('the words for an event', () => {
  it.each(ROWS)('for $method are "$request" and "$result"', ({ method, path, request, result }) => {
    expect(describeRequest(requestEvent({ method, path, heading: 'State' }))).toBe(request);
    expect(describeResult(resultEvent({ method, path }))).toBe(result);
  });

  it('name the code of a refusal', () => {
    expect(describeResult(resultEvent({ ok: false, code: 'FORBIDDEN_PATH', path: null }))).toBe('was refused: FORBIDDEN_PATH');
  });

  it('say a note where there is no path', () => {
    expect(describeResult(resultEvent({ path: null }))).toBe('read a note');
    expect(describeRequest(requestEvent({ path: null }))).toBe('reading a note');
  });

  it('show a hidden character of a path or a heading as its code', () => {
    expect(describeResult(resultEvent({ path: `Notes/a${RIGHT_TO_LEFT_OVERRIDE}b.md` }))).toBe('read Notes/a<U+202E>b.md');
    const insert = requestEvent({ method: 'notes.insertAfterHeading', heading: `St${RIGHT_TO_LEFT_OVERRIDE}ate` });
    expect(describeRequest(insert)).toBe('adding under "St<U+202E>ate" in Notes/a.md');
  });
});

describe('a path with a character of no width', () => {
  it('does not show as the path of another note', () => {
    const path = `Notes/Plan${String.fromCodePoint(0x200b)}.md`;
    expect(describeResult(resultEvent({ method: 'notes.create', path }))).toBe('created Notes/Plan<U+200B>.md');
  });
});

describe('visible', () => {
  it.each([
    [0x202e, '<U+202E>'],
    [0x2066, '<U+2066>'],
    [0x0a, '<U+000A>'],
    [0x2028, '<U+2028>'],
    [0x61c, '<U+061C>'],
    [0x200b, '<U+200B>'],
    [0x200c, '<U+200C>'],
    [0x200d, '<U+200D>'],
    [0x2060, '<U+2060>'],
    [0xad, '<U+00AD>'],
    [0xfeff, '<U+FEFF>'],
    [0x180e, '<U+180E>'],
  ])('writes the character %i as %s', (code, shown) => {
    expect(visible(`a${String.fromCodePoint(code)}b`)).toBe(`a${shown}b`);
  });

  it('leaves a gear with its variation selector as it is', () => {
    const gear = String.fromCodePoint(0x2699, 0xfe0f);
    expect(visible(gear)).toBe(gear);
  });

  it.each([
    ['three emoji joined into one', String.fromCodePoint(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467)],
    ['a joined emoji with a skin tone', String.fromCodePoint(0x1f469, 0x1f3fd, 0x200d, 0x1f4bb)],
    ['a joined emoji with a variation selector', String.fromCodePoint(0x2764, 0xfe0f, 0x200d, 0x1f525)],
  ])('leaves %s as it is', (_name, text) => {
    expect(visible(text)).toBe(text);
  });

  it('shows a family emoji in the name of a note whole', () => {
    const path = `Notes/${String.fromCodePoint(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467)}.md`;
    expect(describeResult(resultEvent({ method: 'notes.create', path }))).toBe(`created ${path}`);
  });

  it.each([
    ['before a full stop', ['Plan', '.md']],
    ['between letters', ['a', 'b']],
    ['between digits', ['1', '2']],
    ['at the start, before an emoji', ['', String.fromCodePoint(0x1f467)]],
    ['at the end, after an emoji', [String.fromCodePoint(0x1f467), '']],
    ['between an emoji and a letter', [String.fromCodePoint(0x1f467), 'a']],
    ['between a letter and an emoji', ['a', String.fromCodePoint(0x1f467)]],
    ['between a letter with a variation selector and an emoji', [`a${String.fromCodePoint(0xfe0f)}`, String.fromCodePoint(0x1f467)]],
  ])('writes a joiner %s as a code', (_name, around) => {
    expect(visible(around.join(String.fromCodePoint(0x200d)))).toBe(around.join('<U+200D>'));
  });

  it('writes each of two joiners in a row between emoji as a code', () => {
    const child = String.fromCodePoint(0x1f467);
    expect(visible(`${child}${String.fromCodePoint(0x200d, 0x200d)}${child}`)).toBe(`${child}<U+200D><U+200D>${child}`);
  });
});
