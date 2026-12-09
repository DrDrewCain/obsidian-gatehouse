import { describe, expect, it } from 'vitest';
import { matchNote, splitQuery } from '../../src/core/search';
import { utf8Length } from '../../src/core/utf8';
import { LIMITS } from '../../src/shared/protocol';
import type { SearchLine } from '../../src/shared/protocol';

const ACUTE = String.fromCodePoint(0x301);
const GRAVE = String.fromCodePoint(0x300);
const GRAVE_BELOW = String.fromCodePoint(0x316);
const E_ACUTE = String.fromCodePoint(0xe9);
const ONE = String.fromCodePoint(0x4e00);
const KA = String.fromCodePoint(0x304b);
const VOICED_MARK = String.fromCodePoint(0x3099);
const GA = String.fromCodePoint(0x304c);
const GRINNING_FACE = String.fromCodePoint(0x1f600);
const HANGUL_VOWEL_A = String.fromCodePoint(0x1161);
const GURUNG_KHEMA_MARK = String.fromCodePoint(0x16126);
const LAST_BELOW_JOINING = String.fromCodePoint(0x2ff);
const CAPITAL_ALPHA = String.fromCodePoint(0x391);
const CAPITAL_SIGMA = String.fromCodePoint(0x3a3);
const SMALL_ALPHA = String.fromCodePoint(0x3b1);
const SMALL_SIGMA = String.fromCodePoint(0x3c3);
const WITHIN_MS = 2_000;
const QUARTER_NOTE = LIMITS.maxNoteBytes / 4;
const PATH = 'n.md';

const lineOne = (content: string): readonly SearchLine[] => [{ line: 1, text: content }];

const timed = <T>(work: () => T): { readonly result: T; readonly took: number } => {
  const started = performance.now();
  const result = work();
  return { result, took: performance.now() - started };
};

describe('splitQuery', () => {
  it('splits on whitespace and ignores case', () => {
    expect(splitQuery('  Foo   bar ')).toEqual(['foo', 'bar']);
  });

  it('splits on tabs and line breaks as well', () => {
    expect(splitQuery('a\tb\r\nc')).toEqual(['a', 'b', 'c']);
  });

  it('puts every term in NFC', () => {
    expect(splitQuery('Cafe\u0301')).toEqual(['caf\u00e9']);
  });
});

describe('matchNote', () => {
  it('matches when every term is in the content, ignoring case', () => {
    expect(matchNote('Notes/a.md', 'Alpha\nBeta GAMMA\n', ['alpha', 'gamma'])).toEqual([
      { line: 1, text: 'Alpha' },
      { line: 2, text: 'Beta GAMMA' },
    ]);
  });

  it('does not match when one term is in neither the path nor the content', () => {
    expect(matchNote('Notes/a.md', 'alpha\n', ['alpha', 'delta'])).toBeNull();
  });

  it('matches one term in the path and another in the content', () => {
    expect(matchNote('Projects/Plan.md', 'alpha\n', ['plan', 'alpha'])).toEqual([{ line: 1, text: 'alpha' }]);
  });

  it('matches a term found only in the path, with no lines', () => {
    expect(matchNote('Projects/Plan.md', 'nothing here\n', ['plan'])).toEqual([]);
  });

  it('gives the line numbers from 1', () => {
    expect(matchNote('a.md', 'x\ny\nalpha\nz\n', ['alpha'])).toEqual([{ line: 3, text: 'alpha' }]);
  });

  it('gives the first lines that hold any term', () => {
    expect(matchNote('a.md', 'beta\nx\nalpha\nalpha beta\n', ['alpha', 'beta'])).toEqual([
      { line: 1, text: 'beta' },
      { line: 3, text: 'alpha' },
      { line: 4, text: 'alpha beta' },
    ]);
  });

  it('gives at most LIMITS.searchLinesPerNote lines', () => {
    const lines = Array.from({ length: LIMITS.searchLinesPerNote + 3 }, (_, index) => `alpha ${index}`);
    const expected = lines.slice(0, LIMITS.searchLinesPerNote).map((text, index) => ({ line: index + 1, text }));
    expect(matchNote('a.md', lines.join('\n'), ['alpha'])).toEqual(expected);
  });

  it('still needs every term when the lines are full', () => {
    const lines = Array.from({ length: LIMITS.searchLinesPerNote + 3 }, (_, index) => `alpha ${index}`);
    expect(matchNote('a.md', [...lines, 'omega'].join('\n'), ['alpha', 'omega'])).toHaveLength(LIMITS.searchLinesPerNote);
    expect(matchNote('a.md', lines.join('\n'), ['alpha', 'omega'])).toBeNull();
  });

  it('cuts each line to LIMITS.searchLineLength characters', () => {
    const long = `alpha${'x'.repeat(LIMITS.searchLineLength)}`;
    expect(matchNote('a.md', long, ['alpha'])).toEqual([{ line: 1, text: long.slice(0, LIMITS.searchLineLength) }]);
  });

  it('does not cut a line inside a surrogate pair', () => {
    const prefix = `alpha${'x'.repeat(LIMITS.searchLineLength - 'alpha'.length - 1)}`;
    expect(matchNote('a.md', `${prefix}\u{1F600}tail`, ['alpha'])).toEqual([{ line: 1, text: prefix }]);
  });

  it('keeps a line of exactly LIMITS.searchLineLength characters whole', () => {
    const exact = `alpha${'x'.repeat(LIMITS.searchLineLength - 'alpha'.length)}`;
    expect(matchNote('a.md', exact, ['alpha'])).toEqual([{ line: 1, text: exact }]);
  });

  it('matches a decomposed e with acute in the content to the query with a composed one', () => {
    expect(matchNote('a.md', 'Cafe\u0301 noir\n', splitQuery('caf\u00e9'))).toEqual([{ line: 1, text: 'Cafe\u0301 noir' }]);
  });

  it('matches a composed e with acute in the content to a decomposed query', () => {
    expect(matchNote('a.md', 'Caf\u00e9 noir\n', splitQuery('cafe\u0301'))).toEqual([{ line: 1, text: 'Caf\u00e9 noir' }]);
  });

  it('ignores the case of letters outside ASCII', () => {
    expect(matchNote('a.md', 'CAF\u00c9\n', splitQuery('caf\u00e9'))).toEqual([{ line: 1, text: 'CAF\u00c9' }]);
  });

  it('matches a path with a decomposed letter to a composed query', () => {
    expect(matchNote('Cafe\u0301.md', 'nothing\n', splitQuery('caf\u00e9'))).toEqual([]);
  });

  it('drops the carriage return of a CRLF line', () => {
    expect(matchNote('a.md', 'alpha\r\nbeta\r\n', ['alpha'])).toEqual([{ line: 1, text: 'alpha' }]);
  });

  it('takes the terms as text, not as patterns', () => {
    expect(matchNote('a.md', 'a+b\n', ['a+b'])).toEqual([{ line: 1, text: 'a+b' }]);
    expect(matchNote('a.md', 'aab\n', ['a+b'])).toBeNull();
    expect(matchNote('a.md', 'xyz\n', ['.*'])).toBeNull();
  });
});

describe('matchNote with long runs of code units at or above U+0300', () => {
  it('does not cut a run of exactly 128', () => {
    const content = `${ONE.repeat(126)}${KA}${VOICED_MARK}`;
    expect(matchNote(PATH, content, splitQuery(GA))).toEqual(lineOne(content));
  });

  it('cuts a run of 129 between its last two code units', () => {
    const content = `${ONE.repeat(127)}${KA}${VOICED_MARK}`;
    expect(matchNote(PATH, content, splitQuery(GA))).toBeNull();
    expect(matchNote(PATH, content, splitQuery(KA))).toEqual(lineOne(content));
  });

  it('keeps a pair together when it comes before the cut', () => {
    const content = `${ONE.repeat(126)}${KA}${VOICED_MARK}${ONE}`;
    expect(matchNote(PATH, content, splitQuery(GA))).toEqual(lineOne(content));
  });

  it('cuts again after the 256th code unit of a run', () => {
    const content = `${ONE.repeat(255)}${KA}${VOICED_MARK}`;
    expect(matchNote(PATH, content, splitQuery(GA))).toBeNull();
  });

  it('starts the count again at a space', () => {
    const content = `${ONE.repeat(100)} ${ONE.repeat(27)}${KA}${VOICED_MARK}`;
    expect(matchNote(PATH, content, splitQuery(GA))).toEqual(lineOne(content));
  });

  it('counts a character outside the BMP as two code units', () => {
    const content = `${GRINNING_FACE.repeat(63)}${ONE}${KA}${VOICED_MARK}`;
    expect(matchNote(PATH, content, splitQuery(GA))).toBeNull();
  });

  it('puts back a surrogate pair that a cut falls inside', () => {
    const content = `${ONE.repeat(127)}${GRINNING_FACE}`;
    expect(matchNote(PATH, content, splitQuery(GRINNING_FACE))).toEqual(lineOne(content));
  });

  it('still joins the letter before a long run to its first mark', () => {
    const content = `e${ACUTE.repeat(129)}`;
    expect(matchNote(PATH, content, splitQuery(E_ACUTE))).toEqual(lineOne(content));
    expect(matchNote(PATH, content, splitQuery('e'))).toBeNull();
  });

  it('folds a line before a long run in another line as before', () => {
    const content = `cafe${ACUTE}\nx${GRAVE.repeat(129)}`;
    const expected = [{ line: 1, text: `cafe${ACUTE}` }];
    expect(matchNote(PATH, content, splitQuery(`caf${E_ACUTE}`))).toEqual(expected);
    expect(matchNote(PATH, content, splitQuery(`cafe${ACUTE}`))).toEqual(expected);
    expect(matchNote(PATH, content, splitQuery('cafe'))).toBeNull();
  });

  it('counts U+0300 itself in a run', () => {
    const content = `${GRAVE.repeat(127)}${KA}${VOICED_MARK}`;
    expect(matchNote(PATH, content, splitQuery(GA))).toBeNull();
  });

  it('does not count U+02FF in a run', () => {
    const content = `${LAST_BELOW_JOINING.repeat(127)}${KA}${VOICED_MARK}`;
    expect(matchNote(PATH, content, splitQuery(GA))).toEqual(lineOne(content));
  });

  it('lower-cases the joined pieces once, so a sigma before a cut is not taken as final', () => {
    const content = `${CAPITAL_ALPHA.repeat(127)}${CAPITAL_SIGMA}${CAPITAL_ALPHA}`;
    expect(matchNote(PATH, content, splitQuery(`${SMALL_ALPHA}${SMALL_SIGMA}${SMALL_ALPHA}`))).toEqual(lineOne(content));
  });

  it('matches a note one byte over 1 MiB of a letter and marks out of order, in under 2,000 ms', () => {
    const content = `e${ACUTE.repeat(QUARTER_NOTE)}${GRAVE_BELOW.repeat(QUARTER_NOTE)}`;
    const terms = splitQuery(E_ACUTE);
    expect(utf8Length(content)).toBe(LIMITS.maxNoteBytes + 1);
    const { result, took } = timed(() => matchNote(PATH, content, terms));
    expect(result).toEqual(lineOne(content.slice(0, LIMITS.searchLineLength)));
    expect(took).toBeLessThan(WITHIN_MS);
  });

  it('matches a note of joining vowels and marks with no long run of marks, in under 2,000 ms', () => {
    const content = `${`${HANGUL_VOWEL_A}${GURUNG_KHEMA_MARK.repeat(30)}`.repeat(8_524)} zz`;
    const terms = splitQuery('zz');
    expect(utf8Length(content)).toBe(1_048_455);
    const { result, took } = timed(() => matchNote(PATH, content, terms));
    expect(result).toEqual(lineOne(content.slice(0, LIMITS.searchLineLength)));
    expect(took).toBeLessThan(WITHIN_MS);
  });
});
