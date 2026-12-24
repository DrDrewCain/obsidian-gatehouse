import { describe, expect, it, vi } from 'vitest';
import { colourFor, createLiveStore, whoIsHere } from '../../src/plugin/liveStore';
import type { LiveStore } from '../../src/plugin/liveStore';
import { LIMITS } from '../../src/shared/protocol';
import { EVENT_TIME, requestEvent, resultEvent } from './liveEvents';

type World = { readonly store: LiveStore; readonly time: { now: number } };

const makeWorld = (clients: readonly string[] = ['claude-code', 'other']): World => {
  const time = { now: 1000 };
  const store = createLiveStore({ now: () => time.now });
  store.setClients(clients);
  return { store, time };
};

const doingOf = (store: LiveStore, name: string): string | null | undefined => store.snapshot().clients.find((client) => client.name === name)?.doing;

describe('colourFor', () => {
  it('gives a name one colour of eight and spreads names over them', () => {
    const names = Array.from({ length: 200 }, (_value, index) => `client ${index}`);
    const colours = names.map(colourFor);
    expect(names.map(colourFor)).toEqual(colours);
    expect(colours.every((colour) => Number.isInteger(colour) && colour >= 0 && colour <= 7)).toBe(true);
    expect(new Set(colours).size).toBeGreaterThanOrEqual(4);
  });
});

describe('who is here', () => {
  const at = (hours: number, minutes: number): number => new Date(2026, 0, 2, hours, minutes).getTime();

  const visits = (steps: readonly (readonly [number, readonly string[]])[]): LiveStore => {
    const { store, time } = makeWorld([]);
    for (const [now, names] of steps) {
      time.now = now;
      store.setClients(names);
    }
    return store;
  };

  const shownBy = (store: LiveStore): { readonly here: readonly string[]; readonly nobody: string | null; readonly left: readonly string[] } => {
    const snapshot = store.snapshot();
    const { nobody, left } = whoIsHere(snapshot);
    return { here: snapshot.clients.map(({ name }) => name), nobody, left: left.map(({ name, text }) => `${name} ${text}`) };
  };

  it('says that no agent is connected when none ever was', () => {
    expect(shownBy(visits([]))).toEqual({ here: [], nobody: 'No agent is connected.', left: [] });
  });

  it('shows one that is connected', () => {
    expect(shownBy(visits([[at(9, 5), ['a']]]))).toEqual({ here: ['a'], nobody: null, left: [] });
  });

  it('shows one that is connected and one that left', () => {
    expect(shownBy(visits([[at(9, 0), ['a', 'b']], [at(9, 5), ['a']]]))).toEqual({ here: ['a'], nobody: null, left: ['b left at 09:05'] });
  });

  it('shows two that left, the later one first, when none is connected', () => {
    expect(shownBy(visits([[at(9, 0), ['a', 'b']], [at(9, 5), ['b']], [at(17, 30), []]]))).toEqual({
      here: [],
      nobody: 'No agent is connected right now.',
      left: ['b left at 17:30', 'a left at 09:05'],
    });
  });

  it('drops the one that left first when a sixth leaves', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f'];
    const store = visits([[at(8, 0), names], ...names.map((_name, index) => [at(9, index), names.slice(index + 1)] as const)]);
    expect(shownBy(store).left).toEqual(['f left at 09:05', 'e left at 09:04', 'd left at 09:03', 'c left at 09:02', 'b left at 09:01']);
  });

  it('keeps five when six leave at once', () => {
    expect(shownBy(visits([[at(8, 0), ['a', 'b', 'c', 'd', 'e', 'f']], [at(9, 0), []]])).left).toHaveLength(5);
  });

  it('moves one that returns back up', () => {
    expect(shownBy(visits([[at(9, 0), ['a', 'b']], [at(9, 5), []], [at(9, 6), ['a']]]))).toEqual({ here: ['a'], nobody: null, left: ['b left at 09:05'] });
  });

  it('lists a name that left twice once, with its latest time', () => {
    const store = visits([[at(9, 0), ['a', 'b']], [at(9, 5), ['b']], [at(9, 6), []], [at(9, 7), ['a']], [at(23, 59), []]]);
    expect(shownBy(store).left).toEqual(['a left at 23:59', 'b left at 09:06']);
  });

  it('gives one that left the colour it had', () => {
    expect(visits([[at(9, 0), ['a']], [at(9, 5), []]]).snapshot().left).toEqual([{ name: 'a', colour: colourFor('a'), at: at(9, 5) }]);
  });
});

describe('the live store', () => {
  it('shows what a client is doing at a request, and adds a line at the result', () => {
    const { store } = makeWorld();
    store.push(requestEvent({ method: 'notes.append' }));
    expect(doingOf(store, 'claude-code')).toBe('adding to Notes/a.md');
    expect(doingOf(store, 'other')).toBeNull();
    expect(store.snapshot().feed).toEqual([]);
    store.push(resultEvent({ method: 'notes.append', changeId: 'c1' }));
    expect(doingOf(store, 'claude-code')).toBe('added to Notes/a.md');
    expect(store.snapshot().feed).toEqual([
      { time: EVENT_TIME, own: false, client: 'claude-code', colour: colourFor('claude-code'), text: 'added to Notes/a.md', path: 'Notes/a.md', changeId: 'c1', ok: true },
    ]);
  });

  it('says that a client was turned away, and not that the one of that name here did it', () => {
    const { store } = makeWorld();
    store.push(requestEvent());
    store.push(resultEvent({ method: 'hello', path: null, ok: false, code: 'RATE_LIMITED' }));
    expect(doingOf(store, 'claude-code')).toBe('reading Notes/a.md');
    expect(store.snapshot().feed.map(({ client, text, ok }) => ({ client, text, ok }))).toEqual([
      { client: null, text: '“claude-code” was turned away: too many connections in a short time', ok: false },
    ]);
  });

  it('forgets what a client was doing once the time has passed', () => {
    const { store, time } = makeWorld();
    store.push(requestEvent());
    time.now += LIMITS.liveActiveMs - 1;
    expect(doingOf(store, 'claude-code')).toBe('reading Notes/a.md');
    time.now += 1;
    expect(doingOf(store, 'claude-code')).toBeNull();
  });

  it('keeps the newest lines first and no more than the limit', () => {
    const { store } = makeWorld();
    for (let index = 0; index <= LIMITS.liveFeedEntries; index += 1) store.push(resultEvent({ path: `${index}.md` }));
    const { feed } = store.snapshot();
    expect(feed).toHaveLength(LIMITS.liveFeedEntries);
    expect(feed[0]?.path).toBe(`${LIMITS.liveFeedEntries}.md`);
    expect(feed.at(-1)?.path).toBe('1.md');
  });

  it('adds and removes clients and keeps the lines of one that has left', () => {
    const { store } = makeWorld(['claude-code']);
    store.push(resultEvent());
    store.setClients(['claude-code', 'other']);
    expect(store.snapshot().clients).toEqual([
      { name: 'claude-code', colour: colourFor('claude-code'), doing: 'read Notes/a.md' },
      { name: 'other', colour: colourFor('other'), doing: null },
    ]);
    store.setClients(['other']);
    expect(store.snapshot().clients.map((client) => client.name)).toEqual(['other']);
    expect(store.snapshot().feed.map((line) => line.client)).toEqual(['claude-code']);
    store.setClients(['claude-code']);
    expect(doingOf(store, 'claude-code')).toBeNull();
  });

  it('tells the person from an agent by the origin and not by the name', () => {
    const { store } = makeWorld(['you']);
    store.push(resultEvent({ origin: 'person', client: 'you', method: 'changes.undo' }));
    expect(store.snapshot().feed[0]).toMatchObject({ own: true, text: 'undid a change to Notes/a.md' });
    expect(doingOf(store, 'you')).toBeNull();
    store.push(resultEvent({ origin: 'agent', client: 'you' }));
    expect(store.snapshot().feed[0]?.own).toBe(false);
  });

  it('shows a hidden character in the text and keeps the path as it was sent', () => {
    const { store } = makeWorld();
    const path = `Notes/a${String.fromCodePoint(0x202e)}b.md`;
    store.push(resultEvent({ path }));
    expect(store.snapshot().feed[0]).toMatchObject({ text: 'read Notes/a<U+202E>b.md', path });
  });

  it('calls a subscriber once for each change and not after it has left', () => {
    const { store } = makeWorld();
    const listener = vi.fn();
    const leave = store.subscribe(listener);
    store.push(requestEvent());
    store.push(resultEvent());
    store.setClients(['other']);
    expect(listener).toHaveBeenCalledTimes(3);
    store.setClients(['other']);
    expect(listener).toHaveBeenCalledTimes(3);
    leave();
    store.push(resultEvent());
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
