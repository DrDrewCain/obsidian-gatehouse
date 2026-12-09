import { describe, expect, it } from 'vitest';
import { exactKeys, finiteNumber, flag, hex, integer, isRecord, listOf, oneOf, text } from '../../src/core/validate';
import { err, ok } from '../../src/shared/result';

const refused = (at: string, problem: string) => err({ at, problem });
const fromJson = (json: string): unknown => {
  const value: unknown = JSON.parse(json);
  return value;
};

describe('isRecord', () => {
  it.each([
    { name: 'an empty object', value: {} },
    { name: 'an object parsed from JSON', value: fromJson('{"a":1}') },
  ])('is true for $name', ({ value }) => {
    expect(isRecord(value)).toBe(true);
  });

  it.each([
    { name: 'null', value: null },
    { name: 'an array', value: [] },
    { name: 'a string', value: 'a' },
    { name: 'a number', value: 1 },
    { name: 'undefined', value: undefined },
  ])('is false for $name', ({ value }) => {
    expect(isRecord(value)).toBe(false);
  });
});

describe('exactKeys', () => {
  it('accepts an object with its required and optional keys', () => {
    const value = { path: 'a.md', limit: 3 };
    expect(exactKeys(value, 'params', ['path'], ['limit'])).toStrictEqual(ok(value));
  });

  it('accepts an object without its optional keys', () => {
    expect(exactKeys({ path: 'a.md' }, 'params', ['path'], ['limit'])).toStrictEqual(ok({ path: 'a.md' }));
  });

  it.each([
    { name: 'null', value: null },
    { name: 'an array', value: [] },
    { name: 'a string', value: 'path' },
  ])('refuses $name', ({ value }) => {
    expect(exactKeys(value, 'params', [], [])).toStrictEqual(refused('params', 'must be an object'));
  });

  it('refuses a missing required key and names it', () => {
    expect(exactKeys({ limit: 1 }, 'params', ['path'], ['limit'])).toStrictEqual(refused('params.path', 'is required'));
  });

  it('refuses an unknown key and names it', () => {
    expect(exactKeys({ path: 'a.md', extra: 1 }, 'params', ['path'], [])).toStrictEqual(refused('params.extra', 'is not an allowed key'));
  });

  it.each([
    { name: '__proto__', json: '{"__proto__":1}' },
    { name: 'constructor', json: '{"constructor":1}' },
    { name: 'toString', json: '{"toString":1}' },
  ])('refuses an own key named $name as unknown', ({ name, json }) => {
    expect(exactKeys(fromJson(json), 'params', [], ['path'])).toStrictEqual(refused(`params.${name}`, 'is not an allowed key'));
  });

  it('does not let an inherited name stand in for a required key', () => {
    expect(exactKeys({}, 'params', ['toString'], [])).toStrictEqual(refused('params.toString', 'is required'));
  });

  it('names an unknown key of 100 characters by its first 64', () => {
    const key = `${'k'.repeat(64)}${'z'.repeat(36)}`;
    expect(exactKeys({ [key]: 1 }, 'params', [], [])).toStrictEqual(refused(`params.${'k'.repeat(64)}`, 'is not an allowed key'));
  });

  it('does not split a surrogate pair when it shortens a key', () => {
    const key = `${'k'.repeat(63)}\u{1F600}${'z'.repeat(36)}`;
    expect(exactKeys({ [key]: 1 }, 'params', [], [])).toStrictEqual(refused(`params.${'k'.repeat(63)}\u{1F600}`, 'is not an allowed key'));
  });
});

describe('text', () => {
  it.each([
    { name: 'the shortest allowed', value: 'ab' },
    { name: 'the longest allowed', value: 'abcde' },
  ])('accepts $name', ({ value }) => {
    expect(text(2, 5)(value, 'params.heading')).toStrictEqual(ok(value));
  });

  it.each([
    { name: 'one shorter than allowed', value: 'a' },
    { name: 'one longer than allowed', value: 'abcdef' },
  ])('refuses $name', ({ value }) => {
    expect(text(2, 5)(value, 'params.heading')).toStrictEqual(refused('params.heading', 'must be from 2 to 5 characters long'));
  });

  it('refuses a value that is not a string', () => {
    expect(text(0, 5)(5, 'params.heading')).toStrictEqual(refused('params.heading', 'must be a string'));
  });

  it('refuses a lone surrogate', () => {
    expect(text(0, 10)('\ud800', 'params.heading')).toStrictEqual(refused('params.heading', 'must be well-formed Unicode'));
  });

  it('counts UTF-16 code units', () => {
    expect(text(2, 2)('\u{1F600}', 'params.heading')).toStrictEqual(ok('\u{1F600}'));
    expect(text(1, 1)('\u{1F600}', 'params.heading')).toStrictEqual(refused('params.heading', 'must be from 1 to 1 characters long'));
  });
});

describe('integer', () => {
  it.each([1, 10])('accepts %s', (value) => {
    expect(integer(1, 10)(value, 'params.limit')).toStrictEqual(ok(value));
  });

  it.each([
    { name: 'one below the lowest', value: 0 },
    { name: 'one above the highest', value: 11 },
    { name: 'a fraction', value: 1.5 },
    { name: 'NaN', value: Number.NaN },
    { name: 'a string of digits', value: '3' },
    { name: 'infinity', value: Number.POSITIVE_INFINITY },
    { name: 'null', value: null },
  ])('refuses $name', ({ value }) => {
    expect(integer(1, 10)(value, 'params.limit')).toStrictEqual(refused('params.limit', 'must be an integer from 1 to 10'));
  });
});

describe('finiteNumber', () => {
  it.each([
    { name: 'the lowest finite number', value: -Number.MAX_VALUE },
    { name: 'the highest finite number', value: Number.MAX_VALUE },
    { name: 'a fraction', value: 3.5 },
  ])('accepts $name', ({ value }) => {
    expect(finiteNumber(value, 'params.value')).toStrictEqual(ok(value));
  });

  it.each([
    { name: 'negative infinity', value: Number.NEGATIVE_INFINITY },
    { name: 'infinity', value: Number.POSITIVE_INFINITY },
    { name: 'NaN', value: Number.NaN },
    { name: 'a string of digits', value: '3' },
  ])('refuses $name', ({ value }) => {
    expect(finiteNumber(value, 'params.value')).toStrictEqual(refused('params.value', 'must be a finite number'));
  });
});

describe('flag', () => {
  it.each([true, false])('accepts %s', (value) => {
    expect(flag(value, 'params.recursive')).toStrictEqual(ok(value));
  });

  it.each([
    { name: 'the string true', value: 'true' },
    { name: 'the number 1', value: 1 },
    { name: 'the number 0', value: 0 },
    { name: 'null', value: null },
  ])('refuses $name', ({ value }) => {
    expect(flag(value, 'params.recursive')).toStrictEqual(refused('params.recursive', 'must be true or false'));
  });
});

describe('oneOf', () => {
  const position = oneOf(['start', 'end']);

  it.each(['start', 'end'])('returns the option %s', (value) => {
    expect(position(value, 'params.position')).toStrictEqual(ok(value));
  });

  it.each([
    { name: 'another string', value: 'middle' },
    { name: 'an option in another case', value: 'START' },
    { name: 'a number', value: 1 },
  ])('refuses $name', ({ value }) => {
    expect(position(value, 'params.position')).toStrictEqual(refused('params.position', 'must be one of: start, end'));
  });
});

describe('listOf', () => {
  const tags = listOf(text(1, 3), 2);

  it.each([
    { name: 'an empty list', value: [] },
    { name: 'a list of the longest allowed', value: ['a', 'b'] },
  ])('accepts $name', ({ value }) => {
    expect(tags(value, 'params.value')).toStrictEqual(ok(value));
  });

  it('refuses a list one longer than allowed', () => {
    expect(tags(['a', 'b', 'c'], 'params.value')).toStrictEqual(refused('params.value', 'must hold at most 2 items'));
  });

  it('refuses a value that is not a list', () => {
    expect(tags({ 0: 'a' }, 'params.value')).toStrictEqual(refused('params.value', 'must be a list'));
  });

  it('refuses a bad item and names its place', () => {
    expect(tags(['a', 'abcd'], 'params.value')).toStrictEqual(refused('params.value[1]', 'must be from 1 to 3 characters long'));
  });
});

describe('hex', () => {
  it.each([
    { name: 'the lowest digits', value: '0000', expected: '0000' },
    { name: 'the highest digits', value: '9999', expected: '9999' },
    { name: 'the lowest and highest lowercase letters', value: 'aaff', expected: 'aaff' },
    { name: 'the lowest and highest uppercase letters', value: 'AAFF', expected: 'aaff' },
  ])('accepts $name', ({ value, expected }) => {
    expect(hex(4)(value, 'params.id')).toStrictEqual(ok(expected));
  });

  it.each([
    { name: 'one character short', value: '000' },
    { name: 'one character long', value: '00000' },
    { name: 'the character before 0', value: '000/' },
    { name: 'the character after 9', value: '000:' },
    { name: 'the character before A', value: '000@' },
    { name: 'the character after F', value: '000G' },
    { name: 'the character before a', value: '000`' },
    { name: 'the character after f', value: '000g' },
    { name: 'a number', value: 1234 },
  ])('refuses $name', ({ value }) => {
    expect(hex(4)(value, 'params.id')).toStrictEqual(refused('params.id', 'must be 4 hexadecimal characters'));
  });

  it('refuses a token of 63 characters', () => {
    expect(hex(64)('a'.repeat(63), 'params.token')).toStrictEqual(refused('params.token', 'must be 64 hexadecimal characters'));
  });

  it('refuses a token holding a character that is not hexadecimal', () => {
    expect(hex(64)(`${'a'.repeat(63)}z`, 'params.token')).toStrictEqual(refused('params.token', 'must be 64 hexadecimal characters'));
  });

  it('lowercases a token', () => {
    expect(hex(64)('AB'.repeat(32), 'params.token')).toStrictEqual(ok('ab'.repeat(32)));
  });
});
