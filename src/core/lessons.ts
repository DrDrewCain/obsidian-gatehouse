import { LIMITS, SESSION_ID_LENGTH } from '../shared/protocol';
import type { BridgeError, LessonGroup, RecalledLesson, ReviewedLesson, Verdict } from '../shared/protocol';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { READ_EXTENSIONS, hasExtension } from './pathPolicy';
import { cutText, folded } from './search';
import { frontMatterEnd, headingsOf, isBlank, lineBreakOf, linesOf } from './textOps';
import type { Found, Line } from './textOps';

export type LessonDraft = {
  readonly title: string;
  readonly statement: string;
  readonly evidence: string | null;
  readonly sources: readonly string[];
  readonly level: number;
  readonly by: string;
  readonly session: string;
  readonly created: string;
};
export type Tally = { readonly helped: number; readonly wrong: number; readonly retired: boolean };
export type Lesson = Tally & {
  readonly title: string;
  readonly statement: string;
  readonly evidence: string;
  readonly level: number;
  readonly confirmed: boolean;
  readonly by: string | null;
  readonly session: string | null;
  readonly created: number | null;
  readonly helpedAt: number | null;
  readonly sources: readonly string[];
};
export type LessonNote = { readonly path: string; readonly mtime: number; readonly lesson: Lesson };
export type LessonMark = { readonly client: string; readonly session: string; readonly verdict: Verdict; readonly note: string | null; readonly time: string };
export type ScoredLesson = RecalledLesson;
export type ReviewCandidate = ReviewedLesson & { readonly words: ReadonlySet<string> };
export type ReviewEntry = { readonly candidate: ReviewCandidate | null; readonly names: readonly string[] };
export type Grouping = { readonly groups: readonly LessonGroup[]; readonly truncated: boolean };

type Property = { readonly key: string; readonly value: string | null; readonly line: Line };
type Block = { readonly properties: readonly Property[]; readonly end: number; readonly closing: Line };
type Section = { readonly heading: Line; readonly lines: readonly Line[] };
type Edit = { readonly start: number; readonly end: number; readonly text: string };
type Setting = readonly [key: string, value: string];

const LF = '\n';
const CRLF = '\r\n';
const FENCE = '---';
const LESSON = 'lesson';
const UNKNOWN_WRITER = 'unknown';
const EVIDENCE = 'Evidence';
const SOURCES = 'Sources';
const MARKS = 'Marks';
const NOTE_ENDING = '.md';
const SCORE_STEPS = 1000;
const UNCONFIRMED_SHARE = 0.5;
const TITLE_LEVEL = 1;
const SECTION_LEVEL = 2;
const DAY_MS = 86400000;
const PROPERTY = /^([^\s:]+):(?:[ \t]+(.*))?$/su;
const MISSPELT_COUNT = /^(?:(?:helped|wrong)(?:\s+:|:[^ \t])|(['"])(?:helped|wrong)\1\s*:)/u;
const COUNT_KEYS: readonly string[] = ['helped', 'wrong'];
const SINGLE_QUOTED = /^'((?:[^']|'')*)'$/su;
const WHOLE_NUMBER = /^\d+$/u;
const TIME = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/u;
const LIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s/u;
const LINK = /\[\[([^[\]]+)\]\]/gu;
const LINK_SUFFIX = /[|#]/u;
const MARK_LINE = new RegExp(String.raw`^\s*[-*+]\s+\S+\s(?:[^:]*\s)?([0-9a-f]{${SESSION_ID_LENGTH}}) (?:helped|wrong)(?::|\s*$)`, 'u');
const TITLE_REFUSED = /[\p{Cc}\p{Zl}\p{Zp}/\\[\]|#^]/u;
const LINE_BREAK = /[\n\v\f\r\u0085\p{Zl}\p{Zp}]/u;
const NOT_WORD = /[^\p{L}\p{N}]+/u;
const TRAILING_LINE_FEEDS = /\n+$/u;
const PROBE_HEADING = '# x';

const badRequest = (message: string): BridgeError => ({ code: 'BAD_REQUEST', message });
const conflict = (message: string): BridgeError => ({ code: 'CONFLICT', message });

const TITLE_CHARACTER = badRequest("A lesson's title may not hold a slash, a backslash, a line break, a control character or one of [ ] | # ^.");
const TITLE_SPACE = badRequest("A lesson's title may not begin or end with a space.");
const BLANK_TEXT = badRequest("A lesson's text must hold a character that is not whitespace.");
const CARRIAGE_RETURN = badRequest("A lesson's text may not hold a carriage return.");
const HEADING_LINE = badRequest("A lesson's text may not hold a heading line.");
const OPEN_CODE = badRequest("A lesson's text may not leave a code block open.");
const NOTE_LINES = badRequest('The note of a mark may not hold a line break or a heading line.');
const NOT_A_LESSON = conflict('The note is not a lesson.');
const SOURCE_NOT_A_LESSON = conflict('Every source must be a lesson.');
const SOURCE_RETIRED = conflict('A retired lesson cannot be a source.');
const SOURCE_LEVELS = conflict('All sources must have the same level.');
const SOURCE_TOP_LEVEL = conflict(`A lesson of level ${LIMITS.lessonLevelMax} cannot be a source.`);
const ALREADY_MARKED = conflict('This session has already marked this lesson.');
const OWN_LESSON = conflict('A session cannot mark its own lesson as having helped.');
const COUNTS_UNREADABLE = conflict("This lesson's counts cannot be read.");
const MARKS_HIDDEN = conflict('The note leaves a code block open, so a mark in it could not be read.');

export const tidyText = (text: string): string => text.split(CRLF).join(LF).replace(TRAILING_LINE_FEEDS, '');

const holdsHeading = (text: string): boolean => headingsOf(linesOf(`${LF}${text}`)).length > 0;

const leavesCodeOpen = (text: string): boolean => !holdsHeading(`${text}${LF}${PROBE_HEADING}`);

const textRefusal = (text: string): BridgeError | null => {
  if (text.includes('\r')) return CARRIAGE_RETURN;
  if (text.trim() === '') return BLANK_TEXT;
  if (holdsHeading(text)) return HEADING_LINE;
  return leavesCodeOpen(text) ? OPEN_CODE : null;
};

export const draftRefusal = ({ title, statement, evidence }: Pick<LessonDraft, 'title' | 'statement' | 'evidence'>): BridgeError | null => {
  if (TITLE_REFUSED.test(title)) return TITLE_CHARACTER;
  if (title.trim() !== title || title === '') return TITLE_SPACE;
  return textRefusal(statement) ?? (evidence === null ? null : textRefusal(evidence));
};

export const noteRefusal = (note: string): BridgeError | null => (LINE_BREAK.test(note) || holdsHeading(note) ? NOTE_LINES : null);

const linkTo = (path: string): string => `- [[${path}]]`;

export const lessonText = (draft: LessonDraft): string => {
  const evidence = draft.evidence === null ? [] : ['', `## ${EVIDENCE}`, '', draft.evidence];
  const sources = draft.sources.length === 0 ? [] : ['', `## ${SOURCES}`, '', ...draft.sources.map(linkTo)];
  return [
    FENCE,
    `gatehouse: ${LESSON}`,
    `level: ${draft.level}`,
    'helped: 0',
    'wrong: 0',
    'confirmed: false',
    'retired: false',
    `by: ${JSON.stringify(draft.by)}`,
    `session: ${JSON.stringify(draft.session)}`,
    `created: ${JSON.stringify(draft.created)}`,
    FENCE,
    `# ${draft.title}`,
    '',
    draft.statement,
    ...evidence,
    ...sources,
    '',
  ].join(LF);
};

const jsonString = (text: string): string | null => {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
};

const valueOf = (written: string): string | null => {
  if (written.startsWith('"')) return jsonString(written);
  if (!written.startsWith("'")) return written;
  return SINGLE_QUOTED.exec(written)?.[1]?.replaceAll("''", "'") ?? null;
};

const propertyOf = (line: Line): readonly Property[] => {
  const [, key, written] = PROPERTY.exec(line.text) ?? [];
  return key === undefined ? [] : [{ key, value: valueOf((written ?? '').trim()), line }];
};

const blockOf = (lines: readonly Line[]): Block | null => {
  const end = frontMatterEnd(lines);
  const closing = lines[end - 1];
  return closing === undefined ? null : { properties: lines.slice(1, end - 1).flatMap(propertyOf), end, closing };
};

const propertyNamed = (block: Block, key: string): Property | undefined => block.properties.find((property) => property.key === key);

const textAt = (block: Block, key: string): string | null => propertyNamed(block, key)?.value ?? null;

const wholeAt = (block: Block, key: string): number | null => {
  const text = textAt(block, key);
  if (text === null || !WHOLE_NUMBER.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
};

const timeAt = (block: Block, key: string): number | null => {
  const text = textAt(block, key);
  if (text === null || !TIME.test(text)) return null;
  const time = Date.parse(text);
  return Number.isNaN(time) ? null : time;
};

const isTrueAt = (block: Block, key: string): boolean => textAt(block, key) === 'true';

const tallyOf = (block: Block): Tally => ({
  helped: wholeAt(block, 'helped') ?? 0,
  wrong: wholeAt(block, 'wrong') ?? 0,
  retired: isTrueAt(block, 'retired'),
});

export const readTally = (text: string): Tally => {
  const block = blockOf(linesOf(text));
  return block === null ? { helped: 0, wrong: 0, retired: false } : tallyOf(block);
};

const withoutBlankEnds = (lines: readonly Line[]): string => {
  const first = lines.findIndex((line) => !isBlank(line.text));
  if (first === -1) return '';
  let end = lines.length;
  while (isBlank(lines[end - 1]?.text ?? LF)) end -= 1;
  return lines
    .slice(first, end)
    .map((line) => line.text)
    .join(LF);
};

const titleAt = (headings: readonly Found[]): number => {
  const at = headings.findIndex(({ heading }) => heading.level <= SECTION_LEVEL);
  return headings[at]?.heading.level === TITLE_LEVEL ? at : -1;
};

const sectionNamed = (lines: readonly Line[], headings: readonly Found[], name: string): Section | null => {
  const at = headings.findIndex(({ heading }) => heading.level === SECTION_LEVEL && heading.text === name);
  const found = headings[at];
  if (found === undefined) return null;
  const next = headings.find((candidate, index) => index > at && candidate.heading.level <= found.heading.level);
  return { heading: found.line, lines: lines.slice(found.index + 1, next?.index ?? lines.length) };
};

const pathOfLink = (link: string): readonly string[] => {
  const target = (link.split(LINK_SUFFIX, 1)[0] ?? '').trim().normalize('NFC');
  if (target === '') return [];
  return [hasExtension(target, READ_EXTENSIONS) ? target : `${target}${NOTE_ENDING}`];
};

const linkedPaths = (text: string): readonly string[] =>
  LIST_LINE.test(text) ? [...text.matchAll(LINK)].flatMap(([, link]) => pathOfLink(link ?? '')) : [];

export const linksBack = (path: string): boolean => {
  const linked = linkedPaths(linkTo(path));
  return linked.length === 1 && linked[0] === path;
};

const fileTitle = (path: string): string => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name.toLowerCase().endsWith(NOTE_ENDING) ? name.slice(0, -NOTE_ENDING.length) : name;
};

export const parseLesson = (path: string, text: string): Lesson | null => {
  if (!text.startsWith(FENCE)) return null;
  const lines = linesOf(text);
  const block = blockOf(lines);
  if (block === null || textAt(block, 'gatehouse') !== LESSON) return null;
  const level = wholeAt(block, 'level');
  if (level === null || level > LIMITS.lessonLevelMax) return null;
  const headings = headingsOf(lines);
  const titleIndex = titleAt(headings);
  const title = headings[titleIndex];
  const next = headings[titleIndex + 1];
  return {
    ...tallyOf(block),
    title: title?.heading.text ?? fileTitle(path),
    statement: withoutBlankEnds(lines.slice(title === undefined ? block.end : title.index + 1, next?.index ?? lines.length)),
    evidence: withoutBlankEnds(sectionNamed(lines, headings, EVIDENCE)?.lines ?? []),
    level,
    confirmed: isTrueAt(block, 'confirmed'),
    by: textAt(block, 'by'),
    session: textAt(block, 'session'),
    created: timeAt(block, 'created'),
    helpedAt: timeAt(block, 'helped_at'),
    sources: level === 0 ? [] : (sectionNamed(lines, headings, SOURCES)?.lines ?? []).flatMap((line) => linkedPaths(line.text)),
  };
};

export const nextLevelOf = (sources: readonly (Lesson | null)[]): Result<number, BridgeError> => {
  const lessons = sources.filter((source) => source !== null);
  if (lessons.length < sources.length) return err(SOURCE_NOT_A_LESSON);
  if (lessons.some((lesson) => lesson.retired)) return err(SOURCE_RETIRED);
  const level = lessons[0]?.level ?? 0;
  if (lessons.some((lesson) => lesson.level !== level)) return err(SOURCE_LEVELS);
  return level === LIMITS.lessonLevelMax ? err(SOURCE_TOP_LEVEL) : ok(level + 1);
};

const withEdits = (text: string, edits: readonly Edit[]): string => {
  const pieces: string[] = [];
  let from = 0;
  for (const edit of [...edits].sort((left, right) => left.start - right.start)) {
    pieces.push(text.slice(from, edit.start), edit.text);
    from = edit.end;
  }
  return [...pieces, text.slice(from)].join('');
};

const settingEdit = (block: Block, lineBreak: string, [key, value]: Setting): Edit => {
  const line = propertyNamed(block, key)?.line;
  const text = `${key}: ${value}`;
  if (line !== undefined) return { start: line.start, end: line.textEnd, text };
  return { start: block.closing.start, end: block.closing.start, text: `${text}${lineBreak}` };
};

const marksIn = (text: string): Section | null => {
  const lines = linesOf(text);
  return sectionNamed(lines, headingsOf(lines), MARKS);
};

const markEdit = (text: string, lineBreak: string, line: string): Edit => {
  const marks = marksIn(text);
  if (marks === null) {
    const before = text.endsWith(LF) ? lineBreak : `${lineBreak}${lineBreak}`;
    return { start: text.length, end: text.length, text: `${before}## ${MARKS}${lineBreak}${lineBreak}${line}${lineBreak}` };
  }
  const last = marks.lines.filter((candidate) => !isBlank(candidate.text)).at(-1);
  const at = (last ?? marks.heading).textEnd;
  return { start: at, end: at, text: `${last === undefined ? lineBreak : ''}${lineBreak}${line}` };
};

const isMarkedBy = (text: string, session: string): boolean => marksIn(text)?.lines.some((line) => MARK_LINE.exec(line.text)?.[1] === session) ?? false;

const hasReadableCounts = (lines: readonly Line[], block: Block): boolean =>
  COUNT_KEYS.every((key) => propertyNamed(block, key) === undefined || wholeAt(block, key) !== null) &&
  lines.slice(1, block.end - 1).every((line) => !MISSPELT_COUNT.test(line.text));

const settingsFor = (tally: Tally, { verdict, time }: LessonMark): readonly Setting[] => {
  const after = { ...tally, [verdict]: tally[verdict] + 1 };
  const retires = !tally.retired && after.wrong >= LIMITS.lessonRetiringMarks && after.wrong > after.helped;
  return [
    [verdict, String(after[verdict])],
    ...(verdict === 'helped' ? [['helped_at', JSON.stringify(time)] as const] : []),
    ...(retires ? [['retired', 'true'] as const] : []),
  ];
};

export const markLesson = (text: string, lesson: Lesson | null, mark: LessonMark): Result<string, BridgeError> => {
  const { client, session, verdict, note, time } = mark;
  const lines = linesOf(text);
  const block = blockOf(lines);
  if (lesson === null || block === null) return err(NOT_A_LESSON);
  if (!hasReadableCounts(lines, block)) return err(COUNTS_UNREADABLE);
  if (isMarkedBy(text, session)) return err(ALREADY_MARKED);
  if (verdict === 'helped' && lesson.session === session) return err(OWN_LESSON);
  const lineBreak = lineBreakOf(text);
  const settings = settingsFor(lesson, mark).map((setting) => settingEdit(block, lineBreak, setting));
  const line = `- ${time} ${client} ${session} ${verdict}${note === null ? '' : `: ${note}`}`;
  const marked = withEdits(text, [...settings, markEdit(text, lineBreak, line)]);
  return isMarkedBy(marked, session) ? ok(marked) : err(MARKS_HIDDEN);
};

const matchShare = ({ title, statement, evidence }: Lesson, terms: readonly string[]): number => {
  const searched = folded([title, statement, evidence].join(LF));
  return terms.filter((term) => searched.includes(term)).length / terms.length;
};

export const trackRecordOf = ({ helped, wrong, confirmed }: Pick<Lesson, 'helped' | 'wrong' | 'confirmed'>): number =>
  ((helped + 1) / (helped + wrong + 2)) * (confirmed ? 1 : UNCONFIRMED_SHARE);

const scoreOf = ({ lesson, mtime }: LessonNote, match: number, now: number): number => {
  const latest = Math.max(lesson.created ?? mtime, lesson.helpedAt ?? Number.NEGATIVE_INFINITY);
  const days = Math.max(0, now - latest) / DAY_MS;
  const freshness = 0.5 ** (days / LIMITS.lessonHalfLifeDays);
  const score = match * trackRecordOf(lesson) * freshness;
  return Math.round(score * SCORE_STEPS) / SCORE_STEPS;
};

export const givenStatement = ({ statement }: Pick<Lesson, 'statement'>): string => cutText(statement, LIMITS.lessonStatementShown);

export const matchLesson = (note: LessonNote, terms: readonly string[], now: number): ScoredLesson | null => {
  const { path, lesson } = note;
  if (lesson.retired) return null;
  const match = matchShare(lesson, terms);
  if (match === 0) return null;
  const { title, level, helped, wrong, confirmed, by, sources } = lesson;
  return {
    path,
    title,
    statement: givenStatement(lesson),
    level,
    helped,
    wrong,
    confirmed,
    by: by ?? UNKNOWN_WRITER,
    score: scoreOf(note, match, now),
    ...(level === 0 ? {} : { sources }),
  };
};

const comparePaths = (left: string, right: string): number => {
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

const widestOnly = (lessons: readonly ScoredLesson[]): readonly ScoredLesson[] => {
  const namedAt = new Map<string, number>();
  for (const { level, sources } of lessons) {
    for (const source of sources ?? []) namedAt.set(source, Math.max(level, namedAt.get(source) ?? 0));
  }
  return lessons.filter(({ path, level }) => (namedAt.get(path) ?? 0) <= level);
};

export const bestLessons = (lessons: readonly ScoredLesson[], limit: number): readonly ScoredLesson[] =>
  [...widestOnly(lessons)]
    .sort((left, right) => right.score - left.score || comparePaths(left.path, right.path))
    .slice(0, limit);

export const wordsOf = (title: string, statement: string): ReadonlySet<string> =>
  new Set(
    folded(`${title}${LF}${statement}`)
      .split(NOT_WORD)
      .filter((word) => Array.from(word).length >= LIMITS.lessonWordMin),
  );

export const alike = (shared: number, left: number, right: number): number => (shared === 0 ? 0 : shared / (left + right - shared));

const holdersOf = (candidates: readonly ReviewCandidate[]): ReadonlyMap<string, readonly number[]> => {
  const holders = new Map<string, number[]>();
  for (const [index, { words }] of candidates.entries()) {
    for (const word of words) {
      const known = holders.get(word);
      if (known === undefined) holders.set(word, [index]);
      else known.push(index);
    }
  }
  return holders;
};

const sharedCounts = (words: ReadonlySet<string>, holders: ReadonlyMap<string, readonly number[]>, size: number, hasTime: () => boolean): Uint32Array | null => {
  const counts = new Uint32Array(size);
  for (const word of words) {
    if (!hasTime()) return null;
    for (const holder of holders.get(word) ?? []) counts[holder] = (counts[holder] ?? 0) + 1;
  }
  return counts;
};

const ordered = (groups: readonly LessonGroup[]): readonly LessonGroup[] =>
  [...groups].sort(
    (left, right) => right.lessons.length - left.lessons.length || comparePaths(left.lessons[0]?.path ?? '', right.lessons[0]?.path ?? ''),
  );

const shown = ({ path, title, statement }: ReviewCandidate): ReviewedLesson => ({ path, title, statement });

export const groupLessons = (candidates: readonly ReviewCandidate[], hasTime: () => boolean): Grouping => {
  const holders = holdersOf(candidates);
  const grouped = new Set<number>();
  const groups: LessonGroup[] = [];
  for (const [index, first] of candidates.entries()) {
    if (grouped.has(index)) continue;
    const counts = sharedCounts(first.words, holders, candidates.length, hasTime);
    if (counts === null) return { groups: ordered(groups), truncated: true };
    const group = [first];
    for (let at = index + 1; at < candidates.length && group.length < LIMITS.lessonGroupMax; at += 1) {
      const later = candidates[at];
      if (later === undefined || grouped.has(at)) continue;
      if (alike(counts[at] ?? 0, first.words.size, later.words.size) < LIMITS.lessonGroupLikeness) continue;
      group.push(later);
      grouped.add(at);
    }
    if (group.length >= LIMITS.lessonGroupMin) groups.push({ lessons: group.map(shown) });
  }
  return { groups: ordered(groups), truncated: false };
};

export const reviewEntry = ({ path, lesson }: LessonNote, level: number): ReviewEntry => {
  const { title, statement } = lesson;
  const isCandidate = lesson.level === level && !lesson.retired;
  return {
    candidate: isCandidate ? { path, title, statement, words: wordsOf(title, statement) } : null,
    names: lesson.level === level + 1 ? lesson.sources : [],
  };
};

export const reviewGroups = (entries: readonly ReviewEntry[], hasTime: () => boolean): Grouping => {
  const named = new Set(entries.flatMap((entry) => entry.names));
  const candidates = entries.flatMap(({ candidate }) => (candidate === null || named.has(candidate.path) ? [] : [candidate]));
  return groupLessons(candidates, hasTime);
};
