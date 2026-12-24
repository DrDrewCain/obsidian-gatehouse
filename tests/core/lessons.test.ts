import { describe, expect, it } from 'vitest';
import {
  alike,
  bestLessons,
  draftRefusal,
  groupLessons,
  lessonText,
  linksBack,
  markLesson as markParsed,
  matchLesson,
  nextLevelOf,
  noteRefusal,
  parseLesson,
  tidyText,
  trackRecordOf,
  wordsOf,
} from '../../src/core/lessons';
import type { Lesson, LessonDraft, LessonMark, ReviewCandidate, ScoredLesson } from '../../src/core/lessons';
import { LIMITS, SESSION_ID_LENGTH } from '../../src/shared/protocol';
import type { BridgeError } from '../../src/shared/protocol';
import { err, ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';

const CREATED = '2026-01-02T03:04:05.000Z';
const NOW = Date.parse(CREATED);
const DAY = 86400000;
const PATH = 'Lessons/Retry once.md';
const WRITER = 'aaaaaaaaaaaa';
const READER = 'bbbbbbbbbbbb';
const OTHER = 'cccccccccccc';
const AWKWARD_NAME = 'a "b": c #d';

const markLesson = (text: string, by: LessonMark): ReturnType<typeof markParsed> => markParsed(text, parseLesson(PATH, text), by);

const draft = (change: Partial<LessonDraft> = {}): LessonDraft => ({
  title: 'Retry once',
  statement: 'A flaky call works the second time.',
  evidence: null,
  sources: [],
  level: 0,
  by: 'writer',
  session: WRITER,
  created: CREATED,
  ...change,
});

const parsed = (text: string, path = PATH): Lesson => {
  const lesson = parseLesson(path, text);
  if (lesson === null) throw new Error('The text is not a lesson.');
  return lesson;
};

const mark = (change: Partial<LessonMark> = {}): LessonMark => ({ client: 'reader', session: READER, verdict: 'helped', note: null, time: CREATED, ...change });

const marked = (text: string, change: Partial<LessonMark> = {}): string => {
  const result = markLesson(text, mark(change));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const sessionOf = (count: number): string => String(count).padStart(12, '0');

const codeOf = (result: Result<unknown, BridgeError>): string | null => (result.ok ? null : result.error.code);

const block = (...lines: readonly string[]): string => `---\n${lines.join('\n')}\n---\n# T\n\nS\n`;

describe('the text of a new lesson', () => {
  it('is exactly the block, the title and the statement', () => {
    expect(lessonText(draft())).toBe(
      `---\ngatehouse: lesson\nlevel: 0\nhelped: 0\nwrong: 0\nconfirmed: false\nretired: false\nby: "writer"\nsession: "${WRITER}"\ncreated: "${CREATED}"\n---\n# Retry once\n\nA flaky call works the second time.\n`,
    );
  });

  it('adds the evidence and then the sources, in the order given', () => {
    const text = lessonText(draft({ level: 1, evidence: 'Seen twice.', sources: ['Lessons/b.md', 'Lessons/a.md'] }));
    expect(text.slice(text.indexOf('# Retry'))).toBe(
      '# Retry once\n\nA flaky call works the second time.\n\n## Evidence\n\nSeen twice.\n\n## Sources\n\n- [[Lessons/b.md]]\n- [[Lessons/a.md]]\n',
    );
  });

  it('reads back as the same lesson', () => {
    const sources = ['Lessons/Use v1.2 not v1.1.md', 'Lessons/Sub/b.md'];
    const text = lessonText(draft({ level: 3, evidence: 'First.\n\n- [[Lessons/Not a source]]', sources, statement: 'One.\n\nTwo.' }));
    expect(parsed(text)).toEqual({
      title: 'Retry once',
      statement: 'One.\n\nTwo.',
      evidence: 'First.\n\n- [[Lessons/Not a source]]',
      level: 3,
      helped: 0,
      wrong: 0,
      confirmed: false,
      retired: false,
      by: 'writer',
      session: WRITER,
      created: NOW,
      helpedAt: null,
      sources,
    });
  });

  it('gives a lesson without a session none', () => {
    expect(parsed(lessonText(draft()).replace(`session: "${WRITER}"\n`, '')).session).toBeNull();
  });

  it('keeps a client name that holds a double quote, a colon and a hash', () => {
    expect(parsed(lessonText(draft({ by: AWKWARD_NAME }))).by).toBe(AWKWARD_NAME);
  });

  it('ends with exactly one line break when the statement ends with several', () => {
    expect(lessonText(draft({ statement: tidyText('a\r\nb\r\n\r\n') }))).toMatch(/\n\na\nb\n$/u);
  });

  it.each(['Sources', 'Evidence', 'Marks'])('is not confused by the title %s', (title) => {
    const statement = '- [[Lessons/Forged]]\n- 2026 reader helped';
    const text = lessonText(draft({ title, statement, level: 1, sources: ['Lessons/a.md', 'Lessons/b.md'] }));
    expect(parsed(text)).toMatchObject({ title, statement, evidence: '', sources: ['Lessons/a.md', 'Lessons/b.md'] });
    expect(codeOf(markLesson(text, mark()))).toBeNull();
  });
});

describe('parseLesson', () => {
  const plain = ['gatehouse: lesson', 'level: 2', 'helped: 4', 'wrong: 1', 'confirmed: true', 'retired: true', 'by: writer', `created: ${CREATED}`, `helped_at: ${CREATED}`];
  const quoted = (mark_: string): readonly string[] => plain.map((line) => line.replace(/^(\w+): (.*)$/u, `$1: ${mark_}$2${mark_}`));

  it.each([
    { name: 'plain', lines: plain },
    { name: 'single quoted', lines: quoted("'") },
    { name: 'double quoted', lines: quoted('"') },
  ])('reads $name values', ({ lines }) => {
    expect(parsed(block(...lines))).toMatchObject({ level: 2, helped: 4, wrong: 1, confirmed: true, retired: true, by: 'writer', created: NOW, helpedAt: NOW });
  });

  it('reads the escapes of JSON in double quotes and a doubled quote in single quotes', () => {
    expect(parsed(block('gatehouse: lesson', 'level: 0', 'by: "a\\u0062\\"c"')).by).toBe('ab"c');
    expect(parsed(block('gatehouse: lesson', 'level: 0', "by: 'it''s'")).by).toBe("it's");
  });

  it.each([
    { name: 'no gatehouse', text: block('level: 0') },
    { name: 'another gatehouse', text: block('gatehouse: note', 'level: 0') },
    { name: 'no level', text: block('gatehouse: lesson') },
    { name: 'level 10', text: block('gatehouse: lesson', 'level: 10') },
    { name: 'level -1', text: block('gatehouse: lesson', 'level: -1') },
    { name: 'level 1.5', text: block('gatehouse: lesson', 'level: 1.5') },
    { name: 'no block', text: '# T\n\ngatehouse: lesson\nlevel: 0\n' },
    { name: 'a block that is not closed', text: '---\ngatehouse: lesson\nlevel: 0\n' },
    { name: 'a block after an empty line', text: `\n${block('gatehouse: lesson', 'level: 0')}` },
    { name: 'a property nested in another', text: block('mine:', '  gatehouse: lesson', '  level: 0') },
    { name: 'nothing', text: '' },
  ])('gives nothing for $name', ({ text }) => {
    expect(parseLesson(PATH, text)).toBeNull();
  });

  it('ignores the properties of the person, also those nested under one', () => {
    expect(parsed(block('tags:', '  - x', '  helped: 7', 'gatehouse: lesson', 'my key: 3', 'level: 0', '# note', 'helped: 2'))).toMatchObject({ level: 0, helped: 2 });
  });

  it('reads a value it cannot use as nothing', () => {
    expect(parsed(block('gatehouse: lesson', 'level: 0', 'helped: many', 'wrong: -2', 'confirmed: yes', 'retired: 1', 'by: "broken', 'created: soon', 'helped_at: 1'))).toMatchObject({
      helped: 0,
      wrong: 0,
      confirmed: false,
      retired: false,
      by: null,
      created: null,
      helpedAt: null,
    });
  });

  it.each(['2026-01-02', '2026-01-02T03:04', '2026-01-02T03:04:05+01:00'])('reads the time %s, as an editor may write it', (time) => {
    expect(parsed(block('gatehouse: lesson', 'level: 0', `created: ${time}`)).created).toBe(Date.parse(time));
  });

  it('takes the name of the file for a title when there is no heading', () => {
    const lesson = parsed('---\ngatehouse: lesson\nlevel: 0\n---\n\nJust text.\n\n', 'Lessons/Sub/My lesson.md');
    expect([lesson.title, lesson.statement]).toEqual(['My lesson', 'Just text.']);
  });

  it('reads a note with CRLF line breaks', () => {
    const text = lessonText(draft({ level: 1, evidence: 'E', sources: ['Lessons/a.md', 'Lessons/b.md'] }));
    expect(parsed(text.replaceAll('\n', '\r\n'))).toEqual(parsed(text));
  });

  it('reads sources from list lines under Sources only, without an alias or a heading', () => {
    const text = `${block('gatehouse: lesson', 'level: 1')}\n## Sources\n\nSee [[Lessons/no]].\n- [[Lessons/a|A]] and [[Lessons/b#Part]]\n* [[Lessons/c.md]]\n- [[Lessons/v1.2]]\n- [[Lessons/d.md.md]]\n- [[Lessons/e.canvas]]\n- [[Lessons/f.base]]\n- [[ ]]\n\n## Marks\n\n- [[Lessons/no]]\n`;
    expect(parsed(text).sources).toEqual(['Lessons/a.md', 'Lessons/b.md', 'Lessons/c.md', 'Lessons/v1.2.md', 'Lessons/d.md.md', 'Lessons/e.canvas', 'Lessons/f.base']);
    expect(parsed(text.replace('level: 1', 'level: 0')).sources).toEqual([]);
  });
});

describe('a lesson the person rewrote', () => {
  const HEAD = '---\ngatehouse: lesson\nlevel: 1\n---\n';

  it.each([
    { name: 'the title line is gone', body: 'Alpha.\n\n## Marks\n', title: 'Retry once', statement: 'Alpha.' },
    { name: 'a title stands only after a second level heading', body: 'Alpha.\n\n## Evidence\n\nE\n\n# Late\n\nx\n', title: 'Retry once', statement: 'Alpha.' },
    { name: 'a third level heading stands before the title', body: '### Aside\n\n# T\n\nAlpha.\n', title: 'T', statement: 'Alpha.' },
    { name: 'the first heading is of the third level', body: 'Alpha.\n\n### Marks\n\nx\n', title: 'Retry once', statement: 'Alpha.' },
  ])('has the right title when $name', ({ body, title, statement }) => {
    expect(parsed(`${HEAD}${body}`)).toMatchObject({ title, statement });
  });

  it('has its evidence and sources under second level headings only, the first of each', () => {
    const body = '# T\n\nS\n\n### Evidence\n\nno\n\n## Evidence\n\nyes\n\n### Sources\n\n- [[Lessons/no]]\n\n## Sources\n\n- [[Lessons/a]]\n\n# Evidence\n\nno\n\n## Sources\n\n- [[Lessons/no]]\n';
    expect(parsed(`${HEAD}${body}`)).toMatchObject({ evidence: 'yes\n\n### Sources\n\n- [[Lessons/no]]', sources: ['Lessons/a.md'] });
  });

  it('keeps its statement when a mark is added to a note without its title line', () => {
    const text = `${HEAD}Alpha.\n`;
    const once = marked(text, { note: 'my words' });
    expect(parsed(once)).toMatchObject({ title: 'Retry once', statement: 'Alpha.', helped: 1 });
    expect(codeOf(markLesson(once, mark()))).toBe('CONFLICT');
  });

  it('takes no mark into a third level heading inside its evidence', () => {
    const text = `${HEAD}# T\n\nS\n\n## Evidence\n\nE\n\n### Marks\n\nmine\n`;
    const once = marked(text);
    expect(parsed(once).evidence).toBe(parsed(text).evidence);
    expect(once.endsWith(`mine\n\n## Marks\n\n- ${CREATED} reader ${READER} helped\n`)).toBe(true);
  });

  it.each(['helped: 1 # c', 'helped: many', 'helped:', 'helped: -1', 'helped: 1.5', 'helped: "1', 'helped: 99999999999999999999', 'helped : 4', 'helped:4', '"helped": 4', "'helped': 4", 'wrong: 2 # c', 'wrong: [1]', 'wrong : 1'])(
    'reads the count %j as 0 and takes no mark',
    (line) => {
      const text = `---\ngatehouse: lesson\nlevel: 1\n${line}\n---\n# T\n\nS\n`;
      expect(parsed(text)).toMatchObject({ helped: 0, wrong: 0 });
      const expected = err({ code: 'CONFLICT', message: "This lesson's counts cannot be read." });
      expect([markLesson(text, mark()), markLesson(text, mark({ verdict: 'wrong' }))]).toEqual([expected, expected]);
    },
  );

  it.each(['helped: 4', 'helped: "4"', "helped:   '4'  ", '  helped: many', 'Helped: many', 'helped_by: me'])('takes a mark beside %j', (line) => {
    const text = `---\ngatehouse: lesson\nlevel: 1\n${line}\n---\n# T\n\nS\n`;
    expect(parsed(marked(text)).helped).toBe(parsed(text).helped + 1);
  });

  it('keeps every part but the count through a mark, however the note was put together', () => {
    const properties = ['helped: 2', 'helped: 1 # c', 'wrong: 2', 'confirmed: true', 'retired: true', 'tags:', '  - a', 'note: |', '  wrong: 7', '', 'by: x'];
    const body = ['# T', '', 'Alpha.', '## Evidence', 'Seen.', '## Sources', '- [[Lessons/a]]', '## Marks', '### Marks', '# Marks', '## marks', '```', '---', `- ${CREATED} y ${OTHER} helped`, '## Notes', '### Sources'];
    let state = 843;
    const next = (below: number): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 0x100000000) * below);
    };
    const pick = (from: readonly string[], most: number): readonly string[] => Array.from({ length: next(most) }, () => from[next(from.length)] ?? '');
    let count = 0;
    for (let round = 0; round < 4000; round += 1) {
      const text = ['---', 'gatehouse: lesson', 'level: 1', ...pick(properties, 6), '---', ...pick(body, 12)].join(round % 5 === 0 ? '\r\n' : '\n');
      const before = parseLesson(PATH, text);
      const result = markLesson(text, mark());
      if (before === null || !result.ok) continue;
      count += 1;
      const { helpedAt: _at, ...kept } = parsed(result.value);
      const { helpedAt: _before, ...expected } = { ...before, helped: before.helped + 1 };
      expect(kept, text).toEqual(expected);
      expect(codeOf(markLesson(result.value, mark())), text).toBe('CONFLICT');
    }
    expect(count).toBeGreaterThan(1000);
  });
});

describe('draftRefusal', () => {
  const refusal = (change: Partial<LessonDraft>) => draftRefusal({ title: 'T', statement: 'S', evidence: null, ...change });

  it('lets an ordinary lesson through', () => {
    expect(refusal({ evidence: '```\n# code\n```' })).toBeNull();
  });

  it.each(['/', '\\', '\n', '\r', '\t', '\u0000', '\u0085', '\u2028', '[', ']', '|', '#', '^'])('refuses a title with %j', (character) => {
    expect(refusal({ title: `a${character}b` })?.code).toBe('BAD_REQUEST');
  });

  it.each([' ', ' a', 'a '])('refuses the title %j, which would not read back the same', (title) => {
    expect(refusal({ title })?.code).toBe('BAD_REQUEST');
  });

  it.each(['# x', 'a\n## Marks', '---\n# x\n---', '```\ncode\n```\n   # x'])('refuses the heading line in %j', (text) => {
    const expected: BridgeError = { code: 'BAD_REQUEST', message: "A lesson's text may not hold a heading line." };
    expect(refusal({ statement: text })).toEqual(expected);
    expect(refusal({ evidence: text })).toEqual(expected);
  });

  it.each(['```\ncode', 'a\n~~~'])('refuses the code block left open in %j, which would hide the parts after it', (text) => {
    expect(refusal({ statement: text })?.code).toBe('BAD_REQUEST');
    expect(refusal({ evidence: text })?.code).toBe('BAD_REQUEST');
  });

  it.each(['a\r## Sources\r\r- [[Lessons/b]]', 'a\rb', 'a\r', '\r'])('refuses the lone carriage return in %j', (text) => {
    const expected: BridgeError = { code: 'BAD_REQUEST', message: "A lesson's text may not hold a carriage return." };
    expect(refusal({ statement: text })).toEqual(expected);
    expect(refusal({ evidence: text })).toEqual(expected);
  });

  it.each([' ', '\n\n'])('refuses a text of whitespace alone', (text) => {
    expect(refusal({ statement: text })?.code).toBe('BAD_REQUEST');
    expect(refusal({ evidence: text })?.code).toBe('BAD_REQUEST');
  });
});

describe('nextLevelOf', () => {
  const at = (level: number, change: Partial<Lesson> = {}): Lesson => ({ ...parsed(lessonText(draft({ level }))), ...change });

  it('is one above the level the sources share', () => {
    expect(nextLevelOf([at(0), at(0)])).toEqual(ok(1));
    expect(nextLevelOf([at(8), at(8)])).toEqual(ok(9));
  });

  it('is a CONFLICT with its own message for each rule', () => {
    const results = [nextLevelOf([at(0), null]), nextLevelOf([at(0), at(0, { retired: true })]), nextLevelOf([at(0), at(1)]), nextLevelOf([at(9), at(9)])];
    expect(results.map(codeOf)).toEqual(['CONFLICT', 'CONFLICT', 'CONFLICT', 'CONFLICT']);
    expect(new Set(results.map((result) => (result.ok ? '' : result.error.message))).size).toBe(4);
  });
});

describe('linksBack', () => {
  it.each([
    ['Lessons/a.md', true],
    ['Lessons/v1.2.md', true],
    ['C#/a.md', false],
    ['Lessons/a.md.md', true],
    ['Lessons/a.MD', true],
    ['Lessons/a]b.md', false],
  ])('is right for %s', (path, expected) => {
    expect(linksBack(path)).toBe(expected);
  });
});

describe('markLesson', () => {
  const TEXT = lessonText(draft());

  it('raises helped, sets helped_at and adds the line under Marks, and changes no other byte', () => {
    const expected = `${TEXT.replace('helped: 0', 'helped: 1').replace(`created: "${CREATED}"\n`, `created: "${CREATED}"\nhelped_at: "2026-02-02T00:00:00.000Z"\n`)}\n## Marks\n\n- 2026-02-02T00:00:00.000Z reader ${READER} helped: saved an hour\n`;
    expect(marked(TEXT, { note: 'saved an hour', time: '2026-02-02T00:00:00.000Z' })).toBe(expected);
  });

  it('adds the next line straight after the last, with everything after it as it was', () => {
    const first = `${marked(TEXT)}\n\n## Mine\n\nkept  \n`;
    const second = marked(first, { client: 'other', session: OTHER, verdict: 'wrong' });
    expect(second).toBe(first.replace('wrong: 0', 'wrong: 1').replace(`${CREATED} reader ${READER} helped\n`, `${CREATED} reader ${READER} helped\n- ${CREATED} other ${OTHER} wrong\n`));
  });

  it('keeps CRLF line breaks, quotes, odd spacing and the properties of the person', () => {
    const text = `---\r\ntags: [a,  b]\r\ngatehouse: 'lesson'\r\nlevel: "0"\r\nconfirmed:   true\r\n---\r\n# T\r\n\r\nS`;
    expect(marked(text, { verdict: 'wrong' })).toBe(
      `---\r\ntags: [a,  b]\r\ngatehouse: 'lesson'\r\nlevel: "0"\r\nconfirmed:   true\r\nwrong: 1\r\n---\r\n# T\r\n\r\nS\r\n\r\n## Marks\r\n\r\n- ${CREATED} reader ${READER} wrong\r\n`,
    );
  });

  it('fills an empty Marks section', () => {
    expect(marked(`${TEXT}\n## Marks\n`, { verdict: 'wrong' })).toBe(`${TEXT.replace('wrong: 0', 'wrong: 1')}\n## Marks\n\n- ${CREATED} reader ${READER} wrong\n`);
  });

  it('retires a lesson at three wrong and none helped, and not at three of each', () => {
    const wrong = [1, 2, 3].reduce((text, count) => marked(text, { session: sessionOf(count), verdict: 'wrong' }), TEXT);
    expect(parsed(wrong)).toMatchObject({ wrong: 3, retired: true });
    const even = [4, 5, 6].reduce((text, count) => marked(text, { session: sessionOf(count) }), TEXT);
    const both = [1, 2, 3].reduce((text, count) => marked(text, { session: sessionOf(count), verdict: 'wrong' }), even);
    expect(parsed(both)).toMatchObject({ helped: 3, wrong: 3, retired: false });
  });

  it('refuses a second mark by the same session, whatever its verdict and name', () => {
    const message = 'This session has already marked this lesson.';
    const once = marked(TEXT, { note: 'x' });
    expect(markLesson(once, mark({ verdict: 'wrong' }))).toEqual(err({ code: 'CONFLICT', message }));
    expect(markLesson(once, mark({ client: 'other' }))).toEqual(err({ code: 'CONFLICT', message }));
  });

  it('knows a session by the length the protocol gives', () => {
    const session = 'd'.repeat(SESSION_ID_LENGTH);
    expect(codeOf(markLesson(marked(TEXT, { session }), mark({ session })))).toBe('CONFLICT');
    expect(codeOf(markLesson(TEXT, mark({ session: `${session}d` })))).toBe('CONFLICT');
  });

  it('takes a mark from a later session of the same program', () => {
    expect(parsed(marked(marked(TEXT), { session: OTHER }))).toMatchObject({ helped: 2 });
  });

  it('refuses helped from the session that wrote it and takes wrong from it', () => {
    const message = 'A session cannot mark its own lesson as having helped.';
    expect(markLesson(TEXT, mark({ session: WRITER }))).toEqual(err({ code: 'CONFLICT', message }));
    expect(codeOf(markLesson(TEXT, mark({ session: WRITER, verdict: 'wrong' })))).toBeNull();
  });

  it('takes helped from a later session of the program that wrote it, and from any for a lesson without a session', () => {
    expect(codeOf(markLesson(TEXT, mark({ client: 'writer' })))).toBeNull();
    expect(codeOf(markLesson(TEXT.replace(`session: "${WRITER}"\n`, ''), mark({ session: WRITER })))).toBeNull();
  });

  it.each([
    { name: 'the old form', line: `- ${CREATED} reader helped` },
    { name: 'the old form with a session in its note', line: `- ${CREATED} reader helped: like ${READER} helped` },
    { name: 'another session with this one in its note', line: `- ${CREATED} other ${OTHER} wrong: not ${READER} helped: no` },
    { name: 'a name that ends like a session', line: `- ${CREATED} agent ${READER} ${OTHER} helped` },
    { name: 'a longer run of digits', line: `- ${CREATED} other 0${READER} helped` },
    { name: 'no verdict', line: `- ${CREATED} other ${READER} helpful` },
  ])('does not count a line for this session: $name', ({ line }) => {
    expect(codeOf(markLesson(`${TEXT}\n## Marks\n\n${line}\n`, mark()))).toBeNull();
  });

  it.each([`- ${CREATED} two words 2 ${READER} helped`, `* ${CREATED} ${READER} helped ${READER} wrong: a: b`, `  - ${CREATED} reader ${READER} wrong  `])(
    'counts %j for this session',
    (line) => {
      expect(codeOf(markLesson(`${TEXT}\n## Marks\n\n${line}\n`, mark()))).toBe('CONFLICT');
    },
  );

  it('refuses a note that is not a lesson, and one whose open code block would hide the marks', () => {
    expect(codeOf(markLesson('# A\n', mark()))).toBe('CONFLICT');
    expect(codeOf(markLesson(`${TEXT}\n\`\`\`\nopen\n`, mark()))).toBe('CONFLICT');
  });

  it('leaves the statement, the title and the sources as they read', () => {
    const text = lessonText(draft({ level: 1, sources: ['Lessons/a.md', 'Lessons/b.md'], evidence: 'E' }));
    expect(parsed(marked(text, { note: '[[Lessons/c]]' }))).toEqual({ ...parsed(text), helped: 1, helpedAt: NOW });
  });
});

describe('noteRefusal', () => {
  it.each(['a\nb', 'a\rb', 'a\u2028b', '# x', '  ## x'])('refuses %j', (note) => {
    expect(noteRefusal(note)?.code).toBe('BAD_REQUEST');
  });

  it('lets a plain sentence through', () => {
    expect(noteRefusal('issue #4 is fixed')).toBeNull();
  });
});

describe('trackRecordOf', () => {
  it.each([
    { helped: 0, wrong: 0, confirmed: true, record: 0.5 },
    { helped: 0, wrong: 0, confirmed: false, record: 0.25 },
    { helped: 2, wrong: 0, confirmed: true, record: 0.75 },
    { helped: 2, wrong: 0, confirmed: false, record: 0.375 },
    { helped: 0, wrong: 2, confirmed: true, record: 0.25 },
  ])('is $record for $helped helped, $wrong wrong and confirmed $confirmed', ({ record, ...lesson }) => {
    expect(trackRecordOf(lesson)).toBe(record);
  });
});

describe('matchLesson', () => {
  const TERMS = ['flaky', 'call'];
  const scoreOf = (change: Partial<Lesson>, terms: readonly string[] = TERMS, mtime = NOW): number | null =>
    matchLesson({ path: PATH, mtime, lesson: { ...parsed(lessonText(draft())), ...change } }, terms, NOW)?.score ?? null;

  it.each<{ readonly name: string; readonly change: Partial<Lesson>; readonly score: number }>([
    { name: 'a fresh, unconfirmed, unmarked lesson', change: {}, score: 0.25 },
    { name: 'a confirmed one', change: { confirmed: true }, score: 0.5 },
    { name: 'one that helped once', change: { helped: 1 }, score: 0.333 },
    { name: 'one that was wrong once', change: { wrong: 1 }, score: 0.167 },
    { name: 'one of 90 days', change: { created: NOW - 90 * DAY }, score: 0.125 },
    { name: 'one of 180 days that helped today', change: { created: NOW - 180 * DAY, helpedAt: NOW }, score: 0.25 },
    { name: 'one from the future', change: { created: NOW + 90 * DAY }, score: 0.25 },
  ])('scores $name $score', ({ change, score }) => {
    expect(scoreOf(change)).toBe(score);
  });

  it('counts the share of the terms, in the title, the statement and the evidence, without regard to case', () => {
    expect(scoreOf({}, ['flaky', 'absent'])).toBe(0.125);
    expect(scoreOf({}, ['retry'])).toBe(0.25);
    expect(scoreOf({ evidence: 'SEEN' }, ['seen'])).toBe(0.25);
    expect(scoreOf({}, ['absent'])).toBeNull();
  });

  it('never gives a retired lesson', () => {
    expect(scoreOf({ retired: true })).toBeNull();
  });

  it('takes the time of the note when created cannot be read', () => {
    expect(scoreOf({ created: null }, TERMS, NOW - 90 * DAY)).toBe(0.125);
  });

  it('cuts the statement at a character boundary', () => {
    const statement = `flaky ${'x'.repeat(LIMITS.lessonStatementShown - 7)}\u{1f600}tail`;
    const found = matchLesson({ path: PATH, mtime: NOW, lesson: { ...parsed(lessonText(draft())), statement } }, ['flaky'], NOW);
    expect(found?.statement).toBe(statement.slice(0, LIMITS.lessonStatementShown - 1));
  });

  it('names the sources of a lesson of level 1 or more only', () => {
    const lesson = parsed(lessonText(draft({ level: 1, sources: ['Lessons/a.md', 'Lessons/b.md'] })));
    expect(matchLesson({ path: PATH, mtime: NOW, lesson }, TERMS, NOW)?.sources).toEqual(['Lessons/a.md', 'Lessons/b.md']);
    const plain = matchLesson({ path: PATH, mtime: NOW, lesson: parsed(lessonText(draft())) }, TERMS, NOW);
    expect(plain !== null && 'sources' in plain).toBe(false);
  });
});

describe('bestLessons', () => {
  const scored = (path: string, score: number, level = 0, sources: readonly string[] = []): ScoredLesson => ({
    path,
    title: path,
    statement: '',
    level,
    helped: 0,
    wrong: 0,
    confirmed: false,
    by: 'writer',
    score,
    ...(level === 0 ? {} : { sources }),
  });
  const pathsOf = (lessons: readonly ScoredLesson[], limit = 20): readonly string[] => bestLessons(lessons, limit).map((lesson) => lesson.path);

  it('gives the best first, by path where scores are equal, and cuts last', () => {
    expect(pathsOf([scored('c', 0.1), scored('b', 0.2), scored('a', 0.1)])).toEqual(['b', 'a', 'c']);
    expect(pathsOf([scored('a', 0.9), scored('b', 0.8), scored('w', 0.1, 1, ['a', 'b']), scored('c', 0.05)], 2)).toEqual(['w', 'c']);
  });

  it('gives the widest of a family of three levels', () => {
    expect(pathsOf([scored('a', 1), scored('m', 1, 1, ['a']), scored('t', 1, 2, ['m']), scored('x', 1)])).toEqual(['t', 'x']);
  });

  it('leaves nothing out for a lesson of the same or a lower level that names it', () => {
    expect(pathsOf([scored('a', 1, 1, ['b', 'a']), scored('b', 1, 1, []), scored('c', 1, 2, [])])).toEqual(['a', 'b', 'c']);
  });
});

describe('the words of a lesson', () => {
  it('are the runs of letters and digits of four characters or more, in one form', () => {
    expect([...wordsOf('Use Cafe\u0301 v1234-beta', 'it is a CAF\u00c9_test')]).toEqual(['caf\u00e9', 'v1234', 'beta', 'test']);
  });

  it('are alike by the words two lessons share out of the words either has', () => {
    expect(alike(2, 3, 3)).toBe(0.5);
    expect(alike(0, 0, 0)).toBe(0);
  });
});

describe('groupLessons', () => {
  const candidate = (path: string, words: string): ReviewCandidate => ({ path, title: path, statement: words, words: wordsOf('', words) });
  const always = (): boolean => true;
  const pathsOf = (candidates: readonly ReviewCandidate[]): readonly (readonly string[])[] =>
    groupLessons(candidates, always).groups.map((group) => group.lessons.map((lesson) => lesson.path));

  it('puts three alike lessons in one group and leaves an unlike one out', () => {
    expect(pathsOf([candidate('a', 'alpha beta1 gamma'), candidate('b', 'zebra'), candidate('c', 'alpha beta1 delta'), candidate('d', 'alpha beta1 omega')])).toEqual([['a', 'c', 'd']]);
  });

  it('never gives a group more than eight, and starts another with the rest', () => {
    const many = Array.from({ length: 10 }, (_entry, index) => candidate(`n${index}`, 'alpha beta1'));
    expect(pathsOf(many).map((group) => group.length)).toEqual([8, 2]);
  });

  it('gives the largest first and then by the first path', () => {
    expect(pathsOf(['a1', 'b1', 'c1', 'a2', 'b2', 'c2', 'c3'].map((path) => candidate(path, `word${path.charAt(0)}`)))).toEqual([['c1', 'c2', 'c3'], ['a1', 'a2'], ['b1', 'b2']]);
  });

  it('takes a likeness of exactly 0.2 and nothing below it', () => {
    expect(pathsOf([candidate('a', 'same aaa1 aaa2'), candidate('b', 'same bbb1 bbb2')])).toEqual([['a', 'b']]);
    expect(pathsOf([candidate('a', 'same aaa1 aaa2'), candidate('b', 'same bbb1 bbb2 bbb3')])).toEqual([]);
  });

  it('goes through 2,000 lessons that are not alike in under 2,000 ms of processor time', () => {
    const text = (index: number): string => Array.from({ length: 100 }, (_entry, at) => `word${(index * 7919 + at * at * 31) % 3001}`).join(' ');
    const many = Array.from({ length: LIMITS.lessonMaxNotes }, (_entry, index) => candidate(String(index), text(index)));
    const started = process.cpuUsage();
    expect(groupLessons(many, always).truncated).toBe(false);
    expect(process.cpuUsage(started).user / 1000).toBeLessThan(2000);
  });

  it('stops, and says so, when the time is up', () => {
    let left = 5;
    const hasTime = (): boolean => {
      left -= 1;
      return left > 0;
    };
    const many = Array.from({ length: 50 }, (_entry, index) => candidate(`n${index}`, `only${index}`));
    expect(groupLessons(many, hasTime)).toEqual({ groups: [], truncated: true });
    expect(left).toBe(0);
  });
});
