import { closeSync, constants, openSync, readFileSync } from 'node:fs';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { checkOwnedFile, writeOwnedFile } from './runtimeDir';

export type Descriptor = { readonly protocol: number; readonly vaultKey: string; readonly vaultName: string; readonly vaultPath: string; readonly socketPath: string; readonly token: string; readonly pid: number; readonly startedAt: string };

type Fields = Readonly<Record<string, unknown>>;

const KEYS: readonly string[] = ['protocol', 'vaultKey', 'vaultName', 'vaultPath', 'socketPath', 'token', 'pid', 'startedAt'];
const VAULT_KEY = /^[0-9a-f]{16}$/u;
const TOKEN = /^[0-9a-f]{64}$/u;
const SOME_TEXT = /^[\s\S]+$/u;

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

const integerOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) ? value : undefined);

const textOf = (value: unknown, pattern: RegExp): string | undefined => (typeof value === 'string' && pattern.test(value) ? value : undefined);

const parseJson = (content: string): Result<unknown, string> => {
  try {
    const value: unknown = JSON.parse(content);
    return ok(value);
  } catch {
    return err('The descriptor is not valid JSON.');
  }
};

const checkKeys = (fields: Fields): Result<true, string> => {
  if (Object.keys(fields).some((key) => !KEYS.includes(key))) return err('The descriptor holds a key that is not allowed.');
  const missing = KEYS.find((key) => !Object.hasOwn(fields, key));
  if (missing !== undefined) return err(`The descriptor has no ${missing}.`);
  return ok(true);
};

const descriptorOf = (fields: Fields): Descriptor | undefined => {
  const protocol = integerOf(fields['protocol']);
  const vaultKey = textOf(fields['vaultKey'], VAULT_KEY);
  const vaultName = textOf(fields['vaultName'], SOME_TEXT);
  const vaultPath = textOf(fields['vaultPath'], SOME_TEXT);
  const socketPath = textOf(fields['socketPath'], SOME_TEXT);
  const token = textOf(fields['token'], TOKEN);
  const pid = integerOf(fields['pid']);
  const startedAt = textOf(fields['startedAt'], SOME_TEXT);
  if (protocol === undefined || vaultKey === undefined || vaultName === undefined || vaultPath === undefined) return undefined;
  if (socketPath === undefined || token === undefined || pid === undefined || startedAt === undefined) return undefined;
  return { protocol, vaultKey, vaultName, vaultPath, socketPath, token, pid, startedAt };
};

export const parseDescriptor = (content: string): Result<Descriptor, string> => {
  const json = parseJson(content);
  if (!json.ok) return json;
  if (!isFields(json.value)) return err('The descriptor is not a JSON object.');
  const keys = checkKeys(json.value);
  if (!keys.ok) return keys;
  const descriptor = descriptorOf(json.value);
  if (descriptor === undefined) return err('The descriptor has a field of the wrong type or form.');
  return ok(descriptor);
};

export const writeDescriptor = (file: string, descriptor: Descriptor): void => {
  const { protocol, vaultKey, vaultName, vaultPath, socketPath, token, pid, startedAt } = descriptor;
  writeOwnedFile(file, `${JSON.stringify({ protocol, vaultKey, vaultName, vaultPath, socketPath, token, pid, startedAt })}\n`);
};

const readWithoutFollowing = (file: string): Result<string, string> => {
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      return ok(readFileSync(fd, 'utf8'));
    } finally {
      closeSync(fd);
    }
  } catch {
    return err(`${file} cannot be read.`);
  }
};

export const readDescriptor = (file: string, uid: number): Result<Descriptor, string> => {
  const owned = checkOwnedFile(file, uid);
  if (!owned.ok) return owned;
  const content = readWithoutFollowing(file);
  if (!content.ok) return content;
  return parseDescriptor(content.value);
};
