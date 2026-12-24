import { pathKey } from './graph';
import type { BrainGraph, BrainLink } from './graph';

export type Rename = { readonly from: string; readonly to: string };

export type Stage = {
  readonly graph: BrainGraph;
  readonly living: number;
  readonly livingLinks: number;
};

export type StageChange = Stage & {
  readonly carry: Int32Array;
  readonly moved: Int32Array;
  readonly linkCarry: Int32Array;
};

export const openStage = (graph: BrainGraph): Stage => ({ graph, living: graph.nodes.length, livingLinks: graph.links.length });

const keysOf = ({ graph }: Stage): ReadonlyMap<string, number> => {
  const byKey = new Map<string, number>();
  for (const [index, { id }] of graph.nodes.entries()) {
    const key = pathKey(id);
    if (!byKey.has(key)) byKey.set(key, index);
  }
  return byKey;
};

const originsOf = (renamed: readonly Rename[], known: ReadonlyMap<string, number>): ReadonlyMap<string, string> => {
  const origins = new Map<string, string>();
  for (const { from, to } of renamed) {
    const key = pathKey(from);
    const origin = origins.get(key) ?? key;
    origins.delete(key);
    if (known.has(origin)) origins.set(pathKey(to), origin);
  }
  return origins;
};

const invert = (carry: Int32Array, count: number): Int32Array => {
  const moved = new Int32Array(count).fill(-1);
  for (const [index, from] of carry.entries()) {
    if (from >= 0) moved[from] = index;
  }
  return moved;
};

const pairOf = (source: number, target: number, count: number): number => Math.min(source, target) * count + Math.max(source, target);

export const changeStage = (stage: Stage, next: BrainGraph, renamed: readonly Rename[] = []): StageChange => {
  const known = keysOf(stage);
  const origins = originsOf(renamed, known);
  const taken = new Set(origins.values());
  const staying = next.nodes.map(({ id }) => {
    const key = pathKey(id);
    const origin = origins.get(key) ?? (taken.has(key) ? undefined : key);
    return origin === undefined ? -1 : known.get(origin) ?? -1;
  });
  const stays = new Set(staying);
  const leaving = stage.graph.nodes.flatMap((_, index) => (stays.has(index) ? [] : [index]));
  const carry = Int32Array.from([...staying, ...leaving]);
  const moved = invert(carry, stage.graph.nodes.length);
  const nodes = [...next.nodes, ...stage.graph.nodes.filter((_, index) => !stays.has(index))];

  const count = nodes.length;
  const oldLinks = new Map<number, number>();
  for (const [index, { source, target }] of stage.graph.links.entries()) {
    oldLinks.set(pairOf(moved[source] ?? 0, moved[target] ?? 0, count), index);
  }
  const kept = next.links.map(({ source, target }) => {
    const pair = pairOf(source, target, count);
    const from = oldLinks.get(pair) ?? -1;
    oldLinks.delete(pair);
    return from;
  });
  const parting = [...oldLinks.values()];
  const partingLinks = parting.flatMap((index): readonly BrainLink[] => {
    const link = stage.graph.links[index];
    return link === undefined ? [] : [{ source: moved[link.source] ?? 0, target: moved[link.target] ?? 0 }];
  });
  const degree = new Uint32Array(count);
  degree.set(next.degree);
  const start = new Uint32Array(count + 1).fill(next.adjacency.node.length);
  start.set(next.adjacency.start);
  return {
    graph: { ...next, nodes, links: [...next.links, ...partingLinks], degree, adjacency: { ...next.adjacency, start } },
    living: next.nodes.length,
    livingLinks: next.links.length,
    carry,
    moved,
    linkCarry: Int32Array.from([...kept, ...parting]),
  };
};

export const pruneStage = ({ graph, living, livingLinks }: Stage): StageChange => {
  const carry = Int32Array.from({ length: living }, (_, index) => index);
  const pruned: BrainGraph = {
    ...graph,
    nodes: graph.nodes.slice(0, living),
    links: graph.links.slice(0, livingLinks),
    degree: graph.degree.slice(0, living),
    adjacency: { ...graph.adjacency, start: graph.adjacency.start.slice(0, living + 1) },
  };
  return {
    ...openStage(pruned),
    carry,
    moved: invert(carry, graph.nodes.length),
    linkCarry: Int32Array.from({ length: livingLinks }, (_, index) => index),
  };
};

export const hasLeaving = ({ graph, living, livingLinks }: Stage): boolean => graph.nodes.length > living || graph.links.length > livingLinks;
