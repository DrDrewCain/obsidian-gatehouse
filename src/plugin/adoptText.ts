import type { Unadopted } from '../core/dispatcher';
import { givenStatement } from '../core/lessons';
import type { Lesson } from '../core/lessons';
import { cutText } from '../core/search';
import { visible } from './describe';
import type { ListNote } from './settingsText';

export type AdoptionLine = { readonly text: string; readonly fromNote: boolean };
export type AdoptionText = { readonly read: readonly AdoptionLine[]; readonly own: readonly string[] };

export const ADOPT_NAME = 'Adopt this note as a lesson';
export const DROP_NAME = 'Stop treating this note as a lesson';

const HOW_TO_ADOPT = `To adopt one, open it and run "Gatehouse: ${ADOPT_NAME}".`;
const EVIDENCE_SHOWN = 600;
const LONGER_LINE = "The note's statement is longer than this. Agents get only this part.";
const CONFIRMED_LINE = 'This note says you confirmed it. Adopting it means you do.';

const own = (text: string): AdoptionLine => ({ text, fromNote: false });

const shownText = (text: string): string => text.split('\n').map(visible).join('\n');

const quoted = (text: string): AdoptionLine => ({ text: shownText(text), fromNote: true });

const statementLines = (lesson: Lesson): readonly AdoptionLine[] => {
  const given = givenStatement(lesson);
  return [own('Agents would be given this statement:'), quoted(given), ...(given.length < lesson.statement.length ? [own(LONGER_LINE)] : [])];
};

const evidenceLines = ({ evidence }: Lesson): readonly AdoptionLine[] => {
  if (evidence === '') return [];
  const part = cutText(evidence, EVIDENCE_SHOWN);
  const more = evidence.length - part.length;
  return [own('Evidence in the note:'), quoted(part), ...(more === 0 ? [] : [own(`and ${more} more ${more === 1 ? 'character' : 'characters'}`)])];
};

const sourceLines = ({ sources }: Lesson, isLesson: (path: string) => boolean): readonly AdoptionLine[] =>
  sources.length === 0
    ? []
    : [
        own('It says it rests on these lessons:'),
        { text: sources.map((path) => `${visible(path)}${isLesson(path) ? '' : ' (not a lesson)'}`).join('\n'), fromNote: true },
      ];

const strangersText = (count: number): string => {
  if (count === 0) return '';
  return count === 1 ? ' 1 of them is not a lesson.' : ` ${count} of them are not lessons.`;
};

const sourcesText = ({ sources }: Lesson, isLesson: (path: string) => boolean): string => {
  const { length } = sources;
  if (length === 0) return 'Sources: none';
  return `It says it rests on ${length} ${length === 1 ? 'lesson' : 'lessons'}.${strangersText(sources.filter((path) => !isLesson(path)).length)}`;
};

const readLines = (lesson: Lesson, isLesson: (path: string) => boolean): readonly AdoptionLine[] => [
  own(`Title: ${visible(lesson.title)}`),
  own(`Level: ${lesson.level}`),
  own(`Helped ${lesson.helped}, wrong ${lesson.wrong}`),
  own(`The note says it was written by: ${lesson.by === null ? 'not stated' : visible(lesson.by)}`),
  ...statementLines(lesson),
  ...evidenceLines(lesson),
  ...sourceLines(lesson, isLesson),
];

export const adoptionText = (lesson: Lesson, isLesson: (path: string) => boolean): AdoptionText => ({
  read: readLines(lesson, isLesson),
  own: [sourcesText(lesson, isLesson), `Confirmed: ${lesson.confirmed ? 'yes' : 'no'}`, ...(lesson.confirmed ? [CONFIRMED_LINE] : [])],
});

const countedText = (count: number, atLeast: string): string =>
  count === 1
    ? `${atLeast}1 note in this folder is not adopted as a lesson, and agents are not given it.`
    : `${atLeast}${count} notes in this folder are not adopted as lessons, and agents are not given them.`;

export const unadoptedNotes = ({ count, isWhole }: Unadopted): readonly ListNote[] =>
  count === 0 ? [] : [{ text: `${countedText(count, isWhole ? '' : 'At least ')} ${HOW_TO_ADOPT}`, entries: [] }];

export const goneText = (count: number): string | null => {
  if (count === 0) return null;
  return count === 1 ? '1 adopted lesson has no note any more.' : `${count} adopted lessons have no note any more.`;
};
