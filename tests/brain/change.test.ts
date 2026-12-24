import { describe, expect, it } from 'vitest';
import { changeStage, openStage, pruneStage } from '../../src/brain/change';
import type { Stage, StageChange } from '../../src/brain/change';
import { buildGraph, indexOfPath, neighboursOf } from '../../src/brain/graph';
import type { BrainGraph } from '../../src/brain/graph';

const vault = (names: readonly string[], links: readonly (readonly [string, string])[] = []): BrainGraph =>
  buildGraph({ nodes: names.map((name) => ({ kind: 'note', id: `${name}.md` })), links: links.map(([from, to]) => ({ from: `${from}.md`, to: `${to}.md` })) });

const named = (stage: Stage): readonly string[] => stage.graph.nodes.map(({ id }) => id.replace('.md', ''));

const origins = (before: Stage, after: StageChange): Readonly<Record<string, string | null>> =>
  Object.fromEntries(named(after).map((name, index) => [name, named(before)[after.carry[index] ?? -1] ?? null]));

const pairs = ({ graph }: Stage): readonly string[] =>
  graph.links.map(({ source, target }) => [graph.nodes[source]?.id ?? '', graph.nodes[target]?.id ?? ''].map((id) => id.replace('.md', '')).sort().join('-'));

describe('a change of graph', () => {
  it('opens with every node and link alive', () => {
    const stage = openStage(vault(['a', 'b'], [['a', 'b']]));
    expect([stage.living, stage.livingLinks]).toEqual([2, 1]);
  });

  it('knows where each node that stays came from, wherever its index went', () => {
    const before = openStage(vault(['b', 'd']));
    const after = changeStage(before, vault(['a', 'b', 'c', 'd']));
    expect(origins(before, after)).toEqual({ a: null, b: 'b', c: null, d: 'd' });
    expect([...after.moved]).toEqual([1, 3]);
  });

  it('keeps a node that is gone after the living ones, out of reach of its path', () => {
    const before = openStage(vault(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]));
    const after = changeStage(before, vault(['a', 'c']));
    expect(named(after)).toEqual(['a', 'c', 'b']);
    expect(after.living).toBe(2);
    expect(indexOfPath(after.graph, 'b.md')).toBeNull();
    expect(pairs(after)).toEqual(['a-b', 'b-c']);
    expect(after.livingLinks).toBe(0);
    expect(neighboursOf(after.graph, 0)).toEqual([]);
  });

  it('takes the links from the new graph and lets a dropped one leave', () => {
    const before = openStage(vault(['a', 'b', 'c'], [['a', 'b']]));
    const after = changeStage(before, vault(['a', 'b', 'c'], [['b', 'c']]));
    expect(pairs(after)).toEqual(['b-c', 'a-b']);
    expect(after.livingLinks).toBe(1);
    expect([...after.linkCarry]).toEqual([-1, 0]);
    expect([...after.graph.degree]).toEqual([0, 1, 1]);
  });

  it('follows a renamed node', () => {
    const before = openStage(vault(['a', 'b'], [['a', 'b']]));
    const after = changeStage(before, vault(['b', 'z'], [['z', 'b']]), [{ from: 'a.md', to: 'z.md' }]);
    expect(origins(before, after)).toEqual({ b: 'b', z: 'a' });
    expect([after.living, after.livingLinks, [...after.linkCarry]]).toEqual([2, 1, [0]]);
  });

  it('follows renames in the order they came, through a chain and a swap', () => {
    const before = openStage(vault(['a', 'b']));
    const chain = changeStage(before, vault(['b', 'd']), [{ from: 'a.md', to: 'c.md' }, { from: 'c.md', to: 'd.md' }]);
    expect(origins(before, chain)).toEqual({ b: 'b', d: 'a' });
    const swap = changeStage(before, vault(['a', 'b']), [{ from: 'a.md', to: 'x.md' }, { from: 'b.md', to: 'a.md' }, { from: 'x.md', to: 'b.md' }]);
    expect(origins(before, swap)).toEqual({ a: 'b', b: 'a' });
  });

  it('treats a new note at the old path of a renamed one as new', () => {
    const before = openStage(vault(['a']));
    const after = changeStage(before, vault(['a', 'b']), [{ from: 'a.md', to: 'b.md' }]);
    expect(origins(before, after)).toEqual({ a: null, b: 'a' });
  });

  it('lets the note that a rename replaced leave', () => {
    const before = openStage(vault(['a', 'b']));
    const after = changeStage(before, vault(['b']), [{ from: 'a.md', to: 'b.md' }]);
    expect(named(after)).toEqual(['b', 'b']);
    expect([...after.carry]).toEqual([0, 1]);
    expect(after.living).toBe(1);
  });

  it('passes over a rename that names nothing known', () => {
    const before = openStage(vault(['a']));
    const after = changeStage(before, vault(['a']), [{ from: 'q.md', to: 'a.md' }]);
    expect(origins(before, after)).toEqual({ a: 'a' });
  });

  it('keeps those already leaving, and brings one back if it returns', () => {
    const before = changeStage(openStage(vault(['a', 'b', 'c'])), vault(['a']));
    expect(named(before)).toEqual(['a', 'b', 'c']);
    const after = changeStage(before, vault(['a', 'c']));
    expect(named(after)).toEqual(['a', 'c', 'b']);
    expect(origins(before, after)).toEqual({ a: 'a', b: 'b', c: 'c' });
    expect(after.living).toBe(2);
  });

  it('drops the leaving when it is pruned', () => {
    const graph = vault(['a', 'c'], [['a', 'c']]);
    const before = changeStage(openStage(vault(['a', 'b', 'c'], [['a', 'b'], ['a', 'c']])), graph);
    const after = pruneStage(before);
    expect(after.graph).toEqual(graph);
    expect([after.living, after.livingLinks]).toEqual([2, 1]);
    expect([...after.carry]).toEqual([0, 1]);
    expect([...after.moved]).toEqual([0, 1, -1]);
    expect([...after.linkCarry]).toEqual([0]);
  });
});
