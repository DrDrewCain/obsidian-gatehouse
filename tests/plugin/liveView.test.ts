import { App } from 'obsidian';
import { describe, expect, it } from 'vitest';
import { createLiveStore } from '../../src/plugin/liveStore';
import type { LiveStore } from '../../src/plugin/liveStore';
import { GatehouseLiveView } from '../../src/plugin/liveView';
import { LIMITS } from '../../src/shared/protocol';
import type { FakeElement, FakeWindow } from '../fakes/dom';
import { controlsOf } from '../fakes/obsidian';
import { requestEvent, resultEvent } from './liveEvents';

type World = {
  readonly store: LiveStore;
  readonly view: GatehouseLiveView;
  readonly content: FakeElement;
  readonly win: FakeWindow;
  readonly time: { now: number };
  readonly undoable: { ids: readonly string[] };
  readonly undone: string[];
  readonly opened: string[];
  readonly finishUndo: () => void;
};

const openView = async (): Promise<World> => {
  const time = { now: 1000 };
  const store = createLiveStore({ now: () => time.now });
  const undoable: { ids: readonly string[] } = { ids: [] };
  const undone: string[] = [];
  const opened: string[] = [];
  let finishUndo: () => void = () => undefined;
  const app = new App();
  const leaf = app.workspace.getRightLeaf(false);
  if (leaf === null) throw new Error('no leaf');
  const view = new GatehouseLiveView(leaf, {
    store,
    undoableIds: () => undoable.ids,
    undo: (id) => {
      undone.push(id);
      return new Promise((resolve) => {
        finishUndo = resolve;
      });
    },
    open: async (path) => {
      opened.push(path);
    },
  });
  leaf.view = view;
  const shown = controlsOf(app).sideViews()[0];
  if (shown === undefined) throw new Error('no view');
  await view.onOpen();
  const content = shown.contentEl;
  return { store, view, content, win: content.ownerDocument.defaultView, time, undoable, undone, opened, finishUndo: () => finishUndo() };
};

const textsOf = (world: World, className: string): readonly string[] => world.content.all(className).map((element) => element.textContent);

const only = (world: World, className: string): FakeElement => {
  const [element, ...others] = world.content.all(className);
  if (element === undefined || others.length > 0) throw new Error(`not one element ${className}`);
  return element;
};

describe('the live view', () => {
  it('has its type and its name', async () => {
    const { view } = await openView();
    expect([view.getViewType(), view.getDisplayText()]).toEqual(['gatehouse-live', 'Gatehouse']);
  });

  it('draws each client with its dot and what it is doing', async () => {
    const world = await openView();
    world.store.setClients(['claude-code', 'other']);
    world.store.push(requestEvent());
    world.win.runFrames();
    expect(textsOf(world, 'gatehouse-client')).toEqual(['claude-codereading Notes/a.md', 'other']);
    const { clients } = world.store.snapshot();
    expect(world.content.all('gatehouse-client').map((client) => client.all('gatehouse-dot')[0]?.className)).toEqual(
      clients.map(({ colour }) => `gatehouse-dot gatehouse-colour-${colour}`),
    );
  });

  it('draws those who left under those who are here, each with its dot and the time', async () => {
    const world = await openView();
    world.time.now = new Date(2026, 0, 2, 9, 5).getTime();
    world.store.setClients(['claude-code', 'other']);
    world.store.setClients(['other']);
    world.win.runFrames();
    expect(textsOf(world, 'gatehouse-empty')).toEqual([]);
    expect(textsOf(world, 'gatehouse-client')).toEqual(['other']);
    expect(textsOf(world, 'gatehouse-gone')).toEqual(['claude-codeleft at 09:05']);
    expect(only(world, 'gatehouse-gone').all('gatehouse-dot')).toHaveLength(1);
    world.store.setClients([]);
    world.win.runFrames();
    expect(only(world, 'gatehouse-clients').children.map(({ textContent }) => textContent)).toEqual([
      'No agent is connected right now.',
      'otherleft at 09:05',
      'claude-codeleft at 09:05',
    ]);
  });

  it('draws the feed newest first, with the person as You and without a dot', async () => {
    const world = await openView();
    world.store.push(resultEvent());
    world.win.runFrames();
    world.store.push(resultEvent({ origin: 'person', client: 'you', method: 'changes.undo' }));
    world.store.push(resultEvent({ ok: false, code: 'FORBIDDEN_PATH', path: null }));
    world.win.runFrames();
    expect(textsOf(world, 'gatehouse-name')).toEqual(['claude-code', 'You', 'claude-code']);
    expect(textsOf(world, 'gatehouse-text')).toEqual(['tried to read a note: refused, agents may not do that at that path', 'undid a change to Notes/a.md', 'read Notes/a.md']);
    expect(world.content.all('gatehouse-line').map((line) => line.all('gatehouse-dot').length)).toEqual([1, 0, 1]);
  });

  it('draws once for the changes of one frame and keeps the lines it has drawn', async () => {
    const world = await openView();
    world.store.push(resultEvent({ path: '1.md' }));
    world.win.runFrames();
    const [line] = world.content.all('gatehouse-line');
    world.store.push(resultEvent({ path: '2.md' }));
    world.store.push(resultEvent({ path: '3.md' }));
    expect(world.win.frames()).toBe(1);
    expect(world.content.all('gatehouse-line')).toHaveLength(1);
    world.win.runFrames();
    expect(textsOf(world, 'gatehouse-text')).toEqual(['read 3.md', 'read 2.md', 'read 1.md']);
    expect(world.content.all('gatehouse-line').at(-1)).toBe(line);
  });

  it('drops the lines that the feed has dropped', async () => {
    const world = await openView();
    for (let index = 0; index < LIMITS.liveFeedEntries; index += 1) world.store.push(resultEvent({ path: `${index}.md` }));
    world.win.runFrames();
    world.store.push(resultEvent({ path: 'last.md' }));
    world.win.runFrames();
    const texts = textsOf(world, 'gatehouse-text');
    expect([texts.length, texts[0], texts.at(-1)]).toEqual([LIMITS.liveFeedEntries, 'read last.md', 'read 1.md']);
  });

  it('draws again each second only while a client is doing something', async () => {
    const world = await openView();
    world.store.setClients(['claude-code']);
    world.win.runFrames();
    expect(world.win.timers()).toEqual([]);
    world.store.push(requestEvent());
    world.win.runFrames();
    expect(world.win.timers()).toEqual([1000]);
    world.time.now += LIMITS.liveActiveMs;
    world.win.runTimers();
    world.win.runFrames();
    expect(textsOf(world, 'gatehouse-client')).toEqual(['claude-code']);
    expect(world.win.timers()).toEqual([]);
  });

  it('has an undo button only on a change that can still be undone', async () => {
    const world = await openView();
    world.undoable.ids = ['c1'];
    world.store.push(resultEvent({ method: 'notes.append', changeId: 'c1' }));
    world.store.push(resultEvent({ method: 'notes.append', changeId: 'c2' }));
    world.store.push(resultEvent());
    world.win.runFrames();
    expect(world.content.all('gatehouse-line').map((line) => line.all('gatehouse-undo').length)).toEqual([0, 0, 1]);
    const button = only(world, 'gatehouse-undo');
    button.click();
    button.click();
    expect(world.undone).toEqual(['c1']);
    world.finishUndo();
    await new Promise((resolve) => setImmediate(resolve));
    expect(button.disabled).toBe(false);
    world.undoable.ids = [];
    world.store.push(resultEvent({ origin: 'person', client: 'you', method: 'changes.undo' }));
    world.win.runFrames();
    expect(world.content.all('gatehouse-undo')).toEqual([]);
  });

  it('opens the note of a line by the path as it was sent and draws the visible one', async () => {
    const world = await openView();
    const path = `Notes/a${String.fromCodePoint(0x202e)}b.md`;
    world.store.push(resultEvent({ path }));
    world.win.runFrames();
    const link = only(world, 'gatehouse-path');
    expect(link.textContent).toBe('Notes/a<U+202E>b.md');
    link.click();
    expect(world.opened).toEqual([path]);
  });

  it.each([
    { name: 'a line', refusal: {} },
    { name: 'a refused line', refusal: { ok: false, code: 'NOT_FOUND' } },
  ] as const)('shows 200 characters of a long path in $name, and its link holds the whole path', async ({ refusal }) => {
    const world = await openView();
    const path = `${'a'.repeat(300)}.md`;
    world.store.push(resultEvent({ path, ...refusal }));
    world.win.runFrames();
    const link = only(world, 'gatehouse-path');
    expect(link.textContent).toBe(`${'a'.repeat(200)}\u2026 and 103 more`);
    link.click();
    expect(world.opened).toEqual([path]);
  });

  it('has nothing to open on a line that names no note', async () => {
    const world = await openView();
    world.store.push(resultEvent({ method: 'notes.list', path: 'notes' }));
    world.store.push(resultEvent({ ok: false, code: 'NOT_FOUND', path: null }));
    world.win.runFrames();
    expect(world.content.all('gatehouse-path')).toEqual([]);
    expect(world.content.all('gatehouse-place')).toEqual([]);
  });

  it('draws the line of a client that was turned away as one sentence with its name', async () => {
    const world = await openView();
    world.store.push(resultEvent({ client: 'other', method: 'hello', path: null, ok: false, code: 'RATE_LIMITED' }));
    world.win.runFrames();
    expect(textsOf(world, 'gatehouse-refused')).toEqual(['“other” was turned away: too many connections in a short time']);
  });

  it('draws the note of a refused line under its words, as a link', async () => {
    const world = await openView();
    const path = `Lessons/a${String.fromCodePoint(0x202e)}b.md`;
    world.store.push(resultEvent({ ok: false, code: 'CONFLICT', method: 'lessons.mark', path }));
    world.win.runFrames();
    expect(textsOf(world, 'gatehouse-words')).toEqual(['tried to mark a lesson: refused, it was already marked or does not fit the note as it stands']);
    const link = only(world, 'gatehouse-place').all('gatehouse-path')[0];
    expect(link?.textContent).toBe('Lessons/a<U+202E>b.md');
    link?.click();
    expect(world.opened).toEqual([path]);
  });

  it('draws the path of a refused line as plain text when it is not that of a note', async () => {
    const world = await openView();
    world.store.push(resultEvent({ ok: false, code: 'FORBIDDEN_PATH', method: 'notes.list', path: '.obsidian' }));
    world.win.runFrames();
    expect(textsOf(world, 'gatehouse-place')).toEqual(['.obsidian']);
    expect(world.content.all('gatehouse-path')).toEqual([]);
  });

  it('draws nothing after it has closed', async () => {
    const world = await openView();
    world.store.setClients(['claude-code']);
    world.store.push(requestEvent());
    world.win.runFrames();
    world.store.push(resultEvent());
    await world.view.onClose();
    expect([world.win.frames(), world.win.timers()]).toEqual([0, []]);
    world.store.push(resultEvent());
    expect(world.win.frames()).toBe(0);
  });
});
