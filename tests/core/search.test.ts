import { describe, expect, it } from 'vitest';
import { matchNote, splitQuery } from '../../src/core/search';
import { LIMITS } from '../../src/shared/protocol';

const ACUTE = String.fromCodePoint(0x301);
const GRAVE = String.fromCodePoint(0x300);
const GRAVE_BELOW = String.fromCodePoint(0x316);
const E_ACUTE = String.fromCodePoint(0xe9);
const WITHIN_MS = 2_000;
const QUARTER_NOTE = LIMITS.maxNoteBytes / 4;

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

describe('matchNote with a run of combining marks', () => {
  it('folds a content with a run of 30 marks to NFC', () => {
    const content = `cafe${ACUTE} x${GRAVE.repeat(30)}`;
    expect(matchNote('a.md', content, splitQuery(`caf${E_ACUTE}`))).toEqual([{ line: 1, text: content }]);
  });

  it('only lower-cases a content with a run of 31 marks', () => {
    const content = `cafe${ACUTE} x${GRAVE.repeat(31)}`;
    expect(matchNote('a.md', content, splitQuery(`caf${E_ACUTE}`))).toBeNull();
    expect(matchNote('a.md', content, splitQuery('caf'))).toEqual([{ line: 1, text: content }]);
    expect(matchNote('a.md', content, splitQuery('x'))).toEqual([{ line: 1, text: content }]);
  });

  it('still ignores case in a content with a run of 31 marks', () => {
    const content = `CAFE${ACUTE} X${GRAVE.repeat(31)}`;
    expect(matchNote('a.md', content, splitQuery('caf x'))).toEqual([{ line: 1, text: content }]);
  });

  it('matches a note of one byte over 1 MiB of marks out of order, in under 2,000 ms', () => {
    const content = `e${ACUTE.repeat(QUARTER_NOTE)}${GRAVE_BELOW.repeat(QUARTER_NOTE)}`;
    const terms = splitQuery('e');
    const started = performance.now();
    const lines = matchNote('a.md', content, terms);
    const took = performance.now() - started;
    expect(lines).toEqual([{ line: 1, text: content.slice(0, LIMITS.searchLineLength) }]);
    expect(took).toBeLessThan(WITHIN_MS);
  });
});
