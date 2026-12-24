import { describe, expect, it } from 'vitest';
import { changeStage, openStage, pruneStage } from '../../src/brain/change';
import type { StageChange } from '../../src/brain/change';
import { buildGraph, indexOfPath } from '../../src/brain/graph';
import type { BrainGraph, LinkInput, NodeInput } from '../../src/brain/graph';
import { createLayout } from '../../src/brain/layout';
import type { Layout } from '../../src/brain/layout';
import { randomVault } from './vaults';

type Point = readonly [number, number, number];

const base = randomVault({ notes: 240, links: 320, groups: 5, seed: 7 });
const lesson = (name: string, level: number, weight = 0.4): NodeInput => ({ kind: 'lesson', id: `Lessons/${name}.md`, level, weight });
const lessons = [lesson('one', 0), lesson('two', 0), lesson('three', 1)];
const lessonLinks: readonly LinkInput[] = [
  { from: 'Lessons/one.md', to: 'Folder 0/Note 0.md' },
  { from: 'Lessons/two.md', to: 'Folder 3/Note 3.md' },
  { from: 'Lessons/three.md', to: 'Lessons/one.md' },
  { from: 'Lessons/three.md', to: 'Lessons/two.md' },
];

type Extra = { readonly nodes?: readonly NodeInput[]; readonly links?: readonly LinkInput[]; readonly without?: string };

const vault = ({ nodes = [], links = [], without = '' }: Extra = {}): BrainGraph =>
  buildGraph({ nodes: [...base.nodes, ...lessons, ...nodes].filter(({ id }) => id !== without), links: [...base.links, ...lessonLinks, ...links] });

const note = (id: string): NodeInput => ({ kind: 'note', id });
const finish = (layout: Layout): void => {
  while (!layout.settled()) layout.step();
};
const settled = (graph: BrainGraph): Layout => {
  const layout = createLayout(graph);
  finish(layout);
  return layout;
};
const at = (layout: Layout, index: number): Point => [
  layout.positions[index * 3] ?? Number.NaN,
  layout.positions[index * 3 + 1] ?? Number.NaN,
  layout.positions[index * 3 + 2] ?? Number.NaN,
];
const placeOf = (layout: Layout, graph: BrainGraph, id: string): Point => at(layout, indexOfPath(graph, id) ?? -1);
const distance = (left: Point, right: Point): number => Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
const stayed = (before: readonly number[], layout: Layout, change: StageChange, except: readonly number[] = []): boolean =>
  [...change.carry.entries()].every(([index, from]) => from < 0 || except.includes(index) || distance([before[from * 3] ?? 0, before[from * 3 + 1] ?? 0, before[from * 3 + 2] ?? 0], at(layout, index)) === 0);

const graph = vault();
const NEW = 'Folder 2/New.md';
const LINKED = ['Folder 2/Note 2.md', 'Folder 2/Note 7.md'] as const;

describe('a layout whose graph changes', () => {
  it('keeps every node that stays exactly where it was, then and while the new one settles', () => {
    const layout = settled(graph);
    const before = [...layout.positions];
    const change = changeStage(openStage(graph), vault({ nodes: [note('Folder 0/A first.md'), note(NEW)], links: LINKED.map((to) => ({ from: NEW, to })), without: 'Folder 1/Note 1.md' }));
    layout.rebase(change);
    expect(layout.settled()).toBe(false);
    expect(stayed(before, layout, change)).toBe(true);
    while (!layout.settled()) {
      layout.step();
      expect(stayed(before, layout, change)).toBe(true);
    }
  });

  it('keeps the place of a renamed node, even into another folder', () => {
    const layout = settled(graph);
    const from = 'Folder 1/Note 1.md';
    const to = 'Folder 4/Moved.md';
    const place = placeOf(layout, graph, from);
    const rename = (id: string): string => (id === from ? to : id);
    const next = buildGraph({
      nodes: [...base.nodes, ...lessons].map((node) => ({ ...node, id: rename(node.id) })),
      links: [...base.links, ...lessonLinks].map((link) => ({ from: rename(link.from), to: rename(link.to) })),
    });
    layout.rebase(changeStage(openStage(graph), next, [{ from, to }]));
    expect(placeOf(layout, next, to)).toEqual(place);
    finish(layout);
    expect(placeOf(layout, next, to)).toEqual(place);
  });

  it('starts new nodes at the middle of the ones they link to, and no two on one point', () => {
    const layout = settled(graph);
    const twins = [NEW, 'Folder 2/Newer.md'];
    const next = vault({ nodes: twins.map(note), links: twins.flatMap((from) => LINKED.map((to) => ({ from, to }))) });
    layout.rebase(changeStage(openStage(graph), next));
    const [left, right] = LINKED.map((id) => placeOf(layout, next, id));
    const middle: Point = [((left?.[0] ?? 0) + (right?.[0] ?? 0)) / 2, ((left?.[1] ?? 0) + (right?.[1] ?? 0)) / 2, ((left?.[2] ?? 0) + (right?.[2] ?? 0)) / 2];
    const [one, two] = twins.map((id) => placeOf(layout, next, id));
    expect(distance(one ?? middle, middle)).toBeLessThan(8);
    expect(distance(two ?? middle, middle)).toBeLessThan(8);
    expect(distance(one ?? middle, two ?? middle)).toBeGreaterThan(0.1);
  });

  it('starts a new node that links only to another new one beside it', () => {
    const layout = settled(graph);
    const next = vault({ nodes: [note(NEW), note('Folder 2/Tail.md')], links: [{ from: NEW, to: LINKED[0] }, { from: 'Folder 2/Tail.md', to: NEW }] });
    layout.rebase(changeStage(openStage(graph), next));
    expect(distance(placeOf(layout, next, NEW), placeOf(layout, next, 'Folder 2/Tail.md'))).toBeLessThan(12);
  });

  it('starts a new node with no links at its own hashed start', () => {
    const layout = settled(graph);
    const next = vault({ nodes: [note(NEW)] });
    layout.rebase(changeStage(openStage(graph), next));
    const alone = buildGraph({ nodes: [note(NEW)], links: [] });
    expect(placeOf(layout, next, NEW)).toEqual(at(createLayout(alone), 0));
  });

  it('settles a new node a little at a time, clear of its neighbours, and then rests', () => {
    const layout = settled(graph);
    const next = vault({ nodes: [note(NEW)], links: LINKED.map((to) => ({ from: NEW, to })) });
    layout.rebase(changeStage(openStage(graph), next));
    let place = placeOf(layout, next, NEW);
    let most = 0;
    while (!layout.settled()) {
      layout.step();
      const moved = placeOf(layout, next, NEW);
      most = Math.max(most, distance(place, moved));
      expect(layout.pairs()).toBeLessThan(next.nodes.length);
      place = moved;
    }
    expect(most).toBeLessThan(layout.radius() / 15);
    const nearest = Math.min(...next.nodes.flatMap(({ id }, index) => (id === NEW ? [] : [distance(at(layout, index), place)])));
    expect(nearest).toBeGreaterThan(1.5);
    expect(distance(place, placeOf(layout, next, LINKED[0]))).toBeLessThan(layout.radius());
    const rest = [...layout.positions];
    layout.step();
    expect([...layout.positions]).toEqual(rest);
  });

  it('keeps lessons above notes for what arrives later', () => {
    const layout = settled(graph);
    const next = vault({
      nodes: [note(NEW), lesson('late', 0), lesson('later', 1)],
      links: [{ from: 'Lessons/one.md', to: NEW }, { from: 'Lessons/late.md', to: 'Folder 1/Note 1.md' }, { from: 'Lessons/later.md', to: 'Lessons/late.md' }],
    });
    layout.rebase(changeStage(openStage(graph), next));
    finish(layout);
    const heights = (keep: (node: BrainGraph['nodes'][number]) => boolean): readonly number[] => next.nodes.flatMap((node, index) => (keep(node) ? [at(layout, index)[1]] : []));
    const storeys = [heights(({ kind }) => kind === 'note'), ...[0, 1].map((level) => heights(({ kind, level: own }) => kind === 'lesson' && own === level))];
    expect(Math.min(...(storeys[1] ?? []))).toBeGreaterThan(Math.max(...(storeys[0] ?? [])));
    expect(Math.min(...(storeys[2] ?? []))).toBeGreaterThan(Math.max(...(storeys[1] ?? [])));
  });

  it('eases a lesson to the height of its new level without moving it sideways', () => {
    const layout = settled(graph);
    const next = buildGraph({ nodes: [...base.nodes, lesson('one', 2, 0.9), lesson('two', 0), lesson('three', 1)], links: [...base.links, ...lessonLinks] });
    const before = [...layout.positions];
    const change = changeStage(openStage(graph), next);
    const risen = indexOfPath(next, 'Lessons/one.md') ?? -1;
    const start = at(layout, risen);
    layout.rebase(change);
    let height = start[1];
    while (!layout.settled()) {
      layout.step();
      const [x, y, z] = at(layout, risen);
      expect([x, z]).toEqual([start[0], start[2]]);
      expect(y).toBeGreaterThanOrEqual(height);
      expect(y - height).toBeLessThan(layout.radius() / 15);
      height = y;
    }
    expect(height).toBeGreaterThan(placeOf(layout, next, 'Lessons/three.md')[1]);
    expect(stayed(before, layout, change, [risen])).toBe(true);
  });

  it('does not stir for a change of weight or of links', () => {
    const layout = settled(graph);
    const next = buildGraph({ nodes: [...base.nodes, lesson('one', 0, 1), lesson('two', 0), lesson('three', 1)], links: [...base.links.slice(1), ...lessonLinks] });
    layout.rebase(changeStage(openStage(graph), next));
    expect(layout.settled()).toBe(true);
  });

  it('holds what leaves in place until it is pruned, and stirs nothing then', () => {
    const layout = settled(graph);
    const change = changeStage(openStage(graph), vault({ without: 'Folder 1/Note 1.md' }));
    const before = [...layout.positions];
    layout.rebase(change);
    expect(layout.settled()).toBe(true);
    expect(stayed(before, layout, change)).toBe(true);
    const held = [...layout.positions];
    const pruned = pruneStage(change);
    layout.rebase(pruned);
    expect(layout.settled()).toBe(true);
    expect([...layout.positions]).toEqual(held.slice(0, pruned.graph.nodes.length * 3));
  });

  it.each([20, 150, 415])('goes on unfolding without a jump when the change comes at step %s', (step) => {
    const layout = createLayout(graph);
    for (let index = 0; index < step; index += 1) layout.step();
    const before = [...layout.positions];
    const next = vault({ nodes: [note(NEW)], links: LINKED.map((to) => ({ from: NEW, to })), without: 'Folder 1/Note 1.md' });
    const change = changeStage(openStage(graph), next);
    layout.rebase(change);
    expect(stayed(before, layout, change)).toBe(true);
    let last = [...layout.positions];
    let most = 0;
    while (!layout.settled()) {
      layout.step();
      most = Math.max(most, ...layout.positions.map((value, slot) => Math.abs(value - (last[slot] ?? 0))));
      last = [...layout.positions];
    }
    expect(most).toBeLessThan(layout.radius() / 15);
    expect(layout.radius()).toBeGreaterThan(settled(next).radius() * 0.8);
    const place = placeOf(layout, next, NEW);
    const nearest = Math.min(...next.nodes.flatMap(({ id }, index) => (id === NEW ? [] : [distance(at(layout, index), place)])));
    expect(nearest).toBeGreaterThan(1.5);
  });

  it('holds when a new note arrives again and again before the last has settled', () => {
    const layout = settled(graph);
    let stage = openStage(graph);
    const added: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      added.push(`Folder 3/Late ${index}.md`);
      const change = changeStage(stage, vault({ nodes: added.map(note), links: added.map((from) => ({ from, to: 'Folder 3/Note 3.md' })) }));
      layout.rebase(change);
      stage = change;
      for (let step = 0; step < 25; step += 1) layout.step();
    }
    finish(layout);
    const places = added.map((id) => placeOf(layout, stage.graph, id));
    const gaps = places.flatMap((left, index) => places.slice(index + 1).map((right) => distance(left, right)));
    expect(Math.min(...gaps)).toBeGreaterThan(1.5);
  });

  it('opens the first notes of an empty vault in their canonical shape, as a fresh view would', () => {
    const empty = buildGraph({ nodes: [], links: [] });
    const layout = createLayout(empty);
    layout.rebase(changeStage(openStage(empty), graph));
    finish(layout);
    expect([...layout.positions]).toEqual([...settled(graph).positions]);
  });
});
