import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/brain/graph';
import type { GraphInput } from '../../src/brain/graph';
import type { Lesson } from '../../src/core/lessons';
import { createGraphIndex, graphInputOf, sameGraphInput } from '../../src/plugin/vaultGraph';
import type { VaultNotes } from '../../src/plugin/vaultGraph';

const LESSON: Lesson = {
  title: 'Retry once',
  statement: 'A flaky call works later.',
  evidence: '',
  level: 0,
  helped: 2,
  wrong: 0,
  retired: false,
  confirmed: true,
  by: 'probe',
  session: null,
  created: null,
  helpedAt: null,
  sources: [],
};
const PATH = 'Lessons/Retry once.md';

const vault = (changes: Partial<VaultNotes> = {}): VaultNotes => ({ paths: [], links: [], lessons: new Map(), ...changes });

const lessonNode = (changes: Partial<Lesson>) => graphInputOf(vault({ paths: [PATH], lessons: new Map([[PATH, { ...LESSON, ...changes }]]) })).nodes;

describe('graphInputOf', () => {
  it('groups each note by its top-level folder, and a note at the top under the empty text', () => {
    const graph = buildGraph(graphInputOf(vault({ paths: ['Work/Deep/a.md', 'Work/b.md', 'Home/c.md', 'd.md'] })));
    expect(graph.nodes.map(({ id, group, kind, level, weight }) => [id, group, kind, level, weight])).toEqual([
      ['Home/c.md', 'Home', 'note', 0, 0],
      ['Work/Deep/a.md', 'Work', 'note', 0, 0],
      ['Work/b.md', 'Work', 'note', 0, 0],
      ['d.md', '', 'note', 0, 0],
    ]);
  });

  it.each([
    { name: 'confirmed', changes: {}, level: 0, weight: 0.75 },
    { name: 'not confirmed', changes: { confirmed: false }, level: 0, weight: 0.375 },
    { name: 'of level 2', changes: { level: 2 }, level: 2, weight: 0.75 },
    { name: 'retired', changes: { retired: true, level: 1 }, level: 1, weight: 0 },
  ])('gives a lesson that is $name its level and weight', ({ changes, level, weight }) => {
    expect(lessonNode(changes)).toEqual([{ kind: 'lesson', id: PATH, level, weight }]);
  });

  it('drops a link to or from a path that is not a note', () => {
    const links = [{ from: 'a.md', to: 'b.md' }, { from: 'a.md', to: 'picture.png' }, { from: 'gone.md', to: 'a.md' }];
    expect(graphInputOf(vault({ paths: ['a.md', 'b.md'], links })).links).toEqual([{ from: 'a.md', to: 'b.md' }]);
  });

  it('gives the same output for the same input', () => {
    const given = vault({ paths: ['a.md', PATH], links: [{ from: PATH, to: 'a.md' }], lessons: new Map([[PATH, LESSON]]) });
    expect(graphInputOf(given)).toEqual(graphInputOf(given));
  });
});

describe('sameGraphInput', () => {
  const input: GraphInput = {
    nodes: [{ kind: 'note', id: 'a.md' }, { kind: 'note', id: 'b.md' }, { kind: 'lesson', id: PATH, level: 1, weight: 0.5 }],
    links: [{ from: 'a.md', to: 'b.md' }, { from: PATH, to: 'a.md' }],
  };
  const [first, second, lesson] = input.nodes;
  if (first === undefined || second === undefined || lesson?.kind !== 'lesson') throw new Error('The rows need three nodes.');

  it('is true for the same content in any order', () => {
    expect(sameGraphInput(input, { nodes: [...input.nodes].reverse(), links: [...input.links].reverse() })).toBe(true);
  });

  it.each<{ readonly name: string; readonly other: GraphInput }>([
    { name: 'a note is missing', other: { ...input, nodes: [first, lesson] } },
    { name: 'a note is added', other: { ...input, nodes: [...input.nodes, { kind: 'note', id: 'c.md' }] } },
    { name: 'a note has another path', other: { ...input, nodes: [first, { kind: 'note', id: 'c.md' }, lesson] } },
    { name: 'a lesson is only a note', other: { ...input, nodes: [first, second, { kind: 'note', id: PATH }] } },
    { name: 'a level differs', other: { ...input, nodes: [first, second, { ...lesson, level: 2 }] } },
    { name: 'a weight differs', other: { ...input, nodes: [first, second, { ...lesson, weight: 0.6 }] } },
    { name: 'a link is missing', other: { ...input, links: input.links.slice(1) } },
    { name: 'a link leads elsewhere', other: { ...input, links: [{ from: 'a.md', to: PATH }, { from: PATH, to: 'b.md' }] } },
  ])('is false when $name', ({ other }) => {
    expect(sameGraphInput(input, other)).toBe(false);
    expect(sameGraphInput(other, input)).toBe(false);
  });
});

describe('createGraphIndex', () => {
  const note = (id: string) => ({ kind: 'note', id }) as const;
  const first: GraphInput = { nodes: [note('a.md'), note('b.md'), note('Caf\u00e9.md')], links: [{ from: 'a.md', to: 'b.md' }] };

  it.each([
    { name: 'the same links', update: { node: note('a.md'), targets: ['b.md'] } },
    { name: 'the same links and one to a file that is no note', update: { node: note('a.md'), targets: ['b.md', 'picture.png'] } },
    { name: 'a note it does not hold', update: { node: note('z.md'), targets: ['b.md'] } },
  ])('takes nothing from $name', ({ update }) => {
    const index = createGraphIndex(first);
    expect(index.update(update)).toBe(false);
    expect(sameGraphInput(index.input(), first)).toBe(true);
  });

  it('takes the links and the node of one note, and leaves the others', () => {
    const index = createGraphIndex(first);
    expect(index.update({ node: note('b.md'), targets: ['Cafe\u0301.md', 'a.md'] })).toBe(true);
    expect(index.update({ node: { kind: 'lesson', id: 'a.md', level: 0, weight: 1 }, targets: [] })).toBe(true);
    const wanted: GraphInput = {
      nodes: [{ kind: 'lesson', id: 'a.md', level: 0, weight: 1 }, note('b.md'), note('Caf\u00e9.md')],
      links: [{ from: 'b.md', to: 'Cafe\u0301.md' }, { from: 'b.md', to: 'a.md' }],
    };
    expect(sameGraphInput(index.input(), wanted)).toBe(true);
  });

  it('is replaced by another vault, and says whether anything is new', () => {
    const index = createGraphIndex(first);
    expect(index.replace({ nodes: [...first.nodes].reverse(), links: first.links })).toBe(false);
    expect(index.replace({ nodes: first.nodes, links: [] })).toBe(true);
    expect(index.input().links).toEqual([]);
  });
});
