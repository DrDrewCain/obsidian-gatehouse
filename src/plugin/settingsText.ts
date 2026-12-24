import type { Level } from '../shared/protocol';
import { entriesThatCannotMatch, unmatchedLinkedFolders } from './settings';
import type { SettingsList } from './settings';

export type ListNote = { readonly text: string; readonly entries: readonly string[] };
export type ListContext = { readonly configDir: string; readonly folderPaths: readonly string[] };

export const LEVEL_SENTENCES: Readonly<Record<Level, string>> = {
  off: 'Nothing listens, and no agent can connect.',
  read: 'Agents may search, list, read and open notes, and list changes.',
  edit: 'Agents may do all that Read allows, and create and change notes and undo a change.',
};

const JSON_INDENT = 2;
const NO_EFFECT = 'These entries have no effect:';
const LINK_ONLY = 'These entries match no note or folder that can be changed, so each protects only what a link spelled that way leads to:';
const NO_FOLDER = 'The vault has no folder spelled exactly like these entries:';
const LINKS_PROTECT: ListNote = {
  text: 'A protected name or path that is a link also protects what the link leads to. A file that an instruction file only names or imports is not protected until it is listed here.',
  entries: [],
};

const noteFor = (text: string, entries: readonly string[]): readonly ListNote[] => (entries.length === 0 ? [] : [{ text, entries }]);

const NOTES: Readonly<Record<SettingsList, (cannotMatch: readonly string[], unmatched: readonly string[]) => readonly ListNote[]>> = {
  protectedNames: (cannotMatch) => noteFor(LINK_ONLY, cannotMatch),
  protectedPaths: (cannotMatch) => [LINKS_PROTECT, ...noteFor(LINK_ONLY, cannotMatch)],
  readableLinkedFolders: (cannotMatch, unmatched) => [...noteFor(NO_EFFECT, cannotMatch), ...noteFor(NO_FOLDER, unmatched)],
};

export const notesUnder = (list: SettingsList, entries: readonly string[], { configDir, folderPaths }: ListContext): readonly ListNote[] =>
  NOTES[list](entriesThatCannotMatch(entries, list, configDir), unmatchedLinkedFolders(entries, folderPaths));

export const clientConfig = (launcherPath: string, vaultPath: string): string =>
  JSON.stringify({ mcpServers: { gatehouse: { command: 'node', args: [launcherPath, '--vault', vaultPath] } } }, null, JSON_INDENT);
