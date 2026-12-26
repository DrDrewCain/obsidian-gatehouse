import { FileSystemAdapter, MarkdownView, TFile, TFolder, View, normalizePath } from 'obsidian';
import type { App, OpenViewState, TAbstractFile, WorkspaceLeaf } from 'obsidian';
import { READ_EXTENSIONS } from '../core/pathPolicy';
import type { ModifyOutcome, NoteStat, RealPathPort, VaultPort } from '../core/ports';
import { isRecord } from '../core/validate';
import type { BridgeError, PropertyValue } from '../shared/protocol';
import { ok } from '../shared/result';
import type { Result } from '../shared/result';
import type { FollowTab } from './follow';
import { createFocusGuards } from './focusGuards';

const FILE_SCHEME = 'file:';

const FILE_SCHEME_PATH = 'A path that begins with file: is never handed to the app.';
const REWRITTEN_PATH = 'A path that the app would rewrite is never handed to the app.';
const OTHER_FILE = 'The app found a file under another path than the one asked for.';
const OTHER_PLACE = 'The app would act on another place than the path names.';
const NO_NOTE = 'No note is at the path.';
const ALREADY_THERE = 'Something is already at the path.';
const FILE_IN_THE_WAY = 'A file is where a folder would be made.';
const NOT_REMOVED = 'The app did not remove the note.';
const NOT_CHANGED = 'The app did not change the note.';
const NOT_ON_DISK = 'The vault is not kept on a local disk.';
const NO_PROPERTIES = 'The properties of the note are not an object.';

export type ObsidianVault = VaultPort & { readonly follow: FollowTab; readonly dispose: () => void };

type KeptTab = { readonly tab: WorkspaceLeaf; shows: TAbstractFile | null; opening: number };
type Place = { readonly path: string; readonly found: TAbstractFile | null };

const isPresent = (segment: string): boolean => segment !== '';

const joined = (segments: readonly string[]): string => `/${segments.filter(isPresent).join('/')}`;

const realPlace = (fs: RealPathPort, fullPath: string): string | undefined => {
  const segments = fullPath.split('/').filter(isPresent);
  for (let kept = segments.length; kept > 0; kept -= 1) {
    const location = fs.locate(joined(segments.slice(0, kept)));
    if (location.kind === 'unresolved') return undefined;
    if (location.kind === 'real') return joined([...location.path.split('/'), ...segments.slice(kept)]);
  }
  return undefined;
};

const foldersAbove = (path: string): readonly string[] => {
  const segments = path.split('/');
  return segments.slice(1).map((_segment, index) => segments.slice(0, index + 1).join('/'));
};

const isNote = (file: TFile): boolean => READ_EXTENSIONS.includes(file.extension.toLowerCase());

const statOf = (file: TFile): NoteStat => ({ path: file.path, size: file.stat.size, mtime: file.stat.mtime });

const isMissingFolder = (place: Place): boolean => {
  if (place.found === null) return true;
  if (place.found instanceof TFolder) return false;
  throw new Error(FILE_IN_THE_WAY);
};

const setProperty = (frontmatter: unknown, key: string, value: PropertyValue): void => {
  if (!isRecord(frontmatter)) throw new Error(NO_PROPERTIES);
  if (value === null) {
    delete frontmatter[key];
    return;
  }
  frontmatter[key] = typeof value === 'object' ? [...value] : value;
};

export const createObsidianVault = (app: App, fs: RealPathPort, onShown: () => void = () => undefined): ObsidianVault => {
  const diskAdapter = (): FileSystemAdapter => {
    const { adapter } = app.vault;
    if (adapter instanceof FileSystemAdapter) return adapter;
    throw new Error(NOT_ON_DISK);
  };

  const leadsToNamedPlace = (path: string): boolean => {
    const adapter = diskAdapter();
    const appPath = adapter.getFullPath(path);
    const namedPath = `${adapter.getBasePath()}/${path}`;
    if (appPath === namedPath) return true;
    const appPlace = realPlace(fs, appPath);
    return appPlace !== undefined && appPlace === realPlace(fs, namedPath);
  };

  const reach = (path: string): Place => {
    if (path.startsWith(FILE_SCHEME)) throw new Error(FILE_SCHEME_PATH);
    if (normalizePath(path) !== path) throw new Error(REWRITTEN_PATH);
    if (!leadsToNamedPlace(path)) throw new Error(OTHER_PLACE);
    const found = app.vault.getAbstractFileByPath(path);
    if (found !== null && found.path !== path) throw new Error(OTHER_FILE);
    return { path, found };
  };

  const noteAt = (path: string): TFile => {
    const { found } = reach(path);
    if (found instanceof TFile) return found;
    throw new Error(NO_NOTE);
  };

  const isStillThere = (path: string): boolean =>
    app.vault.getAbstractFileByPath(path) !== null && fs.locate(diskAdapter().getFullPath(path)).kind !== 'absent';

  const viewsShowing = (file: TFile): readonly MarkdownView[] => {
    const views: MarkdownView[] = [];
    app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path) views.push(leaf.view);
    });
    return views;
  };

  const saveViewsShowing = async (file: TFile): Promise<void> => {
    await Promise.all(viewsShowing(file).map((view) => view.save()));
  };

  const makeFolders = async (folders: readonly Place[]): Promise<void> => {
    for (const folder of folders) await app.vault.createFolder(folder.path);
  };

  const allTabs = (): readonly WorkspaceLeaf[] => {
    const tabs: WorkspaceLeaf[] = [];
    app.workspace.iterateAllLeaves((tab) => {
      tabs.push(tab);
    });
    return tabs;
  };

  const fileIn = (tab: WorkspaceLeaf): TAbstractFile | null => {
    const path = tab.getViewState().state?.['file'];
    return typeof path === 'string' ? app.vault.getAbstractFileByPath(path) : null;
  };

  let kept: KeptTab | null = null;
  const loading = new Set<Promise<void>>();
  const leaving = new Set<string>();

  const load = async (tab: WorkspaceLeaf, file: TFile, state: OpenViewState): Promise<void> => {
    const opening = tab.openFile(file, state);
    loading.add(opening);
    try {
      await opening;
    } finally {
      loading.delete(opening);
    }
  };

  const isOurs = ({ tab, shows, opening }: KeptTab): boolean => allTabs().includes(tab) && (opening > 0 || fileIn(tab) === shows);

  const makeTab = (): KeptTab => {
    kept = { tab: app.workspace.getLeaf('tab'), shows: null, opening: 0 };
    return kept;
  };

  const ownTab = (): KeptTab => (kept !== null && isOurs(kept) ? kept : makeTab());

  const changeKept = async (own: KeptTab, change: () => Promise<void>): Promise<void> => {
    own.opening += 1;
    try {
      await change();
    } finally {
      own.opening -= 1;
      own.shows = fileIn(own.tab);
      onShown();
    }
  };

  const openIn = (own: KeptTab, file: TFile, state: OpenViewState): Promise<void> => changeKept(own, () => load(own.tab, file, state));

  const activeTab = (): WorkspaceLeaf | null => app.workspace.getActiveViewOfType(View)?.leaf ?? null;

  const isPersonIn = (tab: WorkspaceLeaf): boolean => activeTab() === tab || app.workspace.getMostRecentLeaf() === tab;

  const makeBehind = <T>(make: () => T): T => {
    const active = activeTab();
    const shown = app.workspace.getMostRecentLeaf();
    const made = make();
    if (shown !== null) app.workspace.setActiveLeaf(shown, { focus: active === shown });
    if (active !== null && active !== shown) app.workspace.setActiveLeaf(active, { focus: true });
    return made;
  };

  const tabForAgent = (): KeptTab => {
    if (kept !== null && !isPersonIn(kept.tab) && isOurs(kept)) return kept;
    return makeBehind(makeTab);
  };

  const placeAt = (heading: string | null): OpenViewState => (heading === null ? {} : { eState: { subpath: `#${heading}` } });

  let followed: WorkspaceLeaf | null = null;

  const followTab = (): WorkspaceLeaf | null => (followed !== null && allTabs().includes(followed) ? followed : null);

  const follow: FollowTab = {
    exists: () => followTab() !== null,
    make: () => {
      if (followTab() === null) followed = makeBehind(() => app.workspace.getLeaf('split'));
    },
    show: async (path, heading) => {
      const tab = followTab();
      if (tab === null || isPersonIn(tab) || leaving.has(path)) return;
      const file = noteAt(path);
      if (heading === null && fileIn(tab) === file) return;
      try {
        await load(tab, file, { active: false, ...placeAt(heading) });
      } finally {
        onShown();
      }
    },
  };

  const emptyTab = (tab: WorkspaceLeaf): Promise<void> => tab.setViewState({ type: 'empty' });

  const emptyOwnTabs = async (file: TFile): Promise<void> => {
    const own = kept;
    if (own !== null && isOurs(own) && !isPersonIn(own.tab) && fileIn(own.tab) === file) await changeKept(own, () => emptyTab(own.tab));
    const tab = followTab();
    if (tab === null || isPersonIn(tab) || fileIn(tab) !== file) return;
    await emptyTab(tab);
    onShown();
  };

  const giveKeyboardBack = (): void => {
    const active = activeTab();
    if (active === null) return;
    const held = app.workspace.containerEl.ownerDocument.activeElement;
    if (allTabs().some((tab) => tab !== active && tab.view.containerEl.contains(held))) app.workspace.setActiveLeaf(active, { focus: true });
  };

  const onTabsChange = (look: () => void): (() => void) => {
    const ref = app.workspace.on('layout-change', look);
    return () => app.workspace.offref(ref);
  };

  const guards = createFocusGuards(() => app.workspace.containerEl.ownerDocument, onTabsChange, giveKeyboardBack);

  const isShownElsewhere = (file: TFile): boolean => allTabs().some((tab) => tab !== activeTab() && fileIn(tab) === file);

  const removeNote = async (path: string): Promise<void> => {
    const answer: unknown = await app.fileManager.trashFile(noteAt(path));
    if (answer === false || isStillThere(path)) throw new Error(NOT_REMOVED);
  };

  const removeKeepingKeyboard = async (path: string): Promise<void> => {
    await Promise.allSettled(loading);
    const file = noteAt(path);
    await emptyOwnTabs(file);
    const guard = isShownElsewhere(file) ? guards.watch() : null;
    try {
      await removeNote(path);
    } catch (error) {
      guard?.end();
      throw error;
    }
    guard?.endSoon();
  };

  return {
    follow,
    dispose: guards.dispose,
    name: app.vault.getName(),
    listNotes: () => app.vault.getFiles().filter(isNote).map(statOf),
    stat: (path) => {
      const { found } = reach(path);
      return found instanceof TFile ? statOf(found) : null;
    },
    exists: (path) => reach(path).found !== null,
    read: async (path) => app.vault.read(noteAt(path)),
    create: async (path, content) => {
      const target = reach(path);
      if (target.found !== null) throw new Error(ALREADY_THERE);
      const missing = foldersAbove(path).map(reach).filter(isMissingFolder);
      await makeFolders(missing);
      await app.vault.create(target.path, content);
    },
    modify: async (path, change) => {
      const file = noteAt(path);
      await saveViewsShowing(file);
      const outcomes: Result<ModifyOutcome, BridgeError>[] = [];
      await app.vault.process(file, (current) => {
        const changed = change(current);
        outcomes.push(changed.ok ? ok({ before: current, after: changed.value }) : changed);
        return changed.ok ? changed.value : current;
      });
      const outcome = outcomes.at(-1);
      if (outcome === undefined) throw new Error(NOT_CHANGED);
      return outcome;
    },
    setProperty: async (path, key, value) => {
      const file = noteAt(path);
      await saveViewsShowing(file);
      const before = await app.vault.read(file);
      await app.fileManager.processFrontMatter(file, (frontmatter: unknown) => setProperty(frontmatter, key, value));
      return { before, after: await app.vault.read(file) };
    },
    trash: async (path) => {
      noteAt(path);
      leaving.add(path);
      try {
        await removeKeepingKeyboard(path);
      } finally {
        leaving.delete(path);
      }
    },
    open: async (path, heading) => {
      const file = noteAt(path);
      await openIn(tabForAgent(), file, { active: false, ...placeAt(heading) });
    },
    show: async (path) => {
      const file = noteAt(path);
      const own = ownTab();
      await openIn(own, file, { active: true });
      await app.workspace.revealLeaf(own.tab);
    },
  };
};
