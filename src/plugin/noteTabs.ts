import { MarkdownView } from 'obsidian';
import type { App, Workspace } from 'obsidian';
import type { FollowMode } from './follow';
import type { NoteTab } from './nameTags';
import type { Redraw } from './redraw';
import type { Whereabouts } from './whereabouts';

export const openNoteTabs = (workspace: Workspace): readonly NoteTab[] => {
  const tabs: NoteTab[] = [];
  workspace.iterateAllLeaves(({ view }) => {
    if (view instanceof MarkdownView && view.file !== null) tabs.push({ path: view.file.path, contentEl: view.contentEl });
  });
  return tabs;
};

export const watchNotes = ({ vault, workspace }: App, whereabouts: Whereabouts, { schedule }: Redraw, follow: FollowMode): (() => void) => {
  const files = [
    vault.on('rename', (file, from) => whereabouts.renamed(from, file.path)),
    vault.on('delete', ({ path }) => whereabouts.removed(path)),
  ];
  const tabs = [workspace.on('layout-change', schedule), workspace.on('file-open', schedule), workspace.on('layout-change', follow.check)];
  return () => {
    for (const ref of files) vault.offref(ref);
    for (const ref of tabs) workspace.offref(ref);
  };
};
