export type NodeKind = 'note' | 'lesson';

export type BrainNode = {
  readonly id: string;
  readonly group: string;
  readonly kind: NodeKind;
  readonly level: number;
  readonly weight: number;
};

export type BrainLink = { readonly source: number; readonly target: number };

export type NodeInput =
  | { readonly kind: 'note'; readonly id: string }
  | { readonly kind: 'lesson'; readonly id: string; readonly level: number; readonly weight: number };

export type LinkInput = { readonly from: string; readonly to: string };
export type GraphInput = { readonly nodes: readonly NodeInput[]; readonly links: readonly LinkInput[] };

export type Adjacency = {
  readonly start: Uint32Array;
  readonly node: Uint32Array;
  readonly link: Uint32Array;
};

export type BrainGraph = {
  readonly nodes: readonly BrainNode[];
  readonly links: readonly BrainLink[];
  readonly groups: readonly string[];
  readonly degree: Uint32Array;
  readonly adjacency: Adjacency;
  readonly indexByPath: ReadonlyMap<string, number>;
};

export type Neighbour = { readonly node: number; readonly link: number };

export const pathKey = (path: string): string => path.normalize('NFC');

const compareText = (left: string, right: string): number => {
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

const groupOf = (id: string): string => {
  const slash = id.indexOf('/');
  return slash === -1 ? '' : id.slice(0, slash);
};

export const unitInterval = (value: number): number => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

const levelOf = (value: number): number => (Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);

const nodeFrom = (input: NodeInput): BrainNode => {
  const named = { id: input.id, group: groupOf(input.id) };
  if (input.kind === 'note') return { ...named, kind: 'note', level: 0, weight: 0 };
  return { ...named, kind: 'lesson', level: levelOf(input.level), weight: unitInterval(input.weight) };
};

const uniqueNodes = (inputs: readonly NodeInput[]): readonly BrainNode[] => {
  const byKey = new Map<string, BrainNode>();
  for (const input of inputs) {
    const key = pathKey(input.id);
    if (!byKey.has(key)) byKey.set(key, nodeFrom(input));
  }
  return [...byKey.entries()].sort(([left], [right]) => compareText(left, right)).map(([, node]) => node);
};

const checkedLinks = (inputs: readonly LinkInput[], indexByPath: ReadonlyMap<string, number>, count: number): readonly BrainLink[] => {
  const byPair = new Map<number, BrainLink>();
  for (const { from, to } of inputs) {
    const source = indexByPath.get(pathKey(from));
    const target = indexByPath.get(pathKey(to));
    if (source === undefined || target === undefined || source === target) continue;
    const pair = Math.min(source, target) * count + Math.max(source, target);
    const kept = byPair.get(pair);
    if (kept === undefined || source < kept.source) byPair.set(pair, { source, target });
  }
  return [...byPair.entries()].sort(([left], [right]) => left - right).map(([, link]) => link);
};

const degreesOf = (links: readonly BrainLink[], count: number): Uint32Array => {
  const degree = new Uint32Array(count);
  for (const { source, target } of links) {
    degree[source] = (degree[source] ?? 0) + 1;
    degree[target] = (degree[target] ?? 0) + 1;
  }
  return degree;
};

const adjacencyOf = (links: readonly BrainLink[], degree: Uint32Array): Adjacency => {
  const start = new Uint32Array(degree.length + 1);
  for (let index = 0; index < degree.length; index += 1) start[index + 1] = (start[index] ?? 0) + (degree[index] ?? 0);
  const next = start.slice();
  const node = new Uint32Array(links.length * 2);
  const link = new Uint32Array(links.length * 2);
  const join = (from: number, to: number, via: number): void => {
    const slot = next[from] ?? 0;
    node[slot] = to;
    link[slot] = via;
    next[from] = slot + 1;
  };
  for (const [via, { source, target }] of links.entries()) {
    join(source, target, via);
    join(target, source, via);
  }
  return { start, node, link };
};

export const buildGraph = (input: GraphInput): BrainGraph => {
  const nodes = uniqueNodes(input.nodes);
  const indexByPath = new Map(nodes.map((node, index) => [pathKey(node.id), index]));
  const links = checkedLinks(input.links, indexByPath, nodes.length);
  const degree = degreesOf(links, nodes.length);
  const groups = [...new Set(nodes.map((node) => node.group))].sort(compareText);
  return { nodes, links, groups, degree, adjacency: adjacencyOf(links, degree), indexByPath };
};

export const indexOfPath = (graph: BrainGraph, path: string | null): number | null =>
  path === null ? null : graph.indexByPath.get(pathKey(path)) ?? null;

export const neighboursOf = ({ adjacency }: BrainGraph, node: number): readonly Neighbour[] => {
  const found: Neighbour[] = [];
  const end = adjacency.start[node + 1] ?? 0;
  for (let slot = adjacency.start[node] ?? 0; slot < end; slot += 1) {
    found.push({ node: adjacency.node[slot] ?? 0, link: adjacency.link[slot] ?? 0 });
  }
  return found;
};
