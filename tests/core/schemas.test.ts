import { describe, expect, it } from 'vitest';
import { isMethod, parseHello, parseParams, parseRequestFrame } from '../../src/core/schemas';
import { LIMITS, METHODS } from '../../src/shared/protocol';
import type { BridgeError, Method } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';

type ParamsMethod = Exclude<Method, 'hello'>;
type AcceptedRow = { readonly method: ParamsMethod; readonly name: string; readonly params: unknown; readonly expected: unknown };
type RefusedRow = { readonly method: ParamsMethod; readonly name: string; readonly params: unknown; readonly code: string };

const codeOf = (result: Result<unknown, BridgeError>): string => (result.ok ? 'accepted' : result.error.code);
const badRequest = (message: string) => err({ code: 'BAD_REQUEST', message });

const TOKEN = 'ab'.repeat(32);
const SHA = 'cd'.repeat(32);
const PATH = 'Notes/a.md';
const longest = (max: number): string => 'a'.repeat(max);
const tooLong = (max: number): string => 'a'.repeat(max + 1);

describe('isMethod', () => {
  it.each(METHODS)('is true for %s', (method) => {
    expect(isMethod(method)).toBe(true);
  });

  it.each(['notes.delete', 'Notes.read', '', 'toString', '__proto__'])('is false for "%s"', (name) => {
    expect(isMethod(name)).toBe(false);
  });
});

describe('parseRequestFrame', () => {
  it('parses a well-formed line', () => {
    expect(parseRequestFrame('{"id":7,"method":"notes.read","params":{"path":"a.md"}}')).toStrictEqual(
      ok({ id: 7, method: 'notes.read', params: { path: 'a.md' } }),
    );
  });

  it.each([
    { name: 'the lowest id', line: '{"id":0,"method":"hello","params":{}}', id: 0, method: 'hello' },
    { name: 'the highest id', line: '{"id":2147483647,"method":"hello","params":{}}', id: 2147483647, method: 'hello' },
    { name: 'a method of 64 characters', line: `{"id":1,"method":"${'m'.repeat(64)}","params":{}}`, id: 1, method: 'm'.repeat(64) },
    { name: 'a method that does not exist', line: '{"id":1,"method":"notes.delete","params":{}}', id: 1, method: 'notes.delete' },
  ])('accepts $name', ({ line, id, method }) => {
    expect(parseRequestFrame(line)).toStrictEqual(ok({ id, method, params: {} }));
  });

  it.each([
    { name: 'invalid JSON', line: '{"id":1,' },
    { name: 'an empty line', line: '' },
    { name: 'an array', line: '[1,"hello",{}]' },
    { name: 'a string', line: '"hello"' },
    { name: 'null', line: 'null' },
    { name: 'a missing id', line: '{"method":"hello","params":{}}' },
    { name: 'an id of -1', line: '{"id":-1,"method":"hello","params":{}}' },
    { name: 'an id of 1.5', line: '{"id":1.5,"method":"hello","params":{}}' },
    { name: 'an id of 2147483648', line: '{"id":2147483648,"method":"hello","params":{}}' },
    { name: 'an id of "1"', line: '{"id":"1","method":"hello","params":{}}' },
    { name: 'an id of null', line: '{"id":null,"method":"hello","params":{}}' },
    { name: 'a missing method', line: '{"id":1,"params":{}}' },
    { name: 'an empty method', line: '{"id":1,"method":"","params":{}}' },
    { name: 'a method of 65 characters', line: `{"id":1,"method":"${'m'.repeat(65)}","params":{}}` },
    { name: 'a method that is not a string', line: '{"id":1,"method":3,"params":{}}' },
    { name: 'a method holding a lone surrogate', line: '{"id":1,"method":"hello\\ud800","params":{}}' },
    { name: 'a missing params', line: '{"id":1,"method":"hello"}' },
    { name: 'params that is an array', line: '{"id":1,"method":"hello","params":[]}' },
    { name: 'params that is a string', line: '{"id":1,"method":"hello","params":"x"}' },
    { name: 'params that is null', line: '{"id":1,"method":"hello","params":null}' },
    { name: 'an extra top-level key', line: '{"id":1,"method":"hello","params":{},"extra":1}' },
    { name: 'an extra top-level key named __proto__', line: '{"id":1,"method":"hello","params":{},"__proto__":{}}' },
  ])('refuses $name with BAD_REQUEST', ({ line }) => {
    expect(codeOf(parseRequestFrame(line))).toBe('BAD_REQUEST');
  });

  it('names an extra top-level key in its message', () => {
    expect(parseRequestFrame('{"id":1,"method":"hello","params":{},"__proto__":{}}')).toStrictEqual(
      badRequest('request.__proto__: is not an allowed key'),
    );
  });
});

describe('parseHello', () => {
  const hello = (overrides: Record<string, unknown>): Record<string, unknown> => ({
    protocol: 1,
    token: TOKEN,
    client: { name: 'agent', version: '1.0.0' },
    ...overrides,
  });

  it('parses a well-formed hello and returns the token lowercase', () => {
    expect(parseHello(hello({ token: TOKEN.toUpperCase() }))).toStrictEqual(
      ok({ protocol: 1, token: TOKEN, client: { name: 'agent', version: '1.0.0' } }),
    );
  });

  it('accepts the longest client name and version and returns the name as sent', () => {
    const client = { name: `A ${longest(LIMITS.clientNameMax - 2)}`, version: longest(LIMITS.clientVersionMax) };
    expect(parseHello(hello({ client }))).toStrictEqual(ok({ protocol: 1, token: TOKEN, client }));
  });

  it.each([
    { name: 'a protocol of 2', params: hello({ protocol: 2 }) },
    { name: 'a protocol of "1"', params: hello({ protocol: '1' }) },
    { name: 'a token of 63 characters', params: hello({ token: TOKEN.slice(1) }) },
    { name: 'a token of 65 characters', params: hello({ token: `${TOKEN}a` }) },
    { name: 'a token that is not hexadecimal', params: hello({ token: `${TOKEN.slice(1)}g` }) },
    { name: 'a client name of 65 characters', params: hello({ client: { name: tooLong(LIMITS.clientNameMax), version: '1' } }) },
    { name: 'an empty client name', params: hello({ client: { name: '', version: '1' } }) },
    { name: 'a client version of 33 characters', params: hello({ client: { name: 'a', version: tooLong(LIMITS.clientVersionMax) } }) },
    { name: 'an empty client version', params: hello({ client: { name: 'a', version: '' } }) },
    { name: 'a client name holding a lone surrogate', params: hello({ client: { name: 'a\ud800', version: '1' } }) },
    { name: 'an unknown key inside client', params: hello({ client: { name: 'a', version: '1', extra: 1 } }) },
    { name: 'a client that is not an object', params: hello({ client: 'agent' }) },
    { name: 'an unknown key', params: hello({ extra: 1 }) },
    { name: 'a missing token', params: { protocol: 1, client: { name: 'a', version: '1' } } },
    { name: 'params that are not an object', params: [] },
  ])('refuses $name with BAD_REQUEST', ({ params }) => {
    expect(codeOf(parseHello(params))).toBe('BAD_REQUEST');
  });

  it('names a nested unknown key in its message', () => {
    expect(parseHello(hello({ client: { name: 'a', version: '1', extra: 1 } }))).toStrictEqual(
      badRequest('params.client.extra: is not an allowed key'),
    );
  });
});

describe('parseParams', () => {
  const accepted: readonly AcceptedRow[] = [
    { method: 'vault.info', name: 'the minimal params', params: {}, expected: {} },
    { method: 'notes.list', name: 'the minimal params', params: {}, expected: {} },
    {
      method: 'notes.list',
      name: 'every field at its lowest',
      params: { folder: 'a', recursive: false, limit: 1, cursor: 'c' },
      expected: { folder: 'a', recursive: false, limit: 1, cursor: 'c' },
    },
    {
      method: 'notes.list',
      name: 'every field at its highest',
      params: { folder: longest(LIMITS.maxPathLength), recursive: true, limit: LIMITS.listMax, cursor: longest(LIMITS.maxPathLength) },
      expected: { folder: longest(LIMITS.maxPathLength), recursive: true, limit: LIMITS.listMax, cursor: longest(LIMITS.maxPathLength) },
    },
    { method: 'notes.search', name: 'the minimal params', params: { query: 'x' }, expected: { query: 'x' } },
    {
      method: 'notes.search',
      name: 'every field at its lowest',
      params: { query: ' x\t', folder: 'a', limit: 1 },
      expected: { query: ' x\t', folder: 'a', limit: 1 },
    },
    {
      method: 'notes.search',
      name: 'every field at its highest',
      params: { query: longest(LIMITS.maxQueryLength), folder: longest(LIMITS.maxPathLength), limit: LIMITS.searchMax },
      expected: { query: longest(LIMITS.maxQueryLength), folder: longest(LIMITS.maxPathLength), limit: LIMITS.searchMax },
    },
    { method: 'notes.read', name: 'the minimal params', params: { path: PATH }, expected: { path: PATH } },
    {
      method: 'notes.read',
      name: 'every field at its lowest',
      params: { path: 'a', heading: 'H', maxBytes: 1 },
      expected: { path: 'a', heading: 'H', maxBytes: 1 },
    },
    {
      method: 'notes.read',
      name: 'every field at its highest',
      params: { path: longest(LIMITS.maxPathLength), heading: longest(LIMITS.maxHeadingLength), maxBytes: LIMITS.maxNoteBytes },
      expected: { path: longest(LIMITS.maxPathLength), heading: longest(LIMITS.maxHeadingLength), maxBytes: LIMITS.maxNoteBytes },
    },
    { method: 'notes.open', name: 'the minimal params', params: { path: PATH }, expected: { path: PATH } },
    {
      method: 'notes.open',
      name: 'a heading at its highest',
      params: { path: PATH, heading: longest(LIMITS.maxHeadingLength) },
      expected: { path: PATH, heading: longest(LIMITS.maxHeadingLength) },
    },
    { method: 'notes.create', name: 'the minimal params', params: { path: PATH, content: '' }, expected: { path: PATH, content: '' } },
    {
      method: 'notes.create',
      name: 'content of exactly maxNoteBytes bytes',
      params: { path: PATH, content: '\u00e9'.repeat(LIMITS.maxNoteBytes / 2) },
      expected: { path: PATH, content: '\u00e9'.repeat(LIMITS.maxNoteBytes / 2) },
    },
    { method: 'notes.append', name: 'the minimal params', params: { path: PATH, content: 'x' }, expected: { path: PATH, content: 'x' } },
    {
      method: 'notes.append',
      name: 'content of maxAdditionBytes bytes',
      params: { path: PATH, content: '\u00e9'.repeat(LIMITS.maxAdditionBytes / 2) },
      expected: { path: PATH, content: '\u00e9'.repeat(LIMITS.maxAdditionBytes / 2) },
    },
    {
      method: 'notes.insertAfterHeading',
      name: 'the minimal params',
      params: { path: PATH, heading: 'H', content: 'x' },
      expected: { path: PATH, heading: 'H', content: 'x' },
    },
    {
      method: 'notes.insertAfterHeading',
      name: 'position start',
      params: { path: PATH, heading: 'H', content: 'x', position: 'start' },
      expected: { path: PATH, heading: 'H', content: 'x', position: 'start' },
    },
    {
      method: 'notes.insertAfterHeading',
      name: 'position end and sizes at their highest',
      params: { path: PATH, heading: longest(LIMITS.maxHeadingLength), content: longest(LIMITS.maxAdditionBytes), position: 'end' },
      expected: { path: PATH, heading: longest(LIMITS.maxHeadingLength), content: longest(LIMITS.maxAdditionBytes), position: 'end' },
    },
    {
      method: 'notes.replace',
      name: 'the minimal params with newText ""',
      params: { path: PATH, oldText: 'a', newText: '' },
      expected: { path: PATH, oldText: 'a', newText: '' },
    },
    {
      method: 'notes.replace',
      name: 'an uppercase expectedSha256, lowercased',
      params: { path: PATH, oldText: 'a', newText: 'b', expectedSha256: SHA.toUpperCase() },
      expected: { path: PATH, oldText: 'a', newText: 'b', expectedSha256: SHA },
    },
    {
      method: 'notes.replace',
      name: 'oldText and newText of maxNoteBytes',
      params: { path: PATH, oldText: longest(LIMITS.maxNoteBytes), newText: longest(LIMITS.maxNoteBytes) },
      expected: { path: PATH, oldText: longest(LIMITS.maxNoteBytes), newText: longest(LIMITS.maxNoteBytes) },
    },
    {
      method: 'notes.setProperty',
      name: 'the minimal params',
      params: { path: PATH, key: 'k', value: null },
      expected: { path: PATH, key: 'k', value: null },
    },
    { method: 'changes.list', name: 'the minimal params', params: {}, expected: {} },
    { method: 'changes.list', name: 'limit 1', params: { limit: 1 }, expected: { limit: 1 } },
    { method: 'changes.list', name: 'the highest limit', params: { limit: LIMITS.changesMax }, expected: { limit: LIMITS.changesMax } },
    { method: 'changes.undo', name: 'the minimal params', params: { id: 'abcdef012345' }, expected: { id: 'abcdef012345' } },
    { method: 'changes.undo', name: 'the id "ABCDEF012345", lowercased', params: { id: 'ABCDEF012345' }, expected: { id: 'abcdef012345' } },
    { method: 'lessons.recall', name: 'the minimal params', params: { query: 'x' }, expected: { query: 'x' } },
    { method: 'lessons.recall', name: 'every param at its most', params: { query: longest(LIMITS.maxQueryLength), limit: 20 }, expected: { query: longest(200), limit: 20 } },
    { method: 'lessons.remember', name: 'the minimal params', params: { title: 't', statement: 's' }, expected: { title: 't', statement: 's' } },
    {
      method: 'lessons.remember',
      name: 'every param at its most',
      params: { title: longest(120), statement: longest(2000), evidence: longest(8000), sources: Array.from({ length: 12 }, () => PATH) },
      expected: { title: longest(120), statement: longest(2000), evidence: longest(8000), sources: Array.from({ length: 12 }, () => PATH) },
    },
    { method: 'lessons.mark', name: 'the minimal params', params: { path: PATH, verdict: 'helped' }, expected: { path: PATH, verdict: 'helped' } },
    { method: 'lessons.mark', name: 'every param at its most', params: { path: PATH, verdict: 'wrong', note: longest(500) }, expected: { path: PATH, verdict: 'wrong', note: longest(500) } },
    { method: 'lessons.review', name: 'no params', params: {}, expected: {} },
    { method: 'lessons.review', name: 'every param at its most', params: { level: 8, limit: 10 }, expected: { level: 8, limit: 10 } },
  ];

  it.each(accepted)('$method accepts $name and returns exactly the typed object', ({ method, params, expected }) => {
    expect(parseParams(method, params)).toStrictEqual(ok({ method, params: expected }));
  });

  const refused: readonly RefusedRow[] = [
    { method: 'vault.info', name: 'an unknown key', params: { extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'vault.info', name: 'params that are not an object', params: null, code: 'BAD_REQUEST' },
    { method: 'notes.list', name: 'an unknown key', params: { extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.list', name: 'limit 0', params: { limit: 0 }, code: 'BAD_REQUEST' },
    { method: 'notes.list', name: 'limit 1001', params: { limit: LIMITS.listMax + 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.list', name: 'limit 1.5', params: { limit: 1.5 }, code: 'BAD_REQUEST' },
    { method: 'notes.list', name: 'folder ""', params: { folder: '' }, code: 'BAD_REQUEST' },
    { method: 'notes.list', name: 'a folder of 1,025 characters', params: { folder: tooLong(LIMITS.maxPathLength) }, code: 'BAD_REQUEST' },
    { method: 'notes.list', name: 'cursor ""', params: { cursor: '' }, code: 'BAD_REQUEST' },
    { method: 'notes.list', name: 'a cursor of 1,025 characters', params: { cursor: tooLong(LIMITS.maxPathLength) }, code: 'BAD_REQUEST' },
    { method: 'notes.list', name: 'recursive "true"', params: { recursive: 'true' }, code: 'BAD_REQUEST' },
    { method: 'notes.list', name: 'recursive null', params: { recursive: null }, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'an unknown key', params: { query: 'x', extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'a missing query', params: {}, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'query ""', params: { query: '' }, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'a query of 201 characters', params: { query: tooLong(LIMITS.maxQueryLength) }, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'query "   "', params: { query: '   ' }, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'a query of a tab followed by a line feed', params: { query: '\t\n' }, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'a query of U+00A0 and U+3000', params: { query: '\u00a0\u3000' }, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'folder ""', params: { query: 'x', folder: '' }, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'a folder of 1,025 characters', params: { query: 'x', folder: tooLong(LIMITS.maxPathLength) }, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'limit 0', params: { query: 'x', limit: 0 }, code: 'BAD_REQUEST' },
    { method: 'notes.search', name: 'limit 51', params: { query: 'x', limit: LIMITS.searchMax + 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.read', name: 'an unknown key', params: { path: PATH, extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.read', name: 'a missing path', params: {}, code: 'BAD_REQUEST' },
    { method: 'notes.read', name: 'path ""', params: { path: '' }, code: 'BAD_REQUEST' },
    { method: 'notes.read', name: 'a path of 1,025 characters', params: { path: tooLong(LIMITS.maxPathLength) }, code: 'BAD_REQUEST' },
    { method: 'notes.read', name: 'a path holding a lone surrogate', params: { path: 'a\ud800.md' }, code: 'BAD_REQUEST' },
    { method: 'notes.read', name: 'heading ""', params: { path: PATH, heading: '' }, code: 'BAD_REQUEST' },
    { method: 'notes.read', name: 'a heading of 201 characters', params: { path: PATH, heading: tooLong(LIMITS.maxHeadingLength) }, code: 'BAD_REQUEST' },
    { method: 'notes.read', name: 'maxBytes 0', params: { path: PATH, maxBytes: 0 }, code: 'BAD_REQUEST' },
    { method: 'notes.read', name: 'maxBytes 1048577', params: { path: PATH, maxBytes: LIMITS.maxNoteBytes + 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.open', name: 'an unknown key', params: { path: PATH, extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.open', name: 'heading ""', params: { path: PATH, heading: '' }, code: 'BAD_REQUEST' },
    { method: 'notes.open', name: 'a heading of 201 characters', params: { path: PATH, heading: tooLong(LIMITS.maxHeadingLength) }, code: 'BAD_REQUEST' },
    { method: 'notes.create', name: 'an unknown key', params: { path: PATH, content: '', extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.create', name: 'a missing content', params: { path: PATH }, code: 'BAD_REQUEST' },
    { method: 'notes.create', name: 'content that is not a string', params: { path: PATH, content: 1 }, code: 'BAD_REQUEST' },
    {
      method: 'notes.create',
      name: 'content one byte over the largest note',
      params: { path: PATH, content: `${'\u00e9'.repeat(LIMITS.maxNoteBytes / 2)}a` },
      code: 'TOO_LARGE',
    },
    { method: 'notes.create', name: "content holding '\\ud800'", params: { path: PATH, content: 'a\ud800' }, code: 'BAD_REQUEST' },
    {
      method: 'notes.create',
      name: "content past maxNoteBytes with '\\ud800'",
      params: { path: PATH, content: `${longest(LIMITS.maxNoteBytes)}\ud800` },
      code: 'BAD_REQUEST',
    },
    { method: 'notes.append', name: 'an unknown key', params: { path: PATH, content: 'x', extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.append', name: 'content ""', params: { path: PATH, content: '' }, code: 'BAD_REQUEST' },
    {
      method: 'notes.append',
      name: 'content one byte over maxAdditionBytes',
      params: { path: PATH, content: `${'\u00e9'.repeat(LIMITS.maxAdditionBytes / 2)}a` },
      code: 'TOO_LARGE',
    },
    { method: 'notes.append', name: "content holding '\\ud800'", params: { path: PATH, content: '\ud800' }, code: 'BAD_REQUEST' },
    { method: 'notes.insertAfterHeading', name: 'an unknown key', params: { path: PATH, heading: 'H', content: 'x', extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.insertAfterHeading', name: 'a missing heading', params: { path: PATH, content: 'x' }, code: 'BAD_REQUEST' },
    { method: 'notes.insertAfterHeading', name: 'heading ""', params: { path: PATH, heading: '', content: 'x' }, code: 'BAD_REQUEST' },
    {
      method: 'notes.insertAfterHeading',
      name: 'a heading of 201 characters',
      params: { path: PATH, heading: tooLong(LIMITS.maxHeadingLength), content: 'x' },
      code: 'BAD_REQUEST',
    },
    { method: 'notes.insertAfterHeading', name: 'content ""', params: { path: PATH, heading: 'H', content: '' }, code: 'BAD_REQUEST' },
    {
      method: 'notes.insertAfterHeading',
      name: 'content one byte over maxAdditionBytes',
      params: { path: PATH, heading: 'H', content: tooLong(LIMITS.maxAdditionBytes) },
      code: 'TOO_LARGE',
    },
    { method: 'notes.insertAfterHeading', name: "content holding '\\ud800'", params: { path: PATH, heading: 'H', content: '\ud800' }, code: 'BAD_REQUEST' },
    { method: 'notes.insertAfterHeading', name: 'position "middle"', params: { path: PATH, heading: 'H', content: 'x', position: 'middle' }, code: 'BAD_REQUEST' },
    { method: 'notes.replace', name: 'an unknown key', params: { path: PATH, oldText: 'a', newText: 'b', extra: 1 }, code: 'BAD_REQUEST' },
    {
      method: 'notes.replace',
      name: 'an expectedSha256 of 63 characters',
      params: { path: PATH, oldText: 'a', newText: 'b', expectedSha256: SHA.slice(1) },
      code: 'BAD_REQUEST',
    },
    {
      method: 'notes.replace',
      name: 'an expectedSha256 of 65 characters',
      params: { path: PATH, oldText: 'a', newText: 'b', expectedSha256: `${SHA}a` },
      code: 'BAD_REQUEST',
    },
    { method: 'notes.replace', name: 'oldText ""', params: { path: PATH, oldText: '', newText: 'b' }, code: 'BAD_REQUEST' },
    {
      method: 'notes.replace',
      name: 'oldText one byte over the largest note',
      params: { path: PATH, oldText: tooLong(LIMITS.maxNoteBytes), newText: 'b' },
      code: 'TOO_LARGE',
    },
    {
      method: 'notes.replace',
      name: 'newText one byte over the largest note',
      params: { path: PATH, oldText: 'a', newText: tooLong(LIMITS.maxNoteBytes) },
      code: 'TOO_LARGE',
    },
    { method: 'notes.replace', name: "oldText holding '\\ud800'", params: { path: PATH, oldText: '\ud800', newText: 'b' }, code: 'BAD_REQUEST' },
    { method: 'notes.replace', name: "newText holding '\\udc00'", params: { path: PATH, oldText: 'a', newText: '\udc00' }, code: 'BAD_REQUEST' },
    { method: 'notes.setProperty', name: 'an unknown key', params: { path: PATH, key: 'k', value: null, extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'notes.setProperty', name: 'a missing value', params: { path: PATH, key: 'k' }, code: 'BAD_REQUEST' },
    { method: 'changes.list', name: 'an unknown key', params: { extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'changes.list', name: 'limit 0', params: { limit: 0 }, code: 'BAD_REQUEST' },
    { method: 'changes.list', name: 'limit 51', params: { limit: LIMITS.changesMax + 1 }, code: 'BAD_REQUEST' },
    { method: 'changes.undo', name: 'an unknown key', params: { id: 'abcdef012345', extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'changes.undo', name: 'an id of 11 characters', params: { id: 'abcdef01234' }, code: 'BAD_REQUEST' },
    { method: 'changes.undo', name: 'an id of 13 characters', params: { id: 'abcdef0123456' }, code: 'BAD_REQUEST' },
    { method: 'changes.undo', name: 'the id "zzzzzzzzzzzz"', params: { id: 'zzzzzzzzzzzz' }, code: 'BAD_REQUEST' },
    { method: 'lessons.recall', name: 'an unknown key', params: { query: 'x', folder: 'Lessons' }, code: 'BAD_REQUEST' },
    { method: 'lessons.recall', name: 'no query', params: {}, code: 'BAD_REQUEST' },
    { method: 'lessons.recall', name: 'a query of whitespace', params: { query: ' ' }, code: 'BAD_REQUEST' },
    { method: 'lessons.recall', name: 'a query that is too long', params: { query: tooLong(200) }, code: 'BAD_REQUEST' },
    { method: 'lessons.recall', name: 'a limit of 0', params: { query: 'x', limit: 0 }, code: 'BAD_REQUEST' },
    { method: 'lessons.recall', name: 'a limit of 21', params: { query: 'x', limit: 21 }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: 'an unknown key', params: { title: 't', statement: 's', confirmed: true }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: 'no title', params: { statement: 's' }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: 'an empty title', params: { title: '', statement: 's' }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: 'a title that is too long', params: { title: tooLong(120), statement: 's' }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: 'an empty statement', params: { title: 't', statement: '' }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: 'a statement that is too long', params: { title: 't', statement: tooLong(2000) }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: 'empty evidence', params: { title: 't', statement: 's', evidence: '' }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: 'evidence that is too long', params: { title: 't', statement: 's', evidence: tooLong(8000) }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: 'no sources in the list', params: { title: 't', statement: 's', sources: [] }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: 'one source alone', params: { title: 't', statement: 's', sources: [PATH] }, code: 'BAD_REQUEST' },
    { method: 'lessons.remember', name: '13 sources', params: { title: 't', statement: 's', sources: Array.from({ length: 13 }, () => PATH) }, code: 'BAD_REQUEST' },
    { method: 'lessons.mark', name: 'an unknown key', params: { path: PATH, verdict: 'helped', helped: 9 }, code: 'BAD_REQUEST' },
    { method: 'lessons.mark', name: 'another verdict', params: { path: PATH, verdict: 'confirmed' }, code: 'BAD_REQUEST' },
    { method: 'lessons.mark', name: 'an empty note', params: { path: PATH, verdict: 'helped', note: '' }, code: 'BAD_REQUEST' },
    { method: 'lessons.mark', name: 'a note that is too long', params: { path: PATH, verdict: 'helped', note: tooLong(500) }, code: 'BAD_REQUEST' },
    { method: 'lessons.review', name: 'an unknown key', params: { extra: 1 }, code: 'BAD_REQUEST' },
    { method: 'lessons.review', name: 'a level of -1', params: { level: -1 }, code: 'BAD_REQUEST' },
    { method: 'lessons.review', name: 'a level of 9', params: { level: 9 }, code: 'BAD_REQUEST' },
    { method: 'lessons.review', name: 'a limit of 0', params: { limit: 0 }, code: 'BAD_REQUEST' },
    { method: 'lessons.review', name: 'a limit of 11', params: { limit: 11 }, code: 'BAD_REQUEST' },
  ];

  it.each(refused)('$method refuses $name with $code', ({ method, params, code }) => {
    expect(codeOf(parseParams(method, params))).toBe(code);
  });

  it('gives a message of the form params.limit: must be an integer from 1 to 1000', () => {
    expect(parseParams('notes.list', { limit: 0 })).toStrictEqual(badRequest(`params.limit: must be an integer from 1 to ${LIMITS.listMax}`));
  });

  it('refuses an own key named __proto__ built from JSON text', () => {
    const params: unknown = JSON.parse('{"path":"a.md","__proto__":{"heading":"H"}}');
    expect(parseParams('notes.read', params)).toStrictEqual(badRequest('params.__proto__: is not an allowed key'));
  });

  describe('notes.setProperty keys', () => {
    const withKey = (key: unknown) => parseParams('notes.setProperty', { path: PATH, key, value: 'v' });

    it.each([
      { name: '""', key: '' },
      { name: '"-a"', key: '-a' },
      { name: '" a"', key: ' a' },
      { name: '"a "', key: 'a ' },
      { name: '"a:b"', key: 'a:b' },
      { name: '"a.b"', key: 'a.b' },
      { name: 'a key holding a line feed', key: 'a\nb' },
      { name: 'a key holding U+200B', key: 'a\u200bb' },
      { name: '"__proto__"', key: '__proto__' },
      { name: 'a key of 65 characters', key: tooLong(LIMITS.propertyKeyMax) },
      { name: 'a key holding a lone surrogate', key: 'a\ud800' },
      { name: 'a key that is not a string', key: 1 },
    ])('refuses $name', ({ key }) => {
      expect(codeOf(withKey(key))).toBe('BAD_REQUEST');
    });

    it.each([
      { name: '"my key-1"', key: 'my key-1' },
      { name: '"_x"', key: '_x' },
      { name: '"1st"', key: '1st' },
      { name: '"constructor"', key: 'constructor' },
      { name: 'two Han characters', key: '\u6807\u7b7e' },
      { name: '"\\u00dcberschrift" (composed)', key: '\u00dcberschrift' },
      { name: '"e\\u0301tat" (decomposed)', key: 'e\u0301tat' },
      { name: 'a key of 64 characters', key: longest(LIMITS.propertyKeyMax) },
    ])('accepts $name and returns it as sent', ({ key }) => {
      expect(withKey(key)).toStrictEqual(ok({ method: 'notes.setProperty', params: { path: PATH, key, value: 'v' } }));
    });
  });

  describe('notes.setProperty values', () => {
    const withValue = (value: unknown) => parseParams('notes.setProperty', { path: PATH, key: 'k', value });

    it.each([
      { name: 'Infinity', value: Number.POSITIVE_INFINITY },
      { name: 'NaN', value: Number.NaN },
      { name: 'a list of 65 items', value: Array.from({ length: LIMITS.propertyListMax + 1 }, () => 'a') },
      { name: 'a list item of 257 characters', value: [tooLong(LIMITS.propertyListItemMax)] },
      { name: 'a nested list', value: [['a']] },
      { name: 'a list holding a number', value: ['a', 1] },
      { name: 'a string of 1,025 characters', value: tooLong(LIMITS.propertyTextMax) },
      { name: 'a string holding a lone surrogate', value: '\ud800' },
      { name: 'a list item holding a lone surrogate', value: ['\udc00'] },
      { name: 'an object', value: { a: 1 } },
    ])('refuses $name', ({ value }) => {
      expect(codeOf(withValue(value))).toBe('BAD_REQUEST');
    });

    it.each([
      { name: 'null', value: null },
      { name: 'true', value: true },
      { name: 'false', value: false },
      { name: '3.5', value: 3.5 },
      { name: '"x"', value: 'x' },
      { name: '""', value: '' },
      { name: '["a","b"]', value: ['a', 'b'] },
      { name: '[]', value: [] },
      { name: 'a string of 1,024 characters', value: longest(LIMITS.propertyTextMax) },
      { name: 'a list of 64 items of 256 characters', value: Array.from({ length: LIMITS.propertyListMax }, () => longest(LIMITS.propertyListItemMax)) },
    ])('accepts $name', ({ value }) => {
      expect(withValue(value)).toStrictEqual(ok({ method: 'notes.setProperty', params: { path: PATH, key: 'k', value } }));
    });
  });
});
