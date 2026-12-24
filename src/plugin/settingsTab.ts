import { PluginSettingTab, Setting } from 'obsidian';
import type { App, Plugin, TextAreaComponent, TextComponent } from 'obsidian';
import type { Unadopted } from '../core/dispatcher';
import { LEVELS } from '../shared/protocol';
import type { Level } from '../shared/protocol';
import { goneText, unadoptedNotes } from './adoptText';
import { visible } from './describe';
import { parseFolder, parseList } from './settings';
import type { GatehouseSettings, SettingsList } from './settings';
import { LEVEL_SENTENCES, notesUnder, notesUnderLessonsFolder } from './settingsText';
import type { ListContext, ListNote } from './settingsText';
import { LEVEL_WORDS } from './statusBar';

export type SettingsTabDeps = {
  readonly settings: () => GatehouseSettings;
  readonly setLevel: (level: Level) => Promise<void>;
  readonly setList: (list: SettingsList, entries: readonly string[]) => Promise<void>;
  readonly setLessonsFolder: (folder: string) => Promise<void>;
  readonly acceptsLessonsFolder: (folder: string) => boolean;
  readonly unadoptedLessons: () => Promise<Unadopted>;
  readonly goneLessons: () => number;
  readonly forgetGoneLessons: () => Promise<void>;
  readonly listContext: () => ListContext;
  readonly command: () => string;
  readonly clientConfig: () => string;
  readonly copy: (text: string) => Promise<boolean>;
  readonly showActivity: () => Promise<void>;
  readonly showBrain: () => Promise<void>;
};

type Leave = () => Promise<void>;
type ListBox = { readonly list: SettingsList; readonly name: string; readonly description: string };

const LIST_BOXES: readonly ListBox[] = [
  { list: 'protectedNames', name: 'Protected file names', description: 'Agents may read notes with these names and never change them, in any folder. One entry per line.' },
  { list: 'protectedPaths', name: 'Protected paths', description: 'Agents may read these notes and folders and never change them. One entry per line.' },
  { list: 'readableLinkedFolders', name: 'Linked folders agents may read', description: 'Folders in the vault that are links to a place outside it. One entry per line.' },
];
const LESSONS_SENTENCE =
  'Agents keep what they learn here, one note per lesson. Only the lesson tools can change these notes. Leave it empty to switch lessons off.';
const SCOPE_SENTENCE = 'Claude Code adds this for the project folder you run it in. Put --scope user after add to have it in every project.';
const LEVEL_FIRST = 'Choose Read or Edit first. The launcher is written when the bridge starts.';
const FORGET = 'Forget them';
const COPY = 'Copy';
const COPIED = 'Copied';

const append = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, className: string, text = ''): HTMLElementTagNameMap[K] => {
  const made = parent.ownerDocument.createElement(tag);
  made.className = className;
  made.textContent = text;
  parent.append(made);
  return made;
};

const drawNotes = (region: HTMLElement, notes: readonly ListNote[]): void => {
  region.replaceChildren();
  for (const { text, entries } of notes) {
    append(region, 'p', 'gatehouse-note', text);
    if (entries.length === 0) continue;
    const list = append(region, 'ul', 'gatehouse-entries');
    for (const entry of entries) append(list, 'li', 'gatehouse-entry', visible(entry));
  }
};

export class GatehouseSettingsTab extends PluginSettingTab {
  readonly #deps: SettingsTabDeps;
  #leaves: readonly Leave[] = [];

  constructor(app: App, plugin: Plugin, deps: SettingsTabDeps) {
    super(app, plugin);
    this.#deps = deps;
  }

  override display(): void {
    this.#leaveAll();
    const { containerEl } = this;
    containerEl.replaceChildren();
    const connect = containerEl.ownerDocument.createElement('div');
    connect.className = 'gatehouse-connect';
    this.#drawLevel(containerEl, () => this.#drawConnect(connect));
    for (const box of LIST_BOXES) this.#drawList(containerEl, box);
    this.#drawLessonsFolder(containerEl);
    this.#drawGone(append(containerEl, 'div', 'gatehouse-forget'));
    new Setting(containerEl).setName('Connect an agent').setHeading();
    containerEl.append(connect);
    this.#drawConnect(connect);
    new Setting(containerEl)
      .setName('Live panel')
      .setDesc('Shows who is connected and what each agent does.')
      .addButton((button) => button.setButtonText('Show activity').onClick(() => this.#deps.showActivity()));
    new Setting(containerEl)
      .setName('Brain')
      .setDesc('Draws your notes and lessons in 3D and lights up as agents work.')
      .addButton((button) => button.setButtonText('Show brain').onClick(() => this.#deps.showBrain()));
  }

  override hide(): void {
    this.#leaveAll();
    super.hide();
  }

  #leaveAll(): void {
    const leaves = this.#leaves;
    this.#leaves = [];
    for (const leave of leaves) void leave();
  }

  #applyOnLeave(field: TextComponent | TextAreaComponent, apply: (text: string) => Promise<void>): void {
    let applied = field.getValue();
    const leave: Leave = async () => {
      const text = field.getValue();
      if (text === applied) return;
      applied = text;
      await apply(text);
    };
    this.#leaves = [...this.#leaves, leave];
    field.inputEl.addEventListener('blur', () => {
      void leave();
    });
  }

  #drawConnect(region: HTMLElement): void {
    region.replaceChildren();
    if (this.#deps.settings().level === 'off') {
      append(region, 'p', 'gatehouse-note', LEVEL_FIRST);
      return;
    }
    this.#drawCopyable(region, 'Claude Code', 'Run this command in a terminal.', this.#deps.command());
    append(region, 'p', 'gatehouse-note', SCOPE_SENTENCE);
    this.#drawCopyable(region, 'Other MCP clients', 'Add this block to the settings of the client.', this.#deps.clientConfig());
  }

  #drawLevel(container: HTMLElement, changed: () => void): void {
    new Setting(container)
      .setName('Level')
      .setDesc('What agents may do in this vault.')
      .addDropdown((dropdown) => {
        for (const level of LEVELS) dropdown.addOption(level, LEVEL_WORDS[level]);
        dropdown.setValue(this.#deps.settings().level).onChange((value) => this.#chooseLevel(value, changed));
      });
    const list = append(container, 'ul', 'gatehouse-levels');
    for (const level of LEVELS) append(list, 'li', 'gatehouse-note', `${LEVEL_WORDS[level]}: ${LEVEL_SENTENCES[level]}`);
  }

  async #chooseLevel(value: string, changed: () => void): Promise<void> {
    const level = LEVELS.find((known) => known === value);
    if (level === undefined) return;
    await this.#deps.setLevel(level);
    changed();
  }

  #drawList(container: HTMLElement, { list, name, description }: ListBox): void {
    const setting = new Setting(container).setName(name).setDesc(description);
    const region = append(container, 'div', 'gatehouse-notes');
    const showNotes = (entries: readonly string[]): void => drawNotes(region, notesUnder(list, entries, this.#deps.listContext()));
    const entries = this.#deps.settings()[list];
    setting.addTextArea((area) => {
      area.setValue(entries.join('\n')).onChange((text) => showNotes(parseList(text)));
      this.#applyOnLeave(area, (text) => this.#deps.setList(list, parseList(text)));
    });
    showNotes(entries);
  }

  #drawLessonsFolder(container: HTMLElement): void {
    const setting = new Setting(container).setName('Lessons folder').setDesc(LESSONS_SENTENCE);
    const region = append(container, 'div', 'gatehouse-notes gatehouse-lessons-notes');
    const unadopted = append(container, 'div', 'gatehouse-notes gatehouse-unadopted');
    let asked = 0;
    const showUnadopted = async (text: string): Promise<void> => {
      asked += 1;
      const turn = asked;
      unadopted.replaceChildren();
      if (parseFolder(text) !== this.#deps.settings().lessonsFolder) return;
      const unadoptedCount = await this.#deps.unadoptedLessons();
      if (turn === asked) drawNotes(unadopted, unadoptedNotes(unadoptedCount));
    };
    const showNotes = (text: string): void => {
      drawNotes(region, notesUnderLessonsFolder(text, this.#deps.acceptsLessonsFolder(parseFolder(text)), this.#deps.listContext().folderPaths));
      showUnadopted(text).catch(() => undefined);
    };
    const { lessonsFolder } = this.#deps.settings();
    setting.addText((field) => {
      field.setValue(lessonsFolder).onChange(showNotes);
      this.#applyOnLeave(field, async (text) => {
        await this.#deps.setLessonsFolder(parseFolder(text));
        showNotes(text);
      });
    });
    showNotes(lessonsFolder);
  }

  #drawGone(region: HTMLElement): void {
    region.replaceChildren();
    const text = goneText(this.#deps.goneLessons());
    if (text === null) return;
    new Setting(region).setName(text).addButton((button) => button.setButtonText(FORGET).onClick(() => this.#forget(region).catch(() => undefined)));
  }

  async #forget(region: HTMLElement): Promise<void> {
    try {
      await this.#deps.forgetGoneLessons();
    } finally {
      this.#drawGone(region);
    }
  }

  #drawCopyable(container: HTMLElement, name: string, description: string, text: string): void {
    new Setting(container)
      .setName(name)
      .setDesc(description)
      .addButton((button) =>
        button.setButtonText(COPY).onClick(async () => {
          if (await this.#deps.copy(text)) button.setButtonText(COPIED);
        }),
      );
    append(container, 'pre', 'gatehouse-code', text);
  }
}
