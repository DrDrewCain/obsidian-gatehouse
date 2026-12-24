import { describe, expect, it } from 'vitest';
import type { RequestEvent } from '../../src/core/events';
import { describeRequest, describeResult, visible } from '../../src/plugin/describe';
import { ERROR_CODES } from '../../src/shared/protocol';
import type { ErrorCode } from '../../src/shared/protocol';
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

const REASONS: Readonly<Record<ErrorCode, string>> = {
  BAD_REQUEST: 'Gatehouse could not make sense of the request',
  UNAUTHORIZED: 'the agent has not shown that it may connect',
  LEVEL_TOO_LOW: 'the level you have set does not allow it',
  FORBIDDEN_PATH: 'agents may not do that at that path',
  NOT_FOUND: 'what it was looking for is not there',
  ALREADY_EXISTS: 'there is already something at that path',
  CONFLICT: 'it was already done or does not fit the note as it stands',
  TOO_LARGE: 'there was too much text',
  RATE_LIMITED: 'there were too many requests at once',
  INTERNAL: 'something went wrong inside Gatehouse',
};

const ATTEMPTS: readonly (readonly [RequestEvent['method'], string])[] = [
  ['vault.info', 'tried to look at the vault'],
  ['notes.list', 'tried to list notes'],
  ['notes.search', 'tried to search'],
  ['notes.read', 'tried to read a note'],
  ['notes.open', 'tried to open a note'],
  ['notes.create', 'tried to create a note'],
  ['notes.append', 'tried to add to a note'],
  ['notes.insertAfterHeading', 'tried to add to a note'],
  ['notes.replace', 'tried to change a note'],
  ['notes.setProperty', 'tried to set a property on a note'],
  ['changes.list', 'tried to list changes'],
  ['changes.undo', 'tried to undo a change'],
  ['lessons.recall', 'tried to recall lessons'],
  ['lessons.remember', 'tried to write a lesson'],
  ['lessons.mark', 'tried to mark a lesson'],
  ['lessons.review', 'tried to review lessons'],
];

describe('the words for a refusal', () => {
  it.each(ERROR_CODES)('give the reason for %s without the code', (code) => {
    const text = describeResult(resultEvent({ ok: false, code }));
    expect(text).toBe(`tried to read a note: refused, ${REASONS[code]}`);
    expect(text).not.toContain(code);
    expect(text).not.toMatch(/[-\u2013\u2014!]/u);
  });

  it.each(ATTEMPTS)('say for %s that it "%s"', (method, attempt) => {
    expect(describeResult(resultEvent({ ok: false, code: 'NOT_FOUND', method }))).toBe(`${attempt}: refused, ${REASONS.NOT_FOUND}`);
  });

  it('say that a lesson was already marked', () => {
    expect(describeResult(resultEvent({ ok: false, code: 'CONFLICT', method: 'lessons.mark' }))).toBe(
      'tried to mark a lesson: refused, it was already marked or does not fit the note as it stands',
    );
  });

  it('are the same with a path and without one', () => {
    const refused = { ok: false, code: 'LEVEL_TOO_LOW' } as const;
    expect(describeResult(resultEvent({ ...refused, path: null }))).toBe(describeResult(resultEvent(refused)));
  });

  it('say so when Gatehouse does not know what was tried', () => {
    expect(describeResult(resultEvent({ ok: false, code: 'BAD_REQUEST', method: 'unknown', path: null }))).toBe('tried something Gatehouse does not know');
  });

  it('do not leave out the reason when no code came', () => {
    expect(describeResult(resultEvent({ ok: false, code: null }))).toBe(`tried to read a note: refused, ${REASONS.INTERNAL}`);
  });
});

describe('a path with a character of no width', () => {
  it('does not show as the path of another note', () => {
    const path = `Notes/Plan${String.fromCodePoint(0x200b)}.md`;
    expect(describeResult(resultEvent({ method: 'notes.create', path }))).toBe('created Notes/Plan<U+200B>.md');
  });
});

describe('a long path', () => {
  it('is shown to its 200th character, with how many more there are', () => {
    const path = `${'a'.repeat(200)}bcd.md`;
    expect(describeResult(resultEvent({ path }))).toBe(`read ${'a'.repeat(200)}\u2026 and 6 more`);
    expect(describeRequest(requestEvent({ path }))).toBe(`reading ${'a'.repeat(200)}\u2026 and 6 more`);
    expect(describeResult(resultEvent({ path: path.slice(0, 200) }))).toBe(`read ${'a'.repeat(200)}`);
  });

  it('is counted before its hidden characters are written as codes, and not cut inside a character', () => {
    const hidden = String.fromCodePoint(0x200b).repeat(201);
    expect(describeResult(resultEvent({ path: hidden }))).toBe(`read ${'<U+200B>'.repeat(200)}\u2026 and 1 more`);
    const child = String.fromCodePoint(0x1f467);
    expect(describeResult(resultEvent({ path: `${'a'.repeat(199)}${child}` }))).toBe(`read ${'a'.repeat(199)}\u2026 and 2 more`);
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
    [0x00, '<U+0000>'],
    [0x85, '<U+0085>'],
    [0x2029, '<U+2029>'],
    [0x2061, '<U+2061>'],
    [0x2064, '<U+2064>'],
    [0xfff9, '<U+FFF9>'],
    [0x1d173, '<U+1D173>'],
    [0xe0061, '<U+E0061>'],
    [0xa0, '<U+00A0>'],
    [0x1680, '<U+1680>'],
    [0x2003, '<U+2003>'],
    [0x202f, '<U+202F>'],
    [0x3000, '<U+3000>'],
    [0x34f, '<U+034F>'],
    [0x17b4, '<U+17B4>'],
    [0x17b5, '<U+17B5>'],
    [0x180b, '<U+180B>'],
    [0xfe00, '<U+FE00>'],
    [0xfe0f, '<U+FE0F>'],
    [0xe0100, '<U+E0100>'],
    [0x115f, '<U+115F>'],
    [0x1160, '<U+1160>'],
    [0x3164, '<U+3164>'],
    [0xffa0, '<U+FFA0>'],
    [0x2800, '<U+2800>'],
  ])('writes the character %i as %s', (code, shown) => {
    expect(visible(`a${String.fromCodePoint(code)}b`)).toBe(`a${shown}b`);
  });

  it('writes a variation selector as a code after an emoji that has one', () => {
    const gear = String.fromCodePoint(0x2699, 0xfe0f);
    expect(visible(`${gear}${String.fromCodePoint(0xfe0f, 0xfe0e)}`)).toBe(`${gear}<U+FE0F><U+FE0E>`);
  });

  it.each([
    { text: ' a', shown: '<U+0020>a' },
    { text: 'a ', shown: 'a<U+0020>' },
    { text: 'a   b', shown: 'a <U+0020><U+0020>b' },
    { text: ' ', shown: '<U+0020>' },
    { text: '  ', shown: '<U+0020><U+0020>' },
    { text: 'a b c.md', shown: 'a b c.md' },
  ])('writes a plain space of "$text" as a code where it would not be seen', ({ text, shown }) => {
    expect(visible(text)).toBe(shown);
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
  ])('writes a joiner %s as a code', (_name, around) => {
    expect(visible(around.join(String.fromCodePoint(0x200d)))).toBe(around.join('<U+200D>'));
  });

  it('writes a variation selector and a joiner between a letter and an emoji as codes', () => {
    expect(visible(`a${String.fromCodePoint(0xfe0f, 0x200d, 0x1f467)}`)).toBe(`a<U+FE0F><U+200D>${String.fromCodePoint(0x1f467)}`);
  });

  it('writes each of two joiners in a row between emoji as a code', () => {
    const child = String.fromCodePoint(0x1f467);
    expect(visible(`${child}${String.fromCodePoint(0x200d, 0x200d)}${child}`)).toBe(`${child}<U+200D><U+200D>${child}`);
  });
});
