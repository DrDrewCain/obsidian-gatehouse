import { FakeDocument, FakeElement } from './dom';
import type { FakeWindow } from './dom';

export type Call = { readonly method: string; readonly path: string | null; readonly detail: string | null };

type TrashAnswer = 'true' | 'nothing' | 'false' | 'kept' | 'rejects';

type Tab = { readonly path: string | null; readonly active: boolean };
type NoteArea = { readonly path: string; readonly contentEl: FakeElement };
type Whereabouts = { readonly active: string | null; readonly shown: string | null };

export type AppControls = {
  readonly addNote: (path: string, content: string, mtime?: number) => void;
  readonly addFolder: (path: string) => void;
  readonly setBasePath: (basePath: string) => void;
  readonly storeAs: (vaultPath: string, fullPath: string) => void;
  readonly answerLookup: (asked: string, answeredPath: string) => void;
  readonly showInView: (path: string, typed: string | null) => void;
  readonly activateTab: (path: string) => void;
  readonly activateSidebar: () => void;
  readonly moveToSidebar: (path: string) => void;
  readonly navigateTab: (from: string, to: string) => void;
  readonly emptyTab: (path: string) => void;
  readonly deferTab: (path: string) => void;
  readonly refuseToShow: (path: string) => void;
  readonly closeTab: (path: string) => void;
  readonly tabs: () => readonly Tab[];
  readonly whereabouts: () => Whereabouts;
  readonly failProcess: (error: Error) => void;
  readonly answerTrash: (answer: TrashAnswer) => void;
  readonly useAdapterOtherThanDisk: () => void;
  readonly removeNote: (path: string) => void;
  readonly renameNote: (from: string, to: string) => void;
  readonly writeNote: (path: string, content: string) => void;
  readonly failRead: (path: string) => void;
  readonly linkNotes: (from: string, to: string) => void;
  readonly unlinkNotes: (from: string, to: string) => void;
  readonly raiseResolved: (...saved: readonly string[]) => void;
  readonly activate: (path: string | null) => void;
  readonly listeners: () => number;
  readonly content: (path: string) => string | undefined;
  readonly paths: () => readonly string[];
  readonly calls: () => readonly Call[];
  readonly storeData: (data: unknown) => void;
  readonly holdData: () => () => void;
  readonly failSave: () => void;
  readonly savedData: () => readonly unknown[];
  readonly readyLayout: () => void;
  readonly statusBarItems: () => readonly StatusBarItem[];
  readonly commands: () => readonly CommandEntry[];
  readonly viewTypes: () => readonly string[];
  readonly settingTabs: () => readonly PluginSettingTab[];
  readonly sideViews: () => readonly ItemView[];
  readonly noteAreas: () => readonly NoteArea[];
  readonly mainWindow: () => FakeWindow;
  readonly keyboardIn: () => string | null;
  readonly pressTab: (path: string) => void;
  readonly unfocusWindow: () => void;
  readonly withholdLayoutChange: () => void;
};

type CommandEntry = { readonly id: string; readonly name: string; readonly callback?: () => unknown };

type FileStats = { ctime: number; mtime: number; size: number };

type Store = {
  readonly calls: Call[];
  readonly entries: Map<string, TFile | TFolder>;
  readonly contents: Map<string, string>;
  readonly storedNames: Map<string, string>;
  readonly lookupAnswers: Map<string, string>;
  readonly leaves: WorkspaceLeaf[];
  activeLeaf: WorkspaceLeaf | null;
  recentLeaf: WorkspaceLeaf | null;
  readonly sidebar: Set<WorkspaceLeaf>;
  readonly unshowable: Set<string>;
  basePath: string;
  processFailure: Error | null;
  trashAnswer: TrashAnswer;
  clock: number;
  data: unknown;
  dataHeld: Promise<void>;
  saveFails: boolean;
  readonly saved: unknown[];
  readonly unreadable: Set<string>;
  layoutReady: boolean;
  activeFile: TFile | null;
  readonly layoutCallbacks: (() => unknown)[];
  readonly statusBarItems: StatusBarItem[];
  readonly commands: CommandEntry[];
  readonly viewCreators: Map<string, (leaf: WorkspaceLeaf) => ItemView>;
  readonly settingTabs: PluginSettingTab[];
  readonly document: FakeDocument;
  layoutChanged: () => void;
};

const ROOT_PATH = '/';
const DELETED_NOTE_REACTION_MS = 60;
const DEFAULT_BASE_PATH = '/vault';
const VAULT_NAME = 'Stand-in vault';
const FRONT_MATTER_FENCE = '---\n';
const FRONT_MATTER_END = '\n---\n';
const KEY_SEPARATOR = ': ';

const registry = new WeakMap<object, AppControls>();
const appStores = new WeakMap<object, Store>();

const record = (store: Store, method: string, path: string | null, detail: string | null = null): void => {
  store.calls.push({ method, path, detail });
};

const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

export const normalizePath = (path: string): string =>
  path
    .replace(/[\\/]+/gu, '/')
    .replace(/^\/|\/$/gu, '')
    .replace(/[\u00a0\u202f]/gu, ' ')
    .normalize('NFC');

const parentPathOf = (path: string): string => {
  const cut = path.lastIndexOf('/');
  return cut === -1 ? ROOT_PATH : path.slice(0, cut);
};

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1);
};

type Heard = (...data: unknown[]) => unknown;
type EventRef = { readonly name: string; readonly callback: Heard };

export class Events {
  readonly #refs = new Set<EventRef>();

  on(name: string, callback: Heard): EventRef {
    const ref = { name, callback };
    this.#refs.add(ref);
    return ref;
  }

  offref(ref: EventRef): void {
    this.#refs.delete(ref);
  }

  trigger(name: string, ...data: unknown[]): void {
    for (const ref of [...this.#refs]) if (ref.name === name) ref.callback(...data);
  }

  listeners(): number {
    return this.#refs.size;
  }
}

export class MetadataCache extends Events {
  resolvedLinks: Record<string, Record<string, number>> = {};
}

export class TAbstractFile {
  vault: Vault;
  path: string;
  name: string;
  parent: TFolder | null = null;

  constructor(vault: Vault, path: string) {
    this.vault = vault;
    this.path = path;
    this.name = path === ROOT_PATH ? '' : nameOf(path);
  }
}

export class TFile extends TAbstractFile {
  stat: FileStats = { ctime: 0, mtime: 0, size: 0 };
  basename: string;
  extension: string;

  constructor(vault: Vault, path: string) {
    super(vault, path);
    this.extension = extensionOf(this.name);
    this.basename = this.extension === '' ? this.name : this.name.slice(0, -this.extension.length - 1);
  }
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];

  isRoot(): boolean {
    return this.path === ROOT_PATH;
  }
}

const folderAt = (store: Store, path: string): TFolder | undefined => {
  const entry = store.entries.get(path);
  return entry instanceof TFolder ? entry : undefined;
};

const attach = (store: Store, entry: TFile | TFolder): void => {
  const parent = folderAt(store, parentPathOf(entry.path));
  if (parent === undefined) throw new Error('Folder does not exist.');
  entry.parent = parent;
  parent.children.push(entry);
  store.entries.set(entry.path, entry);
};

const detach = (store: Store, entry: TAbstractFile): void => {
  store.entries.delete(entry.path);
  store.contents.delete(entry.path);
  if (entry.parent !== null) entry.parent.children = entry.parent.children.filter((child) => child !== entry);
  entry.vault.trigger('delete', entry);
};

const writeContent = (store: Store, file: TFile, content: string): void => {
  store.clock += 1;
  store.contents.set(file.path, content);
  file.stat = { ctime: file.stat.ctime, mtime: store.clock, size: byteLength(content) };
};

const rewrite = (store: Store, file: TFile, content: string): void => {
  writeContent(store, file, content);
  file.vault.trigger('modify', file);
};

const heldFile = (store: Store, file: TFile): TFile => {
  if (store.entries.get(file.path) !== file) throw new Error('File not found.');
  return file;
};

const filesOf = (store: Store): TFile[] => [...store.entries.values()].filter((entry) => entry instanceof TFile);

const contentOf = (store: Store, file: TFile): string => store.contents.get(heldFile(store, file).path) ?? '';

export class FileSystemAdapter {
  readonly #store: Store;

  constructor(store: Store) {
    this.#store = store;
  }

  getName(): string {
    return VAULT_NAME;
  }

  getBasePath(): string {
    return this.#store.basePath;
  }

  getFullPath(normalizedPath: string): string {
    record(this.#store, 'getFullPath', normalizedPath);
    return this.#store.storedNames.get(normalizedPath) ?? `${this.#store.basePath}/${normalizedPath}`;
  }
}

class OtherAdapter {
  getName(): string {
    return VAULT_NAME;
  }
}

export class Vault extends Events {
  adapter: FileSystemAdapter | OtherAdapter;
  configDir = '.obsidian';
  readonly #store: Store;

  constructor(store: Store) {
    super();
    this.#store = store;
    this.adapter = new FileSystemAdapter(store);
  }

  getName(): string {
    return VAULT_NAME;
  }

  getRoot(): TFolder {
    const root = folderAt(this.#store, ROOT_PATH);
    if (root === undefined) throw new Error('The stand-in has no root folder.');
    return root;
  }

  getAbstractFileByPath(path: string): TAbstractFile | null {
    record(this.#store, 'getAbstractFileByPath', path);
    return this.#store.entries.get(this.#store.lookupAnswers.get(path) ?? path) ?? null;
  }

  getFileByPath(path: string): TFile | null {
    record(this.#store, 'getFileByPath', path);
    const entry = this.#store.entries.get(this.#store.lookupAnswers.get(path) ?? path);
    return entry instanceof TFile ? entry : null;
  }

  getFolderByPath(path: string): TFolder | null {
    record(this.#store, 'getFolderByPath', path);
    const entry = this.#store.entries.get(this.#store.lookupAnswers.get(path) ?? path);
    return entry instanceof TFolder ? entry : null;
  }

  getAllFolders(includeRoot = false): TFolder[] {
    record(this.#store, 'getAllFolders', null, String(includeRoot));
    return [...this.#store.entries.values()].filter((entry) => entry instanceof TFolder).filter((folder) => includeRoot || !folder.isRoot());
  }

  getFiles(): TFile[] {
    record(this.#store, 'getFiles', null);
    return filesOf(this.#store);
  }

  getMarkdownFiles(): TFile[] {
    record(this.#store, 'getMarkdownFiles', null);
    return filesOf(this.#store).filter((file) => file.extension === 'md');
  }

  async create(path: string, data: string): Promise<TFile> {
    record(this.#store, 'create', path);
    const normalized = normalizePath(path);
    if (this.#store.entries.has(normalized)) throw new Error('File already exists.');
    const file = new TFile(this, normalized);
    attach(this.#store, file);
    writeContent(this.#store, file, data);
    file.stat = { ...file.stat, ctime: file.stat.mtime };
    this.trigger('create', file);
    return file;
  }

  async createFolder(path: string): Promise<TFolder> {
    record(this.#store, 'createFolder', path);
    const normalized = normalizePath(path);
    if (this.#store.entries.has(normalized)) throw new Error('Folder already exists.');
    const folder = new TFolder(this, normalized);
    attach(this.#store, folder);
    this.trigger('create', folder);
    return folder;
  }

  async read(file: TFile): Promise<string> {
    record(this.#store, 'read', file.path);
    return contentOf(this.#store, file);
  }

  async cachedRead(file: TFile): Promise<string> {
    record(this.#store, 'cachedRead', file.path);
    if (this.#store.unreadable.has(file.path)) throw new Error('The note cannot be read.');
    return contentOf(this.#store, file);
  }

  async modify(file: TFile, data: string): Promise<void> {
    record(this.#store, 'modify', file.path);
    rewrite(this.#store, heldFile(this.#store, file), data);
  }

  async append(file: TFile, data: string): Promise<void> {
    record(this.#store, 'append', file.path);
    rewrite(this.#store, file, `${contentOf(this.#store, file)}${data}`);
  }

  async process(file: TFile, fn: (data: string) => string): Promise<string> {
    record(this.#store, 'process', file.path);
    const next = fn(contentOf(this.#store, file));
    const failure = this.#store.processFailure;
    if (failure !== null) throw failure;
    rewrite(this.#store, file, next);
    return next;
  }

  async delete(file: TAbstractFile): Promise<void> {
    record(this.#store, 'delete', file.path);
    detach(this.#store, file);
  }

  async trash(file: TAbstractFile, system: boolean): Promise<void> {
    record(this.#store, 'trash', file.path, String(system));
    detach(this.#store, file);
  }

  async rename(file: TAbstractFile, newPath: string): Promise<void> {
    record(this.#store, 'rename', file.path, newPath);
    throw new Error('The stand-in does not rename.');
  }
}

const parseValue = (text: string): unknown => {
  const value: unknown = JSON.parse(text);
  return value;
};

const splitFrontMatter = (content: string): { readonly properties: Record<string, unknown>; readonly body: string } => {
  const end = content.startsWith(FRONT_MATTER_FENCE) ? content.indexOf(FRONT_MATTER_END, FRONT_MATTER_FENCE.length - 1) : -1;
  if (end === -1) return { properties: {}, body: content };
  const block = content.slice(FRONT_MATTER_FENCE.length, Math.max(end, FRONT_MATTER_FENCE.length));
  const lines = block === '' ? [] : block.split('\n');
  const entries = lines.map((line): readonly [string, unknown] => {
    const cut = line.indexOf(KEY_SEPARATOR);
    if (cut === -1) throw new Error('The front matter cannot be parsed.');
    return [line.slice(0, cut), parseValue(line.slice(cut + KEY_SEPARATOR.length))];
  });
  return { properties: Object.fromEntries(entries), body: content.slice(end + FRONT_MATTER_END.length) };
};

const joinFrontMatter = (properties: Record<string, unknown>, body: string): string => {
  const lines = Object.entries(properties).map(([key, value]) => `${key}${KEY_SEPARATOR}${JSON.stringify(value)}\n`);
  return lines.length === 0 ? body : `${FRONT_MATTER_FENCE}${lines.join('')}---\n${body}`;
};

export class FileManager {
  readonly #store: Store;
  readonly #vault: Vault;

  constructor(store: Store, vault: Vault) {
    this.#store = store;
    this.#vault = vault;
  }

  async processFrontMatter(file: TFile, fn: (frontmatter: unknown) => void): Promise<void> {
    record(this.#store, 'processFrontMatter', file.path);
    const { properties, body } = splitFrontMatter(contentOf(this.#store, file));
    fn(properties);
    rewrite(this.#store, file, joinFrontMatter(properties, body));
  }

  async trashFile(file: TAbstractFile): Promise<boolean | undefined> {
    const { trashAnswer } = this.#store;
    record(this.#store, 'trashFile', file.path);
    if (trashAnswer === 'rejects') throw new Error('The stand-in could not move the file.');
    if (trashAnswer === 'false') return false;
    if (trashAnswer === 'kept') return true;
    detach(this.#store, file);
    reactToDeletion(this.#store, file);
    return trashAnswer === 'true' ? true : undefined;
  }

  async createNewNote(): Promise<TFile> {
    record(this.#store, 'createNewNote', null);
    return this.#vault.create('Untitled.md', '');
  }
}

export class View {
  leaf: WorkspaceLeaf;
  readonly containerEl: FakeElement;

  constructor(leaf: WorkspaceLeaf) {
    this.leaf = leaf;
    const store = storeOfLeaf(leaf);
    this.containerEl = store.document.createElement('div');
    const becomeActive = (): void => activate(store, leaf);
    this.containerEl.addEventListener('focusin', becomeActive);
    this.containerEl.addEventListener('pointerdown', becomeActive);
  }

  getViewType(): string {
    return '';
  }
}

class EmptyView extends View {
  override getViewType(): string {
    return 'empty';
  }
}

class DeferredView extends View {
  override getViewType(): string {
    return 'markdown';
  }
}

export class MarkdownView extends View {
  readonly contentEl: FakeElement = new FakeDocument().createElement('div');
  file: TFile | null = null;
  typed: string | null = null;

  override getViewType(): string {
    return 'markdown';
  }

  async save(): Promise<void> {
    const { file, typed } = this;
    const store = storeOfLeaf(this.leaf);
    record(store, 'save', file === null ? null : file.path);
    if (file === null || typed === null) return;
    rewrite(store, heldFile(store, file), typed);
    this.typed = null;
  }
}

const activate = (store: Store, leaf: WorkspaceLeaf): void => {
  store.activeLeaf = leaf;
  if (!store.sidebar.has(leaf)) store.recentLeaf = leaf;
};

const leafStores = new WeakMap<WorkspaceLeaf, Store>();

const storeOfLeaf = (leaf: WorkspaceLeaf): Store => {
  const store = leafStores.get(leaf);
  if (store === undefined) throw new Error('The stand-in did not build this leaf.');
  return store;
};

export class WorkspaceLeaf {
  view: MarkdownView | ItemView | EmptyView | DeferredView;
  readonly earlier: TFile[] = [];

  constructor(store: Store) {
    leafStores.set(this, store);
    this.view = new EmptyView(this);
  }

  detach(): void {
    const store = storeOfLeaf(this);
    store.leaves.splice(store.leaves.indexOf(this), 1);
    if (store.activeLeaf === this) store.activeLeaf = null;
    if (store.recentLeaf === this) store.recentLeaf = null;
  }

  getViewState(): { readonly type: string; readonly state: Record<string, unknown> } {
    const path = pathShownIn(this);
    return { type: this.view.getViewType(), state: path === null ? {} : { file: path } };
  }

  async openFile(file: TFile, openState?: Record<string, unknown>): Promise<void> {
    const store = storeOfLeaf(this);
    record(store, 'openFile', file.path, JSON.stringify(openState ?? null));
    await Promise.resolve();
    if (store.unshowable.has(file.path)) return;
    remember(this, file);
    const view = new MarkdownView(this);
    view.file = heldFile(store, file);
    this.view = view;
    if (openState?.['active'] !== false) activate(store, this);
  }

  async setViewState(state: { readonly type: string }): Promise<void> {
    const store = storeOfLeaf(this);
    record(store, 'setViewState', null, state.type);
    if (state.type === 'empty') {
      await Promise.resolve();
      this.view = new EmptyView(this);
      return;
    }
    const create = store.viewCreators.get(state.type);
    if (create === undefined) throw new Error('No view has this type.');
    await Promise.resolve();
    const view = create(this);
    this.view = view;
    await view.onOpen();
  }
}

export class ItemView extends View {
  readonly contentEl: FakeElement = new FakeDocument().createElement('div');

  async onOpen(): Promise<void> {
    return undefined;
  }

  async onClose(): Promise<void> {
    return undefined;
  }
}

export class Workspace extends Events {
  readonly containerEl: FakeElement;
  readonly #store: Store;
  readonly #vault: Vault;

  constructor(store: Store, vault: Vault) {
    super();
    this.containerEl = store.document.createElement('div');
    this.#store = store;
    this.#vault = vault;
    store.layoutChanged = () => this.trigger('layout-change');
  }

  get layoutReady(): boolean {
    return this.#store.layoutReady;
  }

  getLeaf(newLeaf?: boolean | 'tab' | 'split' | 'window'): WorkspaceLeaf {
    record(this.#store, 'getLeaf', null, JSON.stringify(newLeaf ?? null));
    const { activeLeaf } = this.#store;
    if (newLeaf !== true && typeof newLeaf !== 'string' && activeLeaf !== null) return activeLeaf;
    const leaf = new WorkspaceLeaf(this.#store);
    this.#store.leaves.push(leaf);
    if (newLeaf === 'tab' || newLeaf === 'split' || newLeaf === true) activate(this.#store, leaf);
    return leaf;
  }

  setActiveLeaf(leaf: WorkspaceLeaf, params?: { readonly focus?: boolean }): void {
    record(this.#store, 'setActiveLeaf', pathShownIn(leaf), JSON.stringify(params ?? null));
    activate(this.#store, leaf);
    if (params?.focus === true) leaf.view.containerEl.focus();
  }

  getActiveFile(): TFile | null {
    return this.#store.activeFile;
  }

  getActiveViewOfType<T extends View>(type: abstract new (leaf: WorkspaceLeaf) => T): T | null {
    const view = this.#store.activeLeaf?.view;
    return view instanceof type ? view : null;
  }

  getMostRecentLeaf(): WorkspaceLeaf | null {
    return this.#store.recentLeaf;
  }

  onLayoutReady(callback: () => unknown): void {
    if (this.#store.layoutReady) callback();
    else this.#store.layoutCallbacks.push(callback);
  }

  iterateAllLeaves(callback: (leaf: WorkspaceLeaf) => unknown): void {
    for (const leaf of [...this.#store.leaves]) callback(leaf);
  }

  getLeavesOfType(viewType: string): WorkspaceLeaf[] {
    return this.#store.leaves.filter((leaf) => leaf.view.getViewType() === viewType);
  }

  getRightLeaf(split: boolean): WorkspaceLeaf | null {
    record(this.#store, 'getRightLeaf', null, String(split));
    const leaf = new WorkspaceLeaf(this.#store);
    this.#store.leaves.push(leaf);
    this.#store.sidebar.add(leaf);
    return leaf;
  }

  async revealLeaf(leaf: WorkspaceLeaf): Promise<void> {
    record(this.#store, 'revealLeaf', null, leaf.view.getViewType());
  }

  detachLeavesOfType(viewType: string): void {
    record(this.#store, 'detachLeavesOfType', null, viewType);
    for (const leaf of this.getLeavesOfType(viewType)) {
      this.#store.leaves.splice(this.#store.leaves.indexOf(leaf), 1);
      if (leaf.view instanceof ItemView) void leaf.view.onClose();
    }
  }

  async openLinkText(linktext: string, sourcePath: string): Promise<void> {
    record(this.#store, 'openLinkText', linktext, sourcePath);
    const found = this.#store.entries.get(linktext);
    const file = found instanceof TFile ? found : await this.#vault.create(linktext, '');
    await this.getLeaf(false).openFile(file);
  }
}

const createStore = (): Store => ({
  calls: [],
  entries: new Map(),
  contents: new Map(),
  storedNames: new Map(),
  lookupAnswers: new Map(),
  leaves: [],
  activeLeaf: null,
  recentLeaf: null,
  sidebar: new Set(),
  unshowable: new Set(),
  basePath: DEFAULT_BASE_PATH,
  processFailure: null,
  trashAnswer: 'true',
  clock: 0,
  data: null,
  dataHeld: Promise.resolve(),
  saveFails: false,
  saved: [],
  unreadable: new Set(),
  layoutReady: false,
  activeFile: null,
  layoutCallbacks: [],
  statusBarItems: [],
  commands: [],
  viewCreators: new Map(),
  settingTabs: [],
  document: new FakeDocument(),
  layoutChanged: () => undefined,
});

const addFolderPath = (store: Store, vault: Vault, path: string): void => {
  if (store.entries.has(path)) return;
  if (path.includes('/')) addFolderPath(store, vault, parentPathOf(path));
  attach(store, new TFolder(vault, path));
};

const addNotePath = (store: Store, vault: Vault, path: string, content: string, mtime: number): void => {
  if (path.includes('/')) addFolderPath(store, vault, parentPathOf(path));
  const file = new TFile(vault, path);
  attach(store, file);
  store.contents.set(path, content);
  file.stat = { ctime: mtime, mtime, size: byteLength(content) };
  vault.trigger('create', file);
};

const noteAt = (store: Store, path: string): TFile => {
  const file = store.entries.get(path);
  if (file instanceof TFile) return file;
  throw new Error('The stand-in has no file at that path.');
};

const renamePath = (store: Store, vault: Vault, from: string, to: string): void => {
  const file = noteAt(store, from);
  const content = contentOf(store, file);
  store.entries.delete(from);
  store.contents.delete(from);
  if (file.parent !== null) file.parent.children = file.parent.children.filter((child) => child !== file);
  if (to.includes('/')) addFolderPath(store, vault, parentPathOf(to));
  file.path = to;
  file.name = nameOf(to);
  file.extension = extensionOf(file.name);
  attach(store, file);
  store.contents.set(to, content);
  vault.trigger('rename', file, from);
};

const showPath = (store: Store, path: string, typed: string | null): void => {
  const file = noteAt(store, path);
  const leaf = new WorkspaceLeaf(store);
  const view = new MarkdownView(leaf);
  view.file = file;
  view.typed = typed;
  leaf.view = view;
  store.leaves.push(leaf);
};

const pathShownIn = (leaf: WorkspaceLeaf): string | null => (leaf.view instanceof MarkdownView ? (leaf.view.file?.path ?? null) : null);

const nameOfLeaf = (leaf: WorkspaceLeaf | null): string | null => (leaf === null ? null : (pathShownIn(leaf) ?? leaf.view.getViewType()));

const remember = (leaf: WorkspaceLeaf, next: TFile): void => {
  if (leaf.view instanceof MarkdownView && leaf.view.file !== null && leaf.view.file !== next) leaf.earlier.push(leaf.view.file);
};

const goBack = (store: Store, leaf: WorkspaceLeaf): void => {
  const back = leaf.earlier.filter((file) => store.entries.get(file.path) === file).at(-1);
  if (back === undefined) {
    leaf.view = new EmptyView(leaf);
    return;
  }
  const view = new MarkdownView(leaf);
  view.file = back;
  leaf.view = view;
  view.containerEl.focus();
};

const reactToDeletion = (store: Store, deleted: TAbstractFile): void => {
  for (const leaf of store.leaves) {
    if (!(leaf.view instanceof MarkdownView) || leaf.view.file !== deleted) continue;
    store.document.defaultView.setTimeout(() => {
      goBack(store, leaf);
      store.layoutChanged();
    }, DELETED_NOTE_REACTION_MS);
  }
};

const tabShowing = (store: Store, path: string): WorkspaceLeaf => {
  const leaf = store.leaves.find((candidate) => pathShownIn(candidate) === path);
  if (leaf === undefined) throw new Error('The stand-in has no tab that shows that path.');
  return leaf;
};

const noteAreaOf = ({ view }: WorkspaceLeaf): readonly NoteArea[] =>
  view instanceof MarkdownView && view.file !== null ? [{ path: view.file.path, contentEl: view.contentEl }] : [];

const controlsFor = (store: Store, vault: Vault, metadata: MetadataCache, workspace: Workspace): AppControls => ({
  addNote: (path, content, mtime = 1) => addNotePath(store, vault, path, content, mtime),
  addFolder: (path) => addFolderPath(store, vault, path),
  setBasePath: (basePath) => {
    store.basePath = basePath;
  },
  storeAs: (vaultPath, fullPath) => {
    store.storedNames.set(vaultPath, fullPath);
  },
  answerLookup: (asked, answeredPath) => {
    store.lookupAnswers.set(asked, answeredPath);
  },
  showInView: (path, typed) => showPath(store, path, typed),
  activateTab: (path) => {
    const leaf = tabShowing(store, path);
    activate(store, leaf);
    leaf.view.containerEl.focus();
  },
  activateSidebar: () => {
    const leaf = new WorkspaceLeaf(store);
    store.sidebar.add(leaf);
    store.leaves.push(leaf);
    activate(store, leaf);
  },
  moveToSidebar: (path) => {
    const leaf = tabShowing(store, path);
    store.sidebar.add(leaf);
    if (store.recentLeaf === leaf) store.recentLeaf = null;
  },
  navigateTab: (from, to) => {
    const leaf = tabShowing(store, from);
    const view = new MarkdownView(leaf);
    view.file = noteAt(store, to);
    remember(leaf, view.file);
    leaf.view = view;
  },
  emptyTab: (path) => {
    const leaf = tabShowing(store, path);
    leaf.view = new EmptyView(leaf);
  },
  deferTab: (path) => {
    const leaf = tabShowing(store, path);
    leaf.view = new DeferredView(leaf);
  },
  refuseToShow: (path) => {
    store.unshowable.add(path);
  },
  closeTab: (path) => tabShowing(store, path).detach(),
  tabs: () => store.leaves.filter((leaf) => !store.sidebar.has(leaf)).map((leaf) => ({ path: pathShownIn(leaf), active: leaf === store.activeLeaf })),
  whereabouts: () => ({ active: nameOfLeaf(store.activeLeaf), shown: nameOfLeaf(store.recentLeaf) }),
  failProcess: (error) => {
    store.processFailure = error;
  },
  answerTrash: (answer) => {
    store.trashAnswer = answer;
  },
  useAdapterOtherThanDisk: () => {
    vault.adapter = new OtherAdapter();
  },
  removeNote: (path) => detach(store, noteAt(store, path)),
  renameNote: (from, to) => renamePath(store, vault, from, to),
  writeNote: (path, content) => rewrite(store, noteAt(store, path), content),
  failRead: (path) => {
    store.unreadable.add(path);
  },
  linkNotes: (from, to) => {
    metadata.resolvedLinks[from] = { ...metadata.resolvedLinks[from], [to]: 1 };
  },
  unlinkNotes: (from, to) => {
    metadata.resolvedLinks[from] = Object.fromEntries(Object.entries(metadata.resolvedLinks[from] ?? {}).filter(([target]) => target !== to));
  },
  raiseResolved: (...saved) => {
    for (const path of saved) {
      metadata.trigger('changed', noteAt(store, path), store.contents.get(path) ?? '', {});
      metadata.trigger('resolve', noteAt(store, path));
    }
    metadata.trigger('resolved');
  },
  activate: (path) => {
    store.activeFile = path === null ? null : noteAt(store, path);
  },
  listeners: () => vault.listeners() + metadata.listeners() + workspace.listeners(),
  content: (path) => store.contents.get(path),
  paths: () => [...store.entries.keys()].filter((path) => path !== ROOT_PATH).sort(),
  calls: () => [...store.calls],
  storeData: (data) => {
    store.data = data;
  },
  holdData: () => {
    let release: () => void = () => undefined;
    store.dataHeld = new Promise((resolve) => {
      release = resolve;
    });
    return release;
  },
  failSave: () => {
    store.saveFails = true;
  },
  savedData: () => [...store.saved],
  readyLayout: () => {
    store.layoutReady = true;
    for (const callback of store.layoutCallbacks.splice(0)) callback();
  },
  statusBarItems: () => [...store.statusBarItems],
  commands: () => [...store.commands],
  viewTypes: () => [...store.viewCreators.keys()],
  settingTabs: () => [...store.settingTabs],
  sideViews: () => store.leaves.flatMap((leaf) => (leaf.view instanceof ItemView ? [leaf.view] : [])),
  noteAreas: () => store.leaves.flatMap(noteAreaOf),
  mainWindow: () => workspace.containerEl.ownerDocument.defaultView,
  keyboardIn: () => nameOfLeaf(store.leaves.find((leaf) => leaf.view.containerEl.contains(store.document.activeElement)) ?? null),
  pressTab: (path) => {
    const leaf = tabShowing(store, path);
    leaf.view.containerEl.dispatchEvent(new Event('pointerdown'));
    leaf.view.containerEl.focus();
  },
  unfocusWindow: () => {
    store.document.windowFocused = false;
  },
  withholdLayoutChange: () => {
    store.layoutChanged = () => undefined;
  },
});

export class App {
  vault: Vault;
  workspace: Workspace;
  fileManager: FileManager;
  metadataCache = new MetadataCache();

  constructor() {
    const store = createStore();
    this.vault = new Vault(store);
    store.entries.set(ROOT_PATH, new TFolder(this.vault, ROOT_PATH));
    this.workspace = new Workspace(store, this.vault);
    this.fileManager = new FileManager(store, this.vault);
    registry.set(this, controlsFor(store, this.vault, this.metadataCache, this.workspace));
    appStores.set(this, store);
  }
}

export const controlsOf = (app: object): AppControls => {
  const controls = registry.get(app);
  if (controls === undefined) throw new Error('The stand-in did not build this object.');
  return controls;
};

const storeOfApp = (app: object): Store => {
  const store = appStores.get(app);
  if (store === undefined) throw new Error('The stand-in did not build this app.');
  return store;
};

const raisedNotices: string[] = [];
const shownMenus: Menu[] = [];
const openedModals: Modal[] = [];

export const takeNotices = (): readonly string[] => raisedNotices.splice(0);

export const takeModals = (): readonly Modal[] => openedModals.splice(0);

export const takeMenus = (): readonly Menu[] => shownMenus.splice(0);

export class Notice {
  readonly message: string;

  constructor(message: string) {
    this.message = message;
    raisedNotices.push(message);
  }
}

export class Modal {
  app: App;
  isOpen = false;
  readonly titleEl: FakeElement;
  readonly contentEl: FakeElement;

  constructor(app: App) {
    const doc = new FakeDocument();
    this.app = app;
    this.titleEl = doc.createElement('div');
    this.contentEl = doc.createElement('div');
  }

  open(): void {
    this.isOpen = true;
    openedModals.push(this);
    this.onOpen();
  }

  close(): void {
    this.isOpen = false;
    this.onClose();
  }

  onOpen(): void {
    return undefined;
  }

  onClose(): void {
    return undefined;
  }
}

export class MenuItem {
  title = '';
  checked = false;
  choose: () => unknown = () => undefined;

  setTitle(title: string): this {
    this.title = title;
    return this;
  }

  setChecked(checked: boolean): this {
    this.checked = checked;
    return this;
  }

  onClick(callback: () => unknown): this {
    this.choose = callback;
    return this;
  }
}

export class Menu {
  readonly items: MenuItem[] = [];

  addItem(build: (item: MenuItem) => unknown): this {
    const item = new MenuItem();
    build(item);
    this.items.push(item);
    return this;
  }

  showAtMouseEvent(): this {
    shownMenus.push(this);
    return this;
  }
}

export class StatusBarItem extends EventTarget {
  textContent = '';
  readonly classes = new Set<string>();
  readonly classList = { add: (name: string): unknown => this.classes.add(name) };
}

export class Plugin {
  app: App;
  manifest: unknown;

  constructor(app: App, manifest: unknown) {
    this.app = app;
    this.manifest = manifest;
  }

  addStatusBarItem(): StatusBarItem {
    const item = new StatusBarItem();
    storeOfApp(this.app).statusBarItems.push(item);
    return item;
  }

  addCommand(command: CommandEntry): CommandEntry {
    storeOfApp(this.app).commands.push(command);
    return command;
  }

  addSettingTab(tab: PluginSettingTab): void {
    storeOfApp(this.app).settingTabs.push(tab);
  }

  registerView(type: string, create: (leaf: WorkspaceLeaf) => ItemView): void {
    storeOfApp(this.app).viewCreators.set(type, create);
  }

  async loadData(): Promise<unknown> {
    const store = storeOfApp(this.app);
    await store.dataHeld;
    return store.data;
  }

  async saveData(data: unknown): Promise<void> {
    const store = storeOfApp(this.app);
    if (store.saveFails) throw new Error('The data cannot be saved.');
    store.saved.push(data);
  }
}

export class PluginSettingTab {
  app: App;
  readonly containerEl: FakeElement = new FakeDocument().createElement('div');

  constructor(app: App) {
    this.app = app;
  }

  display(): void {
    return undefined;
  }

  hide(): void {
    this.containerEl.replaceChildren();
  }
}

export class ValueComponent {
  value = '';
  readonly options = new Map<string, string>();
  readonly inputEl: FakeElement;
  #changed: (value: string) => unknown = () => undefined;

  constructor(inputEl: FakeElement) {
    this.inputEl = inputEl;
  }

  addOption(value: string, display: string): this {
    this.options.set(value, display);
    return this;
  }

  setValue(value: string): this {
    this.value = value;
    return this;
  }

  getValue(): string {
    return this.value;
  }

  onChange(callback: (value: string) => unknown): this {
    this.#changed = callback;
    return this;
  }

  enter(value: string): unknown {
    this.value = value;
    return this.#changed(value);
  }

  leave(): void {
    this.inputEl.dispatchEvent(new Event('blur'));
  }
}

export class ButtonComponent {
  text = '';
  press: () => unknown = () => undefined;

  setButtonText(text: string): this {
    this.text = text;
    return this;
  }

  onClick(callback: () => unknown): this {
    this.press = callback;
    return this;
  }
}

const settingsByElement = new WeakMap<FakeElement, Setting>();

export const settingNamed = (container: FakeElement, name: string): Setting => {
  const found = container.children.map((child) => settingsByElement.get(child)).find((setting) => setting?.name === name);
  if (found === undefined) throw new Error(`no setting ${name}`);
  return found;
};

export class Setting {
  name = '';
  description = '';
  heading = false;
  value: ValueComponent | null = null;
  button: ButtonComponent | null = null;
  readonly settingEl: FakeElement;

  constructor(containerEl: FakeElement) {
    this.settingEl = containerEl.ownerDocument.createElement('div');
    settingsByElement.set(this.settingEl, this);
    containerEl.append(this.settingEl);
  }

  setName(name: string): this {
    this.name = name;
    return this;
  }

  setDesc(description: string): this {
    this.description = description;
    return this;
  }

  setHeading(): this {
    this.heading = true;
    return this;
  }

  #addValue(tagName: string, build: (component: ValueComponent) => unknown): this {
    this.value = new ValueComponent(this.settingEl.ownerDocument.createElement(tagName));
    build(this.value);
    return this;
  }

  addDropdown(build: (component: ValueComponent) => unknown): this {
    return this.#addValue('select', build);
  }

  addTextArea(build: (component: ValueComponent) => unknown): this {
    return this.#addValue('textarea', build);
  }

  addText(build: (component: ValueComponent) => unknown): this {
    return this.#addValue('input', build);
  }

  addButton(build: (component: ButtonComponent) => unknown): this {
    this.button = new ButtonComponent();
    build(this.button);
    return this;
  }
}
