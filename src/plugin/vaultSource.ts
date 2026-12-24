import type { App, TFile } from 'obsidian';
import type { Rename } from '../brain/change';
import type { GraphInput, LinkInput } from '../brain/graph';
import { lessonAt, liesIn } from '../core/adoption';
import type { Belief } from '../core/adoption';
import type { Lesson } from '../core/lessons';
import type { FanOut } from './fanOut';
import { graphInputOf } from './vaultGraph';

export type VaultWatcher = { readonly changed: () => void; readonly renamed: (rename: Rename) => void };
export type Beliefs = { readonly current: () => Belief; readonly onChange: FanOut<void>['add'] };
export type VaultSource = {
  readonly whenReady: (run: () => void) => void;
  readonly read: () => Promise<GraphInput>;
  readonly watch: (watcher: VaultWatcher) => () => void;
};

const linksIn = (resolved: Readonly<Record<string, Readonly<Record<string, number>>>>): readonly LinkInput[] =>
  Object.entries(resolved).flatMap(([from, targets]) => Object.keys(targets).map((to) => ({ from, to })));

export const createVaultSource = ({ vault, metadataCache, workspace }: App, beliefs: Beliefs): VaultSource => {
  const readLesson = async (file: TFile, belief: Belief): Promise<readonly [string, Lesson][]> => {
    const { path } = file;
    try {
      const lesson = lessonAt(belief, path, await vault.cachedRead(file));
      return lesson === null ? [] : [[path, lesson]];
    } catch {
      return [];
    }
  };

  return {
    whenReady: (run) => workspace.onLayoutReady(run),
    read: async () => {
      const belief = beliefs.current();
      const files = vault.getMarkdownFiles();
      const paths = files.map((file) => file.path);
      const links = linksIn(metadataCache.resolvedLinks);
      const lessons = await Promise.all(files.filter((file) => liesIn(file.path, belief.folder)).map((file) => readLesson(file, belief)));
      return graphInputOf({ paths, links, lessons: new Map(lessons.flat()) });
    },
    watch: ({ changed, renamed }) => {
      const refs = [
        vault.on('create', () => changed()),
        vault.on('delete', () => changed()),
        vault.on('rename', (file, from) => renamed({ from, to: file.path })),
        vault.on('modify', (file) => {
          if (liesIn(file.path, beliefs.current().folder)) changed();
        }),
      ];
      const stopBeliefs = beliefs.onChange(changed);
      const resolved = metadataCache.on('resolved', () => changed());
      return () => {
        for (const ref of refs) vault.offref(ref);
        metadataCache.offref(resolved);
        stopBeliefs();
      };
    },
  };
};
