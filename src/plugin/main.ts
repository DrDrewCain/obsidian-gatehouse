import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { FileSystemAdapter, Menu, Notice, Plugin } from 'obsidian';
import { createDispatcher } from '../core/dispatcher';
import type { Dispatcher } from '../core/dispatcher';
import type { LiveEvent } from '../core/events';
import type { Clock } from '../core/ports';
import { LEVELS } from '../shared/protocol';
import type { Level } from '../shared/protocol';
import { createBridge } from './bridge';
import type { Bridge } from './bridge';
import { createNodeRealPath } from './nodeRealPath';
import { createObsidianVault } from './obsidianVault';
import { createQueue } from './queue';
import { DEFAULT_SETTINGS, parseSettings } from './settings';
import type { GatehouseSettings } from './settings';
import { LEVEL_WORDS, statusText } from './statusBar';

type Gate = { readonly bridge: Bridge; readonly dispatcher: Dispatcher; readonly showStatus: () => void };
type LevelCommand = { readonly id: string; readonly name: string; readonly level: Level };

const UNSUPPORTED_NOTICE = 'Gatehouse: This platform is not supported.';
const UNSAVED_NOTICE = 'Gatehouse: The settings could not be saved.';
const CLICKABLE_CLASS = 'mod-clickable';
const CHANGE_ID_BYTES = 6;
const CLOCK: Clock = { now: () => Date.now() };
const LEVEL_COMMANDS: readonly LevelCommand[] = [
  { id: 'turn-off', name: 'Turn off', level: 'off' },
  { id: 'allow-reading', name: 'Allow reading', level: 'read' },
  { id: 'allow-edits', name: 'Allow edits', level: 'edit' },
];

const showLiveEvent = (_event: LiveEvent): void => undefined;

const raiseNotice = (text: string): Notice => new Notice(text);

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
    this.app.workspace.onLayoutReady(() => this.#apply(gate));
  }

  override onunload(): void {
    this.#unloaded = true;
    void this.#gate?.bridge.stop();
    this.#gate?.dispatcher.clear();
  }

  #createGate(adapter: FileSystemAdapter): Gate {
    const vaultBasePath = adapter.getBasePath();
    const fs = createNodeRealPath(vaultBasePath, (path) => adapter.getFullPath(path));
    const level = (): Level => this.#settings.level;
    const dispatcher = createDispatcher({
      vault: createObsidianVault(this.app, fs),
      fs,
      clock: CLOCK,
      policy: () => ({
        configDir: this.app.vault.configDir,
        protectedNames: this.#settings.protectedNames,
        protectedPaths: this.#settings.protectedPaths,
        readableLinkedFolders: this.#settings.readableLinkedFolders,
      }),
      level,
      pluginVersion: GATEHOUSE_VERSION,
      newId: () => randomBytes(CHANGE_ID_BYTES).toString('hex'),
      onEvent: showLiveEvent,
    });
    const item = this.addStatusBarItem();
    const showStatus = (): void => {
      item.textContent = statusText(level(), bridge.state());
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
      onState: showStatus,
    });
    const gate: Gate = { bridge, dispatcher, showStatus };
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
    menu.showAtMouseEvent(event);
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

  async #save(): Promise<void> {
    try {
      await this.#saving(() => this.saveData(this.#settings));
    } catch {
      raiseNotice(UNSAVED_NOTICE);
    }
  }
}
