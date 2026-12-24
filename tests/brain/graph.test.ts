import { describe, expect, it } from 'vitest';
import { buildGraph, indexOfPath, neighboursOf } from '../../src/brain/graph';
import type { NodeInput } from '../../src/brain/graph';

const note = (id: string): NodeInput => ({ kind: 'note', id });
const lesson = (id: string, level: number, weight: number): NodeInput => ({ kind: 'lesson', id, level, weight });
const link = (from: string, to: string) => ({ from, to });

const ids = (nodes: readonly { readonly id: string }[]) => nodes.map((node) => node.id);

describe('buildGraph', () => {
  it('takes the group from the top-level folder and an empty group for a note at the root', () => {
    const graph = buildGraph({ nodes: [note('Work/deep/a.md'), note('b.md')], links: [] });
    expect(graph.nodes.map(({ id, group }) => [id, group])).toEqual([['Work/deep/a.md', 'Work'], ['b.md', '']]);
    expect(graph.groups).toEqual(['', 'Work']);
  });

  it('gives a note level 0 and weight 0', () => {
    const [node] = buildGraph({ nodes: [note('a.md')], links: [] }).nodes;
    expect(node).toEqual({ id: 'a.md', group: '', kind: 'note', level: 0, weight: 0 });
  });

  it.each([
    [2, 0.5, 2, 0.5],
    [-3, -1, 0, 0],
    [1.7, 9, 1, 1],
    [Number.NaN, Number.NaN, 0, 0],
    [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 0, 0],
  ])('keeps a lesson of level %s and weight %s as level %s and weight %s', (level, weight, keptLevel, keptWeight) => {
    const [node] = buildGraph({ nodes: [lesson('L/a.md', level, weight)], links: [] }).nodes;
    expect(node).toMatchObject({ kind: 'lesson', level: keptLevel, weight: keptWeight });
  });

  it('joins two nodes by index', () => {
    const graph = buildGraph({ nodes: [note('a.md'), note('b.md')], links: [link('b.md', 'a.md')] });
    expect(graph.links).toEqual([{ source: 1, target: 0 }]);
  });

  it.each([
    ['a missing end', [link('a.md', 'gone.md')]],
    ['a missing start', [link('gone.md', 'a.md')]],
    ['a note linked to itself', [link('a.md', 'a.md')]],
  ])('drops %s', (_name, links) => {
    expect(buildGraph({ nodes: [note('a.md'), note('b.md')], links }).links).toEqual([]);
  });

  it('keeps one link where two notes link to each other or twice', () => {
    const links = [link('a.md', 'b.md'), link('b.md', 'a.md'), link('a.md', 'b.md')];
    expect(buildGraph({ nodes: [note('a.md'), note('b.md')], links }).links).toHaveLength(1);
  });

  it('keeps the first of two nodes with one id', () => {
    const graph = buildGraph({ nodes: [note('a.md'), lesson('a.md', 1, 1)], links: [] });
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0]?.kind).toBe('note');
  });

  it('gives the same graph whatever order the input came in', () => {
    const nodes = [note('c.md'), note('A/a.md'), note('b.md')];
    const links = [link('c.md', 'b.md'), link('A/a.md', 'b.md')];
    const forward = buildGraph({ nodes, links });
    const backward = buildGraph({ nodes: [...nodes].reverse(), links: [...links].reverse() });
    expect(backward).toEqual(forward);
    expect(ids(forward.nodes)).toEqual(['A/a.md', 'b.md', 'c.md']);
  });

  it('knows the neighbours of each node and the link that leads to each', () => {
    const graph = buildGraph({
      nodes: [note('a.md'), note('b.md'), note('c.md'), note('d.md')],
      links: [link('a.md', 'b.md'), link('c.md', 'a.md')],
    });
    expect(neighboursOf(graph, 0)).toEqual([{ node: 1, link: 0 }, { node: 2, link: 1 }]);
    expect(neighboursOf(graph, 2)).toEqual([{ node: 0, link: 1 }]);
    expect(neighboursOf(graph, 3)).toEqual([]);
    expect([...graph.degree]).toEqual([2, 1, 1, 0]);
  });

  it('finds a node by its path in either Unicode form and nothing for another path', () => {
    const graph = buildGraph({ nodes: [note('Cafe\u0301.md')], links: [] });
    expect(indexOfPath(graph, 'Caf\u00e9.md')).toBe(0);
    expect(indexOfPath(graph, 'other.md')).toBeNull();
    expect(indexOfPath(graph, null)).toBeNull();
  });
});
