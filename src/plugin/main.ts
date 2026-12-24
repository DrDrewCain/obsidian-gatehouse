import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { FileSystemAdapter, Menu, Notice, Plugin } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import { createDispatcher } from '../core/dispatcher';
import type { Dispatcher } from '../core/dispatcher';
import type { LiveEvent } from '../core/events';
import type { PathPolicyConfig } from '../core/pathPolicy';
import type { Clock, VaultPort } from '../core/ports';
import { LEVELS, LIMITS } from '../shared/protocol';
import type { BridgeError, Level, UndoResult } from '../shared/protocol';
import type { Result } from '../shared/result';
import { launcherPathFor, runtimeDirIn } from '../transport/runtimeDir';
import { createBridge } from './bridge';
import type { Bridge, BridgeState } from './bridge';
import { fanOut } from './fanOut';
import { createLiveStore } from './liveStore';
import type { LiveStore } from './liveStore';
import { GatehouseLiveView, LIVE_VIEW_TYPE } from './liveView';
import { createNodeRealPath } from './nodeRealPath';
import { createObsidianVault } from './obsidianVault';
import { createQueue } from './queue';
import { DEFAULT_SETTINGS, acceptedLessonsFolder, parseSettings } from './settings';
import type { GatehouseSettings } from './settings';
import { GatehouseSettingsTab } from './settingsTab';
import { clientConfig } from './settingsText';
import { LEVEL_WORDS, noticesFor, statusText, undoNotice } from './statusBar';

type Gate = { readonly lessonsFolderFrom: (folder: string) => string | null; readonly bridge: Bridge; readonly dispatcher: Dispatcher; readonly vault: VaultPort; readonly store: LiveStore; readonly vaultRoot: string; readonly showStatus: () => void };
type Undo = (dispatcher: Dispatcher) => Promise<Result<UndoResult, BridgeError>>;
type LevelCommand = { readonly id: string; readonly name: string; readonly level: Level };

const UNSUPPORTED_NOTICE = 'Gatehouse: This platform is not supported.';
const UNSAVED_NOTICE = 'Gatehouse: The settings could not be saved.';
const UNOPENED_NOTICE = 'Gatehouse: The note could not be opened.';
const UNCOPIED_NOTICE = 'Gatehouse: The text could not be copied.';
const UNDO_NAME = 'Undo last agent change';
const SHOW_NAME = 'Show activity';
const CLICKABLE_CLASS = 'mod-clickable';
const CHANGE_ID_BYTES = 6;
const CLOCK: Clock = { now: () => Date.now() };
const LEVEL_COMMANDS: readonly LevelCommand[] = [
  { id: 'turn-off', name: 'Turn off', level: 'off' },
  { id: 'allow-reading', name: 'Allow reading', level: 'read' },
  { id: 'allow-edits', name: 'Allow edits', level: 'edit' },
];

const undoLatest: Undo = (dispatcher) => dispatcher.undoLatest();

const undoableIds = (dispatcher: Dispatcher): readonly string[] =>
  dispatcher
    .changes(LIMITS.journalMaxEntries)
    .filter((change) => change.undoable)
    .map((change) => change.id);

const raiseNotice = (text: string): Notice => new Notice(text);

const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    raiseNotice(UNCOPIED_NOTICE);
    return false;
  }
};

const userId = (): number | null => (typeof process.getuid === 'function' ? process.getuid() : null);

export default class GatehousePlugin extends Plugin {
  readonly #saving = createQueue();
  #settings: GatehouseSettings = DEFAULT_SETTINGS;
  #gate: Gate | null = null;
  #unloaded = false;

  override async onload(): Promise<void> {
    const { adapter } = this.app.vault;
    if (!(adapter instanceof FileSystemAdapter)) {
      raiseNotice(UNSUPPORTED_NOTICE);
      return;
    }
    this.#settings = parseSettings(await this.loadData());
    if (this.#unloaded) return;
    const gate = this.#createGate(adapter);
    this.#gate = gate;
    gate.showStatus();
    for (const { id, name, level } of LEVEL_COMMANDS) this.addCommand({ id, name, callback: () => this.#setLevel(gate, level) });
    this.addCommand({ id: 'undo-last-agent-change', name: UNDO_NAME, callback: () => this.#undo(gate, undoLatest) });
    this.addCommand({ id: 'show-activity', name: SHOW_NAME, callback: () => this.#showActivity() });
    this.registerView(LIVE_VIEW_TYPE, (leaf) => this.#createLiveView(gate, leaf));
    this.addSettingTab(this.#createSettingsTab(gate));
    this.app.workspace.onLayoutReady(() => this.#apply(gate));
  }

  override onunload(): void {
    this.#unloaded = true;
    void this.#gate?.bridge.stop();
    this.#gate?.dispatcher.clear();
    this.app.workspace.detachLeavesOfType(LIVE_VIEW_TYPE);
  }

  #createGate(adapter: FileSystemAdapter): Gate {
    const vaultBasePath = adapter.getBasePath();
    const fs = createNodeRealPath(vaultBasePath, (path) => adapter.getFullPath(path));
    const level = (): Level => this.#settings.level;
    const policy = (): PathPolicyConfig => ({
      configDir: this.app.vault.configDir,
      protectedNames: this.#settings.protectedNames,
      protectedPaths: this.#settings.protectedPaths,
      readableLinkedFolders: this.#settings.readableLinkedFolders,
    });
    const lessonsFolderFrom = (folder: string): string | null => acceptedLessonsFolder(folder, policy(), fs);
    const vault = createObsidianVault(this.app, fs);
    const store = createLiveStore(CLOCK);
    const dispatcher = createDispatcher({
      vault,
      fs,
      clock: CLOCK,
      policy,
      lessonsFolder: () => lessonsFolderFrom(this.#settings.lessonsFolder),
      level,
      pluginVersion: GATEHOUSE_VERSION,
      newId: () => randomBytes(CHANGE_ID_BYTES).toString('hex'),
      onEvent: fanOut<LiveEvent>([store.push]).send,
    });
    const item = this.addStatusBarItem();
    const showStatus = (): void => {
      item.textContent = statusText(level(), bridge.state());
    };
    let before: BridgeState = { running: false, problem: null, clients: [] };
    const onState = (after: BridgeState): void => {
      const notices = noticesFor(level(), before, after);
      before = after;
      showStatus();
      store.setClients(after.clients);
      for (const notice of notices) raiseNotice(notice);
    };
    const bridge = createBridge({
      homeDir: homedir(),
      uid: userId(),
      vaultBasePath,
      vaultName: this.app.vault.getName(),
      pluginVersion: GATEHOUSE_VERSION,
      launcherSource: GATEHOUSE_LAUNCHER_SOURCE,
      level,
      dispatcher,
      clock: CLOCK,
      onState,
    });
    const gate: Gate = { lessonsFolderFrom, bridge, dispatcher, vault, store, vaultRoot: fs.vaultRoot, showStatus };
    item.classList.add(CLICKABLE_CLASS);
    item.addEventListener('click', (event) => this.#showMenu(gate, event));
    return gate;
  }

  #showMenu(gate: Gate, event: MouseEvent): void {
    const menu = new Menu();
    for (const level of LEVELS) {
      menu.addItem((item) =>
        item
          .setTitle(LEVEL_WORDS[level])
          .setChecked(level === this.#settings.level)
          .onClick(() => this.#setLevel(gate, level)),
      );
    }
    menu.addItem((item) => item.setTitle(UNDO_NAME).onClick(() => this.#undo(gate, undoLatest)));
    menu.addItem((item) => item.setTitle(SHOW_NAME).onClick(() => this.#showActivity()));
    menu.showAtMouseEvent(event);
  }

  #createLiveView({ dispatcher, vault, store }: Gate, leaf: WorkspaceLeaf): GatehouseLiveView {
    return new GatehouseLiveView(leaf, {
      store,
      undoableIds: () => undoableIds(dispatcher),
      undo: (changeId) => this.#undo({ dispatcher }, (from) => from.undo(changeId)),
      open: async (path) => {
        try {
          await vault.open(path, null);
        } catch {
          raiseNotice(UNOPENED_NOTICE);
        }
      },
    });
  }

  #createSettingsTab(gate: Gate): GatehouseSettingsTab {
    const { vault } = this.app;
    return new GatehouseSettingsTab(this.app, this, {
      settings: () => this.#settings,
      setLevel: (level) => this.#setLevel(gate, level),
      setList: (list, entries) => this.#change({ [list]: entries }),
      setLessonsFolder: (lessonsFolder) => this.#change({ lessonsFolder }),
      acceptsLessonsFolder: (folder) => gate.lessonsFolderFrom(folder) !== null,
      listContext: () => ({ configDir: vault.configDir, folderPaths: vault.getAllFolders(false).map((folder) => folder.path) }),
      command: gate.bridge.launcherCommand,
      clientConfig: () => clientConfig(launcherPathFor(runtimeDirIn(homedir())), gate.vaultRoot),
      copy: copyText,
      showActivity: () => this.#showActivity(),
    });
  }

  async #showActivity(): Promise<void> {
    if (this.#unloaded) return;
    const { workspace } = this.app;
    const shown = workspace.getLeavesOfType(LIVE_VIEW_TYPE)[0];
    const leaf = shown ?? workspace.getRightLeaf(false);
    if (leaf === null) return;
    if (shown === undefined) await leaf.setViewState({ type: LIVE_VIEW_TYPE, active: true });
    await workspace.revealLeaf(leaf);
  }

  async #undo({ dispatcher }: Pick<Gate, 'dispatcher'>, undo: Undo): Promise<void> {
    if (this.#unloaded) return;
    raiseNotice(undoNotice(await undo(dispatcher)));
  }

  async #apply(gate: Gate): Promise<void> {
    if (this.#unloaded) return;
    await gate.bridge.apply();
  }

  async #setLevel(gate: Gate, level: Level): Promise<void> {
    if (this.#unloaded) return;
    this.#settings = { ...this.#settings, level };
    gate.showStatus();
    await Promise.all([this.#apply(gate), this.#save()]);
  }

  async #change(change: Partial<GatehouseSettings>): Promise<void> {
    if (this.#unloaded) return;
    this.#settings = { ...this.#settings, ...change };
    await this.#save();
  }

  async #save(): Promise<void> {
    try {
      await this.#saving(() => this.saveData(this.#settings));
    } catch {
      raiseNotice(UNSAVED_NOTICE);
    }
  }
}
