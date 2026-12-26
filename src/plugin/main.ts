import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { FileSystemAdapter, Menu, Notice, Plugin } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import { createBrainView } from '../brain/view';
import { createAdoptedLessons } from '../core/adoption';
import type { AdoptedLessons } from '../core/adoption';
import { createDispatcher } from '../core/dispatcher';
import type { Dispatcher } from '../core/dispatcher';
import type { LiveEvent } from '../core/events';
import type { PathPolicyConfig } from '../core/pathPolicy';
import type { Clock, VaultPort } from '../core/ports';
import { CHANGE_ID_LENGTH, LEVELS, LIMITS } from '../shared/protocol';
import type { BridgeError, Level, UndoResult } from '../shared/protocol';
import type { Result } from '../shared/result';
import { launcherPathFor, runtimeDirIn } from '../transport/runtimeDir';
import { createAdoptCommands } from './adoptCommands';
import { ADOPT_NAME, DROP_NAME } from './adoptText';
import { followAdopted, goneLessons } from './adoptedEvents';
import { BRAIN_VIEW_TYPE, BrainPane } from './brainPane';
import { createBridge } from './bridge';
import type { Bridge, BridgeState } from './bridge';
import { fanOut } from './fanOut';
import type { FanOut } from './fanOut';
import { createFollowMode } from './follow';
import type { FollowMode } from './follow';
import { colourFor, createLiveStore } from './liveStore';
import type { LiveStore } from './liveStore';
import { createNameTags } from './nameTags';
import type { NameTags } from './nameTags';
import { openNoteTabs, watchNotes } from './noteTabs';
import { GatehouseLiveView, LIVE_VIEW_TYPE } from './liveView';
import { createNodeRealPath } from './nodeRealPath';
import { createObsidianVault } from './obsidianVault';
import type { ObsidianVault } from './obsidianVault';
import { createQueue } from './queue';
import { createRedraw } from './redraw';
import type { Redraw } from './redraw';
import { DEFAULT_SETTINGS, acceptedLessonsFolder, parseAdopted, parseSettings } from './settings';
import type { GatehouseSettings } from './settings';
import { GatehouseSettingsTab } from './settingsTab';
import { clientConfig } from './settingsText';
import { LEVEL_WORDS, noticesFor, statusText, undoNotice } from './statusBar';
import { createVaultSource } from './vaultSource';
import { createWhereabouts } from './whereabouts';
import type { Whereabouts } from './whereabouts';

type Gate = { readonly adopted: AdoptedLessons; readonly beliefs: FanOut<void>; readonly lessonsFolderFrom: (folder: string) => string | null; readonly bridge: Bridge; readonly dispatcher: Dispatcher; readonly vault: ObsidianVault; readonly store: LiveStore; readonly events: FanOut<LiveEvent>; readonly clients: FanOut<readonly string[]>; readonly vaultRoot: string; readonly showStatus: () => void; readonly whereabouts: Whereabouts; readonly tags: NameTags; readonly redraw: Redraw; readonly follow: FollowMode };
type Undo = (dispatcher: Dispatcher) => Promise<Result<UndoResult, BridgeError>>;
type LevelCommand = { readonly id: string; readonly name: string; readonly level: Level };

const UNSUPPORTED_NOTICE = 'Gatehouse: This platform is not supported.';
const UNSAVED_NOTICE = 'Gatehouse: The settings could not be saved.';
const UNOPENED_NOTICE = 'Gatehouse: The note could not be opened.';
const UNCOPIED_NOTICE = 'Gatehouse: The text could not be copied.';
const UNDO_NAME = 'Undo last agent change';
const SHOW_NAME = 'Show activity';
const SHOW_BRAIN_NAME = 'Show brain';
const FOLLOW_NAME = 'Follow agents';
const CLICKABLE_CLASS = 'mod-clickable';
const HEX_DIGITS_PER_BYTE = 2;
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

const openNote = async (vault: VaultPort, path: string): Promise<void> => {
  try {
    await vault.show(path);
  } catch {
    raiseNotice(UNOPENED_NOTICE);
  }
};

const userId = (): number | null => (typeof process.getuid === 'function' ? process.getuid() : null);

export default class GatehousePlugin extends Plugin {
  readonly #saving = createQueue();
  readonly #showing = createQueue();
  #settings: GatehouseSettings = DEFAULT_SETTINGS;
  #gate: Gate | null = null;
  #unloaded = false;
  #stopFollowing: () => void = () => undefined;
  #stopWatchingNotes: () => void = () => undefined;

  override async onload(): Promise<void> {
    const { adapter } = this.app.vault;
    if (!(adapter instanceof FileSystemAdapter)) {
      raiseNotice(UNSUPPORTED_NOTICE);
      return;
    }
    const stored: unknown = await this.loadData();
    this.#settings = parseSettings(stored);
    if (this.#unloaded) return;
    const gate = this.#createGate(adapter, parseAdopted(stored));
    this.#gate = gate;
    gate.showStatus();
    for (const { id, name, level } of LEVEL_COMMANDS) this.addCommand({ id, name, callback: () => this.#setLevel(gate, level) });
    this.addCommand({ id: 'undo-last-agent-change', name: UNDO_NAME, callback: () => this.#undo(gate, undoLatest) });
    this.addCommand({ id: 'show-activity', name: SHOW_NAME, callback: () => this.#showActivity() });
    this.addCommand({ id: 'show-brain', name: SHOW_BRAIN_NAME, callback: () => this.#showBrain() });
    this.addCommand({ id: 'follow-agents', name: FOLLOW_NAME, callback: () => this.#toggleFollow(gate) });
    this.#addAdoptCommands(gate);
    this.registerView(LIVE_VIEW_TYPE, (leaf) => this.#createLiveView(gate, leaf));
    this.registerView(BRAIN_VIEW_TYPE, (leaf) => this.#createBrainPane(gate, leaf));
    this.addSettingTab(this.#createSettingsTab(gate));
    this.app.workspace.onLayoutReady(() => this.#start(gate));
  }

  override onunload(): void {
    this.#unloaded = true;
    this.#stopFollowing();
    this.#stopWatchingNotes();
    this.#gate?.follow.stop();
    this.#gate?.vault.dispose();
    this.#gate?.redraw.stop();
    this.#gate?.tags.clear();
    void this.#gate?.bridge.stop();
    this.#gate?.dispatcher.clear();
    this.app.workspace.detachLeavesOfType(LIVE_VIEW_TYPE);
    this.app.workspace.detachLeavesOfType(BRAIN_VIEW_TYPE);
  }

  #createGate(adapter: FileSystemAdapter, stored: readonly string[]): Gate {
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
    const whereabouts = createWhereabouts(CLOCK);
    const tags = createNameTags();
    const redraw = createRedraw({
      window: () => this.app.workspace.containerEl.ownerDocument.defaultView ?? window,
      now: CLOCK.now,
      nextChange: whereabouts.nextChange,
      draw: () => tags.draw(openNoteTabs(this.app.workspace), whereabouts.places()),
    });
    whereabouts.subscribe(redraw.schedule);
    const vault = createObsidianVault(this.app, fs, redraw.schedule);
    const follow = createFollowMode({ tab: vault.follow, notify: raiseNotice });
    const store = createLiveStore(CLOCK);
    const events = fanOut<LiveEvent>([store.push, whereabouts.push, follow.push]);
    const clients = fanOut<readonly string[]>([store.setClients, whereabouts.setClients]);
    const beliefs = fanOut<void>([]);
    const adopted = createAdoptedLessons(stored, { save: () => this.#save(adopted), changed: beliefs.send });
    const dispatcher = createDispatcher({
      vault,
      fs,
      clock: CLOCK,
      policy,
      lessonsFolder: () => lessonsFolderFrom(this.#settings.lessonsFolder),
      adopted,
      level,
      pluginVersion: GATEHOUSE_VERSION,
      newId: () => randomBytes(CHANGE_ID_LENGTH / HEX_DIGITS_PER_BYTE).toString('hex'),
      onEvent: events.send,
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
      clients.send(after.clients);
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
      onEvent: events.send,
    });
    const gate: Gate = { adopted, beliefs, lessonsFolderFrom, bridge, dispatcher, vault, store, events, clients, vaultRoot: fs.vaultRoot, showStatus, whereabouts, tags, redraw, follow };
    item.classList.add(CLICKABLE_CLASS);
    item.addEventListener('click', (event) => this.#showMenu(gate, event));
    return gate;
  }

  #addAdoptCommands({ adopted, lessonsFolderFrom }: Gate): void {
    const { adopt, drop } = createAdoptCommands({
      app: this.app,
      adopted,
      lessonsFolder: () => lessonsFolderFrom(this.#settings.lessonsFolder),
      isOver: () => this.#unloaded,
      notify: raiseNotice,
    });
    this.addCommand({ id: 'adopt-lesson', name: ADOPT_NAME, callback: adopt });
    this.addCommand({ id: 'drop-lesson', name: DROP_NAME, callback: drop });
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
    menu.addItem((item) => item.setTitle(SHOW_BRAIN_NAME).onClick(() => this.#showBrain()));
    menu.addItem((item) =>
      item
        .setTitle(FOLLOW_NAME)
        .setChecked(gate.follow.isOn())
        .onClick(() => this.#toggleFollow(gate)),
    );
    menu.showAtMouseEvent(event);
  }

  #toggleFollow({ follow }: Gate): void {
    if (this.#unloaded) return;
    follow.toggle();
  }

  #createLiveView({ dispatcher, vault, store }: Gate, leaf: WorkspaceLeaf): GatehouseLiveView {
    return new GatehouseLiveView(leaf, {
      store,
      undoableIds: () => undoableIds(dispatcher),
      undo: (changeId) => this.#undo({ dispatcher }, (from) => from.undo(changeId)),
      open: (path) => openNote(vault, path),
    });
  }

  #createBrainPane({ adopted, beliefs, bridge, events, clients, vault, lessonsFolderFrom }: Gate, leaf: WorkspaceLeaf): BrainPane {
    return new BrainPane(leaf, {
      createView: createBrainView,
      vault: createVaultSource(this.app, { current: () => ({ folder: lessonsFolderFrom(this.#settings.lessonsFolder), isAdopted: adopted.has }), onChange: beliefs.add }),
      colourOf: colourFor,
      onEvent: events.add,
      clients: () => bridge.state().clients,
      onClients: clients.add,
      open: (path) => openNote(vault, path),
      notify: raiseNotice,
    });
  }

  #createSettingsTab(gate: Gate): GatehouseSettingsTab {
    const { vault } = this.app;
    return new GatehouseSettingsTab(this.app, this, {
      settings: () => this.#settings,
      setLevel: (level) => this.#setLevel(gate, level),
      setList: (list, entries) => this.#change(gate, { [list]: entries }),
      setLessonsFolder: (lessonsFolder) => this.#change(gate, { lessonsFolder }),
      acceptsLessonsFolder: (folder) => gate.lessonsFolderFrom(folder) !== null,
      unadoptedLessons: gate.dispatcher.unadopted,
      goneLessons: () => goneLessons(this.app, gate.adopted).length,
      forgetGoneLessons: () => gate.adopted.drop(goneLessons(this.app, gate.adopted)),
      listContext: () => ({ configDir: vault.configDir, folderPaths: vault.getAllFolders(false).map((folder) => folder.path) }),
      command: gate.bridge.launcherCommand,
      clientConfig: () => clientConfig(launcherPathFor(runtimeDirIn(homedir())), gate.vaultRoot),
      copy: copyText,
      showActivity: () => this.#showActivity(),
      showBrain: () => this.#showBrain(),
    });
  }

  #showActivity(): Promise<void> {
    return this.#show(LIVE_VIEW_TYPE, () => this.app.workspace.getRightLeaf(false));
  }

  #showBrain(): Promise<void> {
    return this.#show(BRAIN_VIEW_TYPE, () => this.app.workspace.getLeaf('tab'));
  }

  #show(type: string, newLeaf: () => WorkspaceLeaf | null): Promise<void> {
    return this.#showing(async () => {
      if (this.#unloaded) return;
      const { workspace } = this.app;
      const shown = workspace.getLeavesOfType(type)[0];
      const leaf = shown ?? newLeaf();
      if (leaf === null) return;
      if (shown === undefined) await leaf.setViewState({ type, active: true });
      await workspace.revealLeaf(leaf);
    });
  }

  async #undo({ dispatcher }: Pick<Gate, 'dispatcher'>, undo: Undo): Promise<void> {
    if (this.#unloaded) return;
    raiseNotice(undoNotice(await undo(dispatcher)));
  }

  async #start(gate: Gate): Promise<void> {
    if (this.#unloaded) return;
    this.#stopFollowing = followAdopted(this.app.vault, gate.adopted);
    this.#stopWatchingNotes = watchNotes(this.app, gate.whereabouts, gate.redraw, gate.follow);
    await this.#apply(gate);
  }

  async #apply(gate: Gate): Promise<void> {
    if (this.#unloaded) return;
    await gate.bridge.apply();
  }

  async #setLevel(gate: Gate, level: Level): Promise<void> {
    if (this.#unloaded) return;
    this.#settings = { ...this.#settings, level };
    gate.showStatus();
    await Promise.all([this.#apply(gate), this.#saveSettings(gate)]);
  }

  async #change(gate: Gate, change: Partial<GatehouseSettings>): Promise<void> {
    if (this.#unloaded) return;
    this.#settings = { ...this.#settings, ...change };
    gate.beliefs.send();
    await this.#saveSettings(gate);
  }

  async #saveSettings({ adopted }: Gate): Promise<void> {
    try {
      await this.#save(adopted);
    } catch {
      return;
    }
  }

  async #save(adopted: AdoptedLessons): Promise<void> {
    try {
      await this.#saving(() => this.saveData({ ...this.#settings, adoptedLessons: adopted.paths() }));
    } catch (error) {
      raiseNotice(UNSAVED_NOTICE);
      throw error;
    }
  }
}
