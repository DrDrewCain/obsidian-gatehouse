import { pathKey } from '../brain/graph';
import type { GraphInput, LinkInput, NodeInput } from '../brain/graph';
import { trackRecordOf } from '../core/lessons';
import type { Lesson } from '../core/lessons';

export type VaultNotes = {
  readonly paths: readonly string[];
  readonly links: readonly LinkInput[];
  readonly lessons: ReadonlyMap<string, Lesson>;
};

export type NoteRead = { readonly node: NodeInput; readonly targets: readonly string[] };

export type GraphIndex = {
  readonly input: () => GraphInput;
  readonly update: (note: NoteRead) => boolean;
  readonly replace: (next: GraphInput) => boolean;
};

export const nodeOf = (id: string, lesson: Lesson | undefined): NodeInput =>
  lesson === undefined ? { kind: 'note', id } : { kind: 'lesson', id, level: lesson.level, weight: lesson.retired ? 0 : trackRecordOf(lesson) };

export const graphInputOf = ({ paths, links, lessons }: VaultNotes): GraphInput => {
  const known = new Set(paths.map(pathKey));
  return {
    nodes: paths.map((path) => nodeOf(path, lessons.get(path))),
    links: links.filter(({ from, to }) => known.has(pathKey(from)) && known.has(pathKey(to))),
  };
};

const nodeText = (node: NodeInput): string => JSON.stringify(node.kind === 'note' ? [node.id] : [node.id, node.level, node.weight]);

const linkText = ({ from, to }: LinkInput): string => JSON.stringify([from, to]);

const sameTexts = (left: readonly string[], right: readonly string[]): boolean => {
  const wanted = new Set(left);
  const found = new Set(right);
  return wanted.size === found.size && [...wanted].every((text) => found.has(text));
};

export const sameGraphInput = (left: GraphInput, right: GraphInput): boolean =>
  sameTexts(left.nodes.map(nodeText), right.nodes.map(nodeText)) && sameTexts(left.links.map(linkText), right.links.map(linkText));

type Held = { readonly node: NodeInput; readonly targets: ReadonlySet<string> };

const heldNotes = ({ nodes, links }: GraphInput): Map<string, Held> => {
  const targetsByKey = new Map<string, Set<string>>(nodes.map(({ id }) => [pathKey(id), new Set()]));
  for (const { from, to } of links) targetsByKey.get(pathKey(from))?.add(to);
  return new Map([...nodes].reverse().map((node) => [pathKey(node.id), { node, targets: targetsByKey.get(pathKey(node.id)) ?? new Set() }]));
};

const isSameSet = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean => left.size === right.size && [...left].every((entry) => right.has(entry));

export const createGraphIndex = (first: GraphInput): GraphIndex => {
  let notes = heldNotes(first);

  const input = (): GraphInput => {
    const held = [...notes.values()];
    return { nodes: held.map(({ node }) => node), links: held.flatMap(({ node, targets }) => [...targets].map((to) => ({ from: node.id, to }))) };
  };

  return {
    input,
    update: ({ node, targets }) => {
      const key = pathKey(node.id);
      const held = notes.get(key);
      if (held === undefined) return false;
      const known = new Set(targets.filter((to) => notes.has(pathKey(to))));
      if (nodeText(held.node) === nodeText(node) && isSameSet(held.targets, known)) return false;
      notes.set(key, { node, targets: known });
      return true;
    },
    replace: (next) => {
      if (sameGraphInput(input(), next)) return false;
      notes = heldNotes(next);
      return true;
    },
  };
};
