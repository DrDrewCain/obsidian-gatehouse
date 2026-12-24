import { createHash, randomBytes } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { LIMITS } from '../shared/protocol';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';

export const RUNTIME_DIR_NAME = '.obsidian-gatehouse';

const VAULT_KEY_LENGTH = 16;
const TEMPORARY_SUFFIX_BYTES = 8;
const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;
const GROUP_AND_OTHER_BITS = 0o077;
const LAUNCHER_FILE = 'launcher.js';

export const runtimeDirIn = (homeDir: string): string => join(homeDir, RUNTIME_DIR_NAME);

export const vaultKeyFor = (realVaultPath: string): string =>
  createHash('sha256').update(realVaultPath, 'utf8').digest('hex').slice(0, VAULT_KEY_LENGTH);

export const socketPathFor = (runtimeDir: string, vaultKey: string): string => join(runtimeDir, `${vaultKey}.sock`);

export const descriptorPathFor = (runtimeDir: string, vaultKey: string): string => join(runtimeDir, `${vaultKey}.json`);

export const logPathFor = (runtimeDir: string, vaultKey: string): string => join(runtimeDir, `${vaultKey}.log`);

export const launcherPathFor = (runtimeDir: string): string => join(runtimeDir, LAUNCHER_FILE);

const hasErrorCode = (error: unknown, code: string): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === code;

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const statWithoutFollowing = (path: string): Result<Stats | undefined, string> => {
  try {
    return ok(lstatSync(path, { throwIfNoEntry: false }));
  } catch (error) {
    return err(`${path} cannot be examined: ${describeError(error)}`);
  }
};

const checkOwnership = (path: string, stats: Stats, uid: number): Result<true, string> => {
  if (stats.uid !== uid) return err(`${path} is not owned by the current user.`);
  if ((stats.mode & GROUP_AND_OTHER_BITS) !== 0) return err(`${path} must give no permission to group or others.`);
  return ok(true);
};

export const checkRuntimeDir = (runtimeDir: string, uid: number): Result<true, string> => {
  const stats = statWithoutFollowing(runtimeDir);
  if (!stats.ok) return stats;
  if (stats.value === undefined) return err(`${runtimeDir} does not exist.`);
  if (stats.value.isSymbolicLink()) return err(`${runtimeDir} is a symbolic link, not a directory.`);
  if (!stats.value.isDirectory()) return err(`${runtimeDir} is not a directory.`);
  return checkOwnership(runtimeDir, stats.value, uid);
};

const createDirectory = (runtimeDir: string): Result<true, string> => {
  try {
    mkdirSync(runtimeDir, { mode: DIRECTORY_MODE });
    return ok(true);
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) return ok(true);
    return err(`${runtimeDir} cannot be created: ${describeError(error)}`);
  }
};

export const ensureRuntimeDir = (runtimeDir: string, uid: number): Result<true, string> => {
  const created = createDirectory(runtimeDir);
  if (!created.ok) return created;
  return checkRuntimeDir(runtimeDir, uid);
};

type Kind = { readonly isWanted: (stats: Stats) => boolean; readonly linkNoun: string; readonly wanted: string };

const FILE_KIND: Kind = { isWanted: (stats) => stats.isFile(), linkNoun: 'file', wanted: 'a regular file' };
const SOCKET_KIND: Kind = { isWanted: (stats) => stats.isSocket(), linkNoun: 'socket', wanted: 'a socket' };

const checkOwnedEntry = (file: string, uid: number, kind: Kind): Result<true, string> => {
  const stats = statWithoutFollowing(file);
  if (!stats.ok) return stats;
  if (stats.value === undefined) return err(`${file} does not exist.`);
  if (stats.value.isSymbolicLink()) return err(`${file} is a symbolic link, not a ${kind.linkNoun}.`);
  if (!kind.isWanted(stats.value)) return err(`${file} is not ${kind.wanted}.`);
  return checkOwnership(file, stats.value, uid);
};

export const checkOwnedFile = (file: string, uid: number): Result<true, string> => checkOwnedEntry(file, uid, FILE_KIND);

export const checkOwnedSocket = (file: string, uid: number): Result<true, string> => checkOwnedEntry(file, uid, SOCKET_KIND);

export const checkSocketPath = (socketPath: string): Result<true, string> => {
  if (!isAbsolute(socketPath)) return err('The socket path must be an absolute path.');
  const bytes = Buffer.byteLength(socketPath, 'utf8');
  if (bytes <= LIMITS.socketPathMaxBytes) return ok(true);
  return err(`The socket path is too long: ${bytes} bytes, at most ${LIMITS.socketPathMaxBytes}.`);
};

const removeTemporary = (temporary: string): void => {
  try {
    unlinkSync(temporary);
  } catch {
    return;
  }
};

const writeAndClose = (fd: number, content: string): void => {
  try {
    writeFileSync(fd, content, 'utf8');
  } finally {
    closeSync(fd);
  }
};

export const writeOwnedFile = (file: string, content: string): void => {
  const temporary = `${file}.${randomBytes(TEMPORARY_SUFFIX_BYTES).toString('hex')}.tmp`;
  const fd = openSync(temporary, 'wx', FILE_MODE);
  try {
    writeAndClose(fd, content);
    renameSync(temporary, file);
  } catch (error) {
    removeTemporary(temporary);
    throw error;
  }
};
