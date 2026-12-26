import { MarkdownView } from 'obsidian';
import type { App, Workspace } from 'obsidian';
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

export const followNotes = ({ vault, workspace }: App, whereabouts: Whereabouts, { schedule }: Redraw): (() => void) => {
  const files = [
    vault.on('rename', (file, from) => whereabouts.renamed(from, file.path)),
    vault.on('delete', ({ path }) => whereabouts.removed(path)),
  ];
  const tabs = [workspace.on('layout-change', schedule), workspace.on('file-open', schedule)];
  return () => {
    for (const ref of files) vault.offref(ref);
    for (const ref of tabs) workspace.offref(ref);
  };
};
