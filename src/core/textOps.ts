import type { BridgeError } from '../shared/protocol';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { utf8Length } from './utf8';

export type Section = { readonly start: number; readonly end: number; readonly level: number };

export type Line = { readonly start: number; readonly textEnd: number; readonly text: string };
export type Heading = { readonly level: number; readonly text: string };
export type Found = { readonly index: number; readonly line: Line; readonly heading: Heading };
type Located = { readonly found: Found; readonly next: Found | undefined; readonly lines: readonly Line[] };
type Wanted = { readonly level: number | null; readonly text: string };
type Fence = { readonly marker: string; readonly length: number; readonly rest: string };
type Width = { readonly bytes: number; readonly units: number };

const LF = '\n';
const CR = '\r';
const CRLF = '\r\n';
const FRONT_MATTER = '---';
const HEADING_MARK = '#';
const BACKTICK = '`';
const FENCE_MARKERS: readonly string[] = [BACKTICK, '~'];
const MAX_INDENT = 3;
const MAX_HEADING_LEVEL = 6;
const MIN_FENCE_LENGTH = 3;
const OCCURRENCES_TO_TELL = 2;
const ONE_BYTE_BELOW = 0x80;
const TWO_BYTES_BELOW = 0x800;
const HIGH_SURROGATE_FIRST = 0xd800;
const HIGH_SURROGATE_LAST = 0xdbff;
const LOW_SURROGATE_FIRST = 0xdc00;
const LOW_SURROGATE_LAST = 0xdfff;

const HEADING_NOT_FOUND: BridgeError = { code: 'NOT_FOUND', message: 'The heading was not found in the note.' };
const HEADING_CONFLICT: BridgeError = { code: 'CONFLICT', message: 'The heading occurs more than once in the note.' };
const TEXT_NOT_FOUND: BridgeError = { code: 'NOT_FOUND', message: 'The text to replace was not found in the note.' };
const TEXT_CONFLICT: BridgeError = { code: 'CONFLICT', message: 'The text to replace occurs more than once in the note.' };

const isSpace = (character: string): boolean => character === ' ';

const isSpaceOrTab = (character: string): boolean => character === ' ' || character === '\t';

const isHeadingMark = (character: string): boolean => character === HEADING_MARK;

const isLineFeed = (character: string): boolean => character === LF;

const leadingRun = (text: string, from: number, isPart: (character: string) => boolean): number => {
  let end = from;
  while (end < text.length && isPart(text.charAt(end))) end += 1;
  return end - from;
};

const trailingRun = (text: string, isPart: (character: string) => boolean): number => {
  let start = text.length;
  while (start > 0 && isPart(text.charAt(start - 1))) start -= 1;
  return text.length - start;
};

export const isBlank = (text: string): boolean => leadingRun(text, 0, isSpaceOrTab) === text.length;

const withoutTrailing = (text: string, isPart: (character: string) => boolean): string => text.slice(0, text.length - trailingRun(text, isPart));

export const lineBreakOf = (current: string): string => (current.includes(CRLF) ? CRLF : LF);

const withLineBreak = (text: string, lineBreak: string): string => text.split(CRLF).join(LF).split(LF).join(lineBreak);

export const linesOf = (text: string): readonly Line[] => {
  const lines: Line[] = [];
  let start = 0;
  while (start < text.length) {
    const lineFeed = text.indexOf(LF, start);
    const end = lineFeed === -1 ? text.length : lineFeed;
    const textEnd = lineFeed !== -1 && end > start && text.charAt(end - 1) === CR ? end - 1 : end;
    lines.push({ start, textEnd, text: text.slice(start, textEnd) });
    start = end + 1;
  }
  return lines;
};

const withoutClosingRun = (content: string): string => {
  const trimmed = withoutTrailing(content, isSpaceOrTab);
  const run = trailingRun(trimmed, isHeadingMark);
  if (run === 0 || !isSpaceOrTab(trimmed.charAt(trimmed.length - run - 1))) return trimmed;
  return trimmed.slice(0, trimmed.length - run);
};

const headingOf = (text: string): Heading | null => {
  const indent = leadingRun(text, 0, isSpace);
  if (indent > MAX_INDENT) return null;
  const level = leadingRun(text, indent, isHeadingMark);
  if (level === 0 || level > MAX_HEADING_LEVEL) return null;
  const contentStart = indent + level;
  if (!isSpaceOrTab(text.charAt(contentStart))) return null;
  return { level, text: withoutClosingRun(text.slice(contentStart)).trim() };
};

const fenceOf = (text: string): Fence | null => {
  const indent = leadingRun(text, 0, isSpace);
  if (indent > MAX_INDENT) return null;
  const marker = text.charAt(indent);
  if (!FENCE_MARKERS.includes(marker)) return null;
  const length = leadingRun(text, indent, (character) => character === marker);
  if (length < MIN_FENCE_LENGTH) return null;
  return { marker, length, rest: text.slice(indent + length) };
};

const openerOf = (text: string): Fence | null => {
  const fence = fenceOf(text);
  if (fence === null || (fence.marker === BACKTICK && fence.rest.includes(BACKTICK))) return null;
  return fence;
};

const closes = (text: string, opening: Fence): boolean => {
  const fence = fenceOf(text);
  return fence !== null && fence.marker === opening.marker && fence.length >= opening.length && isBlank(fence.rest);
};

export const frontMatterEnd = (lines: readonly Line[]): number => {
  if (lines[0]?.text !== FRONT_MATTER) return 0;
  const closing = lines.findIndex((line, index) => index > 0 && line.text === FRONT_MATTER);
  return closing === -1 ? 0 : closing + 1;
};

export const headingsOf = (lines: readonly Line[]): readonly Found[] => {
  const skipped = frontMatterEnd(lines);
  const found: Found[] = [];
  let fence: Fence | null = null;
  for (const [index, line] of lines.entries()) {
    if (index < skipped) continue;
    if (fence !== null) {
      if (closes(line.text, fence)) fence = null;
      continue;
    }
    fence = openerOf(line.text);
    const heading = fence === null ? headingOf(line.text) : null;
    if (heading !== null) found.push({ index, line, heading });
  }
  return found;
};

const wantedOf = (heading: string): Wanted => {
  const trimmed = heading.trim();
  return headingOf(trimmed) ?? { level: null, text: trimmed };
};

const isWanted = (heading: Heading, wanted: Wanted): boolean =>
  heading.text === wanted.text && (wanted.level === null || wanted.level === heading.level);

const locate = (lines: readonly Line[], heading: string): Result<Located, BridgeError> => {
  const wanted = wantedOf(heading);
  const headings = headingsOf(lines);
  const [found, another] = headings.filter((candidate) => isWanted(candidate.heading, wanted));
  if (found === undefined) return err(HEADING_NOT_FOUND);
  if (another !== undefined) return err(HEADING_CONFLICT);
  const next = headings.find((candidate) => candidate.index > found.index && candidate.heading.level <= found.heading.level);
  return ok({ found, next, lines });
};

export const appendText = (current: string, addition: string): string => {
  const lineBreak = lineBreakOf(current);
  const text = withLineBreak(addition, lineBreak);
  const before = current === '' || current.endsWith(LF) ? '' : lineBreak;
  const after = text.endsWith(LF) ? '' : lineBreak;
  return `${current}${before}${text}${after}`;
};

export const findSection = (current: string, heading: string): Result<Section, BridgeError> => {
  const located = locate(linesOf(current), heading);
  if (!located.ok) return located;
  const { found, next, lines } = located.value;
  return ok({ start: found.index, end: next?.index ?? lines.length, level: found.heading.level });
};

export const readSection = (current: string, heading: string): Result<string, BridgeError> => {
  const located = locate(linesOf(current), heading);
  if (!located.ok) return located;
  const { found, next } = located.value;
  return ok(current.slice(found.line.start, next?.line.start ?? current.length));
};

export const insertAfterHeading = (
  current: string,
  heading: string,
  addition: string,
  position: 'start' | 'end',
): Result<string, BridgeError> => {
  const located = locate(linesOf(current), heading);
  if (!located.ok) return located;
  const { found, next, lines } = located.value;
  const lineBreak = lineBreakOf(current);
  const text = withLineBreak(withoutTrailing(withLineBreak(addition, LF), isLineFeed), lineBreak);
  const filled = lines.slice(found.index + 1, next?.index ?? lines.length).filter((line) => !isBlank(line.text));
  const firstFilled = filled[0];
  if (position === 'start' && firstFilled !== undefined) {
    return ok(`${current.slice(0, found.line.textEnd)}${lineBreak}${lineBreak}${text}${lineBreak}${lineBreak}${current.slice(firstFilled.start)}`);
  }
  const kept = filled.at(-1) ?? found.line;
  const following = next === undefined ? '' : `${lineBreak}${current.slice(next.line.start)}`;
  return ok(`${current.slice(0, kept.textEnd)}${lineBreak}${lineBreak}${text}${lineBreak}${following}`);
};

const failureOf = (pattern: string): Uint32Array => {
  const failure = new Uint32Array(pattern.length);
  let matched = 0;
  for (let index = 1; index < pattern.length; index += 1) {
    const code = pattern.charCodeAt(index);
    while (matched > 0 && pattern.charCodeAt(matched) !== code) matched = failure[matched - 1] ?? 0;
    if (pattern.charCodeAt(matched) === code) matched += 1;
    failure[index] = matched;
  }
  return failure;
};

const occurrencesOf = (text: string, pattern: string, most: number): readonly number[] => {
  const failure = failureOf(pattern);
  const found: number[] = [];
  let matched = 0;
  for (let index = 0; index < text.length && found.length < most; index += 1) {
    const code = text.charCodeAt(index);
    while (matched > 0 && pattern.charCodeAt(matched) !== code) matched = failure[matched - 1] ?? 0;
    if (pattern.charCodeAt(matched) === code) matched += 1;
    if (matched === pattern.length) {
      found.push(index + 1 - matched);
      matched = failure[matched - 1] ?? 0;
    }
  }
  return found;
};

export const replaceOnce = (current: string, oldText: string, newText: string): Result<string, BridgeError> => {
  const lineBreak = lineBreakOf(current);
  const target = withLineBreak(oldText, lineBreak);
  if (target === '') return err(TEXT_CONFLICT);
  const [at, again] = occurrencesOf(current, target, OCCURRENCES_TO_TELL);
  if (at === undefined) return err(TEXT_NOT_FOUND);
  if (again !== undefined) return err(TEXT_CONFLICT);
  return ok(`${current.slice(0, at)}${withLineBreak(newText, lineBreak)}${current.slice(at + target.length)}`);
};

const isHighSurrogate = (code: number): boolean => code >= HIGH_SURROGATE_FIRST && code <= HIGH_SURROGATE_LAST;

const isLowSurrogate = (code: number): boolean => code >= LOW_SURROGATE_FIRST && code <= LOW_SURROGATE_LAST;

const widthAt = (text: string, index: number): Width => {
  const code = text.charCodeAt(index);
  if (code < ONE_BYTE_BELOW) return { bytes: 1, units: 1 };
  if (code < TWO_BYTES_BELOW) return { bytes: 2, units: 1 };
  if (isHighSurrogate(code) && isLowSurrogate(text.charCodeAt(index + 1))) return { bytes: 4, units: 2 };
  return { bytes: 3, units: 1 };
};

const cutIndex = (text: string, maxBytes: number): number => {
  let bytes = 0;
  let index = 0;
  while (index < text.length) {
    const width = widthAt(text, index);
    if (bytes + width.bytes > maxBytes) return index;
    bytes += width.bytes;
    index += width.units;
  }
  return index;
};

export const truncateUtf8 = (text: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } => {
  if (utf8Length(text) <= maxBytes) return { text, truncated: false };
  return { text: text.slice(0, cutIndex(text, maxBytes)), truncated: true };
};
