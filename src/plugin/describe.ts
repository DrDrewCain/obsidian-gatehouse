import type { RequestEvent, ResultEvent } from '../core/events';
import { cutText } from '../core/search';
import type { ErrorCode } from '../shared/protocol';

const HIDDEN_CHARACTERS =
  /(?! |\u200d|\ufe0f)[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]|(?<!\p{Extended_Pictographic})\ufe0f|^ | $|(?<= ) |(?<!\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?)\u200d|\u200d(?!\p{Extended_Pictographic})/gu;
const PATH_SHOWN = 200;
const CODE_DIGITS = 4;
const NO_PATH = 'a note';

type RequestWords = (path: string, heading: string | null) => string;
type ResultWords = (path: string) => string;

const REQUEST_WORDS: Readonly<Record<RequestEvent['method'], RequestWords>> = {
  'vault.info': () => 'looking at the vault',
  'notes.list': () => 'listing notes',
  'notes.search': () => 'searching',
  'notes.read': (path) => `reading ${path}`,
  'notes.open': (path) => `opening ${path}`,
  'notes.create': (path) => `creating ${path}`,
  'notes.append': (path) => `adding to ${path}`,
  'notes.insertAfterHeading': (path, heading) => (heading === null ? `adding to ${path}` : `adding under "${heading}" in ${path}`),
  'notes.replace': (path) => `changing ${path}`,
  'notes.setProperty': (path) => `setting a property on ${path}`,
  'changes.list': () => 'listing changes',
  'changes.undo': () => 'undoing a change',
  'lessons.recall': () => 'recalling lessons',
  'lessons.remember': (path) => `writing a lesson ${path}`,
  'lessons.mark': (path) => `marking a lesson ${path}`,
  'lessons.review': () => 'reviewing lessons',
};

const RESULT_WORDS: Readonly<Record<ResultEvent['method'], ResultWords>> = {
  'vault.info': () => 'looked at the vault',
  'notes.list': () => 'listed notes',
  'notes.search': () => 'searched',
  'notes.read': (path) => `read ${path}`,
  'notes.open': (path) => `opened ${path}`,
  'notes.create': (path) => `created ${path}`,
  'notes.append': (path) => `added to ${path}`,
  'notes.insertAfterHeading': (path) => `added to ${path}`,
  'notes.replace': (path) => `changed ${path}`,
  'notes.setProperty': (path) => `set a property on ${path}`,
  'changes.list': () => 'listed changes',
  'changes.undo': (path) => `undid a change to ${path}`,
  'lessons.recall': () => 'recalled lessons',
  'lessons.remember': (path) => `wrote a lesson ${path}`,
  'lessons.mark': (path) => `marked a lesson ${path}`,
  'lessons.review': () => 'reviewed lessons',
  hello: () => 'connected',
  unknown: () => 'sent an unknown request',
};

const ATTEMPT_WORDS: Readonly<Record<RequestEvent['method'], string>> = {
  'vault.info': 'look at the vault',
  'notes.list': 'list notes',
  'notes.search': 'search',
  'notes.read': 'read a note',
  'notes.open': 'open a note',
  'notes.create': 'create a note',
  'notes.append': 'add to a note',
  'notes.insertAfterHeading': 'add to a note',
  'notes.replace': 'change a note',
  'notes.setProperty': 'set a property on a note',
  'changes.list': 'list changes',
  'changes.undo': 'undo a change',
  'lessons.recall': 'recall lessons',
  'lessons.remember': 'write a lesson',
  'lessons.mark': 'mark a lesson',
  'lessons.review': 'review lessons',
};

const REASON_WORDS: Readonly<Record<ErrorCode, (method: RequestEvent['method']) => string>> = {
  BAD_REQUEST: () => 'Gatehouse could not make sense of the request',
  UNAUTHORIZED: () => 'the agent has not shown that it may connect',
  LEVEL_TOO_LOW: () => 'the level you have set does not allow it',
  FORBIDDEN_PATH: () => 'agents may not do that at that path',
  NOT_FOUND: () => 'what it was looking for is not there',
  ALREADY_EXISTS: () => 'there is already something at that path',
  CONFLICT: (method) => `it was already ${method === 'lessons.mark' ? 'marked' : 'done'} or does not fit the note as it stands`,
  TOO_LARGE: () => 'there was too much text',
  RATE_LIMITED: () => 'there were too many requests at once',
  INTERNAL: () => 'something went wrong inside Gatehouse',
};

const UNKNOWN_ATTEMPT = 'tried something Gatehouse does not know';

const codeOf = (character: string): string => `<U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(CODE_DIGITS, '0')}>`;

export const visible = (text: string): string => text.replace(HIDDEN_CHARACTERS, codeOf);

export const quoted = (text: string): string => `“${text.replace(/[“”]/gu, codeOf)}”`;

export const shownPath = (path: string): string => {
  const part = cutText(path, PATH_SHOWN);
  return part.length === path.length ? visible(path) : `${visible(part)}\u2026 and ${path.length - part.length} more`;
};

const placeName = (path: string | null): string => (path === null ? NO_PATH : shownPath(path));

export const describeRequest = (event: RequestEvent): string =>
  REQUEST_WORDS[event.method](placeName(event.path), event.heading === null ? null : visible(event.heading));

const describeRefusal = ({ client, method, code }: ResultEvent): string => {
  if (method === 'hello') return `${quoted(client)} was turned away: too many connections in a short time`;
  if (method === 'unknown') return UNKNOWN_ATTEMPT;
  return `tried to ${ATTEMPT_WORDS[method]}: refused, ${REASON_WORDS[code ?? 'INTERNAL'](method)}`;
};

export const describeResult = (event: ResultEvent): string => (event.ok ? RESULT_WORDS[event.method](placeName(event.path)) : describeRefusal(event));
