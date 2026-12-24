import { LIMITS } from '../shared/protocol';
import { parseLesson } from './lessons';
import type { Lesson } from './lessons';
import { isSamePath, realPlace } from './pathPolicy';
import type { RealPathPort } from './ports';

export type AdoptedLessons = {
  readonly has: (path: string) => boolean;
  readonly isFull: () => boolean;
  readonly paths: () => readonly string[];
  readonly adopt: (path: string) => Promise<void>;
  readonly matching: (isMatch: (path: string) => boolean) => readonly string[];
  readonly drop: (paths: readonly string[]) => Promise<void>;
  readonly move: (from: string, to: string) => Promise<void>;
};
export type AdoptedPorts = { readonly save: () => Promise<void>; readonly changed: () => void };
export type Belief = { readonly folder: string | null; readonly isAdopted: (path: string) => boolean };

const formOf = (path: string): string => path.normalize('NFC');

export const createAdoptedLessons = (stored: readonly string[], { save, changed }: AdoptedPorts): AdoptedLessons => {
  const paths = new Set(stored.map(formOf));
  const unsavedDrops = new Set<string>();

  const remove = (path: string): boolean => {
    if (!paths.delete(path)) return false;
    unsavedDrops.add(path);
    return true;
  };

  const saveAll = async (): Promise<void> => {
    const settled = [...unsavedDrops];
    await save();
    for (const path of settled) unsavedDrops.delete(path);
  };

  const has = (path: string): boolean => paths.has(formOf(path));

  return {
    has,
    isFull: () => paths.size >= LIMITS.adoptedLessons,
    paths: () => [...paths],
    matching: (isMatch) => [...new Set([...paths, ...unsavedDrops])].filter(isMatch),
    adopt: async (path) => {
      if (has(path)) return;
      paths.add(formOf(path));
      changed();
      try {
        await saveAll();
      } catch {
        return;
      }
    },
    drop: async (dropped) => {
      const wanted = dropped.map(formOf);
      if (wanted.map(remove).includes(true)) changed();
      if (wanted.some((path) => unsavedDrops.has(path))) await saveAll();
    },
    move: async (from, to) => {
      const [left, reached] = [formOf(from), formOf(to)];
      if (left === reached) return;
      const [wasReached, isCarried] = [remove(reached), remove(left)];
      if (!wasReached && !isCarried) return;
      if (isCarried) paths.add(reached);
      changed();
      await saveAll();
    },
  };
};

export const liesIn = (path: string, folder: string | null): boolean => folder !== null && formOf(path).startsWith(`${folder}/`);

export const lessonAt = ({ folder, isAdopted }: Belief, path: string, text: string): Lesson | null =>
  liesIn(path, folder) && isAdopted(formOf(path)) ? parseLesson(formOf(path), text) : null;

export const adoptedAt = (adopted: AdoptedLessons, path: string, fs: RealPathPort): readonly string[] => {
  const place = realPlace(path, fs);
  return adopted.matching((entry) => isSamePath(entry, path) || (place !== null && realPlace(entry, fs) === place));
};
