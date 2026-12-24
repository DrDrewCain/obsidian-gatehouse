import { App } from 'obsidian';
import { describe, expect, it } from 'vitest';
import { createAdoptedLessons } from '../../src/core/adoption';
import { followAdopted } from '../../src/plugin/adoptedEvents';

describe('the events of the app for the adopted lessons', () => {
  const makeWorld = (save: () => Promise<void> = () => Promise.resolve()) => {
    const { vault } = new App();
    const adopted = createAdoptedLessons(['Lessons/a.md', 'Lessons/Sub/b.md', 'Lessons/Subway.md'], { save, changed: () => undefined });
    return { vault, adopted, stop: followAdopted(vault, adopted) };
  };

  it('drop everything under a folder that is deleted', async () => {
    const { vault, adopted } = makeWorld();
    vault.trigger('delete', { path: 'Lessons/Sub' });
    expect(adopted.paths()).toEqual(['Lessons/a.md', 'Lessons/Subway.md']);
  });

  it.each([
    { name: 'before its notes', order: [0, 1] },
    { name: 'after its notes', order: [1, 0] },
  ])('carry the notes of a folder that is renamed, reported $name', async ({ order }) => {
    const { vault, adopted } = makeWorld();
    const reports = [
      ['Lessons/Sub', 'Lessons/Other'],
      ['Lessons/Sub/b.md', 'Lessons/Other/b.md'],
    ];
    for (const index of order) vault.trigger('rename', { path: reports[index]?.[1] }, reports[index]?.[0]);
    expect(adopted.has('Lessons/Other/b.md')).toBe(true);
    expect(adopted.has('Lessons/Sub/b.md')).toBe(false);
  });

  it('leave nothing unhandled when the set cannot be saved', async () => {
    const { vault, adopted } = makeWorld(() => Promise.reject(new Error('disk')));
    vault.trigger('delete', { path: 'Lessons/a.md' });
    vault.trigger('rename', { path: 'Lessons/c.md' }, 'Lessons/Sub/b.md');
    await new Promise((resolve) => setImmediate(resolve));
    expect(adopted.paths()).toEqual(['Lessons/Subway.md', 'Lessons/c.md']);
  });

  it('are left alone once it is stopped', () => {
    const { vault, adopted, stop } = makeWorld();
    stop();
    vault.trigger('delete', { path: 'Lessons/a.md' });
    expect(adopted.has('Lessons/a.md')).toBe(true);
  });
});
