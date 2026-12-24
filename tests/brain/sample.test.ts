import { describe, expect, it } from 'vitest';
import { createActivity } from '../../src/brain/activity';
import { changeStage, openStage } from '../../src/brain/change';
import { buildGraph, indexOfPath } from '../../src/brain/graph';
import { LOOP_MS, NEW_LESSON, readSize, sampleVault, sessionFor, withNewLesson } from '../../src/brain/sample';
import type { Act } from '../../src/brain/sample';

const vault = sampleVault();
const graph = buildGraph(vault);
const fullGraph = buildGraph(withNewLesson(vault, 0.1));
const notes = graph.nodes.filter((node) => node.kind === 'note');
const lessons = fullGraph.nodes.filter((node) => node.kind === 'lesson');
const loops = [0, 1, 2, 3].map((loop) => sessionFor(vault, loop));

const eventsOf = (loop: number) => (loops[loop] ?? []).flatMap(({ act }) => (act.kind === 'event' ? [act.event] : []));

describe('the sample vault', () => {
  it('holds about 400 notes in six folders and about 25 lessons at three levels', () => {
    expect(notes.length).toBeGreaterThan(380);
    expect(notes.length).toBeLessThan(420);
    expect(new Set(notes.map((node) => node.group)).size).toBe(6);
    expect(lessons).toHaveLength(25);
    expect(new Set(lessons.map((node) => node.level))).toEqual(new Set([0, 1, 2]));
  });

  it('is linked as people link: a few hubs, many notes with one or two links, some with none', () => {
    const degrees = graph.nodes.flatMap((node, index) => (node.kind === 'note' ? [graph.degree[index] ?? 0] : []));
    const share = (keep: (degree: number) => boolean): number => degrees.filter(keep).length / degrees.length;
    expect(degrees.filter((degree) => degree >= 15).length).toBeGreaterThanOrEqual(4);
    expect(share((degree) => degree >= 15)).toBeLessThan(0.05);
    expect(share((degree) => degree === 1 || degree === 2)).toBeGreaterThan(0.4);
    expect(share((degree) => degree === 0)).toBeGreaterThan(0.05);
    expect(share((degree) => degree === 0)).toBeLessThan(0.25);
  });

  it('joins every lesson to a source on the level below it', () => {
    for (const [index, lesson] of fullGraph.nodes.entries()) {
      if (lesson.kind !== 'lesson') continue;
      const sources = fullGraph.links.flatMap(({ source, target }) => (source === index ? [fullGraph.nodes[target]] : []));
      const fits = sources.filter((node) => (lesson.level === 0 ? node?.kind === 'note' : node?.kind === 'lesson' && node.level === lesson.level - 1));
      expect(fits.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('is the same vault each time', () => {
    expect(sampleVault()).toEqual(sampleVault());
  });
});

describe('the scripted session', () => {
  it('runs in order and ends inside the loop', () => {
    for (const beats of loops) {
      const times = beats.map(({ at }) => at);
      expect([...times].sort((left, right) => left - right)).toEqual(times);
      expect(times.at(-1)).toBeLessThan(LOOP_MS);
    }
  });

  it('names only notes that are in the vault', () => {
    for (const event of loops.flatMap((_, loop) => eventsOf(loop))) {
      if (event.path !== null) expect(indexOfPath(fullGraph, event.path)).not.toBeNull();
    }
  });

  it('shows two agents and the person: reads, a search, changes, one refusal, an undo and a lesson', () => {
    const results = eventsOf(0).flatMap((event) => (event.kind === 'result' ? [event] : []));
    const count = (method: string): number => results.filter((event) => event.method === method && event.ok).length;
    expect(new Set(results.filter(({ origin }) => origin === 'agent').map(({ client }) => client))).toEqual(new Set(['claude-code', 'codex']));
    expect(count('notes.read')).toBeGreaterThan(8);
    expect(count('notes.search')).toBe(1);
    expect(count('notes.replace') + count('notes.append')).toBeGreaterThanOrEqual(3);
    expect(results.filter(({ ok }) => !ok)).toHaveLength(1);
    expect(results.filter(({ origin }) => origin === 'person').map(({ method }) => method)).toEqual(['changes.undo']);
    const weights = (loops[0] ?? []).flatMap(({ act }) => (act.kind === 'graph' ? [act.vault.nodes.find(({ id }) => id === NEW_LESSON)] : []));
    expect(weights).toMatchObject([{ weight: 0.1 }, { weight: 0.9 }, undefined]);
    expect(indexOfPath(graph, NEW_LESSON)).toBeNull();
  });

  it('does not repeat itself from one loop to the next', () => {
    const paths = loops.map((_, loop) => eventsOf(loop).map(({ path }) => path).join());
    expect(new Set(paths).size).toBe(loops.length);
  });

  it('plays through the activity in range and comes to rest before the loop starts again', () => {
    const time = { now: 0 };
    const activity = createActivity({ graph, colourOf: (name) => (name === 'codex' ? 1 : 0), clock: () => time.now });
    let stage = openStage(graph);
    const apply = (act: Act): void => {
      if (act.kind === 'graph') {
        const change = changeStage(stage, buildGraph(act.vault));
        activity.rebase(change);
        stage = change;
      }
      if (act.kind === 'event') activity.push(act.event);
      if (act.kind === 'clients') activity.setClients(act.names);
    };
    for (const [loop, beats] of loops.entries()) {
      const waiting = [...beats];
      let busiest = 0;
      for (let passed = 0; passed < LOOP_MS; passed += 33) {
        time.now = loop * LOOP_MS + passed;
        while ((waiting[0]?.at ?? Number.POSITIVE_INFINITY) <= passed) {
          const beat = waiting.shift();
          if (beat !== undefined) apply(beat.act);
        }
        const { energy } = activity.frame(time.now);
        expect(energy.every((value) => value >= 0 && value <= 1)).toBe(true);
        busiest = Math.max(busiest, ...energy);
      }
      expect(busiest).toBeGreaterThan(0.8);
      expect(waiting).toEqual([]);
      expect(activity.frame(time.now).resting).toBe(true);
    }
  });

  it('takes the spark to the lesson it writes', () => {
    const time = { now: 0 };
    const activity = createActivity({ graph, colourOf: (name) => (name === 'codex' ? 1 : 0), clock: () => time.now });
    let stage = openStage(graph);
    let visited = false;
    for (const { at, act } of loops[0] ?? []) {
      time.now = at;
      if (act.kind === 'event') activity.push(act.event);
      if (act.kind !== 'graph') continue;
      const change = changeStage(stage, buildGraph(act.vault));
      activity.rebase(change);
      stage = change;
      const lesson = indexOfPath(stage.graph, NEW_LESSON);
      visited ||= lesson !== null && activity.frame(at + 30).agents.items.some(({ to }) => to === lesson);
    }
    expect(visited).toBe(true);
  });
});

describe('a larger sample vault', () => {
  it.each([[5000, 20_000], [100, 100], [10_000, 50_000], [400, 1000]])('has %s notes and %s links', (noteCount, linkCount) => {
    const large = buildGraph(sampleVault({ notes: noteCount, links: linkCount }));
    expect(large.nodes.filter(({ kind }) => kind === 'note')).toHaveLength(noteCount);
    expect(large.links).toHaveLength(linkCount);
    expect(new Set(large.nodes.map(({ group }) => group)).size).toBe(7);
  });

  it('is linked in the same kind: hubs, near neighbours, mostly inside a folder', () => {
    const large = buildGraph(sampleVault({ notes: 5000, links: 20_000 }));
    const inside = large.links.filter(({ source, target }) => large.nodes[source]?.group === large.nodes[target]?.group).length;
    expect(inside / large.links.length).toBeGreaterThan(0.7);
    const middle = [...large.degree].sort((left, right) => left - right)[2500] ?? 0;
    expect(Math.max(...large.degree)).toBeGreaterThan(middle * 15);
  });

  it('plays the same session', () => {
    const large = sampleVault({ notes: 5000, links: 20_000 });
    const largeGraph = buildGraph(withNewLesson(large, 0.1));
    for (const { act } of sessionFor(large, 0)) {
      if (act.kind === 'event' && act.event.path !== null) expect(indexOfPath(largeGraph, act.event.path)).not.toBeNull();
    }
  });

  it.each([
    ['', {}],
    ['?notes=5000&links=20000', { notes: 5000, links: 20_000 }],
    ['?notes=5000', { notes: 5000 }],
    ['?links=900', { links: 900 }],
    ['?notes=1000000&links=1000000', { notes: 10_000, links: 50_000 }],
    ['?notes=100&links=50000', { notes: 100, links: 2000 }],
    ['?notes=1&links=1', { notes: 100, links: 100 }],
    ['?notes=12.5&links=-4', {}],
    ['?notes=many&links=1e9', {}],
    ['?notes=&links=0x10', {}],
  ])('reads the size from the address %s', (address, size) => {
    expect(readSize(address)).toEqual(size);
  });
});
