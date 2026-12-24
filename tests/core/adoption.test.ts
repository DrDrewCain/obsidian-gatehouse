import { describe, expect, it } from 'vitest';
import { createAdoptedLessons, lessonAt, liesIn } from '../../src/core/adoption';
import type { AdoptedLessons } from '../../src/core/adoption';
import { LIMITS } from '../../src/shared/protocol';

const LESSON = '---\ngatehouse: lesson\nlevel: 0\nconfirmed: true\n---\n# T\n\nS\n';

type World = { readonly set: AdoptedLessons; readonly saved: (readonly string[])[]; readonly changes: { count: number }; readonly disk: { fails: boolean } };

const createWorld = (stored: readonly string[] = []): World => {
  const saved: (readonly string[])[] = [];
  const changes = { count: 0 };
  const disk = { fails: false };
  const set: AdoptedLessons = createAdoptedLessons(stored, {
    save: async () => {
      await Promise.resolve();
      if (disk.fails) throw new Error('disk');
      saved.push(set.paths());
    },
    changed: () => {
      changes.count += 1;
    },
  });
  return { set, saved, changes, disk };
};

describe('the adopted lessons', () => {
  it('hold what was stored and what is adopted, by the exact path, and save each change', async () => {
    const { set, saved, changes } = createWorld(['Lessons/a.md']);
    expect([set.has('Lessons/a.md'), set.has('lessons/a.md'), set.has('Lessons/b.md')]).toEqual([true, false, false]);
    await set.adopt('Lessons/b.md');
    await set.adopt('Lessons/b.md');
    expect([set.paths(), saved, changes.count]).toEqual([['Lessons/a.md', 'Lessons/b.md'], [['Lessons/a.md', 'Lessons/b.md']], 1]);
  });

  it('hold a path in its composed Unicode form', async () => {
    const { set } = createWorld();
    await set.adopt('Lessons/e\u0301.md');
    expect([set.has('Lessons/\u00e9.md'), set.has('Lessons/e\u0301.md')]).toEqual([true, true]);
  });

  it('drop what is asked, and save nothing when there is nothing to drop', async () => {
    const { set, saved } = createWorld(['a', 'b']);
    await set.drop(['c']);
    expect(saved).toEqual([]);
    await set.drop(['a']);
    expect([set.paths(), saved]).toEqual([['b'], [['b']]]);
  });

  it('say so when a drop cannot be saved, drop all the same, and try again before the next write there', async () => {
    const { set, saved, disk } = createWorld(['a', 'b']);
    disk.fails = true;
    await expect(set.drop(['a'])).rejects.toThrow('disk');
    expect([set.has('a'), set.matching((path) => path === 'a')]).toEqual([false, ['a']]);
    await expect(set.drop(['a'])).rejects.toThrow('disk');
    await expect(set.drop(['c'])).resolves.toBeUndefined();
    disk.fails = false;
    await set.drop(['a']);
    await set.drop(['a']);
    expect(saved).toEqual([['b']]);
  });

  it('keep an adoption that cannot be saved for as long as the app runs', async () => {
    const { set, disk } = createWorld();
    disk.fails = true;
    await expect(set.adopt('a')).resolves.toBeUndefined();
    expect(set.has('a')).toBe(true);
  });

  it('follow a rename of a note, and nothing else', async () => {
    const { set, saved } = createWorld(['Lessons/a.md', 'Lessons/b.md']);
    await set.move('Lessons/a.md', 'Lessons/c.md');
    await set.move('Lessons/none.md', 'Lessons/new.md');
    expect([[...set.paths()].sort(), saved.length]).toEqual([['Lessons/b.md', 'Lessons/c.md'], 1]);
  });

  it('keep the path when a rename reports the same path', async () => {
    const { set } = createWorld(['Lessons/a.md']);
    await set.move('Lessons/a.md', 'Lessons/a.md');
    expect(set.paths()).toEqual(['Lessons/a.md']);
  });

  it('drop a path that another note is renamed to', async () => {
    const { set } = createWorld(['Lessons/a.md']);
    await set.move('Inbox/draft.md', 'Lessons/a.md');
    expect(set.paths()).toEqual([]);
  });

  describe('follow a renamed folder', () => {
    const FOLDER = ['Old', 'New'] as const;
    const NOTE = ['Old/a.md', 'New/a.md'] as const;
    const DEEP = ['Old/Sub/b.md', 'New/Sub/b.md'] as const;
    const STORED = ['Old/a.md', 'Old/Sub/b.md', 'Older/c.md'];

    it.each([
      { name: 'the folder alone', reports: [FOLDER] },
      { name: 'the folder and then each note', reports: [FOLDER, NOTE, DEEP] },
      { name: 'each note and then the folder', reports: [NOTE, DEEP, FOLDER] },
      { name: 'the folder between its notes', reports: [NOTE, FOLDER, DEEP] },
    ])('when the app reports $name', async ({ reports }) => {
      const { set } = createWorld(STORED);
      for (const [from, to] of reports) await set.move(from, to);
      expect([...set.paths()].sort()).toEqual(['New/Sub/b.md', 'New/a.md', 'Older/c.md']);
    });

    it('once, and find nothing to save in the reports after it', async () => {
      const { set, saved, changes } = createWorld(STORED);
      for (const [from, to] of [FOLDER, NOTE, DEEP, FOLDER]) await set.move(from, to);
      expect([saved.length, changes.count]).toEqual([1, 1]);
    });

    it('and back', async () => {
      const { set } = createWorld(STORED);
      await set.move('Old', 'New');
      await set.move('New', 'Old');
      expect([...set.paths()].sort()).toEqual(['Old/Sub/b.md', 'Old/a.md', 'Older/c.md']);
    });

    it.each([
      { name: 'the folder alone', reports: [FOLDER] },
      { name: 'the folder and then each note', reports: [FOLDER, NOTE, ['Old/left.md', 'New/left.md']] },
      { name: 'each note and then the folder', reports: [NOTE, ['Old/left.md', 'New/left.md'], FOLDER] },
    ] as const)('and drop an entry left behind under the new name, reported as $name', async ({ reports }) => {
      const { set } = createWorld(['Old/a.md', 'New/left.md', 'New/other.md']);
      for (const [from, to] of reports) await set.move(from, to);
      expect(set.paths()).toEqual(['New/a.md']);
    });

    it('and still drop a path that a different note is renamed to afterwards', async () => {
      const { set } = createWorld(STORED);
      await set.move('Old', 'New');
      await set.move('Inbox/draft.md', 'New/a.md');
      expect([...set.paths()].sort()).toEqual(['New/Sub/b.md', 'Older/c.md']);
    });
  });

  it('are no more than one call can visit', () => {
    expect(LIMITS.adoptedLessons).toBe(LIMITS.lessonMaxNotes);
  });

  it('are full at the limit', async () => {
    const { set } = createWorld(Array.from({ length: LIMITS.adoptedLessons - 1 }, (_entry, index) => `${index}`));
    expect(set.isFull()).toBe(false);
    await set.adopt('last');
    expect(set.isFull()).toBe(true);
  });
});

describe('whether a note is a lesson', () => {
  const isAdopted = (path: string): boolean => path === 'Lessons/a.md' || path === 'Notes/a.md';

  it.each([
    { name: 'adopted, in the folder and readable as one', folder: 'Lessons', path: 'Lessons/a.md', text: LESSON, expected: true },
    { name: 'not adopted', folder: 'Lessons', path: 'Lessons/b.md', text: LESSON, expected: false },
    { name: 'spelled otherwise', folder: 'Lessons', path: 'Lessons/A.md', text: LESSON, expected: false },
    { name: 'outside the folder', folder: 'Lessons', path: 'Notes/a.md', text: LESSON, expected: false },
    { name: 'in a folder that only begins the same', folder: 'Less', path: 'Lessons/a.md', text: LESSON, expected: false },
    { name: 'there while lessons are off', folder: null, path: 'Lessons/a.md', text: LESSON, expected: false },
    { name: 'no longer readable as one', folder: 'Lessons', path: 'Lessons/a.md', text: '# T\n', expected: false },
  ])('is $expected for a note that is $name', ({ folder, path, text, expected }) => {
    expect(lessonAt({ folder, isAdopted }, path, text) !== null).toBe(expected);
  });

  it('says what the lesson says', () => {
    expect(lessonAt({ folder: 'Lessons', isAdopted }, 'Lessons/a.md', LESSON)).toMatchObject({ title: 'T', confirmed: true });
  });

  it('takes the folder with everything under it', () => {
    expect([liesIn('Lessons/Sub/a.md', 'Lessons'), liesIn('Lessons', 'Lessons'), liesIn('Lessons/a.md', null)]).toEqual([true, false, false]);
  });
});
