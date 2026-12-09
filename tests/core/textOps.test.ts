import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/core/hash';
import { appendText, findSection, insertAfterHeading, readSection, replaceOnce, truncateUtf8 } from '../../src/core/textOps';
import type { BridgeError, ErrorCode } from '../../src/shared/protocol';
import { LIMITS } from '../../src/shared/protocol';
import { ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';

const codeOf = <T>(result: Result<T, BridgeError>): ErrorCode | null => (result.ok ? null : result.error.code);

type Answer = { readonly value: string } | { readonly code: ErrorCode };

const SEED = 20_261_209;
const CASES = 5_000;
const ALPHABET = 'ab\n';
const WITHIN_MS = 2_000;
const HALF_NOTE = LIMITS.maxNoteBytes / 2;

const seeded = (seed: number): ((below: number) => number) => {
  let state = seed;
  return (below) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
};

const textOf = (next: (below: number) => number, length: number): string =>
  Array.from({ length }, () => ALPHABET.charAt(next(ALPHABET.length))).join('');

const answerOf = (result: Result<string, BridgeError>): Answer => (result.ok ? { value: result.value } : { code: result.error.code });

const referenceOf = (current: string, oldText: string): Answer => {
  const at = current.indexOf(oldText);
  if (at === -1) return { code: 'NOT_FOUND' };
  if (current.indexOf(oldText, at + 1) !== -1) return { code: 'CONFLICT' };
  return { value: `${current.slice(0, at)}X${current.slice(at + oldText.length)}` };
};

const timed = <T>(work: () => T): { readonly result: T; readonly took: number } => {
  const started = performance.now();
  const result = work();
  return { result, took: performance.now() - started };
};

const doc = '---\ntitle: # not a heading\n---\n# One\n\nalpha\n\n## Two\nbeta\n\n```\n## Fake\n```\n\n## Three ##\n\n# Four\n';

describe('sha256Hex', () => {
  it.each([
    { name: 'the empty string', text: '', hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
    { name: 'abc', text: 'abc', hash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
    { name: 'a composed e with acute, hashed as UTF-8', text: '\u00e9', hash: '4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c' },
    { name: 'text with a line break of two characters', text: 'h\u00e9llo\r\n', hash: 'c9f0d761d6738e2884e0c20ff19a2d5b58c62b09f663db0ad2c8eb280390c120' },
  ])('is the lowercase hexadecimal SHA-256 of $name', ({ text, hash }) => {
    expect(sha256Hex(text)).toBe(hash);
  });
});

describe('appendText', () => {
  it.each([
    { name: 'an empty note', current: '', addition: 'x', expected: 'x\n' },
    { name: 'a note without a final line break', current: 'a', addition: 'x', expected: 'a\nx\n' },
    { name: 'a note and an addition that both end with a line break', current: 'a\n', addition: 'x\n', expected: 'a\nx\n' },
    { name: 'a note with CRLF line breaks', current: 'a\r\n', addition: 'x\ny', expected: 'a\r\nx\r\ny\r\n' },
    { name: 'an addition with CRLF line breaks to a note with LF', current: 'a\n', addition: 'x\r\ny\r\n', expected: 'a\nx\ny\n' },
  ])('appends to $name', ({ current, addition, expected }) => {
    expect(appendText(current, addition)).toBe(expected);
  });
});

describe('findSection', () => {
  it('finds a heading by its text alone, with its level', () => {
    expect(findSection(doc, 'Two')).toEqual(ok({ start: 7, end: 14, level: 2 }));
  });

  it('finds a heading by its marks and its text', () => {
    expect(findSection(doc, '## Two')).toEqual(ok({ start: 7, end: 14, level: 2 }));
  });

  it('finds a heading with a closing run of marks', () => {
    expect(findSection(doc, 'Three')).toEqual(ok({ start: 14, end: 16, level: 2 }));
  });

  it('is NOT_FOUND when the marks give another level', () => {
    expect(codeOf(findSection(doc, '### Two'))).toBe('NOT_FOUND');
  });

  it('is NOT_FOUND for a heading inside a fenced code block', () => {
    expect(codeOf(findSection(doc, 'Fake'))).toBe('NOT_FOUND');
  });

  it('is NOT_FOUND for text inside the front matter', () => {
    expect(codeOf(findSection(doc, 'title: # not a heading'))).toBe('NOT_FOUND');
  });

  it('is NOT_FOUND when the text differs in letter case', () => {
    expect(codeOf(findSection(doc, 'two'))).toBe('NOT_FOUND');
  });

  it('is CONFLICT when two headings match', () => {
    expect(codeOf(findSection('## Same\na\n## Same\nb\n', 'Same'))).toBe('CONFLICT');
  });

  it('gives fixed messages that do not repeat the heading', () => {
    const missing = findSection(doc, 'zebra');
    const twice = findSection('# zebra\n# zebra\n', 'zebra');
    expect(missing.ok || missing.error.message.includes('zebra')).toBe(false);
    expect(twice.ok || twice.error.message.includes('zebra')).toBe(false);
  });

  it.each([
    { name: 'a heading indented by three spaces', current: '   # A\nx\n', heading: 'A', expected: { start: 0, end: 2, level: 1 } },
    { name: 'a heading whose marks are followed by a tab', current: '#\tA\nx\n', heading: 'A', expected: { start: 0, end: 2, level: 1 } },
    { name: 'a heading with spaces around its text', current: '#   A   \nx\n', heading: 'A', expected: { start: 0, end: 2, level: 1 } },
    { name: 'a request heading with spaces around it', current: '# A\nx\n', heading: '  A  ', expected: { start: 0, end: 2, level: 1 } },
    { name: 'a request heading with marks and a closing run', current: '## A ##\nx\n', heading: '## A ##', expected: { start: 0, end: 2, level: 2 } },
    { name: 'a heading whose last mark follows a letter', current: '# C#\nx\n', heading: 'C#', expected: { start: 0, end: 2, level: 1 } },
    { name: 'a section that runs to a heading of a higher level', current: '## A\nx\n# B\n', heading: 'A', expected: { start: 0, end: 2, level: 2 } },
    { name: 'a section that runs past deeper headings to the end', current: '# A\n## B\nx\n', heading: 'A', expected: { start: 0, end: 3, level: 1 } },
    { name: 'a heading after a closed tilde fence', current: '~~~\n# Hidden\n~~~\n# Shown\n', heading: 'Shown', expected: { start: 3, end: 4, level: 1 } },
    { name: 'a heading after a longer closing fence', current: '```\n# Hidden\n````\n# Shown\n', heading: 'Shown', expected: { start: 3, end: 4, level: 1 } },
    { name: 'a heading after a line of --- that is not the first line', current: 'x\n---\n# A\n---\n', heading: 'A', expected: { start: 2, end: 4, level: 1 } },
    { name: 'a heading after a line of two backticks, which opens no fence', current: '``\n# A\nx\n', heading: 'A', expected: { start: 1, end: 3, level: 1 } },
    { name: 'a heading after an unclosed ---', current: '---\n# A\nx\n', heading: 'A', expected: { start: 1, end: 3, level: 1 } },
    { name: 'a heading in a note with CRLF line breaks', current: '# A\r\nx\r\n# B\r\n', heading: 'A', expected: { start: 0, end: 2, level: 1 } },
  ])('finds $name', ({ current, heading, expected }) => {
    expect(findSection(current, heading)).toEqual(ok(expected));
  });

  it.each([
    { name: 'a line indented by four spaces', current: '    # A\n' },
    { name: 'marks with no space after them', current: '#A\n' },
    { name: 'seven marks', current: '####### A\n' },
    { name: 'a heading inside a tilde fence', current: '~~~\n# A\n~~~\n' },
    { name: 'a heading after a closing fence that is too short', current: '````\n```\n# A\n````\n' },
    { name: 'a heading after a closing fence of the other character', current: '```\n~~~\n# A\n```\n' },
    { name: 'a heading after a closing fence with text after it', current: '```\n``` x\n# A\n```\n' },
    { name: 'a heading inside a fence that never closes', current: '```\n# A\n' },
    { name: 'a heading-like line inside the front matter', current: '---\n# A\n---\n# B\n' },
    { name: 'the empty note', current: '' },
  ])('is NOT_FOUND for $name', ({ current }) => {
    expect(codeOf(findSection(current, 'A'))).toBe('NOT_FOUND');
  });

  const closedFences = [
    { name: 'a block in a list', document: '- item\n  ```\n  # Hidden\n  ```\n# Shown\n', shown: { start: 4, end: 5, level: 1 } },
    { name: 'a closer with spaces around it', document: '```\n# Hidden\n   ``` \t\n# Shown\n', shown: { start: 3, end: 4, level: 1 } },
    { name: 'a longer closer of backticks', document: '```\n# Hidden\n````\n# Shown\n', shown: { start: 3, end: 4, level: 1 } },
    { name: 'a longer closer of tildes', document: '~~~\n# Hidden\n~~~~\n# Shown\n', shown: { start: 3, end: 4, level: 1 } },
  ];

  const openFences = [
    { name: 'a closer after four spaces', document: '```\n# Hidden\n    ```\n# Shown\n' },
    { name: 'a closer with text after it', document: '```\n# Hidden\n``` x\n# Shown\n' },
    { name: 'a shorter closer', document: '````\n# Hidden\n```\n# Shown\n' },
    { name: 'a closer of the other character', document: '```\n# Hidden\n~~~\n# Shown\n' },
  ];

  it.each(closedFences)('finds Shown after $name', ({ document, shown }) => {
    expect(findSection(document, 'Shown')).toEqual(ok(shown));
  });

  it.each(openFences)('is NOT_FOUND for Shown after $name', ({ document }) => {
    expect(codeOf(findSection(document, 'Shown'))).toBe('NOT_FOUND');
  });

  it.each([...closedFences, ...openFences])('is NOT_FOUND for Hidden in a block with $name', ({ document }) => {
    expect(codeOf(findSection(document, 'Hidden'))).toBe('NOT_FOUND');
  });

  it('finds a heading after a line of backticks with another backtick on it, which opens nothing', () => {
    expect(findSection('```a``` b\n# Shown\n', 'Shown')).toEqual(ok({ start: 1, end: 2, level: 1 }));
  });

  it('is NOT_FOUND for a heading after a line of tildes with more tildes on it, which opens a block', () => {
    expect(codeOf(findSection('~~~a~~~ b\n# Hidden\n', 'Hidden'))).toBe('NOT_FOUND');
  });

  it('finds a heading whose closing run follows a tab, with level 2', () => {
    expect(findSection('## A\t##\nx\n', 'A')).toEqual(ok({ start: 0, end: 2, level: 2 }));
  });
});

describe('readSection', () => {
  it('reads a section from its heading to the next heading of the same level', () => {
    const section = readSection(doc, 'One');
    expect(section.ok && section.value.startsWith('# One\n')).toBe(true);
    expect(section).toEqual(ok(doc.slice(doc.indexOf('# One'), doc.indexOf('# Four'))));
  });

  it('reads a section that holds a fenced heading', () => {
    expect(readSection(doc, 'Two')).toEqual(ok('## Two\nbeta\n\n```\n## Fake\n```\n\n'));
  });

  it('reads the last section to the end of the note', () => {
    expect(readSection(doc, 'Four')).toEqual(ok('# Four\n'));
  });

  it('keeps CRLF line breaks', () => {
    expect(readSection('# A\r\nx\r\n# B\r\n', 'A')).toEqual(ok('# A\r\nx\r\n'));
  });

  it('is NOT_FOUND for an unknown heading', () => {
    expect(codeOf(readSection(doc, 'Five'))).toBe('NOT_FOUND');
  });
});

describe('insertAfterHeading', () => {
  it.each([
    { name: 'at the end of a section followed by a heading', current: '# A\n\none\n\n# B\n', heading: 'A', addition: 'two', position: 'end', expected: '# A\n\none\n\ntwo\n\n# B\n' },
    { name: 'at the end of an empty section followed by a heading', current: '# A\n# B\n', heading: 'A', addition: 'two', position: 'end', expected: '# A\n\ntwo\n\n# B\n' },
    { name: 'at the end of the last section, dropping its trailing blank lines', current: '# A\n\none\n\n\n', heading: 'A', addition: 'two\n', position: 'end', expected: '# A\n\none\n\ntwo\n' },
    { name: 'after a heading that ends the note without a line break', current: '# A', heading: 'A', addition: 'two', position: 'end', expected: '# A\n\ntwo\n' },
    { name: 'at the start of a section', current: '# A\n\none\n\n# B\n', heading: 'A', addition: 'two', position: 'start', expected: '# A\n\ntwo\n\none\n\n# B\n' },
    { name: 'at the start of a section that holds only a blank line', current: '# A\n\n# B\n', heading: 'A', addition: 'two', position: 'start', expected: '# A\n\ntwo\n\n# B\n' },
    { name: 'at the start of a last section with no body', current: '# A\n', heading: 'A', addition: 'two', position: 'start', expected: '# A\n\ntwo\n' },
    { name: 'in a note with CRLF line breaks', current: '# A\r\n\r\none\r\n', heading: 'A', addition: 'two\nthree', position: 'end', expected: '# A\r\n\r\none\r\n\r\ntwo\r\nthree\r\n' },
    { name: 'at the end, dropping trailing lines of spaces and tabs', current: '# A\none\n  \n\t\n# B\n', heading: 'A', addition: 'two', position: 'end', expected: '# A\none\n\ntwo\n\n# B\n' },
    { name: 'at the end, with an addition that ends in several line breaks', current: '# A\none\n# B\n', heading: 'A', addition: 'two\r\n\r\n', position: 'end', expected: '# A\none\n\ntwo\n\n# B\n' },
    { name: 'at the start of the last section, keeping its own ending', current: '# A\n\none', heading: 'A', addition: 'two', position: 'start', expected: '# A\n\ntwo\n\none' },
    { name: 'at the start, keeping the lines that follow the body', current: '# A\none\n\n\n## B\nx\n# C\n', heading: 'A', addition: 'two', position: 'start', expected: '# A\n\ntwo\n\none\n\n\n## B\nx\n# C\n' },
  ] as const)('inserts $name', ({ current, heading, addition, position, expected }) => {
    expect(insertAfterHeading(current, heading, addition, position)).toEqual(ok(expected));
  });

  it('is NOT_FOUND for an unknown heading', () => {
    expect(codeOf(insertAfterHeading('# A\n', 'B', 'two', 'end'))).toBe('NOT_FOUND');
  });

  it('is CONFLICT when two headings match', () => {
    expect(codeOf(insertAfterHeading('# A\n# A\n', 'A', 'two', 'start'))).toBe('CONFLICT');
  });

  it('puts the addition in literally', () => {
    expect(insertAfterHeading('# A\n', 'A', '$&-$1-$$', 'end')).toEqual(ok('# A\n\n$&-$1-$$\n'));
  });
});

describe('replaceOnce', () => {
  it('replaces text that occurs once', () => {
    expect(replaceOnce('a b a', 'b', 'c')).toEqual(ok('a c a'));
  });

  it('answers as a search with indexOf would, for 5,000 seeded cases', () => {
    const next = seeded(SEED);
    const cases = Array.from({ length: CASES }, () => {
      const current = textOf(next, next(41));
      return { current, oldText: textOf(next, 1 + next(6)) };
    });
    const answers = cases.map(({ current, oldText }) => answerOf(replaceOnce(current, oldText, 'X')));
    expect(answers).toEqual(cases.map(({ current, oldText }) => referenceOf(current, oldText)));
    expect(answers.some((answer) => 'value' in answer)).toBe(true);
    expect(answers.some((answer) => 'code' in answer && answer.code === 'NOT_FOUND')).toBe(true);
    expect(answers.some((answer) => 'code' in answer && answer.code === 'CONFLICT')).toBe(true);
  });

  it('is NOT_FOUND for a near match at the limits, in under 2,000 ms', () => {
    const current = 'a'.repeat(LIMITS.maxNoteBytes);
    const oldText = `${'a'.repeat(64)}b${'a'.repeat(HALF_NOTE)}`;
    const { result, took } = timed(() => replaceOnce(current, oldText, 'X'));
    expect(codeOf(result)).toBe('NOT_FOUND');
    expect(took).toBeLessThan(WITHIN_MS);
  });

  it('replaces a match at the limits, in under 2,000 ms', () => {
    const current = `${'a'.repeat(HALF_NOTE)}b${'a'.repeat(HALF_NOTE - 1)}`;
    const oldText = `${'a'.repeat(64)}b${'a'.repeat(HALF_NOTE - 1)}`;
    const { result, took } = timed(() => replaceOnce(current, oldText, 'X'));
    expect(result).toEqual(ok(`${'a'.repeat(HALF_NOTE - 64)}X`));
    expect(took).toBeLessThan(WITHIN_MS);
  });

  it('is CONFLICT for an empty oldText, as a search with indexOf would answer', () => {
    expect(codeOf(replaceOnce('ab', '', 'X'))).toBe('CONFLICT');
    expect(codeOf(replaceOnce('', '', 'X'))).toBe('CONFLICT');
  });

  it('is CONFLICT when the text occurs more than once', () => {
    expect(codeOf(replaceOnce('a b a', 'a', 'c'))).toBe('CONFLICT');
  });

  it('is CONFLICT when two occurrences overlap', () => {
    expect(codeOf(replaceOnce('aaa', 'aa', 'X'))).toBe('CONFLICT');
  });

  it('is NOT_FOUND when the text does not occur', () => {
    expect(codeOf(replaceOnce('a b a', 'z', 'c'))).toBe('NOT_FOUND');
  });

  it('writes both texts with the line breaks of a CRLF note', () => {
    expect(replaceOnce('a\r\nb', 'a\nb', 'x\ny')).toEqual(ok('x\r\ny'));
  });

  it('turns CRLF in both texts into LF for a note with LF', () => {
    expect(replaceOnce('a\nb', 'a\r\nb', 'x\r\ny')).toEqual(ok('x\ny'));
  });

  it('puts the new text in literally', () => {
    expect(replaceOnce('a b a', 'b', '$&-$1-$$')).toEqual(ok('a $&-$1-$$ a'));
  });

  it('gives fixed messages that do not repeat the text', () => {
    const missing = replaceOnce('a b a', 'zebra', 'c');
    const twice = replaceOnce('zebra zebra', 'zebra', 'c');
    expect(missing.ok || missing.error.message.includes('zebra')).toBe(false);
    expect(twice.ok || twice.error.message.includes('zebra')).toBe(false);
  });
});

describe('truncateUtf8', () => {
  it.each([
    { maxBytes: 2, expected: { text: 'h', truncated: true } },
    { maxBytes: 3, expected: { text: 'h\u00e9', truncated: true } },
    { maxBytes: 6, expected: { text: 'h\u00e9llo', truncated: false } },
  ])('cuts h\\u00e9llo to $maxBytes bytes', ({ maxBytes, expected }) => {
    expect(truncateUtf8('h\u00e9llo', maxBytes)).toEqual(expected);
  });

  it.each([3, 4, 5])('never cuts inside a surrogate pair at the end, with %i bytes', (maxBytes) => {
    expect(truncateUtf8('ab\u{1F600}', maxBytes)).toEqual({ text: 'ab', truncated: true });
  });

  it('keeps a surrogate pair whole when it fits', () => {
    expect(truncateUtf8('ab\u{1F600}', 6)).toEqual({ text: 'ab\u{1F600}', truncated: false });
  });

  it('cuts before a character of three bytes that does not fit', () => {
    expect(truncateUtf8('a\u20ac', 3)).toEqual({ text: 'a', truncated: true });
  });
});
