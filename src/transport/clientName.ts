import { PERSON } from '../core/events';
import { LIMITS } from '../shared/protocol';

export const UNKNOWN_CLIENT = 'unknown';

const FALLBACK_NAME = 'agent';
const NOT_ALLOWED = /[^A-Za-z0-9 ._-]/gu;
const SPACE_RUNS = / {2,}/gu;
const RESERVED: readonly string[] = [PERSON, UNKNOWN_CLIENT];

const withoutEdgeSpaces = (text: string): string => text.replace(/^ /u, '').replace(/ $/u, '');

const cut = (text: string): string => text.slice(0, LIMITS.clientNameMax).replace(/ $/u, '');

export const cleanClientName = (name: string): string => {
  const cleaned = cut(withoutEdgeSpaces(name.replace(NOT_ALLOWED, '').replace(SPACE_RUNS, ' ')));
  if (cleaned === '' || RESERVED.includes(cleaned.toLowerCase())) return FALLBACK_NAME;
  return cleaned;
};
