import { err, ok } from '../shared/result';
import type { Err, Result } from '../shared/result';
import { isWellFormed } from './utf8';

export type Issue = { readonly at: string; readonly problem: string };
export type Validator<T> = (value: unknown, at: string) => Result<T, Issue>;

const SHOWN_KEY_LENGTH = 64;
const HEX_DIGITS = /^[0-9a-fA-F]*$/u;

const refuse = (at: string, problem: string): Err<Issue> => err({ at, problem });

const isList = (value: unknown): value is readonly unknown[] => Array.isArray(value);

const shownKey = (key: string): string => Array.from(key).slice(0, SHOWN_KEY_LENGTH).join('');

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !isList(value);

export const exactKeys = (
  value: unknown,
  at: string,
  required: readonly string[],
  optional: readonly string[],
): Result<Record<string, unknown>, Issue> => {
  if (!isRecord(value)) return refuse(at, 'must be an object');
  const unknownKey = Object.keys(value).find((key) => !required.includes(key) && !optional.includes(key));
  if (unknownKey !== undefined) return refuse(`${at}.${shownKey(unknownKey)}`, 'is not an allowed key');
  const missingKey = required.find((key) => !Object.hasOwn(value, key));
  if (missingKey !== undefined) return refuse(`${at}.${missingKey}`, 'is required');
  return ok(value);
};

export const text =
  (min: number, max: number): Validator<string> =>
  (value, at) => {
    if (typeof value !== 'string') return refuse(at, 'must be a string');
    if (!isWellFormed(value)) return refuse(at, 'must be well-formed Unicode');
    if (value.length < min || value.length > max) return refuse(at, `must be from ${min} to ${max} characters long`);
    return ok(value);
  };

export const integer =
  (min: number, max: number): Validator<number> =>
  (value, at) =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
      ? ok(value)
      : refuse(at, `must be an integer from ${min} to ${max}`);

export const finiteNumber: Validator<number> = (value, at) =>
  typeof value === 'number' && Number.isFinite(value) ? ok(value) : refuse(at, 'must be a finite number');

export const flag: Validator<boolean> = (value, at) =>
  typeof value === 'boolean' ? ok(value) : refuse(at, 'must be true or false');

export const oneOf = <const T extends readonly string[]>(options: T): Validator<T[number]> => {
  const isOption = (value: unknown): value is T[number] => options.some((option) => option === value);
  return (value, at) => (isOption(value) ? ok(value) : refuse(at, `must be one of: ${options.join(', ')}`));
};

export const listOf =
  <T>(item: Validator<T>, max: number, min = 0): Validator<readonly T[]> =>
  (value, at) => {
    if (!isList(value)) return refuse(at, 'must be a list');
    if (value.length > max) return refuse(at, `must hold at most ${max} items`);
    if (value.length < min) return refuse(at, `must hold at least ${min} items`);
    const items: T[] = [];
    for (const [index, entry] of value.entries()) {
      const checked = item(entry, `${at}[${index}]`);
      if (!checked.ok) return checked;
      items.push(checked.value);
    }
    return ok(items);
  };

export const hex =
  (length: number): Validator<string> =>
  (value, at) => {
    if (typeof value !== 'string' || value.length !== length || !HEX_DIGITS.test(value)) {
      return refuse(at, `must be ${length} hexadecimal characters`);
    }
    return ok(value.toLowerCase());
  };
