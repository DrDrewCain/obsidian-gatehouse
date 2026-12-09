import { describe, expect, it } from 'vitest';
import { isWellFormed, utf8Length } from '../../src/core/utf8';

describe('utf8Length', () => {
  it.each([
    { name: 'the empty string', text: '', bytes: 0 },
    { name: 'a composed e with acute', text: '\u00e9', bytes: 2 },
    { name: 'a character outside the basic plane', text: '\u{1F600}', bytes: 4 },
  ])('is $bytes for $name', ({ text, bytes }) => {
    expect(utf8Length(text)).toBe(bytes);
  });
});

describe('isWellFormed', () => {
  it.each([
    { name: 'text around a surrogate pair', text: 'a\u{1F600}b' },
    { name: 'the empty string', text: '' },
  ])('is true for $name', ({ text }) => {
    expect(isWellFormed(text)).toBe(true);
  });

  it.each([
    { name: 'a lone high surrogate', text: '\ud800' },
    { name: 'a lone low surrogate', text: '\udc00' },
    { name: 'a low surrogate followed by a high one', text: '\udc00\ud800' },
    { name: 'a lone high surrogate inside text', text: 'a\udbffb' },
  ])('is false for $name', ({ text }) => {
    expect(isWellFormed(text)).toBe(false);
  });
});
