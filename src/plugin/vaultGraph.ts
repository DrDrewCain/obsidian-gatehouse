import { pathKey } from '../brain/graph';
import type { GraphInput, LinkInput, NodeInput } from '../brain/graph';
import { trackRecordOf } from '../core/lessons';
import type { Lesson } from '../core/lessons';

export type VaultNotes = {
  readonly paths: readonly string[];
  readonly links: readonly LinkInput[];
  readonly lessons: ReadonlyMap<string, Lesson>;
};

const nodeOf = (id: string, lesson: Lesson | undefined): NodeInput =>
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
