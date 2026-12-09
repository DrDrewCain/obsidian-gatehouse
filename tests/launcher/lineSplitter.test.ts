import { describe, expect, it } from 'vitest';
import { createLineSplitter } from '../../src/launcher/lineSplitter';
import type { LineEvent } from '../../src/launcher/lineSplitter';

const line = (text: string): LineEvent => ({ kind: 'line', text });
const unreadable: LineEvent = { kind: 'unreadable' };
const bytes = (text: string): Buffer => Buffer.from(text, 'utf8');

describe('createLineSplitter', () => {
  it('returns two lines from one chunk', () => {
    const splitter = createLineSplitter(100);
    expect(splitter.push(bytes('one\ntwo\n'))).toEqual([line('one'), line('two')]);
  });

  it('joins a line split across three chunks', () => {
    const splitter = createLineSplitter(100);
    expect(splitter.push(bytes('he'))).toEqual([]);
    expect(splitter.push(bytes('ll'))).toEqual([]);
    expect(splitter.push(bytes('o\n'))).toEqual([line('hello')]);
  });

  it('joins a line split inside a multi-byte character', () => {
    const encoded = bytes('café \u{1F600}\n');
    const splitter = createLineSplitter(100);
    const cut = encoded.indexOf(0xc3) + 1;
    expect(splitter.push(encoded.subarray(0, cut))).toEqual([]);
    expect(splitter.push(encoded.subarray(cut, cut + 6))).toEqual([]);
    expect(splitter.push(encoded.subarray(cut + 6))).toEqual([line('café \u{1F600}')]);
  });

  it('yields nothing for an empty chunk and blank lines', () => {
    const splitter = createLineSplitter(100);
    expect(splitter.push(Buffer.alloc(0))).toEqual([]);
    expect(splitter.push(bytes('\n\n\r\n'))).toEqual([]);
  });

  it('drops one trailing carriage return', () => {
    const splitter = createLineSplitter(100);
    expect(splitter.push(bytes('one\r\ntwo\r\r\n'))).toEqual([line('one'), line('two\r')]);
  });

  it('keeps U+2028 and U+2029 inside a line', () => {
    const splitter = createLineSplitter(100);
    expect(splitter.push(bytes('a b c\n'))).toEqual([line('a b c')]);
  });

  it('accepts a line of exactly the limit', () => {
    const splitter = createLineSplitter(5);
    expect(splitter.push(bytes('12345\n'))).toEqual([line('12345')]);
  });

  it('reports one unreadable for a line one byte over, then continues', () => {
    const splitter = createLineSplitter(5);
    expect(splitter.push(bytes('123456\nnext\n'))).toEqual([unreadable, line('next')]);
  });

  it('trips as soon as the limit is passed and discards to the next line feed', () => {
    const splitter = createLineSplitter(5);
    expect(splitter.push(bytes('123456'))).toEqual([unreadable]);
    expect(splitter.push(bytes('789'))).toEqual([]);
    expect(splitter.push(bytes('0\nok\n'))).toEqual([line('ok')]);
  });

  it('trips on bytes accumulated across chunks before any line feed', () => {
    const splitter = createLineSplitter(5);
    expect(splitter.push(bytes('123'))).toEqual([]);
    expect(splitter.push(bytes('45'))).toEqual([]);
    expect(splitter.push(bytes('6'))).toEqual([unreadable]);
    expect(splitter.push(bytes('7\nok\n'))).toEqual([line('ok')]);
  });

  it('accepts a line of exactly the limit when its line feed arrives later', () => {
    const splitter = createLineSplitter(5);
    expect(splitter.push(bytes('12345'))).toEqual([]);
    expect(splitter.push(bytes('\n'))).toEqual([line('12345')]);
  });

  it('counts a carriage return toward the limit', () => {
    const splitter = createLineSplitter(5);
    expect(splitter.push(bytes('1234\r\n'))).toEqual([line('1234')]);
    expect(splitter.push(bytes('12345\r\n'))).toEqual([unreadable]);
  });

  it('reports a line that is not valid UTF-8 as unreadable', () => {
    const splitter = createLineSplitter(100);
    const invalid = Buffer.concat([Buffer.from([0xff, 0xfe]), bytes('\nfine\n')]);
    expect(splitter.push(invalid)).toEqual([unreadable, line('fine')]);
  });

  it('returns a last line without a line feed at end', () => {
    const splitter = createLineSplitter(100);
    expect(splitter.push(bytes('one\ntail'))).toEqual([line('one')]);
    expect(splitter.end()).toEqual([line('tail')]);
  });

  it('returns nothing at end when no bytes are pending', () => {
    const splitter = createLineSplitter(100);
    splitter.push(bytes('one\n'));
    expect(splitter.end()).toEqual([]);
  });

  it('returns nothing more at end after the limit tripped', () => {
    const splitter = createLineSplitter(3);
    expect(splitter.push(bytes('12345'))).toEqual([unreadable]);
    expect(splitter.end()).toEqual([]);
  });
});
