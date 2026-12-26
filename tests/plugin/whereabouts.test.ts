import { describe, expect, it } from 'vitest';
import { colourFor } from '../../src/plugin/liveStore';
import { createWhereabouts } from '../../src/plugin/whereabouts';
import type { Whereabouts } from '../../src/plugin/whereabouts';
import { LIMITS } from '../../src/shared/protocol';
import { requestEvent, resultEvent } from './liveEvents';

type World = { readonly here: Whereabouts; readonly time: { now: number }; readonly changes: () => number };

const START = 1000;

const setUp = (clients: readonly string[] = ['claude-code', 'scribe']): World => {
  const time = { now: START };
  const here = createWhereabouts({ now: () => time.now });
  here.setClients(clients);
  let changes = 0;
  here.subscribe(() => {
    changes += 1;
  });
  return { here, time, changes: () => changes };
};

const paths = ({ here }: World): readonly (readonly [string, string, string | null])[] =>
  here.places().map(({ client, path, heading }) => [client, path, heading]);

describe('where a client is', () => {
  it('is nowhere before it has asked for anything', () => {
    const world = setUp();
    expect([world.here.places(), world.here.nextChange()]).toEqual([[], null]);
  });

  it('is the note and heading of its request, in its colour, working there', () => {
    const world = setUp();
    world.here.push(requestEvent({ heading: 'Method' }));
    expect(world.here.places()).toEqual([{ client: 'claude-code', colour: colourFor('claude-code'), path: 'Notes/a.md', heading: 'Method', working: true }]);
    expect(world.changes()).toBe(1);
  });

  it('is on one note only, the latest, and at no heading when that request has none', () => {
    const world = setUp();
    world.here.push(requestEvent({ heading: 'Method' }));
    world.here.push(requestEvent({ path: 'Notes/b.md' }));
    expect(paths(world)).toEqual([['claude-code', 'Notes/b.md', null]]);
  });

  it('stays where it was at a request without a path', () => {
    const world = setUp();
    world.here.push(requestEvent());
    world.here.push(requestEvent({ method: 'vault.info', path: null }));
    expect(paths(world)).toEqual([['claude-code', 'Notes/a.md', null]]);
  });

  it.each(['notes.list', 'notes.search'] as const)('stays where it was at %s of a folder, which is no work there', (method) => {
    const world = setUp();
    world.here.push(requestEvent({ heading: 'Method' }));
    world.time.now = START + LIMITS.liveActiveMs;
    world.here.push(requestEvent({ method, path: 'Notes' }));
    expect(paths(world)).toEqual([['claude-code', 'Notes/a.md', 'Method']]);
    expect([world.here.places()[0]?.working, world.here.nextChange(), world.changes()]).toEqual([false, null, 1]);
  });

  it.each([
    ['a result', resultEvent({ path: 'Notes/b.md' })],
    ['a refused result', resultEvent({ path: 'Notes/b.md', ok: false, code: 'FORBIDDEN_PATH' })],
    ['a request of the person', requestEvent({ origin: 'person', path: 'Notes/b.md' })],
  ])('is not moved by %s', (_name, event) => {
    const world = setUp();
    world.here.push(event);
    expect(world.here.places()).toEqual([]);
    world.here.push(requestEvent());
    world.here.push(event);
    expect(paths(world)).toEqual([['claude-code', 'Notes/a.md', null]]);
  });

  it('is kept apart from where the others are, in the order they connected', () => {
    const world = setUp();
    world.here.push(requestEvent({ client: 'scribe', path: 'Notes/b.md' }));
    world.here.push(requestEvent());
    expect(paths(world)).toEqual([['claude-code', 'Notes/a.md', null], ['scribe', 'Notes/b.md', null]]);
  });

  it('works there for 5 seconds and then rests there', () => {
    const world = setUp();
    world.here.push(requestEvent());
    world.time.now = START + LIMITS.liveActiveMs - 1;
    expect([world.here.places()[0]?.working, world.here.nextChange()]).toEqual([true, START + LIMITS.liveActiveMs]);
    world.time.now = START + LIMITS.liveActiveMs;
    expect([world.here.places()[0]?.working, world.here.nextChange()]).toEqual([false, null]);
    expect(paths(world)).toEqual([['claude-code', 'Notes/a.md', null]]);
  });

  it('gives the earliest end among those working as the next change', () => {
    const world = setUp();
    world.here.push(requestEvent());
    world.time.now = START + 1000;
    world.here.push(requestEvent({ client: 'scribe' }));
    expect(world.here.nextChange()).toBe(START + LIMITS.liveActiveMs);
    world.time.now = START + LIMITS.liveActiveMs;
    expect(world.here.nextChange()).toBe(START + 1000 + LIMITS.liveActiveMs);
  });

  it('is nowhere once it is no longer connected, also when the name comes back', () => {
    const world = setUp();
    world.here.push(requestEvent());
    world.here.setClients(['scribe']);
    expect([world.here.places(), world.changes()]).toEqual([[], 2]);
    world.here.push(requestEvent());
    world.here.setClients(['scribe', 'claude-code']);
    expect(world.here.places()).toEqual([]);
  });

  it('goes with its note when that note is renamed', () => {
    const world = setUp();
    world.here.push(requestEvent({ heading: 'Method' }));
    world.here.push(requestEvent({ client: 'scribe' }));
    world.here.renamed('Notes/a.md', 'Archive/a.md');
    expect(paths(world)).toEqual([['claude-code', 'Archive/a.md', 'Method'], ['scribe', 'Archive/a.md', null]]);
    expect(world.changes()).toBe(3);
  });

  it('is moved by the rename of each file and not by that of the folder', () => {
    const world = setUp();
    world.here.push(requestEvent());
    world.here.renamed('Notes', 'Archive');
    expect([paths(world), world.changes()]).toEqual([[['claude-code', 'Notes/a.md', null]], 1]);
  });

  it.each(['Notes/a.md', 'Notes'])('is nowhere after %s was deleted', (gone) => {
    const world = setUp();
    world.here.push(requestEvent());
    world.here.removed(gone);
    expect([world.here.places(), world.changes()]).toEqual([[], 2]);
  });

  it('is not touched by the deletion of another note whose path only begins alike', () => {
    const world = setUp();
    world.here.push(requestEvent());
    world.here.removed('Note');
    expect([world.here.places().length, world.changes()]).toEqual([1, 1]);
  });

  it('tells a listener nothing once it has left', () => {
    const world = setUp();
    let heard = 0;
    const leave = world.here.subscribe(() => {
      heard += 1;
    });
    leave();
    world.here.push(requestEvent());
    expect(heard).toBe(0);
  });
});
