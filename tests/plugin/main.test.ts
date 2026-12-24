import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { App } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBridgeClient } from '../../src/launcher/bridgeClient';
import type { BridgeClient } from '../../src/launcher/bridgeClient';
import GatehousePlugin from '../../src/plugin/main';
import { DEFAULT_SETTINGS } from '../../src/plugin/settings';
import type { Level } from '../../src/shared/protocol';
import { descriptorPathFor, launcherPathFor, runtimeDirIn, socketPathFor, vaultKeyFor } from '../../src/transport/runtimeDir';
import { controlsOf, takeMenus, takeNotices } from '../fakes/obsidian';
import type { AppControls } from '../fakes/obsidian';

const MANIFEST = { id: 'gatehouse', name: 'Gatehouse', version: '0.0.0', minAppVersion: '0.0.0', author: '', description: '' };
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

describe('the plugin as it loads', () => {
  it('raises a notice and registers nothing over a vault that is not on a disk', async () => {
    const world = makeWorld('read');
    world.controls.useAdapterOtherThanDisk();
    await world.plugin.onload();
    world.controls.readyLayout();
    expect(takeNotices()).toEqual([UNSUPPORTED_NOTICE]);
    expect(world.controls.commands()).toEqual([]);
    expect(world.controls.statusBarItems()).toEqual([]);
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
    expect(shownText(world)).toBe('Gatehouse: Read · probe');
  });
});

describe('a change of the level', () => {
  it('has the three commands', async () => {
    const world = await loadAndReady('off');
    expect(world.controls.commands().map(({ id, name }) => [id, name])).toEqual([
      ['turn-off', 'Turn off'],
      ['allow-reading', 'Allow reading'],
      ['allow-edits', 'Allow edits'],
    ]);
  });

  it('starts and stops the bridge by command and saves each level', async () => {
    const world = await loadAndReady('off');
    await runCommand(world, 'Allow edits');
    expect(existsSync(world.descriptorPath)).toBe(true);
    expect(shownText(world)).toBe('Gatehouse: Edit');
    expect(world.controls.savedData().at(-1)).toEqual({ ...DEFAULT_SETTINGS, level: 'edit' });
    await runCommand(world, 'Allow reading');
    expect(shownText(world)).toBe('Gatehouse: Read');
    await runCommand(world, 'Turn off');
    expect(existsSync(world.descriptorPath)).toBe(false);
    expect(shownText(world)).toBe('Gatehouse: Off');
    expect(world.controls.savedData().at(-1)).toEqual({ ...DEFAULT_SETTINGS, level: 'off' });
  });

  it('takes effect from the menu of the status bar, which marks the level', async () => {
    const world = await loadAndReady('off');
    world.controls.statusBarItems()[0]?.dispatchEvent(new Event('click'));
    const items = takeMenus()[0]?.items ?? [];
    expect(items.map(({ title, checked }) => [title, checked])).toEqual([
      ['Off', true],
      ['Read', false],
      ['Edit', false],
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

describe('the plugin as it unloads', () => {
  it('stops the bridge', async () => {
    const world = await loadAndReady('read');
    await running(world);
    world.plugin.onunload();
    await stopped(world);
    expect(readdirSync(world.runtimeDir)).toEqual(['launcher.js']);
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
