import { chmodSync, lstatSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseDescriptor, readDescriptor, writeDescriptor } from '../../src/transport/descriptor';
import type { Descriptor } from '../../src/transport/descriptor';

const currentUid = (): number => {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('these tests need a system with user ids');
  return uid;
};

const descriptor: Descriptor = {
  protocol: 1,
  vaultKey: '0123456789abcdef',
  vaultName: 'Notes',
  vaultPath: 'vaults/Notes',
  socketPath: 'rt/0123456789abcdef.sock',
  token: 'ab'.repeat(32),
  pid: 4242,
  startedAt: '2026-01-01T00:00:00.000Z',
};

const fields: Readonly<Record<string, unknown>> = descriptor;

const withField = (key: string, value: unknown): string => JSON.stringify({ ...fields, [key]: value });

const withoutField = (key: string): string => JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([name]) => name !== key)));

let base = '';

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'ghd-'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('descriptor round trip', () => {
  it('reads back what was written, from a file with mode 0600', () => {
    const file = join(base, 'd.json');
    writeDescriptor(file, descriptor);
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    expect(readDescriptor(file, currentUid())).toEqual({ ok: true, value: descriptor });
  });

  it('writes only the known keys', () => {
    const file = join(base, 'd.json');
    const wider = { ...descriptor, extra: 'not written' };
    writeDescriptor(file, wider);
    expect(readDescriptor(file, currentUid())).toEqual({ ok: true, value: descriptor });
  });

  it('parses the text of a descriptor', () => {
    expect(parseDescriptor(JSON.stringify(descriptor))).toEqual({ ok: true, value: descriptor });
  });

  it('accepts another integer protocol version, for the launcher to judge', () => {
    expect(parseDescriptor(withField('protocol', 2))).toEqual({ ok: true, value: { ...descriptor, protocol: 2 } });
  });
});

describe('parseDescriptor refusals', () => {
  it('refuses invalid JSON', () => {
    expect(parseDescriptor('{"protocol": 1,').ok).toBe(false);
  });

  it('refuses JSON that is not an object', () => {
    expect(parseDescriptor('[]').ok).toBe(false);
    expect(parseDescriptor('null').ok).toBe(false);
    expect(parseDescriptor('"text"').ok).toBe(false);
  });

  it.each(Object.keys(descriptor))('refuses a descriptor missing the field %s', (key) => {
    expect(parseDescriptor(withoutField(key)).ok).toBe(false);
  });

  it('refuses an extra field', () => {
    expect(parseDescriptor(withField('extra', 'x')).ok).toBe(false);
  });

  it('refuses an extra field named __proto__', () => {
    expect(parseDescriptor(`${JSON.stringify(descriptor).slice(0, -1)},"__proto__":{}}`).ok).toBe(false);
  });

  it.each([
    ['63 hex characters', 'a'.repeat(63)],
    ['65 hex characters', 'a'.repeat(65)],
    ['a character that is not hex', `${'a'.repeat(63)}g`],
    ['upper-case hex', 'AB'.repeat(32)],
    ['a number', 12],
  ])('refuses a token of %s', (_label, token) => {
    expect(parseDescriptor(withField('token', token)).ok).toBe(false);
  });

  it.each([
    ['15 hex characters', 'a'.repeat(15)],
    ['upper-case hex', '0123456789ABCDEF'],
  ])('refuses a vault key of %s', (_label, vaultKey) => {
    expect(parseDescriptor(withField('vaultKey', vaultKey)).ok).toBe(false);
  });

  it.each([
    ['protocol', '1'],
    ['protocol', 1.5],
    ['pid', 1.5],
    ['pid', '4242'],
    ['vaultName', 5],
    ['vaultPath', null],
    ['socketPath', true],
    ['startedAt', 0],
  ])('refuses %s of the wrong type (%s)', (key, value) => {
    expect(parseDescriptor(withField(key, value)).ok).toBe(false);
  });
});

describe('readDescriptor refusals', () => {
  it('refuses a 0644 file', () => {
    const file = join(base, 'd.json');
    writeFileSync(file, JSON.stringify(descriptor));
    chmodSync(file, 0o644);
    expect(readDescriptor(file, currentUid()).ok).toBe(false);
  });

  it('refuses a symbolic link to a 0600 file', () => {
    const target = join(base, 'real.json');
    writeDescriptor(target, descriptor);
    const link = join(base, 'd.json');
    symlinkSync(target, link);
    expect(readDescriptor(link, currentUid()).ok).toBe(false);
  });

  it('refuses a missing file', () => {
    expect(readDescriptor(join(base, 'd.json'), currentUid()).ok).toBe(false);
  });

  it('refuses a file owned by another user', () => {
    const file = join(base, 'd.json');
    writeDescriptor(file, descriptor);
    expect(readDescriptor(file, currentUid() + 1).ok).toBe(false);
  });

  it('refuses a 0600 file that does not parse', () => {
    const file = join(base, 'd.json');
    writeFileSync(file, withoutField('token'));
    chmodSync(file, 0o600);
    expect(readDescriptor(file, currentUid()).ok).toBe(false);
  });
});
