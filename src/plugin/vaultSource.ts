import type { App, TFile } from 'obsidian';
import type { Rename } from '../brain/change';
import type { GraphInput, LinkInput } from '../brain/graph';
import { lessonAt, liesIn } from '../core/adoption';
import type { Belief } from '../core/adoption';
import type { Lesson } from '../core/lessons';
import type { FanOut } from './fanOut';
import { graphInputOf, nodeOf } from './vaultGraph';
import type { NoteRead } from './vaultGraph';

export type VaultWatcher = { readonly changed: () => void; readonly saved: (path: string) => void; readonly renamed: (rename: Rename) => void };
export type Beliefs = { readonly current: () => Belief; readonly onChange: FanOut<void>['add'] };
export type VaultSource = {
  readonly whenReady: (run: () => void) => void;
  readonly read: () => Promise<GraphInput>;
  readonly readNote: (path: string) => Promise<NoteRead | null>;
  readonly watch: (watcher: VaultWatcher) => () => void;
};

const linksIn = (resolved: Readonly<Record<string, Readonly<Record<string, number>>>>): readonly LinkInput[] =>
  Object.entries(resolved).flatMap(([from, targets]) => Object.keys(targets).map((to) => ({ from, to })));

export const createVaultSource = ({ vault, metadataCache, workspace }: App, beliefs: Beliefs): VaultSource => {
  const isBelieved = (path: string, { folder, isAdopted }: Belief): boolean => liesIn(path, folder) && isAdopted(path);

  const readLesson = async (file: TFile, belief: Belief): Promise<Lesson | null> => {
    const { path } = file;
    if (!isBelieved(path, belief)) return null;
    try {
      return lessonAt(belief, path, await vault.cachedRead(file));
    } catch {
      return null;
    }
  };

  const readAll = async (files: readonly TFile[], belief: Belief): Promise<ReadonlyMap<string, Lesson>> => {
    const read = await Promise.all(files.filter(({ path }) => isBelieved(path, belief)).map(async (file) => ({ path: file.path, lesson: await readLesson(file, belief) })));
    return new Map(read.flatMap(({ path, lesson }): readonly [string, Lesson][] => (lesson === null ? [] : [[path, lesson]])));
  };

  return {
    whenReady: (run) => workspace.onLayoutReady(run),
    read: async () => {
      const files = vault.getMarkdownFiles();
      const paths = files.map((file) => file.path);
      const links = linksIn(metadataCache.resolvedLinks);
      return graphInputOf({ paths, links, lessons: await readAll(files, beliefs.current()) });
    },
    readNote: async (path) => {
      const file = vault.getFileByPath(path);
      if (file === null) return null;
      const targets = Object.keys(metadataCache.resolvedLinks[path] ?? {});
      return { node: nodeOf(path, (await readLesson(file, beliefs.current())) ?? undefined), targets };
    },
    watch: ({ changed, saved, renamed }) => {
      let isUnsettled = false;
      const restructured = (): void => {
        isUnsettled = true;
        changed();
      };
      const vaultRefs = [
        vault.on('create', restructured),
        vault.on('delete', restructured),
        vault.on('rename', (file, from) => {
          restructured();
          renamed({ from, to: file.path });
        }),
        vault.on('modify', ({ path }) => {
          if (isBelieved(path, beliefs.current())) saved(path);
        }),
      ];
      const cacheRefs = [
        metadataCache.on('resolve', ({ path }) => saved(path)),
        metadataCache.on('resolved', () => {
          if (!isUnsettled) return;
          isUnsettled = false;
          changed();
        }),
      ];
      const stopBeliefs = beliefs.onChange(changed);
      return () => {
        for (const ref of vaultRefs) vault.offref(ref);
        for (const ref of cacheRefs) metadataCache.offref(ref);
        stopBeliefs();
      };
    },
  };
};
