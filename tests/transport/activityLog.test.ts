import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActivityLog } from '../../src/transport/activityLog';
import type { ActivityEntry } from '../../src/transport/activityLog';

const ALLOWED_KEYS = ['time', 'client', 'method', 'path', 'ok', 'code', 'changeId'];

const entry = (index: number): ActivityEntry => ({
  time: `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
  client: 'Claude Code',
  method: 'notes.read',
  path: `Notes/${index}.md`,
  ok: true,
});

const lineOf = (value: ActivityEntry): string => `${JSON.stringify(value)}\n`;

const parsedLines = (file: string): unknown[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line): unknown => JSON.parse(line));

const keysOf = (value: unknown): string[] => (typeof value === 'object' && value !== null ? Object.keys(value) : []);

const counter = () => {
  let count = 0;
  return {
    calls: (): number => count,
    call: (): void => {
      count += 1;
    },
  };
};

let base = '';

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'gha-'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('createActivityLog', () => {
  it('adds one line of JSON with only the allowed keys for each record', () => {
    const file = join(base, 'k.log');
    const log = createActivityLog(file, 1024 * 1024, 10, () => undefined);
    const full: ActivityEntry = { time: '2026-01-01T00:00:00.000Z', client: 'agent', method: 'notes.append', path: 'a.md', ok: true, changeId: '0123456789ab' };
    const refused: ActivityEntry = { time: '2026-01-01T00:00:01.000Z', client: 'unknown', method: 'unknown', ok: false, code: 'UNAUTHORIZED' };
    const smuggled = { ...entry(2), token: 'secret', content: 'note text' };
    log.record(full);
    log.record(refused);
    log.record(smuggled);
    const written = parsedLines(file);
    expect(written).toEqual([full, refused, entry(2)]);
    for (const line of written) {
      expect(keysOf(line).every((key) => ALLOWED_KEYS.includes(key))).toBe(true);
    }
    expect(readFileSync(file, 'utf8')).not.toContain('secret');
    expect(log.recent()).toEqual([full, refused, entry(2)]);
  });

  it('creates the file with mode 0600', () => {
    const file = join(base, 'k.log');
    createActivityLog(file, 1024 * 1024, 10, () => undefined).record(entry(1));
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
  });

  it('returns the newest entries, at most memoryEntries, oldest first', () => {
    const log = createActivityLog(join(base, 'k.log'), 1024 * 1024, 3, () => undefined);
    for (const index of [1, 2, 3, 4, 5]) log.record(entry(index));
    expect(log.recent()).toEqual([entry(3), entry(4), entry(5)]);
  });

  it('appends to a log that already exists', () => {
    const file = join(base, 'k.log');
    writeFileSync(file, lineOf(entry(1)), { mode: 0o600 });
    createActivityLog(file, 1024 * 1024, 10, () => undefined).record(entry(2));
    expect(parsedLines(file)).toEqual([entry(1), entry(2)]);
  });

  it('renames the file to .log.1 and starts a new one when it would pass maxBytes', () => {
    const file = join(base, 'k.log');
    const lineBytes = Buffer.byteLength(lineOf(entry(1)));
    const log = createActivityLog(file, lineBytes * 2, 10, () => undefined);
    log.record(entry(1));
    log.record(entry(2));
    expect(existsSync(`${file}.1`)).toBe(false);
    log.record(entry(3));
    expect(parsedLines(`${file}.1`)).toEqual([entry(1), entry(2)]);
    expect(parsedLines(file)).toEqual([entry(3)]);
    log.record(entry(4));
    log.record(entry(5));
    expect(parsedLines(`${file}.1`)).toEqual([entry(3), entry(4)]);
    expect(parsedLines(file)).toEqual([entry(5)]);
  });

  it('does not throw for a file inside a directory that does not exist, keeps the entry and calls onWriteFailure once per record', () => {
    const failures = counter();
    const log = createActivityLog(join(base, 'absent', 'k.log'), 1024 * 1024, 10, failures.call);
    expect(() => log.record(entry(1))).not.toThrow();
    expect(failures.calls()).toBe(1);
    expect(() => log.record(entry(2))).not.toThrow();
    expect(failures.calls()).toBe(2);
    expect(log.recent()).toEqual([entry(1), entry(2)]);
  });

  it('does not throw when onWriteFailure throws', () => {
    const failures = counter();
    const log = createActivityLog(join(base, 'absent', 'k.log'), 1024 * 1024, 10, () => {
      failures.call();
      throw new Error('the status could not be shown');
    });
    expect(() => log.record(entry(1))).not.toThrow();
    expect(failures.calls()).toBe(1);
    expect(log.recent()).toEqual([entry(1)]);
  });

  it('calls onWriteFailure once and appends nothing when the full file cannot be renamed', () => {
    const file = join(base, 'k.log');
    const lineBytes = Buffer.byteLength(lineOf(entry(1)));
    const failures = counter();
    const log = createActivityLog(file, lineBytes, 10, failures.call);
    log.record(entry(1));
    mkdirSync(`${file}.1`);
    writeFileSync(join(`${file}.1`, 'inside'), 'kept');
    log.record(entry(2));
    expect(failures.calls()).toBe(1);
    expect(parsedLines(file)).toEqual([entry(1)]);
    expect(log.recent()).toEqual([entry(1), entry(2)]);
  });

  it('neither renames nor writes into a directory at the log path', () => {
    const file = join(base, 'k.log');
    mkdirSync(file);
    const failures = counter();
    createActivityLog(file, 1, 10, failures.call).record(entry(1));
    expect(failures.calls()).toBe(1);
    expect(lstatSync(file).isDirectory()).toBe(true);
    expect(existsSync(`${file}.1`)).toBe(false);
  });

  it('does not write through a symbolic link at the log path', () => {
    const target = join(base, 'elsewhere');
    writeFileSync(target, 'untouched');
    const file = join(base, 'k.log');
    symlinkSync(target, file);
    const failures = counter();
    createActivityLog(file, 1024 * 1024, 10, failures.call).record(entry(1));
    expect(failures.calls()).toBe(1);
    expect(readFileSync(target, 'utf8')).toBe('untouched');
  });
});
