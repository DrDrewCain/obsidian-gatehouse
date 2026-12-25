import { App } from 'obsidian';
import { describe, expect, it } from 'vitest';
import type { BrainGraph } from '../../src/brain/graph';
import type { LiveEvent } from '../../src/core/events';
import { BrainPane } from '../../src/plugin/brainPane';
import { fanOut } from '../../src/plugin/fanOut';
import type { FanOut } from '../../src/plugin/fanOut';
import { colourFor } from '../../src/plugin/liveStore';
import { createVaultSource } from '../../src/plugin/vaultSource';
import type { FakeElement, FakeWindow } from '../fakes/dom';
import { controlsOf } from '../fakes/obsidian';
import type { AppControls } from '../fakes/obsidian';
import { createBrainStandIn } from './brainStandIn';
import type { BrainStandIn, RecordedBrain } from './brainStandIn';
import { requestEvent, resultEvent } from './liveEvents';

const FAULT_NOTICE = 'Gatehouse: The brain could not be drawn.';
const LESSON = 'Lessons/Retry once.md';

const lessonText = (helped: number, statement = 'A flaky call works later.'): string =>
  `---\ngatehouse: lesson\nlevel: 1\nhelped: ${helped}\nwrong: 0\nconfirmed: true\n---\n# Retry once\n\n${statement}\n`;

type World = {
  readonly pane: BrainPane;
  readonly controls: AppControls;
  readonly content: FakeElement;
  readonly win: FakeWindow;
  readonly standIn: BrainStandIn;
  readonly events: FanOut<LiveEvent>;
  readonly clients: FanOut<readonly string[]>;
  readonly opened: string[];
  readonly notices: string[];
  readonly folder: { path: string | null };
  readonly adopted: Set<string>;
  readonly beliefs: FanOut<void>;
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

const makeWorld = (): World => {
  const app = new App();
  const controls = controlsOf(app);
  controls.addNote('Work/a.md', 'alpha');
  controls.addNote('b.md', 'beta');
  controls.addNote('picture.png', '');
  controls.addNote(LESSON, lessonText(0));
  controls.linkNotes('Work/a.md', 'b.md');
  controls.linkNotes('Work/a.md', 'picture.png');
  const standIn = createBrainStandIn();
  const events = fanOut<LiveEvent>([]);
  const clients = fanOut<readonly string[]>([]);
  const opened: string[] = [];
  const notices: string[] = [];
  const folder: { path: string | null } = { path: 'Lessons' };
  const adopted = new Set([LESSON]);
  const beliefs = fanOut<void>([]);
  const leaf = app.workspace.getLeaf('tab');
  const pane = new BrainPane(leaf, {
    createView: standIn.create,
    vault: createVaultSource(app, { current: () => ({ folder: folder.path, isAdopted: (path) => adopted.has(path) }), onChange: beliefs.add }),
    colourOf: colourFor,
    onEvent: events.add,
    clients: () => ['already-here'],
    onClients: clients.add,
    open: async (path) => {
      opened.push(path);
    },
    notify: (text) => {
      notices.push(text);
    },
  });
  leaf.view = pane;
  const shown = controls.sideViews()[0];
  if (shown === undefined) throw new Error('no view');
  const content = shown.contentEl;
  return { pane, controls, content, win: content.ownerDocument.defaultView, standIn, events, clients, opened, notices, folder, adopted, beliefs };
};

const openPane = async (prepare: (world: World) => void = () => undefined): Promise<World> => {
  const world = makeWorld();
  prepare(world);
  world.controls.readyLayout();
  await world.pane.onOpen();
  await settle();
  return world;
};

const brainOf = ({ standIn }: World): RecordedBrain => {
  const [brain, ...others] = standIn.brains;
  if (brain === undefined || others.length > 0) throw new Error('not one brain');
  return brain;
};

const passWindow = async ({ win }: World): Promise<void> => {
  win.runTimers();
  await settle();
};

const idsOf = (graph: BrainGraph | undefined): readonly string[] | undefined => graph?.nodes.map(({ id }) => id);

describe('a change of what is believed', () => {
  const kinds = ({ graph }: { readonly graph: BrainGraph }): readonly string[] => graph.nodes.map(({ kind }) => kind);

  it.each([
    { name: 'the adopted set', change: ({ adopted }: World) => adopted.clear() },
    { name: 'the folder', change: ({ folder }: World) => void (folder.path = null) },
  ])('draws the brain again when $name changes, with no change of the vault', async ({ change }) => {
    const world = await openPane();
    change(world);
    world.beliefs.send();
    await passWindow(world);
    expect(brainOf(world).graphs.map(kinds)).toEqual([['note', 'note', 'note']]);
  });

  it('is no longer listened to once the pane is closed', async () => {
    const world = await openPane();
    await world.pane.onClose();
    world.adopted.clear();
    world.beliefs.send();
    expect(world.win.timers()).toEqual([]);
  });
});

describe('the brain pane as it opens', () => {
  it('has its type and its name, and is not a place the app opens notes in', async () => {
    const { pane } = await openPane();
    expect([pane.getViewType(), pane.getDisplayText(), pane.navigation]).toEqual(['gatehouse-brain', 'Brain', false]);
  });

  it('builds the graph from the notes, the links and the lessons of the vault', async () => {
    const world = await openPane();
    const { options, graphs } = brainOf(world);
    expect(options.host).toBe(world.content);
    expect(options.graph.nodes).toEqual([
      { id: LESSON, group: 'Lessons', kind: 'lesson', level: 1, weight: 0.5 },
      { id: 'Work/a.md', group: 'Work', kind: 'note', level: 0, weight: 0 },
      { id: 'b.md', group: '', kind: 'note', level: 0, weight: 0 },
    ]);
    expect(options.graph.links).toEqual([{ source: 1, target: 2 }]);
    expect(graphs).toEqual([]);
    expect(world.win.timers()).toEqual([]);
  });

  it('gives an agent the colour it has in the panel', async () => {
    const { options } = brainOf(await openPane());
    expect(options.shownName(`Plan${String.fromCodePoint(0x200b)}`)).toBe('Plan<U+200B>');
    expect(['claude-code', 'codex', 'x'].map(options.colourOf)).toEqual(['claude-code', 'codex', 'x'].map(colourFor));
  });

  it.each([
    { name: 'the lessons are switched off', prepare: ({ folder }: World) => void (folder.path = null) },
    { name: 'the note cannot be read', prepare: ({ controls }: World) => controls.failRead(LESSON) },
    { name: 'Gatehouse did not adopt it', prepare: ({ adopted }: World) => adopted.clear() },
    { name: 'the folder is another one', prepare: ({ folder }: World) => void (folder.path = 'Less') },
  ])('draws a lesson as a note when $name', async ({ prepare }) => {
    const { options } = brainOf(await openPane(prepare));
    expect(options.graph.nodes.map(({ kind }) => kind)).toEqual(['note', 'note', 'note']);
  });

  it('builds nothing and listens to nothing until the layout is ready, then builds once', async () => {
    const world = makeWorld();
    await world.pane.onOpen();
    world.controls.addNote('c.md', '');
    world.controls.raiseResolved();
    await settle();
    expect([world.standIn.brains.length, world.controls.listeners(), world.win.timers()]).toEqual([0, 0, []]);
    world.controls.readyLayout();
    await settle();
    const { options, graphs } = brainOf(world);
    expect(idsOf(options.graph)).toContain('c.md');
    expect([graphs, world.win.timers()]).toEqual([[], []]);
    expect(world.controls.listeners()).toBeGreaterThan(0);
  });

  it('builds nothing when it closes before the layout is ready', async () => {
    const world = makeWorld();
    await world.pane.onOpen();
    await world.pane.onClose();
    world.controls.readyLayout();
    await settle();
    expect([world.standIn.brains.length, world.controls.listeners()]).toEqual([0, 0]);
  });

  it('builds nothing when it closes while the lessons are read', async () => {
    const world = makeWorld();
    world.controls.readyLayout();
    await world.pane.onOpen();
    await world.pane.onClose();
    await settle();
    expect([world.standIn.brains.length, world.controls.listeners()]).toEqual([0, 0]);
  });

  it('keeps what happens while the lessons are read', async () => {
    const world = makeWorld();
    world.controls.readyLayout();
    await world.pane.onOpen();
    world.events.send(requestEvent());
    world.controls.addNote('c.md', '');
    await settle();
    const { options, pushed, graphs } = brainOf(world);
    expect(pushed).toEqual([requestEvent()]);
    expect(idsOf(options.graph)).not.toContain('c.md');
    await passWindow(world);
    expect(graphs.map(({ graph }) => idsOf(graph)?.includes('c.md'))).toEqual([true]);
  });
});

describe('the brain pane while agents work', () => {
  it('hands each live event on, and none after it has closed', async () => {
    const world = await openPane();
    world.events.send(requestEvent());
    world.events.send(resultEvent());
    await world.pane.onClose();
    world.events.send(resultEvent());
    expect(brainOf(world).pushed).toEqual([requestEvent(), resultEvent()]);
  });

  it('hands on the clients that are there as it opens and each later list, and none after it has closed', async () => {
    const world = await openPane();
    world.clients.send(['claude-code']);
    world.clients.send([]);
    await world.pane.onClose();
    world.clients.send(['late']);
    expect(brainOf(world).clients).toEqual([['already-here'], ['claude-code'], []]);
  });
});

describe('the brain pane while the vault changes', () => {
  it('gives one graph for three changes inside the window, with the rename', async () => {
    const world = await openPane();
    world.controls.addNote('c.md', '');
    world.controls.renameNote('b.md', 'Home/b.md');
    world.controls.removeNote('Work/a.md');
    expect(world.win.timers()).toEqual([500]);
    expect(brainOf(world).graphs).toEqual([]);
    await passWindow(world);
    const { graphs } = brainOf(world);
    expect(graphs.map(({ graph, renamed }) => [idsOf(graph), renamed])).toEqual([[['Home/b.md', LESSON, 'c.md'], [{ from: 'b.md', to: 'Home/b.md' }]]]);
    expect(world.win.timers()).toEqual([]);
  });

  it('passes a rename along once', async () => {
    const world = await openPane();
    world.controls.renameNote('b.md', 'c.md');
    await passWindow(world);
    world.controls.addNote('d.md', '');
    await passWindow(world);
    expect(brainOf(world).graphs.map(({ renamed }) => renamed)).toEqual([[{ from: 'b.md', to: 'c.md' }], []]);
  });

  it('opens the next window only after the graph has been handed over', async () => {
    const world = await openPane();
    world.controls.addNote('c.md', '');
    world.win.runTimers();
    world.controls.renameNote('b.md', 'd.md');
    expect(world.win.timers()).toEqual([]);
    await settle();
    expect(brainOf(world).graphs.map(({ graph, renamed }) => [idsOf(graph)?.includes('d.md'), renamed])).toEqual([[false, []]]);
    expect(world.win.timers()).toEqual([500]);
    await passWindow(world);
    expect(brainOf(world).graphs.at(-1)?.renamed).toEqual([{ from: 'b.md', to: 'd.md' }]);
  });

  it('draws a link once the app has resolved it', async () => {
    const world = await openPane();
    world.controls.linkNotes('b.md', LESSON);
    world.controls.raiseResolved('b.md');
    await passWindow(world);
    expect(brainOf(world).graphs.map(({ graph }) => graph.links.length)).toEqual([2]);
  });

  it('gives no graph when the app resolves the same links again', async () => {
    const world = await openPane();
    world.controls.raiseResolved('Work/a.md', 'b.md');
    await passWindow(world);
    expect(brainOf(world).graphs).toEqual([]);
    world.controls.addNote('c.md', '');
    await passWindow(world);
    world.controls.raiseResolved('c.md');
    await passWindow(world);
    expect(brainOf(world).graphs).toHaveLength(1);
  });

  it('takes no notice of a change of the text outside the lessons folder', async () => {
    const world = await openPane();
    world.controls.writeNote('Work/a.md', 'other');
    expect(world.win.timers()).toEqual([]);
    await passWindow(world);
    expect(brainOf(world).graphs).toEqual([]);
  });

  it('gives one graph when the counts of a lesson change, and none when only its words do', async () => {
    const world = await openPane();
    world.controls.writeNote(LESSON, lessonText(2));
    await passWindow(world);
    expect(brainOf(world).graphs.map(({ graph }) => graph.nodes[0]?.weight)).toEqual([0.75]);
    world.controls.writeNote(LESSON, lessonText(2, 'Said otherwise.'));
    await passWindow(world);
    expect(brainOf(world).graphs).toHaveLength(1);
  });
});

describe('the work of the brain pane', () => {
  const FULL = ['getMarkdownFiles', 'getFiles'];

  const workSince = ({ controls }: World, before: number) => {
    const calls = controls.calls().slice(before);
    return { listed: calls.filter(({ method }) => FULL.includes(method)).length, read: calls.filter(({ method }) => method === 'cachedRead').map(({ path }) => path) };
  };

  const crowded = ({ controls }: World): void => {
    for (let index = 0; index < 300; index += 1) controls.addNote(`Lessons/other ${index}.md`, lessonText(0));
  };

  const save = async (world: World, path: string, text = 'saved'): Promise<void> => {
    world.controls.writeNote(path, text);
    world.controls.raiseResolved(path);
    await passWindow(world);
  };

  it('reads no note that is not adopted, as it opens and after a change', async () => {
    const world = await openPane(crowded);
    expect(workSince(world, 0).read).toEqual([LESSON]);
    const before = world.controls.calls().length;
    world.controls.addNote('c.md', '');
    await passWindow(world);
    expect(workSince(world, before)).toEqual({ listed: 1, read: [LESSON] });
  });

  it.each(['Work/a.md', 'Lessons/other 7.md'])('is none for a save of %s that changes no link', async (path) => {
    const world = await openPane(crowded);
    const before = world.controls.calls().length;
    await save(world, path);
    expect(workSince(world, before)).toEqual({ listed: 0, read: [] });
    expect(brainOf(world).graphs).toEqual([]);
  });

  it('is one graph and no listing for a save that adds a link, and for one that takes it away', async () => {
    const world = await openPane(crowded);
    const before = world.controls.calls().length;
    world.controls.linkNotes('b.md', LESSON);
    await save(world, 'b.md');
    expect(brainOf(world).graphs.map(({ graph }) => graph.links.length)).toEqual([2]);
    world.controls.unlinkNotes('b.md', LESSON);
    await save(world, 'b.md');
    expect(brainOf(world).graphs.map(({ graph }) => graph.links.length)).toEqual([2, 1]);
    expect(workSince(world, before)).toEqual({ listed: 0, read: [] });
  });

  it('is one read and no listing for a save of an adopted lesson', async () => {
    const world = await openPane(crowded);
    const before = world.controls.calls().length;
    await save(world, LESSON, lessonText(2));
    expect(brainOf(world).graphs).toHaveLength(1);
    expect(workSince(world, before)).toEqual({ listed: 0, read: [LESSON] });
  });

  it('draws the links that the app resolves only after a rename was drawn', async () => {
    const world = await openPane();
    world.controls.renameNote('b.md', 'c.md');
    await passWindow(world);
    expect(brainOf(world).graphs.at(-1)?.graph.links).toEqual([]);
    world.controls.unlinkNotes('Work/a.md', 'b.md');
    world.controls.linkNotes('Work/a.md', 'c.md');
    world.controls.raiseResolved();
    await passWindow(world);
    expect(brainOf(world).graphs.at(-1)?.graph.links).toHaveLength(1);
    const before = world.controls.calls().length;
    world.controls.raiseResolved();
    await passWindow(world);
    expect(workSince(world, before)).toEqual({ listed: 0, read: [] });
  });

  it('takes in a link that is resolved while the vault is read', async () => {
    const world = await openPane();
    world.controls.addNote('c.md', '');
    world.win.runTimers();
    world.controls.linkNotes('b.md', LESSON);
    world.controls.raiseResolved('b.md');
    await settle();
    await passWindow(world);
    expect(brainOf(world).graphs.at(-1)?.graph.links).toHaveLength(2);
  });
});

describe('a brain pane that is not on screen', () => {
  it('does nothing for a change until it is shown, and then draws once', async () => {
    const world = await openPane();
    world.win.setOnScreen(false);
    const before = world.controls.calls().length;
    world.controls.addNote('c.md', '');
    world.controls.renameNote('b.md', 'd.md');
    world.controls.raiseResolved('Work/a.md');
    world.beliefs.send();
    expect(world.win.timers()).toEqual([]);
    await passWindow(world);
    expect([brainOf(world).graphs, world.controls.calls().slice(before)]).toEqual([[], []]);
    world.win.setOnScreen(true);
    await passWindow(world);
    expect(brainOf(world).graphs.map(({ graph, renamed }) => [idsOf(graph), renamed])).toEqual([[[LESSON, 'Work/a.md', 'c.md', 'd.md'], [{ from: 'b.md', to: 'd.md' }]]]);
  });

  it('does nothing when it goes out of sight inside the window', async () => {
    const world = await openPane();
    world.controls.addNote('c.md', '');
    world.win.setOnScreen(false);
    const before = world.controls.calls().length;
    await passWindow(world);
    expect([brainOf(world).graphs, world.controls.calls().slice(before)]).toEqual([[], []]);
    world.win.setOnScreen(true);
    await passWindow(world);
    expect(brainOf(world).graphs).toHaveLength(1);
  });

  it('does nothing when it was opened out of sight', async () => {
    const world = await openPane(({ win }) => win.setOnScreen(false));
    world.controls.addNote('c.md', '');
    expect(world.win.timers()).toEqual([]);
  });

  it('does nothing when it is shown with no change, and is watched no longer once it is closed', async () => {
    const world = await openPane();
    world.win.setOnScreen(false);
    world.win.setOnScreen(true);
    expect([world.win.timers(), world.win.sights()]).toEqual([[], 1]);
    await world.pane.onClose();
    expect(world.win.sights()).toBe(0);
  });
});

describe('the brain pane as it closes', () => {
  it('disposes of the brain once and leaves nothing behind', async () => {
    const world = await openPane();
    world.controls.addNote('c.md', '');
    await world.pane.onClose();
    await world.pane.onClose();
    expect([brainOf(world).disposed, world.controls.listeners(), world.win.timers()]).toEqual([1, 0, []]);
    world.controls.addNote('d.md', '');
    await settle();
    expect([world.win.timers(), brainOf(world).graphs, world.content.children]).toEqual([[], [], []]);
  });

  it('gives no graph when it closes while one is read', async () => {
    const world = await openPane();
    world.controls.addNote('c.md', '');
    world.win.runTimers();
    await world.pane.onClose();
    await settle();
    expect(brainOf(world).graphs).toEqual([]);
  });
});

describe('a click in the brain', () => {
  it('opens the note', async () => {
    const world = await openPane();
    brainOf(world).options.onOpen('Work/a.md');
    expect(world.opened).toEqual(['Work/a.md']);
  });
});

describe('a brain that cannot be drawn', () => {
  const faults = (world: World): readonly string[] => world.content.all('gatehouse-fault').map((element) => element.textContent);

  it('says each fault once in the pane as plain text, and raises one notice', async () => {
    const world = await openPane();
    const { onFault } = brainOf(world).options;
    onFault('<b>shader</b>');
    onFault('<b>shader</b>');
    onFault('another');
    expect(faults(world)).toEqual(['The brain could not be drawn.\n<b>shader</b>\nanother']);
    expect(world.notices).toEqual([FAULT_NOTICE]);
  });

  it('says so and listens no longer when the view cannot be made', async () => {
    const world = await openPane(({ standIn }) => standIn.failWith(new Error('no WebGL')));
    expect(faults(world)).toEqual(['The brain could not be drawn.\nno WebGL']);
    expect([world.notices, world.controls.listeners()]).toEqual([[FAULT_NOTICE], 0]);
    world.controls.addNote('c.md', '');
    expect(world.win.timers()).toEqual([]);
    await world.pane.onClose();
    expect(faults(world)).toEqual([]);
  });

  it('keeps an earlier fault in sight when the view is given up, and says nothing after it has closed', async () => {
    const world = await openPane();
    const { onFault } = brainOf(world).options;
    onFault('first');
    world.standIn.failWith(null, new Error('second'));
    world.controls.addNote('c.md', '');
    await passWindow(world);
    expect([faults(world), world.notices]).toEqual([['The brain could not be drawn.\nfirst\nsecond'], [FAULT_NOTICE]]);
    await world.pane.onClose();
    onFault('late');
    expect(faults(world)).toEqual([]);
  });

  it('says so and disposes of the view when a graph cannot be taken', async () => {
    const world = await openPane();
    world.standIn.failWith(null, new Error('lost'));
    world.controls.addNote('c.md', '');
    await passWindow(world);
    expect([faults(world), world.notices]).toEqual([['The brain could not be drawn.\nlost'], [FAULT_NOTICE]]);
    expect([brainOf(world).disposed, world.controls.listeners()]).toEqual([1, 0]);
  });
});

describe('a brain whose graphics are lost', () => {
  const LOST_TEXT = 'The picture is gone for a moment. It comes back by itself. If it does not, close this tab and open it again.';
  const lines = (world: World): readonly string[] => world.content.all('gatehouse-brain-lost').map((element) => element.textContent);
  const faults = (world: World): number => world.content.all('gatehouse-fault').length;

  it('says so in the pane as plain text, once, and raises no notice', async () => {
    const world = await openPane();
    const { onContextLost } = brainOf(world).options;
    onContextLost(true);
    onContextLost(true);
    expect(lines(world)).toEqual([LOST_TEXT]);
    expect(world.content.all('gatehouse-brain-lost').map((element) => element.children.length)).toEqual([0]);
    expect(world.notices).toEqual([]);
  });

  it('takes the line away when they are back, and raises no notice', async () => {
    const world = await openPane();
    const { onContextLost } = brainOf(world).options;
    onContextLost(true);
    onContextLost(false);
    expect([lines(world), world.notices]).toEqual([[], []]);
  });

  it('leaves no line behind when the pane is closed, and adds none afterwards', async () => {
    const world = await openPane();
    const { onContextLost } = brainOf(world).options;
    onContextLost(true);
    expect(lines(world)).toEqual([LOST_TEXT]);
    await world.pane.onClose();
    expect(lines(world)).toEqual([]);
    onContextLost(true);
    expect(lines(world)).toEqual([]);
  });

  it.each([
    { name: 'the fault comes first', raise: ({ options }: RecordedBrain) => (options.onFault('shader'), options.onContextLost(true)) },
    { name: 'the loss comes first', raise: ({ options }: RecordedBrain) => (options.onContextLost(true), options.onFault('shader')) },
  ])('shows both a fault and a loss when $name', async ({ raise }) => {
    const world = await openPane();
    raise(brainOf(world));
    expect([faults(world), lines(world)]).toEqual([1, [LOST_TEXT]]);
  });

  it('takes the line away with the view when a graph cannot be taken', async () => {
    const world = await openPane();
    brainOf(world).options.onContextLost(true);
    expect(lines(world)).toEqual([LOST_TEXT]);
    world.standIn.failWith(null, new Error('broken'));
    world.controls.addNote('c.md', '');
    await passWindow(world);
    expect([faults(world), lines(world)]).toEqual([1, []]);
  });
});
