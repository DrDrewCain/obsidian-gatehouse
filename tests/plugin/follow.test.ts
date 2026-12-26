import { describe, expect, it, vi } from 'vitest';
import { createFollowMode } from '../../src/plugin/follow';
import type { FollowMode } from '../../src/plugin/follow';
import { requestEvent, resultEvent } from './liveEvents';

const ON = 'Gatehouse: Following agents. Their notes show in the tab beside yours.';
const OFF = 'Gatehouse: No longer following agents.';

type World = {
  readonly follow: FollowMode;
  readonly shown: (readonly [string, string | null])[];
  readonly notices: string[];
  readonly tab: { open: boolean; made: number; fails: boolean };
  readonly finish: () => Promise<void>;
};

const setUp = (): World => {
  const shown: (readonly [string, string | null])[] = [];
  const notices: string[] = [];
  const tab = { open: false, made: 0, fails: false };
  const waiting: (() => void)[] = [];
  const follow = createFollowMode({
    tab: {
      exists: () => tab.open,
      make: () => {
        tab.open = true;
        tab.made += 1;
      },
      show: (path, heading) => {
        shown.push([path, heading]);
        const fails = tab.fails;
        return new Promise((resolve, reject) => {
          waiting.push(() => (fails ? reject(new Error('no note')) : resolve()));
        });
      },
    },
    notify: (text) => notices.push(text),
  });
  const finish = async (): Promise<void> => {
    waiting.shift()?.();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { follow, shown, notices, tab, finish };
};

const following = (): World => {
  const world = setUp();
  world.follow.toggle();
  world.notices.splice(0);
  return world;
};

describe('the follow switch', () => {
  it('is off at the start and shows nothing', () => {
    const world = setUp();
    world.follow.push(requestEvent());
    expect([world.follow.isOn(), world.shown, world.tab.made, world.notices]).toEqual([false, [], 0, []]);
  });

  it('makes the tab and says so when it is turned on', () => {
    const world = setUp();
    world.follow.toggle();
    expect([world.follow.isOn(), world.tab.made, world.notices, world.shown]).toEqual([true, 1, [ON], []]);
  });

  it('says so when it is turned off, and leaves the tab', () => {
    const world = following();
    world.follow.toggle();
    expect([world.follow.isOn(), world.tab.open, world.notices]).toEqual([false, true, [OFF]]);
    world.follow.push(requestEvent());
    expect(world.shown).toEqual([]);
  });

  it('turns off with the notice, once, when the tab was closed', () => {
    const world = following();
    world.follow.check();
    expect(world.follow.isOn()).toBe(true);
    world.tab.open = false;
    world.follow.check();
    world.follow.check();
    expect([world.follow.isOn(), world.notices]).toEqual([false, [OFF]]);
  });

  it('turns off at the next event when the tab was closed, and makes no other', () => {
    const world = following();
    world.tab.open = false;
    world.follow.push(requestEvent());
    expect([world.follow.isOn(), world.shown, world.tab.made, world.notices]).toEqual([false, [], 1, [OFF]]);
  });

  it('says nothing about a closed tab while it is off', () => {
    const world = setUp();
    world.follow.check();
    expect(world.notices).toEqual([]);
  });

  it('is silent when it is stopped, and shows nothing that waited', async () => {
    const world = following();
    world.follow.push(requestEvent());
    world.follow.push(requestEvent({ path: 'Notes/b.md' }));
    world.follow.stop();
    await world.finish();
    expect([world.follow.isOn(), world.notices, world.shown]).toEqual([false, [], [['Notes/a.md', null]]]);
  });
});

describe('what follow mode shows', () => {
  it('is the note of a request, at its heading', () => {
    const world = following();
    world.follow.push(requestEvent({ heading: 'Method' }));
    expect(world.shown).toEqual([['Notes/a.md', 'Method']]);
  });

  it('is the note an agent opens itself, at its heading, like any other', () => {
    const world = following();
    world.follow.push(requestEvent({ method: 'notes.open', heading: 'Method' }));
    expect(world.shown).toEqual([['Notes/a.md', 'Method']]);
  });

  it('is the note of a result that made a change', () => {
    const world = following();
    world.follow.push(resultEvent({ method: 'notes.create', path: 'Notes/new.md', changeId: 'abcdefabcdef' }));
    expect(world.shown).toEqual([['Notes/new.md', null]]);
  });

  it.each([
    ['a listing of a folder', requestEvent({ method: 'notes.list', path: 'Notes' })],
    ['a search of a folder', requestEvent({ method: 'notes.search', path: 'Notes' })],
    ['a request without a path', requestEvent({ method: 'vault.info', path: null })],
    ['a request of the person', requestEvent({ origin: 'person' })],
    ['a result without a change', resultEvent()],
    ['a refused result', resultEvent({ ok: false, code: 'CONFLICT', changeId: 'abcdefabcdef' })],
    ['a change of the person', resultEvent({ origin: 'person', method: 'changes.undo', changeId: 'abcdefabcdef' })],
    ['a result without a path', resultEvent({ path: null, changeId: 'abcdefabcdef' })],
  ])('is nothing for %s', (_name, event) => {
    const world = following();
    world.follow.push(event);
    expect(world.shown).toEqual([]);
  });

  it('is one note at a time, and only the latest of those that waited', async () => {
    const world = following();
    for (const name of ['a', 'b', 'c', 'd']) world.follow.push(requestEvent({ path: `Notes/${name}.md` }));
    expect(world.shown).toEqual([['Notes/a.md', null]]);
    await world.finish();
    expect(world.shown).toEqual([['Notes/a.md', null], ['Notes/d.md', null]]);
    await world.finish();
    world.follow.push(requestEvent({ path: 'Notes/e.md' }));
    expect(world.shown.map(([path]) => path)).toEqual(['Notes/a.md', 'Notes/d.md', 'Notes/e.md']);
  });

  it('lets a note an agent opens wait like any other', async () => {
    const world = following();
    world.follow.push(requestEvent());
    world.follow.push(requestEvent({ path: 'Notes/b.md' }));
    world.follow.push(requestEvent({ method: 'notes.open', path: 'Notes/c.md' }));
    await world.finish();
    expect(world.shown).toEqual([['Notes/a.md', null], ['Notes/c.md', null]]);
  });

  it('keeps the waiting note when a folder is listed after it', async () => {
    const world = following();
    world.follow.push(requestEvent());
    world.follow.push(requestEvent({ path: 'Notes/b.md' }));
    world.follow.push(requestEvent({ method: 'notes.list', path: 'Notes' }));
    await world.finish();
    expect(world.shown).toEqual([['Notes/a.md', null], ['Notes/b.md', null]]);
  });

  it('goes on after a note that could not be shown', async () => {
    const world = following();
    world.tab.fails = true;
    world.follow.push(requestEvent({ path: 'Notes/none.md' }));
    world.tab.fails = false;
    world.follow.push(requestEvent({ path: 'Notes/b.md' }));
    await world.finish();
    await vi.waitFor(() => expect(world.shown.map(([path]) => path)).toEqual(['Notes/none.md', 'Notes/b.md']));
  });

  it('goes on when it is turned off and on again while a note is being shown', async () => {
    const world = following();
    world.follow.push(requestEvent());
    world.follow.toggle();
    world.follow.toggle();
    world.follow.push(requestEvent({ path: 'Notes/b.md' }));
    expect(world.shown).toHaveLength(1);
    await world.finish();
    expect(world.shown.map(([path]) => path)).toEqual(['Notes/a.md', 'Notes/b.md']);
  });
});
