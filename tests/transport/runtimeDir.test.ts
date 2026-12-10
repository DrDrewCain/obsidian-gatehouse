import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RUNTIME_DIR_NAME,
  checkOwnedFile,
  checkOwnedSocket,
  checkRuntimeDir,
  checkSocketPath,
  descriptorPathFor,
  ensureRuntimeDir,
  launcherPathFor,
  logPathFor,
  runtimeDirIn,
  socketPathFor,
  vaultKeyFor,
  writeOwnedFile,
} from '../../src/transport/runtimeDir';

const currentUid = (): number => {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('these tests need a system with user ids');
  return uid;
};

const modeOf = (path: string): number => lstatSync(path).mode & 0o777;

const temporaryNames = (dir: string): string[] => readdirSync(dir).filter((name) => name.endsWith('.tmp'));

let base = '';

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'ghr-'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const directoryWithMode = (name: string, mode: number): string => {
  const dir = join(base, name);
  mkdirSync(dir);
  chmodSync(dir, mode);
  return dir;
};

const fileWithMode = (name: string, mode: number): string => {
  const file = join(base, name);
  writeFileSync(file, 'content');
  chmodSync(file, mode);
  return file;
};

describe('runtime directory paths', () => {
  it('names the runtime directory inside the home directory', () => {
    expect(RUNTIME_DIR_NAME).toBe('.obsidian-gatehouse');
    expect(runtimeDirIn(base)).toBe(join(base, '.obsidian-gatehouse'));
  });

  it('names the socket, the descriptor, the log and the launcher', () => {
    expect(socketPathFor(base, '0123456789abcdef')).toBe(join(base, '0123456789abcdef.sock'));
    expect(descriptorPathFor(base, '0123456789abcdef')).toBe(join(base, '0123456789abcdef.json'));
    expect(logPathFor(base, '0123456789abcdef')).toBe(join(base, '0123456789abcdef.log'));
    expect(launcherPathFor(base)).toBe(join(base, 'launcher.js'));
  });
});

describe('vaultKeyFor', () => {
  it('returns 16 lowercase hex characters and is stable', () => {
    const key = vaultKeyFor('vaults/Notes');
    expect(key).toMatch(/^[0-9a-f]{16}$/u);
    expect(vaultKeyFor('vaults/Notes')).toBe(key);
    expect(vaultKeyFor('vaults/Other')).not.toBe(key);
  });

  it('is the first 16 hex characters of the SHA-256 of the path in UTF-8', () => {
    const path = 'vaults/Caf\u00e9';
    const expected = createHash('sha256').update(Buffer.from(path, 'utf8')).digest('hex').slice(0, 16);
    expect(vaultKeyFor(path)).toBe(expected);
  });
});

describe('ensureRuntimeDir', () => {
  it('creates a missing directory with mode 0700', () => {
    const dir = join(base, 'rt');
    expect(ensureRuntimeDir(dir, currentUid())).toEqual({ ok: true, value: true });
    expect(lstatSync(dir).isDirectory()).toBe(true);
    expect(modeOf(dir)).toBe(0o700);
  });

  it('accepts an existing 0700 directory', () => {
    const dir = directoryWithMode('rt', 0o700);
    expect(ensureRuntimeDir(dir, currentUid())).toEqual({ ok: true, value: true });
  });

  it('refuses a directory with mode 0755', () => {
    const dir = directoryWithMode('rt', 0o755);
    expect(ensureRuntimeDir(dir, currentUid()).ok).toBe(false);
    expect(modeOf(dir)).toBe(0o755);
  });

  it('refuses a symbolic link to a 0700 directory', () => {
    const target = directoryWithMode('real', 0o700);
    const link = join(base, 'rt');
    symlinkSync(target, link);
    expect(ensureRuntimeDir(link, currentUid()).ok).toBe(false);
  });

  it('refuses a path that is a file', () => {
    const file = fileWithMode('rt', 0o600);
    expect(ensureRuntimeDir(file, currentUid()).ok).toBe(false);
  });

  it('refuses a directory owned by another user', () => {
    const dir = directoryWithMode('rt', 0o700);
    expect(ensureRuntimeDir(dir, currentUid() + 1).ok).toBe(false);
  });

  it('refuses a missing directory whose parent is missing, and creates nothing', () => {
    const dir = join(base, 'absent', 'rt');
    expect(ensureRuntimeDir(dir, currentUid()).ok).toBe(false);
    expect(existsSync(join(base, 'absent'))).toBe(false);
  });
});

describe('checkRuntimeDir', () => {
  it('refuses a missing directory and leaves it missing', () => {
    const dir = join(base, 'rt');
    expect(checkRuntimeDir(dir, currentUid()).ok).toBe(false);
    expect(existsSync(dir)).toBe(false);
  });

  it('accepts an existing 0700 directory', () => {
    const dir = directoryWithMode('rt', 0o700);
    expect(checkRuntimeDir(dir, currentUid())).toEqual({ ok: true, value: true });
  });

  it('refuses a directory with mode 0755', () => {
    const dir = directoryWithMode('rt', 0o755);
    expect(checkRuntimeDir(dir, currentUid()).ok).toBe(false);
  });

  it('refuses a symbolic link to a 0700 directory', () => {
    const target = directoryWithMode('real', 0o700);
    const link = join(base, 'rt');
    symlinkSync(target, link);
    expect(checkRuntimeDir(link, currentUid()).ok).toBe(false);
  });

  it('refuses a path that is a file', () => {
    const file = fileWithMode('rt', 0o600);
    expect(checkRuntimeDir(file, currentUid()).ok).toBe(false);
  });

  it('refuses a directory owned by another user', () => {
    const dir = directoryWithMode('rt', 0o700);
    expect(checkRuntimeDir(dir, currentUid() + 1).ok).toBe(false);
  });
});

describe('checkOwnedFile', () => {
  it('accepts a 0600 file', () => {
    const file = fileWithMode('f.json', 0o600);
    expect(checkOwnedFile(file, currentUid())).toEqual({ ok: true, value: true });
  });

  it('refuses a 0644 file', () => {
    const file = fileWithMode('f.json', 0o644);
    expect(checkOwnedFile(file, currentUid()).ok).toBe(false);
  });

  it('refuses a directory', () => {
    const dir = directoryWithMode('f.json', 0o700);
    expect(checkOwnedFile(dir, currentUid()).ok).toBe(false);
  });

  it('refuses a symbolic link to a 0600 file', () => {
    const target = fileWithMode('real.json', 0o600);
    const link = join(base, 'f.json');
    symlinkSync(target, link);
    expect(checkOwnedFile(link, currentUid()).ok).toBe(false);
  });

  it('refuses a missing file', () => {
    expect(checkOwnedFile(join(base, 'f.json'), currentUid()).ok).toBe(false);
  });

  it('refuses a file owned by another user', () => {
    const file = fileWithMode('f.json', 0o600);
    expect(checkOwnedFile(file, currentUid() + 1).ok).toBe(false);
  });
});

describe('checkSocketPath', () => {
  it('passes an absolute path of 100 bytes', () => {
    const path = `/${'a'.repeat(99)}`;
    expect(Buffer.byteLength(path)).toBe(100);
    expect(checkSocketPath(path)).toEqual({ ok: true, value: true });
  });

  it('refuses a path of 101 bytes and names both numbers', () => {
    const path = `/${'a'.repeat(100)}`;
    expect(checkSocketPath(path)).toEqual({ ok: false, error: 'The socket path is too long: 101 bytes, at most 100.' });
  });

  it('counts bytes and not characters', () => {
    const multi = `/${'\u00e9'.repeat(51)}`;
    expect(Buffer.byteLength(multi)).toBe(103);
    expect(checkSocketPath(multi)).toEqual({ ok: false, error: 'The socket path is too long: 103 bytes, at most 100.' });
    const mixed = `/${'a'.repeat(88)}${'\u00e9'.repeat(7)}`;
    expect(mixed.length).toBe(96);
    expect(Buffer.byteLength(mixed)).toBe(103);
    expect(checkSocketPath(mixed).ok).toBe(false);
  });

  it('refuses a path of 90 characters and 102 bytes', () => {
    const path = `/${'a'.repeat(77)}${'\u00e9'.repeat(12)}`;
    expect(path.length).toBe(90);
    expect(Buffer.byteLength(path)).toBe(102);
    expect(checkSocketPath(path)).toEqual({ ok: false, error: 'The socket path is too long: 102 bytes, at most 100.' });
  });

  it('refuses a relative path', () => {
    expect(checkSocketPath('rt/a.sock')).toEqual({ ok: false, error: 'The socket path must be an absolute path.' });
  });
});

describe('checkOwnedSocket', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });

  const listeningSocket = async (name: string, mode: number): Promise<string> => {
    const path = join(base, name);
    const server = createServer();
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen({ path }, resolve);
    });
    chmodSync(path, mode);
    return path;
  };

  it('passes a listening socket of mode 0600 that the user owns', async () => {
    const path = await listeningSocket('s.sock', 0o600);
    expect(checkOwnedSocket(path, currentUid())).toEqual({ ok: true, value: true });
  });

  it('refuses the same socket with mode 0660 and with mode 0606', async () => {
    const group = await listeningSocket('g.sock', 0o660);
    const others = await listeningSocket('o.sock', 0o606);
    const sentence = `${group} must give no permission to group or others.`;
    expect(checkOwnedSocket(group, currentUid())).toEqual({ ok: false, error: sentence });
    expect(checkOwnedSocket(others, currentUid())).toEqual({ ok: false, error: `${others} must give no permission to group or others.` });
  });

  it('refuses a socket checked against another user id', async () => {
    const path = await listeningSocket('s.sock', 0o600);
    expect(checkOwnedSocket(path, currentUid() + 1)).toEqual({ ok: false, error: `${path} is not owned by the current user.` });
  });

  it('refuses a path where nothing is', () => {
    const path = join(base, 'none.sock');
    expect(checkOwnedSocket(path, currentUid())).toEqual({ ok: false, error: `${path} does not exist.` });
  });

  it('refuses a symbolic link to a good socket', async () => {
    const target = await listeningSocket('real.sock', 0o600);
    const link = join(base, 'link.sock');
    symlinkSync(target, link);
    expect(checkOwnedSocket(link, currentUid())).toEqual({ ok: false, error: `${link} is a symbolic link, not a socket.` });
  });

  it('refuses a regular file', () => {
    const file = fileWithMode('f.sock', 0o600);
    expect(checkOwnedSocket(file, currentUid())).toEqual({ ok: false, error: `${file} is not a socket.` });
  });
});

describe('writeOwnedFile', () => {
  it('writes a new file with mode 0600 and leaves no temporary file behind', () => {
    const file = join(base, 'f.json');
    writeOwnedFile(file, 'first');
    expect(readFileSync(file, 'utf8')).toBe('first');
    expect(modeOf(file)).toBe(0o600);
    expect(temporaryNames(base)).toEqual([]);
  });

  it('replaces existing content, and the result has mode 0600', () => {
    const file = fileWithMode('f.json', 0o644);
    writeOwnedFile(file, 'second');
    expect(readFileSync(file, 'utf8')).toBe('second');
    expect(modeOf(file)).toBe(0o600);
    expect(temporaryNames(base)).toEqual([]);
  });

  it('throws onto a target that is a directory with a file in it, and leaves no temporary file behind', () => {
    const target = directoryWithMode('f.json', 0o700);
    writeFileSync(join(target, 'inside'), 'kept');
    expect(() => writeOwnedFile(target, 'content')).toThrow();
    expect(temporaryNames(base)).toEqual([]);
    expect(readFileSync(join(target, 'inside'), 'utf8')).toBe('kept');
  });

  it('throws when the directory does not exist', () => {
    expect(() => writeOwnedFile(join(base, 'absent', 'f.json'), 'content')).toThrow();
  });
});
