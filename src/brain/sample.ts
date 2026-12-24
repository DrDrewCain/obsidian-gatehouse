import type { LiveEvent, Origin, RequestEvent } from '../core/events';
import { PERSON } from '../core/events';
import { neighboursOf } from './graph';
import type { BrainGraph, GraphInput, LinkInput, NodeInput } from './graph';

export const CLAUDE = 'claude-code';
export const CODEX = 'codex';
export const LOOP_MS = 58_000;
export const NEW_LESSON = 'Lessons/Read the whole note before replacing a line.md';

export type Act =
  | { readonly kind: 'event'; readonly event: LiveEvent }
  | { readonly kind: 'clients'; readonly names: readonly string[] }
  | { readonly kind: 'reveal'; readonly path: string }
  | { readonly kind: 'conceal'; readonly path: string }
  | { readonly kind: 'weigh'; readonly path: string; readonly weight: number };

export type Beat = { readonly at: number; readonly act: Act };

type Roll = () => number;
type Folder = { readonly name: string; readonly hub: string; readonly size: number; readonly subjects: readonly string[]; readonly forms: readonly string[] };

const FOLDERS: readonly Folder[] = [
  {
    name: 'Projects', hub: 'Project index', size: 92,
    subjects: ['Harbour', 'Lantern', 'Field guide', 'Greenhouse', 'Archive', 'Signal', 'Workshop', 'Atlas', 'Orchard', 'Night train', 'Ferry', 'Quarry'],
    forms: ['brief', 'plan', 'open questions', 'decisions', 'risks', 'budget', 'timeline', 'review'],
  },
  {
    name: 'Journal', hub: 'This year', size: 84,
    subjects: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    forms: ['week one', 'week two', 'week three', 'week four', 'morning pages', 'looking back', 'loose ends'],
  },
  {
    name: 'Research', hub: 'Research map', size: 76,
    subjects: ['Sleep', 'Tides', 'Soil', 'Attention', 'Memory', 'Bridges', 'Migration', 'Glass', 'Rivers', 'Colour'],
    forms: ['overview', 'method', 'findings', 'sources', 'counterpoints', 'measurements', 'glossary', 'next steps'],
  },
  {
    name: 'Reading', hub: 'Reading list', size: 62,
    subjects: ['The slow river', 'On maps', 'A short history of salt', 'Small gardens', 'The long table', 'Weather and work', 'Letters home', 'The clockmaker'],
    forms: ['notes', 'quotes', 'argument', 'chapter one', 'chapter two', 'chapter three', 'what stayed', 'disagreements'],
  },
  {
    name: 'People', hub: 'Everyone', size: 44,
    subjects: ['Design group', 'Book club', 'Neighbours', 'Old team', 'Study circle', 'Garden crew'],
    forms: ['who is who', 'last talk', 'promises', 'birthdays', 'ideas from', 'follow up', 'shared plans', 'introductions'],
  },
  {
    name: 'Ideas', hub: 'Idea garden', size: 42,
    subjects: ['Quiet tools', 'A map of errands', 'Winter bench', 'Tiny library', 'Sound walk', 'Paper computer'],
    forms: ['seed', 'sketch', 'why now', 'first version', 'names', 'objections', 'parts'],
  },
];

const FIRST_LESSONS = [
  'Dates in the title sort better than dates in the text',
  'A plan without an owner stalls',
  'Quote the source beside the claim',
  'Short notes get linked more often',
  'Ask before renaming a linked note',
  'Write the question before the answer',
  'Budgets drift in the third week',
  'One decision to a note',
  'Move loose ends out of the journal on Fridays',
  'Measurements need their units',
  'Name the person who promised',
  'Keep the counterpoint beside the finding',
  'A sketch beats a paragraph',
  'Old briefs hide open questions',
  'Read the glossary first',
] as const;
const SECOND_LESSONS = [
  'Link while writing, not after',
  'Every project note answers who and when',
  'Evidence sits next to the claim',
  'Small notes travel further',
  'Leave the original wording in place',
  'Review the week before planning the next',
] as const;
const THIRD_LESSONS = ['Make each note stand on its own', 'Change less, and say why', 'Write for the reader who arrives late'] as const;

const createRoll = (seed: number): Roll => {
  let state = (Math.imul(seed + 1, 0x9e3779b1) ^ 0x5bd1e995) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const mixed = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d);
    return ((mixed ^ (mixed >>> 13)) >>> 0) / 4294967296;
  };
};

const pickFrom = (items: readonly string[], roll: Roll): string => items[Math.floor(roll() * items.length)] ?? '';

const notesIn = ({ name, hub, size, subjects, forms }: Folder): readonly string[] => {
  const titles = subjects.flatMap((subject) => forms.map((form) => `${name}/${subject}, ${form}.md`));
  return [`${name}/${hub}.md`, ...titles.slice(0, size - 1)];
};

const linksIn = (paths: readonly string[], roll: Roll): readonly LinkInput[] => {
  const [hub = '', ...rest] = paths;
  const drawn: string[] = [];
  return rest.flatMap((from, index) => {
    if (roll() < 0.16) return [];
    const near = rest[Math.max(0, index - 1 - Math.floor(roll() * 5))] ?? hub;
    const known = pickFrom([hub, near, ...drawn], roll);
    const first = roll() < 0.24 ? hub : roll() < 0.55 ? near : known;
    drawn.push(first);
    const second = roll() < 0.2 ? [{ from, to: pickFrom(rest, roll) }] : [];
    return [{ from, to: first }, ...second];
  });
};

const lessonPath = (title: string): string => `Lessons/${title}.md`;

const sourcesFor = (titles: readonly string[], sources: readonly string[], roll: Roll): readonly LinkInput[] =>
  titles.flatMap((title, index) => {
    const from = lessonPath(title);
    const first = Math.floor(((index + 0.5) / titles.length) * sources.length);
    const step = 1 + Math.floor(roll() * 3);
    const places = roll() < 0.4 ? [first, first + step, first + step + 2] : [first, first + step];
    return places.map((place) => ({ from, to: sources[place % sources.length] ?? '' }));
  });

const lessonsAt = (titles: readonly string[], level: number, base: number, roll: Roll): readonly NodeInput[] =>
  titles.map((title) => ({ kind: 'lesson', id: lessonPath(title), level, weight: base + roll() * 0.45 }));

export const sampleVault = (): GraphInput => {
  const roll = createRoll(11);
  const folders = FOLDERS.map(notesIn);
  const notes = folders.flat();
  const across = Array.from({ length: 58 }, (): LinkInput => ({ from: pickFrom(notes, roll), to: pickFrom(notes, roll) }));
  const hubs = FOLDERS.map(({ name, hub }) => `${name}/${hub}.md`);
  const between = hubs.slice(1).map((from): LinkInput => ({ from, to: hubs[0] ?? '' }));
  const first = [...FIRST_LESSONS];
  return {
    nodes: [
      ...notes.map((id): NodeInput => ({ kind: 'note', id })),
      ...lessonsAt(first, 0, 0.15, roll),
      { kind: 'lesson', id: NEW_LESSON, level: 0, weight: 0.1 },
      ...lessonsAt(SECOND_LESSONS, 1, 0.35, roll),
      ...lessonsAt(THIRD_LESSONS, 2, 0.55, roll),
    ],
    links: [
      ...folders.flatMap((paths) => linksIn(paths, roll)),
      ...across,
      ...between,
      ...sourcesFor(first, notes, roll),
      { from: NEW_LESSON, to: 'Projects/Harbour, plan.md' },
      { from: NEW_LESSON, to: 'Projects/Harbour, decisions.md' },
      ...sourcesFor(SECOND_LESSONS, first.map(lessonPath), roll),
      ...sourcesFor(THIRD_LESSONS, SECOND_LESSONS.map(lessonPath), roll),
    ],
  };
};

type Call = {
  readonly at: number;
  readonly client: string;
  readonly method: RequestEvent['method'];
  readonly path: string | null;
  readonly refused?: true;
  readonly origin?: Origin;
};

const TIME = '2026-01-01T09:00:00.000Z';
const REPLY_MS = 24;

const play = ({ at, client, method, path, refused, origin = 'agent' }: Call): readonly Beat[] => {
  const shared = { time: TIME, origin, client, method, path };
  return [
    { at, act: { kind: 'event', event: { kind: 'request', ...shared, heading: null } } },
    {
      at: at + REPLY_MS,
      act: { kind: 'event', event: { kind: 'result', ...shared, ok: refused !== true, code: refused === true ? 'CONFLICT' : null, changeId: null } },
    },
  ];
};

const wander = (graph: BrainGraph, seed: number, roll: Roll, steps: number): readonly string[] => {
  const seen = new Set([seed]);
  let here = seed;
  for (let tries = 0; seen.size < steps && tries < 60; tries += 1) {
    const near = neighboursOf(graph, here).filter(({ node }) => graph.nodes[node]?.kind === 'note' && !seen.has(node));
    const next = near[Math.floor(roll() * near.length)]?.node ?? Math.floor(roll() * graph.nodes.length);
    if (graph.nodes[next]?.kind !== 'note') continue;
    here = next;
    seen.add(next);
  }
  return [...seen].map((node) => graph.nodes[node]?.id ?? '');
};

const startIn = (graph: BrainGraph, group: string, roll: Roll): number => {
  const inside = graph.nodes.flatMap((node, index) => (node.group === group && (graph.degree[index] ?? 0) > 1 ? [index] : []));
  return inside[Math.floor(roll() * inside.length)] ?? 0;
};

export const sessionFor = (graph: BrainGraph, loop: number): readonly Beat[] => {
  const roll = createRoll(101 + loop * 7);
  const groups = FOLDERS.map(({ name }) => name);
  const claudeGroup = groups[loop % groups.length] ?? '';
  const codexGroup = groups[(loop + 2) % groups.length] ?? '';
  const claude = wander(graph, startIn(graph, claudeGroup, roll), roll, 9);
  const codex = wander(graph, startIn(graph, codexGroup, roll), roll, 7);
  const byClaude = (at: number, method: Call['method'], path: string | null = null): readonly Beat[] => play({ at, client: CLAUDE, method, path });
  const byCodex = (at: number, method: Call['method'], path: string | null = null): readonly Beat[] => play({ at, client: CODEX, method, path });
  const beats: readonly Beat[] = [
    { at: 4200, act: { kind: 'clients', names: [CLAUDE, CODEX] } },
    ...byClaude(6000, 'notes.search'),
    ...byClaude(7200, 'notes.read', claude[0]),
    ...byClaude(9300, 'notes.read', claude[1]),
    ...byCodex(9800, 'notes.list'),
    ...byCodex(10_900, 'notes.read', codex[0]),
    ...byClaude(11_600, 'notes.read', claude[2]),
    ...byCodex(13_300, 'notes.read', codex[1]),
    ...byClaude(14_400, 'notes.append', claude[2]),
    ...byCodex(17_000, 'notes.read', codex[2]),
    ...play({ at: 19_600, client: CODEX, method: 'notes.replace', path: codex[2] ?? null, refused: true }),
    ...byClaude(20_800, 'notes.read', claude[3]),
    ...byCodex(21_900, 'notes.read', codex[2]),
    ...byCodex(24_000, 'notes.replace', codex[2]),
    ...play({ at: 27_600, client: PERSON, method: 'changes.undo', path: codex[2] ?? null, origin: 'person' }),
    ...byClaude(29_200, 'notes.read', 'Projects/Harbour, plan.md'),
    ...byClaude(30_900, 'notes.read', 'Projects/Harbour, decisions.md'),
    ...byClaude(32_800, 'notes.create', NEW_LESSON),
    { at: 33_300, act: { kind: 'reveal', path: NEW_LESSON } },
    ...byCodex(35_600, 'notes.read', codex[3]),
    ...byClaude(37_000, 'notes.read', claude[4]),
    ...byCodex(38_000, 'notes.read', NEW_LESSON),
    ...byClaude(37_900, 'notes.read', claude[5]),
    ...byClaude(38_700, 'notes.read', claude[6]),
    ...byClaude(39_500, 'notes.read', claude[7]),
    ...byCodex(40_600, 'notes.append', codex[4]),
    ...byClaude(41_300, 'notes.append', claude[8]),
    ...byCodex(43_400, 'notes.setProperty', NEW_LESSON),
    { at: 44_300, act: { kind: 'weigh', path: NEW_LESSON, weight: 0.9 } },
    { at: 49_000, act: { kind: 'clients', names: [CLAUDE] } },
    { at: 50_600, act: { kind: 'clients', names: [] } },
    { at: 54_500, act: { kind: 'conceal', path: NEW_LESSON } },
    { at: 57_500, act: { kind: 'weigh', path: NEW_LESSON, weight: 0.1 } },
  ];
  return [...beats].sort((left, right) => left.at - right.at);
};
