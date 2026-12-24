import { describe, expect, it } from 'vitest';
import type { Lesson } from '../../src/core/lessons';
import { adoptionLines, unadoptedNotes } from '../../src/plugin/adoptText';

const LESSON: Lesson = {
  title: 'Retry once',
  statement: 'S',
  evidence: '',
  level: 1,
  helped: 3,
  wrong: 2,
  confirmed: false,
  retired: false,
  by: 'claude-code',
  session: null,
  created: null,
  helpedAt: null,
  sources: ['Lessons/a.md', 'Lessons/b.md'],
};

describe('what the dialog says a note would give to agents', () => {
  it('is its title, level, counts, writer, sources and whether it says it is confirmed', () => {
    expect(adoptionLines(LESSON)).toEqual(['Title: Retry once', 'Level: 1', 'Helped 3, wrong 2', 'Written by: claude-code', 'Sources: 2', 'Confirmed: no']);
  });

  it('warns when the note says it is confirmed', () => {
    expect(adoptionLines({ ...LESSON, confirmed: true }).slice(-2)).toEqual(['Confirmed: yes', 'This note says you confirmed it. Adopting it means you do.']);
  });

  it('says when the note does not state who wrote it', () => {
    expect(adoptionLines({ ...LESSON, by: null })).toContain('Written by: not stated');
  });

  it('shows characters that would not be seen', () => {
    const lines = adoptionLines({ ...LESSON, title: 'a\u202eb', by: 'x\u2066y' });
    expect([lines[0], lines[3]]).toEqual(['Title: a<U+202E>b', 'Written by: x<U+2066>y']);
  });
});

describe('characters of no width in the dialog', () => {
  it('show as codes in the title and in the writer', () => {
    const lines = adoptionLines({ ...LESSON, title: 'Retry\u200bonce', by: 'claude\u2060code' });
    expect([lines[0], lines[3]]).toEqual(['Title: Retry<U+200B>once', 'Written by: claude<U+2060>code']);
  });
});

describe('the line about notes that are not adopted', () => {
  it.each([
    { count: 0, texts: [] },
    { count: 1, texts: ['1 note in this folder is not adopted as a lesson, and agents are not given it. To adopt one, open it and run "Gatehouse: Adopt this note as a lesson".'] },
    { count: 2, texts: ['2 notes in this folder are not adopted as lessons, and agents are not given them. To adopt one, open it and run "Gatehouse: Adopt this note as a lesson".'] },
  ])('for $count', ({ count, texts }) => {
    expect(unadoptedNotes(count)).toEqual(texts.map((text) => ({ text, entries: [] })));
  });
});
