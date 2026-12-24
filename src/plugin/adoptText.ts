import type { Lesson } from '../core/lessons';
import { visible } from './describe';
import type { ListNote } from './settingsText';

export const ADOPT_NAME = 'Adopt this note as a lesson';
export const DROP_NAME = 'Stop treating this note as a lesson';

const HOW_TO_ADOPT = `To adopt one, open it and run "Gatehouse: ${ADOPT_NAME}".`;
const CONFIRMED_LINE = 'This note says you confirmed it. Adopting it means you do.';

export const adoptionLines = ({ title, level, helped, wrong, by, sources, confirmed }: Lesson): readonly string[] => [
  `Title: ${visible(title)}`,
  `Level: ${level}`,
  `Helped ${helped}, wrong ${wrong}`,
  `Written by: ${by === null ? 'not stated' : visible(by)}`,
  `Sources: ${sources.length}`,
  `Confirmed: ${confirmed ? 'yes' : 'no'}`,
  ...(confirmed ? [CONFIRMED_LINE] : []),
];

const unadoptedText = (count: number): string =>
  count === 1
    ? '1 note in this folder is not adopted as a lesson, and agents are not given it.'
    : `${count} notes in this folder are not adopted as lessons, and agents are not given them.`;

export const unadoptedNotes = (count: number): readonly ListNote[] =>
  count === 0 ? [] : [{ text: `${unadoptedText(count)} ${HOW_TO_ADOPT}`, entries: [] }];
