import { LIMITS } from '../shared/protocol';
import type { SearchLine } from '../shared/protocol';

const WHITESPACE = /\s+/u;
const LF = '\n';
const CR = '\r';
const HIGH_SURROGATE_FIRST = 0xd800;
const HIGH_SURROGATE_LAST = 0xdbff;
const FIRST_JOINING_CODE = 0x300;
const MAX_JOINING_RUN = 128;

const piecesOf = (text: string): readonly string[] => {
  const pieces: string[] = [];
  let start = 0;
  let run = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) < FIRST_JOINING_CODE) {
      run = 0;
      continue;
    }
    if (run === MAX_JOINING_RUN) {
      pieces.push(text.slice(start, index));
      start = index;
      run = 0;
    }
    run += 1;
  }
  pieces.push(text.slice(start));
  return pieces;
};

const folded = (text: string): string =>
  piecesOf(text)
    .map((piece) => piece.normalize('NFC'))
    .join('')
    .toLowerCase();

const withoutCarriageReturn = (line: string): string => (line.endsWith(CR) ? line.slice(0, -1) : line);

const endsInsidePair = (text: string, end: number): boolean => {
  const code = text.charCodeAt(end - 1);
  return code >= HIGH_SURROGATE_FIRST && code <= HIGH_SURROGATE_LAST;
};

const cutLine = (text: string): string => {
  if (text.length <= LIMITS.searchLineLength) return text;
  const end = endsInsidePair(text, LIMITS.searchLineLength) ? LIMITS.searchLineLength - 1 : LIMITS.searchLineLength;
  return text.slice(0, end);
};

const holdsEveryTerm = (path: string, content: string, terms: readonly string[]): boolean => {
  const foldedPath = folded(path);
  const foldedContent = folded(content);
  return terms.every((term) => foldedPath.includes(term) || foldedContent.includes(term));
};

const matchingLines = (content: string, terms: readonly string[]): readonly SearchLine[] => {
  const lines: SearchLine[] = [];
  for (const [index, raw] of content.split(LF).entries()) {
    if (lines.length === LIMITS.searchLinesPerNote) break;
    const text = withoutCarriageReturn(raw);
    const foldedLine = folded(text);
    if (terms.some((term) => foldedLine.includes(term))) lines.push({ line: index + 1, text: cutLine(text) });
  }
  return lines;
};

export const splitQuery = (query: string): readonly string[] =>
  query
    .split(WHITESPACE)
    .filter((term) => term !== '')
    .map(folded);

export const matchNote = (path: string, content: string, terms: readonly string[]): readonly SearchLine[] | null =>
  holdsEveryTerm(path, content, terms) ? matchingLines(content, terms) : null;
