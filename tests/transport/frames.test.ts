import { describe, expect, it } from 'vitest';
import { createFrameDecoder, encodeFrame } from '../../src/transport/frames';

const bytes = (text: string): Buffer => Buffer.from(text, 'utf8');

const lines = (...values: readonly (string | null)[]) => ({ ok: true, value: values });

const tooLarge = { ok: false, error: 'FRAME_TOO_LARGE' };

describe('createFrameDecoder', () => {
  it('returns two frames from one chunk', () => {
    const decoder = createFrameDecoder(100);
    expect(decoder.push(bytes('{"id":1}\n{"id":2}\n'))).toEqual(lines('{"id":1}', '{"id":2}'));
  });

  it('returns a frame holding U+2028 and U+2029 inside a string whole', () => {
    const frame = '{"text":"a\u2028b\u2029c"}';
    const decoder = createFrameDecoder(100);
    expect(decoder.push(bytes(`${frame}\n`))).toEqual(lines(frame));
  });

  it('joins one frame split across three chunks, one split inside a multi-byte character', () => {
    const frame = '{"text":"caf\u00e9 \u{1F600}"}';
    const encoded = bytes(`${frame}\n`);
    const insideAccent = encoded.indexOf(0xc3) + 1;
    const insideEmoji = encoded.indexOf(0xf0) + 2;
    const decoder = createFrameDecoder(100);
    expect(decoder.push(encoded.subarray(0, insideAccent))).toEqual(lines());
    expect(decoder.push(encoded.subarray(insideAccent, insideEmoji))).toEqual(lines());
    expect(decoder.push(encoded.subarray(insideEmoji))).toEqual(lines(frame));
  });

  it('returns nothing for an empty chunk', () => {
    const decoder = createFrameDecoder(100);
    expect(decoder.push(Buffer.alloc(0))).toEqual(lines());
  });

  it('returns a frame of exactly maxFrameBytes', () => {
    const decoder = createFrameDecoder(5);
    expect(decoder.push(bytes('12345\n'))).toEqual(lines('12345'));
  });

  it('returns FRAME_TOO_LARGE for a frame one byte over maxFrameBytes', () => {
    const decoder = createFrameDecoder(5);
    expect(decoder.push(bytes('123456\n'))).toEqual(tooLarge);
  });

  it('counts bytes, not characters, toward the limit', () => {
    expect(createFrameDecoder(6).push(bytes('\u00e9\u00e9\u00e9\n'))).toEqual(lines('\u00e9\u00e9\u00e9'));
    expect(createFrameDecoder(5).push(bytes('\u00e9\u00e9\u00e9\n'))).toEqual(tooLarge);
  });

  it('trips the limit when no line break has arrived yet', () => {
    const decoder = createFrameDecoder(5);
    expect(decoder.push(bytes('123'))).toEqual(lines());
    expect(decoder.push(bytes('456'))).toEqual(tooLarge);
  });

  it('returns a frame of exactly maxFrameBytes whose line break arrives later', () => {
    const decoder = createFrameDecoder(5);
    expect(decoder.push(bytes('12345'))).toEqual(lines());
    expect(decoder.push(bytes('\n'))).toEqual(lines('12345'));
  });

  it('returns a line of the bytes 0xFF 0xFE as null and the lines around it whole', () => {
    const decoder = createFrameDecoder(100);
    const chunk = Buffer.concat([bytes('{"id":1}\n'), Buffer.from([0xff, 0xfe, 0x0a]), bytes('{"id":2}\n')]);
    expect(decoder.push(chunk)).toEqual(lines('{"id":1}', null, '{"id":2}'));
  });

  it('returns a line that ends in the middle of a multi-byte character as null', () => {
    const decoder = createFrameDecoder(100);
    const chunk = Buffer.concat([bytes('caf'), Buffer.from([0xc3, 0x0a]), bytes('next\n')]);
    expect(decoder.push(chunk)).toEqual(lines(null, 'next'));
  });

  it('drops one carriage return at the end of a line', () => {
    const decoder = createFrameDecoder(100);
    expect(decoder.push(bytes('one\r\ntwo\r\r\n'))).toEqual(lines('one', 'two\r'));
  });

  it('keeps a byte order mark at the start of a line', () => {
    const decoder = createFrameDecoder(100);
    expect(decoder.push(bytes('\ufeff{"id":1}\n'))).toEqual(lines('\ufeff{"id":1}'));
  });

  it('returns an empty line and a line of one carriage return as empty strings', () => {
    const decoder = createFrameDecoder(100);
    expect(decoder.push(bytes('\n\r\nlast\n'))).toEqual(lines('', '', 'last'));
  });

  it('returns FRAME_TOO_LARGE for a whole line followed by too many bytes, and for every later push', () => {
    const decoder = createFrameDecoder(5);
    expect(decoder.push(bytes('ok\n123456'))).toEqual(tooLarge);
    expect(decoder.push(bytes('\nok\n'))).toEqual(tooLarge);
    expect(decoder.push(Buffer.alloc(0))).toEqual(tooLarge);
  });
});

describe('encodeFrame', () => {
  it('encodes a frame as JSON ending with one line feed', () => {
    expect(encodeFrame({ id: 3, ok: true, result: { text: 'a\nb' } })).toBe('{"id":3,"ok":true,"result":{"text":"a\\nb"}}\n');
  });

  it('encodes a request frame', () => {
    expect(encodeFrame({ id: 1, method: 'vault.info', params: {} })).toBe('{"id":1,"method":"vault.info","params":{}}\n');
  });

  it('encodes an error frame with a null id', () => {
    expect(encodeFrame({ id: null, ok: false, error: { code: 'BAD_REQUEST', message: 'm' } })).toBe(
      '{"id":null,"ok":false,"error":{"code":"BAD_REQUEST","message":"m"}}\n',
    );
  });

  it('keeps U+2028 and U+2029 inside one line', () => {
    const line = encodeFrame({ id: 1, ok: true, result: { text: '\u2028\u2029' } });
    expect(line.indexOf('\n')).toBe(line.length - 1);
    expect(createFrameDecoder(100).push(bytes(line))).toEqual(lines(line.slice(0, -1)));
  });
});
