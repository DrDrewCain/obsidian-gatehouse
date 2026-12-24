import { describe, expect, it } from 'vitest';
import type { Handled } from '../../src/core/dispatcher';
import { sha256Hex } from '../../src/core/hash';
import { lessonText } from '../../src/core/lessons';
import type { LessonDraft } from '../../src/core/lessons';
import { isRecord } from '../../src/core/validate';
import { LIMITS } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import { CLIENT, DEFAULT_POLICY, START, codeOf, codeOfResult, createWorld, sessionOf } from './dispatcherWorld';
import type { Options, World } from './dispatcherWorld';

const NOTE = '# A\n\nalpha\n';

describe('the guard of the lessons folder', () => {
  const requestsFor = (path: string) => [
    { method: 'notes.create', params: { path: path.replace('a.md', 'new.md'), content: 'x' } },
    { method: 'notes.append', params: { path, content: 'x' } },
    { method: 'notes.insertAfterHeading', params: { path, heading: 'A', content: 'x' } },
    { method: 'notes.replace', params: { path, oldText: 'alpha', newText: 'omega' } },
    { method: 'notes.setProperty', params: { path, key: 'confirmed', value: true } },
  ];
  const world = (lessonsFolder: string | null = 'Lessons') =>
    createWorld({
      notes: { 'Lessons/a.md': NOTE, 'lessons/a.md': NOTE, 'Lessons/Sub/a.md': NOTE, 'Alias/a.md': NOTE, 'Notes/a.md': NOTE, 'Lessons more/a.md': NOTE },
      files: ['/vault/Lessons/a.md', '/vault/Lessons/Sub/a.md', '/vault/Notes/a.md', '/vault/Lessons more/a.md'],
      links: { '/vault/Alias': '/vault/Lessons' },
      lessonsFolder,
    });

  it.each(['Lessons/a.md', 'Lessons/Sub/a.md', 'lessons/a.md', 'LES\u017fONS/a.md', 'Les\u200bsons/a.md', 'Alias/a.md'].flatMap(requestsFor))(
    'refuses $method for $params.path and changes nothing',
    async ({ method, params }) => {
      const made = world();
      const before = made.vault.contents();
      expect(codeOf(await made.handle(method, params))).toBe('FORBIDDEN_PATH');
      expect(made.vault.contents()).toEqual(before);
    },
  );

  it.each(['Notes/a.md', 'Lessons more/a.md'].flatMap(requestsFor))('lets $method through for $params.path', async ({ method, params }) => {
    expect(codeOf(await world().handle(method, params))).toBeNull();
  });

  it.each(requestsFor('Lessons/a.md'))('does not refuse $method for a folder called Lessons when lessons are off', async ({ method, params }) => {
    expect(codeOf(await world(null).handle(method, params))).toBeNull();
  });

  it('follows a link when the lessons folder is itself one', async () => {
    const made = createWorld({ notes: { 'Real/a.md': NOTE }, links: { '/vault/Lessons': '/vault/Real' } });
    expect(codeOf(await made.handle('notes.append', { path: 'Real/a.md', content: 'x' }))).toBe('FORBIDDEN_PATH');
  });

  it('leaves reading and searching as they are', async () => {
    const made = world();
    expect(codeOf(await made.handle('notes.read', { path: 'Lessons/a.md' }))).toBeNull();
    expect((await made.handle('notes.search', { query: 'alpha', folder: 'Lessons/Sub' })).outcome).toMatchObject({ ok: true, value: { matches: [{ path: 'Lessons/Sub/a.md' }] } });
  });
});

const START_ISO = new Date(START).toISOString();
const DAY = 86400000;

const lesson = (change: Partial<LessonDraft> = {}): string =>
  lessonText({ title: 'T', statement: 'Alpha beta gamma.', evidence: null, sources: [], level: 0, by: 'writer', session: sessionOf('writer'), created: START_ISO, ...change });

const valueOf = (handled: Handled): Record<string, unknown> => {
  if (!handled.outcome.ok) throw new Error(handled.outcome.error.message);
  if (!isRecord(handled.outcome.value)) throw new Error('The result is not an object.');
  return handled.outcome.value;
};

const listOf = (handled: Handled, key: string): readonly Record<string, unknown>[] => {
  const list = valueOf(handled)[key];
  if (!Array.isArray(list)) throw new Error(`${key} is not a list.`);
  return list.filter(isRecord);
};

const recall = (world: World, params: Record<string, unknown> = {}): Promise<Handled> => world.handle('lessons.recall', { query: 'alpha', ...params });

const recalledPaths = async (world: World, params: Record<string, unknown> = {}): Promise<readonly unknown[]> =>
  listOf(await recall(world, params), 'lessons').map((entry) => entry['path']);

const groupsOf = async (world: World, params: Record<string, unknown> = {}): Promise<readonly unknown[]> =>
  listOf(await world.handle('lessons.review', params), 'groups').map((group) => (Array.isArray(group['lessons']) ? group['lessons'].filter(isRecord).map((entry) => entry['path']) : []));

const contentOf = (world: World, path: string): string => world.vault.contents()[path] ?? '';

const REQUESTS = [
  { method: 'lessons.recall', params: { query: 'alpha' } },
  { method: 'lessons.remember', params: { title: 'New', statement: 'S' } },
  { method: 'lessons.mark', params: { path: 'Lessons/a.md', verdict: 'helped' } },
  { method: 'lessons.review', params: {} },
];

describe('the four lesson methods', () => {
  it.each(REQUESTS)('$method is NOT_FOUND when lessons are off', async ({ method, params }) => {
    const world = createWorld({ notes: { 'Lessons/a.md': lesson() }, lessonsFolder: null });
    expect((await world.handle(method, params)).outcome).toEqual(err({ code: 'NOT_FOUND', message: 'Lessons are switched off.' }));
  });

  it.each(REQUESTS)('$method keeps to the level', async ({ method, params }) => {
    const world = createWorld({ notes: { 'Lessons/a.md': lesson() }, level: 'read' });
    const changes = method === 'lessons.remember' || method === 'lessons.mark';
    expect(codeOf(await world.handle(method, params))).toBe(changes ? 'LEVEL_TOO_LOW' : null);
    world.state.level = 'edit';
    expect(codeOf(await world.handle(method, params))).toBeNull();
  });

  it('raise their events with the path of the lesson where there is one', async () => {
    const world = createWorld({ notes: { 'Lessons/a.md': lesson() } });
    for (const { method, params } of REQUESTS) await world.handle(method, params);
    expect(world.events.map(({ kind, method, path }) => [kind, method, path])).toEqual(
      [['lessons.recall', null], ['lessons.remember', 'Lessons/New.md'], ['lessons.mark', 'Lessons/a.md'], ['lessons.review', null]].flatMap(([method, path]) => [
        ['request', method, path],
        ['result', method, path],
      ]),
    );
  });
});

describe('a session', () => {
  it('is in no live event and in no summary of a change', async () => {
    const world = createWorld({ notes: { 'Lessons/a.md': lesson(), 'Notes/a.md': NOTE } });
    const asker = { name: 'reader', session: '5e5510a1b2c3' };
    const results = [
      await world.handle('notes.append', { path: 'Notes/a.md', content: 'x' }, asker),
      await world.handle('lessons.remember', { title: 'New', statement: 'S' }, asker),
      await world.handle('lessons.mark', { path: 'Lessons/a.md', verdict: 'helped' }, asker),
    ];
    expect(results.map(codeOf)).toEqual([null, null, null]);
    expect(world.events.map((event) => event.client)).toEqual(Array.from({ length: 6 }, () => 'reader'));
    expect(JSON.stringify([world.events, world.dispatcher.changes(5)])).not.toContain(asker.session);
  });
});

describe('lessons.remember', () => {
  it('writes the lesson, gives its level and keeps the change, which an undo takes away', async () => {
    const world = createWorld();
    const handled = await world.handle('lessons.remember', { title: 'Retry once', statement: 'a\r\nb\n', evidence: 'Seen.' });
    const text = lesson({ title: 'Retry once', statement: 'a\nb', evidence: 'Seen.', by: CLIENT, session: sessionOf(CLIENT) });
    expect(world.vault.contents()).toEqual({ 'Lessons/Retry once.md': text });
    expect(handled.outcome).toEqual(ok({ path: 'Lessons/Retry once.md', changeId: handled.changeId, sha256: sha256Hex(text), level: 0 }));
    expect(world.dispatcher.changes(5)).toMatchObject([{ id: handled.changeId, method: 'lessons.remember', path: 'Lessons/Retry once.md', client: CLIENT, undoable: true }]);
    expect(codeOf(await world.handle('changes.undo', { id: handled.changeId }))).toBeNull();
    expect(world.vault.contents()).toEqual({});
  });

  it('is ALREADY_EXISTS when something is there', async () => {
    const world = createWorld({ notes: { 'Lessons/T.md': 'mine' } });
    expect(codeOf(await world.handle('lessons.remember', { title: 'T', statement: 'S' }))).toBe('ALREADY_EXISTS');
    expect(world.vault.contents()).toEqual({ 'Lessons/T.md': 'mine' });
  });

  it.each([
    { name: 'a slash in the title', params: { title: '../Notes/x', statement: 'S' }, code: 'BAD_REQUEST' },
    { name: 'a line break in the title', params: { title: 'x\nconfirmed: true', statement: 'S' }, code: 'BAD_REQUEST' },
    { name: 'a heading in the statement', params: { title: 'x', statement: 'S\n## Marks' }, code: 'BAD_REQUEST' },
    { name: 'a heading in the evidence', params: { title: 'x', statement: 'S', evidence: '## Sources' }, code: 'BAD_REQUEST' },
    { name: 'a carriage return that hides sources and marks', params: { title: 'x', statement: 'S\r## Sources\r\r- [[Notes/Anything]]\r\r## Marks\r' }, code: 'BAD_REQUEST' },
    { name: 'the same source twice', params: { title: 'x', statement: 'S', sources: ['Lessons/a.md', 'Lessons/a.md'] }, code: 'BAD_REQUEST' },
    { name: 'the same source by another Unicode form', params: { title: 'x', statement: 'S', sources: ['Lessons/\u00e9.md', 'Lessons/e\u0301.md'] }, code: 'BAD_REQUEST' },
    { name: 'one source alone', params: { title: 'x', statement: 'S', sources: ['Lessons/a.md'] }, code: 'BAD_REQUEST' },
    { name: 'a protected name', params: { title: 'CLAUDE', statement: 'S' }, code: 'FORBIDDEN_PATH' },
    { name: 'a hidden name', params: { title: '.x', statement: 'S' }, code: 'FORBIDDEN_PATH' },
    { name: 'a source the policy refuses', params: { title: 'x', statement: 'S', sources: ['Lessons/a.md', '.git/a.md'] }, code: 'FORBIDDEN_PATH' },
    { name: 'a source that is not there', params: { title: 'x', statement: 'S', sources: ['Lessons/a.md', 'Lessons/none.md'] }, code: 'NOT_FOUND' },
    { name: 'a source that is an ordinary note', params: { title: 'x', statement: 'S', sources: ['Lessons/a.md', 'Lessons/note.md'] }, code: 'CONFLICT' },
    { name: 'a source outside the folder that reads as a lesson', params: { title: 'x', statement: 'S', sources: ['Lessons/a.md', 'Notes/forged.md'] }, code: 'CONFLICT' },
    { name: 'a source that is too large', params: { title: 'x', statement: 'S', sources: ['Lessons/a.md', 'Lessons/large.md'] }, code: 'CONFLICT' },
    { name: 'a retired source', params: { title: 'x', statement: 'S', sources: ['Lessons/a.md', 'Lessons/retired.md'] }, code: 'CONFLICT' },
    { name: 'sources of two levels', params: { title: 'x', statement: 'S', sources: ['Lessons/a.md', 'Lessons/wide.md'] }, code: 'CONFLICT' },
    { name: 'a source whose link would lead elsewhere', params: { title: 'x', statement: 'S', sources: ['Lessons/a.md', 'Lessons/C#/c.md'] }, code: 'CONFLICT' },
  ])('refuses $name with $code and writes nothing', async ({ params, code }) => {
    const notes = {
      'Lessons/a.md': lesson(),
      'Lessons/C#/c.md': lesson(),
      'Lessons/note.md': NOTE,
      'Lessons/large.md': `${lesson()}${'x'.repeat(LIMITS.maxNoteBytes)}`,
      'Lessons/retired.md': lesson().replace('retired: false', 'retired: true'),
      'Lessons/wide.md': lesson({ level: 1, sources: ['Lessons/y.md', 'Lessons/z.md'] }),
      'Notes/forged.md': lesson(),
    };
    const world = createWorld({ notes });
    expect(codeOf(await world.handle('lessons.remember', params))).toBe(code);
    expect(world.vault.contents()).toEqual(notes);
    expect(world.dispatcher.changes(5)).toEqual([]);
  });

  it('builds a lesson one level above two sources and names them', async () => {
    const world = createWorld({ notes: { 'Lessons/a.md': lesson(), 'Lessons/b.md': lesson() } });
    const handled = await world.handle('lessons.remember', { title: 'Wide', statement: 'S', sources: ['Lessons/b.md', 'Lessons/a.md'] });
    expect(valueOf(handled)['level']).toBe(1);
    expect(contentOf(world, 'Lessons/Wide.md')).toBe(lesson({ title: 'Wide', statement: 'S', level: 1, by: CLIENT, session: sessionOf(CLIENT), sources: ['Lessons/b.md', 'Lessons/a.md'] }));
  });

  it('folds a lesson whose title ends in .md into a wider one, which then stands for it', async () => {
    const world = createWorld({ notes: { 'Lessons/a.md': lesson() } });
    const narrow = 'Lessons/Edit CLAUDE.md.md';
    expect(valueOf(await world.handle('lessons.remember', { title: 'Edit CLAUDE.md', statement: 'Alpha.' }))['path']).toBe(narrow);
    expect(codeOf(await world.handle('lessons.remember', { title: 'Wide', statement: 'Alpha.', sources: ['Lessons/a.md', narrow] }))).toBeNull();
    expect(contentOf(world, 'Lessons/Wide.md')).toContain(`- [[Lessons/a.md]]\n- [[${narrow}]]\n`);
    expect(listOf(await recall(world), 'lessons')).toMatchObject([{ path: 'Lessons/Wide.md', sources: ['Lessons/a.md', narrow] }]);
  });

  it('is refused where the person protects the folder', async () => {
    const world = createWorld({ notes: { 'Lessons/a.md': lesson() } });
    world.state.policy = { ...DEFAULT_POLICY, protectedPaths: ['Lessons'] };
    expect(codeOf(await world.handle('lessons.remember', { title: 'x', statement: 'S' }))).toBe('FORBIDDEN_PATH');
    expect(codeOf(await world.handle('lessons.mark', { path: 'Lessons/a.md', verdict: 'wrong' }))).toBe('FORBIDDEN_PATH');
  });
});

describe('lessons.mark', () => {
  const PATH = 'Lessons/a.md';
  const mark = (world: World, client: string, verdict = 'helped', change: Record<string, unknown> = {}): Promise<Handled> =>
    world.handle('lessons.mark', { path: PATH, verdict, ...change }, client);

  it('makes one change, gives the counts, and an undo puts the earlier text back', async () => {
    const before = lesson().replace('confirmed: false', 'confirmed: true');
    const world = createWorld({ notes: { [PATH]: before } });
    const handled = await mark(world, 'reader', 'helped', { note: 'saved time' });
    const after = `${before.replace('helped: 0', 'helped: 1').replace(`created: "${START_ISO}"\n`, `created: "${START_ISO}"\nhelped_at: "${START_ISO}"\n`)}\n## Marks\n\n- ${START_ISO} reader ${sessionOf('reader')} helped: saved time\n`;
    expect(contentOf(world, PATH)).toBe(after);
    expect(handled.outcome).toEqual(ok({ path: PATH, changeId: handled.changeId, sha256: sha256Hex(after), helped: 1, wrong: 0, retired: false }));
    expect(world.dispatcher.changes(5)).toMatchObject([{ method: 'lessons.mark', path: PATH, client: 'reader' }]);
    expect(codeOf(await world.handle('changes.undo', { id: handled.changeId }, 'reader'))).toBeNull();
    expect(contentOf(world, PATH)).toBe(before);
  });

  it('retires the lesson at the third wrong', async () => {
    const world = createWorld({ notes: { [PATH]: lesson() } });
    const retired: unknown[] = [];
    for (const client of ['a', 'b', 'c']) retired.push(valueOf(await mark(world, client, 'wrong'))['retired']);
    expect(retired).toEqual([false, false, true]);
    expect(await recalledPaths(world)).toEqual([]);
  });

  it('takes helped once from each later session of the program that wrote the lesson', async () => {
    const world = createWorld();
    const session = (id: string) => ({ name: 'agent', session: id.repeat(12) });
    const helped = (id: string): Promise<Handled> => world.handle('lessons.mark', { path: PATH, verdict: 'helped' }, session(id));
    await world.handle('lessons.remember', { title: 'a', statement: 'S' }, session('1'));
    expect([await helped('1'), await helped('2'), await helped('3'), await helped('2')].map(codeOf)).toEqual(['CONFLICT', null, null, 'CONFLICT']);
    expect(contentOf(world, PATH)).toContain('helped: 2\n');
  });

  it('is CONFLICT for a second mark and for helped from the writer, and takes wrong from the writer', async () => {
    const world = createWorld({ notes: { [PATH]: lesson() } });
    expect(codeOf(await mark(world, 'writer'))).toBe('CONFLICT');
    expect(codeOf(await mark(world, 'writer', 'wrong'))).toBeNull();
    expect(codeOf(await mark(world, 'writer', 'wrong'))).toBe('CONFLICT');
    expect(world.dispatcher.changes(5)).toHaveLength(1);
  });

  it.each([
    { name: 'a path outside the folder', change: { path: 'Notes/forged.md' }, code: 'FORBIDDEN_PATH' },
    { name: 'a folder whose name begins the same', change: { path: 'Lessons more/a.md' }, code: 'FORBIDDEN_PATH' },
    { name: 'a hidden path', change: { path: 'Lessons/.a.md' }, code: 'FORBIDDEN_PATH' },
    { name: 'a note that is not there', change: { path: 'Lessons/none.md' }, code: 'NOT_FOUND' },
    { name: 'a note that is not a lesson', change: { path: 'Lessons/note.md' }, code: 'CONFLICT' },
    { name: 'a line break in the note', change: { note: 'x\n- 2026 other wrong' }, code: 'BAD_REQUEST' },
    { name: 'a heading as the note', change: { note: '# x' }, code: 'BAD_REQUEST' },
  ])('refuses $name with $code and changes nothing', async ({ change, code }) => {
    const notes = { [PATH]: lesson(), 'Lessons/note.md': NOTE, 'Notes/forged.md': lesson(), 'Lessons more/a.md': lesson() };
    const world = createWorld({ notes });
    expect(codeOf(await mark(world, 'reader', 'helped', change))).toBe(code);
    expect(world.vault.contents()).toEqual(notes);
  });
});

describe('an undo inside the lessons folder', () => {
  const PATH = 'Lessons/a.md';
  const FIRST = { name: 'agent', session: '111111111111' };
  const LATER = { name: 'agent', session: '222222222222' };
  const FORGED = lesson().replace('helped: 0', 'helped: 9').replace('confirmed: false', 'confirmed: true');
  const undo = async (world: World, change: Handled, asker = FIRST): Promise<string | null> => codeOf(await world.handle('changes.undo', { id: change.changeId }, asker));

  it.each([
    { name: 'as it is spelled', folder: 'Lessons' },
    { name: 'in another case', folder: 'lessons' },
  ])('is refused for a change of another method made before the folder was set, $name', async ({ folder }) => {
    const world = createWorld({ notes: { [PATH]: FORGED }, lessonsFolder: 'Elsewhere' });
    const replaced = await world.handle('notes.replace', { path: PATH, oldText: 'helped: 9\nwrong: 0\nconfirmed: true', newText: 'helped: 0\nwrong: 0\nconfirmed: false' }, FIRST);
    expect(contentOf(world, PATH)).toBe(lesson());
    world.state.lessonsFolder = folder;
    expect(await undo(world, replaced)).toBe('FORBIDDEN_PATH');
    expect(contentOf(world, PATH)).toBe(lesson());
    expect(codeOfResult(await world.dispatcher.undoLatest())).toBeNull();
    expect(contentOf(world, PATH)).toBe(FORGED);
  });

  it('is refused for a change reached through a link to the folder', async () => {
    const world = createWorld({ notes: { 'Alias/a.md': FORGED }, files: ['/vault/Lessons/a.md'], links: { '/vault/Alias': '/vault/Lessons' }, lessonsFolder: null });
    const replaced = await world.handle('notes.replace', { path: 'Alias/a.md', oldText: 'helped: 9', newText: 'helped: 0' }, FIRST);
    world.state.lessonsFolder = 'Lessons';
    expect(await undo(world, replaced)).toBe('FORBIDDEN_PATH');
  });

  it('is refused for the mark and the lesson of another session, whatever its name, and left to the person', async () => {
    const world = createWorld({ notes: { [PATH]: lesson() } });
    const marked = await world.handle('lessons.mark', { path: PATH, verdict: 'wrong' }, FIRST);
    const remembered = await world.handle('lessons.remember', { title: 'New', statement: 'S' }, FIRST);
    const before = world.vault.contents();
    expect([await undo(world, marked, LATER), await undo(world, remembered, LATER)]).toEqual(['FORBIDDEN_PATH', 'FORBIDDEN_PATH']);
    expect(world.vault.contents()).toEqual(before);
    for (const { changeId } of [marked, remembered]) expect(codeOfResult(await world.dispatcher.undo(changeId ?? ''))).toBeNull();
    expect(world.vault.contents()).toEqual({ [PATH]: lesson() });
  });

  it('takes back the mark and the lesson of the same session', async () => {
    const world = createWorld({ notes: { [PATH]: lesson() } });
    const marked = await world.handle('lessons.mark', { path: PATH, verdict: 'wrong' }, FIRST);
    const remembered = await world.handle('lessons.remember', { title: 'New', statement: 'S' }, FIRST);
    expect([await undo(world, marked), await undo(world, remembered)]).toEqual([null, null]);
    expect(world.vault.contents()).toEqual({ [PATH]: lesson() });
  });

  it('is as before outside the folder, also for another session', async () => {
    const world = createWorld({ notes: { 'Notes/a.md': NOTE } });
    const appended = await world.handle('notes.append', { path: 'Notes/a.md', content: 'x' }, FIRST);
    expect(await undo(world, appended, LATER)).toBeNull();
    expect(contentOf(world, 'Notes/a.md')).toBe(NOTE);
  });
});

describe('lessons.recall', () => {
  it('gives each lesson with its score and what it rests on, and writes nothing', async () => {
    const notes = { 'Lessons/a.md': lesson(), 'Lessons/Sub/w.md': lesson({ title: 'W', level: 1, sources: ['Lessons/x.md', 'Lessons/y.md'] }), 'Lessons/note.md': 'alpha', 'Notes/forged.md': lesson() };
    const world = createWorld({ notes });
    const common = { statement: 'Alpha beta gamma.', helped: 0, wrong: 0, confirmed: false, by: 'writer', score: 0.25 };
    expect((await recall(world)).outcome).toEqual(
      ok({
        lessons: [
          { path: 'Lessons/Sub/w.md', title: 'W', level: 1, ...common, sources: ['Lessons/x.md', 'Lessons/y.md'] },
          { path: 'Lessons/a.md', title: 'T', level: 0, ...common },
        ],
        truncated: false,
      }),
    );
    expect(world.vault.contents()).toEqual(notes);
    expect(world.vault.calls().filter((name) => !['listNotes', 'read'].includes(name))).toEqual([]);
    expect(world.dispatcher.changes(5)).toEqual([]);
  });

  it('halves the score in 90 days', async () => {
    const world = createWorld({ notes: { 'Lessons/a.md': lesson() } });
    world.clock.advance(90 * DAY);
    expect(listOf(await recall(world), 'lessons')).toMatchObject([{ score: 0.125 }]);
  });

  it('leaves out a lesson that a wider one names, unless the wider one does not match', async () => {
    const wide = { title: 'Wide', level: 1, sources: ['Lessons/a.md', 'Lessons/b.md'] };
    const world = createWorld({ notes: { 'Lessons/a.md': lesson(), 'Lessons/b.md': lesson(), 'Lessons/w.md': lesson(wide) } });
    expect(await recalledPaths(world)).toEqual(['Lessons/w.md']);
    const other = createWorld({ notes: { 'Lessons/a.md': lesson(), 'Lessons/b.md': lesson(), 'Lessons/w.md': lesson({ ...wide, statement: 'Else.' }) } });
    expect(await recalledPaths(other)).toEqual(['Lessons/a.md', 'Lessons/b.md']);
  });

  it('gives five by default and as many as the limit says', async () => {
    const world = createWorld({ notes: Object.fromEntries(Array.from({ length: 8 }, (_entry, index) => [`Lessons/${index}.md`, lesson()])) });
    expect(await recalledPaths(world)).toHaveLength(5);
    expect(await recalledPaths(world, { limit: 7 })).toHaveLength(7);
  });

  it('skips a lesson the policy refuses', async () => {
    const options: Options = { notes: { 'Lessons/a.md': lesson(), 'Lessons/.b.md': lesson(), 'Lessons/Out/c.md': lesson() }, files: [], links: { '/vault/Lessons/Out': '/elsewhere' } };
    expect(await recalledPaths(createWorld(options))).toEqual(['Lessons/a.md']);
  });

  it.each(['lessons.recall', 'lessons.review'])('stops %s after 2,000 ms and says so', async (method) => {
    const world = createWorld({ notes: { 'Lessons/a.md': lesson(), 'Lessons/b.md': lesson(), 'Lessons/c.md': lesson() }, readMs: 1000 });
    const handled = await world.handle(method, method === 'lessons.recall' ? { query: 'alpha' } : {});
    expect(valueOf(handled)['truncated']).toBe(true);
    expect(world.vault.calls().filter((name) => name === 'read')).toHaveLength(2);
  });

  it.each([
    { count: LIMITS.lessonMaxNotes, truncated: false },
    { count: LIMITS.lessonMaxNotes + 1, truncated: true },
  ])('gives truncated $truncated over $count notes', async ({ count, truncated }) => {
    const world = createWorld({ notes: Object.fromEntries(Array.from({ length: count }, (_entry, index) => [`Lessons/${index}.md`, 'x'])), files: [] });
    expect(valueOf(await recall(world))).toEqual({ lessons: [], truncated });
    expect(world.vault.calls().filter((name) => name === 'read')).toHaveLength(LIMITS.lessonMaxNotes);
  });
});

describe('lessons.review', () => {
  it('groups three alike lessons and leaves a fourth out, the same each time', async () => {
    const notes = { 'Lessons/a.md': lesson(), 'Lessons/b.md': lesson(), 'Lessons/c.md': lesson(), 'Lessons/d.md': lesson({ title: 'Other', statement: 'Nothing shared.' }) };
    const world = createWorld({ notes });
    const entry = (path: string) => ({ path, title: 'T', statement: 'Alpha beta gamma.' });
    const expected = ok({ groups: [{ lessons: ['Lessons/a.md', 'Lessons/b.md', 'Lessons/c.md'].map(entry) }], nextLevel: 1, truncated: false });
    expect((await world.handle('lessons.review', {})).outcome).toEqual(expected);
    expect((await world.handle('lessons.review', {})).outcome).toEqual(expected);
    expect(world.vault.contents()).toEqual(notes);
  });

  it('takes no lesson that is retired, named by a wider one or of another level', async () => {
    const wide = { level: 1, sources: ['Lessons/a.md', 'Lessons/b.md'] };
    const world = createWorld({
      notes: {
        'Lessons/a.md': lesson(),
        'Lessons/b.md': lesson(),
        'Lessons/c.md': lesson(),
        'Lessons/d.md': lesson(),
        'Lessons/r.md': lesson().replace('retired: false', 'retired: true'),
        'Lessons/w1.md': lesson(wide),
        'Lessons/w2.md': lesson(wide),
      },
    });
    expect(await groupsOf(world)).toEqual([['Lessons/c.md', 'Lessons/d.md']]);
    expect(await groupsOf(world, { level: 1 })).toEqual([['Lessons/w1.md', 'Lessons/w2.md']]);
    expect(valueOf(await world.handle('lessons.review', { level: 8 }))).toEqual({ groups: [], nextLevel: 9, truncated: false });
  });

  it('gives three groups by default and never more than eight in one', async () => {
    const words = ['alpha', 'bravo', 'charlie', 'delta', 'echoes'];
    const notes = words.flatMap((word) => Array.from({ length: word === 'alpha' ? 9 : 2 }, (_entry, index): readonly [string, string] => [`Lessons/${word}${index}.md`, lesson({ statement: word })]));
    const world = createWorld({ notes: Object.fromEntries(notes) });
    const groups = await groupsOf(world);
    expect(groups.map((group) => (Array.isArray(group) ? group.length : 0))).toEqual([8, 2, 2]);
    expect(await groupsOf(world, { limit: 10 })).toHaveLength(5);
  });
});
