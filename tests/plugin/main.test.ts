import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { App } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBridgeClient } from '../../src/launcher/bridgeClient';
import type { BridgeClient } from '../../src/launcher/bridgeClient';
import GatehousePlugin from '../../src/plugin/main';
import { DEFAULT_SETTINGS } from '../../src/plugin/settings';
import { LEVEL_SENTENCES, clientConfig } from '../../src/plugin/settingsText';
import { isRecord } from '../../src/core/validate';
import { LIMITS } from '../../src/shared/protocol';
import type { Level } from '../../src/shared/protocol';
import { descriptorPathFor, launcherPathFor, logPathFor, runtimeDirIn, socketPathFor, vaultKeyFor } from '../../src/transport/runtimeDir';
import { controlsOf, settingNamed, takeMenus, takeModals, takeNotices } from '../fakes/obsidian';
import type { FakeElement } from '../fakes/dom';
import type { AppControls, Modal } from '../fakes/obsidian';
import { sharedBrains } from './brainStandIn';
import type { RecordedBrain } from './brainStandIn';

vi.mock('../../src/brain/view', async () => {
  const standIn = await import('./brainStandIn');
  return { createBrainView: standIn.sharedBrains.create };
});

const MANIFEST = { id: 'gatehouse', name: 'Gatehouse', version: '0.0.0', minAppVersion: '0.0.0', author: '', description: '' };
const STORED = { ...DEFAULT_SETTINGS, adoptedLessons: [] };
const UNSUPPORTED_NOTICE = 'Gatehouse: This platform is not supported.';
const UNSAVED_NOTICE = 'Gatehouse: The settings could not be saved.';

type World = {
  readonly plugin: GatehousePlugin;
  readonly controls: AppControls;
  readonly runtimeDir: string;
  readonly vaultPath: string;
  readonly socketPath: string;
  readonly descriptorPath: string;
};

const cleanups: (() => Promise<void> | void)[] = [];

beforeEach(() => {
  takeNotices();
  takeMenus();
  takeModals();
  sharedBrains.brains.splice(0);
  sharedBrains.failWith(null);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

const makeWorld = (level: Level): World => {
  const home = mkdtempSync('/tmp/gh-');
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  vi.stubEnv('HOME', home);
  if (homedir() !== home) throw new Error('The home directory is not the temporary one.');
  const vaultPath = join(home, 'vault');
  mkdirSync(vaultPath);
  const app = new App();
  const controls = controlsOf(app);
  controls.setBasePath(vaultPath);
  controls.storeData({ level });
  controls.addNote('Notes/a.md', 'alpha\n');
  const plugin = new GatehousePlugin(app, MANIFEST);
  const runtimeDir = runtimeDirIn(home);
  const key = vaultKeyFor(realpathSync.native(vaultPath));
  const world = { plugin, controls, runtimeDir, vaultPath, socketPath: socketPathFor(runtimeDir, key), descriptorPath: descriptorPathFor(runtimeDir, key) };
  cleanups.push(async () => {
    plugin.onunload();
    await vi.waitFor(() => expect(existsSync(world.socketPath)).toBe(false));
  });
  return world;
};

const shownText = (world: World): string | undefined => world.controls.statusBarItems()[0]?.textContent;

const clientOf = (world: World): BridgeClient => {
  const client = createBridgeClient({ runtimeDir: world.runtimeDir, uid: process.getuid?.() ?? -1, vaultPath: world.vaultPath, client: () => ({ name: 'probe', version: '1' }) });
  cleanups.push(() => client.close());
  return client;
};

const running = (world: World): Promise<void> => vi.waitFor(() => expect(existsSync(world.descriptorPath)).toBe(true));

const stopped = (world: World): Promise<void> => vi.waitFor(() => expect([existsSync(world.descriptorPath), existsSync(world.socketPath)]).toEqual([false, false]));

const runCommand = async (world: World, name: string): Promise<void> => {
  const command = world.controls.commands().find((entry) => entry.name === name);
  if (command?.callback === undefined) throw new Error(`no command ${name}`);
  await command.callback();
};

const loadAndReady = async (level: Level): Promise<World> => {
  const world = makeWorld(level);
  await world.plugin.onload();
  world.controls.readyLayout();
  return world;
};

const openTab = (world: World): FakeElement => {
  const [tab] = world.controls.settingTabs();
  if (tab === undefined) throw new Error('no settings tab');
  tab.display();
  return tab.containerEl;
};

const enter = (tab: FakeElement, name: string, value: string): Promise<void> => {
  const component = settingNamed(tab, name).value;
  if (component === null) throw new Error(`nothing to enter in ${name}`);
  return Promise.resolve(component.enter(value)).then(() => undefined);
};

const leave = (tab: FakeElement, name: string): void => {
  settingNamed(tab, name).value?.leave();
};

const press = async (tab: FakeElement, name: string): Promise<void> => {
  await settingNamed(tab, name).button?.press();
};

describe('the plugin as it loads', () => {
  it('raises a notice and registers nothing over a vault that is not on a disk', async () => {
    const world = makeWorld('read');
    world.controls.useAdapterOtherThanDisk();
    await world.plugin.onload();
    world.controls.readyLayout();
    expect(takeNotices()).toEqual([UNSUPPORTED_NOTICE]);
    expect(world.controls.commands()).toEqual([]);
    expect(world.controls.statusBarItems()).toEqual([]);
    expect(world.controls.viewTypes()).toEqual([]);
    expect(world.controls.settingTabs()).toEqual([]);
    expect(existsSync(world.runtimeDir)).toBe(false);
  });

  it('starts nothing at level off', async () => {
    const world = await loadAndReady('off');
    expect(shownText(world)).toBe('Gatehouse: Off');
    expect(existsSync(world.runtimeDir)).toBe(false);
  });

  it('starts the bridge at the stored level only once the layout is ready', async () => {
    const world = makeWorld('read');
    await world.plugin.onload();
    expect(shownText(world)).toBe('Gatehouse: Read');
    await new Promise((resolve) => setImmediate(resolve));
    expect(existsSync(world.runtimeDir)).toBe(false);
    world.controls.readyLayout();
    await running(world);
    expect(readFileSync(launcherPathFor(world.runtimeDir), 'utf8')).toBe('launcher stand-in');
  });

  it('serves the vault and shows the client in the status bar', async () => {
    const world = await loadAndReady('read');
    await running(world);
    const client = clientOf(world);
    expect(await client.call('vault.info', {})).toMatchObject({ ok: true, value: { vaultName: 'Stand-in vault', level: 'read', pluginVersion: '0.0.0', noteCount: 1 } });
    expect(await client.call('notes.read', { path: '.obsidian/app.json' })).toMatchObject({ ok: false, error: { error: { code: 'FORBIDDEN_PATH' } } });
    expect(shownText(world)).toBe('Gatehouse: Read · “probe”');
    expect(takeNotices()).toEqual(['Gatehouse: “probe” connected (Read)']);
  });
});

describe('the adopted lessons', () => {
  const LESSON = '---\ngatehouse: lesson\nlevel: 0\n---\n# T\n\nAlpha.\n';
  const PATH = 'Lessons/a.md';

  const load = async (adoptedLessons: readonly unknown[], prepare: (world: World) => void = () => undefined): Promise<World> => {
    const world = makeWorld('edit');
    world.controls.storeData({ level: 'edit', adoptedLessons });
    world.controls.addNote(PATH, LESSON);
    world.controls.addNote('Lessons/b.md', LESSON);
    prepare(world);
    await world.plugin.onload();
    world.controls.readyLayout();
    await running(world);
    return world;
  };

  const recalled = async (world: World): Promise<unknown> => {
    const reply = await clientOf(world).call('lessons.recall', { query: 'alpha' });
    return reply.ok ? reply.value : reply;
  };

  it('are read from the data of the plugin, and no other note is believed', async () => {
    expect(await recalled(await load([PATH, 7]))).toMatchObject({ lessons: [{ path: PATH }] });
    expect(await recalled(await load([]))).toEqual({ lessons: [], truncated: false });
  });

  it('and the settings are written together, so that neither write loses the other', async () => {
    const world = await load([PATH]);
    const reply = clientOf(world).call('lessons.remember', { title: 'New', statement: 'Alpha.' });
    await runCommand(world, 'Allow edits');
    await reply;
    const both = { ...STORED, level: 'edit', adoptedLessons: [PATH, 'Lessons/New.md'] };
    expect(world.controls.savedData().at(-1)).toEqual(both);
    await runCommand(world, 'Allow reading');
    expect(world.controls.savedData().at(-1)).toEqual({ ...both, level: 'read' });
  });

  const saved = (world: World): unknown => world.controls.savedData().at(-1);

  it('follow a rename and a delete in the app, with no pane open', async () => {
    const world = await load([PATH, 'Lessons/b.md']);
    world.controls.renameNote(PATH, 'Lessons/Sub/c.md');
    await vi.waitFor(() => expect(saved(world)).toMatchObject({ adoptedLessons: ['Lessons/b.md', 'Lessons/Sub/c.md'] }));
    expect(await recalled(world)).toMatchObject({ lessons: [{ path: 'Lessons/Sub/c.md' }, { path: 'Lessons/b.md' }] });
    world.controls.removeNote('Lessons/b.md');
    await vi.waitFor(() => expect(saved(world)).toMatchObject({ adoptedLessons: ['Lessons/Sub/c.md'] }));
  });

  it('do not take in a note that is renamed to a path that was adopted', async () => {
    const world = await load(['Lessons/gone.md']);
    world.controls.renameNote(PATH, 'Lessons/gone.md');
    await vi.waitFor(() => expect(saved(world)).toMatchObject({ adoptedLessons: [] }));
    expect(await recalled(world)).toEqual({ lessons: [], truncated: false });
  });

  it('are kept while the vault has not shown their notes yet', async () => {
    const world = makeWorld('edit');
    world.controls.storeData({ level: 'edit', adoptedLessons: ['Lessons/later.md'] });
    await world.plugin.onload();
    expect(world.controls.savedData()).toEqual([]);
    world.controls.addNote('Lessons/later.md', LESSON);
    world.controls.readyLayout();
    await running(world);
    expect(await recalled(world)).toMatchObject({ lessons: [{ path: 'Lessons/later.md' }] });
    expect(world.controls.savedData()).toEqual([]);
  });

  it('lose nothing at load when notes are missing, and are given again once the notes are there', async () => {
    const world = await load(['Lessons/late.md', PATH]);
    expect(world.controls.savedData()).toEqual([]);
    world.controls.addNote('Lessons/late.md', LESSON);
    expect(await recalled(world)).toMatchObject({ lessons: [{ path: PATH }, { path: 'Lessons/late.md' }] });
  });

  const forgetPart = (tab: FakeElement): FakeElement => {
    const [part, ...others] = tab.all('gatehouse-forget');
    if (part === undefined || others.length > 0) throw new Error('not one part to forget in');
    return part;
  };

  it('are forgotten by the button in the settings alone, and only those whose note is gone when it is pressed', async () => {
    const world = await load(['Lessons/gone.md', 'Lessons/late.md', PATH, 'Lessons']);
    const part = forgetPart(openTab(world));
    const line = settingNamed(part, '3 adopted lessons have no note any more.');
    expect(line.button?.text).toBe('Forget them');
    expect(world.controls.savedData()).toEqual([]);
    world.controls.addNote('Lessons/late.md', LESSON);
    await line.button?.press();
    expect(world.controls.savedData()).toEqual([{ ...STORED, level: 'edit', adoptedLessons: ['Lessons/late.md', PATH] }]);
    expect(part.children).toEqual([]);
  });

  it('have no line in the settings when each has its note, in composed or decomposed form', async () => {
    const world = await load([PATH, 'Lessons/\u00e9.md'], ({ controls }) => controls.addNote('Lessons/e\u0301.md', LESSON));
    expect(forgetPart(openTab(world)).children).toEqual([]);
  });

  it('have no line in the settings before the layout is ready', async () => {
    const world = makeWorld('off');
    world.controls.storeData({ level: 'off', adoptedLessons: ['Lessons/late.md'] });
    await world.plugin.onload();
    expect(forgetPart(openTab(world)).children).toEqual([]);
    world.controls.readyLayout();
    expect(forgetPart(openTab(world)).children).toHaveLength(1);
  });

  it('are out of the settings with a notice when forgetting them cannot be saved', async () => {
    const world = await load(['Lessons/gone.md'], ({ controls }) => controls.failSave());
    const part = forgetPart(openTab(world));
    takeNotices();
    await settingNamed(part, '1 adopted lesson has no note any more.').button?.press();
    expect([takeNotices(), part.children]).toEqual([[UNSAVED_NOTICE], []]);
  });

  it('are listened for only from the layout on, and until the plugin is unloaded', async () => {
    const world = makeWorld('off');
    await world.plugin.onload();
    expect(world.controls.listeners()).toBe(0);
    world.controls.readyLayout();
    expect(world.controls.listeners()).toBe(7);
    world.plugin.onunload();
    expect(world.controls.listeners()).toBe(0);
  });

  it('are not listened for when the plugin was unloaded before the layout', async () => {
    const world = makeWorld('off');
    await world.plugin.onload();
    world.plugin.onunload();
    world.controls.readyLayout();
    expect(world.controls.listeners()).toBe(0);
  });

  it('stay as they are in the run, with a notice, when they cannot be saved', async () => {
    const world = await load([PATH], ({ controls }) => controls.failSave());
    takeNotices();
    expect(await clientOf(world).call('lessons.remember', { title: 'New', statement: 'Alpha.' })).toMatchObject({ ok: true });
    expect(takeNotices()).toContain(UNSAVED_NOTICE);
    expect(await recalled(world)).toMatchObject({ lessons: [{ path: 'Lessons/New.md' }, { path: PATH }] });
  });
});

describe('the commands that adopt and drop a lesson', () => {
  const ADOPT = 'Adopt this note as a lesson';
  const DROP = 'Stop treating this note as a lesson';
  const PATH = 'Lessons/a.md';
  const LESSON = '---\ngatehouse: lesson\nlevel: 1\nhelped: 4\nconfirmed: true\n---\n# <b>T</b>\n\nAlpha.\n\n## Sources\n\n- [[Lessons/x]]\n- [[Lessons/y]]\n- [[Lessons/b]]\n';

  const load = async (adoptedLessons: readonly string[] = [], active: string | null = PATH, settings: Record<string, unknown> = {}): Promise<World> => {
    const world = makeWorld('off');
    world.controls.storeData({ level: 'off', adoptedLessons, ...settings });
    world.controls.addNote(PATH, LESSON);
    world.controls.addNote('Lessons/plain.md', '# plain\n');
    for (const path of adoptedLessons.filter((entry) => entry !== PATH)) world.controls.addNote(path, LESSON);
    await world.plugin.onload();
    world.controls.readyLayout();
    world.controls.activate(active);
    return world;
  };

  const dialog = async (world: World): Promise<Modal> => {
    await runCommand(world, ADOPT);
    const [modal, ...others] = takeModals();
    if (modal === undefined || others.length > 0) throw new Error('not one dialog');
    expect([modal.isOpen, world.controls.savedData()]).toEqual([true, []]);
    return modal;
  };

  const choose = async (modal: Modal, text: string): Promise<void> => {
    modal.contentEl.all('gatehouse-choice').find((button) => button.textContent === text)?.click();
    await new Promise((resolve) => setImmediate(resolve));
  };

  const saved = (world: World): readonly unknown[] => world.controls.savedData();

  it('shows what agents would be given, as text, and adopts at Adopt alone', async () => {
    const world = await load(['Lessons/b.md', 'Notes/y.md']);
    const modal = await dialog(world);
    expect(modal.titleEl.textContent).toBe('Adopt this note as a lesson');
    expect(modal.contentEl.all('gatehouse-note').map(({ textContent }) => textContent)).toEqual([
      'Title: <b>T</b>',
      'Level: 1',
      'Helped 4, wrong 0',
      'The note says it was written by: not stated',
      'Agents would be given this statement:',
      'Alpha.',
      'It says it rests on these lessons:',
      'Lessons/x.md (not a lesson)\nLessons/y.md (not a lesson)\nLessons/b.md',
    ]);
    expect(modal.contentEl.children.map(({ className }) => className)).toEqual(['gatehouse-adoption', 'gatehouse-own', 'modal-button-container']);
    expect(modal.contentEl.all('gatehouse-own').map((part) => part.children.map(({ textContent }) => textContent))).toEqual([
      ['It says it rests on 3 lessons. 2 of them are not lessons.', 'Confirmed: yes', 'This note says you confirmed it. Adopting it means you do.'],
    ]);
    expect(modal.contentEl.all('gatehouse-adoption').map((part) => part.all('gatehouse-from-note').length)).toEqual([2]);
    expect(modal.contentEl.all('gatehouse-choice').map(({ textContent }) => textContent)).toEqual(['Adopt', 'Cancel']);
    await choose(modal, 'Adopt');
    expect([modal.isOpen, saved(world), takeNotices()]).toEqual([false, [{ ...STORED, adoptedLessons: ['Lessons/b.md', 'Notes/y.md', PATH] }], ['Gatehouse: Agents are now given this lesson.']]);
  });

  it('adopts nothing at Cancel, nor when the dialog is closed', async () => {
    const world = await load();
    const modal = await dialog(world);
    await choose(modal, 'Cancel');
    (await dialog(world)).close();
    expect([modal.isOpen, saved(world), takeNotices()]).toEqual([false, [], []]);
  });

  it.each([
    { name: 'no note is open', adopted: [], active: null, settings: {}, notice: 'Gatehouse: No note is open.' },
    { name: 'the note is not in the folder', adopted: [], active: 'Notes/a.md', settings: {}, notice: 'Gatehouse: This note is not in the lessons folder.' },
    { name: 'lessons are off', adopted: [], active: PATH, settings: { lessonsFolder: '' }, notice: 'Gatehouse: This note is not in the lessons folder.' },
    { name: 'the note does not read as a lesson', adopted: [], active: 'Lessons/plain.md', settings: {}, notice: 'Gatehouse: This note does not read as a lesson.' },
    { name: 'the note is adopted', adopted: [PATH], active: PATH, settings: {}, notice: 'Gatehouse: This note is already adopted as a lesson.' },
  ])('says so and shows no dialog when $name', async ({ adopted, active, settings, notice }) => {
    const world = await load(adopted, active, settings);
    await runCommand(world, ADOPT);
    expect([takeNotices(), takeModals(), saved(world)]).toEqual([[notice], [], []]);
  });

  it('adopts nothing when the set is full', async () => {
    const world = await load(Array.from({ length: LIMITS.adoptedLessons }, (_entry, index) => `Lessons/${index}.md`));
    await runCommand(world, ADOPT);
    expect([takeNotices(), takeModals()]).toEqual([['Gatehouse: Too many lessons are adopted.'], []]);
  });

  it.each([
    { name: 'was changed', change: ({ controls }: World) => controls.writeNote(PATH, LESSON.replace('Alpha', 'Beta')) },
    { name: 'was renamed', change: ({ controls }: World) => controls.renameNote(PATH, 'Lessons/b.md') },
    { name: 'was deleted', change: ({ controls }: World) => controls.removeNote(PATH) },
  ])('adopts nothing when the note $name while the dialog was open', async ({ change }) => {
    const world = await load();
    const modal = await dialog(world);
    change(world);
    await choose(modal, 'Adopt');
    expect([takeNotices(), saved(world)]).toEqual([['Gatehouse: The note has changed. Run the command again.'], []]);
  });

  it('adopts nothing once the plugin is unloaded', async () => {
    const world = await load();
    const modal = await dialog(world);
    world.plugin.onunload();
    await choose(modal, 'Adopt');
    expect(saved(world)).toEqual([]);
  });

  it('drops the note that is open, with a notice either way', async () => {
    const world = await load([PATH, 'Lessons/b.md']);
    await runCommand(world, DROP);
    await runCommand(world, DROP);
    world.controls.activate(null);
    await runCommand(world, DROP);
    expect(saved(world)).toEqual([{ ...STORED, adoptedLessons: ['Lessons/b.md'] }]);
    expect(takeNotices()).toEqual(['Gatehouse: Agents are no longer given this lesson.', 'Gatehouse: This note is not adopted as a lesson.', 'Gatehouse: No note is open.']);
  });

  it('shows in the settings how many notes are not adopted, once the folder is in force', async () => {
    const world = await load();
    const line = (tab: FakeElement): string => tab.all('gatehouse-unadopted').map(({ textContent }) => textContent).join('|');
    const tab = openTab(world);
    await vi.waitFor(() => expect(line(tab)).toContain('1 note in this folder is not adopted as a lesson'));
    await enter(tab, 'Lessons folder', 'Notes');
    expect(line(tab)).toBe('');
    await enter(tab, 'Lessons folder', 'Lessons/');
    await vi.waitFor(() => expect(line(tab)).toContain('1 note'));
    await enter(tab, 'Lessons folder', 'Notes');
    leave(tab, 'Lessons folder');
    await new Promise((resolve) => setImmediate(resolve));
    expect(line(tab)).toBe('');
    await enter(tab, 'Lessons folder', 'Lessons');
    leave(tab, 'Lessons folder');
    await vi.waitFor(() => expect(line(tab)).toContain('1 note'));
  });
});

describe('a change of the level', () => {
  it('has the nine commands', async () => {
    const world = await loadAndReady('off');
    expect(world.controls.commands().map(({ id, name }) => [id, name])).toEqual([
      ['turn-off', 'Turn off'],
      ['allow-reading', 'Allow reading'],
      ['allow-edits', 'Allow edits'],
      ['undo-last-agent-change', 'Undo last agent change'],
      ['show-activity', 'Show activity'],
      ['show-brain', 'Show brain'],
      ['follow-agents', 'Follow agents'],
      ['adopt-lesson', 'Adopt this note as a lesson'],
      ['drop-lesson', 'Stop treating this note as a lesson'],
    ]);
  });

  it('starts and stops the bridge by command and saves each level', async () => {
    const world = await loadAndReady('off');
    await runCommand(world, 'Allow edits');
    expect(existsSync(world.descriptorPath)).toBe(true);
    expect(shownText(world)).toBe('Gatehouse: Edit');
    expect(world.controls.savedData().at(-1)).toEqual({ ...STORED, level: 'edit' });
    await runCommand(world, 'Allow reading');
    expect(shownText(world)).toBe('Gatehouse: Read');
    await runCommand(world, 'Turn off');
    expect(existsSync(world.descriptorPath)).toBe(false);
    expect(shownText(world)).toBe('Gatehouse: Off');
    expect(world.controls.savedData().at(-1)).toEqual({ ...STORED, level: 'off' });
  });

  it('takes effect from the menu of the status bar, which marks the level', async () => {
    const world = await loadAndReady('off');
    world.controls.statusBarItems()[0]?.dispatchEvent(new Event('click'));
    const items = takeMenus()[0]?.items ?? [];
    expect(items.map(({ title, checked }) => [title, checked])).toEqual([
      ['Off', true],
      ['Read', false],
      ['Edit', false],
      ['Undo last agent change', false],
      ['Show activity', false],
      ['Show brain', false],
      ['Follow agents', false],
    ]);
    await items[1]?.choose();
    expect(shownText(world)).toBe('Gatehouse: Read');
    expect(existsSync(world.descriptorPath)).toBe(true);
  });

  it('turns the bridge off and says so when the settings cannot be saved', async () => {
    const world = await loadAndReady('read');
    await running(world);
    world.controls.failSave();
    await runCommand(world, 'Turn off');
    expect(existsSync(world.descriptorPath)).toBe(false);
    expect(takeNotices()).toEqual([UNSAVED_NOTICE]);
  });
});

const panelOf = (world: World): FakeElement => {
  const [view, ...others] = world.controls.sideViews();
  if (view === undefined || others.length > 0) throw new Error('not one panel');
  return view.contentEl;
};

const drawn = (world: World, className: string): readonly string[] => {
  const panel = panelOf(world);
  panel.ownerDocument.defaultView.runFrames();
  return panel.all(className).map((element) => element.textContent);
};

const append = (world: World): Promise<unknown> => clientOf(world).call('notes.append', { path: 'Notes/a.md', content: 'beta\n' });

describe('the live panel', () => {
  it('shows a refusal that the server makes itself, once in a second', async () => {
    const world = await loadAndReady('read');
    await running(world);
    await runCommand(world, 'Show activity');
    const client = clientOf(world);
    const replies = await Promise.all(Array.from({ length: 60 }, () => client.call('vault.info', {})));
    expect(replies.filter((reply) => !reply.ok).length).toBeGreaterThan(10);
    const refusals = drawn(world, 'gatehouse-text').filter((text) => text === 'tried to look at the vault: refused, there were too many requests at once').length;
    expect([1, 2]).toContain(refusals);
  });

  it('shows the path of a request that the level refuses, and writes it in the activity log', async () => {
    const world = await loadAndReady('read');
    await running(world);
    await runCommand(world, 'Show activity');
    await clientOf(world).call('notes.append', { path: `Notes/a${String.fromCodePoint(0x200b)}.md`, content: 'x' });
    expect(drawn(world, 'gatehouse-words')).toEqual(['tried to add to a note: refused, the level you have set does not allow it']);
    expect(drawn(world, 'gatehouse-place')).toEqual(['Notes/a<U+200B>.md']);
    const log = readFileSync(logPathFor(world.runtimeDir, vaultKeyFor(realpathSync.native(world.vaultPath))), 'utf8');
    const entry: unknown = JSON.parse(log);
    expect(entry).toMatchObject({ method: 'notes.append', path: `Notes/a${String.fromCodePoint(0x200b)}.md`, code: 'LEVEL_TOO_LOW' });
  });

  it('opens in the right sidebar once and is only revealed after that', async () => {
    const world = await loadAndReady('off');
    await runCommand(world, 'Show activity');
    await runCommand(world, 'Show activity');
    expect(drawn(world, 'gatehouse-empty')).toEqual(['No agent is connected.']);
    const methods = world.controls.calls().map((call) => call.method);
    expect(methods.filter((method) => ['getRightLeaf', 'setViewState', 'revealLeaf'].includes(method))).toEqual(['getRightLeaf', 'setViewState', 'revealLeaf', 'revealLeaf']);
  });

  it('shows a change as it happens and undoes it with its button', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    await runCommand(world, 'Show activity');
    expect(await append(world)).toMatchObject({ ok: true });
    expect(drawn(world, 'gatehouse-client')).toEqual(['probeadded to Notes/a.md']);
    expect(drawn(world, 'gatehouse-text')).toEqual(['added to Notes/a.md']);
    takeNotices();
    panelOf(world).all('gatehouse-undo')[0]?.click();
    await vi.waitFor(() => expect(takeNotices()).toEqual(['Gatehouse: undid the change to “Notes/a.md”']));
    expect(world.controls.content('Notes/a.md')).toBe('alpha\n');
    expect(drawn(world, 'gatehouse-text')).toEqual(['undid a change to Notes/a.md', 'added to Notes/a.md']);
    expect(drawn(world, 'gatehouse-undo')).toEqual([]);
  });

  it('leaves the tab of the person alone when a client opens a note, and comes to the front at a click of the person', async () => {
    const world = await loadAndReady('read');
    world.controls.addNote('Notes/mine.md', 'mine');
    world.controls.showInView('Notes/mine.md', null);
    world.controls.activateTab('Notes/mine.md');
    const noteTabs = () => world.controls.tabs().filter(({ path }) => path !== null);
    await running(world);
    await clientOf(world).call('notes.open', { path: 'Notes/a.md' });
    expect(noteTabs()).toEqual([{ path: 'Notes/mine.md', active: true }, { path: 'Notes/a.md', active: false }]);
    await runCommand(world, 'Show activity');
    drawn(world, 'gatehouse-path');
    panelOf(world).all('gatehouse-path')[0]?.click();
    await vi.waitFor(() => expect(noteTabs()).toEqual([{ path: 'Notes/mine.md', active: false }, { path: 'Notes/a.md', active: true }]));
  });

  it('opens the note of a line, and says so when the note has gone', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    await runCommand(world, 'Show activity');
    await clientOf(world).call('notes.create', { path: 'Notes/new.md', content: 'x' });
    drawn(world, 'gatehouse-path');
    const link = panelOf(world).all('gatehouse-path')[0];
    link?.click();
    await vi.waitFor(() => expect(world.controls.calls().filter((call) => call.method === 'openFile').map((call) => call.path)).toEqual(['Notes/new.md']));
    await runCommand(world, 'Undo last agent change');
    const before = world.controls.paths();
    takeNotices();
    link?.click();
    await vi.waitFor(() => expect(takeNotices()).toEqual(['Gatehouse: The note could not be opened.']));
    expect(world.controls.paths()).toEqual(before);
  });
});

const brainOf = async (): Promise<RecordedBrain> => {
  await vi.waitFor(() => expect(sharedBrains.brains).toHaveLength(1));
  const [brain] = sharedBrains.brains;
  if (brain === undefined) throw new Error('no brain');
  return brain;
};

describe('the brain', () => {
  const WAYS: Readonly<Record<string, (world: World) => Promise<void>>> = {
    'the command': (world) => runCommand(world, 'Show brain'),
    'the menu of the status bar': async (world) => {
      world.controls.statusBarItems()[0]?.dispatchEvent(new Event('click'));
      await takeMenus()[0]?.items.find(({ title }) => title === 'Show brain')?.choose();
    },
    'the settings tab': async (world) => {
      const [tab] = world.controls.settingTabs();
      if (tab === undefined) throw new Error('no settings tab');
      tab.display();
      await settingNamed(tab.containerEl, 'Brain').button?.press();
    },
  };

  const placings = (world: World): readonly (readonly [string, string | null])[] =>
    world.controls
      .calls()
      .filter(({ method }) => ['getLeaf', 'getRightLeaf', 'setViewState', 'revealLeaf'].includes(method))
      .map(({ method, detail }) => [method, detail]);

  it.each(Object.entries(WAYS))('opens as a tab from %s, once, and is only revealed after that', async (_name, show) => {
    const world = await loadAndReady('off');
    await show(world);
    await show(world);
    expect(placings(world)).toEqual([['getLeaf', '"tab"'], ['setViewState', 'gatehouse-brain'], ['revealLeaf', 'gatehouse-brain'], ['revealLeaf', 'gatehouse-brain']]);
    expect(world.controls.sideViews()).toHaveLength(1);
  });

  it('opens once when it is asked for twice at the same moment', async () => {
    const world = await loadAndReady('off');
    await Promise.all(Object.values(WAYS).map((show) => show(world)));
    expect(world.controls.sideViews()).toHaveLength(1);
  });

  it('shows the vault at rest at level off', async () => {
    const world = await loadAndReady('off');
    await runCommand(world, 'Show brain');
    const { options, clients, pushed } = await brainOf();
    expect(options.graph.nodes.map(({ id }) => id)).toEqual(['Notes/a.md']);
    expect([clients, pushed]).toEqual([[[]], []]);
  });

  it('shows the lessons of the folder in the settings', async () => {
    const world = makeWorld('off');
    world.controls.storeData({ level: 'off', lessonsFolder: 'Learned', adoptedLessons: ['Learned/x.md', 'Lessons/z.md'] });
    world.controls.addNote('Learned/forged.md', '---\ngatehouse: lesson\nlevel: 2\n---\n# x\n');
    world.controls.addNote('Lessons/z.md', '---\ngatehouse: lesson\nlevel: 1\n---\n# z\n');
    world.controls.addNote('Learned/x.md', '---\ngatehouse: lesson\nlevel: 2\n---\n# x\n');
    await world.plugin.onload();
    world.controls.readyLayout();
    await runCommand(world, 'Show brain');
    const { options } = await brainOf();
    expect(options.graph.nodes.map(({ id, kind, level }) => [id, kind, level])).toEqual([
      ['Learned/forged.md', 'note', 0],
      ['Learned/x.md', 'lesson', 2],
      ['Lessons/z.md', 'note', 0],
      ['Notes/a.md', 'note', 0],
    ]);
    const tab = openTab(world);
    await enter(tab, 'Lessons folder', 'Lessons');
    leave(tab, 'Lessons folder');
    const brain = await brainOf();
    await vi.waitFor(() => {
      world.controls.sideViews()[0]?.contentEl.ownerDocument.defaultView.runTimers();
      expect(brain.graphs.at(-1)?.graph.nodes.filter(({ kind }) => kind === 'lesson').map(({ id }) => id)).toEqual(['Lessons/z.md']);
    });
  });

  it('is told who connects and what each does, in the colour of the live panel', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    await runCommand(world, 'Show brain');
    const { options, clients, pushed } = await brainOf();
    expect(await append(world)).toMatchObject({ ok: true });
    expect(clients).toEqual([[], ['probe']]);
    expect(pushed.map(({ kind, client, path }) => [kind, client, path])).toEqual([['request', 'probe', 'Notes/a.md'], ['result', 'probe', 'Notes/a.md']]);
    await runCommand(world, 'Show activity');
    const dots = world.controls.sideViews().flatMap(({ contentEl }) => contentEl.all('gatehouse-client').flatMap((client) => client.all('gatehouse-dot')));
    expect(dots.map((dot) => dot.className)).toEqual([`gatehouse-dot gatehouse-colour-${options.colourOf('probe')}`]);
  });

  it('knows the clients that were there before it opened', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    await append(world);
    await runCommand(world, 'Show brain');
    expect((await brainOf()).clients).toEqual([['probe']]);
  });

  it('opens a note at a click, and says so without making one when the note has gone', async () => {
    const world = await loadAndReady('off');
    await runCommand(world, 'Show brain');
    const { options } = await brainOf();
    options.onOpen('Notes/a.md');
    await vi.waitFor(() => expect(world.controls.calls().filter(({ method }) => method === 'openFile').map(({ path }) => path)).toEqual(['Notes/a.md']));
    world.controls.removeNote('Notes/a.md');
    const before = world.controls.paths();
    options.onOpen('Notes/a.md');
    await vi.waitFor(() => expect(takeNotices()).toEqual(['Gatehouse: The note could not be opened.']));
    expect(world.controls.paths()).toEqual(before);
  });

  it('raises one notice when it cannot be drawn, and the rest goes on', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    sharedBrains.failWith(new Error('no WebGL'));
    await runCommand(world, 'Show brain');
    await vi.waitFor(() => expect(takeNotices()).toEqual(['Gatehouse: The brain could not be drawn.']));
    expect(await append(world)).toMatchObject({ ok: true });
    expect(world.controls.content('Notes/a.md')).toBe('alpha\nbeta\n');
  });
});

describe('an undo by command', () => {
  it('undoes the last change of an agent and names the note', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    await append(world);
    takeNotices();
    await runCommand(world, 'Undo last agent change');
    expect(takeNotices()).toEqual(['Gatehouse: undid the change to “Notes/a.md”']);
    expect(world.controls.content('Notes/a.md')).toBe('alpha\n');
  });

  it('gives the reason when there is nothing to undo', async () => {
    const world = await loadAndReady('off');
    await runCommand(world, 'Undo last agent change');
    expect(takeNotices()[0]).toMatch(/^Gatehouse: could not undo\. ./u);
  });
});

describe('a bridge that cannot start', () => {
  it('raises one notice with the reason', async () => {
    const world = makeWorld('read');
    writeFileSync(world.runtimeDir, '');
    await world.plugin.onload();
    world.controls.readyLayout();
    await vi.waitFor(() => expect(shownText(world)).toBe('Gatehouse: problem'));
    expect(takeNotices()).toEqual([`Gatehouse: ${world.runtimeDir} is not a directory.`]);
  });
});

describe('the settings tab', () => {
  const copied = (write: (text: string) => Promise<void>): void => {
    vi.stubGlobal('navigator', { clipboard: { writeText: write } });
    cleanups.push(() => {
      vi.unstubAllGlobals();
    });
  };

  it('shows the level with a sentence on each, and changes it', async () => {
    const world = await loadAndReady('off');
    const tab = openTab(world);
    const level = settingNamed(tab, 'Level').value;
    expect([level?.value, [...(level?.options ?? [])]]).toEqual(['off', [['off', 'Off'], ['read', 'Read'], ['edit', 'Edit']]]);
    expect(tab.all('gatehouse-levels')[0]?.children.map((item) => item.textContent)).toEqual([
      `Off: ${LEVEL_SENTENCES.off}`,
      `Read: ${LEVEL_SENTENCES.read}`,
      `Edit: ${LEVEL_SENTENCES.edit}`,
    ]);
    await enter(tab, 'Level', 'read');
    expect(shownText(world)).toBe('Gatehouse: Read');
    expect(existsSync(world.descriptorPath)).toBe(true);
  });

  it('shows each list with one entry on a line and says so', async () => {
    const world = makeWorld('off');
    world.controls.storeData({ level: 'off', protectedNames: ['A.md', 'B.md'], protectedPaths: ['Private'], readableLinkedFolders: ['Shared, too'] });
    await world.plugin.onload();
    const tab = openTab(world);
    const lists = ['Protected file names', 'Protected paths', 'Linked folders agents may read'].map((name) => settingNamed(tab, name));
    expect(lists.map((setting) => setting.value?.value)).toEqual(['A.md\nB.md', 'Private', 'Shared, too']);
    expect(lists.every((setting) => setting.description.includes('One entry per line.'))).toBe(true);
  });

  const FORBIDDEN = { ok: false, error: { error: { code: 'FORBIDDEN_PATH' } } };

  it('protects a path once the person leaves the box, and saves the list then', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    const client = clientOf(world);
    const edit = { path: 'Notes/a.md', content: 'x' };
    const tab = openTab(world);
    await enter(tab, 'Protected paths', ' Notes \n\n');
    expect(await client.call('notes.append', edit)).toMatchObject({ ok: true });
    expect(world.controls.savedData()).toEqual([]);
    leave(tab, 'Protected paths');
    expect(await client.call('notes.append', edit)).toMatchObject(FORBIDDEN);
    await vi.waitFor(() => expect(world.controls.savedData()).toEqual([{ ...STORED, level: 'edit', protectedPaths: ['Notes'] }]));
  });

  it('keeps a protected path protected while it is retyped', async () => {
    const world = makeWorld('edit');
    world.controls.storeData({ level: 'edit', protectedPaths: ['Notes'] });
    await world.plugin.onload();
    world.controls.readyLayout();
    await running(world);
    const client = clientOf(world);
    const tab = openTab(world);
    for (const typed of ['Note', '', 'Notes/a']) {
      await enter(tab, 'Protected paths', typed);
      expect(await client.call('notes.append', { path: 'Notes/a.md', content: 'x' })).toMatchObject(FORBIDDEN);
    }
    expect(world.controls.savedData()).toEqual([]);
  });

  it('shows the lessons folder with what it means', async () => {
    const world = await loadAndReady('off');
    const setting = settingNamed(openTab(world), 'Lessons folder');
    expect([setting.value?.value, setting.value?.inputEl.tagName, setting.description]).toEqual([
      'Lessons',
      'input',
      'Agents keep what they learn here, one note per lesson. Only the lesson tools can change these notes. Leave it empty to switch lessons off.',
    ]);
  });

  it('says under the lessons folder, as it is typed, that it is not accepted or spelled otherwise in the vault', async () => {
    const world = await loadAndReady('off');
    const tab = openTab(world);
    const notes = (): readonly string[] => tab.all('gatehouse-lessons-notes').flatMap((region) => region.all('gatehouse-note').map((note) => note.textContent));
    expect(notes()).toEqual([]);
    await enter(tab, 'Lessons folder', '../up');
    expect(notes()).toEqual(['This is not a folder Gatehouse accepts, so lessons are off.']);
    await enter(tab, 'Lessons folder', 'notes/');
    expect(notes()).toEqual(['The vault has a folder spelled Notes. Type it exactly so, or the lessons kept there will not be found.']);
    leave(tab, 'Lessons folder');
    await vi.waitFor(() => expect(world.controls.savedData()).toEqual([{ ...STORED, lessonsFolder: 'notes' }]));
    const [shown] = openTab(world).all('gatehouse-lessons-notes');
    expect(shown?.textContent).toContain('spelled Notes.');
    await enter(tab, 'Lessons folder', 'Notes');
    expect(notes()).toEqual([]);
  });

  it('guards the lessons folder, and another one once the person leaves the field', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    const client = clientOf(world);
    const create = (path: string): Promise<unknown> => client.call('notes.create', { path, content: 'x' });
    expect(await create('Lessons/a.md')).toMatchObject(FORBIDDEN);
    const tab = openTab(world);
    await enter(tab, 'Lessons folder', ' Learned ');
    expect(await create('Lessons/a.md')).toMatchObject(FORBIDDEN);
    expect(world.controls.savedData()).toEqual([]);
    leave(tab, 'Lessons folder');
    expect(await create('Lessons/a.md')).toMatchObject({ ok: true });
    expect(await create('Learned/a.md')).toMatchObject(FORBIDDEN);
    await vi.waitFor(() => expect(world.controls.savedData()).toEqual([{ ...STORED, level: 'edit', lessonsFolder: 'Learned' }]));
    await enter(tab, 'Lessons folder', '');
    leave(tab, 'Lessons folder');
    expect(await create('Learned/a.md')).toMatchObject({ ok: true });
  });

  it('keeps a lesson in the folder of the settings, and switches lessons off when the field is left empty', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    const client = clientOf(world);
    const path = 'Lessons/Retry once.md';
    expect(await client.call('lessons.remember', { title: 'Retry once', statement: 'A flaky call works later.' })).toMatchObject({ ok: true, value: { path, level: 0 } });
    expect(await client.call('lessons.mark', { path, verdict: 'wrong' })).toMatchObject({ ok: true, value: { helped: 0, wrong: 1 } });
    expect(await client.call('lessons.recall', { query: 'flaky' })).toMatchObject({ ok: true, value: { lessons: [{ path, by: 'probe', wrong: 1 }] } });
    expect(world.controls.content(path)).toContain('wrong: 1\nconfirmed: false\n');
    const tab = openTab(world);
    await enter(tab, 'Lessons folder', ' ');
    leave(tab, 'Lessons folder');
    expect(await client.call('lessons.recall', { query: 'flaky' })).toMatchObject({ ok: false, error: { error: { code: 'NOT_FOUND', message: 'Lessons are switched off.' } } });
  });

  it.each(['Protected file names', 'Protected paths', 'Linked folders agents may read', 'Lessons folder'])('saves nothing when the person leaves %s as it was', async (name) => {
    const world = await loadAndReady('off');
    const tab = openTab(world);
    leave(tab, name);
    await new Promise((resolve) => setImmediate(resolve));
    expect(world.controls.savedData()).toEqual([]);
  });

  it('applies what was typed when the tab is hidden with the person still in the box', async () => {
    const world = await loadAndReady('off');
    const tab = openTab(world);
    await enter(tab, 'Protected paths', 'Private');
    world.controls.settingTabs()[0]?.hide();
    await vi.waitFor(() => expect(world.controls.savedData()).toEqual([{ ...STORED, protectedPaths: ['Private'] }]));
    expect(tab.children).toEqual([]);
  });

  it('shows the notes under a list as it is typed, as plain text', async () => {
    const world = await loadAndReady('off');
    const tab = openTab(world);
    const notes = (): readonly string[] => tab.all('gatehouse-entry').map((entry) => entry.textContent);
    expect(notes()).toEqual([]);
    await enter(tab, 'Linked folders agents may read', `Notes\n../<b>${String.fromCodePoint(0x202e)}`);
    expect(notes()).toEqual(['../<b><U+202E>', '../<b><U+202E>']);
    await enter(tab, 'Linked folders agents may read', 'Notes');
    expect(notes()).toEqual([]);
  });

  const connectPart = (tab: FakeElement): FakeElement => {
    const [part, ...others] = tab.all('gatehouse-connect');
    if (part === undefined || others.length > 0) throw new Error('not one part');
    return part;
  };

  it('shows how to connect only at a level at which the launcher is written', async () => {
    const world = await loadAndReady('off');
    const tab = openTab(world);
    const first = 'Choose Read or Edit first. The launcher is written when the bridge starts.';
    expect([connectPart(tab).textContent, tab.all('gatehouse-code')]).toEqual([first, []]);
    await enter(tab, 'Level', 'read');
    expect(tab.all('gatehouse-code')).toHaveLength(2);
    expect(connectPart(tab).textContent).not.toContain(first);
    await enter(tab, 'Level', 'off');
    expect([connectPart(tab).textContent, tab.all('gatehouse-code')]).toEqual([first, []]);
  });

  it('shows the command and the block for other clients, and copies each', async () => {
    const world = await loadAndReady('read');
    const texts: string[] = [];
    copied(async (text) => {
      texts.push(text);
    });
    const tab = openTab(world);
    const launcher = launcherPathFor(world.runtimeDir);
    const vault = realpathSync.native(world.vaultPath);
    const command = `claude mcp add gatehouse -- node '${launcher}' --vault '${vault}'`;
    const shown = tab.all('gatehouse-code').map((block) => block.textContent);
    expect(shown).toEqual([command, clientConfig(launcher, vault)]);
    expect(tab.textContent).toContain('Claude Code adds this for the project folder you run it in. Put --scope user after add to have it in every project.');
    expect(settingNamed(tab, 'Connect an agent').heading).toBe(true);
    await press(connectPart(tab), 'Claude Code');
    await press(connectPart(tab), 'Other MCP clients');
    expect(texts).toEqual(shown);
    expect(settingNamed(connectPart(tab), 'Claude Code').button?.text).toBe('Copied');
  });

  it('says so when a text cannot be copied', async () => {
    const world = await loadAndReady('read');
    copied(() => Promise.reject(new Error('refused')));
    const tab = openTab(world);
    await press(connectPart(tab), 'Claude Code');
    expect(takeNotices()).toEqual(['Gatehouse: The text could not be copied.']);
    expect(settingNamed(connectPart(tab), 'Claude Code').button?.text).toBe('Copy');
  });

  it('opens the live panel', async () => {
    const world = await loadAndReady('off');
    await press(openTab(world), 'Live panel');
    expect(world.controls.sideViews()).toHaveLength(1);
  });

  it('draws the tab anew each time it is shown', async () => {
    const world = await loadAndReady('off');
    const count = openTab(world).children.length;
    await runCommand(world, 'Allow reading');
    const tab = openTab(world);
    expect(tab.children).toHaveLength(count);
    expect(settingNamed(tab, 'Level').value?.value).toBe('read');
  });
});

describe('the plugin as it unloads', () => {
  it('stops the bridge', async () => {
    const world = await loadAndReady('read');
    await running(world);
    world.plugin.onunload();
    await stopped(world);
    expect(readdirSync(world.runtimeDir)).toEqual(['launcher.js']);
  });

  it('takes the panel away', async () => {
    const world = await loadAndReady('off');
    await runCommand(world, 'Show activity');
    world.plugin.onunload();
    expect(world.controls.sideViews()).toEqual([]);
    await runCommand(world, 'Show activity');
    expect(world.controls.sideViews()).toEqual([]);
  });

  it('takes the brain away and disposes of it', async () => {
    const world = await loadAndReady('off');
    await runCommand(world, 'Show brain');
    const brain = await brainOf();
    world.plugin.onunload();
    expect([world.controls.sideViews(), brain.disposed, world.controls.listeners()]).toEqual([[], 1, 0]);
    await runCommand(world, 'Show brain');
    expect(world.controls.sideViews()).toEqual([]);
  });

  it('starts nothing when the layout is ready only after the unload', async () => {
    const world = makeWorld('read');
    await world.plugin.onload();
    world.plugin.onunload();
    world.controls.readyLayout();
    await runCommand(world, 'Allow edits');
    expect(existsSync(world.runtimeDir)).toBe(false);
  });

  it('registers nothing when it is unloaded while the settings load', async () => {
    const world = makeWorld('read');
    const release = world.controls.holdData();
    const loading = world.plugin.onload();
    world.plugin.onunload();
    release();
    await loading;
    expect(world.controls.commands()).toEqual([]);
    expect(world.controls.statusBarItems()).toEqual([]);
  });
});

describe('the name tags in open notes', () => {
  const tagsIn = (world: World, path: string): readonly string[] => {
    world.controls.mainWindow().runFrames();
    return world.controls
      .noteAreas()
      .filter((area) => area.path === path)
      .flatMap((area) => area.contentEl.all('gatehouse-tag').map((tag) => tag.textContent));
  };

  const reading = async (): Promise<{ readonly world: World; readonly client: BridgeClient }> => {
    const world = await loadAndReady('read');
    await running(world);
    world.controls.addNote('Notes/mine.md', '# Method\n');
    world.controls.showInView('Notes/mine.md', null);
    const client = clientOf(world);
    await client.call('notes.read', { path: 'Notes/mine.md', heading: 'Method' });
    return { world, client };
  };

  it('show an agent on the note it reads, rest it after 5 seconds by one timer, and drop it when it leaves', async () => {
    const { world, client } = await reading();
    expect(tagsIn(world, 'Notes/mine.md')).toEqual(['“probe” · Method']);
    expect(world.controls.mainWindow().timers()).toHaveLength(1);
    client.close();
    await vi.waitFor(() => expect(tagsIn(world, 'Notes/mine.md')).toEqual([]));
  });

  it('show on a tab that appears later, at the change of layout and at the opening of a file', async () => {
    const { world } = await reading();
    for (const event of ['layout-change', 'file-open']) {
      world.controls.showInView('Notes/mine.md', null);
      world.plugin.app.workspace.trigger(event);
      expect(tagsIn(world, 'Notes/mine.md').every((text) => text === '“probe” · Method')).toBe(true);
    }
    expect(tagsIn(world, 'Notes/mine.md')).toHaveLength(3);
  });

  it('show in the tab of Gatehouse once it has shown the note', async () => {
    const { world, client } = await reading();
    tagsIn(world, 'Notes/mine.md');
    await client.call('notes.open', { path: 'Notes/a.md' });
    expect(tagsIn(world, 'Notes/a.md')).toEqual(['“probe”']);
  });

  it('pass over a tab that holds no loaded note', async () => {
    const { world } = await reading();
    world.controls.addNote('Notes/later.md', 'later\n');
    world.controls.showInView('Notes/later.md', null);
    world.controls.deferTab('Notes/later.md');
    world.plugin.app.workspace.trigger('layout-change');
    expect(tagsIn(world, 'Notes/mine.md')).toEqual(['“probe” · Method']);
  });

  it('go with a renamed note and are gone with a deleted one', async () => {
    const { world } = await reading();
    tagsIn(world, 'Notes/mine.md');
    world.controls.renameNote('Notes/mine.md', 'Notes/moved.md');
    expect(tagsIn(world, 'Notes/moved.md')).toEqual(['“probe” · Method']);
    world.controls.removeNote('Notes/moved.md');
    expect(tagsIn(world, 'Notes/moved.md')).toEqual([]);
  });

  it('are all gone after the unload, with nothing left waiting', async () => {
    const { world } = await reading();
    expect(tagsIn(world, 'Notes/mine.md')).toHaveLength(1);
    world.plugin.onunload();
    expect(world.controls.noteAreas().flatMap((area) => area.contentEl.children)).toEqual([]);
    expect([world.controls.mainWindow().timers(), world.controls.mainWindow().frames(), world.controls.listeners()]).toEqual([[], 0, 0]);
  });
});

describe('follow mode', () => {
  const ON = 'Gatehouse: Following agents. Their notes show in the tab beside yours.';
  const OFF = 'Gatehouse: No longer following agents.';

  const menuItem = (world: World) => {
    world.controls.statusBarItems()[0]?.dispatchEvent(new Event('click'));
    const item = takeMenus()[0]?.items.find(({ title }) => title === 'Follow agents');
    if (item === undefined) throw new Error('no menu item');
    return item;
  };

  const working = async (): Promise<World> => {
    const world = await loadAndReady('edit');
    await running(world);
    world.controls.addNote('Notes/mine.md', 'mine\n');
    world.controls.showInView('Notes/mine.md', null);
    world.controls.activateTab('Notes/mine.md');
    return world;
  };

  const noteTabs = (world: World) => world.controls.tabs().filter(({ path }) => path !== null);

  it('has a command, and a menu item that is ticked while it is on', async () => {
    const world = await working();
    expect(world.controls.commands().find(({ id }) => id === 'follow-agents')?.name).toBe('Follow agents');
    takeNotices();
    expect(menuItem(world).checked).toBe(false);
    await runCommand(world, 'Follow agents');
    expect(menuItem(world).checked).toBe(true);
    await menuItem(world).choose();
    expect(menuItem(world).checked).toBe(false);
    expect(takeNotices()).toEqual([ON, OFF]);
    expect(world.controls.savedData()).toEqual([]);
  });

  it('shows the notes of the agents beside the person, a new one among them', async () => {
    const world = await working();
    await runCommand(world, 'Follow agents');
    const client = clientOf(world);
    await client.call('notes.read', { path: 'Notes/a.md' });
    await vi.waitFor(() => expect(noteTabs(world)).toEqual([{ path: 'Notes/mine.md', active: true }, { path: 'Notes/a.md', active: false }]));
    await client.call('notes.create', { path: 'Notes/new.md', content: 'x' });
    await vi.waitFor(() => expect(noteTabs(world)).toEqual([{ path: 'Notes/mine.md', active: true }, { path: 'Notes/new.md', active: false }]));
    world.controls.mainWindow().runFrames();
    expect(world.controls.noteAreas().map((area) => [area.path, area.contentEl.all('gatehouse-tag').length])).toEqual([['Notes/mine.md', 0], ['Notes/new.md', 1]]);
  });

  it('turns off with the notice when its tab is closed', async () => {
    const world = await working();
    await runCommand(world, 'Follow agents');
    await clientOf(world).call('notes.read', { path: 'Notes/a.md' });
    await vi.waitFor(() => expect(noteTabs(world)).toHaveLength(2));
    takeNotices();
    world.controls.closeTab('Notes/a.md');
    world.plugin.app.workspace.trigger('layout-change');
    expect([takeNotices(), menuItem(world).checked]).toEqual([[OFF], false]);
  });

  it('is off without a word after the unload, and cannot be turned on', async () => {
    const world = await working();
    await runCommand(world, 'Follow agents');
    takeNotices();
    world.plugin.onunload();
    const tabs = world.controls.tabs();
    await runCommand(world, 'Follow agents');
    expect([takeNotices(), world.controls.tabs()]).toEqual([[], tabs]);
  });

  it('shows a note an agent opens in the follow tab and in the kept one', async () => {
    const world = await working();
    await runCommand(world, 'Follow agents');
    await clientOf(world).call('notes.open', { path: 'Notes/a.md' });
    await vi.waitFor(() =>
      expect(noteTabs(world)).toEqual([{ path: 'Notes/mine.md', active: true }, { path: 'Notes/a.md', active: false }, { path: 'Notes/a.md', active: false }]),
    );
  });

  it.each([
    ['turning it off', (world: World) => runCommand(world, 'Follow agents')],
    ['the unload', async (world: World) => world.plugin.onunload()],
  ])('leaves its tab where it is at %s', async (_name, end) => {
    const world = await working();
    await runCommand(world, 'Follow agents');
    await clientOf(world).call('notes.read', { path: 'Notes/a.md' });
    await vi.waitFor(() => expect(noteTabs(world)).toHaveLength(2));
    const before = world.controls.tabs();
    await end(world);
    expect(world.controls.tabs()).toEqual(before);
  });
});

describe('the keyboard after a deleted note', () => {
  it('stays with the person when an agent undoes the note that follow mode shows', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    world.controls.addNote('Notes/mine.md', 'mine\n');
    world.controls.showInView('Notes/mine.md', null);
    world.controls.activateTab('Notes/mine.md');
    await runCommand(world, 'Follow agents');
    const client = clientOf(world);
    const shown = (): readonly (string | null)[] => world.controls.tabs().map(({ path }) => path);
    await client.call('notes.read', { path: 'Notes/a.md' });
    await vi.waitFor(() => expect(shown()).toContain('Notes/a.md'));
    const created = await client.call('notes.create', { path: 'Notes/new.md', content: 'x' });
    await vi.waitFor(() => expect(shown()).toContain('Notes/new.md'));
    if (!created.ok || !isRecord(created.value)) throw new Error('not created');
    takeNotices();
    expect(await client.call('changes.undo', { id: created.value['changeId'] })).toMatchObject({ ok: true });
    world.controls.mainWindow().runTimers();
    expect([world.controls.keyboardIn(), shown().filter((path) => path !== 'Notes/mine.md'), takeNotices()]).toEqual(['Notes/mine.md', [null], []]);
    world.controls.statusBarItems()[0]?.dispatchEvent(new Event('click'));
    expect(takeMenus()[0]?.items.find(({ title }) => title === 'Follow agents')?.checked).toBe(true);
  });

  it('is no longer guarded once the plugin is unloaded', async () => {
    const world = await loadAndReady('edit');
    await running(world);
    await clientOf(world).call('notes.create', { path: 'Notes/new.md', content: 'x' });
    world.controls.addNote('Notes/mine.md', 'mine\n');
    world.controls.showInView('Notes/mine.md', null);
    world.controls.showInView('Notes/a.md', null);
    world.controls.navigateTab('Notes/a.md', 'Notes/new.md');
    world.controls.activateTab('Notes/mine.md');
    world.controls.unfocusWindow();
    await runCommand(world, 'Undo last agent change');
    expect(world.controls.mainWindow().timers()).toContain(500);
    world.plugin.onunload();
    expect([world.controls.mainWindow().timers().includes(500), world.controls.listeners()]).toEqual([false, 0]);
  });
});
