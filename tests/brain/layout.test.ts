import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/brain/graph';
import type { BrainGraph, LinkInput, NodeInput } from '../../src/brain/graph';
import { createLayout } from '../../src/brain/layout';
import type { Layout } from '../../src/brain/layout';
import { randomVault } from './vaults';

const settle = (graph: BrainGraph): Layout => {
  const layout = createLayout(graph);
  while (!layout.settled()) layout.step();
  return layout;
};

const pointOf = (layout: Layout, index: number): readonly [number, number, number] => [
  layout.positions[index * 3] ?? Number.NaN,
  layout.positions[index * 3 + 1] ?? Number.NaN,
  layout.positions[index * 3 + 2] ?? Number.NaN,
];

const distance = (left: readonly [number, number, number], right: readonly [number, number, number]): number =>
  Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);

const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

const allFinite = (layout: Layout): boolean => layout.positions.every((value) => Number.isFinite(value));

const small = randomVault({ notes: 240, links: 320, groups: 5, seed: 7 });

const lessons: readonly NodeInput[] = [
  { kind: 'lesson', id: 'Lessons/one.md', level: 0, weight: 0.4 },
  { kind: 'lesson', id: 'Lessons/two.md', level: 0, weight: 0.4 },
  { kind: 'lesson', id: 'Lessons/three.md', level: 1, weight: 0.6 },
  { kind: 'lesson', id: 'Lessons/four.md', level: 1, weight: 0.6 },
  { kind: 'lesson', id: 'Lessons/five.md', level: 2, weight: 0.9 },
];

const lessonLinks: readonly LinkInput[] = [
  { from: 'Lessons/one.md', to: 'Folder 0/Note 0.md' },
  { from: 'Lessons/one.md', to: 'Folder 1/Note 1.md' },
  { from: 'Lessons/two.md', to: 'Folder 3/Note 3.md' },
  { from: 'Lessons/three.md', to: 'Lessons/one.md' },
  { from: 'Lessons/four.md', to: 'Lessons/two.md' },
  { from: 'Lessons/five.md', to: 'Lessons/three.md' },
  { from: 'Lessons/five.md', to: 'Lessons/four.md' },
];

const withLessons = buildGraph({ nodes: [...small.nodes, ...lessons], links: [...small.links, ...lessonLinks] });

describe('the layout', () => {
  it('gives the same graph the same positions, whatever order it came in', () => {
    const again = buildGraph({
      nodes: [...small.nodes, ...lessons].reverse(),
      links: [...small.links, ...lessonLinks].reverse(),
    });
    expect([...settle(again).positions]).toEqual([...settle(withLessons).positions]);
  });

  it('starts a node in a place that depends only on its id', () => {
    const alone = buildGraph({ nodes: [{ kind: 'note', id: 'Folder 2/Note 2.md' }], links: [] });
    const crowd = buildGraph(small);
    const index = crowd.nodes.findIndex((node) => node.id === 'Folder 2/Note 2.md');
    expect(pointOf(createLayout(crowd), index)).toEqual(pointOf(createLayout(alone), 0));
  });

  it('starts different ids in different places', () => {
    const layout = createLayout(buildGraph(small));
    const places = new Set(Array.from({ length: 240 }, (_, index) => pointOf(layout, index).join()));
    expect(places.size).toBe(240);
  });

  it('unfolds from a point', () => {
    const graph = buildGraph(small);
    const first = createLayout(graph).radius();
    expect(first).toBeLessThan(settle(graph).radius() / 50);
  });

  it('moves a little at a time and never jumps', () => {
    const layout = createLayout(withLessons);
    const end = settle(withLessons).radius();
    let before = [...layout.positions];
    while (!layout.settled()) {
      layout.step();
      const furthest = Math.max(...layout.positions.map((value, slot) => Math.abs(value - (before[slot] ?? 0))));
      expect(furthest).toBeLessThan(end / 15);
      before = [...layout.positions];
    }
  });

  it('comes to rest and then stays', () => {
    const layout = settle(withLessons);
    const rest = [...layout.positions];
    layout.step();
    expect([...layout.positions]).toEqual(rest);
    expect(layout.pairs()).toBe(0);
  });

  it('puts every lesson above every note and every wider lesson above the narrower ones', () => {
    const layout = settle(withLessons);
    const heights = (keep: (node: BrainGraph['nodes'][number]) => boolean): readonly number[] =>
      withLessons.nodes.flatMap((node, index) => (keep(node) ? [pointOf(layout, index)[1]] : []));
    const floors = [
      heights((node) => node.kind === 'note'),
      ...[0, 1, 2].map((level) => heights((node) => node.kind === 'lesson' && node.level === level)),
    ];
    for (const [step, lower] of floors.slice(0, -1).entries()) {
      expect(Math.min(...(floors[step + 1] ?? []))).toBeGreaterThan(Math.max(...lower));
    }
  });

  it('gathers the notes of one group nearer to each other than to the rest', () => {
    const graph = buildGraph(small);
    const layout = settle(graph);
    const inside: number[] = [];
    const across: number[] = [];
    for (const [left, node] of graph.nodes.entries()) {
      for (let right = left + 1; right < graph.nodes.length; right += 1) {
        const apart = distance(pointOf(layout, left), pointOf(layout, right));
        (node.group === graph.nodes[right]?.group ? inside : across).push(apart);
      }
    }
    expect(mean(inside)).toBeLessThan(mean(across) * 0.6);
  });

  it('keeps notes apart', () => {
    const graph = buildGraph(small);
    const layout = settle(graph);
    const nearest = graph.nodes.map((_, left) =>
      Math.min(...graph.nodes.flatMap((_other, right) => (left === right ? [] : [distance(pointOf(layout, left), pointOf(layout, right))]))));
    expect(Math.min(...nearest)).toBeGreaterThan(layout.radius() / 100);
  });

  it('does work in a step that does not grow with the square of the node count', () => {
    const busiest = (notes: number): number => {
      const layout = createLayout(buildGraph(randomVault({ notes, links: notes * 4, groups: 6, seed: 3 })));
      let most = 0;
      while (!layout.settled()) {
        layout.step();
        most = Math.max(most, layout.pairs());
      }
      expect(allFinite(layout)).toBe(true);
      return most;
    };
    const few = busiest(500);
    const many = busiest(5000);
    expect(few).toBeGreaterThan(0);
    expect(many / few).toBeLessThan(20);
    expect(many).toBeLessThan((5000 * 5000) / 20);
  });

  it.each([
    ['nothing', []],
    ['one note', ['a.md']],
    ['a folder for every note', Array.from({ length: 300 }, (_, index) => `Folder ${index}/a.md`)],
  ])('holds for %s', (_name, ids) => {
    const layout = settle(buildGraph({ nodes: ids.map((id) => ({ kind: 'note', id })), links: [] }));
    expect(allFinite(layout)).toBe(true);
    expect(Number.isFinite(layout.radius())).toBe(true);
  });

  it('holds when every note links to one hub', () => {
    const nodes = Array.from({ length: 600 }, (_, index): NodeInput => ({ kind: 'note', id: `a/${index}.md` }));
    const links = nodes.map((node) => ({ from: node.id, to: 'a/0.md' }));
    const layout = settle(buildGraph({ nodes, links }));
    expect(allFinite(layout)).toBe(true);
  });
});
