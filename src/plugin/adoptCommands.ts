import type { App, TFile } from 'obsidian';
import { lessonAt, liesIn } from '../core/adoption';
import type { AdoptedLessons } from '../core/adoption';
import type { Lesson } from '../core/lessons';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { AdoptDialog } from './adoptDialog';
import { adoptionLines } from './adoptText';

export type AdoptDeps = {
  readonly app: App;
  readonly adopted: AdoptedLessons;
  readonly lessonsFolder: () => string | null;
  readonly isOver: () => boolean;
  readonly notify: (text: string) => void;
};
export type AdoptCommands = { readonly adopt: () => Promise<void>; readonly drop: () => Promise<void> };

type Candidate = { readonly path: string; readonly text: string; readonly lesson: Lesson };

const NO_NOTE = 'Gatehouse: No note is open.';
const NOT_IN_FOLDER = 'Gatehouse: This note is not in the lessons folder.';
const NOT_A_LESSON = 'Gatehouse: This note does not read as a lesson.';
const ALREADY = 'Gatehouse: This note is already adopted as a lesson.';
const FULL = 'Gatehouse: Too many lessons are adopted.';
const CHANGED = 'Gatehouse: The note has changed. Run the command again.';
const ADOPTED = 'Gatehouse: Agents are now given this lesson.';
const NOT_ADOPTED = 'Gatehouse: This note is not adopted as a lesson.';
const DROPPED = 'Gatehouse: Agents are no longer given this lesson.';

const anyNote = (): boolean => true;

export const createAdoptCommands = ({ app, adopted, lessonsFolder, isOver, notify }: AdoptDeps): AdoptCommands => {
  const lessonTest = (): ((path: string) => boolean) => {
    const folder = lessonsFolder();
    return (path) => liesIn(path, folder) && adopted.has(path);
  };

  const candidateAt = async (file: TFile): Promise<Result<Candidate, string>> => {
    const { path } = file;
    const folder = lessonsFolder();
    if (!liesIn(path, folder)) return err(NOT_IN_FOLDER);
    if (adopted.has(path)) return err(ALREADY);
    if (adopted.isFull()) return err(FULL);
    try {
      const text = await app.vault.read(file);
      const lesson = lessonAt({ folder, isAdopted: anyNote }, path, text);
      return lesson === null ? err(NOT_A_LESSON) : ok({ path, text, lesson });
    } catch {
      return err(NOT_A_LESSON);
    }
  };

  const confirm = async (file: TFile, shown: Candidate): Promise<void> => {
    const now = await candidateAt(file);
    if (isOver()) return;
    if (!now.ok || now.value.path !== shown.path || now.value.text !== shown.text) {
      notify(CHANGED);
      return;
    }
    await adopted.adopt(shown.path);
    notify(ADOPTED);
  };

  return {
    adopt: async () => {
      const file = app.workspace.getActiveFile();
      const candidate = file === null ? err(NO_NOTE) : await candidateAt(file);
      if (isOver()) return;
      if (!candidate.ok) notify(candidate.error);
      else if (file !== null) new AdoptDialog(app, adoptionLines(candidate.value.lesson, lessonTest()), () => void confirm(file, candidate.value)).open();
    },
    drop: async () => {
      const path = app.workspace.getActiveFile()?.path;
      if (path === undefined) {
        notify(NO_NOTE);
        return;
      }
      if (!adopted.has(path)) {
        notify(NOT_ADOPTED);
        return;
      }
      try {
        await adopted.drop([path]);
        notify(DROPPED);
      } catch {
        return;
      }
    },
  };
};
